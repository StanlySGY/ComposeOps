import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/lib/db.js';
import { buildApp } from '../src/app.js';
import { saveAccount } from '../src/lib/accounts.js';
import { getDockerForHost } from '../src/services/docker-hosts.js';
import { createJob, getJob, runJobNow, listHistory } from '../src/services/cron-scheduler.js';

process.env.SERVE_FRONTEND = '0';
db.prepare('INSERT OR REPLACE INTO cron_state(id,payload) VALUES(1,?)').run(JSON.stringify({ jobs: [], history: [] }));
const app = await buildApp({ logger: false });
const base = { host: 'localhost:3001', origin: 'http://localhost:3001' };
const setup = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: base, payload: { password: 'synthetic-cron-admin-password' } });
assert.equal(setup.statusCode, 200, setup.body);
const admin = { ...base, cookie: setup.headers['set-cookie'].split(';')[0] };
const headersByRole = {};
for (const role of ['operator', 'viewer', 'admin']) {
  saveAccount({ username: `cron-${role}`, password: 'synthetic-cron-role-password', role, grants: [] }, 'admin');
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: base, payload: { username: `cron-${role}`, password: 'synthetic-cron-role-password' } });
  assert.equal(login.statusCode, 200, login.body);
  headersByRole[role] = { ...base, cookie: login.headers['set-cookie'].split(';')[0] };
}
test.after(() => app.close());

test('核对路由要求管理员、同源、精确运行身份与说明；失败不解除且成功不重做', async t => {
  let effects = 0;
  const docker = getDockerForHost('local');
  t.mock.method(docker, 'info', async () => ({ ID: 'reconcile-fixture-engine' }));
  t.mock.method(docker, 'pruneImages', async () => { effects++; db.exec("CREATE TRIGGER reconcile_fault BEFORE UPDATE ON cron_state BEGIN SELECT RAISE(ABORT, 'isolated fault'); END"); return { SpaceReclaimed: 0 }; });
  t.mock.method(docker.modem, 'dial', (_, done) => done(null, { SpaceReclaimed: 0 }));
  t.after(() => db.exec('DROP TRIGGER IF EXISTS reconcile_fault'));
  const created = await createJob({ name: 'HTTP 待核对', type: 'prune-safe', cron: '* * * * *', enabled: true });
  await runJobNow(created.id); db.exec('DROP TRIGGER reconcile_fault');
  const job = await getJob(created.id), runId = job.pendingRun.id, url = `/api/v1/cron/${job.id}/reconcile`;
  const payload = { runId, confirm: 'ACKNOWLEDGE_CRON_RUN', note: '已核对测试目标，保留原有记录' };
  for (const [headers, expected] of [[base, 401], [headersByRole.operator, 403], [headersByRole.viewer, 403], [{ ...admin, origin: 'https://untrusted.invalid' }, 403]]) {
    const res = await app.inject({ method: 'POST', url, headers, payload }); assert.equal(res.statusCode, expected, res.body);
    assert.equal((await getJob(job.id)).pendingRun.id, runId);
  }
  for (const change of [{ runId: 'old-run' }, { confirm: 'YES' }, { note: ' ' }, { note: 'x'.repeat(2001) }]) {
    const res = await app.inject({ method: 'POST', url, headers: admin, payload: { ...payload, ...change } });
    assert.ok([400,409].includes(res.statusCode), res.body); assert.equal((await getJob(job.id)).pendingRun.id, runId);
  }
  db.exec("CREATE TRIGGER reconcile_fault BEFORE UPDATE ON cron_state BEGIN SELECT RAISE(ABORT, 'isolated fault'); END");
  assert.equal((await app.inject({ method: 'POST', url, headers: admin, payload })).statusCode, 503);
  assert.equal((await getJob(job.id)).pendingRun.id, runId); db.exec('DROP TRIGGER reconcile_fault');
  // Secondary history failure must not turn a committed review into a retry prompt.
  db.exec("CREATE TRIGGER reconcile_operation_fault BEFORE INSERT ON operation_history BEGIN SELECT RAISE(ABORT, 'secondary fault'); END");
  t.after(() => db.exec('DROP TRIGGER reconcile_operation_fault'));
  const res = await app.inject({ method: 'POST', url, headers: headersByRole.admin, payload });
  assert.equal(res.statusCode, 200, res.body); assert.equal(res.json().enabled, false); assert.equal(res.json().pendingRun, null);
  assert.ok(res.json().warnings.some(w => w.code === 'operation_not_recorded')); assert.equal(effects, 1);
  const record = (await listHistory()).find(row => row.id === runId);
  assert.equal(record.status, 'outcome_unknown'); assert.equal(record.review.actor, 'cron-admin'); assert.equal(record.review.note, payload.note);
  assert.equal(record.target.engineId, 'reconcile-fixture-engine');
  assert.equal((await app.inject({ method: 'POST', url, headers: admin, payload })).statusCode, 409);
});

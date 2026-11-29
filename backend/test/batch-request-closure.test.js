import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import db, { createBackgroundJob, getBackgroundJob, setProjectPreference, updateBackgroundJob } from '../src/lib/db.js';
import { getActivityDocker, setActiveHost, upsertHost } from '../src/services/docker-hosts.js';
import { invalidateScanCache, scanProjects } from '../src/services/scanner.js';
import jobRoutes from '../src/routes/jobs.js';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function fixture(t) {
  const app = Fastify(); await app.register(jobRoutes); t.after(() => app.close());
  const docker = getActivityDocker(); let effects = 0;
  const containers = [{ Id: 'closure-fixture', Names: ['/closure-fixture'], State: 'running', Labels: {
    'com.docker.compose.project': 'closure-fixture', 'com.docker.compose.project.working_dir': '/synthetic-closure-fixture',
  } }];
  t.mock.method(docker, 'listContainers', async () => containers);
  t.mock.method(docker, 'getContainer', () => ({ restart: async () => { effects++; }, inspect: async () => ({ State: { Running: true } }) }));
  invalidateScanCache(); const [project] = await scanProjects();
  setProjectPreference(project.id, { managed: true, mountEnabled: false }); invalidateScanCache();
  const payload = { projectIds: [project.id], action: 'restart', expectedHostId: 'local', requestId: randomUUID() };
  return { app, docker, containers, payload, id: 'batch-' + payload.requestId, effects: () => effects,
    close: (extra = {}) => app.inject({ method: 'POST', url: '/receipts/close', payload: { ...payload, confirmed: true, ...extra } }),
    submit: () => app.inject({ method: 'POST', url: '/', payload }) };
}
async function settled(id) {
  for (let i = 0; i < 100; i++) {
    const job = getBackgroundJob(id);
    if (job && !['queued', 'running'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('任务没有结束');
}
test.afterEach(() => { db.exec('DROP TRIGGER IF EXISTS receipt_close_fault'); setActiveHost('local'); invalidateScanCache(); });

test('关闭尚未接收的请求留下持久未执行记录，迟到提交和重复关闭均不执行', async t => {
  const f = await fixture(t);
  const closed = await f.close(); assert.equal(closed.statusCode, 200, closed.body);
  assert.equal(closed.json().id, f.id); assert.equal(closed.json().status, 'interrupted');
  assert.equal(closed.json().result.requestClosed, true); assert.equal(closed.json().result.executionStarted, false);
  assert.deepEqual(closed.json().result.notExecutedProjectIds, f.payload.projectIds);
  assert.equal((await f.submit()).json().id, f.id);
  assert.equal((await f.close()).json().id, f.id);
  assert.equal(f.effects(), 0);
});

test('原请求停在扫描时关闭请求，扫描恢复后也不能派发', async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  t.mock.method(f.docker, 'listContainers', async () => { entered.resolve(); await release.promise; return f.containers; });
  invalidateScanCache(); const original = f.submit(); await entered.promise;
  try {
    const closed = await f.close(); assert.equal(closed.statusCode, 200, closed.body);
    assert.equal(closed.json().result.requestClosed, true);
  } finally { release.resolve(); await original; }
  assert.equal((await original).json().id, f.id); assert.equal(f.effects(), 0);
});

test('已接收任务保持实际结果，关闭入口不能覆盖或重放', async t => {
  const f = await fixture(t); const created = await f.submit(); assert.equal(created.statusCode, 202, created.body);
  const before = await settled(f.id); assert.equal(before.status, 'success');
  const closed = await f.close(); assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(closed.json(), before); assert.equal(f.effects(), 1);
  updateBackgroundJob(f.id, 'interrupted');
  const interrupted = await f.close(); assert.equal(interrupted.json().status, 'interrupted');
  assert.equal(interrupted.json().result.requestClosed, undefined); assert.equal(f.effects(), 1);
});

test('关闭必须明确确认且参数不能冲突；不查询当前节点或触发扫描', async t => {
  const f = await fixture(t);
  assert.equal((await f.close({ confirmed: false })).statusCode, 400);
  assert.equal(getBackgroundJob(f.id), null);
  const created = await f.submit(); await settled(created.json().id);
  const conflict = await f.close({ action: 'stop' });
  assert.equal(conflict.statusCode, 422, conflict.body); assert.equal(conflict.json().code, 'BATCH_REQUEST_REUSED');
  upsertHost({ id: 'closure-other', name: 'Other', type: 'tcp', host: '127.0.0.1', port: 12345 }); setActiveHost('closure-other');
  assert.equal((await f.close()).json().id, f.id); assert.equal(f.effects(), 1);
});

test('关闭记录保存失败整体回滚，恢复后只补写关闭记录而不执行', async t => {
  const f = await fixture(t);
  db.exec("CREATE TRIGGER receipt_close_fault BEFORE UPDATE OF result_json ON background_jobs BEGIN SELECT RAISE(ABORT,'synthetic close record fault'); END");
  const failed = await f.close(); assert.equal(failed.statusCode, 500, failed.body);
  assert.equal(getBackgroundJob(f.id), null); assert.equal(f.effects(), 0);
  db.exec('DROP TRIGGER receipt_close_fault');
  const closed = await f.close(); assert.equal(closed.statusCode, 200, closed.body);
  assert.equal(closed.json().result.requestClosed, true); assert.equal(f.effects(), 0);
});

test('其他类型的既有任务不能被关闭入口改写或返回', async t => {
  const f = await fixture(t);
  createBackgroundJob({ id: f.id, type: 'project.deploy', action: 'compose.create', projects: [{ id: 'other', projectName: 'other' }] });
  const response = await f.close(); assert.equal(response.statusCode, 422, response.body);
  assert.equal(getBackgroundJob(f.id).status, 'queued'); assert.equal(f.effects(), 0);
});

test('已经派发的批次只返回当前记录，关闭入口不能取消正在运行的任务', async t => {
  const f = await fixture(t), entered = deferred(), release = deferred(); let writes = 0;
  t.mock.method(f.docker, 'getContainer', () => ({ restart: async () => { writes++; entered.resolve(); await release.promise; }, inspect: async () => ({ State: { Running: true } }) }));
  const submitted = await f.submit(); assert.equal(submitted.statusCode, 202); await entered.promise;
  try {
    const before = getBackgroundJob(f.id), response = await f.close();
    assert.equal(response.statusCode, 200, response.body); assert.equal(response.json().status, 'running');
    assert.equal(response.json().result.requestClosed, undefined); assert.equal(getBackgroundJob(f.id).status, before.status);
  } finally { release.resolve(); }
  assert.equal((await settled(f.id)).status, 'success'); assert.equal(writes, 1);
});

test('关闭终态经过重启恢复仍不能被重新排队或执行', async t => {
  const f = await fixture(t); const closed = await f.close(); assert.equal(closed.statusCode, 200);
  const { initializeBackgroundJobs, runProjectBatchJob } = await import('../src/services/background-jobs.js');
  initializeBackgroundJobs(); let calls = 0;
  await runProjectBatchJob(f.id, { findProject: async () => { calls++; return null; } });
  const repeated = await f.submit(); assert.equal(repeated.json().result.requestClosed, true);
  assert.equal(calls, 0); assert.equal(f.effects(), 0);
});

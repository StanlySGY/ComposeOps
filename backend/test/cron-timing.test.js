import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { nextRunTime, previewSchedule } from '../src/lib/cron-expression.js';
import { cronTiming, timingOptions } from '../src/lib/cron-timing.js';
import db from '../src/lib/db.js';
import * as cron from '../src/services/cron-scheduler.js';
import { getDockerForHost } from '../src/services/docker-hosts.js';
import { evaluateCronTiming } from '../src/services/cron-monitor.js';
import { listSreAlerts } from '../src/services/sre-alerts.js';

const dependencies = { notifications: { enabled: false, channels: [] }, event() {} };
db.prepare('INSERT OR REPLACE INTO cron_state(id,payload) VALUES(1,?)').run(JSON.stringify({ jobs: [], history: [] }));
const next = (expr, from, zone) => nextRunTime(expr, new Date(from), zone)?.toISOString();

test('固定 IANA 时区不受宿主时区影响；DST 空档跳过、重复时刻只执行第一次', () => {
  assert.equal(next('0 3 * * *', '2026-12-08T00:00:00Z', 'Asia/Shanghai'), '2026-12-08T19:00:00.000Z');
  assert.equal(next('30 2 * * *', '2026-03-08T00:00:00Z', 'America/New_York'), '2026-03-09T06:30:00.000Z');
  const repeated = previewSchedule('30 1 * * *', new Date('2026-11-01T00:00:00Z'), 'America/New_York');
  assert.deepEqual(repeated.nextRuns.slice(0, 2), ['2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z']);
  assert.equal(next('30 1 * * *', '2026-11-01T06:00:00Z', 'America/New_York'), '2026-11-02T06:30:00.000Z');
  assert.equal(next('45 1 * * *', '2026-04-04T00:00:00Z', 'Australia/Lord_Howe'), '2026-04-04T14:45:00.000Z');
  assert.equal(next('45 1 * * *', '2026-04-04T14:45:00Z', 'Australia/Lord_Howe'), '2026-04-05T15:15:00.000Z');
  assert.equal(next('0 12 * * *', '2011-12-29T23:00:00Z', 'Pacific/Apia'), '2011-12-30T22:00:00.000Z');
  assert.equal(next('0 0 31 2 *', '2026-01-01T00:00:00Z', 'UTC'), undefined);
});

test('监测参数严格校验，宽限边界与停用不会误报', () => {
  for (const input of [{ timezone: 'not/a-zone' }, { timezone: null }, { graceMinutes: null }, { graceMinutes: 1.2 }, { graceMinutes: -1 }, { maxRuntimeMinutes: 0 }, { maxRuntimeMinutes: 10081 }]) assert.throws(() => timingOptions(input), { statusCode: 400 });
  const at = Date.parse('2026-12-01T00:00:00Z');
  const job = { cron: '* * * * *', createdAt: at, enabled: true, ...timingOptions({ timezone: 'UTC', graceMinutes: 2 }) };
  assert.equal(cronTiming(job, at + 180000).state, 'scheduled');
  assert.equal(cronTiming(job, at + 180001).state, 'missed');
  assert.equal(cronTiming({ ...job, enabled: false }, at + 86400000).state, 'disabled');
});

test('重启式长间隔只补跑一次，落盘原计划与迟到证据；时钟回拨不重复派发', async t => {
  let now = Date.parse('2026-12-02T00:00:10Z');
  t.mock.method(Date, 'now', () => now); t.mock.method(console, 'error', () => {});
  const created = await cron.createJob({ name: '迟到隔离验收', type: 'images-check', cron: '* * * * *', timezone: 'UTC', graceMinutes: 1 });
  const job = await cron.getJob(created.id); job.type = 'test-no-effects';
  now += 86400000;
  const before = (await cron.observeCronTiming(now)).find(row => row.id === job.id);
  assert.equal(before.state, 'missed');
  evaluateCronTiming([before], now, false, dependencies);
  assert.equal(listSreAlerts(`cron:${job.id}`)[0].state, 'firing');
  await cron.tick(); await setImmediate();
  const rows = (await cron.listHistory()).filter(row => row.jobId === job.id);
  assert.equal(rows.length, 1); assert.equal(rows[0].scheduledAt, Date.parse('2026-12-02T00:01:00Z'));
  assert.equal(rows[0].timing.delayMs, now - rows[0].scheduledAt);
  const saved = JSON.parse(db.prepare('SELECT payload FROM cron_state WHERE id=1').get().payload).jobs.find(row => row.id === job.id);
  assert.equal(saved.lastTimingIncident.lateStartAt, now); assert.equal(saved.scheduleThroughAt, now);
  now -= 3600000;
  assert.equal((await cron.listJobs()).find(row => row.id === job.id).timing.state, 'clock_rollback');
  await cron.tick(); await setImmediate();
  assert.equal((await cron.listHistory()).filter(row => row.jobId === job.id).length, 1);
  await cron.updateJob(job.id, { enabled: false });
  assert.equal(listSreAlerts(`cron:${job.id}`)[0].state, 'closed');
});

test('独立采样发现长任务与重叠漏跑，迟到成功保留证据并经连续观测恢复', async t => {
  let now = Date.parse('2026-12-04T00:00:00Z'), release, entered;
  t.mock.method(Date, 'now', () => now);
  const started = new Promise(resolve => { entered = resolve; });
  const docker = getDockerForHost('local');
  t.mock.method(docker, 'info', async () => ({ ID: 'timing-fixture-engine' }));
  let effects = 0;
  t.mock.method(docker, 'pruneImages', async () => { effects++; entered(); await new Promise(resolve => { release = resolve; }); return { SpaceReclaimed: 0 }; });
  t.mock.method(docker.modem, 'dial', (_options, done) => done(null, { SpaceReclaimed: 0 }));
  const created = await cron.createJob({ name: '超时隔离验收', type: 'prune-safe', cron: '*/5 * * * *', timezone: 'UTC', graceMinutes: 1, maxRuntimeMinutes: 2 });
  const execution = cron.runJobNow(created.id); await started;
  try {
    now += 360001;
    const plans = await cron.observeCronTiming(now), row = plans.find(plan => plan.id === created.id);
    assert.equal(row.state, 'overrun'); assert.equal(row.overdue, true);
    evaluateCronTiming([row], now, false, dependencies);
    assert.equal(listSreAlerts(`cron:${created.id}`)[0].state, 'firing');
    await cron.tick(); assert.equal(effects, 1);
  } finally { release(); await execution; }
  const history = (await cron.listHistory()).find(row => row.jobId === created.id);
  assert.equal(history.status, 'success'); assert.ok(history.timing.overrunAt); assert.ok(history.timing.missedAt);
  for (let i = 0; i < 3; i++) {
    now += 30000;
    const row = (await cron.observeCronTiming(now)).find(plan => plan.id === created.id);
    assert.equal(row.state, 'scheduled');
    evaluateCronTiming([row], now, false, dependencies);
  }
  assert.equal(listSreAlerts(`cron:${created.id}`)[0].state, 'resolved');
  assert.equal((await cron.getJob(created.id)).lastTimingIncident.overrunAt, history.timing.overrunAt);
  await cron.updateJob(created.id, { enabled: false });
});

test('监测落盘失败不发布假证据，调度不能绕过失败继续执行', async t => {
  let now = Date.parse('2026-12-06T00:00:00Z');
  t.mock.method(Date, 'now', () => now); t.mock.method(console, 'error', () => {});
  const job = await cron.createJob({ name: '证据落盘失败', type: 'images-check', cron: '* * * * *', timezone: 'UTC', graceMinutes: 0 });
  (await cron.getJob(job.id)).type = 'test-no-effects'; now += 120000;
  db.exec("CREATE TRIGGER cron_timing_fault BEFORE UPDATE ON cron_state BEGIN SELECT RAISE(ABORT, 'timing fault'); END");
  try {
    await assert.rejects(cron.observeCronTiming(now), /timing fault/);
    assert.equal((await cron.getJob(job.id)).lastTimingIncident, undefined);
    await cron.tick(); await setImmediate();
    assert.ok(!(await cron.listHistory()).some(row => row.jobId === job.id));
  } finally { db.exec('DROP TRIGGER cron_timing_fault'); }
  await cron.updateJob(job.id, { enabled: false });
});

test('两次采样之间完成的迟到任务仍告警，重启式重复采样不重复建通知', async t => {
  let now = Date.parse('2026-12-07T00:00:00Z');
  t.mock.method(Date, 'now', () => now); t.mock.method(console, 'error', () => {});
  const created = await cron.createJob({ name: '短暂迟到', type: 'images-check', cron: '0 * * * *', timezone: 'UTC', graceMinutes: 1 });
  const job = await cron.getJob(created.id); job.type = 'test-no-effects'; now += 66 * 60000;
  await cron.tick(); await setImmediate();
  const row = (await cron.observeCronTiming(now)).find(item => item.id === job.id);
  assert.equal(row.state, 'scheduled'); assert.ok(row.lastIncident.lateStartAt);
  evaluateCronTiming([row], now, false, dependencies);
  const key = `cron:${job.id}:${job.timingRevision}`;
  const count = () => db.prepare('SELECT count(*) AS n FROM sre_alert_deliveries WHERE alert_key=?').get(key).n;
  assert.equal(listSreAlerts(`cron:${job.id}`)[0].state, 'firing'); assert.equal(count(), 1);
  evaluateCronTiming([row], now + 15000, false, dependencies); assert.equal(count(), 1);
  await cron.updateJob(job.id, { enabled: false });
});

test('专用外部监测包含逐计划告警，不能读取计划目标或使用普通会话替代凭据', async () => {
  const { default: Fastify } = await import('fastify');
  const { default: routes } = await import('../src/routes/platform-monitor.js');
  const { rotatePlatformMonitorToken } = await import('../src/services/sre-platform.js');
  const { token } = rotatePlatformMonitorToken('fixture-admin');
  const now = Date.now();
  const created = await cron.createJob({ name: '外部时效检查', cron: '0 0 * * *', type: 'images-check' });
  const plan = { id: created.id, name: created.name, revision: 1, state: 'missed', dueAt: now - 120000 };
  evaluateCronTiming([plan], now, false, dependencies);
  db.prepare('INSERT OR REPLACE INTO sre_platform_samples(sampled_at,data_json) VALUES(?,?)').run(now, JSON.stringify({ at: now }));
  const app = Fastify(); await app.register(routes, { prefix: '/healthz/platform' });
  try {
    const body = { location: 'same-host' };
    assert.equal((await app.inject({ method: 'POST', url: '/healthz/platform/', payload: body, headers: { cookie: 'session=fake' } })).statusCode, 401);
    const result = await app.inject({ method: 'POST', url: '/healthz/platform/', payload: body, headers: { authorization: `Bearer ${token}` } });
    assert.equal(result.statusCode, 503);
    assert.ok(result.json().alerts.some(row => row.key === `cron:${created.id}:1`));
    assert.ok(result.json().alerts.every(row => !('detail' in row) && !('target' in row)));
  } finally { await app.close(); }
});


test('已修改或删除计划的迟到采样不会复活旧告警', async () => {
  const job = await cron.createJob({ name: '旧采样隔离', type: 'images-check', cron: '0 0 * * *', timezone: 'UTC' });
  const sample = { id: job.id, name: job.name, revision: 1, state: 'missed' };
  await cron.updateJob(job.id, { graceMinutes: 30 });
  evaluateCronTiming([sample], Date.now(), false, dependencies);
  assert.equal(listSreAlerts(`cron:${job.id}`).length, 0);
  const current = { ...sample, revision: 2 };
  await cron.deleteJob(job.id);
  evaluateCronTiming([current], Date.now() + 1, false, dependencies);
  assert.equal(listSreAlerts(`cron:${job.id}`).length, 0);
});

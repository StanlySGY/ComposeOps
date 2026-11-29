import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import db from '../src/lib/db.js';
import { getDockerForHost } from '../src/services/docker-hosts.js';
import { createJob, getJob, listHistory, runJobNow } from '../src/services/cron-scheduler.js';
import cronRoutes from '../src/routes/cron.js';

db.prepare('INSERT OR REPLACE INTO cron_state(id,payload) VALUES(1,?)').run(JSON.stringify({ jobs: [], history: [] }));
function dockerFixture(t, fail = false, onEffect = () => {}) {
  const docker = getDockerForHost('local'), calls = [];
  t.mock.method(docker, 'info', async () => ({ ID: 'cron-outcome-engine' }));
  t.mock.method(docker, 'pruneImages', async () => { calls.push('images'); onEffect(); if (fail) throw Object.assign(new Error('Docker fixture disconnected'), { statusCode: 503 }); return { SpaceReclaimed: 1024 }; });
  t.mock.method(docker.modem, 'dial', (options, done) => { assert.equal(options.path, '/build/prune?'); calls.push('builder'); done(null, { SpaceReclaimed: 0 }); });
  return calls;
}
const create = name => createJob({ name, type: 'prune-safe', cron: '0 0 * * *', enabled: false });
function fault(t, table, operation = 'INSERT', when = '') {
  db.exec(`CREATE TRIGGER outcome_fault BEFORE ${operation} ON ${table} ${when ? `WHEN ${when}` : ''} BEGIN SELECT RAISE(ABORT,'record fault PASSWORD=private-outcome'); END`);
  t.after(() => db.exec('DROP TRIGGER IF EXISTS outcome_fault'));
}
function warnings(result, code) {
  assert.ok(result.warnings?.some(warning => warning.code === code));
  assert.doesNotMatch(JSON.stringify(result.warnings), /private-outcome/);
}

test('任务完成和历史保存后事件失败只能返回警告，不能执行第二次清理', async t => {
  const calls = dockerFixture(t), job = await create('事件记录故障'); fault(t, 'event_records', 'INSERT', "NEW.source='cron'");
  const result = await runJobNow(job.id);
  assert.equal(result.ok, true); warnings(result, 'event_not_recorded');
  assert.deepEqual(calls, ['images', 'builder']); assert.equal((await getJob(job.id)).lastStatus, 'success');
  const history = (await listHistory()).find(item => item.jobId === job.id);
  assert.equal(history.status, 'success'); warnings(history, 'event_not_recorded');
  const persisted = JSON.parse(db.prepare('SELECT payload FROM cron_state WHERE id=1').get().payload);
  warnings(persisted.history.find(item => item.id === history.id), 'event_not_recorded');
});
test('附加警告保存失败不改变已持久化的执行结果和调度时间', async t => {
  const calls = dockerFixture(t), job = await create('附加提示保存故障'); fault(t, 'event_records', 'INSERT', "NEW.source='cron'");
  db.exec("CREATE TRIGGER warning_save_fault BEFORE UPDATE ON cron_state WHEN json_extract(NEW.payload, '$.history[0].warnings') IS NOT NULL BEGIN SELECT RAISE(ABORT, 'warning save failure'); END");
  t.after(() => db.exec('DROP TRIGGER warning_save_fault'));
  const result = await runJobNow(job.id); assert.equal(result.ok, true);
  warnings(result, 'event_not_recorded'); warnings(result, 'warning_not_saved');
  const state = JSON.parse(db.prepare('SELECT payload FROM cron_state WHERE id=1').get().payload);
  assert.equal(state.jobs.find(item => item.id === job.id).lastStatus, 'success');
  assert.equal(state.history[0].status, 'success'); assert.ok(state.jobs.find(item => item.id === job.id).lastRunAt);
  assert.deepEqual(calls, ['images', 'builder']);
});
test('真实执行失败不会被事件记录异常替换', async t => {
  const calls = dockerFixture(t, true), job = await create('真实执行失败'); fault(t, 'event_records', 'INSERT', "NEW.source='cron'");
  await assert.rejects(runJobNow(job.id), error => error.statusCode === 503 && /Docker fixture disconnected/.test(error.message) && !/private-outcome/.test(error.message));
  assert.deepEqual(calls, ['images']); assert.equal((await getJob(job.id)).lastStatus, 'failed');
});
test('失败历史主存储异常时仍保留执行器的原始错误', async t => {
  const calls = dockerFixture(t, true, () => fault(t, 'cron_state', 'UPDATE')), job = await create('失败历史不可写');
  await assert.rejects(runJobNow(job.id), error => error.statusCode === 503 && /Docker fixture disconnected/.test(error.message) && /执行历史.*未.*保存/.test(error.message));
  assert.deepEqual(calls, ['images']);
  assert.match((await getJob(job.id)).pendingRun.observedError, /Docker fixture disconnected/);
  assert.match((await listHistory()).find(item => item.jobId === job.id).observedError, /Docker fixture disconnected/);
});
test('并发完成的计划事件必须引用自己的历史行', async t => {
  dockerFixture(t); const a = await create('并发甲'), b = await create('并发乙');
  // Two deliberately unsupported executors fail without Docker effects. Real
  // prune operations on the same host correctly cannot run concurrently.
  (await getJob(a.id)).type = 'fixture-no-effects'; (await getJob(b.id)).type = 'fixture-no-effects';
  const results = await Promise.allSettled([runJobNow(a.id), runJobNow(b.id)]);
  assert.ok(results.every(result => result.status === 'rejected' && /未知任务类型/.test(result.reason.message)));
  const history = await listHistory();
  const events = db.prepare("SELECT payload FROM event_records WHERE source='cron'").all().map(row => JSON.parse(row.payload)).filter(row => [a.id,b.id].includes(row.jobId));
  assert.equal(events.length, 2);
  for (const event of events) assert.equal(history.find(item => item.id === event.runId)?.jobId, event.jobId);
});
test('HTTP 新建修改删除已保存后，操作历史异常不能返回失败并诱导重复写入', async t => {
  const app = Fastify(); await app.register(cronRoutes, { prefix: '/cron' }); t.after(() => app.close()); fault(t, 'operation_history');
  const response = await app.inject({ method: 'POST', url: '/cron', payload: { name: 'HTTP 新任务', type: 'images-check', cron: '0 0 * * *', enabled: false } });
  assert.equal(response.statusCode, 200); const job = response.json(); warnings(job, 'operation_not_recorded');
  assert.equal((await getJob(job.id)).name, 'HTTP 新任务');
  const updated = await app.inject({ method: 'PUT', url: `/cron/${job.id}`, payload: { name: 'HTTP 已修改' } });
  assert.equal(updated.statusCode, 200); warnings(updated.json(), 'operation_not_recorded'); assert.equal((await getJob(job.id)).name, 'HTTP 已修改');
  const deleted = await app.inject({ method: 'DELETE', url: `/cron/${job.id}` });
  assert.equal(deleted.statusCode, 200); warnings(deleted.json(), 'operation_not_recorded'); assert.equal(await getJob(job.id), null);
});
test('HTTP 执行完成后操作历史失败，返回一次执行的成功与警告', async t => {
  const calls = dockerFixture(t), job = await create('HTTP 清理结果');
  const app = Fastify(); await app.register(cronRoutes, { prefix: '/cron' }); t.after(() => app.close()); fault(t, 'operation_history');
  const response = await app.inject({ method: 'POST', url: `/cron/${job.id}/run` });
  assert.equal(response.statusCode, 200); assert.equal(response.json().ok, true); warnings(response.json(), 'operation_not_recorded');
  assert.deepEqual(calls, ['images','builder']); assert.equal((await getJob(job.id)).lastStatus, 'success');
});
test('HTTP 执行真正失败时操作历史异常不得遮盖原始失败', async t => {
  dockerFixture(t, true); const job = await create('HTTP 清理失败');
  const app = Fastify(); await app.register(cronRoutes, { prefix: '/cron' }); t.after(() => app.close()); fault(t, 'operation_history');
  const response = await app.inject({ method: 'POST', url: `/cron/${job.id}/run` });
  assert.equal(response.statusCode, 503); assert.match(response.json().message, /Docker fixture disconnected/);
  assert.doesNotMatch(response.body, /private-outcome/);
});

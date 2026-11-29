import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/lib/db.js';
import { getDockerForHost } from '../src/services/docker-hosts.js';
import * as cron from '../src/services/cron-scheduler.js';

db.prepare('INSERT OR REPLACE INTO cron_state(id,payload) VALUES(1,?)').run(JSON.stringify({ jobs: [], history: [] }));
const state = () => JSON.parse(db.prepare('SELECT payload FROM cron_state WHERE id=1').get().payload);
const input = name => ({ name, type: 'prune-safe', cron: '* * * * *', enabled: true });
function fixture(t, onEffect = async () => {}) {
  const docker = getDockerForHost('local'), calls = [];
  t.mock.method(docker, 'info', async () => ({ ID: 'durable-cron-engine' }));
  t.mock.method(docker, 'pruneImages', async () => { calls.push('images'); await onEffect(); return { SpaceReclaimed: 0 }; });
  t.mock.method(docker.modem, 'dial', (options, done) => { assert.equal(options.path, '/build/prune?'); calls.push('builder'); done(null, { SpaceReclaimed: 0 }); });
  return { docker, calls };
}
function fault(t) {
  db.exec("CREATE TRIGGER durable_cron_fault BEFORE UPDATE ON cron_state BEGIN SELECT RAISE(ABORT, 'isolated persistence failure'); END");
  t.after(() => db.exec('DROP TRIGGER IF EXISTS durable_cron_fault'));
}
const review = (job, note = '已检查实际节点与文件，保留本次执行证据') => ({ runId: job.pendingRun.id, confirm: 'ACKNOWLEDGE_CRON_RUN', note });

test('执行前已登记持久运行身份，完成只更新自己的历史行', async t => {
  let id, runId;
  const { calls } = fixture(t, async () => {
    const persisted = state(), job = persisted.jobs.find(item => item.id === id);
    assert.equal(job.pendingRun?.status, 'running'); runId = job.pendingRun.id;
    assert.equal(persisted.history.find(item => item.id === runId)?.status, 'running');
    assert.equal(job.pendingRun.trigger, 'manual'); assert.equal(job.pendingRun.target.engineId, 'durable-cron-engine');
  });
  const job = await cron.createJob(input('持久运行')); id = job.id;
  const result = await cron.runJobNow(id);
  assert.equal(result.ok, true); assert.deepEqual(calls, ['images', 'builder']);
  assert.equal((await cron.getJob(id)).pendingRun, null);
  const history = (await cron.listHistory()).filter(item => item.jobId === id);
  assert.equal(history.length, 1); assert.equal(history[0].id, runId); assert.equal(history[0].status, 'success');
});
test('开始记录保存失败时绝不能调用执行器或发布内存运行标记', async t => {
  const { calls } = fixture(t), job = await cron.createJob(input('登记失败')); fault(t);
  await assert.rejects(cron.runJobNow(job.id), error => error.code === 'cron_start_not_saved' && /尚未执行/.test(error.message));
  assert.deepEqual(calls, []); assert.ok(!(await cron.getJob(job.id)).pendingRun); assert.ok(!state().jobs.find(item => item.id === job.id).pendingRun);
});
test('操作完成但结果保存失败时暂停待核对，不允许执行编辑删除绕过', async t => {
  const { calls } = fixture(t, async () => fault(t)), job = await cron.createJob(input('完成记录失败'));
  const result = await cron.runJobNow(job.id);
  assert.equal(result.ok, true); assert.equal(result.requiresReview, true); assert.ok(result.warnings.some(w => w.code === 'run_not_recorded'));
  const blocked = await cron.getJob(job.id);
  assert.equal(blocked.enabled, false); assert.equal(blocked.pendingRun.status, 'outcome_unknown'); assert.equal(blocked.pendingRun.observedStatus, 'success');
  assert.equal(state().jobs.find(item => item.id === job.id).pendingRun.status, 'running');
  db.exec('DROP TRIGGER durable_cron_fault');
  await assert.rejects(cron.runJobNow(job.id), /核对/);
  await assert.rejects(cron.updateJob(job.id, { enabled: true }), /核对/);
  await assert.rejects(cron.updateJob(job.id, { name: '换名绕过' }), /核对/);
  await assert.rejects(cron.deleteJob(job.id), /核对/);
  assert.equal(cron.nextScheduledRun(blocked), null);
  await cron.tick(); assert.deepEqual(calls, ['images', 'builder']);
});
test('核对严格绑定运行身份与说明，保存失败不解除，成功核对不自动启用或重做', async t => {
  const { calls } = fixture(t, async () => fault(t)), job = await cron.createJob(input('人工核对'));
  await cron.runJobNow(job.id); db.exec('DROP TRIGGER durable_cron_fault');
  const pending = await cron.getJob(job.id), payload = review(pending);
  for (const changed of [{ runId: 'stale' }, { confirm: '' }, { note: ' ' }]) await assert.rejects(cron.reconcileJob(job.id, { ...payload, ...changed }, 'fixture-admin'), /核对|确认|说明|记录/);
  fault(t); await assert.rejects(cron.reconcileJob(job.id, payload, 'fixture-admin'), /persistence/);
  assert.equal((await cron.getJob(job.id)).pendingRun.id, payload.runId);
  db.exec('DROP TRIGGER durable_cron_fault');
  const reviewed = await cron.reconcileJob(job.id, payload, 'fixture-admin');
  assert.equal(reviewed.enabled, false); assert.equal(reviewed.pendingRun, null); assert.equal(reviewed.nextRunAt, null);
  const history = (await cron.listHistory()).find(item => item.id === payload.runId);
  assert.equal(history.status, 'outcome_unknown'); assert.equal(history.review.note, payload.note); assert.equal(history.review.actor, 'fixture-admin');
  assert.equal(state().jobs.find(item => item.id === job.id).pendingRun, null);
  await cron.tick(); assert.deepEqual(calls, ['images', 'builder']);
  await assert.rejects(cron.reconcileJob(job.id, payload, 'fixture-admin'), /核对|记录/);
});
test('活跃执行不可提前核对，即便持久运行标记已可见', async t => {
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  fixture(t, async () => { entered(); await new Promise(resolve => { release = resolve; }); });
  const job = await cron.createJob(input('仍在执行')), execution = cron.runJobNow(job.id); await started;
  try { await assert.rejects(cron.reconcileJob(job.id, review(await cron.getJob(job.id)), 'fixture-admin'), /执行|核对/); }
  finally { release(); await execution; }
});
test('历史窗口滚动后未知运行仍阻塞，人工核对恢复原始目标与观察证据', async t => {
  fixture(t, async () => fault(t));
  const job = await cron.createJob(input('等待较久的核对'));
  await cron.runJobNow(job.id); db.exec('DROP TRIGGER durable_cron_fault');
  const pending = (await cron.getJob(job.id)).pendingRun;
  const other = await cron.createJob({ name: '无副作用历史填充', type: 'images-check', cron: '0 0 * * *', enabled: false });
  (await cron.getJob(other.id)).type = 'fixture-no-effects';
  for (let i = 0; i < 201; i++) await assert.rejects(cron.runJobNow(other.id), /未知任务类型/);
  assert.ok(!(await cron.listHistory(200)).some(row => row.id === pending.id));
  assert.equal((await cron.getJob(job.id)).pendingRun.id, pending.id);
  await assert.rejects(cron.runJobNow(job.id), /核对/);
  await cron.reconcileJob(job.id, review(await cron.getJob(job.id)), 'fixture-admin');
  const restored = (await cron.listHistory()).find(row => row.id === pending.id);
  assert.equal(restored.status, 'outcome_unknown'); assert.equal(restored.target.engineId, 'durable-cron-engine');
  assert.equal(restored.observedSummary, pending.observedSummary); assert.ok(restored.observedSummary);
  assert.match(restored.error, /结果未能保存/);
});

import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/lib/db.js';
import Fastify from 'fastify';
import cronRoutes from '../src/routes/cron.js';
import { createJob, updateJob, deleteJob, getJob, listJobs } from '../src/services/cron-scheduler.js';

db.prepare('INSERT OR REPLACE INTO cron_state(id,payload) VALUES(1,?)').run(JSON.stringify({ jobs: [], history: [] }));
const input = name => ({ name, type: 'images-check', cron: '*/5 * * * *', enabled: false });
const saved = () => JSON.parse(db.prepare('SELECT payload FROM cron_state WHERE id=1').get().payload);
function failWrites(t, condition = '1') {
  db.exec(`CREATE TRIGGER cron_save_fault BEFORE UPDATE ON cron_state WHEN ${condition} BEGIN SELECT RAISE(ABORT, 'injected cron persistence failure'); END`);
  t.after(() => db.exec('DROP TRIGGER IF EXISTS cron_save_fault'));
}
test('新建计划保存失败不留可执行的内存幽灵任务，也不随下一次写入落库', async t => {
  const before = await listJobs(), state = saved(); failWrites(t);
  await assert.rejects(createJob({ ...input('未保存新建'), enabled: true }), /injected cron persistence failure/);
  assert.deepEqual(await listJobs(), before); assert.deepEqual(saved(), state);
  db.exec('DROP TRIGGER cron_save_fault');
  const confirmed = await createJob(input('确认新建'));
  assert.deepEqual(saved().jobs.map(job => job.id), [...state.jobs.map(job => job.id), confirmed.id]);
});
test('启用和编辑保存失败保持最后确认的周期、名称与启停状态', async t => {
  const job = await createJob(input('原计划')); const before = structuredClone(await getJob(job.id)), state = saved(); failWrites(t);
  await assert.rejects(updateJob(job.id, { enabled: true, name: '未保存修改', cron: '* * * * *' }), /injected cron persistence failure/);
  assert.deepEqual(await getJob(job.id), before); assert.deepEqual(saved(), state);
  db.exec('DROP TRIGGER cron_save_fault');
  await createJob(input('其它计划'));
  assert.deepEqual(saved().jobs.find(item => item.id === job.id), before);
});
test('停用保存失败仍展示已保存的启用状态，明确要求重试', async t => {
  const job = await createJob({ ...input('原启用计划'), enabled: true }); const before = structuredClone(await getJob(job.id)); failWrites(t);
  await assert.rejects(updateJob(job.id, { enabled: false }), /injected cron persistence failure/);
  assert.deepEqual(await getJob(job.id), before); assert.deepEqual(saved().jobs.find(item => item.id === job.id), before);
});
test('删除保存失败不能从内存隐藏原计划或在后续写入时补删', async t => {
  const job = await createJob(input('保留原计划')); const before = await listJobs(), state = saved(); failWrites(t);
  await assert.rejects(deleteJob(job.id), /injected cron persistence failure/);
  assert.deepEqual(await listJobs(), before); assert.deepEqual(saved(), state);
  db.exec('DROP TRIGGER cron_save_fault');
  await createJob(input('删除失败后新建')); assert.ok(saved().jobs.some(item => item.id === job.id));
});
test('并发成功写入不会夹带另一条失败的计划修改', async t => {
  const a = await createJob(input('计划甲')), b = await createJob(input('计划乙'));
  failWrites(t, "NEW.payload LIKE '%拒绝保存名称%'");
  const results = await Promise.allSettled([updateJob(a.id, { name: '拒绝保存名称' }), updateJob(b.id, { name: '确认修改名称' })]);
  assert.equal(results[0].status, 'rejected'); assert.equal(results[1].status, 'fulfilled');
  assert.equal((await getJob(a.id)).name, '计划甲'); assert.equal((await getJob(b.id)).name, '确认修改名称');
  assert.deepEqual(saved().jobs.map(job => [job.id, job.name]), (await listJobs()).map(job => [job.id, job.name]));
});

test('HTTP 保存失败后重新读取仍是已确认状态，恢复数据库后可正确重试', async t => {
  const app = Fastify(); await app.register(cronRoutes, { prefix: '/cron' }); t.after(() => app.close());
  const created = await app.inject({ method: 'POST', url: '/cron', payload: input('HTTP 原计划') });
  assert.equal(created.statusCode, 200); const job = created.json(); failWrites(t);
  const edited = await app.inject({ method: 'PUT', url: `/cron/${job.id}`, payload: { name: 'HTTP 未保存', enabled: true } });
  assert.equal(edited.statusCode, 400);
  const listed = await app.inject('/cron');
  assert.deepEqual(listed.json().jobs.find(item => item.id === job.id), job);
  const deleted = await app.inject({ method: 'DELETE', url: `/cron/${job.id}` });
  assert.notEqual(deleted.statusCode, 200); assert.ok((await app.inject('/cron')).json().jobs.some(item => item.id === job.id));
  db.exec('DROP TRIGGER cron_save_fault');
  const retried = await app.inject({ method: 'PUT', url: `/cron/${job.id}`, payload: { name: 'HTTP 已确认修改', enabled: true } });
  assert.equal(retried.statusCode, 200); assert.equal(retried.json().enabled, true);
  assert.equal(saved().jobs.find(item => item.id === job.id).name, 'HTTP 已确认修改');
  assert.equal((await app.inject({ method: 'DELETE', url: `/cron/${job.id}` })).statusCode, 200);
});

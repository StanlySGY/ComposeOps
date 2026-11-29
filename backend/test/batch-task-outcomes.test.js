import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import db, { createBackgroundJob, getBackgroundJob, interruptRunningBackgroundJobs } from '../src/lib/db.js';
import { runProjectBatchJob } from '../src/services/background-jobs.js';
import { getObservedBackgroundJob } from '../src/services/deployment-jobs.js';
import { createDeploymentJob, runDeploymentJob } from '../src/services/deployment-jobs.js';

const projects = [{ id: 'batch-first', projectName: 'first' }, { id: 'batch-second', projectName: 'second' }];
const queued = (count = 1) => createBackgroundJob({ id: randomUUID(), type: 'project.batch', action: 'restart', projects: projects.slice(0, count) });
const deps = (run, extras = {}) => ({ findProject: async id => projects.find(project => project.id === id), prepareProjectAction: async project => ({ mode: 'compose', run: (...args) => run(project, ...args) }), recordOperation() {}, ...extras });
const clearFault = () => db.exec('DROP TRIGGER IF EXISTS batch_storage_fault');
test.afterEach(clearFault);

test('完成的批量任务不会再次执行，并发入口也只能认领一次', async () => {
  const job = queued(); let calls = 0, release, started;
  const ready = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const fixture = deps(async () => { calls++; started(); await gate; return 0; });
  const first = runProjectBatchJob(job.id, fixture); await ready;
  const duplicate = runProjectBatchJob(job.id, fixture);
  release(); await first; await duplicate;
  await runProjectBatchJob(job.id, deps(async () => { calls++; return 0; }));
  assert.equal(calls, 1); assert.equal(getBackgroundJob(job.id).status, 'success');
});

test('进程恢复保留批次未知结果，不把中断任务交回执行器', async () => {
  const job = queued(2); let calls = 0;
  interruptRunningBackgroundJobs();
  assert.equal(getBackgroundJob(job.id).result.outcomeUnknown, true);
  assert.equal(getBackgroundJob(job.id).status, 'interrupted');
  await runProjectBatchJob(job.id, deps(async () => { calls++; return 0; }));
  assert.equal(calls, 0);
});

test('真实成功不能因次要操作历史失败而被改记失败，也不重启已处理项目', async () => {
  const job = queued(2); const calls = [];
  await runProjectBatchJob(job.id, deps(async project => { calls.push(project.id); return 0; }, {
    recordOperation() { throw new Error('PASSWORD=synthetic-history-secret'); },
  }));
  const result = getObservedBackgroundJob(job.id);
  assert.deepEqual(calls, projects.map(project => project.id));
  assert.equal(result.status, 'success');
  assert.ok(result.items.every(item => item.status === 'success' && item.exitCode === 0));
  assert.match(result.items[0].output, /操作历史.*未能保存/);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-history-secret/);
});

test('批量输出分流分片脱敏，长日志有界且保留结尾', async () => {
  const job = queued(); const recorded = [];
  await runProjectBatchJob(job.id, deps(async (_project, write) => {
    write('stdout', 'API_'); write('stderr', '独立错误输出\n');
    write('stdout', 'KEY=synthetic-batch-');
    assert.doesNotMatch(JSON.stringify(getObservedBackgroundJob(job.id)), /synthetic-batch/);
    write('stdout', 'secret\n'); write('stdout', '普通日志\n'.repeat(12000) + '保留最后一行\n');
    return 0;
  }, { recordOperation: entry => recorded.push(entry) }));
  const result = getBackgroundJob(job.id);
  assert.ok(recorded[0].detail.length <= 20000);
  assert.match(result.items[0].output, /保留最后一行/);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-batch/);
});

test('结束状态无法保存时停止后续项目并保留未知观察值', async () => {
  const job = queued(2); const calls = [];
  await runProjectBatchJob(job.id, deps(async project => {
    calls.push(project.id);
    db.exec("CREATE TRIGGER batch_storage_fault BEFORE UPDATE ON background_job_items WHEN NEW.status IN ('success','interrupted') BEGIN SELECT RAISE(ABORT,'PASSWORD=synthetic-final-secret'); END");
    return 0;
  }));
  const result = getObservedBackgroundJob(job.id);
  assert.deepEqual(calls, [projects[0].id]);
  assert.equal(result.status, 'interrupted'); assert.equal(result.result.outcomeUnknown, true);
  assert.equal(result.items[0].exitCode, null);
  assert.match(result.items[1].output, /未执行/);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-final-secret/);
});

test('第一项开始记录失败时没有实际操作，第二项也不启动', async () => {
  const job = queued(2); let calls = 0;
  db.exec("CREATE TRIGGER batch_storage_fault BEFORE UPDATE ON background_job_items BEGIN SELECT RAISE(ABORT,'synthetic start storage failure'); END");
  await runProjectBatchJob(job.id, deps(async () => { calls++; return 0; }));
  assert.equal(calls, 0);
  const result = getObservedBackgroundJob(job.id);
  assert.equal(result.result.outcomeUnknown, false); assert.equal(result.result.executionStarted, false);
  assert.ok(result.items.every(item => /未执行/.test(item.output)));
  assert.equal(getBackgroundJob(job.id).items[0].status, 'pending');
});

test('第二项开始保存失败不改写第一项成功证据', async () => {
  const job = queued(2); const calls = [];
  await runProjectBatchJob(job.id, deps(async project => {
    calls.push(project.id);
    db.exec(`CREATE TRIGGER batch_storage_fault BEFORE UPDATE ON background_job_items WHEN NEW.id = ${Number(job.items[1].id)} AND NEW.status = 'running' BEGIN SELECT RAISE(ABORT,'synthetic second start failure'); END`);
    return 0;
  }));
  const result = getObservedBackgroundJob(job.id);
  assert.deepEqual(calls, [projects[0].id]); assert.equal(result.completed, 1);
  assert.equal(result.items[0].status, 'success'); assert.equal(result.items[0].exitCode, 0);
  assert.equal(result.items[1].status, 'interrupted'); assert.match(result.items[1].output, /未执行/);
});

test('临时输出保存失败不会抛入执行器，恢复后保存完整脱敏输出', async () => {
  const job = queued(); let continued = false;
  await runProjectBatchJob(job.id, deps(async (_project, write) => {
    db.exec("CREATE TRIGGER batch_storage_fault BEFORE UPDATE ON background_job_items BEGIN SELECT RAISE(ABORT,'synthetic progress failure'); END");
    write('stdout', 'TOKEN=synthetic-progress-secret\n完成步骤一\n');
    assert.match(getObservedBackgroundJob(job.id).persistenceWarning, /暂未保存/);
    clearFault(); continued = true; write('stdout', '完成步骤二\n'); return 0;
  }));
  const result = getObservedBackgroundJob(job.id);
  assert.equal(continued, true); assert.equal(result.status, 'success');
  assert.match(result.items[0].output, /完成步骤一/); assert.match(result.items[0].output, /完成步骤二/);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-progress-secret/);
  assert.equal(result.persistenceWarning, undefined);
});

test('真实失败与历史异常同时发生时保留原始退出码和原因', async () => {
  const job = queued();
  await runProjectBatchJob(job.id, deps(async (_project, write) => { write('stderr', '真实启动失败\n'); return 17; }, {
    recordOperation() { throw new Error('history unavailable'); },
  }));
  const result = getBackgroundJob(job.id);
  assert.equal(result.status, 'failed'); assert.equal(result.items[0].exitCode, 17);
  assert.match(result.items[0].output, /真实启动失败/); assert.match(result.items[0].output, /操作历史未能保存/);
});

test('执行超时和无退出码都属于未知结果，不启动下一项目', async () => {
  for (const fail of [async () => { throw Object.assign(new Error('remote timeout'), { statusCode: 504 }); }, async () => { throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }); }, async () => null, async () => 124, async () => 137, async () => 143]) {
    const job = queued(2); let calls = 0;
    await runProjectBatchJob(job.id, deps(async () => { calls++; return fail(); }));
    const result = getObservedBackgroundJob(job.id);
    assert.equal(calls, 1); assert.equal(result.result.outcomeUnknown, true);
    assert.equal(result.items[0].exitCode, null); assert.match(result.items[1].output, /未执行/);
  }
});

test('共享观察记录仍隔离两类执行器，单项目部署不能由批量入口误领', async () => {
  let deployed = 0, batched = 0;
  const deployment = createDeploymentJob({ action: 'compose.create', project: projects[0], execute: async () => { deployed++; return { ok: true }; } });
  await runProjectBatchJob(deployment.id, deps(async () => { batched++; return 0; }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(deployed, 1); assert.equal(batched, 0);
  const batch = queued();
  let release, ready;
  const started = new Promise(resolve => { ready = resolve; });
  const pending = runProjectBatchJob(batch.id, deps(async () => { ready(); await new Promise(resolve => { release = resolve; }); return 0; }));
  await started;
  await runDeploymentJob(batch.id, async () => { deployed++; return { ok: true }; });
  release(); await pending;
  assert.equal(deployed, 1);
});

test('批次结束保存失败保留已确认项目，恢复只补存未知终态', async () => {
  const job = queued(2); let calls = 0;
  await runProjectBatchJob(job.id, deps(async () => {
    calls++;
    if (calls === 2) db.exec("CREATE TRIGGER batch_storage_fault BEFORE UPDATE ON background_jobs WHEN NEW.status = 'success' BEGIN SELECT RAISE(ABORT,'synthetic final failure'); END");
    return 0;
  }));
  const result = getObservedBackgroundJob(job.id);
  assert.equal(result.status, 'interrupted'); assert.equal(result.result.observedStatus, 'success');
  assert.ok(result.items.every(item => item.status === 'success'));
  assert.equal(getBackgroundJob(job.id).status, 'running');
  clearFault();
  createDeploymentJob({ action: 'compose.create', project: projects[0], execute: async () => ({ ok: true }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(getBackgroundJob(job.id).status, 'interrupted');
  await runProjectBatchJob(job.id, deps(async () => { calls++; return 0; }));
  assert.equal(calls, 2);
});

test('单项确认结果和总完成数一起回滚，迟到输出不覆写终态', async () => {
  const job = queued(2); let late, calls = 0;
  await runProjectBatchJob(job.id, deps(async (_project, write) => {
    calls++; late = write;
    db.exec("CREATE TRIGGER batch_storage_fault BEFORE UPDATE ON background_jobs WHEN NEW.completed > 0 BEGIN SELECT RAISE(ABORT,'synthetic counter failure'); END");
    return 0;
  }));
  const view = getObservedBackgroundJob(job.id);
  assert.equal(calls, 1); assert.equal(view.result.outcomeUnknown, true);
  assert.notEqual(getBackgroundJob(job.id).items[0].status, 'success');
  late('stdout', '迟到的输出不得写入');
  assert.doesNotMatch(JSON.stringify(getObservedBackgroundJob(job.id)), /迟到的输出/);
});

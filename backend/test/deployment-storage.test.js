import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import Fastify from 'fastify';
import db, { createBackgroundJob, getBackgroundJob } from '../src/lib/db.js';
import * as deployments from '../src/services/deployment-jobs.js';
import { subscribeJobEvents } from '../src/services/job-events.js';
import jobRoutes from '../src/routes/jobs.js';
import wsRoutes from '../src/routes/ws.js';
import { issueSession } from '../src/lib/auth.js';

const project = { id: 'deployment-storage', projectName: 'storage-test', workingDir: '/fixture/storage-test' };
const queued = () => createBackgroundJob({ id: randomUUID(), type: 'project.deploy', action: 'compose.create', projects: [project] });
const observed = id => (deployments.getObservedBackgroundJob || getBackgroundJob)(id);
const fault = (table, when = '') => db.exec(`CREATE TRIGGER deployment_storage_fault BEFORE UPDATE ON ${table} ${when} BEGIN SELECT RAISE(ABORT, 'PASSWORD=synthetic-storage-secret'); END`);
const clearFault = () => db.exec('DROP TRIGGER IF EXISTS deployment_storage_fault');
test.afterEach(clearFault);

test('开始状态保存失败不执行部署，也不让异步拒绝逃逸', async () => {
  const job = queued(); let calls = 0;
  fault('background_job_items', "WHEN NEW.status = 'running'");
  await deployments.runDeploymentJob(job.id, async () => { calls++; return { ok: true }; });
  assert.equal(calls, 0);
  const result = observed(job.id);
  assert.equal(result.status, 'failed');
  assert.equal(result.result.executionStarted, false);
  assert.equal(result.result.outcomeUnknown, false);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-storage-secret/);
});

test('结束保存失败只报告未知结果，保留实际观察值且不重放', async () => {
  const job = queued(); let calls = 0;
  await deployments.runDeploymentJob(job.id, async ({ onOutput }) => {
    calls++; onOutput('stdout', '已完成实际写入\n');
    fault('background_jobs', "WHEN NEW.status = 'success'");
    return { ok: true, filesCreated: true, projectId: project.id };
  });
  const result = observed(job.id);
  assert.equal(result.status, 'interrupted');
  assert.equal(result.result.ok, false);
  assert.equal(result.result.outcomeUnknown, true);
  assert.equal(result.result.observedResult.ok, true);
  assert.equal(result.result.filesCreated, true);
  assert.match(result.items[0].output, /已完成实际写入/);
  assert.equal(getBackgroundJob(job.id).status, 'running');
  assert.equal(getBackgroundJob(job.id).items[0].status, 'running');
  assert.notEqual(getBackgroundJob(job.id).result.ok, true);
  await deployments.runDeploymentJob(job.id, () => { calls++; });
  assert.equal(calls, 1);
});

test('日志、阶段写入失败与订阅者异常不打断执行器，恢复后保存最终结果', async () => {
  const job = queued(); let continued = false, notifications = 0;
  const bad = subscribeJobEvents(() => { throw new Error('observer failed'); });
  const badAsync = subscribeJobEvents(async () => { throw new Error('async observer failed'); });
  const good = subscribeJobEvents(() => { notifications++; });
  try {
    await deployments.runDeploymentJob(job.id, async ({ onOutput, onPhase }) => {
      fault('background_job_items'); onOutput('stdout', '保留日志\n'); clearFault();
      fault('background_jobs'); onPhase({ phase: 'created', filesCreated: true }); clearFault();
      continued = true; return { ok: true };
    });
    const result = observed(job.id);
    assert.equal(continued, true); assert.ok(notifications > 1);
    assert.equal(result.status, 'success');
    assert.match(result.items[0].output, /保留日志/);
    assert.equal(result.result.filesCreated, true);
  } finally { bad(); badAsync(); good(); }
});

test('开始与失败结果都无法保存时，持久状态回滚且观察值禁止本地重放', async () => {
  const job = queued(); let calls = 0;
  fault('background_job_items');
  await deployments.runDeploymentJob(job.id, async () => { calls++; });
  assert.equal(getBackgroundJob(job.id).status, 'queued');
  assert.equal(getBackgroundJob(job.id).items[0].status, 'pending');
  const view = observed(job.id);
  assert.equal(view.status, 'failed'); assert.equal(view.result.executionStarted, false);
  assert.match(view.persistenceWarning, /暂未保存/);
  await deployments.runDeploymentJob(job.id, async () => { calls++; });
  assert.equal(calls, 0);
});

test('创建任务与目标身份一起提交，身份写入失败不能留下孤立队列项', () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM background_jobs').get().n;
  fault('background_jobs');
  assert.throws(() => deployments.createDeploymentJob({ action: 'compose.create', project, hostId: 'local', execute: async () => assert.fail('must not execute') }));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM background_jobs').get().n, before);
});

test('运行中重复入口只执行一次，迟到日志与阶段不能覆写最终记录', async () => {
  const job = queued(); let resolve, started, late, calls = 0;
  const ready = new Promise(r => { started = r; });
  const running = deployments.runDeploymentJob(job.id, callbacks => {
    calls++; late = callbacks; started(); return new Promise(r => { resolve = r; });
  });
  await ready;
  await deployments.runDeploymentJob(job.id, () => { calls++; });
  resolve({ ok: true }); await running;
  late.onOutput('stdout', 'late output'); late.onPhase({ phase: 'late' });
  assert.equal(calls, 1); assert.equal(observed(job.id).status, 'success');
  assert.doesNotMatch(JSON.stringify(observed(job.id)), /late/);
});

test('分流日志跨分片脱敏，结果与错误中的秘密也不进入数据库或观察值', async () => {
  const job = queued();
  await deployments.runDeploymentJob(job.id, async ({ onOutput, onPhase }) => {
    onOutput('stdout', 'API_'); onOutput('stderr', '独立错误流\n');
    onOutput('stdout', 'KEY=deployment-private-');
    assert.doesNotMatch(JSON.stringify(observed(job.id)), /deployment-private/);
    onOutput('stdout', 'value\n');
    onOutput('stdout', '普通日志\n'.repeat(5000) + '最后一行\n');
    onPhase({ phase: 'created', apiKey: 'phase-private-value', note: 'phase-private-value' });
    return { ok: true, token: 'result-private-value', note: 'result-private-value' };
  });
  const saved = getBackgroundJob(job.id);
  assert.doesNotMatch(JSON.stringify(saved), /deployment-private|phase-private|result-private/);
  assert.match(saved.items[0].output, /最后一行/);
  assert.ok(saved.items[0].output.length <= 20000);
});

test('存储失败的终态在列表、详情、部署 SSE、任务 SSE 与 WS 中保持一致', async () => {
  const job = queued();
  await deployments.runDeploymentJob(job.id, async () => {
    fault('background_jobs'); return { ok: true, filesCreated: true };
  });
  const app = Fastify(); await app.register(jobRoutes);
  const raw = () => Object.assign(new EventEmitter(), { frames: [], writeHead() {}, write(value) { this.frames.push(value); }, end() { if (!this.writableEnded) { this.writableEnded = true; this.emit('close'); } } });
  const direct = raw(); deployments.streamDeploymentJob({ raw: direct }, job.id);
  const sseHandlers = new Map(); await jobRoutes({ get: (url, options, handler) => sseHandlers.set(url, handler), post() {} });
  const sse = raw(); await sseHandlers.get('/:id/stream')({ params: { id: job.id } }, { raw: sse });
  const wsHandlers = new Map(); await wsRoutes({ get: (url, options, handler) => wsHandlers.set(url, handler) });
  let cookie; issueSession({ header: (_name, value) => { cookie = value.split(';')[0]; } });
  const socket = Object.assign(new EventEmitter(), { readyState: 1, frames: [], send(value) { this.frames.push(value); }, close() { this.readyState = 3; this.emit('close'); } });
  try {
    await wsHandlers.get('/jobs')(socket, { headers: { cookie }, query: { jobId: job.id } });
    const detail = (await app.inject(`/${job.id}`)).json();
    const list = (await app.inject('/?limit=100')).json().jobs.find(row => row.id === job.id);
    assert.equal(detail.status, 'interrupted'); assert.equal(list.status, 'interrupted');
    assert.equal(detail.result.ok, false); assert.equal(detail.result.outcomeUnknown, true);
    for (const frames of [direct.frames, sse.frames, socket.frames]) {
      assert.match(frames.join(''), /"outcomeUnknown":true/);
      assert.match(frames.join(''), /部署记录保存失败/);
      assert.doesNotMatch(frames.join(''), /synthetic-storage-secret/);
    }
    detail.result.observedResult.ok = 'mutated';
    assert.equal(observed(job.id).result.observedResult.ok, true);
  } finally { sse.emit('close'); socket.close(); await app.close(); }
});

test('存储恢复只补存未知观察记录，不能重做部署或把结果改成成功', async () => {
  const job = queued(); let calls = 0;
  await deployments.runDeploymentJob(job.id, async () => { calls++; fault('background_jobs'); return { ok: true }; });
  clearFault();
  const next = deployments.createDeploymentJob({ action: 'compose.create', project, hostId: 'local', execute: async () => ({ ok: true }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(observed(next.id).status, 'success');
  assert.equal(getBackgroundJob(job.id).status, 'interrupted');
  assert.equal(getBackgroundJob(job.id).result.observedResult.ok, true);
  assert.equal(getBackgroundJob(job.id).result.ok, false);
  assert.equal(observed(job.id).persistenceWarning, undefined);
  await deployments.runDeploymentJob(job.id, () => { calls++; }); assert.equal(calls, 1);
});

test('数据库读取不可用时仍可读取已有未保存观察值，不暴露内部存储错误', async t => {
  const job = queued();
  await deployments.runDeploymentJob(job.id, async () => { fault('background_jobs'); return { ok: true }; });
  const prepare = db.prepare.bind(db);
  t.mock.method(db, 'prepare', sql => {
    if (/FROM background_jobs/.test(sql)) throw new Error('PASSWORD=synthetic-read-secret');
    return prepare(sql);
  });
  const result = observed(job.id);
  assert.equal(result.result.outcomeUnknown, true);
  assert.equal(result.result.observedResult.ok, true);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-read-secret/);
});

test('达到容量时拒绝新部署，保留先前未知记录且不丢弃证据腾位', async () => {
  const bounded = await import('../src/services/deployment-jobs.js?bounded-test');
  const jobs = []; let calls = 0;
  // Reserve the complete budget before the setImmediate runners start.
  // Context creation must succeed, while all status/result updates fail.
  for (let i = 0; i < 100; i++) jobs.push(bounded.createDeploymentJob({ action: 'compose.create', project, hostId: 'local', execute: async () => { calls++; } }));
  fault('background_jobs');
  await new Promise(resolve => setImmediate(resolve));
  assert.throws(() => bounded.createDeploymentJob({ action: 'compose.create', project, execute: async () => { calls++; } }), { statusCode: 503 });
  assert.equal(bounded.getObservedBackgroundJob(jobs[0].id).result.executionStarted, false);
  assert.equal(bounded.getObservedBackgroundJob(jobs.at(-1).id).status, 'failed');
  assert.equal(calls, 0);
});

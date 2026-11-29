import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import test from 'node:test';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deployment-jobs-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { createDeploymentJob, streamDeploymentJob, runDeploymentJob } = await import('../src/services/deployment-jobs.js');
const { getBackgroundJob, createBackgroundJob, interruptRunningBackgroundJobs } = await import('../src/lib/db.js');
const { harvestSecretValues } = await import('../src/lib/secret-redactor.js');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const project = { id: 'test-deploy', projectName: 'demo', workingDir: '/srv/demo' };
async function finished(id) {
  for (let i = 0; i < 100; i++) {
    const job = getBackgroundJob(id);
    if (!['queued', 'running'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('任务未结束');
}
test('创建任务在观察连接断开后继续，结果和脱敏输出可重新读取', async () => {
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  harvestSecretValues('API_KEY=private-deployment-secret');
  const job = createDeploymentJob({ action: 'compose.create', project, hostId: 'local', hostName: 'Local', execute: async ({ onOutput, onPhase }) => {
    calls++; onPhase({ phase: 'starting', projectId: project.id });
    onOutput('stdout', 'private-deployment-');
    await gate;
    onOutput('stdout', 'secret\ncreated\n');
    return { ok: true, directoryCreated: true, filesCreated: true };
  } });
  const raw = Object.assign(new EventEmitter(), { writeHead() {}, write() {}, end() {} });
  streamDeploymentJob({ raw }, job.id);
  raw.emit('close');
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(getBackgroundJob(job.id).items[0].output, /private-deployment-/);
  release();
  const result = await finished(job.id);
  assert.equal(calls, 1); assert.equal(result.status, 'success');
  assert.equal(result.context.hostId, 'local'); assert.equal(result.result.directoryCreated, true);
  assert.match(result.items[0].output, /REDACTED/); assert.doesNotMatch(JSON.stringify(result), /private-deployment-secret/);
});
test('启动恢复将未完成结果标为未知，不自动重放', async () => {
  createBackgroundJob({ id: 'interrupted-deploy', action: 'source.deploy', type: 'project.deploy', projects: [project] });
  interruptRunningBackgroundJobs();
  const job = getBackgroundJob('interrupted-deploy');
  assert.equal(job.status, 'interrupted'); assert.equal(job.result.outcomeUnknown, true);
  await runDeploymentJob(job.id, () => assert.fail('must not replay'));
});
test('创建前失败保留无副作用状态，超时则标为结果未知', async () => {
  for (const unknown of [false, true]) {
    const job = createDeploymentJob({ action: 'compose.create', project, hostId: 'local', execute: async () => { throw Object.assign(new Error('failed'), { statusCode: unknown ? 504 : 409 }); } });
    const result = await finished(job.id);
    assert.equal(result.result.directoryCreated, false);
    assert.equal(result.result.outcomeUnknown, unknown);
    assert.equal(result.status, unknown ? 'interrupted' : 'failed');
  }
});


test('任务保留执行器的结果判定、阶段与次要记录警告', async () => {
  for (const unknown of [false, true]) {
    const job = createDeploymentJob({ action: 'source.deploy', project, hostId: 'local', execute: async () => {
      throw Object.assign(new Error('fixture error'), { statusCode: 504, outcomeUnknown: unknown,
        stage: unknown ? '构建并启动' : '检查仓库', warnings: ['操作历史未保存，请勿仅因此重复部署。'] });
    } });
    const result = await finished(job.id);
    assert.equal(result.status, unknown ? 'interrupted' : 'failed');
    assert.equal(result.result.outcomeUnknown, unknown);
    assert.equal(result.result.stage, unknown ? '构建并启动' : '检查仓库');
    assert.equal(result.result.warnings.length, 1);
  }
});


test('SSE 保留未知退出状态和真实非零退出码，观察不能制造命令结果', async () => {
  for (const result of [{ ok: false, outcomeUnknown: true, code: 124 }, { ok: false, code: 17 }, { ok: true, warnings: ['操作历史未保存'] }]) {
    const job = createDeploymentJob({ action: 'compose.create', project, hostId: 'local', execute: async () => result });
    const persisted = await finished(job.id), frames = [];
    const raw = Object.assign(new EventEmitter(), { writeHead() {}, write(frame) { frames.push(JSON.parse(frame.slice(6))); }, end() {} });
    streamDeploymentJob({ raw }, job.id);
    const expected = result.outcomeUnknown ? null : result.ok ? 0 : 17;
    assert.equal(persisted.items[0].exitCode, expected);
    assert.equal(frames.find(frame => frame.type === 'exit').data.code, expected);
    assert.deepEqual(frames.find(frame => frame.type === 'result').data.warnings, result.warnings);
  }
});

test('抛出异常的执行器仍将真实退出码或未知状态传到任务和 SSE', async () => {
  for (const [metadata, expected, recorded] of [
    [{ exitCode: 17, outcomeUnknown: false }, 17, 17],
    [{ exitCode: 137, outcomeUnknown: true }, null, 137],
    [{ exitCode: null, outcomeUnknown: false }, null, null],
    [{ outcomeUnknown: true }, null, null],
    [{ code: 'SOURCE_DEPLOY_STEP_FAILED', outcomeUnknown: false }, null, null],
    [{ exitCode: 0, outcomeUnknown: false }, null, null],
    [{ exitCode: '17', outcomeUnknown: false }, null, null],
  ]) {
    const job = createDeploymentJob({ action: 'source.deploy', project, hostId: 'local', execute: async () => {
      throw Object.assign(new Error('fixture command failure'), metadata);
    } });
    const persisted = await finished(job.id), frames = [];
    const raw = Object.assign(new EventEmitter(), { writeHead() {}, write(frame) { frames.push(JSON.parse(frame.slice(6))); }, end() {} });
    streamDeploymentJob({ raw }, job.id);
    assert.equal(persisted.items[0].exitCode, expected, JSON.stringify(metadata));
    assert.equal(persisted.result.code, recorded, JSON.stringify(metadata));
    assert.equal(frames.find(frame => frame.type === 'exit').data.code, expected);
    assert.equal(frames.find(frame => frame.type === 'result').data.code, recorded);
  }
});

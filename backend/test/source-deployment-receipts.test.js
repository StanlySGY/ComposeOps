import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import db, { getBackgroundJob, createBackgroundJob } from '../src/lib/db.js';
import { createSourceDeploymentJob, closeUnreceivedSourceDeployment } from '../src/services/source-deployment-jobs.js';

const project = { id: 'source-receipt-test', projectName: 'receipt-test', hostId: 'local', managed: true, mountEnabled: true, editable: true, workingDir: '/srv/receipt-test' };
const input = () => ({ requestId: randomUUID(), expectedHostId: 'local', confirmed: true });
function fixture() {
  const state = { active: 'local', revision: 'revision-a', scans: 0, executions: 0 };
  const deps = { getActiveHostId: () => state.active, getHost: id => ({ id, type: 'local', name: id }),
    hostConnectionRevision: () => state.revision,
    findProject: async () => { state.scans++; return project; },
    runRecordedSourceDeployment: async () => { state.executions++; return { ok: true }; },
  };
  return { state, deps };
}
async function finished(id) {
  for (let i = 0; i < 100; i++) {
    const job = getBackgroundJob(id);
    if (!['queued', 'running'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('job did not finish');
}

test('固定源码请求在并发、完成与节点切换后只创建和执行一次', async () => {
  const body = input(), { deps, state } = fixture();
  const jobs = await Promise.all([createSourceDeploymentJob(project.id, body, deps), createSourceDeploymentJob(project.id, body, deps)]);
  assert.equal(jobs[0].id, 'source-' + body.requestId);
  assert.equal(jobs[1].id, jobs[0].id);
  assert.equal((await finished(jobs[0].id)).status, 'success');
  const scans = state.scans;
  state.active = 'other'; state.revision = 'revision-b';
  assert.equal((await createSourceDeploymentJob(project.id, { ...body, requestId: body.requestId.toUpperCase() }, deps)).id, jobs[0].id);
  assert.equal(state.scans, scans);
  assert.equal(state.executions, 1);
});

test('源码请求绑定项目与节点，冲突拒绝且不能改写原任务', async () => {
  const body = input(), { deps, state } = fixture();
  const original = await createSourceDeploymentJob(project.id, body, deps);
  await finished(original.id);
  for (const [id, next] of [['other-project', body], [project.id, { ...body, expectedHostId: 'other-host' }]]) {
    await assert.rejects(createSourceDeploymentJob(id, next, deps), { code: 'SOURCE_REQUEST_REUSED', statusCode: 422 });
    assert.throws(() => closeUnreceivedSourceDeployment(id, next), { code: 'SOURCE_REQUEST_REUSED' });
  }
  assert.equal(state.executions, 1);
  assert.equal(getBackgroundJob(original.id).status, 'success');
});

test('人工关闭未接收请求原子阻止迟到的扫描完成后派发', async () => {
  const body = input(), { deps, state } = fixture();
  let release;
  deps.findProject = () => new Promise(resolve => { release = () => resolve(project); });
  const pending = createSourceDeploymentJob(project.id, body, deps);
  const closed = closeUnreceivedSourceDeployment(project.id, body);
  release();
  assert.deepEqual(await pending, closed);
  assert.equal(closed.result.requestClosed, true);
  assert.equal(closed.result.executionStarted, false);
  assert.deepEqual(closed.result.notExecutedProjectIds, [project.id]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.executions, 0);
  assert.deepEqual(await createSourceDeploymentJob(project.id, body, deps), closed);
});

test('关闭已接收和运行中的源码任务仅返回原记录，不取消或重做', async () => {
  const body = input(), { deps, state } = fixture();
  let release;
  deps.runRecordedSourceDeployment = () => { state.executions++; return new Promise(resolve => { release = () => resolve({ ok: true }); }); };
  const job = await createSourceDeploymentJob(project.id, body, deps);
  const queued = closeUnreceivedSourceDeployment(project.id, body);
  assert.equal(queued.status, 'queued');
  await new Promise(resolve => setImmediate(resolve));
  const running = closeUnreceivedSourceDeployment(project.id, body);
  assert.equal(running.status, 'running');
  assert.equal(running.result?.requestClosed, undefined);
  release();
  assert.equal((await finished(job.id)).status, 'success');
  assert.equal(state.executions, 1);
});

test('关闭记录存储失败全部回滚，不报告已关闭', () => {
  const body = input();
  db.exec("CREATE TRIGGER source_close_failure BEFORE UPDATE ON background_jobs WHEN NEW.id LIKE 'source-%' AND NEW.result_json LIKE '%requestClosed%' BEGIN SELECT RAISE(FAIL, 'synthetic close failure'); END");
  try { assert.throws(() => closeUnreceivedSourceDeployment(project.id, body), /synthetic close failure/); }
  finally { db.exec('DROP TRIGGER source_close_failure'); }
  assert.equal(getBackgroundJob('source-' + body.requestId), null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM background_job_items WHERE job_id = ?').get('source-' + body.requestId).n, 0);
});

test('扫描前后节点或连接版本改变阻止任务登记', async () => {
  for (const field of ['active', 'revision']) {
    const body = input(), { deps, state } = fixture();
    deps.findProject = async () => { state[field] = 'changed'; return project; };
    await assert.rejects(createSourceDeploymentJob(project.id, body, deps), { code: 'SOURCE_HOST_CHANGED' });
    assert.equal(getBackgroundJob('source-' + body.requestId), null);
    assert.equal(state.executions, 0);
  }
});

test('排队后节点改变阻止执行，逐命令校验同样绑定原连接', async () => {
  for (const atStart of [true, false]) {
    const body = input(), { deps, state } = fixture();
    deps.runRecordedSourceDeployment = async (_project, options) => {
      state.revision = 'changed';
      await options.beforeCommand();
      state.executions++;
      return { ok: true };
    };
    const job = await createSourceDeploymentJob(project.id, body, deps);
    if (atStart) state.active = 'other';
    const result = await finished(job.id);
    assert.equal(result.status, 'failed');
    assert.equal(result.result.outcomeUnknown, false);
    assert.equal(state.executions, 0);
  }
});

test('未纳管、目录不可用、TCP 节点和无效身份不能登记新部署', async () => {
  for (const override of [{ managed: false }, { mountEnabled: false }, { editable: false }]) {
    const body = input(), { deps } = fixture();
    deps.findProject = async () => ({ ...project, ...override });
    await assert.rejects(createSourceDeploymentJob(project.id, body, deps));
    assert.equal(getBackgroundJob('source-' + body.requestId), null);
  }
  const { deps } = fixture(); deps.getHost = id => ({ id, type: 'tcp' });
  await assert.rejects(createSourceDeploymentJob(project.id, input(), deps), { code: 'SOURCE_DEPLOY_UNSUPPORTED' });
  for (const patch of [{ confirmed: false }, { expectedHostId: '' }, { requestId: 'invalid' }]) {
    await assert.rejects(createSourceDeploymentJob(project.id, { ...input(), ...patch }, deps), { code: 'SOURCE_REQUEST_INVALID' });
  }
  assert.throws(() => closeUnreceivedSourceDeployment(project.id, { confirmed: true, expectedHostId: 'local' }), { code: 'SOURCE_REQUEST_INVALID' });
});

test('旧 queued 或 interrupted 源码任务仅返回历史，不自动恢复', async () => {
  const body = input(), { deps, state } = fixture();
  const closed = closeUnreceivedSourceDeployment(project.id, body);
  for (const status of ['queued', 'interrupted']) {
    db.prepare("UPDATE background_jobs SET status = ?, result_json = '{}' WHERE id = ?").run(status, closed.id);
    assert.equal((await createSourceDeploymentJob(project.id, body, deps)).status, status);
  }
  assert.equal(state.scans, 0);
  assert.equal(state.executions, 0);
});

test('普通部署不能伪造未接收关闭记录', () => {
  assert.throws(() => createBackgroundJob({ id: randomUUID(), type: 'project.deploy', action: 'compose.create', projects: [project], unreceived: true }));
});

import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import db, { createBackgroundJob, setProjectPreference, getBackgroundJob, updateBackgroundJob } from '../src/lib/db.js';
import { getActivityDocker, hostConnectionRevision, setActiveHost, upsertHost } from '../src/services/docker-hosts.js';
import { scanProjects, invalidateScanCache } from '../src/services/scanner.js';
import { createProjectBatchJob, runProjectBatchJob } from '../src/services/background-jobs.js';
import { getObservedBackgroundJob } from '../src/services/job-observations.js';
import jobRoutes from '../src/routes/jobs.js';

async function fixture(t) {
  let effects = 0;
  const docker = getActivityDocker();
  t.mock.method(docker, 'listContainers', async () => [{ Id: 'request-fixture', Names: ['/request-fixture'], State: 'running', Labels: {
    'com.docker.compose.project': 'request-fixture', 'com.docker.compose.project.working_dir': '/synthetic-request-fixture',
  } }]);
  t.mock.method(docker, 'getContainer', () => ({ restart: async () => { effects++; }, inspect: async () => ({ State: { Running: true } }) }));
  invalidateScanCache(); const [project] = await scanProjects();
  setProjectPreference(project.id, { managed: true, mountEnabled: false }); invalidateScanCache();
  return { project, effects: () => effects };
}
async function settled(id) {
  for (let i = 0; i < 100; i++) {
    const job = getBackgroundJob(id);
    if (job && !['queued', 'running'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('任务没有结束');
}
test.afterEach(() => { setActiveHost('local'); invalidateScanCache(); });

test('并发相同请求只创建一个持久任务并执行一次，完成后重发也只返回原任务', async t => {
  const f = await fixture(t), requestId = randomUUID(), options = { requestId, expectedHostId: 'local' };
  const jobs = await Promise.all([createProjectBatchJob([f.project.id], 'restart', options), createProjectBatchJob([f.project.id], 'restart', options)]);
  assert.equal(jobs[0].id, 'batch-' + requestId); assert.equal(jobs[1].id, jobs[0].id);
  await settled(jobs[0].id);
  const repeated = await createProjectBatchJob([f.project.id], 'restart', options);
  assert.equal(repeated.id, jobs[0].id); assert.equal(f.effects(), 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM background_jobs WHERE id = ?').get(jobs[0].id).n, 1);
});

test('同一请求标识不得用于另一动作或节点，也不能返回旧任务内容', async t => {
  const f = await fixture(t), requestId = randomUUID();
  const job = await createProjectBatchJob([f.project.id], 'restart', { requestId, expectedHostId: 'local' });
  await settled(job.id);
  for (const [action, host] of [['stop', 'local'], ['restart', 'other']]) {
    await assert.rejects(createProjectBatchJob([f.project.id], action, { requestId, expectedHostId: host }), error => error.statusCode === 422 && error.code === 'BATCH_REQUEST_REUSED');
  }
  assert.equal(f.effects(), 1);
});

test('读取中断任务使用原请求标识，不能因为节点变更或扫描不可用而重启操作', async t => {
  const f = await fixture(t), requestId = randomUUID();
  const job = await createProjectBatchJob([f.project.id], 'restart', { requestId, expectedHostId: 'local' });
  await settled(job.id); updateBackgroundJob(job.id, 'interrupted');
  upsertHost({ id: 'other', name: 'Other', type: 'tcp', host: '127.0.0.1', port: 12345 }); setActiveHost('other');
  const replay = await createProjectBatchJob([f.project.id], 'restart', { requestId, expectedHostId: 'local' });
  assert.equal(replay.id, job.id); assert.equal(replay.status, 'interrupted'); assert.equal(f.effects(), 1);
});

test('提交时节点已变化拒绝创建，不落队列且没有副作用', async t => {
  const f = await fixture(t), requestId = randomUUID();
  await assert.rejects(createProjectBatchJob([f.project.id], 'restart', { requestId, expectedHostId: 'wrong' }), error => error.statusCode === 409);
  assert.equal(getBackgroundJob('batch-' + requestId), null); assert.equal(f.effects(), 0);
});

test('HTTP 校验请求身份，已知任务可通过固定 ID 查询', async t => {
  const f = await fixture(t); const app = Fastify(); await app.register(jobRoutes);
  try {
    const requestId = randomUUID();
    const response = await app.inject({ method: 'POST', url: '/', payload: { projectIds: [f.project.id], action: 'restart', requestId, expectedHostId: 'local' } });
    assert.equal(response.statusCode, 202, response.body); assert.equal(response.json().id, 'batch-' + requestId);
    await settled(response.json().id);
    assert.equal((await app.inject('/batch-' + requestId)).statusCode, 200);
    for (const extra of [{ requestId: '../invalid', expectedHostId: 'local' }, { requestId: randomUUID() }]) {
      const invalid = await app.inject({ method: 'POST', url: '/', payload: { projectIds: [f.project.id], action: 'restart', ...extra } });
      assert.equal(invalid.statusCode, 400, invalid.body);
    }
    assert.equal(f.effects(), 1);
  } finally { await app.close(); }
});

test('扫描过程中切换节点会拒绝创建，即使项目清单已经返回', async t => {
  const f = await fixture(t), requestId = randomUUID();
  const docker = getActivityDocker();
  upsertHost({ id: 'scan-switch', name: 'Scan switch', type: 'tcp', host: '127.0.0.1', port: 12345 });
  t.mock.method(docker, 'listContainers', async () => { setActiveHost('scan-switch'); return []; });
  invalidateScanCache();
  await assert.rejects(createProjectBatchJob([f.project.id], 'restart', { requestId, expectedHostId: 'local' }), error => error.statusCode === 409);
  assert.equal(getBackgroundJob('batch-' + requestId), null); assert.equal(f.effects(), 0);
});

test('请求上下文无法保存时不创建半条任务，也不运行任何命令', async t => {
  const f = await fixture(t), requestId = randomUUID();
  db.exec("CREATE TRIGGER batch_context_fault BEFORE UPDATE OF context_json ON background_jobs BEGIN SELECT RAISE(ABORT,'synthetic context storage failure'); END");
  try {
    await assert.rejects(createProjectBatchJob([f.project.id], 'restart', { requestId, expectedHostId: 'local' }));
    assert.equal(getBackgroundJob('batch-' + requestId), null); assert.equal(f.effects(), 0);
  } finally { db.exec('DROP TRIGGER batch_context_fault'); }
});

test('项目顺序属于请求身份，重复项目 ID 去重后保持首次顺序', async t => {
  const f = await fixture(t), requestId = randomUUID(), options = { requestId, expectedHostId: 'local' };
  const job = await createProjectBatchJob([f.project.id, f.project.id], 'restart', options); await settled(job.id);
  assert.equal((await createProjectBatchJob([f.project.id], 'restart', options)).id, job.id);
  await assert.rejects(createProjectBatchJob([f.project.id, 'another'], 'restart', options), error => error.code === 'BATCH_REQUEST_REUSED');
  assert.equal(f.effects(), 1);
});

test('批次中途切换节点保留第一项结果，下一项不在新节点执行', async () => {
  const context = { hostId: 'local', hostRevision: hostConnectionRevision('local') };
  const projects = [{ id: 'node-first', projectName: 'first' }, { id: 'node-second', projectName: 'second' }];
  const job = createBackgroundJob({ id: randomUUID(), type: 'project.batch', action: 'restart', context, projects });
  upsertHost({ id: 'batch-other', name: 'Other', type: 'tcp', host: '127.0.0.1', port: 12345 });
  const effects = [];
  await runProjectBatchJob(job.id, { findProject: async id => projects.find(project => project.id === id),
    prepareProjectAction: async project => ({ mode: 'containers', run: async () => { effects.push(project.id); return 0; } }),
    recordOperation: async () => { setActiveHost('batch-other'); } });
  const result = getObservedBackgroundJob(job.id);
  assert.deepEqual(effects, ['node-first']); assert.equal(result.items[0].status, 'success');
  assert.equal(result.status, 'interrupted'); assert.equal(result.result.outcomeUnknown, false);
  assert.deepEqual(result.result.notExecutedProjectIds, ['node-second']);
});

test('等待项目扫描期间节点连接配置改变，第一项也不得派发', async () => {
  upsertHost({ id: 'batch-revision', name: 'Revision', type: 'tcp', host: '127.0.0.1', port: 12345 });
  setActiveHost('batch-revision');
  const context = { hostId: 'batch-revision', hostRevision: hostConnectionRevision('batch-revision') };
  const projects = [{ id: 'revision-first', projectName: 'first' }];
  const job = createBackgroundJob({ id: randomUUID(), type: 'project.batch', action: 'restart', context, projects });
  let effects = 0, prepared = 0;
  await runProjectBatchJob(job.id, { findProject: async () => { upsertHost({ id: 'batch-revision', name: 'Revision', type: 'tcp', host: '127.0.0.1', port: 12346 }); return projects[0]; },
    prepareProjectAction: async () => { prepared++; return { mode: 'containers', run: async () => { effects++; return 0; } }; } });
  const result = getObservedBackgroundJob(job.id);
  assert.equal(prepared, 0); assert.equal(effects, 0); assert.equal(result.result.executionStarted, false);
  assert.deepEqual(result.result.notExecutedProjectIds, ['revision-first']);
});

test('并发冲突请求不能借用同一标识执行另一个动作', async t => {
  const f = await fixture(t), requestId = randomUUID(), options = { requestId, expectedHostId: 'local' };
  const [first, conflict] = await Promise.allSettled([
    createProjectBatchJob([f.project.id], 'restart', options),
    createProjectBatchJob([f.project.id], 'stop', options),
  ]);
  assert.equal(first.status, 'fulfilled'); assert.equal(conflict.status, 'rejected');
  assert.equal(conflict.reason.code, 'BATCH_REQUEST_REUSED');
  await settled(first.value.id); assert.equal(f.effects(), 1);
});

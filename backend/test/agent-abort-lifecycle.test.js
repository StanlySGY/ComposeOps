import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { OperationsAgent } from '../src/services/agent/engine.js';
import { createAiSession, getAgentPlan, setSetting, setProjectPreference } from '../src/lib/db.js';
import { getDockerForHost } from '../src/services/docker-hosts.js';
import { invalidateScanCache, scanProjects } from '../src/services/scanner.js';
import { PreconditionChecker } from '../src/services/agent-tool-categories.js';
import { withProjectOperationLock, registerProjectOperationGuard } from '../src/services/project-operation-lock.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function commandFixture() {
  const agent = new OperationsAgent();
  let writes = 0;
  agent.registerTool('test.noop', { readOnly: false, requiredPermission: 'readonly', requiresProject: false,
    confirmationRequired: false, parameters: { type: 'object', properties: {} },
    execute: async () => { writes++; return { ok: true }; } });
  const invoke = signal => agent.executeTool('test.noop', {}, { signal }).catch(error => ({ success: false, error: error.message }));
  return { agent, invoke, writes: () => writes };
}

function fixture(t) {
  const agent = new OperationsAgent();
  agent.tools.clear();
  agent.listTools = () => [];
  setSetting('ai.api_key', 'isolated-abort-key');
  setSetting('ai.base_url', 'http://abort-model.test/v1');
  invalidateScanCache();
  const docker = getDockerForHost('local');
  t.mock.method(docker, 'listContainers', async () => []);
  const model = t.mock.method(globalThis, 'fetch', async url => {
    assert.ok(String(url).startsWith('http://abort-model.test/'));
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '完成' }, finish_reason: 'stop' }], usage: { total_tokens: 10 } }) + '\n\ndata: [DONE]\n\n');
  });
  return { agent, docker, model, context: () => ({ sessionId: createAiSession(), role: 'executor', webSearchEnabled: false, enablePlanReview: false }) };
}

test('进入 Agent 时已经中断的信号不得发送模型请求', async t => {
  const { agent, model, context } = fixture(t);
  const controller = new AbortController();
  controller.abort();
  const events = [];
  const result = await agent.executeWithLoop('已取消的请求', context(), event => events.push(event), controller.signal);
  assert.equal(model.mock.callCount(), 0);
  assert.equal(result.interrupted, true);
  assert.equal(agent.activeExecutions.size, 0);
  assert.ok(events.some(event => event.type === 'interrupted'));
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('自动识别上下文期间中断不能在扫描结束后继续模型请求', async t => {
  const { agent, docker, model, context } = fixture(t);
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  t.mock.method(docker, 'listContainers', async () => { entered(); await blocked; return []; });
  const controller = new AbortController();
  const events = [];
  const pending = agent.executeWithLoop('扫描期间取消', context(), event => events.push(event), controller.signal);
  await started;
  controller.abort();
  release();
  const result = await pending;
  assert.equal(model.mock.callCount(), 0);
  assert.equal(result.interrupted, true);
  assert.equal(agent.activeExecutions.size, 0);
  const planId = events.find(event => event.type === 'loop_started')?.planId;
  if (planId) assert.equal(getAgentPlan(planId).status, 'cancelled');
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('共享上游信号的连续任务完成后释放各自中断监听器', async t => {
  const { agent, context } = fixture(t);
  const controller = new AbortController();
  for (let run = 0; run < 3; run++) {
    const result = await agent.executeWithLoop('合成任务 ' + run, context(), () => {}, controller.signal);
    assert.equal(result.success, true);
    assert.equal(agent.activeExecutions.size, 0);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  }
});

test('事件处理抛错也释放上游监听，不遗留活动执行', async t => {
  const { agent, context } = fixture(t);
  const controller = new AbortController();
  await assert.rejects(agent.executeWithLoop('事件失败', { ...context(), projectId: 'fixture', containerId: 'fixture' }, () => {
    throw new Error('synthetic event failure');
  }, controller.signal), /synthetic event failure/);
  assert.equal(agent.activeExecutions.size, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('单工具入口已经取消时不得派发写入', async () => {
  const { invoke, writes } = commandFixture();
  const controller = new AbortController();
  controller.abort();
  const result = await invoke(controller.signal);
  assert.equal(writes(), 0);
  assert.equal(result.success, false);
});

test('异步前置检查期间取消后不得派发写入', async t => {
  const { invoke, writes } = commandFixture();
  const entered = deferred(), release = deferred();
  t.mock.method(PreconditionChecker, 'check', async () => { entered.resolve(); await release.promise; return { allowed: true }; });
  const controller = new AbortController();
  const pending = invoke(controller.signal);
  await entered.promise;
  controller.abort();
  release.resolve();
  const result = await pending;
  assert.equal(writes(), 0);
  assert.equal(result.success, false);
});

test('等待项目锁时取消，获得锁后也不能再派发写入', async t => {
  const { agent, writes } = commandFixture();
  t.mock.method(getDockerForHost('local'), 'listContainers', async () => [{ Id: 'synthetic-container', Names: ['/synthetic'],
    State: 'running', Labels: { 'com.docker.compose.project': 'synthetic-abort', 'com.docker.compose.project.working_dir': '/tmp/composeops-abort-fixture' } }]);
  invalidateScanCache();
  t.after(invalidateScanCache);
  const project = (await scanProjects('local')).find(row => row.projectName === 'synthetic-abort');
  setProjectPreference(project.id, { managed: true });
  const locked = deferred(), release = deferred(), waiting = deferred();
  const holder = withProjectOperationLock(project.id, async () => { locked.resolve(); await release.promise; });
  await locked.promise;
  t.after(() => { release.resolve(); return holder; });
  const unregister = registerProjectOperationGuard(id => { if (id === project.id) waiting.resolve(); });
  t.after(unregister);
  const controller = new AbortController();
  const pending = agent.executeTool('test.noop', { projectId: project.id }, { signal: controller.signal })
    .catch(error => ({ success: false, error: error.message }));
  await waiting.promise;
  controller.abort();
  release.resolve();
  const result = await pending;
  await holder;
  assert.equal(writes(), 0);
  assert.equal(result.success, false);
});

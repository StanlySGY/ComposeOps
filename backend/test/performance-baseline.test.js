import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { OperationsAgent } from '../src/services/agent/engine.js';
import { getDockerForHost, setActiveHost, upsertHost, deleteHost } from '../src/services/docker-hosts.js';
import { scanProjects, invalidateScanCache } from '../src/services/scanner.js';
import { listPerformanceBaselines, setProjectPreference, createAiSession, getSetting, setSetting } from '../src/lib/db.js';

const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
const good = { cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 1000, online_cpus: 1 }, precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 800 }, memory_stats: { usage: 1024, limit: 2048 }, networks: { eth0: { rx_bytes: 0, tx_bytes: 0 } }, blkio_stats: { io_service_bytes_recursive: [{ op: 'Read', value: 0 }, { op: 'Write', value: 0 }] } };
async function fixture(t, stats = async () => good, count = 1, hostId = 'local') {
  setActiveHost('local'); invalidateScanCache();
  const root = await mkdtemp(path.join(tmpdir(), 'composeops-baseline-')), file = path.join(root, 'compose.yml');
  await writeFile(file, 'services: {}\n');
  const docker = getDockerForHost(hostId);
  const rows = Array.from({ length: count }, (_, i) => ({ Id: 'sample-' + i, Names: ['/sample-' + i], State: 'running', Labels: {
    'com.docker.compose.project': path.basename(root), 'com.docker.compose.project.working_dir': root, 'com.docker.compose.project.config_files': file,
  } }));
  t.mock.method(docker, 'listContainers', async () => rows);
  t.mock.method(docker, 'getContainer', id => ({ stats: options => stats(id, options) }));
  const [project] = await scanProjects(hostId); setProjectPreference(project.id, { managed: true });
  const agent = new OperationsAgent(), before = listPerformanceBaselines().length;
  t.after(async () => { t.mock.timers.reset(); setActiveHost('local'); invalidateScanCache(); await rm(root, { recursive: true, force: true }); });
  return { agent, before, project, capture: (context = {}) => agent.getTool('performance.baseline').execute({ label: 'fixture baseline' }, { hostId, ...context }) };
}

test('性能基线可以在未固定项目的管理员会话执行，保存节点和指标证据', async t => {
  const { agent } = await fixture(t);
  const outcome = await agent.executeTool('performance.baseline', { label: 'global baseline' }, { hostId: 'local' });
  assert.equal(outcome.success, true);
  assert.equal(outcome.result.hostId, 'local');
  assert.equal(outcome.result.snapshot[0].cpuPercent, 50);
  assert.equal(outcome.result.status, 'complete');
});

test('性能基线单容器超时有界，保留其失败并继续采样其他容器', async t => {
  const started = Promise.withResolvers(); let signal;
  const { capture } = await fixture(t, (id, options) => {
    if (id === 'sample-0') { signal = options.abortSignal; started.resolve(); return new Promise(() => {}); }
    return Promise.resolve(good);
  }, 2);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let value;
  const pending = capture().then(result => { value = result; });
  await started.promise; await settle(); t.mock.timers.tick(5001); await settle();
  assert.equal(signal?.aborted, true);
  assert.ok(value, '失去响应的容器不能使整个基线无限等待');
  await pending;
  assert.equal(value.status, 'partial');
  assert.match(value.snapshot.find(item => item.container === 'sample-0').error, /超时/);
  assert.equal(value.snapshot.find(item => item.container === 'sample-1').cpuPercent, 50);
});

test('性能基线取消后停止等待，迟到统计不落库', async t => {
  const started = Promise.withResolvers(); let release, sampleSignal;
  const { capture, before } = await fixture(t, (_id, options) => {
    sampleSignal = options.abortSignal; started.resolve(); return new Promise(resolve => { release = resolve; });
  });
  const controller = new AbortController(); let error;
  const pending = capture({ signal: controller.signal }).catch(value => { error = value; });
  await started.promise; controller.abort(new Error('fixture cancelled')); await settle();
  assert.equal(sampleSignal?.aborted, true);
  assert.match(error?.message || '', /fixture cancelled/);
  release(good); await pending; await settle();
  assert.equal(listPerformanceBaselines().length, before);
});

test('性能基线区分未知指标和真实零值，不将缺数据报告为完整基线', async t => {
  const { capture } = await fixture(t, async () => ({ memory_stats: { usage: 0, limit: 1024 } }));
  const result = await capture();
  assert.equal(result.snapshot[0].memUsage, 0);
  assert.equal(result.snapshot[0].cpuPercent, null);
  assert.equal(result.status, 'partial');
  assert.match(result.note, /缺失|不可用|部分/);
});

test('性能基线固定原节点，切换当前节点不改变已发起采样的归属', async t => {
  const started = Promise.withResolvers(); let release;
  const { capture } = await fixture(t, async () => { started.resolve(); return new Promise(resolve => { release = resolve; }); });
  const other = upsertHost({ name: 'baseline-other', type: 'tcp', host: '127.0.0.1', port: 1 });
  t.after(() => { setActiveHost('local'); deleteHost(other.id); });
  const pending = capture(); await started.promise; setActiveHost(other.id); release(good);
  const result = await pending;
  assert.equal(result.hostId, 'local');
  assert.equal(result.snapshot[0].cpuPercent, 50);
});

test('性能基线最多四路并发，达到总预算后取消未完成请求且不启动剩余请求', async t => {
  let calls = 0, active = 0, peak = 0;
  const started = Promise.withResolvers();
  const { capture } = await fixture(t, (_id, options) => {
    calls++; active++; peak = Math.max(peak, active);
    options.abortSignal?.addEventListener('abort', () => { active--; }, { once: true });
    if (calls === 4) started.resolve();
    return new Promise(() => {});
  }, 20);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let result; const pending = capture().then(value => { result = value; });
  await started.promise;
  for (let i = 0; i < 3; i++) { t.mock.timers.tick(5001); await settle(); }
  assert.ok(result, '总预算耗尽后仍必须返回采样缺失证据'); await pending;
  assert.equal(peak, 4); assert.equal(active, 0); assert.ok(calls <= 12);
  assert.equal(result.status, 'unavailable'); assert.equal(result.counts.unavailable, 20);
});

test('节点连接配置变化取消旧基线，不将旧连接统计保存为新节点数据', async t => {
  const host = upsertHost({ name: 'baseline-revision', type: 'tcp', host: '127.0.0.1', port: 1 });
  t.after(() => deleteHost(host.id));
  const started = Promise.withResolvers(); let release, signal;
  const { capture, before } = await fixture(t, (_id, options) => {
    signal = options.abortSignal; started.resolve(); return new Promise(resolve => { release = resolve; });
  }, 1, host.id);
  let error; const pending = capture().catch(value => { error = value; });
  await started.promise;
  upsertHost({ id: host.id, name: host.name, type: 'tcp', host: '127.0.0.1', port: 2 });
  await settle(); assert.equal(signal.aborted, true); assert.match(error?.message || '', /连接配置已变化/);
  release(good); await pending; assert.equal(listPerformanceBaselines().length, before);
});

test('Agent 执行上下文的停止信号传入采样器，取消不保存基线', async t => {
  const started = Promise.withResolvers();
  const { agent, before } = await fixture(t, () => { started.resolve(); return new Promise(() => {}); });
  const controller = new AbortController();
  const pending = agent.executeTool('performance.baseline', {}, { hostId: 'local' }, [], { signal: controller.signal });
  await started.promise; controller.abort(new Error('用户停止本轮'));
  const outcome = await pending;
  assert.equal(outcome.success, false); assert.match(outcome.error, /用户停止本轮/);
  assert.equal(listPerformanceBaselines().length, before);
});

test('采样只覆盖纳管项目，空范围不伪造正常数据', async t => {
  let calls = 0;
  const { capture, project } = await fixture(t, async () => { calls++; return good; });
  setProjectPreference(project.id, { managed: false });
  const result = await capture();
  assert.equal(calls, 0); assert.equal(result.status, 'empty'); assert.deepEqual(result.snapshot, []);
});

test('大节点的容器数量上限明确报告省略范围', async t => {
  const { capture } = await fixture(t, async () => good, 201);
  const result = await capture();
  assert.equal(result.snapshot.length, 200); assert.equal(result.counts.running, 201);
  assert.equal(result.counts.omitted, 1); assert.equal(result.status, 'partial');
  assert.match(result.note, /1 个超出.*未采样/);
});

test('取消性能基线会关闭真实 Docker HTTP 采样请求，服务端不必先响应', { timeout: 5000 }, async t => {
  const statsStarted = Promise.withResolvers(), statsClosed = Promise.withResolvers();
  const server = http.createServer((request, response) => {
    if (/\/containers\/json/.test(request.url)) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify([{ Id: 'http-baseline', Names: ['/http-baseline'], State: 'running', Labels: {
        'com.docker.compose.project': 'http-baseline', 'com.docker.compose.project.working_dir': '/isolated/baseline', 'com.docker.compose.project.config_files': '/isolated/baseline/compose.yml',
      } }]));
    } else if (/\/stats/.test(request.url)) {
      request.once('close', statsClosed.resolve); statsStarted.resolve();
    } else response.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const host = upsertHost({ name: 'http baseline fixture', type: 'tcp', host: '127.0.0.1', port: server.address().port });
  t.after(() => { deleteHost(host.id); invalidateScanCache(); });
  const [project] = await scanProjects(host.id); setProjectPreference(project.id, { managed: true });
  const before = listPerformanceBaselines().length, controller = new AbortController(), agent = new OperationsAgent();
  const pending = agent.executeTool('performance.baseline', {}, { hostId: host.id }, [], { signal: controller.signal });
  await statsStarted.promise; controller.abort(new Error('停止真实采样'));
  const outcome = await pending; await statsClosed.promise;
  assert.equal(outcome.success, false); assert.match(outcome.error, /停止真实采样/);
  assert.equal(listPerformanceBaselines().length, before);
});

test('共享 Agent 的交错基线各自持有取消信号，停止一个不影响另一个', async t => {
  const started = Promise.withResolvers(); let calls = 0, releaseSecond;
  const { agent, before } = await fixture(t, () => {
    calls++; if (calls === 2) started.resolve();
    return new Promise(resolve => { if (calls === 2) releaseSecond = resolve; });
  });
  const first = new AbortController(), second = new AbortController();
  const a = agent.executeTool('performance.baseline', { label: 'cancelled-run' }, { hostId: 'local' }, [], { signal: first.signal });
  const b = agent.executeTool('performance.baseline', { label: 'surviving-run' }, { hostId: 'local' }, [], { signal: second.signal });
  await started.promise; first.abort(new Error('只停止第一条')); releaseSecond(good);
  const [failed, succeeded] = await Promise.all([a, b]);
  assert.equal(failed.success, false); assert.equal(succeeded.success, true);
  assert.equal(succeeded.result.label, 'surviving-run'); assert.equal(second.signal.aborted, false);
  assert.equal(listPerformanceBaselines().length, before + 1);
});

test('真实 Tool Loop 收到停止后取消正在执行的性能基线，取消不被写为成功快照', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(); let statsSignal;
  const { agent, before } = await fixture(t, (_id, options) => {
    statsSignal = options.abortSignal; started.resolve(); return new Promise(() => {});
  });
  const config = ['ai.api_key', 'ai.base_url', 'ai.channels'].map(key => [key, getSetting(key, '')]);
  t.after(() => config.forEach(([key, value]) => setSetting(key, value)));
  setSetting('ai.channels', JSON.stringify([{ id: 'baseline-fixture', name: '隔离测试', enabled: true, supportsTools: true,
    apiKey: 'isolated-test-key', baseUrl: 'http://baseline.test/v1', model: 'fixture-model' }]));
  const tool = agent.getTool('performance.baseline');
  agent.tools.clear(); agent.tools.set('performance.baseline', tool);
  agent.listTools = () => [...agent.tools.values()];
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.ok(String(url).startsWith('http://baseline.test/')); requests++;
    const delta = requests === 1 ? { tool_calls: [{ index: 0, id: 'discover', function: { name: 'tool.search', arguments: '{"query":"performance.baseline"}' } }] }
      : { tool_calls: [{ index: 0, id: 'sample', function: { name: 'performance.baseline', arguments: '{}' } }] };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: 'tool_calls' }], usage: { total_tokens: 50 } }) + '\n\ndata: [DONE]\n\n');
  });
  const controller = new AbortController(), events = [];
  const pending = agent.executeWithLoop('记录性能基线', { sessionId: createAiSession(), role: 'executor', hostId: 'local', webSearchEnabled: false, enablePlanReview: false }, event => events.push(event), controller.signal);
  await Promise.race([started.promise, pending.then(result => { throw new Error('未进入采样就结束：' + JSON.stringify({ success: result.success, content: result.finalContent, events: events.map(event => ({ type: event.type, tool: event.tool, content: event.content })) })); })]);
  controller.abort(new Error('停止本轮基线'));
  await pending;
  assert.equal(statsSignal.aborted, true); assert.equal(requests, 2);
  assert.equal(listPerformanceBaselines().length, before);
  assert.ok(events.some(event => event.type === 'tool_result' && event.tool === 'performance.baseline' && event.result.success === false));
});

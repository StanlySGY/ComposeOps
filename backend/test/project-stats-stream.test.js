import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Fastify from 'fastify';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setProjectPreference } from '../src/lib/db.js';
import projectsRoutes from '../src/routes/projects.js';
import { getDockerForHost, setActiveHost, upsertHost, deleteHost } from '../src/services/docker-hosts.js';
import { invalidateScanCache, scanProjects } from '../src/services/scanner.js';

let route, legacyRoute;
await projectsRoutes({ get(url, options, handler) { if (url === '/:id/stats/stream') legacyRoute = handler; }, put() {}, patch() {}, delete() {}, post(url, options, handler) { if (url === '/stats/stream') route = handler; } });
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
class Output extends EventEmitter {
  constructor(blocked = false) { super(); this.blocked = blocked; this.frames = []; this.destroyed = false; this.writableEnded = false; this.headersFlushed = false; }
  writeHead() {}
  flushHeaders() { this.headersFlushed = true; }
  write(frame) { this.frames.push(frame); this.emit('frame', frame); return !this.blocked; }
  end() { if (this.writableEnded) return; this.writableEnded = true; this.emit('finish'); this.emit('close'); }
  destroy() { if (this.destroyed) return; this.destroyed = true; this.emit('close'); }
}
async function fixture(t, listContainers, ids = ['missing'], blocked = false) {
  setActiveHost('local'); invalidateScanCache();
  t.mock.method(getDockerForHost('local'), 'listContainers', listContainers);
  const raw = new Output(blocked);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(() => { raw.destroy(); t.mock.timers.reset(); invalidateScanCache(); });
  await route({ body: { projectIds: ids, interval: 1000 } }, { raw });
  return raw;
}

test('项目指标流立即刷新响应头，慢扫描期间发送心跳且关闭后停止', async t => {
  const raw = await fixture(t, () => new Promise(() => {}));
  assert.equal(raw.headersFlushed, true);
  t.mock.timers.tick(15_001); await settle();
  assert.ok(raw.frames.some(frame => frame.includes('heartbeat')));
  raw.destroy(); const count = raw.frames.length;
  t.mock.timers.tick(120_000); await settle();
  assert.equal(raw.frames.length, count);
});

async function managedFixture(t, { legacy = true, blocked = false, stats = async () => ({}) } = {}) {
  setActiveHost('local'); invalidateScanCache();
  const root = await mkdtemp(path.join(tmpdir(), 'composeops-legacy-stats-')), file = path.join(root, 'compose.yml');
  await writeFile(file, 'services: {}\n');
  const state = { rows: [{ Id: 'original-container', Names: ['/original-container'], State: 'running', Labels: {
    'com.docker.compose.project': path.basename(root), 'com.docker.compose.project.working_dir': root, 'com.docker.compose.project.config_files': file,
  } }] };
  const docker = getDockerForHost('local');
  t.mock.method(docker, 'listContainers', async () => state.rows);
  t.mock.method(docker, 'getContainer', id => ({ stats: options => stats(id, options) }));
  const [project] = await scanProjects('local'); setProjectPreference(project.id, { managed: true });
  const raw = new Output(blocked);
  const firstFrame = new Promise(resolve => raw.once('frame', resolve));
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(async () => { raw.destroy(); t.mock.timers.reset(); setActiveHost('local'); invalidateScanCache(); await rm(root, { recursive: true, force: true }); });
  await (legacy ? legacyRoute({ params: { id: project.id }, query: { interval: 1000 } }, { raw })
    : route({ body: { projectIds: [project.id], interval: 1000 } }, { raw }));
  return { raw, state, project, firstFrame };
}

test('兼容指标接口立即发送响应头，断连取消采样且不写迟到帧', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(); let signal, release;
  const { raw } = await managedFixture(t, { stats: (_id, options) => {
    signal = options.abortSignal; started.resolve(); return new Promise(resolve => { release = resolve; });
  } });
  await started.promise;
  assert.equal(raw.headersFlushed, true);
  assert.ok(signal); raw.destroy(); assert.equal(signal.aborted, true);
  const count = raw.frames.length; release({}); await settle();
  t.mock.timers.tick(60_001); await settle(); assert.equal(raw.frames.length, count);
});

test('兼容指标接口采样超时会取消并在下一轮恢复，保留旧帧格式', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(); let signal, calls = 0;
  const { raw } = await managedFixture(t, { stats: (_id, options) => {
    calls += 1;
    if (calls === 1) { signal = options.abortSignal; started.resolve(); return new Promise(() => {}); }
    return Promise.resolve({ memory_stats: { usage: 1024, limit: 2048 } });
  } });
  await started.promise; t.mock.timers.tick(5001); await settle();
  assert.equal(signal?.aborted, true);
  t.mock.timers.tick(1001); await settle();
  const frames = raw.frames.filter(frame => frame.startsWith('data:')).map(frame => JSON.parse(frame.slice(6)));
  assert.equal(calls, 2);
  assert.equal(frames.at(-1).type, 'stats'); assert.equal(frames.at(-1).data[0].containerId, 'original-container');
  assert.equal('projectId' in frames.at(-1), false);
});

for (const legacy of [true, false]) test(`${legacy ? '兼容' : '多项目'}指标接口切换节点立即关闭并取消采样`, { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(); let signal;
  const { raw } = await managedFixture(t, { legacy, stats: (_id, options) => {
    signal = options.abortSignal; started.resolve(); return new Promise(() => {});
  } });
  await started.promise;
  const other = upsertHost({ name: 'stats-other', type: 'tcp', host: '127.0.0.1', port: 1 });
  t.after(() => deleteHost(other.id));
  setActiveHost(other.id);
  assert.equal(raw.writableEnded, true);
  assert.equal(signal?.aborted, true);
});

test('兼容指标接口重建容器后刷新身份，不继续显示旧容器', { timeout: 5000 }, async t => {
  const { raw, state, firstFrame } = await managedFixture(t);
  assert.match(await firstFrame, /original-container/); await settle();
  state.rows = [{ ...state.rows[0], Id: 'replacement-container', Names: ['/replacement-container'] }];
  invalidateScanCache();
  const nextFrame = new Promise(resolve => raw.once('frame', resolve));
  t.mock.timers.tick(1001); const frame = await nextFrame;
  assert.match(frame, /replacement-container/); assert.doesNotMatch(frame, /original-container/);
});

test('兼容指标接口慢客户端的心跳队列有界，超限销毁连接并取消采样', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(); let signal;
  const { raw } = await managedFixture(t, { blocked: true, stats: (_id, options) => {
    signal = options.abortSignal; started.resolve(); return new Promise(() => {});
  } });
  await started.promise;
  t.mock.timers.tick(15_000 * 6000); await settle();
  assert.equal(raw.destroyed, true); assert.equal(signal?.aborted, true);
  assert.equal(raw.frames.length, 1);
});

test('兼容指标接口初始扫描中切换节点，只返回一次冲突且不建立流', { timeout: 5000 }, async t => {
  const { raw, state, project } = await managedFixture(t); raw.destroy();
  const started = Promise.withResolvers(), scan = Promise.withResolvers();
  t.mock.method(getDockerForHost('local'), 'listContainers', () => { started.resolve(); return scan.promise; });
  invalidateScanCache();
  const output = new Output(), responses = [];
  const reply = { raw: output, code(status) { this.status = status; return this; }, send(body) { responses.push({ status: this.status, body }); } };
  const pending = legacyRoute({ params: { id: project.id }, query: {} }, reply);
  await started.promise;
  const other = upsertHost({ name: 'stats-preflight-other', type: 'tcp', host: '127.0.0.1', port: 1 });
  t.after(() => deleteHost(other.id)); setActiveHost(other.id); scan.resolve(state.rows);
  await pending;
  assert.equal(responses.length, 1); assert.equal(responses[0].status, 409);
  assert.equal(output.headersFlushed, false); assert.deepEqual(output.frames, []);
});

test('兼容指标接口仍拒绝未纳管和不存在项目', { timeout: 5000 }, async t => {
  const { raw, project } = await managedFixture(t); raw.destroy();
  setProjectPreference(project.id, { managed: false });
  for (const [id, expected] of [[project.id, 403], ['missing', 404]]) {
    const output = new Output(); let status;
    const reply = { raw: output, code(value) { status = value; return this; }, send() {} };
    await legacyRoute({ params: { id }, query: {} }, reply);
    assert.equal(status, expected); assert.equal(output.headersFlushed, false);
  }
});

for (const legacy of [true, false]) test(`${legacy ? '兼容' : '多项目'}指标通过真实 HTTP 建连与断连释放采样`, { timeout: 5000 }, async t => {
  const { raw, project, firstFrame } = await managedFixture(t);
  await firstFrame; raw.destroy(); t.mock.timers.reset();
  const started = Promise.withResolvers(), aborted = Promise.withResolvers();
  t.mock.method(getDockerForHost('local'), 'getContainer', () => ({ stats: ({ abortSignal }) => {
    started.resolve();
    abortSignal.addEventListener('abort', () => aborted.resolve(), { once: true });
    return new Promise(() => {});
  } }));
  const app = Fastify({ logger: false });
  t.after(async () => { app.server.closeAllConnections(); await app.close(); });
  await app.register(projectsRoutes, { prefix: '/projects' });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const controller = new AbortController(); t.after(() => controller.abort());
  const base = `http://127.0.0.1:${app.server.address().port}/projects`;
  const response = await fetch(legacy ? `${base}/${project.id}/stats/stream` : `${base}/stats/stream`, {
    signal: controller.signal,
    ...(legacy ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectIds: [project.id] }) }),
  });
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /text\/event-stream/);
  await started.promise; controller.abort(); await aborted.promise;
});

test('指标客户端持续不读取时，队列有界并关闭该连接', async t => {
  const ids = Array.from({ length: 1000 }, (_, index) => 'missing-project-' + index);
  const raw = await fixture(t, async () => [], ids, true);
  for (let i = 0; i < 15; i++) { await settle(); t.mock.timers.tick(1001); }
  await settle();
  assert.equal(raw.destroyed, true);
  assert.equal(raw.frames.length, 1);
});


test('关闭项目指标流时取消在途 Docker 采样，迟到结果不再写入', { timeout: 5000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'composeops-stats-stream-')), file = path.join(root, 'compose.yml');
  await writeFile(file, 'services: {}\n'); t.after(() => rm(root, { recursive: true, force: true }));
  const docker = getDockerForHost('local');
  const rows = [{ Id: 'stats-container', Names: ['/stats-container'], State: 'running', Labels: {
    'com.docker.compose.project': path.basename(root), 'com.docker.compose.project.working_dir': root, 'com.docker.compose.project.config_files': file,
  } }];
  t.mock.method(docker, 'listContainers', async () => rows);
  invalidateScanCache(); const [project] = await scanProjects('local'); setProjectPreference(project.id, { managed: true });
  let signal, release;
  const started = Promise.withResolvers();
  t.mock.method(docker, 'getContainer', () => ({ stats: ({ abortSignal }) => { signal = abortSignal; started.resolve(); return new Promise(resolve => { release = resolve; }); } }));
  const raw = await fixture(t, async () => rows, [project.id]);
  // Filesystem scanning may need more than twenty event-loop turns under load.
  // Synchronize on the actual operation; keep the assertion and a test deadline.
  await started.promise;
  assert.ok(signal); raw.destroy();
  assert.equal(signal.aborted, true);
  const count = raw.frames.length;
  release({}); await settle(); t.mock.timers.tick(60_001); await settle();
  assert.equal(raw.frames.length, count);
});

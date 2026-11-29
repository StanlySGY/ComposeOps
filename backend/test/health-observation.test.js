import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { probePublicHealth, startHealthObservation, observationPassed } from '../../scripts/lib/health-observation.mjs';
const server = createServer((req, res) => {
  if (req.url === '/slow-headers') return;
  if (req.url === '/slow-body') { res.writeHead(200); res.write('{"status":'); return; }
  if (req.url === '/redirect') { res.writeHead(302, { Location: '/ok' }); res.end(); return; }
  if (req.url === '/large') { res.end('x'.repeat(65537)); return; }
  if (req.url === '/error') { res.writeHead(503); res.end('PASSWORD=do-not-store http://private-target'); return; }
  if (req.url === '/bad-json') { res.end('PASSWORD=do-not-store'); return; }
  res.end(JSON.stringify(req.url === '/missing' ? {} : { status: req.url === '/degraded' ? 'degraded' : 'ok' }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}`;
test.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

test('真实 HTTP 探测区分状态、格式、异常、重定向和体积，结果不包含响应正文', async () => {
  for (const [route, code, status] of [['ok','ok',200],['error','http_error',503],['redirect','http_error',302],['bad-json','invalid_json',200],['missing','invalid_body',200],['degraded','unhealthy',200],['large','response_limit',200]]) {
    const result = await probePublicHealth(`${url}/${route}`);
    assert.equal(result.code, code); assert.equal(result.httpStatus, status); assert.equal(result.ok, code === 'ok');
    assert.ok(result.latencyMs >= 0); assert.doesNotMatch(JSON.stringify(result), /do-not-store|private-target/);
  }
});
test('统一期限涵盖连接和响应体，超时保留阶段并释放连接', async () => {
  for (const [route, stage] of [['slow-headers','request'],['slow-body','body']]) {
    const result = await probePublicHealth(`${url}/${route}`, { timeoutMs: 60 });
    assert.equal(result.code, 'timeout'); assert.equal(result.stage, stage); assert.ok(result.latencyMs >= 40); assert.ok(result.latencyMs < 2000);
  }
});
test('网络故障只保存允许的错误码，错误链及凭据不进入证据', async () => {
  const result = await probePublicHealth(`${url}/ok`, { fetcher: async () => { throw new Error('private URL PASSWORD=hidden', { cause: Object.assign(new Error('private ip'), { code: 'ECONNRESET' }) }); } });
  assert.equal(result.code, 'network_error'); assert.equal(result.networkCode, 'ECONNRESET'); assert.equal(result.stage, 'request');
  assert.doesNotMatch(JSON.stringify(result), /hidden|private/);
  const unsafe = await probePublicHealth('https://user:secret@example.test/health'); assert.equal(unsafe.code, 'invalid_url'); assert.doesNotMatch(JSON.stringify(unsafe), /secret|example.test/);
});
test('时钟倒退不产生负延迟，调度延迟独立保存', async () => {
  let wall = 1000, mono = 100;
  const result = await probePublicHealth(`${url}/ok`, { now: () => wall, monotonic: () => mono, scheduleDelayMs: 125, fetcher: async () => { wall = 900; mono = 140; return new Response('{"status":"ok"}'); } });
  assert.equal(result.latencyMs, 40); assert.equal(result.scheduleDelayMs, 125); assert.equal(result.at, 900);
});
test('收尾等待最后请求并记录迟到失败，停止后不能再调度或发布 running', async () => {
  let finishProbe, tick, updates = 0;
  const observer = startHealthObservation('fixture', { probe: () => new Promise(resolve => { finishProbe = resolve; }), onUpdate: () => { updates++; }, setTimer: fn => { tick = fn; return 1; }, clearTimer: () => {} });
  await Promise.resolve(); let stopped = false;
  const final = observer.stop().then(state => { stopped = true; return state; });
  await Promise.resolve(); assert.equal(stopped, false); assert.equal(observer.state.pending, 1);
  tick(); assert.equal(observer.state.checks, 1);
  finishProbe({ at: Date.now(), ok: false, code: 'timeout', latencyMs: 10 });
  const state = await final; assert.equal(state.pending, 0); assert.equal(state.completed, 1); assert.equal(state.failures.length, 1); assert.equal(updates, 0);
  assert.equal(observationPassed({ interrupted: false, exitCode: 0, elapsedSeconds: 86401, requiredSeconds: 86400, soakStatus: 'passed', health: state }), false);
});
test('延迟调度记录漏检周期，不堆积请求且不能宣称连续观察通过', async () => {
  let clock = 0, tick, finishProbe;
  const observer = startHealthObservation('fixture', { intervalMs: 100, monotonic: () => clock, probe: () => new Promise(resolve => { finishProbe = resolve; }), setTimer: fn => { tick = fn; return 1; }, clearTimer: () => {} });
  await Promise.resolve(); clock = 350; tick();
  assert.equal(observer.state.missedIntervals, 3); assert.equal(observer.state.checks, 1); assert.equal(observer.state.maxScheduleDelayMs, 250);
  finishProbe({ ok: true, latencyMs: 350 }); const state = await observer.stop();
  assert.equal(observationPassed({ exitCode: 0, elapsedSeconds: 86401, requiredSeconds: 86400, soakStatus: 'passed', health: state }), false);
});
test('只有完整时长、完整探测且无失败/漏检才通过，中断和不足时长不放宽', async () => {
  const health = { checks: 1440, completed: 1440, pending: 0, failures: [], missedIntervals: 0 };
  const input = { exitCode: 0, elapsedSeconds: 86400, requiredSeconds: 86400, soakStatus: 'passed', health };
  assert.equal(observationPassed(input), true);
  for (const patch of [{ interrupted: true },{ elapsedSeconds: 86399 },{ exitCode: 1 },{ soakStatus: 'running' },{ health: { ...health, pending: 1 } },{ health: { ...health, completed: 1439 } }]) assert.equal(observationPassed({ ...input, ...patch }), false);
});
test('无健康地址时可显式只测隔离负载，探测器意外异常仍记录失败', async () => {
  const disabled = startHealthObservation(undefined);
  const empty = await disabled.stop(); assert.equal(empty.checks, 0); assert.equal(empty.pending, 0);
  const broken = startHealthObservation('fixture', { probe: async () => { throw new Error('PASSWORD=hidden'); }, setTimer: () => 1, clearTimer() {} });
  const result = await broken.stop(); assert.equal(result.completed, 1); assert.equal(result.failures[0].code, 'observer_error');
  assert.doesNotMatch(JSON.stringify(result), /hidden|PASSWORD/);
});

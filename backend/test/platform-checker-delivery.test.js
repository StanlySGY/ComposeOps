import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { runCheckerOnce } from '../../scripts/platform-checker.mjs';

async function fixture(t, notify) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'checker-delivery-'));
  let clock = Date.now();
  const requests = [];
  const server = http.createServer(async (request, response) => {
    if (request.url === '/health') {
      response.writeHead(503, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ status: 'degraded', stale: false, at: clock }));
      return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ body: JSON.parse(body), key: request.headers['idempotency-key'] });
    notify(response, requests.length, clock);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(folder, { recursive: true, force: true }); });
  const address = `http://127.0.0.1:${server.address().port}`;
  const config = { url: address + '/health', tokenFile: path.join(folder, 'token'), stateFile: path.join(folder, 'state.json'), webhookUrl: address + '/notify', location: 'same-host' };
  await writeFile(config.tokenFile, 'a'.repeat(64), { mode: 0o600 });
  return { config, requests, async run(options = {}) { clock += 30000; return runCheckerOnce(config, { now: () => clock, ...options }); } };
}

test('独立检查器收到请求后回执丢失不自动重发，重载状态保留未知', async t => {
  const target = await fixture(t, response => response.destroy());
  await target.run(); await target.run();
  let result = await target.run();
  assert.equal(result.transitions[0].notification, 'outcome_unknown');
  for (let i = 0; i < 8; i++) result = await target.run();
  assert.equal(target.requests.length, 1);
  assert.equal(result.transitions[0].attempts, 1);
  assert.equal(JSON.parse(await readFile(target.config.stateFile, 'utf8')).transitions[0].notification, 'outcome_unknown');
});

test('独立检查器永久拒绝停止重试', async t => {
  const target = await fixture(t, response => response.writeHead(401).end());
  await target.run(); await target.run();
  const result = await target.run();
  assert.equal(result.transitions[0].notification, 'failed');
  for (let i = 0; i < 8; i++) await target.run();
  assert.equal(target.requests.length, 1);
});

test('独立检查器临时拒绝重试保持事件 ID 与通知正文不变', async t => {
  const target = await fixture(t, (response, calls) => response.writeHead(calls === 1 ? 503 : 204).end());
  await target.run(); await target.run();
  assert.equal((await target.run()).transitions[0].notification, 'retry');
  await target.run();
  assert.equal((await target.run()).transitions[0].notification, 'sent');
  assert.equal(target.requests.length, 2);
  assert.equal(target.requests[0].key, target.requests[1].key);
  assert.deepEqual(target.requests[0].body, target.requests[1].body);
});

test('独立检查器不把成功回执后的响应清理异常当作重试', async t => {
  const target = await fixture(t, response => response.writeHead(204).end());
  let calls = 0;
  const fetcher = (url, options) => {
    if (String(url).endsWith('/health')) return fetch(url, options);
    calls++;
    return new Response(new ReadableStream({ cancel() { throw new Error('cleanup failed'); } }), { status: 200 });
  };
  await target.run({ fetcher }); await target.run({ fetcher });
  assert.equal((await target.run({ fetcher })).transitions[0].notification, 'sent');
  for (let i = 0; i < 8; i++) await target.run({ fetcher });
  assert.equal(calls, 1);
});

for (const format of ['seconds', 'date']) test(`独立检查器 ${format} 冷却窗口持久化，窗口内只继续健康检查`, async t => {
  const target = await fixture(t, (response, calls, clock) => {
    if (calls === 1) response.writeHead(429, { 'Retry-After': format === 'seconds' ? '120' : new Date(clock + 120000).toUTCString() }).end();
    else response.writeHead(204).end();
  });
  await target.run(); await target.run();
  const result = await target.run();
  assert.equal(result.transitions[0].notification, 'retry');
  assert.ok(result.transitions[0].nextAt - result.observedAt > 119000);
  for (let i = 0; i < 3; i++) await target.run();
  assert.equal(target.requests.length, 1);
  const after = await target.run(); assert.equal(after.transitions[0].notification, 'sent');
  assert.equal(target.requests.length, 2);
  assert.deepEqual(target.requests[0], target.requests[1]);
});

test('独立检查器无法表示的冷却时间不溢出后立即重发', async t => {
  const target = await fixture(t, response => response.writeHead(429, { 'Retry-After': '9'.repeat(100) }).end());
  await target.run(); await target.run();
  assert.equal((await target.run()).transitions[0].notification, 'failed');
  for (let i = 0; i < 8; i++) await target.run();
  assert.equal(target.requests.length, 1);
});

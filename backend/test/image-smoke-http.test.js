import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { readSmokeResponse, waitForImageHealth } from '../../scripts/lib/image-smoke-http.mjs';

const moduleUrl = new URL('../../scripts/lib/image-smoke-http.mjs', import.meta.url).href;
const script = fileURLToPath(new URL('../../scripts/image-smoke.mjs', import.meta.url));
const server = createServer((req, res) => {
  if (req.url === '/headers-stall') return;
  if (req.url === '/body-stall') { res.writeHead(200); res.write('{"status":'); return; }
  if (req.url === '/redirect') { res.writeHead(302, { Location: '/health' }); res.end(); return; }
  if (req.url === '/large') { res.end('密'.repeat(30000)); return; }
  res.setHeader('Set-Cookie', 'test-session=fixture; HttpOnly');
  res.end('{"status":"ok","message":"健康"}');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

test('实际 HTTP 读取完整中文响应、会话头和重定向状态，不跟随重定向', async () => {
  const response = await readSmokeResponse(base + '/health');
  assert.equal(JSON.parse(response.text).message, '健康');
  assert.equal(response.cookie, 'test-session=fixture');
  assert.equal((await readSmokeResponse(base + '/redirect', { statusOnly: true })).status, 302);
});

test('响应头、响应体停滞共享期限，UTF-8 字节超限失败且不返回部分正文', async () => {
  for (const route of ['/headers-stall', '/body-stall']) {
    const started = performance.now();
    await assert.rejects(readSmokeResponse(base + route, { timeoutMs: 80 }), { code: 'IMAGE_HTTP_TIMEOUT' });
    assert.ok(performance.now() - started < 2000);
  }
  await assert.rejects(readSmokeResponse(base + '/large', { maxBytes: 65536 }), { code: 'IMAGE_HTTP_RESPONSE_LIMIT' });
});

test('单独子进程中失联传输和不结束的响应体均按期限失败并执行 finally', () => {
  for (const fetcher of [
    '() => new Promise(() => {})',
    'async () => new Response(new ReadableStream({ cancel() { return new Promise(() => {}); } }))',
  ]) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { readSmokeResponse } from ${JSON.stringify(moduleUrl)};
      try { await readSmokeResponse('http://fixture', { timeoutMs: 80, fetcher: ${fetcher} }); process.exitCode = 2; }
      catch (error) { console.log(error.code); process.exitCode = error.code === 'IMAGE_HTTP_TIMEOUT' ? 0 : 3; }
      finally { console.log('cleanup reached'); }
    `], { encoding: 'utf8', timeout: 3000 });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /IMAGE_HTTP_TIMEOUT\ncleanup reached/);
    assert.doesNotMatch(child.stderr, /unsettled top-level await/);
  }
});

test('成功后立即释放长定时器，仅查状态也取消响应体', () => {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { readSmokeResponse } from ${JSON.stringify(moduleUrl)};
    let cancelled = 0;
    await readSmokeResponse('http://fixture', { timeoutMs: 60000, statusOnly: true,
      fetcher: async () => new Response(new ReadableStream({ cancel() { cancelled++; } })) });
    if (cancelled !== 1) process.exitCode = 2;
  `], { encoding: 'utf8', timeout: 3000 });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
});

test('超时后才返回的传输仍取消响应体，写请求只发出一次', async () => {
  let finish, calls = 0, cancelled = 0, signal;
  const pending = readSmokeResponse('http://fixture', { timeoutMs: 40, method: 'POST', body: 'fixture', fetcher: (_url, options) => {
    calls++; signal = options.signal;
    assert.equal(options.method, 'POST'); assert.equal(options.body, 'fixture');
    return new Promise(resolve => { finish = resolve; });
  } });
  await assert.rejects(pending, { code: 'IMAGE_HTTP_TIMEOUT' });
  assert.equal(signal.aborted, true);
  finish(new Response(new ReadableStream({ cancel() { cancelled++; } })));
  await delay(0);
  assert.equal(cancelled, 1); assert.equal(calls, 1);
});

test('就绪检查只接受完整成功 JSON，临时失败可在限定次数内恢复', async () => {
  const responses = [new Response('private body PASSWORD=hidden', { status: 503 }), new Response('{'), new Response('{"status":"degraded"}'), new Response('{"status":"ok"}')];
  const result = await waitForImageHealth(base, { intervalMs: 1, fetcher: async () => responses.shift() });
  assert.equal(result.attempts, 4);
  assert.equal(responses.length, 0);
});

test('总期限限制持续阻塞，尝试上限限制快速失败，诊断只包含固定代码', async () => {
  let calls = 0;
  await assert.rejects(waitForImageHealth(base, { timeoutMs: 80, requestTimeoutMs: 10000, fetcher: () => { calls++; return new Promise(() => {}); } }), error => {
    assert.equal(error.code, 'IMAGE_HEALTH_NOT_READY');
    assert.equal(error.diagnostics.last.code, 'timeout');
    assert.equal(error.diagnostics.attempts, 1);
    assert.ok(error.diagnostics.elapsedMs < 2000);
    return true;
  });
  assert.equal(calls, 1);
  await assert.rejects(waitForImageHealth(base, { intervalMs: 1, maxAttempts: 3, fetcher: async () => { throw new Error('PASSWORD=hidden http://private'); } }), error => {
    assert.equal(error.diagnostics.attempts, 3);
    assert.equal(error.diagnostics.last.code, 'request_failed');
    assert.doesNotMatch(JSON.stringify(error), /hidden|private/);
    return true;
  });
});

test('就绪失败保留 HTTP、格式、状态和字节上限分类', async () => {
  for (const [response, code] of [
    [new Response('private', { status: 503 }), 'http_status'],
    [new Response('private', { status: 302 }), 'http_status'],
    [new Response('private'), 'invalid_json'],
    [new Response('{"status":"degraded"}'), 'unhealthy'],
    [new Response('{}'), 'unhealthy'],
    [new Response('x'.repeat(65537)), 'response_limit'],
    [new Response(null), 'missing_body'],
  ]) {
    await assert.rejects(waitForImageHealth(base, { maxAttempts: 1, fetcher: async () => response }), error => {
      assert.equal(error.diagnostics.last.code, code);
      assert.doesNotMatch(JSON.stringify(error), /private/);
      return true;
    });
  }
});

test('非法期限或尝试次数在调用传输前拒绝，不能放宽最长就绪等待', async () => {
  const fetcher = () => assert.fail('must not dispatch');
  for (const timeoutMs of [0, -1, NaN, Infinity, 0.5, 2 ** 31]) await assert.rejects(readSmokeResponse(base, { timeoutMs, fetcher }), TypeError);
  for (const options of [{ timeoutMs: 360001 }, { maxAttempts: 121 }, { intervalMs: 0 }]) await assert.rejects(waitForImageHealth(base, { ...options, fetcher }), TypeError);
});

test('真实验收入口遇到失联传输时非零退出、先记录状态再清理全部自建资源', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'composeops-smoke-test-'));
  const callsFile = path.join(directory, 'calls.jsonl');
  try {
    writeFileSync(path.join(directory, 'docker'), `#!${process.execPath}
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + '\\n');
      if (args[0] === 'port') console.log('127.0.0.1:1234');
      if (args[0] === 'inspect') console.log('{"status":"running","running":true,"exitCode":0,"oomKilled":false,"restarts":0,"health":"starting"}');
    `, { mode: 0o700 });
    writeFileSync(path.join(directory, 'stuck.mjs'), 'globalThis.fetch = () => new Promise(() => {});');
    const child = spawnSync(process.execPath, ['--import', path.join(directory, 'stuck.mjs'), script, 'fixture-candidate', 'fixture-baseline'], {
      encoding: 'utf8', timeout: 10000,
      env: { ...process.env, PATH: directory + path.delimiter + process.env.PATH, TMPDIR: directory, COMPOSEOPS_SMOKE_HEALTH_TIMEOUT_MS: '80' },
    });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, /IMAGE_HEALTH_NOT_READY/);
    assert.match(child.stderr, /"code":"timeout"/);
    assert.match(child.stderr, /Container state:.*"health":"starting"/);
    assert.doesNotMatch(child.stderr, /unsettled top-level await/);
    const calls = readFileSync(callsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const started = calls.filter(args => args[0] === 'run').map(args => args[args.indexOf('--name') + 1]);
    assert.equal(started.length, 1);
    assert.deepEqual(calls.filter(args => args[0] === 'rm').map(args => args.at(-1)), started);
    const created = calls.filter(args => args[0] === 'volume' && args[1] === 'create').map(args => args.at(-1));
    assert.equal(created.length, 3);
    assert.deepEqual(calls.filter(args => args[0] === 'volume' && args[1] === 'rm').map(args => args.at(-1)), created);
    assert.ok(calls.findIndex(args => args[0] === 'inspect') < calls.findIndex(args => args[0] === 'rm'));
    assert.deepEqual(readdirSync(directory).sort(), ['calls.jsonl', 'docker', 'stuck.mjs']);
  } finally { rmSync(directory, { force: true, recursive: true }); }
});

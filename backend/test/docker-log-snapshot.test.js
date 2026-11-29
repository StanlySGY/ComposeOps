import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Readable, PassThrough } from 'node:stream';
import Docker from 'dockerode';
import { readDockerLogSnapshot } from '../src/lib/docker-log-snapshot.js';

async function withDockerServer(handler, run) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const docker = new Docker({ host: '127.0.0.1', port: server.address().port });
  try { await run(docker.getContainer('fixture-container')); }
  finally { const closing = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await closing; }
}

test('真实 Dockerode HTTP 以流读取有限快照，仍向 Engine 请求 follow=false', async () => {
  let requested;
  await withDockerServer((req, res) => {
    requested = new URL(req.url, 'http://fixture.invalid');
    res.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' });
    res.write(Buffer.from('中文😀').subarray(0, 4)); res.end(Buffer.from('中文😀').subarray(4));
  }, async container => {
    assert.equal((await readDockerLogSnapshot(container, { tail: 20, timestamps: true })).toString(), '中文😀');
    assert.equal(requested.pathname, '/containers/fixture-container/logs');
    assert.equal(requested.searchParams.get('follow'), 'false');
    assert.equal(requested.searchParams.get('tail'), '20');
    assert.equal(requested.searchParams.get('timestamps'), 'true');
  });
});

for (const status of [200, 500]) test(`真实 HTTP ${status} 大响应超过字节上限即断开，不等完整响应`, { timeout: 3000 }, async () => {
  let ended = false, closed = false, bytes = 0, closedPromise;
  await withDockerServer((_req, res) => {
    res.writeHead(status);
    closedPromise = once(res, 'close').then(() => { closed = true; });
    const timer = setInterval(() => {
      bytes += 4096; res.write(Buffer.alloc(4096, 120));
      if (bytes >= 10 * 1024 * 1024) { ended = true; clearInterval(timer); res.end(); }
    }, 2);
    res.on('close', () => clearInterval(timer));
  }, async container => {
    await assert.rejects(readDockerLogSnapshot(container, { maxBytes: 8192 }), { statusCode: 413, code: 'LOG_SNAPSHOT_TOO_LARGE' });
    await closedPromise;
    assert.equal(closed, true); assert.equal(ended, false); assert.ok(bytes < 1024 * 1024);
  });
});

test('Docker 错误正文不进入异常信息', async () => {
  await withDockerServer((_req, res) => { res.writeHead(404); res.end('{"message":"synthetic-private-detail"}'); }, async container => {
    await assert.rejects(readDockerLogSnapshot(container), error => {
      assert.equal(error.statusCode, 404); assert.doesNotMatch(error.message, /synthetic-private-detail/); return true;
    });
  });
});

test('HTTP 不返回响应头或在流中停顿时均按期限断开', { timeout: 3000 }, async () => {
  for (const headers of [false, true]) await withDockerServer((_req, res) => { if (headers) { res.writeHead(200); res.flushHeaders(); } }, async container => {
    await assert.rejects(readDockerLogSnapshot(container, { timeoutMs: 60 }), { statusCode: 504, code: 'LOG_SNAPSHOT_TIMEOUT' });
  });
});

test('取消读取及时结束并销毁传输稍后返回的流', { timeout: 1000 }, async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; }), controller = new AbortController();
  const result = readDockerLogSnapshot({ logs: () => pending }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
  const late = new PassThrough(); resolve(late);
  await new Promise(done => setImmediate(done));
  assert.equal(late.destroyed, true);
});

test('已取消请求不派发，精确字节边界与 Buffer 兼容路径也受限', async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(readDockerLogSnapshot({ logs: () => assert.fail('must not dispatch') }, { signal: controller.signal }), { name: 'AbortError' });
  for (const streamed of [true, false]) {
    const container = { logs: async () => streamed ? Readable.from([Buffer.alloc(100)]) : Buffer.alloc(100) };
    assert.equal((await readDockerLogSnapshot(container, { maxBytes: 100 })).length, 100);
    await assert.rejects(readDockerLogSnapshot(container, { maxBytes: 99 }), { statusCode: 413 });
  }
  for (const options of [{ maxBytes: 0 }, { maxBytes: 9 * 1024 * 1024 }, { timeoutMs: 0 }, { tail: 'all' }, { tail: 0 }]) {
    await assert.rejects(readDockerLogSnapshot({ logs: () => assert.fail('invalid configuration') }, options), TypeError);
  }
});

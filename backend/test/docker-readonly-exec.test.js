import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { execReadonly } from '../src/lib/docker-exec.js';

function frame(text, type = 1) {
  const bytes = Buffer.from(text), header = Buffer.alloc(8);
  header[0] = type; header.writeUInt32BE(bytes.length, 4);
  return Buffer.concat([header, bytes]);
}
function fixture(bytes, inspection = { Running: false, ExitCode: 0 }) {
  const calls = []; let stream;
  return { calls, get stream() { return stream; }, container: { exec: async options => {
    calls.push(['create', options]);
    return { start: async options => { calls.push(['start', options]); return stream = Readable.from([...bytes].map(byte => Buffer.from([byte]))); },
      inspect: async options => { calls.push(['inspect', options]); return inspection; } };
  } } };
}

test('只读探测分离 stdout/stderr 并保留跨帧 UTF-8 和真实非零退出码', async () => {
  const f = fixture(Buffer.concat([frame('中文😀\n'), frame('诊断错误\n', 2)]), { Running: false, ExitCode: 7 });
  const result = await execReadonly(f.container, 'cat /etc/os-release');
  assert.equal(result.stdout, '中文😀\n'); assert.equal(result.stderr, '诊断错误\n'); assert.equal(result.exitCode, 7);
  assert.deepEqual(f.calls[0][1].Cmd, ['cat', '/etc/os-release']); assert.equal(f.calls[1][1].Tty, false);
});

test('只读探测超过原始字节上限拒绝部分输出并关闭流', async () => {
  const f = fixture(frame('x'.repeat(100)));
  await assert.rejects(execReadonly(f.container, 'cat /dev/zero', { maxBytes: 32 }), { statusCode: 413, code: 'PROBE_OUTPUT_TOO_LARGE' });
  assert.equal(f.stream.destroyed, true);
});

for (const inspection of [{ Running: true, ExitCode: 0 }, { Running: false, ExitCode: null }, { Running: false, ExitCode: '0' }, null]) {
  test('只读探测不能将未知退出状态当作完成：' + JSON.stringify(inspection), async () => {
    const f = fixture(frame('partial'), inspection);
    await assert.rejects(execReadonly(f.container, 'ps'), { code: 'PROBE_OUTCOME_UNKNOWN' });
  });
}

test('只读探测拒绝截断多路复用帧', async () => {
  const f = fixture(frame('unfinished').subarray(0, 12));
  await assert.rejects(execReadonly(f.container, 'ps'), /提前结束/);
});

for (const phase of ['create', 'start', 'body', 'inspect']) test(`只读探测期限覆盖 ${phase}，不继续迟到阶段`, { timeout: 2000 }, async () => {
  const { PassThrough } = await import('node:stream');
  let resume, stream, startCalls = 0, inspectCalls = 0;
  const pending = new Promise(resolve => { resume = resolve; });
  const execution = {
    start: async () => { startCalls++; return phase === 'start' ? pending : (stream = phase === 'body' ? new PassThrough() : Readable.from([frame('done')])); },
    inspect: async () => { inspectCalls++; return phase === 'inspect' ? pending : { Running: false, ExitCode: 0 }; },
  };
  let signal;
  const container = { exec: async options => { signal = options.abortSignal; return phase === 'create' ? pending : execution; } };
  await assert.rejects(execReadonly(container, 'ps', { timeoutMs: 30 }), error => {
    assert.equal(error.code, 'PROBE_TIMEOUT'); assert.match(error.message, /不代表容器内命令已结束/); return true;
  });
  assert.equal(signal.aborted, true);
  if (phase === 'create') { resume(execution); await new Promise(resolve => setImmediate(resolve)); assert.equal(startCalls, 0); }
  if (phase === 'start') { stream = new PassThrough(); resume(stream); await new Promise(resolve => setImmediate(resolve)); assert.equal(stream.destroyed, true); }
  if (phase === 'body') { assert.equal(stream.destroyed, true); assert.equal(inspectCalls, 0); }
  if (phase === 'inspect') resume({ Running: false, ExitCode: 0 });
});

test('已取消请求不派发；取消读取关闭流且不声称终止进程', async () => {
  const { PassThrough } = await import('node:stream');
  const early = new AbortController(); early.abort();
  await assert.rejects(execReadonly({ exec: () => assert.fail('must not dispatch') }, 'ps', { signal: early.signal }), { code: 'PROBE_ABORTED' });
  const controller = new AbortController(), stream = new PassThrough();
  const pending = execReadonly({ exec: async () => ({ start: async () => stream, inspect: () => assert.fail('must not inspect') }) }, 'ps', { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve)); controller.abort();
  await assert.rejects(pending, { code: 'PROBE_ABORTED' }); assert.equal(stream.destroyed, true);
});

test('精确字节边界接受，非法资源限制在派发前拒绝', async () => {
  const bytes = frame('界😀'), f = fixture(bytes);
  assert.equal((await execReadonly(f.container, 'ps', { maxBytes: bytes.length })).stdout, '界😀');
  for (const options of [{ maxBytes: 0 }, { maxBytes: 1048577 }, { maxBytes: 1.5 }, { timeoutMs: 0 }, { timeoutMs: 60001 }]) {
    await assert.rejects(execReadonly({ exec: () => assert.fail('must not dispatch') }, 'ps', options), TypeError);
  }
});

test('完整双通道发现秘密后再截断，长秘密跨 stdout/stderr 仍遮蔽', async () => {
  const { resetSecretRedactor } = await import('../src/lib/secret-redactor.js');
  resetSecretRedactor();
  const secret = 'synthetic-diagnostic-' + 'aB37'.repeat(200);
  const bytes = Buffer.concat([frame('x'.repeat(21000) + '\nrepeat ' + secret + '\n😀 latest\n'), frame('TOKEN=' + secret + '\n', 2)]);
  const f = fixture(bytes);
  const result = await execReadonly(f.container, 'env');
  assert.equal(result.truncated, true); assert.ok(result.stdout.length <= 20000);
  assert.ok(result.stdout.endsWith('😀 latest\n')); assert.doesNotMatch(result.stdout + result.stderr, /synthetic-diagnostic-/);
  assert.ok(result.stdout.includes('[REDACTED]')); assert.ok(result.stderr.includes('[REDACTED]'));
  resetSecretRedactor();
});

test('真实 Dockerode HTTP 分离输出，create/start/inspect 只有一次', async () => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { default: Docker } = await import('dockerode');
  const requests = [], commands = [];
  const server = createServer(async (req, res) => {
    requests.push([req.method, req.url]);
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    if (req.method === 'POST') commands.push(JSON.parse(Buffer.concat(chunks).toString()));
    if (req.url.endsWith('/exec')) { res.writeHead(201, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ Id: 'probe-fixture' })); }
    else if (req.url.endsWith('/start')) { res.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' }); res.end(Buffer.concat([frame('真实 HTTP\n'), frame('stderr fixture\n', 2)])); }
    else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ Running: false, ExitCode: 3 })); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const docker = new Docker({ host: '127.0.0.1', port: server.address().port });
    const result = await execReadonly(docker.getContainer('fixture'), 'ls -la');
    assert.equal(result.stdout, '真实 HTTP\n'); assert.equal(result.stderr, 'stderr fixture\n'); assert.equal(result.exitCode, 3);
    assert.deepEqual(requests, [['POST', '/containers/fixture/exec'], ['POST', '/exec/probe-fixture/start'], ['GET', '/exec/probe-fixture/json']]);
    assert.deepEqual(commands[0].Cmd, ['ls', '-la']); assert.equal(commands[0].Tty, false); assert.equal(commands[1].Tty, false);
  } finally { const closing = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await closing; }
});

import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { postJson, sendNotification } from '../src/services/notifications.js';

test('通知渠道的 HTTP 200 业务拒绝、无效回执和成功分别识别', async t => {
  let reply, calls = 0;
  const server = http.createServer((request, response) => {
    request.resume(); request.on('end', () => { calls++; response.writeHead(200, { 'Content-Type': 'application/json' }).end(reply); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const endpoint = `http://127.0.0.1:${server.address().port}/notify`;
  for (const [type, success, rejected] of [
    ['bark', { code: 200, message: 'success' }, { code: 400, message: 'credential=fixture-do-not-display' }],
    ['wecom', { errcode: 0, errmsg: 'ok' }, { errcode: 93000, errmsg: 'credential=fixture-do-not-display' }],
    ['dingtalk', { errcode: 0, errmsg: 'ok' }, { errcode: 310000, errmsg: 'credential=fixture-do-not-display' }],
    ['feishu', { code: 0, msg: 'success' }, { code: 19024, msg: 'credential=fixture-do-not-display' }],
  ]) {
    await t.test(type, async () => {
      const override = { enabled: true, channels: [{ type, enabled: true, endpoint }] };
      calls = 0; reply = JSON.stringify(rejected);
      await assert.rejects(sendNotification('fixture', 'fixture', override), error => {
        assert.equal(error.outcomeUnknown, false); assert.equal(error.retryable, false);
        assert.doesNotMatch(error.message, /fixture-do-not-display/);
        return /拒绝/.test(error.message);
      });
      assert.equal(calls, 1);
      reply = JSON.stringify(success);
      assert.equal((await sendNotification('fixture', 'fixture', override)).ok, true);
      for (const invalid of ['{}', 'null', '<html>proxy error</html>', JSON.stringify({ ...success, [type === 'wecom' || type === 'dingtalk' ? 'errcode' : 'code']: '0x0' })]) {
        reply = invalid;
        await assert.rejects(sendNotification('fixture', 'fixture', override), error => error.outcomeUnknown === true && error.retryable === false);
      }
      reply = ' '.repeat(65537);
      await assert.rejects(sendNotification('fixture', 'fixture', override), error => error.outcomeUnknown === true);
      assert.equal(calls, 7);
    });
  }
  await t.test('通用 webhook 继续接受不含 JSON 的 HTTP 成功回执', async () => {
    reply = 'accepted';
    assert.equal((await sendNotification('fixture', 'fixture', { enabled: true, channels: [{ type: 'webhook', enabled: true, endpoint }] })).ok, true);
  });
});

test('Telegram 布尔回执明确验证，不能把业务拒绝或缺字段当作成功', async t => {
  const override = { enabled: true, channels: [{ type: 'telegram', enabled: true, token: 'fixture-only', chatId: 'fixture' }] };
  let reply;
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply));
  reply = { ok: false, error_code: 400, description: 'fixture-do-not-display' };
  await assert.rejects(sendNotification('fixture', 'fixture', override), error => error.outcomeUnknown === false && error.retryable === false && !error.message.includes('fixture-do-not-display'));
  reply = { ok: true, result: { message_id: 1 } };
  assert.equal((await sendNotification('fixture', 'fixture', override)).ok, true);
  reply = { ok: 'true' };
  await assert.rejects(sendNotification('fixture', 'fixture', override), error => error.outcomeUnknown === true);
});

test('专用渠道兼容已文档化的旧回执，矛盾或错误字段不能假成功', async t => {
  let reply;
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply));
  const send = type => sendNotification('fixture', 'fixture', { enabled: true, channels: [{ type, enabled: true, endpoint: 'http://fixture.invalid' }] });
  reply = { StatusCode: 0, StatusMessage: 'success' };
  assert.equal((await send('feishu')).ok, true);
  reply = { code: 0, StatusCode: 19024 };
  await assert.rejects(send('feishu'), /拒绝/);
  reply = { errcode: '0', errmsg: 'ok' };
  assert.equal((await send('dingtalk')).ok, true);
  reply = { errcode: '310000' };
  await assert.rejects(send('dingtalk'), /错误码 310000/);
});

test('HTTP 头成功但业务回执读取超时仍保留未知，不被超时错误覆盖', async t => {
  let calls = 0;
  const server = http.createServer((request, response) => {
    request.resume(); request.on('end', () => { calls++; response.writeHead(200, { 'Content-Type': 'application/json' }); response.write('{"errcode":'); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  await assert.rejects(postJson(`http://127.0.0.1:${server.address().port}/notify`, {}, {}, { timeoutMs: 100, receiptType: 'wecom' }),
    error => error.outcomeUnknown === true && error.retryable === false);
  assert.equal(calls, 1);
});

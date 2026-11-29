import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import db from '../src/lib/db.js';
import { postJson, sendNotification } from '../src/services/notifications.js';
import { observeSreAlert, deliverSreAlerts, listAlertDeliveries, recoverAlertDeliveries } from '../src/services/sre-alerts.js';

for (const [name, header, milliseconds] of [
  ['seconds', '120', 120000],
  ['HTTP date', 'Sun, 29 Nov 2026 02:30:00 GMT', 120000],
]) test(`通知长 Retry-After ${name} 返回持久队列，不提前内联重试`, async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-29T02:28:00Z'));
  let calls = 0; const delays = [];
  await assert.rejects(postJson('https://fixture.invalid', {}, {}, {
    fetchImpl: async () => { calls++; return new Response(null, { status: 429, headers: { 'Retry-After': header } }); },
    sleep: async ms => { delays.push(ms); },
  }), error => error.retryable === true && error.retryAfterMs === milliseconds);
  assert.equal(calls, 1); assert.deepEqual(delays, []);
});

for (const status of [200, 429]) test(`Telegram HTTP ${status} 的限流业务回执保留等待时间`, async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 180 }, description: 'fixture-private' }, { status });
  });
  await assert.rejects(sendNotification('fixture', 'fixture', { enabled: true, channels: [{ type: 'telegram', enabled: true, token: 'fixture-only', chatId: 'fixture' }] }), error => {
    assert.equal(error.retryAfterMs, 180000); assert.equal(error.retryable, true);
    assert.equal(error.results[0].retryAfterMs, 180000); assert.doesNotMatch(error.message, /fixture-private/); return true;
  });
  assert.equal(calls, 1);
});

test('Telegram 短限流等待后只重试明确拒绝的请求', async () => {
  let calls = 0; const delays = [];
  await postJson('https://fixture.invalid', {}, {}, {
    receiptType: 'telegram', sleep: async ms => { delays.push(ms); },
    fetchImpl: async () => ++calls === 1
      ? Response.json({ ok: false, error_code: 429, parameters: { retry_after: 2 } })
      : Response.json({ ok: true, result: { message_id: 1 } }),
  });
  assert.equal(calls, 2); assert.deepEqual(delays, [2000]);
});

test('SRE 持久重试不得早于服务端要求，恢复处理仍保留截止时间', async () => {
  const base = Date.parse('2026-11-29T02:00:00Z'), key = 'server-retry-after';
  const notifications = { enabled: true, channels: [{ type: 'webhook', enabled: true, endpoint: 'https://fixture.invalid' }] };
  const deps = { notifications, event: () => {} };
  for (const delta of [0, 30000]) observeSreAlert({ key, scope: 'test', revision: '1', title: 'fixture', condition: 'bad', at: base + delta }, deps);
  let clock = base + 60000, calls = 0;
  const options = { now: () => clock, config: () => notifications, send: async () => {
    calls++; if (calls === 1) throw Object.assign(new Error('rate limited'), { retryable: true, retryAfterMs: 180000 });
    return { ok: true };
  } };
  await deliverSreAlerts(options);
  assert.equal(listAlertDeliveries().find(row => row.alertKey === key).status, 'retry');
  assert.equal(db.prepare('SELECT next_at FROM sre_alert_deliveries WHERE alert_key=?').get(key).next_at, clock + 180000);
  recoverAlertDeliveries(clock);
  clock += 179999; await deliverSreAlerts(options); assert.equal(calls, 1);
  clock++; await deliverSreAlerts(options); assert.equal(calls, 2);
  assert.equal(listAlertDeliveries().find(row => row.alertKey === key).status, 'sent');
});

test('真实 HTTP 限流贯穿渠道聚合与 SRE 队列，冷却结束前不发送', async t => {
  let calls = 0;
  const receiver = http.createServer((request, response) => {
    request.resume(); request.on('end', () => {
      calls++; if (calls === 1) response.writeHead(429, { 'Retry-After': '120' }).end();
      else response.writeHead(204).end();
    });
  });
  await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve));
  t.after(async () => { receiver.closeAllConnections(); await new Promise(resolve => receiver.close(resolve)); });
  const base = Date.parse('2026-11-29T03:00:00Z'), key = 'http-cooldown';
  const config = { enabled: true, channels: [{ type: 'webhook', enabled: true, endpoint: `http://127.0.0.1:${receiver.address().port}/notify` }] };
  for (const delta of [0, 30000]) observeSreAlert({ key, scope: 'test', revision: '1', title: 'fixture', condition: 'bad', at: base + delta }, { notifications: config, event: () => {} });
  let clock = base + 60000;
  const options = { now: () => clock, config: () => config };
  await deliverSreAlerts(options); assert.equal(calls, 1);
  clock += 119999; await deliverSreAlerts(options); assert.equal(calls, 1);
  clock++; await deliverSreAlerts(options); assert.equal(calls, 2);
  assert.equal(listAlertDeliveries().find(row => row.alertKey === key).status, 'sent');
});

test('业务回执与 HTTP 冷却时间取较长值，极端等待不能溢出后立即重试', async () => {
  const options = { receiptType: 'telegram', fetchImpl: async () => Response.json({ ok: false, error_code: 429, parameters: { retry_after: 2 } }, { status: 429, headers: { 'Retry-After': '300' } }) };
  await assert.rejects(postJson('https://fixture.invalid', {}, {}, options), error => error.retryAfterMs === 300000 && error.retryable === true);
  let calls = 0;
  await assert.rejects(postJson('https://fixture.invalid', {}, {}, { fetchImpl: async () => {
    calls++; return new Response(null, { status: 429, headers: { 'Retry-After': '9'.repeat(100) } });
  } }), error => error.retryable === false);
  assert.equal(calls, 1);
});

test('Telegram 无效等待值不能转换成零等待重发', async () => {
  for (const value of [-1, '2', null, 1.5, Number.MAX_SAFE_INTEGER]) {
    let calls = 0;
    await assert.rejects(postJson('https://fixture.invalid', {}, {}, { receiptType: 'telegram', fetchImpl: async () => {
      calls++; return Response.json({ ok: false, error_code: 429, parameters: { retry_after: value } });
    } }), error => error.retryable === false);
    assert.equal(calls, 1);
  }
});

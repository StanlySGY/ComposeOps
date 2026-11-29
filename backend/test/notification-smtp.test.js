import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import net from 'node:net';
import { sendNotification } from '../src/services/notifications.js';
import { observeSreAlert, deliverSreAlerts, listAlertDeliveries } from '../src/services/sre-alerts.js';

async function smtpFixture(t, mode) {
  const sockets = new Set(); let messages = 0, connections = 0;
  const server = net.createServer(socket => {
    sockets.add(socket); connections++; socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    socket.write('220 fixture SMTP ready\r\n');
    let buffer = '', data = false;
    socket.on('data', chunk => {
      buffer += chunk.toString();
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n'), line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (data) {
          if (line !== '.') continue;
          messages++; data = false;
          if (mode === 'drop') { socket.destroy(); return; }
          if (mode === 'stall') continue;
          socket.write(mode === 'temporary' ? '450 fixture-sensitive temporary rejection\r\n' : mode === 'permanent' ? '550 fixture-sensitive rejected\r\n' : '250 queued\r\n');
        } else if (/^(EHLO|HELO)/i.test(line)) socket.write('250 fixture.local\r\n');
        else if (/^MAIL FROM:/i.test(line)) socket.write('250 sender accepted\r\n');
        else if (/^RCPT TO:/i.test(line)) socket.write(mode === 'partial' && line.includes('bad@') ? '550 fixture-sensitive recipient rejected\r\n' : '250 recipient accepted\r\n');
        else if (/^DATA$/i.test(line)) { data = true; socket.write('354 end with dot\r\n'); }
        else if (/^QUIT$/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); });
  const config = { enabled: true, channels: [{ type: 'email', enabled: true, smtpHost: '127.0.0.1', smtpPort: server.address().port, smtpSecure: false,
    emailFrom: 'fixture@localhost.test', emailTo: mode === 'partial' ? 'good@localhost.test,bad@localhost.test' : 'good@localhost.test' }] };
  return { config, get messages() { return messages; }, get connections() { return connections; } };
}

test('SMTP 正文已收取但不回执在期限内终止，保持未知且不重发', { timeout: 15000 }, async t => {
  const target = await smtpFixture(t, 'stall');
  await assert.rejects(sendNotification('fixture', 'fixture', target.config), error => error.outcomeUnknown === true && error.retryable === false);
  assert.equal(target.messages, 1); assert.equal(target.connections, 1);
});

for (const [mode, unknown, retryable] of [['drop', true, false], ['permanent', false, false], ['temporary', false, true]]) {
  test(`SMTP ${mode} 区分正文接收后丢失回执与明确拒绝`, { timeout: 5000 }, async t => {
    const target = await smtpFixture(t, mode);
    await assert.rejects(sendNotification('fixture title', 'fixture body', target.config), error => {
      assert.equal(error.outcomeUnknown, unknown); assert.equal(error.retryable, retryable);
      assert.doesNotMatch(error.message, /fixture-sensitive|good@/); return true;
    });
    assert.equal(target.messages, 1); assert.equal(target.connections, 1);
  });
}

test('SMTP 部分收件人拒绝保留计数，不能假称全部成功或自动重复发送', { timeout: 5000 }, async t => {
  const target = await smtpFixture(t, 'partial');
  const receipt = await sendNotification('fixture', 'fixture', target.config);
  assert.equal(receipt.ok, true);
  assert.deepEqual(receipt.results.map(({ type, ok, partial, acceptedCount, rejectedCount, retryable }) => ({ type, ok, partial, acceptedCount, rejectedCount, retryable })),
    [{ type: 'email', ok: false, partial: true, acceptedCount: 1, rejectedCount: 1, retryable: false }]);
  assert.doesNotMatch(JSON.stringify(receipt), /fixture-sensitive|good@|bad@/);
  assert.equal(target.messages, 1);
});

test('SMTP 成功只报告邮件服务器已接收，不声称收件箱送达', { timeout: 5000 }, async t => {
  const target = await smtpFixture(t, 'success');
  const result = await sendNotification('fixture', 'fixture', target.config);
  assert.equal(result.results[0].acceptedCount, 1); assert.equal(result.results[0].acknowledgement, 'smtp');
  assert.equal(target.messages, 1);
});

for (const [mode, expected] of [['drop', 'outcome_unknown'], ['partial', 'partial'], ['permanent', 'failed']]) {
  test(`SRE SMTP ${mode} 持久状态为 ${expected}，后续轮询不重发`, { timeout: 5000 }, async t => {
    const target = await smtpFixture(t, mode), base = Date.now(), key = 'smtp-' + mode;
    for (const delta of [0, 30000]) observeSreAlert({ key, scope: 'test', title: 'fixture', condition: 'bad', at: base + delta }, { notifications: target.config, event: () => {} });
    let clock = base + 60000;
    const options = { config: () => target.config, now: () => clock };
    await deliverSreAlerts(options); assert.equal(listAlertDeliveries().find(row => row.alertKey === key).status, expected);
    clock += 600000; await deliverSreAlerts(options);
    assert.equal(target.messages, 1);
  });
}

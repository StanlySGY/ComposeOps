import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseStat, ownerFor, safeCommand, ProcessAdapter } from '../../scripts/service-host/process.mjs';
import { validateDefinition, quote } from '../../scripts/service-host/managed.mjs';
import { validateUnit, SystemdAdapter } from '../../scripts/service-host/systemd.mjs';
import { parsePorts } from '../../scripts/service-host/server.mjs';
import { OptionalAdapters } from '../../scripts/service-host/optional.mjs';

import { validateHealth, checkHealth } from '../../scripts/service-host/health.mjs';
import { splitId, entity, run, redact } from '../../scripts/service-host/common.mjs';
test('PM2 only offers actions valid for the live state and never starts an online service', async () => {
  const adapter = new OptionalAdapters({ allowedPm2: ['worker'] });
  const row = { pm_id: 1, name: 'worker', pid: 123, pm2_env: { status: 'stopped' } };
  const calls = [];
  adapter.pm2 = async (action = 'list') => { calls.push(action); return [row]; };
  const service = async () => (await adapter.discover()).services[0];
  const stopped = await service();
  assert.equal(stopped.capabilities.start, true);
  row.pm2_env.status = 'online';
  assert.equal((await service()).capabilities.start, false);
  await assert.rejects(adapter.action(stopped, 'start'), /状态不支持/);
  assert.ok(calls.every(action => action === 'list'));
  for (const state of ['launching', 'waiting restart', 'stopping', 'undocumented']) {
    row.pm2_env.status = state;
    const current = await service();
    assert.equal(current.status, state === 'undocumented' ? 'unknown' : 'transitioning');
    assert.equal(current.capabilities.start || current.capabilities.stop || current.capabilities.restart, false);
  }
});
test('native ownership deduplicates Docker and systemd processes', () => {
  const units = [
    {
      id: 'systemd:x',
      name: 'app.service',
      metadata: { controlGroup: '/user.slice/user@1000.service/app.slice/app.service' },
    },
  ];
  assert.equal(ownerFor('0::/docker/abcdef0123456789', units), 'container');
  assert.equal(ownerFor('0::/system.slice/docker-abcdef0123456789.scope', units), 'container');
  assert.equal(ownerFor('0::/user.slice/user@1000.service/app.slice/app.service/worker', units), 'systemd:x');
  assert.equal(ownerFor('0::/system.slice/unlisted.service', []), 'native-manager');
  assert.equal(ownerFor('0::/user.slice/user@1000.service/app.slice/test.scope', []), null);
});
test('stat parser accepts names containing parentheses', () => {
  const fields = ['S', '7', ...Array(9).fill('0'), '120', '30', ...Array(6).fill('0'), '456', '999', '10'];
  const parsed = parseStat('123 (task (worker)) ' + fields.join(' '));
  assert.equal(parsed.name, 'task (worker)');
  assert.equal(parsed.ppid, 7);
  assert.equal(parsed.startTicks, '456');
  assert.equal(parsed.ticks, 150);
  assert.equal(parsed.rssPages, 10);
});
test('process arguments and credentials never leak', () => {
  const command = safeCommand(['/usr/bin/node', 'server.js', '--token=supersecret', '--password', 'anothersecret']);
  for (const secret of ['supersecret', 'anothersecret', 'server.js']) assert.ok(!command.includes(secret));
  assert.equal(redact('TOKEN=top-secret Bearer abc'), 'TOKEN=[REDACTED] Bearer [REDACTED]');
});
test('unit and definition validation reject injected fields', () => {
  const valid = {
    name: 'Test app',
    argv: ['/usr/bin/node', 'server.js'],
    cwd: '/tmp',
    environment: { SECRET: 'abc' },
    restart: true,
  };
  assert.equal(validateDefinition(valid).restart, true);
  for (const value of [
    { ...valid, name: 'app\nExecStart=/bin/evil' },
    { ...valid, cwd: '/tmp\nUser=root' },
    { ...valid, argv: ['node'] },
    { ...valid, environment: { 'A\nB': 'x' } },
    { ...valid, argv: ['/usr/sbin/openvpn'] },
  ])
    assert.throws(() => validateDefinition(value));
  assert.equal(quote('a%"\\b'), '"a%%\\"\\\\b"');
  for (const unit of ['--help', 'foo.service\n', '../foo.service', 'foo.service;id'])
    assert.throws(() => validateUnit(unit));
  assert.throws(() => splitId('systemd:!!!!'));
  assert.throws(() => splitId(undefined));
  assert.equal(splitId(entity('systemd', 'user:test.service').id)[1], 'user:test.service');
});
test('native control needs exact scope/unit authorization', () => {
  const s = new SystemdAdapter({ allowedUnits: ['user:test.service', 'system:openvpn.service'] });
  assert.equal(s.allowed('user', 'test.service'), true);
  assert.equal(s.allowed('system', 'test.service'), false);
  assert.equal(s.allowed('system', 'openvpn.service'), false);
});
test('port parser preserves address and owning PIDs', () => {
  const p = parsePorts(
    'tcp LISTEN 0 128 127.0.0.1:8080 0.0.0.0:* users:(("node",pid=1823,fd=3),("worker",pid=1824,fd=4))\nudp UNCONN 0 0 [::]:53 [::]:*',
  );
  assert.deepEqual(p[0].pids, [1823, 1824]);
  assert.equal(p[0].port, 8080);
  assert.equal(p[1].address, '[::]');
});
test('health checks do not follow redirects and expose connection failure', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/ok' ? 200 : 302, { location: 'http://127.0.0.1:1' });
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    assert.equal((await checkHealth({ type: 'http', port, path: '/ok' })).status, 'healthy');
    assert.equal((await checkHealth({ type: 'http', port, path: '/redirect' })).status, 'unhealthy');
    assert.equal((await checkHealth({ type: 'tcp', port })).status, 'healthy');
    assert.throws(() => validateHealth({ type: 'http', port, path: '//host' }));
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.equal((await checkHealth({ type: 'tcp', port })).status, 'unhealthy');
});
test('PID identity mismatch cannot signal the real fixture process', async () => {
  const child = spawn('/bin/sleep', ['60']);
  const adapter = new ProcessAdapter({ allowProcessStop: true });
  try {
    await adapter.init();
    const service = await adapter.read(child.pid);
    await assert.rejects(
      adapter.inspect(`${adapter.boot}:${child.pid}:${Number(service.metadata.startTicks) + 1}`),
      /PID/,
    );
    await assert.rejects(
      run('python3', [
        fileURLToPath(new URL('../../scripts/service-host/pidfd_signal.py', import.meta.url)),
        String(child.pid),
        adapter.boot,
        String(Number(service.metadata.startTicks) + 1),
        String(process.getuid()),
      ]),
      /PID identity changed/,
    );
    assert.equal(child.exitCode, null);
    assert.equal(service.capabilities.stop, false);
  } finally {
    child.kill('SIGTERM');
  }
});

test('OpenVPN 3 preserves native session identity and never exposes PID controls', async () => {
  const { parseSessions } = await import('../../scripts/service-host/openvpn3.mjs');
  const services = parseSessions(
    ' Path: /net/openvpn/v3/sessions/abc_def\n Created: 2026-12-01 PID: 123\n Owner: user Device: tun0\n Config name: work\n Status: Connection, Client connected\n',
  );
  assert.equal(services.length, 1);
  assert.equal(services[0].runtime, 'openvpn3');
  assert.equal(services[0].pid, 123);
  assert.equal(services[0].capabilities.stop, false);
  assert.equal(services[0].metadata.device, 'tun0');
  assert.equal(parseSessions('unrecognized output').length, 0);
});

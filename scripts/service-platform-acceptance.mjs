#!/usr/bin/env node
// Isolated real Linux/Docker fixtures. Never modifies an existing service or VPN.
import { mkdtemp, writeFile, rm, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const exec = promisify(execFile),
  root = path.resolve(import.meta.dirname, '..'),
  dir = await mkdtemp(path.join(os.tmpdir(), 'sop-accept-')),
  suffix = Date.now().toString(36),
  unit = `sop-fixture-${suffix}.service`,
  unitFile = path.join(os.homedir(), '.config/systemd/user', unit),
  container = `sop-fixture-${suffix}`,
  project = `sop-fixture-${suffix}`,
  scope = `sop-process-${suffix}`;
process.env.DB_PATH = path.join(dir, 'fixture.db');
process.env.COMPOSEOPS_SERVICE_HOST_SOCKET = path.join(dir, 'host.sock');
const evidence = [];
let storageFixture, server,
  manual,
  createdUnit = false,
  createdContainer = false,
  createdCompose = false;
const registered = [];
const run = (cmd, args) => exec(cmd, args, { timeout: 60000, maxBuffer: 1024 * 1024 });
const wait = async (check) => {
  for (let i = 0; i < 80; i++) {
    try {
      const value = await check();
      if (value) return value;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw Error('fixture condition timeout');
};
const record = (name, data = {}) => {
  evidence.push({ name, passed: true, ...data });
  console.log(JSON.stringify(evidence.at(-1)));
};
try {
  await writeFile(
    path.join(dir, 'fixture.mjs'),
    `import http from 'node:http';import fs from 'node:fs';const server=http.createServer((req,res)=>{res.end('healthy');});server.listen(0,'127.0.0.1',()=>{fs.writeFileSync(process.argv[2],JSON.stringify({pid:process.pid,port:server.address().port}));console.log('fixture ready TOKEN=fixture-secret');});`,
  );
  await mkdir(path.dirname(unitFile), { recursive: true });
  await writeFile(
    unitFile,
    `[Unit]\nDescription=Isolated SOP acceptance\n[Service]\nExecStart=${process.execPath} ${dir}/fixture.mjs ${dir}/unit.json\nExecReload=/bin/true\n[Install]\nWantedBy=default.target\n`,
    { flag: 'wx', mode: 0o600 },
  );
  createdUnit = true;
  await run('systemctl', ['--user', 'daemon-reload']);
  await run('systemctl', ['--user', 'start', unit]);
  manual = spawn(
    'systemd-run',
    [
      '--user',
      '--scope',
      '--unit',
      scope,
      '/usr/bin/python3',
      '-c',
      'import subprocess,sys; subprocess.run(sys.argv[1:])',
      process.execPath,
      path.join(dir, 'fixture.mjs'),
      path.join(dir, 'process.json'),
    ],
    { stdio: 'ignore' },
  );
  const manualInfo = await wait(async () => JSON.parse(await readFile(path.join(dir, 'process.json'), 'utf8')));
  const { createHostServer } = await import('./service-host/server.mjs');
  const host = await createHostServer({
    stateDir: path.join(dir, 'state'),
    allowedUnits: [`user:${unit}`],
    allowRegistration: true,
    allowEnrollment: true,
    allowProcessStop: true,
  });
  server = host.server;
  await new Promise((r) => server.listen(process.env.COMPOSEOPS_SERVICE_HOST_SOCKET, r));
  const {
    discoverServices,
    inspectService,
    operateService,
    serviceLogs,
    setServicePreferences,
    registerServiceDefinition,
  } = await import('../backend/src/services/service-platform/platform.js');
  const { DockerAdapter } = await import('../backend/src/services/service-platform/runtimes/docker.js');
  const snap = await host.snapshot(true),
    native = snap.services.find((s) => s.metadata.unit === unit),
    proc = snap.services.find((s) => s.pid === manualInfo.pid);
  assert(native?.capabilities.restart);
  assert(proc?.runtime === 'process');
  assert.equal(proc.capabilities.start, false);
  assert.equal(proc.capabilities.restart, false);
  assert(proc.ports.some((p) => p.port === manualInfo.port));
  assert(!snap.services.some((s) => s.runtime === 'process' && s.pid === native.pid));
  record('systemd system/user discovery, scope process and cgroup dedup', {
    units: snap.services.filter((s) => s.runtime === 'systemd').length,
  });
  const operate = async (id, action) => {
    const s = await inspectService(id, 'local');
    return operateService(
      { id, hostId: 'local', action, requestId: randomUUID(), expectedFingerprint: s.fingerprint, confirmed: true },
      'isolated-acceptance',
    );
  };
  const logs = await serviceLogs(native.id, 'local');
  assert(logs.text.includes('[REDACTED]'));
  assert(!logs.text.includes('fixture-secret'));
  record('native journal logs with secret redaction');
  const restarted = await operate(native.id, 'restart');
  assert.equal(restarted.status, 'succeeded', JSON.stringify(restarted));
  record('systemd restart and postcondition');
  for (const action of ['reload', 'enable', 'disable']) {
    assert.equal((await operate(native.id, action)).status, 'succeeded');
  }
  record('systemd reload and autostart enable/disable with native verification');
  const unitInfo = await wait(async () => {
    const d = JSON.parse(await readFile(path.join(dir, 'unit.json'), 'utf8'));
    return d.pid !== native.pid ? d : false;
  });
  await new Promise((r) => setTimeout(r, 5100));
  await setServicePreferences(native.id, 'local', { healthCheck: { type: 'http', port: unitInfo.port, path: '/' } });
  const healthy = await discoverServices('local', true);
  assert.equal(healthy.services.find((s) => s.id === native.id).health.status, 'healthy');
  record('host HTTP health check');
  const defined = await registerServiceDefinition({
    hostId: 'local',
    name: `Fixture registration ${suffix}`,
    argv: [process.execPath, path.join(dir, 'fixture.mjs'), path.join(dir, 'registered.json')],
    cwd: dir,
    environment: { FIXTURE: 'ok' },
    observedId: proc.runtimeId,
    confirmed: true,
  });
  registered.push(defined.unit);
  assert.equal(defined.started, false);
  const registeredId = 'systemd:' + Buffer.from('user:' + defined.unit).toString('base64url');
  const ds = await inspectService(registeredId, 'local');
  const denied = await operate(registeredId, 'start');
  assert.notEqual(denied.status, 'succeeded');
  assert.equal((await inspectService(proc.id, 'local')).pid, manualInfo.pid);
  record('definition persistence without takeover; duplicate start refused');
  // Pre-effect guard errors must not require a retry of a changed service.
  assert.equal((await operate(proc.id, 'stop')).status, 'succeeded');
  await assert.rejects(inspectService(proc.id, 'local'));
  record('pidfd stops only the observed isolated process');
  await run('docker', [
    'run',
    '-d',
    '--name',
    container,
    '--label',
    'composeops.fixture=' + suffix,
    'alpine:3',
    'sh',
    '-c',
    'echo TOKEN=fixture-secret; sleep 300',
  ]);
  createdContainer = true;
  await writeFile(
    path.join(dir, 'compose.yml'),
    `services:\n  web:\n    image: alpine:3\n    command: ["sleep", "300"]\n    labels:\n      composeops.fixture: "${suffix}"\n  worker:\n    image: alpine:3\n    command: ["sleep", "300"]\n    labels:\n      composeops.fixture: "${suffix}"\n`,
  );
  await run('docker', ['compose', '-p', project, '-f', path.join(dir, 'compose.yml'), 'up', '-d']);
  createdCompose = true;
  const docker = new DockerAdapter(),
    discovery = await docker.discover('local'),
    solo = discovery.services.find((s) => s.name === container);
  assert(solo);
  assert.equal(discovery.services.filter((s) => s.projectName === project).length, 2);
  assert.equal(discovery.services.filter((s) => s.name === container).length, 1);
  record('actual Compose grouping and standalone flattening');
  await setServicePreferences(solo.id, 'local', { managed: true, confirmed: true });
  assert.equal((await operate(solo.id, 'restart')).status, 'succeeded');
  assert.equal((await operate(solo.id, 'pause')).status, 'succeeded');
  assert.equal((await operate(solo.id, 'resume')).status, 'succeeded');
  record('Docker pause/resume with postcondition');
  assert.equal((await operate(solo.id, 'stop')).status, 'succeeded');
  assert.equal((await operate(solo.id, 'start')).status, 'succeeded');
  const dlog = await serviceLogs(solo.id, 'local');
  assert(!dlog.text.includes('fixture-secret'));
  record('standalone lifecycle and Docker logs');
  const cfg = JSON.parse(await readFile(path.join(dir, 'state/definitions.json'), 'utf8'));
  assert.equal(cfg[0].unit, defined.unit);
  const { ManagedDefinitions } = await import('./service-host/managed.mjs');
  const reloaded = new ManagedDefinitions({ stateDir: path.join(dir, 'state'), allowedUnits: [] }, {}, {});
  await reloaded.load();
  assert.equal(reloaded.definitions[0].unit, defined.unit);
  record('registered definition survives connector reload');
  const { storageOverview, storageManager } = await import('../backend/src/services/storage-center.js');
  storageFixture = 'sop-storage-fixture-' + suffix;
  await run('docker', ['volume', 'create', '--label', 'composeops.fixture=' + suffix, storageFixture]);
  const storage = await storageOverview('local');
  assert.equal(storage.native.status, 'ready');
  const target = storage.volumes.find(v => v.name === storageFixture);
  assert(target && target.risk.level === 'high');
  assert(storage.containers.some(c => c.name === container));
  const plan = await storageManager.preview({hostId:'local', revision:storage.revision, scanVersion:storage.scanVersion, scannedAt:storage.scannedAt, targets:[{kind:'volume',id:target.name,identity:target.identity}]});
  const request = {planId:plan.id,fingerprint:plan.fingerprint,requestId:randomUUID(),confirm:'CLEAN_SELECTED_RESOURCES',volumeConfirmation:storageFixture};
  const cleaned = await storageManager.execute(request,'isolated-acceptance');
  assert.equal(cleaned.status,'succeeded');
  assert.equal((await storageManager.execute(request)).requestId,cleaned.requestId);
  storageFixture = null;
  record('real disposable volume preview, strong confirmation, removal verification and deduplication');
} finally {
  if (storageFixture) await run('docker',['volume','rm',storageFixture]).catch(()=>{});
  if (createdCompose)
    await run('docker', ['compose', '-p', project, '-f', path.join(dir, 'compose.yml'), 'down']).catch(() => {});
  if (createdContainer) await run('docker', ['rm', '-f', container]).catch(() => {});
  for (const u of [...registered, ...(createdUnit ? [unit] : [])]) {
    await run('systemctl', ['--user', 'disable', u]).catch(() => {});
    await run('systemctl', ['--user', 'stop', u]).catch(() => {});
    await rm(path.join(os.homedir(), '.config/systemd/user', u), { force: true });
  }
  await run('systemctl', ['--user', 'stop', scope + '.scope']).catch(() => {});
  manual?.kill();
  await run('systemctl', ['--user', 'daemon-reload']).catch(() => {});
  if (server) await new Promise((r) => server.close(r));
  await writeFile(path.join(dir, 'evidence.json'), JSON.stringify({ evidence, cleaned: true }, null, 2));
  console.log('Evidence: ' + path.join(dir, 'evidence.json'));
}

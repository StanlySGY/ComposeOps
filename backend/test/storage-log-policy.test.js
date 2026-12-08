import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const directory = await mkdtemp(path.join(os.tmpdir(), 'storage-log-policy-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.COMPOSEOPS_SERVICE_HOST_SOCKET = path.join(directory, 'unconnected.sock');
const { storageAnalysis } = await import('../src/services/storage-center.js');
const { getDockerForHost } = await import('../src/services/docker-hosts.js');
const { invalidateDiskUsage } = await import('../src/services/docker-disk-usage.js');
const { registerServicePlatformTools } = await import('../src/services/tools/service-platform-tools.js');
const { buildApp } = await import('../src/app.js');
const { setPassword, issueSession } = await import('../src/lib/auth.js');
const docker = getDockerForHost('local');
const tools = new Map();
registerServicePlatformTools({ registerTool: (name, tool) => tools.set(name, tool) });
const id = 'a'.repeat(64);
const row = { Id: id, Names: ['/fixture'], State: 'exited', Mounts: [], SizeRw: 0, Labels: {} };
const methods = ['info', 'listContainers', 'getContainer', 'listImages', 'listVolumes', 'listNetworks', 'df'];
const original = Object.fromEntries(methods.map(key => [key, docker[key]]));
const socket = docker.modem.socketPath;
const app = await buildApp({ logger: false });
setPassword('fixture-only-password');
let cookie;
issueSession({ header: (_, value) => { cookie = value.split(';')[0]; } });
test.beforeEach(() => {
  invalidateDiskUsage('local');
  docker.modem.socketPath = socket;
  Object.assign(docker, {
    info: async () => ({ ID: 'engine-a' }), listContainers: async () => [row],
    getContainer: () => ({ inspect: async () => ({ Id: id, HostConfig: { LogConfig: { Type: 'json-file', Config: {} } }, Config: { Env: ['TOKEN=never-return-this'] } }) }),
    listImages: async () => [], listVolumes: async () => ({ Volumes: [] }), listNetworks: async () => [],
    df: async () => ({ LayersSize: 0, Images: [], Containers: [], Volumes: [], BuildCache: [] }),
  });
});
test.after(async () => {
  Object.assign(docker, original); docker.modem.socketPath = socket;
  invalidateDiskUsage('local'); await app.close(); await rm(directory, { recursive: true, force: true });
});

test('storage analysis retains logging evidence independently of unavailable host directories', async () => {
  const report = await storageAnalysis('local');
  assert.equal(report.native.status, 'failed');
  assert.equal(report.logPolicies.counts.unbounded, 1);
  assert.equal(report.logPolicies.rows[0].containerState, 'exited');
  assert.equal(report.sources.find(source => source.kind === 'container-logging').complete, true);
  assert.equal(JSON.stringify(report).includes('never-return-this'), false);
});
test('storage analysis shares a concurrent scan and rejects a changed connection', async () => {
  let finish;
  docker.getContainer = () => ({ inspect: () => new Promise(resolve => { finish = resolve; }) });
  const first = storageAnalysis('local'), second = storageAnalysis('local');
  assert.equal(first, second);
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  docker.modem.socketPath = '/fixture-connection-changed.sock';
  finish({ Id: id, HostConfig: { LogConfig: { Type: 'local', Config: {} } } });
  await assert.rejects(first, error => error.statusCode === 409);
});
test('admin storage API includes bounded evidence and remains inaccessible without authentication', async () => {
  const anonymous = await app.inject({ url: '/api/v1/ops/storage/analysis?hostId=local' });
  assert.equal(anonymous.statusCode, 401);
  const response = await app.inject({ url: '/api/v1/ops/storage/analysis?hostId=local', headers: { cookie } });
  assert.equal(response.statusCode, 200);
  const report = response.json();
  assert.equal(report.logPolicies.rows[0].state, 'unbounded');
  assert.equal(report.logPolicies.limits.maxContainers, 200);
  assert.equal(report.logPolicies.limits.timeoutMs, 8000);
});
test('Agent analysis returns the same policy and read-only admin metadata', async () => {
  const tool = tools.get('storage.analyze');
  assert.equal(tool.readOnly, true); assert.equal(tool.requiredPermission, 'admin');
  const report = await tool.execute({ hostId: 'local' });
  assert.equal(report.logPolicies.rows[0].state, 'unbounded');
  assert.equal(report.sources.find(source => source.kind === 'container-logging').complete, true);
});
test('Agent never merges a different engine policy into a valid overview or source status', async () => {
  let count = 0;
  docker.info = async () => ({ ID: ++count === 1 ? 'overview-engine' : 'analysis-engine' });
  const report = await tools.get('storage.analyze').execute({ hostId: 'local' });
  assert.equal(report.logPolicies.reason, 'snapshot_mismatch');
  assert.deepEqual(report.logPolicies.rows, []);
  assert.equal(report.sources.find(source => source.kind === 'container-logging').complete, false);
});
test('Agent retains an actual logging inventory failure instead of disguising it as an engine mismatch', async () => {
  let count = 0;
  docker.info = async () => { if (++count === 1) return { ID: 'engine-a' }; throw Error('unavailable'); };
  const report = await tools.get('storage.analyze').execute({ hostId: 'local' });
  assert.equal(report.logPolicies.reason, 'inventory_unavailable');
  assert.equal(report.sources.find(source => source.kind === 'container-logging').status, 'failed');
});

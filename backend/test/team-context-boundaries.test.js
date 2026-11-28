import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { saveAccount } from '../src/lib/accounts.js';
import db, { setProjectPreference, setSetting } from '../src/lib/db.js';
import { getDockerForHost, hostConnectionRevision } from '../src/services/docker-hosts.js';
import { scanProjects, invalidateScanCache } from '../src/services/scanner.js';
process.env.SERVE_FRONTEND = '0';
const docker = getDockerForHost('local'), original = { list: docker.listContainers, get: docker.getContainer, socketPath: docker.modem.socketPath };
const containerId = 'c'.repeat(64);
const row = { Id: containerId, Names: ['/member-app'], State: 'running', Status: 'Up', Image: 'synthetic:v1', Labels: { 'com.docker.compose.project': 'member-app', 'com.docker.compose.service': 'web' }, HostConfig: {}, Ports: [] };
const inspection = () => ({ Id: containerId, Config: { Labels: row.Labels }, State: { Running: true, Status: 'running' } });
let onLogs, onWrite, onInspect, listCalls, onList;
function resetDocker() {
  onLogs = onWrite = onInspect = onList = () => {}; listCalls = 0; docker.modem.socketPath = original.socketPath;
  docker.listContainers = async () => { await onList(++listCalls); return [row]; };
  docker.getContainer = () => ({ inspect: async () => { await onInspect(); return inspection(); }, logs: async () => { await onLogs(); return Buffer.from('SYNTHETIC_OLD_NODE_LOG'); }, restart: async () => { await onWrite(); } });
  invalidateScanCache();
}
resetDocker(); setSetting('docker.hosts', JSON.stringify([{ id: 'remote', type: 'local', name: '合成远端', connectionRevision: 'synthetic-v1' }]));
const [localProject] = await scanProjects('local'), [remoteProject] = await scanProjects('remote');
const grants = [{ hostId: 'local', projectId: localProject.id }, { hostId: 'remote', projectId: remoteProject.id }];
let account = saveAccount({ username: 'contextoperator', password: 'synthetic-operator-password', role: 'operator', grants }, 'admin');
const app = await buildApp({ logger: false });
await app.inject({ method: 'POST', url: '/api/v1/auth/setup', payload: { password: 'synthetic-admin-password' } });
let headers;
test.beforeEach(async () => {
  resetDocker(); setProjectPreference(localProject.id, { managed: true }); setProjectPreference(remoteProject.id, { managed: true });
  account = saveAccount({ ...account, enabled: true, grants }, 'admin');
  const result = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: account.username, password: 'synthetic-operator-password' } });
  assert.equal(result.statusCode, 200, result.body); headers = { cookie: result.headers['set-cookie'].split(';')[0] };
});
test.after(async () => { await app.close(); docker.listContainers = original.list; docker.getContainer = original.get; docker.modem.socketPath = original.socketPath; invalidateScanCache(); });
const url = suffix => `/api/v1/team/projects/local/${localProject.id}/containers/${containerId}/${suffix}`;
const action = () => app.inject({ method: 'POST', url: url('action'), headers, payload: { action: 'restart', confirmContainerId: containerId } });
const audit = () => db.prepare('SELECT action,details_json FROM account_audit WHERE target=? ORDER BY id DESC LIMIT 1').get(containerId);

test('team logs: changed connection while reading discards old-node content', async () => {
  onLogs = () => { docker.modem.socketPath = '/synthetic/changed.sock'; };
  const response = await app.inject({ url: url('logs'), headers }); assert.equal(response.statusCode, 409, response.body); assert.doesNotMatch(response.body, /SYNTHETIC_OLD_NODE_LOG/);
});
test('team logs: removing management during reading invalidates content', async () => {
  onLogs = () => setProjectPreference(localProject.id, { managed: false });
  const response = await app.inject({ url: url('logs'), headers }); assert.equal(response.statusCode, 403, response.body); assert.doesNotMatch(response.body, /SYNTHETIC_OLD_NODE_LOG/);
});
test('team action: changed connection after write is unknown, with original revision recorded', async () => {
  const revision = hostConnectionRevision('local'); onWrite = () => { docker.modem.socketPath = '/synthetic/changed.sock'; };
  const response = await action(); assert.equal(response.statusCode, 502, response.body); assert.equal(audit().action, 'container_action_unknown'); assert.equal(JSON.parse(audit().details_json).hostRevision, revision);
});
test('team action: access revoked during write cannot report verified success', async () => {
  onWrite = () => { account = saveAccount({ ...account, grants: [] }, 'admin'); };
  const response = await action(); assert.equal(response.statusCode, 502, response.body); assert.equal(audit().action, 'container_action_unknown');
});
test('team target: removing management during initial inspect prevents the write', async () => {
  let writes = 0; onWrite = () => { writes++; }; onInspect = () => setProjectPreference(localProject.id, { managed: false });
  const response = await action(); assert.equal(response.statusCode, 403, response.body); assert.equal(writes, 0);
});
test('team list: revocation while later node loads cannot return earlier authorized data', async () => {
  onList = count => { if (count === 2) account = saveAccount({ ...account, grants: [grants[1]] }, 'admin'); };
  const response = await app.inject({ url: '/api/v1/team/projects', headers }); assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().projects.map(p => p.hostId), ['remote']);
});
test('team list: management removal while later node loads cannot keep earlier project', async () => {
  onList = count => { if (count === 2) setProjectPreference(localProject.id, { managed: false }); };
  const response = await app.inject({ url: '/api/v1/team/projects', headers }); assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().projects.map(p => p.hostId), ['remote']);
});
test('team action: connection changes during final inspection cannot pass verification', async () => {
  let inspections = 0; onInspect = () => { if (++inspections === 2) docker.modem.socketPath = '/synthetic/changed.sock'; };
  const response = await action(); assert.equal(response.statusCode, 502, response.body); assert.equal(audit().action, 'container_action_unknown');
});
test('team action: final container identity is rechecked and never automatically replayed', async () => {
  let inspections = 0, writes = 0;
  docker.getContainer = () => ({ inspect: async () => ({ ...inspection(), Id: ++inspections === 1 ? containerId : 'different-container' }), restart: async () => { writes++; } });
  const response = await action(); assert.equal(response.statusCode, 502, response.body); assert.equal(writes, 1); assert.equal(audit().action, 'container_action_unknown');
});
test('team list: changed earlier node is unavailable after later node completes', async () => {
  onList = count => { if (count === 2) docker.modem.socketPath = '/synthetic/changed.sock'; };
  const response = await app.inject({ url: '/api/v1/team/projects', headers }); assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().projects.map(p => p.hostId), ['remote']); assert.equal(response.json().unavailable[0].hostId, 'local');
});
test('team action: stable original identity records a verified result and original revision', async () => {
  const revision = hostConnectionRevision('local'); let writes = 0; onWrite = () => { writes++; };
  const response = await action(); assert.equal(response.statusCode, 200, response.body); assert.equal(response.json().ok, true); assert.equal(writes, 1);
  assert.equal(audit().action, 'container_action_finished'); assert.equal(JSON.parse(audit().details_json).hostRevision, revision);
});
test('team action: HTTP response explicitly identifies uncertain results without internal details', async () => {
  onWrite = () => { throw new Error('synthetic Docker socket details /private/node.sock'); };
  const response = await action(); assert.equal(response.statusCode, 502, response.body);
  assert.equal(response.json().error, 'operation_outcome_unknown'); assert.match(response.json().message, /结果未确认/); assert.doesNotMatch(response.body, /private|socket details/);
});

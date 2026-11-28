import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { saveAccount } from '../src/lib/accounts.js';
import { setProjectPreference, createAiSession } from '../src/lib/db.js';
import { getDockerForHost, hostConnectionRevision } from '../src/services/docker-hosts.js';
import { scanProjects, invalidateScanCache } from '../src/services/scanner.js';
import { MemberAgent } from '../src/services/agent/member-agent.js';
import { createRun } from '../src/services/agent/run-store.js';
import { resetSecretRedactor, harvestSecretValues } from '../src/lib/secret-redactor.js';

process.env.SERVE_FRONTEND = '0';
const docker = getDockerForHost('local'), original = { list: docker.listContainers, get: docker.getContainer };
const containerId = 'e'.repeat(64), labels = { 'com.docker.compose.project': 'member-log', 'com.docker.compose.service': 'web' };
let payload = Buffer.from('ordinary log');
docker.listContainers = async () => [{ Id: containerId, Names: ['/member-log'], State: 'running', Status: 'Up', Image: 'synthetic:v1', Labels: labels, HostConfig: {}, Ports: [] }];
docker.getContainer = () => ({ inspect: async () => ({ Id: containerId, Config: { Labels: labels }, State: { Running: true, Status: 'running' } }), logs: async () => payload });
invalidateScanCache();
const [project] = await scanProjects('local'); setProjectPreference(project.id, { managed: true });
const account = saveAccount({ username: 'logmember', password: 'synthetic-member-password', role: 'operator', grants: [{ hostId: 'local', projectId: project.id }] }, 'admin');
const app = await buildApp({ logger: false });
await app.inject({ method: 'POST', url: '/api/v1/auth/setup', payload: { password: 'synthetic-admin-password' } });
const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: account.username, password: 'synthetic-member-password' } });
assert.equal(login.statusCode, 200);
const headers = { cookie: login.headers['set-cookie'].split(';')[0] }, agent = new MemberAgent();
const context = { initiator: account.id, sessionId: createAiSession(), hostId: 'local', projectId: project.id,
  memberScope: { accountId: account.id, accountRevision: account.revision, hostId: 'local', projectId: project.id, hostRevision: hostConnectionRevision('local') } };
context.durableRunId = createRun('脱敏测试', context, account.id).id;
test.beforeEach(() => resetSecretRedactor());
test.after(async () => { await app.close(); docker.listContainers = original.list; docker.getContainer = original.get; invalidateScanCache(); resetSecretRedactor(); });
const readers = [
  { name: 'member HTTP', limit: 128000, read: async () => { const res = await app.inject({ url: `/api/v1/team/projects/local/${project.id}/containers/${containerId}/logs`, headers }); if (res.statusCode !== 200) throw Object.assign(new Error(res.json().message), { statusCode: res.statusCode }); return res.json(); } },
  { name: 'member Agent', limit: 16000, read: async () => (await agent.executeTool('compose.logs', { containerId }, context)).result },
];
function frame(text, type = 1) { const data = Buffer.from(text), header = Buffer.alloc(8); header[0] = type; header.writeUInt32BE(data.length, 4); return Buffer.concat([header, data]); }
for (const { name, limit, read } of readers) {
  test(`${name}: a secret assignment outside the visible tail still masks its repeated value`, async () => {
    const secret = 'syntheticSecretRepeat74bQ';
    payload = Buffer.from(`PASSWORD=${secret}\n${'ordinary line\n'.repeat(Math.ceil(limit / 14))}echo ${secret}\nLATEST_LOG_MARKER`);
    const result = await read(); assert.ok(!result.logs.includes(secret)); assert.ok(result.logs.endsWith('LATEST_LOG_MARKER')); assert.ok(result.truncated);
  });
  test(`${name}: cutting the beginning of a quoted secret never exposes its suffix`, async () => {
    const secret = 'syntheticQuotedTailPassword78';
    payload = Buffer.from(`password="${secret}"\n${'x'.repeat(limit - 10)}`);
    const result = await read(); assert.ok(!result.logs.includes(secret.slice(-8)), 'secret tail must not appear');
  });
  test(`${name}: the latest log survives the shared redactor default limit`, async () => {
    payload = Buffer.from('normal log\n'.repeat(1500) + 'LATEST_LOG_MARKER');
    const result = await read(); assert.ok(result.logs.endsWith('LATEST_LOG_MARKER')); assert.ok(result.logs.length <= limit);
  });
  test(`${name}: UTF-8 and multiplex headers do not count as omitted log text`, async () => {
    const content = '中'.repeat(Math.ceil(limit / 3)) + '\nLATEST_LOG_MARKER';
    payload = Buffer.concat([frame(content.slice(0, 100)), frame(content.slice(100), 2)]);
    const result = await read(); assert.equal(result.logs, content); assert.equal(result.truncated, false);
  });
  test(`${name}: oversized snapshots fail closed instead of skipping secret discovery`, async () => {
    payload = Buffer.from('x'.repeat(2_000_001));
    await assert.rejects(read(), { statusCode: 413 });
  });
  test(`${name}: too many distinct sensitive values fail closed instead of evicting current secrets`, async () => {
    const values = Array.from({ length: 301 }, (_, i) => `syntheticLogValue${i}Q`);
    payload = Buffer.from(values.map(value => `PASSWORD=${value}`).join('\n') + '\n' + values[0]);
    await assert.rejects(read(), { statusCode: 413 });
  });
  test(`${name}: values already in a full global cache remain masked during local eviction`, async () => {
    const values = Array.from({ length: 300 }, (_, i) => `syntheticCacheValue${i}Q`);
    harvestSecretValues(values.map(value => `PASSWORD=${value}`).join('\n'));
    payload = Buffer.from(`PASSWORD=${values[0]}\nPASSWORD=syntheticNewValue77\necho ${values[0]}\nLATEST_LOG_MARKER`);
    const result = await read(); assert.ok(!result.logs.includes(values[0])); assert.ok(result.logs.endsWith('LATEST_LOG_MARKER'));
  });
  test(`${name}: request-local secrets longer than the global cache limit are still masked`, async () => {
    const secret = 'syntheticLongSecretPart'.repeat(24);
    payload = Buffer.from(`PASSWORD=${secret}\n${'ordinary line\n'.repeat(Math.ceil(limit / 14))}echo ${secret}\nLATEST_LOG_MARKER`);
    const result = await read(); assert.ok(!result.logs.includes('syntheticLongSecretPart')); assert.ok(result.logs.endsWith('LATEST_LOG_MARKER'));
  });
  test(`${name}: a shorter local value cannot expose the suffix of a longer known secret`, async () => {
    const prefix = 'syntheticCommonSecretPrefix', value = prefix + '-remainingSensitiveTail';
    harvestSecretValues(`PASSWORD=${value}`);
    payload = Buffer.from(`TOKEN=${prefix}\necho ${value}\nLATEST_LOG_MARKER`);
    const result = await read(); assert.ok(!result.logs.includes('remainingSensitiveTail')); assert.ok(result.logs.endsWith('LATEST_LOG_MARKER'));
  });
}

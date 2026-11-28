import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import Fastify from 'fastify';
import db, { setProjectPreference } from '../src/lib/db.js';
import { createTelemetryCredential, authenticateTelemetry, revokeTelemetryCredential } from '../src/services/sre-telemetry.js';
import telemetryRoutes from '../src/routes/telemetry.js';

let sequence = 0, host, project, deps, onScan, onInfo, infoCalls;
test.beforeEach(() => {
  host = { id: 'telemetry-context-' + ++sequence, type: 'local', updatedAt: 1 };
  project = { id: host.id + '-app', hostId: host.id, projectName: 'app', managed: true, containers: [{ id: 'web', service: 'web' }] };
  setProjectPreference(project.id, { managed: true }); onScan = onInfo = () => {}; infoCalls = 0;
  deps = { host: () => host, scan: async () => { await onScan(); return [project]; }, dockerForHost: () => ({ info: async () => { infoCalls++; await onInfo(); return { ID: 'synthetic-engine' }; } }) };
  db.prepare('DELETE FROM sre_telemetry_credentials').run();
});
const create = () => createTelemetryCredential({ name: '合成遥测凭据', hostId: host.id, projectId: project.id, services: ['web'] }, 'synthetic-admin', deps);
const authenticate = token => authenticateTelemetry('Bearer ' + token, deps);
const count = () => db.prepare('SELECT COUNT(*) AS n FROM sre_telemetry_credentials').get().n;

test('telemetry creation: host changes during project scan cannot bind old inventory to a new node', async () => {
  onScan = () => { host.updatedAt++; };
  await assert.rejects(create(), /节点|变化/); assert.equal(count(), 0);
});
test('telemetry creation: removing management while engine identity loads prevents credential issuance', async () => {
  onInfo = () => setProjectPreference(project.id, { managed: false });
  await assert.rejects(create(), /纳管|失效/); assert.equal(count(), 0);
});
test('telemetry authentication: revocation while engine info loads cannot return an authorized credential', async () => {
  const { token, credential } = await create(); onInfo = () => revokeTelemetryCredential(credential.id);
  await assert.rejects(authenticate(token), /撤销|失效/);
});
test('telemetry authentication: node changes during engine lookup invalidate the response', async () => {
  const { token } = await create(); onInfo = () => { host.updatedAt++; };
  await assert.rejects(authenticate(token), /节点|变化/);
});
test('telemetry authentication: management removal during identity lookup is rechecked', async () => {
  const { token } = await create(); onInfo = () => setProjectPreference(project.id, { managed: false });
  await assert.rejects(authenticate(token), /失效|纳管/);
});
function body() { return { resourceLogs: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'web' } }] }, scopeLogs: [{ logRecords: [{ timeUnixNano: (BigInt(Date.now()) * 1000000n).toString(), body: { stringValue: 'synthetic telemetry' }, severityNumber: 9 }] }] }] }; }
async function ingestDuring(change) {
  const { token, credential } = await create(), app = Fastify();
  await app.register(telemetryRoutes, { prefix: '/otlp/v1', authenticate: header => authenticateTelemetry(header, deps) });
  try {
    const payload = new Readable({ read() { change(credential); this.push(JSON.stringify(body())); this.push(null); } });
    const response = await app.inject({ method: 'POST', url: '/otlp/v1/logs', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, payload });
    return { response, credential };
  } finally { await app.close(); }
}
test('telemetry HTTP: scope is rechecked after a slow body arrives and before persistence', async () => {
  const { response, credential } = await ingestDuring(() => { host.updatedAt++; });
  assert.equal(response.statusCode, 403, response.body);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sre_telemetry WHERE credential_id=?').get(credential.id).n, 0);
});
test('telemetry HTTP: revocation during body ingestion remains rejected', async () => {
  const { response } = await ingestDuring(credential => revokeTelemetryCredential(credential.id));
  assert.equal(response.statusCode, 401, response.body);
});
test('telemetry HTTP: a changed service scope cannot reuse the earlier authorization', async () => {
  const { response, credential } = await ingestDuring(row => db.prepare('UPDATE sre_telemetry_credentials SET services_json=? WHERE id=?').run('["replacement"]', row.id));
  assert.equal(response.statusCode, 403, response.body);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sre_telemetry WHERE credential_id=?').get(credential.id).n, 0);
});
test('telemetry HTTP: removing management after authentication rejects the arriving body', async () => {
  const { response } = await ingestDuring(() => setProjectPreference(project.id, { managed: false }));
  assert.equal(response.statusCode, 401, response.body);
});
test('telemetry HTTP: stable scope is accepted without a second Docker identity round-trip', async () => {
  const { response } = await ingestDuring(() => {}); assert.equal(response.statusCode, 200, response.body); assert.equal(infoCalls, 2, 'one creation lookup and one cached authentication lookup');
});

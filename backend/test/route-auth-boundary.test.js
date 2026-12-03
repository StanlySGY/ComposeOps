import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket from 'ws';
import { buildApp } from '../src/app.js';
import { issueSession, setPassword } from '../src/lib/auth.js';
import { saveAccount } from '../src/lib/accounts.js';

process.env.SERVE_FRONTEND = '0';
process.env.EMBED_MODE = '0';
setPassword('route-boundary-admin-password');
const member = saveAccount({ username: 'boundary-member', password: 'route-boundary-member-password', role: 'operator', grants: [] }, 'admin');
function session(accountId = null) {
  let cookie;
  issueSession({ header: (_name, value) => { cookie = value.split(';')[0]; } }, false, accountId);
  return { cookie };
}
const adminHeaders = session();
const memberHeaders = session(member.id);
const app = await buildApp({ logger: false });
let privateCalls = 0;
app.route({ method: ['GET', 'POST', 'DELETE'], url: '/api/v1/auth-boundary-fixture', handler: async () => ({ call: ++privateCalls }) });
app.get('/api/v1/team/auth-boundary-fixture', async request => ({ role: request.principal?.role }));
app.get('/ws/auth-boundary-fixture', { websocket: true }, socket => socket.send('connected'));
await app.listen({ port: 0, host: '127.0.0.1' });
test.after(() => app.close());

const encodedPrefixes = ['/%61pi/v1/', '/a%70i/v1/', '/ap%69/v1/', '/api/%761/', '/api/v%31/'];

test('encoded API prefixes cannot bypass session authentication for reads or writes', async () => {
  const before = privateCalls;
  for (const prefix of encodedPrefixes) {
    for (const method of ['GET', 'POST', 'DELETE']) {
      const response = await app.inject({ method, url: prefix + 'auth-boundary-fixture' });
      assert.equal(response.statusCode, 401, `${method} ${prefix}`);
      assert.equal(response.json().error, 'unauthorized');
    }
  }
  assert.equal(privateCalls, before);
});

test('encoded global API routes remain administrator-only for valid member sessions', async () => {
  const before = privateCalls;
  for (const prefix of encodedPrefixes) {
    const response = await app.inject({ url: prefix + 'auth-boundary-fixture', headers: memberHeaders });
    assert.equal(response.statusCode, 403, prefix);
    assert.equal(response.json().error, 'admin_required');
  }
  assert.equal(privateCalls, before);
});

test('encoded API writes still validate Origin before invoking the handler', async () => {
  const before = privateCalls;
  for (const prefix of encodedPrefixes) {
    const response = await app.inject({ method: 'POST', url: prefix + 'auth-boundary-fixture', headers: { ...adminHeaders, origin: 'https://attacker.example' } });
    assert.equal(response.statusCode, 403, prefix);
    assert.equal(response.json().error, 'origin_rejected');
  }
  assert.equal(privateCalls, before);
  const allowed = await app.inject({ method: 'POST', url: '/%61pi/v1/auth-boundary-fixture', headers: { ...adminHeaders, host: 'panel.test', origin: 'http://panel.test' } });
  assert.equal(allowed.statusCode, 200);
  assert.equal(privateCalls, before + 1);
});

test('matched public auth and member routes preserve their intended access after encoding', async () => {
  for (const url of ['/%61pi/v1/auth/status?ts=1', '/api/v1/%61uth/status?ts=1']) {
    const response = await app.inject({ url });
    assert.equal(response.statusCode, 200, url);
    assert.equal(response.json().authenticated, false);
  }
  const response = await app.inject({ url: '/%61pi/v1/team/auth-boundary-fixture', headers: memberHeaders });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().role, 'operator');
  const crossSite = await app.inject({ method: 'POST', url: '/%61pi/v1/auth/login', headers: { origin: 'https://attacker.example' }, payload: { password: 'irrelevant' } });
  assert.equal(crossSite.statusCode, 403);
  assert.equal(crossSite.json().error, 'origin_rejected');
});

test('only the matched GitOps webhook route receives the independent-token exemption', async () => {
  for (const url of ['/api/v1/gitops/webhook/missing', '/%61pi/v1/gitops/%77ebhook/missing']) {
    const response = await app.inject({ method: 'POST', url });
    assert.equal(response.statusCode, 403, url);
    assert.equal(response.json().error, 'webhook_disabled');
  }
  // This GET matches /gitops/:id/history, with id="webhook". It is not a webhook.
  for (const prefix of ['/api/v1/', '/%61pi/v1/']) {
    const response = await app.inject({ url: prefix + 'gitops/webhook/history' });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json().error, 'unauthorized');
  }
});

function handshake(url, headers) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${app.server.address().port}${url}`, { headers, handshakeTimeout: 5000 });
    socket.once('open', () => { resolve(101); socket.terminate(); });
    socket.once('unexpected-response', (_request, response) => {
      response.resume();
      resolve(response.statusCode);
      socket.terminate();
    });
    socket.on('error', reject);
  });
}

test('real encoded WebSocket upgrades enforce authentication, role and Origin', async () => {
  for (const prefix of ['/ws/', '/%77s/', '/w%73/']) {
    const url = prefix + 'auth-boundary-fixture';
    assert.equal(await handshake(url, {}), 401, prefix + ' unauthenticated');
    assert.equal(await handshake(url, memberHeaders), 403, prefix + ' member');
    assert.equal(await handshake(url, { ...adminHeaders, origin: 'https://attacker.example' }), 403, prefix + ' cross-site');
    assert.equal(await handshake(url, adminHeaders), 101, prefix + ' administrator');
  }
});

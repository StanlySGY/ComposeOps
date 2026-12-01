import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
const dir = await mkdtemp(path.join(os.tmpdir(), 'sop-api-'));
process.env.DB_PATH = path.join(dir, 'db');
process.env.COMPOSEOPS_SERVICE_HOST_SOCKET = path.join(dir, 'host.sock');
const { buildApp } = await import('../src/app.js');
const { setPassword, issueSession } = await import('../src/lib/auth.js');
const { normalizeService } = await import('../src/services/service-platform/domain.js');
const { groupDockerServices, DockerAdapter } = await import('../src/services/service-platform/runtimes/docker.js');
const { registerServicePlatformTools } = await import('../src/services/tools/service-platform-tools.js');
const id = 'systemd:' + Buffer.from('user:fixture.service').toString('base64url');
const entity = {
  id,
  hostId: 'local',
  runtimeId: 'user:fixture.service',
  runtime: 'systemd',
  name: 'fixture',
  displayName: 'fixture',
  status: 'running',
  pid: 4321,
  startedAt: '2026-12-01T00:00:00.000Z',
  managed: true,
  capabilities: { inspect: true, restart: true, stop: true, logs: true },
  metadata: { unit: 'fixture.service' },
  ports: [],
  resources: {},
};
const fingerprint = normalizeService(entity).fingerprint;
let effects = 0,
  gate = null,
  unknown = false;
const host = http.createServer(async (req, res) => {
  for await (const _chunk of req) {
    /* consume bounded fixture request */
  }
  if (req.url.startsWith('/inspect')) {
    res.end(JSON.stringify(entity));
    return;
  }
  if (req.url.startsWith('/logs')) {
    res.end(
      JSON.stringify({
        text: 'TOKEN=fixture-log-secret\nfixture-log-secret',
        bounded: true,
      }),
    );
    return;
  }
  if (req.url === '/operation') {
    effects++;
    if (gate) await gate;
    res.end(
      JSON.stringify({
        status: unknown ? 'outcome_unknown' : 'succeeded',
        verified: !unknown,
      }),
    );
    return;
  }
  res.end(JSON.stringify({ services: [entity], runtimes: [], ports: [] }));
});
await new Promise((r) => host.listen(process.env.COMPOSEOPS_SERVICE_HOST_SOCKET, r));
setPassword('fixture-only-password');
let cookie = '';
issueSession({
  header: (_k, v) => {
    cookie = v.split(';')[0];
  },
});
const app = await buildApp({ logger: false });
const input = () => ({
  id,
  hostId: 'local',
  action: 'restart',
  requestId: randomUUID(),
  expectedFingerprint: fingerprint,
  confirmed: true,
});
const call = (payload, headers = { cookie }) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/service-platform/operations',
    payload,
    headers,
  });
test.after(async () => {
  await app.close();
  await new Promise((r) => host.close(r));
  await rm(dir, { recursive: true, force: true });
});
test('unified API respects authentication, Origin and strict parameters', async () => {
  assert.equal((await call(input(), {})).statusCode, 401);
  assert.equal((await call(input(), { cookie, origin: 'https://foreign.example' })).statusCode, 403);
  assert.equal((await call({ ...input(), action: 'shell' })).statusCode, 400);
  assert.equal(
    (
      await app.inject({
        url: '/api/v1/service-platform/detail',
        headers: { cookie },
      })
    ).statusCode,
    400,
  );
  assert.equal((await call({ ...input(), expectedFingerprint: '0'.repeat(64) })).statusCode, 409);
  assert.equal(effects, 0);
});
test('same receipt is never dispatched twice and conflicts are rejected', async () => {
  const p = input();
  assert.equal((await call(p)).json().status, 'succeeded');
  assert.equal(effects, 1);
  assert.equal((await call(p)).json().status, 'succeeded');
  assert.equal(effects, 1);
  assert.equal((await call({ ...p, action: 'stop' })).statusCode, 409);
});
test('overlapping mutations and manual reconciliation cannot race a pending effect', async () => {
  let release;
  gate = new Promise((r) => {
    release = r;
  });
  const p = input();
  const pending = call(p);
  for (let n = 0; n < 100 && effects < 2; n++) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await call(input())).statusCode, 409);
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/service-platform/operations/reconcile',
        headers: { cookie },
        payload: {
          ...p,
          confirmation: '已人工核对，不重放',
          reason: 'fixture state reviewed',
        },
      })
    ).statusCode,
    409,
  );
  release();
  await pending;
  gate = null;
  assert.equal(effects, 2);
});
test('unknown receipt blocks new effects; manual review does not turn it into success', async () => {
  unknown = true;
  const p = input();
  assert.equal((await call(p)).json().status, 'outcome_unknown');
  assert.equal((await call(input())).statusCode, 409);
  const r = await app.inject({
    method: 'POST',
    url: '/api/v1/service-platform/operations/reconcile',
    headers: { cookie },
    payload: {
      ...p,
      confirmation: '已人工核对，不重放',
      reason: 'fixture state reviewed',
    },
  });
  assert.equal(r.json().status, 'reconciled_unknown');
  assert.equal(r.json().verified, false);
  assert.equal((await call(p)).json().status, 'reconciled_unknown');
  assert.equal(effects, 3);
  unknown = false;
});
test('closing a not-yet-received request creates durable no-dispatch evidence', async () => {
  const p = input();
  const r = await app.inject({
    method: 'POST',
    url: '/api/v1/service-platform/operations/reconcile',
    headers: { cookie },
    payload: {
      ...p,
      confirmation: '已人工核对，不重放',
      reason: 'fixture request never received',
    },
  });
  assert.equal(r.json().status, 'closed_not_dispatched');
  assert.equal((await call(p)).json().status, 'closed_not_dispatched');
  assert.equal(effects, 3);
});
test('Compose replicas group once while standalone is one flat service', () => {
  const rows = [
    {
      id: '1',
      projectId: 'p',
      service: 'web',
      name: 'web-1',
      state: 'running',
    },
    {
      id: '2',
      projectId: 'p',
      service: 'web',
      name: 'web-2',
      state: 'running',
    },
    { id: '3', name: 'solo', state: 'exited' },
  ];
  const services = groupDockerServices(rows, 'local', 'revision');
  assert.equal(services.length, 2);
  assert.equal(services[0].metadata.containerIds.length, 2);
  assert.equal(services[1].category, 'container');
  assert.equal(services[1].capabilities.restart, false);
});
test('AI writes require hard confirmation and expose bounded read tools', () => {
  const tools = new Map();
  registerServicePlatformTools({
    registerTool: (name, tool) => tools.set(name, tool),
  });
  assert.equal(tools.get('service.operate').confirmationRequired, true);
  assert.equal(tools.get('service.operate').requiredPermission, 'admin');
  assert.equal(tools.get('service.logs').readOnly, true);
  assert.equal(tools.has('service.shell'), false);
});

test('service log API returns a redacted string, never the redactor metadata object', async () => {
  const r = await app.inject({
    url: '/api/v1/service-platform/logs?id=' + encodeURIComponent(id) + '&hostId=local',
    headers: { cookie },
  });
  assert.equal(r.statusCode, 200);
  assert.equal(typeof r.json().text, 'string');
  assert(!r.json().text.includes('fixture-log-secret'));
});

test('Docker partial replica dispatch preserves unknown outcome even for a later HTTP 409', async () => {
  const { getDockerForHost, hostConnectionRevision } = await import('../src/services/docker-hosts.js');
  const docker = getDockerForHost('local'),
    original = docker.getContainer;
  let writes = 0;
  docker.getContainer = (id) => ({
    inspect: async () => {
      if (id === 'second')
        throw Object.assign(new Error('replica disappeared'), {
          statusCode: 409,
        });
      return { State: { Running: true } };
    },
    restart: async () => {
      writes++;
    },
  });
  const s = {
    hostId: 'local',
    capabilities: { restart: true },
    metadata: {
      containerIds: ['first', 'second'],
      hostRevision: hostConnectionRevision('local'),
    },
  };
  try {
    await assert.rejects(
      new DockerAdapter().action(s, 'restart'),
      (e) => e.statusCode === 409 && e.outcomeUnknown === true,
    );
    assert.equal(writes, 1);
    s.metadata.containerIds = ['second'];
    await assert.rejects(new DockerAdapter().action(s, 'restart'), (e) => e.statusCode === 409 && !e.outcomeUnknown);
    assert.equal(writes, 1);
  } finally {
    docker.getContainer = original;
  }
});

test('VPN container identification and protection also use image identity', () => {
  const [s] = groupDockerServices(
    [
      {
        id: 'vpn',
        name: 'work-network',
        image: 'example/openvpn:latest',
        state: 'running',
      },
    ],
    'local',
    'rev',
  );
  assert.equal(s.metadata.application, 'OpenVPN');
  assert.equal(s.metadata.protected, true);
  assert.equal(s.capabilities.stop, false);
});

test('storage center routes enforce authentication, Origin and bounded target schemas',async()=>{
  for(const url of ['/storage/overview?hostId=local','/storage/analysis?hostId=local','/storage/cleanup/history'])assert.equal((await app.inject({url:'/api/v1/ops'+url})).statusCode,401);
  const payload={hostId:'local',revision:'r',targets:[{kind:'volume',id:'fixture',identity:'0'.repeat(64)}]};
  assert.equal((await app.inject({method:'POST',url:'/api/v1/ops/storage/cleanup/preview',headers:{cookie,origin:'https://foreign.example'},payload})).statusCode,403);
  assert.equal((await app.inject({method:'POST',url:'/api/v1/ops/storage/cleanup/preview',headers:{cookie},payload:{...payload,targets:Array(101).fill(payload.targets[0])}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:'/api/v1/ops/storage/cleanup/execute',headers:{cookie},payload:{requestId:randomUUID(),planId:randomUUID(),fingerprint:'0'.repeat(64),confirm:'yes'}})).statusCode,400);
});

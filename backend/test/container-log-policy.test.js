import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Docker from 'dockerode';
import { assessLogPolicy, collectContainerLogPolicies } from '../src/services/container-log-policy.js';

const id = n => n.toString(16).padStart(64, '0');
const config = (Type, Config = {}) => ({ Type, Config });
function fixture(policies = [config('json-file')]) {
  const calls = [];
  const docker = {
    info: async options => { calls.push(['info', options]); return { ID: 'engine-a' }; },
    listContainers: async options => { calls.push(['list', options]); return policies.map((_, i) => ({ Id: id(i), Names: ['/service-' + i], State: i ? 'exited' : 'running', Labels: { 'com.docker.compose.project': 'project', 'com.docker.compose.service': 'service-' + i } })); },
    getContainer: key => ({ inspect: async options => { calls.push(['inspect', key, options]); return { Id: key, HostConfig: { LogConfig: policies[parseInt(key, 16)] }, Config: { Env: ['TOKEN=private-value'] } }; } }),
  };
  return { docker, calls };
}

test('json-file requires an explicit positive size limit; max-file alone does not rotate', () => {
  for (const Config of [{}, { 'max-file': '3' }, { 'max-size': '-1' }]) {
    assert.equal(assessLogPolicy(config('json-file', Config)).state, 'unbounded');
  }
  assert.deepEqual(assessLogPolicy(config('json-file', { 'max-size': '10m', 'max-file': '3' })), {
    driver: 'json-file', state: 'rotating', reason: 'rotation_configured', maxSize: '10m', maxFiles: 3, sizeDefault: false, filesDefault: false,
  });
  assert.equal(assessLogPolicy(config('json-file', { 'max-size': '1KiB' })).maxFiles, 1);
});
test('local driver defaults are rotation settings, not measured bytes', () => {
  const policy = assessLogPolicy(config('local'));
  assert.deepEqual(policy, { driver: 'local', state: 'rotating', reason: 'rotation_configured', maxSize: '20m', maxFiles: 5, sizeDefault: true, filesDefault: true });
  assert.equal(assessLogPolicy(config('local', { 'max-size': '2.5 MB', 'max-file': '2' })).maxSize, '2.5 MB');
});
test('external and disabled logging never imply bounded retention or zero usage', () => {
  for (const driver of ['journald', 'syslog', 'fluentd', 'awslogs', 'third-party-plugin']) {
    assert.equal(assessLogPolicy(config(driver, { 'max-size': '1m', token: 'secret' })).state, 'external');
  }
  assert.deepEqual(assessLogPolicy(config('none')), { driver: 'none', state: 'disabled', reason: 'logging_disabled' });
});
test('missing, malformed, sub-byte and overflowing configuration stays unknown', () => {
  for (const value of [null, {}, [], { Type: '' }, { Type: 'json-file' }, { Type: 'local', Config: null }]) assert.equal(assessLogPolicy(value).state, 'unknown');
  for (const maxSize of [null, 10, '', '0', '0.5b', '-2', 'NaN', 'Infinity', '9e18', '99999999999999999999999m', '10mb garbage']) {
    assert.equal(assessLogPolicy(config('json-file', { 'max-size': maxSize })).state, 'unknown', String(maxSize));
  }
  for (const maxFile of [null, 0, '0', '-1', '1.5', '9007199254740992']) assert.equal(assessLogPolicy(config('local', { 'max-file': maxFile })).state, 'unknown');
});
test('inspection includes stopped containers, exposes only selected metadata and all five states', async () => {
  const { docker, calls } = fixture([config('json-file'), config('local'), config('syslog'), config('none'), null]);
  const result = await collectContainerLogPolicies(docker);
  assert.equal(result.status, 'partial'); assert.equal(result.complete, false);
  assert.deepEqual(result.counts, { unbounded: 1, rotating: 1, external: 1, disabled: 1, unknown: 1 });
  assert.equal(result.inspectedCount, 5); assert.equal(result.rows[1].containerState, 'exited');
  assert.equal(result.rows[1].service, 'service-1');
  assert.equal(calls.find(call => call[0] === 'list')[1].all, true);
  assert.equal(JSON.stringify(result).includes('private-value'), false);
  assert.equal(calls.filter(call => call[0] === 'info').length, 2);
});
test('empty inventory is complete only after engine identity verification', async () => {
  const result = await collectContainerLogPolicies(fixture([]).docker);
  assert.equal(result.status, 'ready'); assert.equal(result.listedCount, 0); assert.equal(result.inspectedCount, 0);
  assert.deepEqual(result.rows, []);
});
test('count and concurrency limits retain omitted containers as unknown coverage', async () => {
  const { docker } = fixture(Array.from({ length: 6 }, () => config('json-file')));
  let active = 0, peak = 0;
  docker.getContainer = key => ({ inspect: async () => {
    peak = Math.max(peak, ++active); await new Promise(resolve => setTimeout(resolve, 3)); active--;
    return { Id: key, HostConfig: { LogConfig: config('local') } };
  } });
  const result = await collectContainerLogPolicies(docker, { maxContainers: 3, concurrency: 2 });
  assert.equal(peak, 2); assert.equal(result.rows.length, 3); assert.equal(result.omittedCount, 3);
  assert.equal(result.complete, false); assert.equal(result.status, 'partial');
});
test('scan limits cannot be disabled or raised by a caller', async () => {
  const result = await collectContainerLogPolicies(fixture([]).docker, { maxContainers: Infinity, concurrency: 0, timeoutMs: -1, requestTimeoutMs: 99999 });
  assert.deepEqual(result.limits, { maxContainers: 200, concurrency: 4, timeoutMs: 8000, requestTimeoutMs: 1500 });
});
test('removed, mismatched and unreadable containers retain separate unknown reasons without raw errors', async () => {
  const { docker } = fixture(Array.from({ length: 3 }, () => config('local')));
  docker.getContainer = key => ({ inspect: async () => {
    if (key === id(0)) throw Object.assign(Error('TOKEN=private-value'), { statusCode: 404 });
    if (key === id(1)) return { Id: id(2), HostConfig: { LogConfig: config('local') } };
    throw null;
  } });
  const result = await collectContainerLogPolicies(docker);
  assert.deepEqual(result.rows.map(row => row.reason), ['container_gone', 'identity_mismatch', 'inspect_failed']);
  assert.equal(result.inspectedCount, 0); assert.equal(result.counts.unknown, 3);
  assert.equal(JSON.stringify(result).includes('private-value'), false);
});
test('failed and malformed inventories never produce a successful empty scan', async () => {
  for (const inventory of [null, {}, [{ Id: 'short' }], [{ Id: id(1) }, { Id: id(1) }]]) {
    const { docker } = fixture(); docker.listContainers = async () => inventory;
    const result = await collectContainerLogPolicies(docker);
    assert.equal(result.status, 'failed'); assert.equal(result.reason, 'invalid_inventory'); assert.equal(result.listedCount, null);
  }
  const { docker } = fixture(); docker.info = async () => { throw Error('credentials'); };
  const result = await collectContainerLogPolicies(docker);
  assert.equal(result.reason, 'inventory_unavailable'); assert.equal(JSON.stringify(result).includes('credentials'), false);
});
test('engine change or failed final verification discards previously inspected rows', async () => {
  for (const unavailable of [false, true]) {
    const { docker } = fixture(); let calls = 0;
    docker.info = async () => { if (++calls === 1) return { ID: 'engine-a' }; if (unavailable) throw Error('offline'); return { ID: 'engine-b' }; };
    const result = await collectContainerLogPolicies(docker);
    assert.equal(result.reason, unavailable ? 'engine_unverified' : 'engine_changed');
    assert.deepEqual(result.rows, []); assert.equal(result.complete, false);
  }
});
test('hanging inspect is aborted and overall scan stops dispatching at its deadline', async () => {
  const { docker } = fixture(Array.from({ length: 30 }, () => config('local')));
  let started = 0, aborted = 0;
  docker.getContainer = () => ({ inspect: ({ abortSignal }) => { started++; abortSignal.addEventListener('abort', () => aborted++); return new Promise(() => {}); } });
  const start = Date.now();
  const result = await collectContainerLogPolicies(docker, { concurrency: 1, timeoutMs: 100, requestTimeoutMs: 25 });
  assert.ok(Date.now() - start < 1000); assert.ok(started < 30); assert.equal(aborted, started);
  assert.equal(result.status, 'partial'); assert.equal(result.counts.unknown, 30); assert.equal(result.engineId, 'engine-a');
});
test('real Dockerode transport sends all=true and aborts stalled inspect requests', async t => {
  let aborted = false;
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost'); requests.push([req.method, url.pathname, url.searchParams.get('all')]);
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname.endsWith('/info')) return res.end(JSON.stringify({ ID: 'engine-a' }));
    if (url.pathname.endsWith('/containers/json')) return res.end(JSON.stringify([{ Id: id(1), Names: ['/fixture'], State: 'exited' }]));
    if (url.pathname.endsWith('/json')) { req.on('close', () => { aborted = true; }); return; }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const docker = new Docker({ host: '127.0.0.1', port: server.address().port });
  const result = await collectContainerLogPolicies(docker, { requestTimeoutMs: 100, timeoutMs: 1000 });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(result.rows[0].reason, 'scan_limit'); assert.equal(aborted, true);
  assert.ok(requests.every(row => row[0] === 'GET'));
  assert.ok(requests.some(row => row[1].endsWith('/containers/json') && row[2] === 'true'));
});

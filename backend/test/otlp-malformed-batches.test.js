import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { gzipSync } from 'node:zlib';
import db, { setProjectPreference } from '../src/lib/db.js';
import { createTelemetryCredential, authenticateTelemetry, parseOtlp } from '../src/services/sre-telemetry.js';
import telemetryRoutes from '../src/routes/telemetry.js';

const host = { id: 'otlp-malformed', type: 'local', updatedAt: 1 };
const project = { id: 'otlp-malformed-app', hostId: host.id, managed: true, containers: [{ service: 'web' }] };
const deps = { host: () => host, scan: async () => [project], dockerForHost: () => ({ info: async () => ({ ID: 'synthetic-engine' }) }) };
let app, headers, credential;
const entry = () => ({ body: { stringValue: '合成日志' }, timeUnixNano: (BigInt(Date.now()) * 1000000n).toString() });
const payload = () => ({ resourceLogs: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'web' } }] }, scopeLogs: [{ logRecords: [entry()] }] }] });
test.before(async () => {
  setProjectPreference(project.id, { managed: true });
  const created = await createTelemetryCredential({ name: '协议验收', hostId: host.id, projectId: project.id, services: ['web'] }, 'synthetic-admin', deps);
  credential = created.credential;
  headers = { authorization: 'Bearer ' + created.token, 'content-type': 'application/json' };
  app = Fastify(); await app.register(telemetryRoutes, { prefix: '/otlp/v1', authenticate: header => authenticateTelemetry(header, deps) });
});
test.after(async () => { await app?.close(); });
const cases = [
  ['顶层数组', () => []], ['顶层数字', () => 42], ['顶层字符串', () => 'invalid'], ['顶层空值', () => null],
  ['资源列表错误类型', p => { p.resourceLogs = false; return p; }],
  ['资源列表含空项', p => { p.resourceLogs = [null]; return p; }],
  ['资源对象错误类型', p => { p.resourceLogs[0].resource = []; return p; }],
  ['属性列表含空项', p => { p.resourceLogs[0].resource.attributes.push(null); return p; }],
  ['范围列表含空项', p => { p.resourceLogs[0].scopeLogs = [null]; return p; }],
  ['范围列表错误类型', p => { p.resourceLogs[0].scopeLogs = false; return p; }],
  ['记录列表含空项', p => { p.resourceLogs[0].scopeLogs[0].logRecords = [null]; return p; }],
  ['记录列表含数字', p => { p.resourceLogs[0].scopeLogs[0].logRecords = [7]; return p; }],
  ['记录列表错误类型', p => { p.resourceLogs[0].scopeLogs[0].logRecords = false; return p; }],
  ['记录属性含空项', p => { p.resourceLogs[0].scopeLogs[0].logRecords[0].attributes = [null]; return p; }],
  ['AnyValue 数组替代对象', p => { p.resourceLogs[0].scopeLogs[0].logRecords[0].body = []; return p; }],
  ['AnyValue 内嵌键值含空项', p => { p.resourceLogs[0].scopeLogs[0].logRecords[0].body = { kvlistValue: { values: [null] } }; return p; }],
  ['先合法记录后非法记录', p => { p.resourceLogs[0].scopeLogs[0].logRecords.push(null); return p; }],
];
for (const [name, mutate] of cases) test('OTLP 结构无效返回 400 且零写入：' + name, async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM sre_telemetry').get().n;
  const quota = db.prepare('SELECT * FROM sre_telemetry_quotas WHERE credential_id=?').get(credential.id);
  const response = await app.inject({ method: 'POST', url: '/otlp/v1/logs', headers, payload: JSON.stringify(mutate(payload())) });
  assert.equal(response.statusCode, 400, response.body);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sre_telemetry').get().n, before);
  assert.deepEqual(db.prepare('SELECT * FROM sre_telemetry_quotas WHERE credential_id=?').get(credential.id), quota);
});
test('合法空批与未知扩展字段仍正常接受', async () => {
  for (const data of [{}, { resourceLogs: null }, { resourceLogs: [], futureExtension: {} }, payload()]) {
    const response = await app.inject({ method: 'POST', url: '/otlp/v1/logs', headers, payload: JSON.stringify(data) });
    assert.equal(response.statusCode, 200, response.body);
  }
});
test('链路路径也拒绝空资源项而非内部错误', async () => {
  const response = await app.inject({ method: 'POST', url: '/otlp/v1/traces', headers, payload: { resourceSpans: [null] } });
  assert.equal(response.statusCode, 400, response.body);
});
test('OTLP 数字形式纳秒时间戳与整数属性正常解码', () => {
  const data = payload(), record = data.resourceLogs[0].scopeLogs[0].logRecords[0];
  record.timeUnixNano = Date.now() * 1000000; record.body = { intValue: 42 };
  const rows = parseOtlp(data, 'logs', credential);
  assert.equal(rows[0].data.body, '42'); assert.equal(rows[0].observedAt, Number(BigInt(record.timeUnixNano) / 1000000n));
});
test('OTLP 属性标量类型错误返回 400，不能静默变成空值', async () => {
  for (const body of [{ stringValue: false }, { boolValue: 'false' }, { intValue: 'abc' }, { intValue: '9223372036854775808' }, { doubleValue: 'invalid' }]) {
    const data = payload(); data.resourceLogs[0].scopeLogs[0].logRecords[0].body = body;
    const response = await app.inject({ method: 'POST', url: '/otlp/v1/logs', headers, payload: data });
    assert.equal(response.statusCode, 400, response.body);
  }
});
test('OTLP 日志 timeUnixNano 为零时使用 observedTimeUnixNano', () => {
  const data = payload(), now = Date.now(), observed = now - 12000;
  Object.assign(data.resourceLogs[0].scopeLogs[0].logRecords[0], { timeUnixNano: '0', observedTimeUnixNano: (BigInt(observed) * 1000000n).toString() });
  const rows = parseOtlp(data, 'logs', credential, now); assert.equal(rows[0].observedAt, observed); assert.equal(rows[0].data.timestampSource, 'client');
});
test('整数指数写法保持 64 位精度，浮点字符串与特殊值可以接收', () => {
  for (const [body, expected] of [
    [{ intValue: '9223372036854775807e0' }, '9223372036854775807'], [{ intValue: '-9.223372036854775808e18' }, '-9223372036854775808'],
    [{ intValue: '12.00e1' }, '120'], [{ intValue: '1200e-2' }, '12'], [{ doubleValue: '1.25e2' }, 125], [{ doubleValue: 'NaN' }, 'NaN'],
  ]) {
    const data = payload(); data.resourceLogs[0].scopeLogs[0].logRecords[0].body = body;
    assert.equal(parseOtlp(data, 'logs', credential)[0].data.body, expected);
  }
  for (const intValue of ['1.5', '1e999999999', '-9223372036854775809', '9223372036854775808', '12e-2']) {
    const data = payload(); data.resourceLogs[0].scopeLogs[0].logRecords[0].body = { intValue };
    assert.throws(() => parseOtlp(data, 'logs', credential), error => error.statusCode === 400);
  }
});
test('字符串和数字时间戳规范化后重复上报只保留一次', async () => {
  const data = payload(), record = data.resourceLogs[0].scopeLogs[0].logRecords[0], time = Date.now() * 1000000;
  record.timeUnixNano = time; record.body = { stringValue: 'timestamp-deduplication' };
  const first = await app.inject({ method: 'POST', url: '/otlp/v1/logs', headers, payload: data }); assert.equal(first.statusCode, 200, first.body);
  const before = db.prepare('SELECT COUNT(*) AS n FROM sre_telemetry').get().n;
  record.timeUnixNano = BigInt(time).toString();
  const second = await app.inject({ method: 'POST', url: '/otlp/v1/logs', headers, payload: data }); assert.equal(second.statusCode, 200, second.body);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sre_telemetry').get().n, before);
});
test('OTLP 错误响应使用 Status JSON，限流保留 Retry-After', async () => {
  for (const [options, status] of [
    [{ payload: 'not-json' }, 400],
    [{ headers: { ...headers, authorization: '' }, payload: '{}' }, 401],
    [{ headers: { ...headers, 'content-encoding': 'br' }, payload: '{}' }, 415],
    [{ payload: JSON.stringify({ ignored: 'x'.repeat(1024 * 1024) }) }, 413],
  ]) {
    const response = await app.inject({ method: 'POST', url: '/otlp/v1/logs', headers, ...options });
    assert.equal(response.statusCode, status, response.body); assert.match(response.headers['content-type'], /application\/json/);
    assert.deepEqual(Object.keys(response.json()), ['message']); assert.equal(typeof response.json().message, 'string');
  }
  const minute = Math.floor(Date.now() / 60000) * 60000;
  db.prepare('INSERT INTO sre_telemetry_quotas(credential_id,window_at,records,bytes) VALUES(?,?,2000,0) ON CONFLICT(credential_id) DO UPDATE SET window_at=excluded.window_at,records=2000').run(credential.id, minute);
  const response = await app.inject({ method: 'POST', url: '/otlp/v1/logs', headers, payload: payload() });
  assert.equal(response.statusCode, 429, response.body); assert.equal(response.headers['retry-after'], '60'); assert.deepEqual(Object.keys(response.json()), ['message']);
  db.prepare('DELETE FROM sre_telemetry_quotas WHERE credential_id=?').run(credential.id);
});
test('内部错误不把数据库细节发给遥测客户端，其他插件错误格式不变', async () => {
  const isolated = Fastify();
  isolated.get('/unrelated', async () => { throw Object.assign(new Error('普通接口'), { statusCode: 400 }); });
  await isolated.register(telemetryRoutes, { prefix: '/otlp/v1', authenticate: async () => { throw Error('sqlite /private/internal.db sensitive detail'); } });
  try {
    const response = await isolated.inject({ method: 'POST', url: '/otlp/v1/logs', payload: {} });
    assert.equal(response.statusCode, 500); assert.deepEqual(response.json(), { message: '遥测接收失败，请检查服务状态' });
    assert.equal((await isolated.inject('/unrelated')).json().statusCode, 400);
  } finally { await isolated.close(); }
});
test('真实 HTTP socket 接收 gzip JSON 并返回可解析的协议错误', async () => {
  await app.listen({ host: '127.0.0.1', port: 0 });
  const endpoint = 'http://127.0.0.1:' + app.server.address().port + '/otlp/v1/logs';
  const data = payload(), record = data.resourceLogs[0].scopeLogs[0].logRecords[0];
  record.timeUnixNano = Date.now() * 1000000; record.body = { stringValue: 'synthetic-real-http' };
  const accepted = await fetch(endpoint, { method: 'POST', headers: { ...headers, 'content-encoding': 'gzip' }, body: gzipSync(JSON.stringify(data)) });
  assert.equal(accepted.status, 200); assert.deepEqual(await accepted.json(), {});
  const rejected = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ resourceLogs: [null] }) });
  assert.equal(rejected.status, 400); assert.deepEqual(Object.keys(await rejected.json()), ['message']);
  const empty = await fetch(endpoint, { method: 'POST', headers, body: '{}' }); assert.equal(empty.status, 200); await empty.body.cancel();
});
test('同范围与跨范围超过 200 条均返回 413 且整批零写入', async () => {
  for (const split of [false, true]) {
    const data = payload(), resource = data.resourceLogs[0];
    resource.scopeLogs[0].logRecords = Array.from({ length: split ? 150 : 201 }, entry);
    if (split) resource.scopeLogs.push({ logRecords: Array.from({ length: 51 }, entry) });
    const before = db.prepare('SELECT COUNT(*) AS n FROM sre_telemetry').get().n;
    const response = await app.inject({ method: 'POST', url: '/otlp/v1/logs', headers, payload: data });
    assert.equal(response.statusCode, 413, response.body); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sre_telemetry').get().n, before);
  }
});

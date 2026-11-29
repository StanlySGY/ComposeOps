import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/app.js';
import { getBackgroundJob } from '../src/lib/db.js';
import { issueSession } from '../src/lib/auth.js';
import { saveAccount } from '../src/lib/accounts.js';
import { getActivityDocker } from '../src/services/docker-hosts.js';

const app = await buildApp({ logger: false });
await app.ready();
test.after(() => app.close());
const headers = { host: 'localhost:3001', origin: 'http://localhost:3001' };
function cookie(accountId = null) {
  let value;
  issueSession({ header: (_name, data) => { value = data.split(';')[0]; } }, false, accountId);
  return value;
}
const admin = { ...headers, cookie: cookie() };
const payload = () => ({ requestId: randomUUID(), expectedHostId: 'local', confirmed: true });
const base = '/api/v1/projects/receipt-route-fixture/source-deploy';

test('源码部署及关闭接口拒绝匿名、成员和跨站请求，且不落任务', async () => {
  const member = saveAccount({ username: 'source-receipt-member', password: 'synthetic-test-password', role: 'operator',
    grants: [{ hostId: 'local', projectId: 'receipt-route-fixture' }] }, 'admin');
  for (const [requestHeaders, code] of [[headers, 401], [{ ...headers, cookie: cookie(member.id) }, 403], [{ ...admin, origin: 'https://foreign.invalid' }, 403]]) {
    for (const url of [base, base + '/receipt/close']) {
      const body = payload();
      const response = await app.inject({ method: 'POST', url, headers: requestHeaders, payload: body });
      assert.equal(response.statusCode, code, response.body);
      assert.equal(getBackgroundJob('source-' + body.requestId), null);
    }
  }
});

test('源码关闭接口要求完整固定身份和明确确认，无效请求不落记录', async () => {
  for (const patch of [{ requestId: 'bad' }, { requestId: undefined }, { expectedHostId: '' }, { expectedHostId: undefined }, { confirmed: false }, { confirmed: undefined }]) {
    const body = { ...payload(), ...patch };
    const response = await app.inject({ method: 'POST', url: base + '/receipt/close', headers: admin, payload: body });
    assert.equal(response.statusCode, 400, response.body);
    assert.equal(response.json().error, 'validation_failed');
    assert.equal(getBackgroundJob('source-' + body.requestId), null);
  }
});

test('源码关闭回执持久保存，SSE迟到重提与重复关闭只返回原任务且不扫描Docker', async t => {
  let scans = 0;
  t.mock.method(getActivityDocker(), 'listContainers', async () => { scans++; throw new Error('unexpected scan'); });
  const body = payload();
  const closed = await app.inject({ method: 'POST', url: base + '/receipt/close', headers: admin, payload: body });
  assert.equal(closed.statusCode, 200, closed.body);
  const job = closed.json();
  assert.equal(job.id, 'source-' + body.requestId);
  assert.equal(job.result.requestClosed, true);
  assert.equal(job.result.executionStarted, false);
  const late = await app.inject({ method: 'POST', url: base, headers: admin, payload: body });
  assert.equal(late.statusCode, 200, late.body);
  assert.match(late.headers['content-type'], /text\/event-stream/);
  const frames = late.body.split('\n').filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)));
  assert.equal(frames.find(frame => frame.type === 'job').data.jobId, job.id);
  assert.equal(frames.find(frame => frame.type === 'result').data.requestClosed, true);
  const repeated = await app.inject({ method: 'POST', url: base + '/receipt/close', headers: admin, payload: body });
  assert.deepEqual(repeated.json(), job);
  const read = await app.inject({ method: 'GET', url: '/api/v1/jobs/' + job.id, headers: admin });
  assert.deepEqual(read.json(), job);
  assert.equal(scans, 0);
});

test('原身份被其他项目或节点复用时接口拒绝并保留原关闭记录', async () => {
  const body = payload();
  const original = await app.inject({ method: 'POST', url: base + '/receipt/close', headers: admin, payload: body });
  for (const [url, input] of [[base.replace('receipt-route-fixture', 'another-project'), body], [base, { ...body, expectedHostId: 'another-host' }]]) {
    for (const suffix of ['', '/receipt/close']) {
      const response = await app.inject({ method: 'POST', url: url + suffix, headers: admin, payload: input });
      assert.equal(response.statusCode, 422, response.body);
      assert.equal(response.json().error, 'SOURCE_REQUEST_REUSED');
    }
  }
  assert.deepEqual(getBackgroundJob('source-' + body.requestId), original.json());
});

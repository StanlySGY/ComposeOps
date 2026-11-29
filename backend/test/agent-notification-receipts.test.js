import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { OperationsAgent } from '../src/services/agent/engine.js';
import { saveNotificationConfig } from '../src/services/notifications.js';
import { createAiSession } from '../src/lib/db.js';
import { createRun, patchRun, runEffects } from '../src/services/agent/run-store.js';
import { toPublicAgentEvent } from '../src/lib/agent-public-events.js';

async function fixture(t, channels) {
  const calls = [];
  const server = http.createServer((request, response) => {
    request.resume(); request.on('end', () => {
      calls.push(request.url);
      if (request.url === '/unknown') { response.destroy(); return; }
      response.writeHead(request.url === '/reject' ? 401 : 200, { 'Content-Type': 'application/json' });
      response.end(request.url === '/reject' ? '{"credential":"fixture-do-not-display"}' : '{"errcode":0}');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  saveNotificationConfig({ enabled: true, channels: [
    ...['bark', 'telegram', 'wecom', 'dingtalk', 'feishu', 'email', 'webhook'].map(type => ({ type, enabled: false })),
  ].map(item => channels[item.type] ? { ...item, enabled: true, endpoint: base + channels[item.type] } : item) });
  const context = { sessionId: createAiSession(), hostId: 'local', initiator: 'admin' };
  const run = createRun('隔离通知回执验收', context);
  t.after(() => patchRun(run.id, { status: 'completed' }));
  const agent = new OperationsAgent();
  const execute = () => agent.executeTool('notification.test', { message: 'local fixture only' }, { ...context, durableRunId: run.id });
  return { calls, execute, run };
}

test('Agent 保留全部渠道接收证据，重复执行不重发已确认通知', async t => {
  const { calls, execute } = await fixture(t, { webhook: '/ok', wecom: '/ok' });
  const outcome = await execute();
  assert.equal(outcome.success, true); assert.equal(outcome.result.status, 'sent');
  assert.equal(outcome.result.results.length, 2); assert.ok(outcome.result.results.every(item => item.ok));
  assert.match(outcome.result.note, /接收.*实际送达/);
  await execute(); assert.equal(calls.length, 2);
});

test('Agent 多渠道部分成功不能变成总成功，结果保存且不盲目重发', async t => {
  const { calls, execute, run } = await fixture(t, { webhook: '/ok', wecom: '/reject' });
  const outcome = await execute();
  assert.equal(outcome.success, false); assert.equal(outcome.result.status, 'partial');
  assert.equal(outcome.result.results.find(item => item.type === 'webhook').ok, true);
  assert.equal(outcome.result.results.find(item => item.type === 'wecom').ok, false);
  assert.doesNotMatch(JSON.stringify(outcome), /fixture-do-not-display/);
  assert.equal(runEffects(run.id)[0].result.status, 'partial');
  const event = toPublicAgentEvent({ type: 'tool_result', tool: 'notification.test', result: outcome });
  assert.equal(event.success, false);
  assert.match(event.summary, /Webhook.*已确认接收/);
  assert.match(event.summary, /企业微信.*失败/);
  assert.doesNotMatch(JSON.stringify(event), /fixture-do-not-display|127\.0\.0\.1/);
  await execute(); assert.equal(calls.length, 2);
});

test('Agent 保留回执丢失的逐渠道未知结果，持久任务阻止重复外发', async t => {
  const { calls, execute, run } = await fixture(t, { webhook: '/unknown' });
  const outcome = await execute();
  assert.equal(outcome.success, false); assert.equal(outcome.result.status, 'outcome_unknown');
  assert.equal(outcome.result.results[0].outcomeUnknown, true);
  assert.equal(runEffects(run.id)[0].status, 'unknown');
  const event = toPublicAgentEvent({ type: 'tool_result', tool: 'notification.test', result: outcome });
  assert.match(event.summary, /Webhook.*结果未知/);
  await execute(); assert.equal(calls.length, 1);
});

test('Agent 明确拒绝保留 failed 证据而不丢弃渠道详情', async t => {
  const { execute } = await fixture(t, { webhook: '/reject' });
  const outcome = await execute();
  assert.equal(outcome.success, false); assert.equal(outcome.result.status, 'failed');
  assert.equal(outcome.result.results[0].outcomeUnknown, false);
  assert.equal(outcome.result.results[0].retryable, false);
});

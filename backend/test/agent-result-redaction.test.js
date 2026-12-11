import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import db, { createAiSession, setSetting } from '../src/lib/db.js';
import { resetSecretRedactor } from '../src/lib/secret-redactor.js';
import { OperationsAgent } from '../src/services/agent/engine.js';
import { getDockerForHost } from '../src/services/docker-hosts.js';
import { createRun, patchRun } from '../src/services/agent/run-store.js';

const stream = (delta, finishReason) => 'data: ' + JSON.stringify({ choices: [{ delta, finish_reason: finishReason }],
  usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } }) + '\n\ndata: [DONE]\n\n';

for (const durable of [false, true]) for (const exitCode of [0, 1, null]) {
  test(`${durable ? '持久' : '即时'}工具退出码 ${exitCode} 的完整结果先发现秘密，再写审计和反馈模型`, async t => {
    resetSecretRedactor();
    t.after(resetSecretRedactor);
    setSetting('ai.api_key', 'synthetic-redaction-key');
    setSetting('ai.base_url', 'http://result-redaction.test/v1');
    t.mock.method(getDockerForHost('local'), 'listContainers', async () => []);
    const secret = `synthetic-result-${exitCode}-credential`;
    const agent = new OperationsAgent();
    agent.tools.clear();
    agent.registerTool('test.noop', { description: '仅返回合成结果', readOnly: false,
      requiredPermission: 'readonly', requiresProject: false, confirmationRequired: false,
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ exitCode, output: { PASSWORD: secret, repeated: secret }, evidence: 'synthetic-evidence' }) });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.ok(String(url).startsWith('http://result-redaction.test/'));
      requests.push(JSON.parse(options.body));
      assert.ok(requests.length <= 2, '模型调用必须有界');
      return new Response(requests.length === 1
        ? stream({ tool_calls: [{ index: 0, id: 'synthetic-call', type: 'function', function: { name: 'test.noop', arguments: '{}' } }] }, 'tool_calls')
        : stream({ content: '合成检查完成' }, 'stop'));
    });
    const sessionId = createAiSession();
    const context = { sessionId, role: 'executor', projectId: 'synthetic', containerId: 'synthetic', enablePlanReview: false };
    const run = durable ? createRun('合成结果脱敏', context) : null;
    if (run) {
      context.durableRunId = run.id;
      t.after(() => patchRun(run.id, { status: 'interrupted' }));
    }
    const events = [];
    await agent.executeWithLoop('执行合成测试', context, event => events.push(event));
    assert.equal(requests.length, 2);
    const modelResult = requests[1].messages.find(message => message.role === 'tool')?.content;
    assert.ok(modelResult?.includes('synthetic-evidence'), '应保留失败或未知结果中的证据');
    assert.equal(modelResult.includes(secret), false, '失败结果中的重复秘密不得进入模型请求');
    const planId = events.find(event => event.type === 'loop_started')?.planId;
    const persisted = db.prepare('SELECT result FROM agent_executions WHERE plan_id = ?').all(planId);
    assert.equal(persisted.length, 1);
    assert.equal(JSON.stringify(persisted).includes(secret), false, '原始数据库审计也必须遮蔽重复秘密');
    assert.ok(JSON.stringify(persisted).includes('synthetic-evidence'));
    if (run) {
      const effects = db.prepare('SELECT result_json FROM agent_run_effects WHERE run_id = ?').all(run.id);
      assert.equal(effects.length, 1);
      assert.equal(JSON.stringify(effects).includes(secret), false, '持久副作用记录也应先发现再脱敏');
      assert.ok(JSON.stringify(effects).includes('synthetic-evidence'));
    }
  });
}

test('宏步骤的完整 thoughts 只留给执行动态，不随工具结果反馈模型', async t => {
  setSetting('ai.api_key', 'synthetic-redaction-key');
  setSetting('ai.base_url', 'http://result-redaction.test/v1');
  t.mock.method(getDockerForHost('local'), 'listContainers', async () => []);
  const agent = new OperationsAgent();
  agent.tools.clear();
  agent.registerTool('test.noop', { description: '合成宏结果', readOnly: true,
    requiredPermission: 'readonly', requiresProject: false, confirmationRequired: false,
    parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }) });
  const thoughts = [{ phase: 'synthetic', content: 'TRACE_MUST_STAY_LOCAL' }];
  // Real macro results contain leaf execution envelopes, each sharing the full trace.
  const result = { success: true, isMacro: true, thoughts, steps: [{ success: true, isMacro: true, thoughts,
    steps: [{ success: true, thoughts, result: { evidence: 'synthetic-evidence' }, postconditionStatus: 'passed' }] }] };
  t.mock.method(agent, 'executeTool', async () => result);
  const requests = [], events = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(String(url).startsWith('http://result-redaction.test/'));
    requests.push(JSON.parse(options.body));
    assert.ok(requests.length <= 2);
    return new Response(requests.length === 1
      ? stream({ tool_calls: [{ index: 0, id: 'macro-result-call', type: 'function', function: { name: 'test.noop', arguments: '{}' } }] }, 'tool_calls')
      : stream({ content: '合成检查完成' }, 'stop'));
  });
  await agent.executeWithLoop('执行合成测试', { sessionId: createAiSession(), role: 'executor', projectId: 'synthetic', containerId: 'synthetic', enablePlanReview: false }, event => events.push(event));
  assert.equal(requests.length, 2);
  const modelResult = requests[1].messages.find(message => message.role === 'tool')?.content;
  assert.ok(modelResult.includes('synthetic-evidence'));
  assert.equal(modelResult.includes('TRACE_MUST_STAY_LOCAL'), false);
  assert.equal(modelResult.includes('thoughts'), false);
  assert.equal(events.find(event => event.type === 'tool_result').result.steps[0].steps[0].thoughts, thoughts);
});

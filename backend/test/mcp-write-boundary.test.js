import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { annotationsFor, exportableTools, handleRpc } from '../src/routes/mcp.js';
import { getAgent } from '../src/services/agent.js';
import { OperationsAgent } from '../src/services/agent/engine.js';
import { createAiSession } from '../src/lib/db.js';
import { createRun, patchRun, runEffects } from '../src/services/agent/run-store.js';

const writes = [
  'compose.pull', 'backup.trigger', 'volume.backup', 'volume.verify',
  'event.update', 'event.diagnose', 'memory.save', 'performance.baseline', 'inspection.run',
];

test('MCP 只读目录排除免确认的写操作及会创建资源的验证任务', () => {
  const names = new Set(exportableTools('readonly').map(tool => tool.name));
  assert.deepEqual(writes.filter(name => names.has(name)), []);
  for (const name of ['server.command', 'config.propose', 'network.inspect', 'security.audit', 'maintenance.update', 'cron.list', 'volume.list_backups']) {
    assert.ok(names.has(name), `保留经过审核的查询 ${name}`);
  }
});

test('只读 MCP 直接调用、旧别名及 confirm:true 都不能越过写边界', async () => {
  const invoked = [];
  const executor = { executeTool: async name => { invoked.push(name); return { success: true }; } };
  for (const name of writes) {
    for (const requested of [name, name.replaceAll('.', '_')]) {
      const response = await handleRpc(executor, 'readonly', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: requested, arguments: { confirm: true } } });
      assert.equal(response.body.error?.code, -32602, `${requested} 必须在工具执行前拒绝`);
    }
  }
  assert.deepEqual(invoked, []);
});

test('all 模式保留低风险写工具，但不再宣称只读或幂等', () => {
  const tools = exportableTools('all');
  for (const name of writes) {
    const tool = tools.find(item => item.name === name);
    assert.ok(tool, name);
    const annotations = annotationsFor(tool);
    assert.equal(annotations.readOnlyHint, false, name);
    assert.equal(annotations.destructiveHint, true, name);
    assert.equal(annotations.idempotentHint, undefined, name);
  }
});

test('新工具未声明读取能力时默认不进入只读目录', t => {
  const agent = getAgent();
  agent.registerTool('test.noop', { requiredPermission: 'readonly', confirmationRequired: false, execute: async () => ({ ok: true }) });
  t.after(() => agent.tools.delete('test.noop'));
  assert.equal(exportableTools('readonly').some(tool => tool.name === 'test.noop'), false);
  assert.equal(annotationsFor(agent.getTool('test.noop')).readOnlyHint, false);
});

test('显式 readOnly:false 优先于旧工具名读取白名单', () => {
  assert.equal(annotationsFor({ name: 'server.command', readOnly: false, confirmationRequired: false }).readOnlyHint, false);
});

test('只读 MCP 的有效查询仍可以正常执行', async () => {
  const calls = [];
  const response = await handleRpc({ executeTool: async name => { calls.push(name); return { success: true, result: { networks: [] } }; } },
    'readonly', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'network.inspect', arguments: {} } });
  assert.deepEqual(calls, ['network.inspect']);
  assert.equal(response.body.result.isError, false);
});

test('Agent 与 MCP 共用读取分类，诊断落库走副作用台账而普通查询保持新鲜', async t => {
  const agent = new OperationsAgent();
  const context = { sessionId: createAiSession(), hostId: 'local', initiator: 'admin' };
  const run = createRun('隔离工具副作用分类验收', context);
  t.after(() => patchRun(run.id, { status: 'completed' }));
  context.durableRunId = run.id;
  const counts = {};
  for (const [name, params] of [['volume.verify', { backupId: 1 }], ['event.diagnose', { eventId: 1 }], ['server.command', { command: 'uname' }]]) {
    counts[name] = 0;
    t.mock.method(agent.getTool(name), 'execute', async () => { counts[name]++; return { ok: true, fixture: name }; });
    assert.equal((await agent.executeTool(name, params, context)).success, true);
    assert.equal((await agent.executeTool(name, params, context)).success, true);
  }
  assert.deepEqual(counts, { 'volume.verify': 1, 'event.diagnose': 1, 'server.command': 2 });
  assert.deepEqual(runEffects(run.id).map(effect => effect.tool).sort(), ['event.diagnose', 'volume.verify']);
});

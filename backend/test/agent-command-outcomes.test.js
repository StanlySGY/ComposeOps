import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAiSession } from '../src/lib/db.js';
import { getDockerForHost } from '../src/services/docker-hosts.js';
import { PostconditionValidator } from '../src/services/agent-tool-categories.js';
import { OperationsAgent } from '../src/services/agent/engine.js';
import { createRun, runDurableEffect, runEffects, patchRun } from '../src/services/agent/run-store.js';

for (const result of [{ exitCode: null }, { exitCode: undefined }, { exitCode: '0' }, { exitCode: 1 },
  { exitCode: 124 }, { exitCode: 137 }, { exitCode: 143 }, { exitCode: 0, outcomeUnknown: true },
  { verification: { status: 'unknown' } }, { ok: false }, { success: false }]) {
  const label = JSON.stringify(result);
  test('命令结果 ' + label + ' 不能由仍在运行的容器覆盖，也不能放行后续写入', async t => {
    const docker = getDockerForHost('local');
    t.mock.method(docker, 'listContainers', async () => [{ Id: 'old-running-container', State: 'running' }]);
    const run = createRun('结果核对', { sessionId: createAiSession(), hostId: 'local' });
    t.after(() => patchRun(run.id, { status: 'needs_reconciliation' }));
    await runDurableEffect(run.id, 'compose.up', { projectId: 'fixture' }, async () => result);
    const checked = await PostconditionValidator.validate('compose.up', {}, result, { project: { projectName: 'fixture', hostId: 'local' } });
    assert.equal(checked.valid, false, '已有容器运行不能证明这次命令成功');
    assert.equal(runEffects(run.id)[0].status, 'unknown');
    await assert.rejects(runDurableEffect(run.id, 'config.write', {}, async () => assert.fail('不能派发后续写入')), /未知/);
  });
}

test('成功退出仍需执行后置检查；普通非命令结果和后台回执不要求退出码', async t => {
  const docker = getDockerForHost('local');
  t.mock.method(docker, 'listContainers', async () => [{ Id: 'running', State: 'running' }]);
  const context = { project: { projectName: 'fixture', hostId: 'local' } };
  assert.equal((await PostconditionValidator.validate('compose.up', {}, { exitCode: 0 }, context)).valid, true);
  assert.equal((await PostconditionValidator.validate('compose.pull', {}, { exitCode: 0 }, context)).valid, true);
  assert.equal((await PostconditionValidator.validate('group.save', {}, { ok: true }, context)).valid, true);
  assert.equal((await PostconditionValidator.validate('compose.up', {}, { background: true, taskId: 'pending' }, context)).status, 'pending');
  t.mock.method(docker, 'listContainers', async () => []);
  assert.equal((await PostconditionValidator.validate('compose.up', {}, { exitCode: 0 }, context)).valid, false);
});

for (const tool of ['compose.up', 'compose.restart']) {
  test(tool + ' 指定服务验收不能由其他服务的运行状态代替', async t => {
    const docker = getDockerForHost('local');
    let containers = [{ Id: 'db', State: 'running', Labels: { 'com.docker.compose.service': 'db' } }];
    t.mock.method(docker, 'listContainers', async () => containers);
    const context = { project: { projectName: 'fixture', hostId: 'local' } };
    assert.equal((await PostconditionValidator.validate(tool, { services: ['api'] }, { exitCode: 0 }, context)).valid, false);
    containers.push({ Id: 'api', State: 'running', Labels: { 'com.docker.compose.service': 'api' } });
    assert.equal((await PostconditionValidator.validate(tool, { services: ['api', 'db'] }, { exitCode: 0 }, context)).valid, true);
    containers = containers.filter(item => item.Id === 'api');
    assert.equal((await PostconditionValidator.validate(tool, { services: ['api', 'db'] }, { exitCode: 0 }, context)).valid, false);
  });
}

test('未配置后置检查的命令同样拒绝未知或失败退出，状态有明确区分', async () => {
  for (const exitCode of [null, undefined, 124, 137, 143]) {
    const result = await PostconditionValidator.validate('compose.pull', {}, { exitCode }, {});
    assert.equal(result.valid, false);
    assert.equal(result.status, 'unknown');
  }
  const failed = await PostconditionValidator.validate('compose.pull', {}, { exitCode: 1 }, {});
  assert.equal(failed.valid, false);
  assert.equal(failed.status, 'failed');
});

test('只读查询可以报告旧操作未知；查询成功不代表旧写入成功', async () => {
  const result = { verification: { status: 'unknown' }, operation: { needsReconciliation: true } };
  const query = await PostconditionValidator.validate('sre.operation', {}, result, {}, { readOnly: true });
  assert.equal(query.valid, true);
  assert.equal(result.operation.needsReconciliation, true);
  assert.equal(result.verification.status, 'unknown');
});

test('真实 Agent 工具入口保留未知退出码、阻止后续写入，仍允许只读核对', async t => {
  const context = { sessionId: createAiSession(), hostId: 'local' };
  const run = createRun('未知结果停止派发', context);
  context.durableRunId = run.id;
  t.after(() => patchRun(run.id, { status: 'needs_reconciliation' }));
  const agent = new OperationsAgent();
  let writes = 0, reads = 0;
  agent.registerTool('test.approval', { confirmationRequired: true, readOnly: false, requiredPermission: 'readonly', requiresProject: false,
    parameters: { type: 'object', properties: {} }, execute: async () => { writes++; return { exitCode: null }; } });
  agent.registerTool('test.noop', { confirmationRequired: false, readOnly: false, requiredPermission: 'readonly', requiresProject: false,
    parameters: { type: 'object', properties: {} }, execute: async () => { writes++; return { ok: true }; } });
  agent.registerTool('group.list', { confirmationRequired: false, readOnly: true, requiredPermission: 'readonly', requiresProject: false,
    parameters: { type: 'object', properties: {} }, execute: async () => { reads++; return { verification: { status: 'unknown' } }; } });
  const first = await agent.executeTool('test.approval', {}, context);
  assert.equal(first.success, false);
  assert.equal(first.postconditionStatus, 'unknown');
  assert.equal(first.result.exitCode, null);
  const next = await agent.executeTool('test.noop', {}, context);
  assert.equal(next.success, false);
  assert.equal(writes, 1);
  assert.equal((await agent.executeTool('group.list', {}, context)).success, true);
  assert.equal(reads, 1);
  assert.equal(runEffects(run.id).length, 1);
  assert.equal(runEffects(run.id)[0].status, 'unknown');
});

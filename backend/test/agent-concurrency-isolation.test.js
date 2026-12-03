import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'composeops-agent-isolation-'));
process.env.DB_PATH = path.join(tempDir, 'test.db');

const { OperationsAgent } = await import('../src/services/agent.js');
const { createAgentPlan, listAgentExecutions } = await import('../src/lib/db.js');

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('agent: concurrent macro runs keep audit ownership and runaway guards isolated', async () => {
  const agent = new OperationsAgent();
  const planA = createAgentPlan(0, '并发宏任务 A', { role: 'planner', steps: [], confirmations: [] });
  const planB = createAgentPlan(0, '并发宏任务 B', { role: 'planner', steps: [], confirmations: [] });
  const startedA = deferred();
  const startedB = deferred();
  const releaseA = deferred();
  const releaseB = deferred();
  const guardCalls = { a: 0, b: 0 };
  const guardA = { observe() { guardCalls.a += 1; return null; } };
  const guardB = { observe() { guardCalls.b += 1; return null; } };

  // Hold each macro at its first step so both runs overlap on the same Agent instance.
  const originalExecuteTool = agent.executeTool.bind(agent);
  agent.executeTool = async (toolName, params = {}) => {
    if (toolName === 'backup.trigger' && params.projectId === 'project-a') {
      startedA.resolve();
      await releaseA.promise;
    } else if (toolName === 'backup.trigger' && params.projectId === 'project-b') {
      startedB.resolve();
      await releaseB.promise;
    }
    return { success: true, result: { projectId: params.projectId || null }, durationMs: 1, postconditionStatus: 'passed' };
  };

  const runMacro = (projectId, planId, runawayGuard) => originalExecuteTool(
    'macro.safe_restart', { projectId }, {}, [], { planId, runawayGuard },
  );

  const runA = runMacro('project-a', planA, guardA);
  await startedA.promise;
  const runB = runMacro('project-b', planB, guardB);
  await startedB.promise;

  releaseB.resolve();
  releaseA.resolve();
  const [resultA, resultB] = await Promise.all([runA, runB]);

  assert.equal(resultA.success, true);
  assert.equal(resultB.success, true);
  assert.deepEqual(listAgentExecutions(planA).map((row) => row.tool_name), [
    'backup.trigger', 'compose.stop', 'config.validate', 'compose.up',
  ]);
  assert.deepEqual(listAgentExecutions(planB).map((row) => row.tool_name), [
    'backup.trigger', 'compose.stop', 'config.validate', 'compose.up',
  ]);
  assert.equal(guardCalls.a, 4, 'run A must observe only its own four macro steps');
  assert.equal(guardCalls.b, 4, 'run B must observe only its own four macro steps');
  assert.equal(agent._loopAudit, undefined, 'execution-scoped state must not live on the Agent singleton');
});

test('交错宏任务只停止被取消的一条，不派发它的后续步骤', async () => {
  const agent = new OperationsAgent();
  const planA = createAgentPlan(0, '取消宏 A', { role: 'planner', steps: [] });
  const planB = createAgentPlan(0, '继续宏 B', { role: 'planner', steps: [] });
  const startedA = deferred(), startedB = deferred(), releaseA = deferred(), releaseB = deferred();
  const controllerA = new AbortController(), controllerB = new AbortController();
  const calls = { a: [], b: [] };
  const original = agent.executeTool.bind(agent);
  agent.executeTool = async (name, params) => {
    const key = params.projectId === 'project-a' ? 'a' : 'b';
    calls[key].push(name);
    if (name === 'backup.trigger') {
      (key === 'a' ? startedA : startedB).resolve();
      await (key === 'a' ? releaseA : releaseB).promise;
    }
    return { success: true, result: { ok: true }, postconditionStatus: 'passed' };
  };
  const run = (projectId, planId, signal) => original('macro.safe_restart', { projectId }, {}, [], {
    planId, signal, runawayGuard: { observe: () => null },
  }).catch(error => ({ success: false, error: error.message }));
  const pendingA = run('project-a', planA, controllerA.signal);
  await startedA.promise;
  const pendingB = run('project-b', planB, controllerB.signal);
  await startedB.promise;
  controllerA.abort();
  releaseA.resolve();
  releaseB.resolve();
  const [resultA, resultB] = await Promise.all([pendingA, pendingB]);
  assert.deepEqual(calls.a, ['backup.trigger']);
  assert.deepEqual(calls.b, ['backup.trigger', 'compose.stop', 'config.validate', 'compose.up']);
  assert.equal(resultA.success, false);
  assert.equal(resultB.success, true);
  assert.deepEqual(listAgentExecutions(planA).map(row => row.tool_name), ['backup.trigger']);
  assert.equal(listAgentExecutions(planB).length, 4);
});

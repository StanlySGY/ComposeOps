import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import db, { getAgentBackgroundTask } from '../src/lib/db.js';
import { createBackgroundTask, getBackgroundTask, waitForTaskOutput, listBackgroundTasks, stopBackgroundTask, resetBackgroundTasks, subscribeBackgroundTaskEvents, drainTaskNotifications } from '../src/services/agent/background-tasks.js';
const fault = () => db.exec("CREATE TRIGGER background_storage_fault BEFORE UPDATE ON agent_background_tasks BEGIN SELECT RAISE(ABORT,'PASSWORD=private-fixture-fault'); END");
const clearFault = () => db.exec('DROP TRIGGER IF EXISTS background_storage_fault');
test.beforeEach(() => { clearFault(); resetBackgroundTasks(); });
test.afterEach(() => { clearFault(); resetBackgroundTasks(); });

test('开始记录失败时无副作用，不发布伪 running 句柄', async () => {
  let calls = 0; fault();
  assert.throws(() => createBackgroundTask({ id: 'unstarted', run: async () => { calls++; } }));
  await Promise.resolve();
  assert.equal(calls, 0); assert.equal(getBackgroundTask('unstarted').status, 'queued'); assert.equal(getBackgroundTask('unstarted').settled, null);
});
test('结束记录失败仍结算等待者，仅返回结果待核对且保留已观察结果', async () => {
  let settled = 0;
  const unsubscribe = subscribeBackgroundTaskEvents(event => { if (event.event === 'settled') settled++; });
  try {
    const id = createBackgroundTask({ sessionId: 11, run: async write => { fault(); write('已观察到部分日志'); return { exitCode: 0, output: '执行器已返回' }; } });
    const result = await waitForTaskOutput(id, 1000, { consume: false });
    assert.equal(result.status, 'outcome_unknown'); assert.equal(result.stillRunning, false); assert.equal(result.result.observedStatus, 'completed');
    assert.match(result.output, /已观察到部分日志/); assert.match(result.error, /记录未能保存/); assert.doesNotMatch(result.error, /private-fixture-fault/);
    assert.equal(listBackgroundTasks(11)[0].status, 'outcome_unknown'); assert.equal(getAgentBackgroundTask(id).status, 'running');
    assert.equal(getBackgroundTask(id).flushTimer, null); assert.equal(getBackgroundTask(id).heartbeatTimer, null); assert.equal(settled, 1);
  } finally { unsubscribe(); }
});
test('真实失败与结束记录故障并存，保留脱敏原始原因而不是覆盖为存储错误', async () => {
  const id = createBackgroundTask({ run: async () => { fault(); throw new Error('执行器断开 PASSWORD=synthetic-secret'); } });
  const result = await waitForTaskOutput(id, 1000, { consume: false });
  assert.equal(result.status, 'outcome_unknown'); assert.equal(result.result.observedStatus, 'failed');
  assert.match(result.result.observedError, /执行器断开/); assert.doesNotMatch(JSON.stringify(result), /synthetic-secret|private-fixture-fault/);
});
test('停止请求保存失败时内存仍 running 且不发送信号，恢复后可重新停止', async () => {
  let done, calls = 0;
  const child = { exitCode: null, killed: false, kill() { calls++; return true; } };
  const id = createBackgroundTask({ run: (_, attach) => { attach(child); return new Promise(resolve => { done = resolve; }); } });
  await Promise.resolve(); fault();
  assert.throws(() => stopBackgroundTask(id)); assert.equal(calls, 0); assert.equal(getBackgroundTask(id).status, 'running');
  clearFault(); stopBackgroundTask(id); assert.equal(calls, 1); child.exitCode = 143; done({ exitCode: 143 });
  const result = await waitForTaskOutput(id, 0, { consume: false });
  await getBackgroundTask(id).settled; assert.ok(['stopping','outcome_unknown'].includes(result.status));
});
test('输出与心跳写失败不抛出定时器，恢复后完整保存未刷新的输出', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let done;
  const id = createBackgroundTask({ run: write => { fault(); write('保留尚未保存的日志'); return new Promise(resolve => { done = resolve; }); } });
  await Promise.resolve(); t.mock.timers.tick(10000);
  assert.equal(getBackgroundTask(id).dirtyOutput, true); assert.ok(getBackgroundTask(id).persistenceWarning);
  clearFault(); done({ exitCode: 0 }); await getBackgroundTask(id).settled;
  const result = await waitForTaskOutput(id, 0, { consume: false });
  assert.equal(result.status, 'completed'); assert.match(result.output, /保留尚未保存的日志/); assert.equal(getBackgroundTask(id).persistenceWarning, '');
});

test('未落盘结算仍向所属 Agent 会话报告未知状态，通知不掩盖实际结果且只消费本进程副本', async () => {
  const id = createBackgroundTask({ sessionId: 77, label: '未保存结果', run: async write => { fault(); write('副作用已经发生'); return { exitCode: 0 }; } });
  await waitForTaskOutput(id, 1000, { consume: false });
  assert.equal(drainTaskNotifications(78), '');
  const message = drainTaskNotifications(77);
  assert.match(message, /结果待核对/); assert.match(message, /副作用已经发生/); assert.match(message, /记录未能保存/);
  assert.equal(drainTaskNotifications(77), '');
  assert.equal(getAgentBackgroundTask(id).status, 'running'); assert.equal(getAgentBackgroundTask(id).consumed, false);
});

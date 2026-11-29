import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundTask, getBackgroundTask, stopBackgroundTask, resetBackgroundTasks, waitForTaskOutput } from '../src/services/agent/background-tasks.js';
test.beforeEach(() => resetBackgroundTasks());
test.afterEach(() => resetBackgroundTasks());

test('执行闭包尚未开始时收到停止，不再启动副作用', async () => {
  let effects = 0;
  const id = createBackgroundTask({ run: async () => { effects++; return { exitCode: 0 }; } });
  stopBackgroundTask(id); await getBackgroundTask(id).settled;
  assert.equal(effects, 0); assert.equal(getBackgroundTask(id).status, 'stopped');
  const result = await waitForTaskOutput(id, 0, { consume: false });
  assert.deepEqual(result.result, { cancelledBeforeStart: true });
  assert.equal(result.exitCode, null);
});

test('停止中的输出等待真实结算，并保留执行器最后返回的核对证据', async () => {
  let done;
  const id = createBackgroundTask({ run: () => new Promise(resolve => { done = resolve; }) });
  await Promise.resolve();
  stopBackgroundTask(id);
  let returned = false;
  const output = waitForTaskOutput(id, 1000, { consume: false }).then(value => { returned = true; return value; });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(returned, false);
  done({ exitCode: 0, output: '操作可能已经生效，保留末次核对证据' });
  const result = await output;
  assert.equal(result.status, 'outcome_unknown');
  assert.equal(result.stillRunning, false);
  assert.match(result.output, /保留末次核对证据/);
});

test('停止中的进程仍活着才升级信号，重复挂载句柄不重复 SIGTERM', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = [];
  let done, attach;
  const child = { exitCode: null, signalCode: null, killed: false, kill(signal) { signals.push(signal); this.killed = true; return true; } };
  const id = createBackgroundTask({ run: (_, onChild) => {
    attach = onChild; onChild(child); return new Promise(resolve => { done = resolve; });
  } });
  await Promise.resolve();
  try {
    assert.equal(stopBackgroundTask(id).killed, true);
    attach(child);
    assert.deepEqual(signals, ['SIGTERM']);
    t.mock.timers.tick(4999);
    assert.deepEqual(signals, ['SIGTERM']);
    t.mock.timers.tick(1);
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  } finally { child.signalCode = 'SIGKILL'; done({ exitCode: 137 }); await getBackgroundTask(id).settled; }
});

for (const finishFirst of [true, false]) test(`已${finishFirst ? '结算' : '观察到信号退出'}的任务不会再被延迟发送信号`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let done;
  const signals = [];
  const child = { exitCode: null, signalCode: null, killed: false, kill(signal) { signals.push(signal); this.killed = true; return true; } };
  const id = createBackgroundTask({ run: (_, onChild) => { onChild(child); return new Promise(resolve => { done = resolve; }); } });
  await Promise.resolve();
  stopBackgroundTask(id);
  if (finishFirst) { done({ exitCode: 143 }); await getBackgroundTask(id).settled; }
  else child.signalCode = 'SIGTERM'; // Signal exits have exitCode=null in Node.
  t.mock.timers.tick(6000);
  assert.deepEqual(signals, ['SIGTERM']);
  if (!finishFirst) { done({ exitCode: 143 }); await getBackgroundTask(id).settled; }
});

test('已由信号退出的句柄不再尝试发送初次终止信号', async () => {
  let done;
  const signals = [];
  const child = { exitCode: null, signalCode: 'SIGTERM', killed: false, kill(signal) { signals.push(signal); return true; } };
  const id = createBackgroundTask({ run: (_, onChild) => { onChild(child); return new Promise(resolve => { done = resolve; }); } });
  await Promise.resolve();
  try { assert.equal(stopBackgroundTask(id).killed, false); assert.deepEqual(signals, []); }
  finally { done({ exitCode: 143 }); await getBackgroundTask(id).settled; }
});
test('停止请求先于进程句柄到达，句柄挂载后仍发送终止请求', async () => {
  let attach, done, signals = [];
  const child = { exitCode: null, signalCode: null, killed: false, kill(signal) { signals.push(signal); this.killed = true; return true; } };
  const id = createBackgroundTask({ run: (_, onChild) => { attach = onChild; return new Promise(resolve => { done = resolve; }); } });
  await Promise.resolve();
  try { const requested = stopBackgroundTask(id); assert.equal(requested.killed, false); attach(child); assert.deepEqual(signals, ['SIGTERM']); }
  finally { child.exitCode = 143; done({ exitCode: 143 }); await getBackgroundTask(id).settled; }
  assert.equal(getBackgroundTask(id).status, 'outcome_unknown');
});
test('kill 返回 false 不能谎称已发送信号，任务仍等待真实结算', async () => {
  let done;
  const child = { exitCode: null, signalCode: null, killed: false, kill() { return false; } };
  const id = createBackgroundTask({ run: (_, onChild) => { onChild(child); return new Promise(resolve => { done = resolve; }); } });
  await Promise.resolve();
  try { const result = stopBackgroundTask(id); assert.equal(result.killed, false); assert.equal(result.pendingVerification, true); assert.match(result.note, /信号|核对/); }
  finally { child.exitCode = 0; done({ exitCode: 0 }); await getBackgroundTask(id).settled; }
});
test('进程终止信号抛错时返回未确认提示，并在真实结算前保持 stopping', async () => {
  let done;
  const child = { exitCode: null, signalCode: null, killed: false, kill() { throw new Error('private signal error'); } };
  const id = createBackgroundTask({ run: (_, onChild) => { onChild(child); return new Promise(resolve => { done = resolve; }); } });
  await Promise.resolve();
  try { const result = stopBackgroundTask(id); assert.equal(result.killed, false); assert.match(result.note, /信号|核对/); assert.doesNotMatch(result.note, /private/); assert.equal((await waitForTaskOutput(id, 0, { consume: false })).status, 'stopping'); }
  finally { child.exitCode = 0; done({ exitCode: 0 }); await getBackgroundTask(id).settled; }
});

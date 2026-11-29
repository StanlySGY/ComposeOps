import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundTask, getBackgroundTask, resetBackgroundTasks, waitForTaskOutput, drainTaskNotifications } from '../src/services/agent/background-tasks.js';
import db from '../src/lib/db.js';
import { resetSecretRedactor } from '../src/lib/secret-redactor.js';
import { createRedactedOutputStream } from '../src/lib/redacted-output-stream.js';

test.beforeEach(() => { resetBackgroundTasks(); resetSecretRedactor(); });
test.afterEach(() => { resetBackgroundTasks(); resetSecretRedactor(); });

test('跨分片敏感赋值不能把值的后半段写入后台输出、数据库或完成通知', async () => {
  const id = createBackgroundTask({ sessionId: 63, run: async write => {
    write('拉取前检查\nAPI_KEY=synthetic-');
    write('private-tail-123\n拉取完成\n');
    return { exitCode: 0 };
  } });
  const result = await waitForTaskOutput(id, 1000, { consume: false });
  assert.match(result.output, /拉取完成/);
  assert.match(result.output, /\[REDACTED\]/);
  assert.doesNotMatch(result.output, /synthetic-|private-tail-123/);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM agent_background_tasks WHERE id = ?').get(id)), /private-tail-123/);
  assert.doesNotMatch(drainTaskNotifications(63), /private-tail-123/);
});

test('未闭合敏感尾部在输出轮询与定时保存中保持隐藏，流结束后保守遮蔽', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let done;
  const id = createBackgroundTask({ run: write => { write('准备\nAPI_'); write('KEY=unfinished-private'); return new Promise(resolve => { done = resolve; }); } });
  await Promise.resolve();
  try {
    t.mock.timers.tick(600);
    assert.doesNotMatch(getBackgroundTask(id).output, /unfinished-private/);
    assert.doesNotMatch((await waitForTaskOutput(id, 0, { consume: false })).output, /unfinished-private/);
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM agent_background_tasks WHERE id = ?').get(id)), /unfinished-private/);
  }
  finally { done({ exitCode: 0 }); await getBackgroundTask(id).settled; }
  assert.doesNotMatch((await waitForTaskOutput(id, 0)).output, /unfinished-private/);
});

for (const width of [1, 2, 7, 4093]) test(`带引号和换行的敏感字段按 ${width} 字符分片仍完整遮蔽`, () => {
  let output = '';
  const stream = createRedactedOutputStream(text => { output += text; });
  const source = '开始\nAPI_KEY="synthetic quoted secret\\" with\nprivate line"; next\nAuthorization: Bearer bearer-private-tail\n正常输出\n';
  for (let at = 0; at < source.length; at += width) stream.write(source.slice(at, at + width));
  stream.end();
  assert.match(output, /开始/);
  assert.match(output, /正常输出/);
  assert.doesNotMatch(output, /synthetic|private line|bearer-private-tail/);
});

test('stdout 与 stderr 交错时不会打断彼此尚未闭合的敏感字段', async () => {
  const id = createBackgroundTask({ run: async write => {
    write('API_KEY="synthetic-', 'stdout');
    write('进度正常\n', 'stderr');
    write('interleaved-tail"\n', 'stdout');
    write('运行结束\n', 'stderr');
    return { exitCode: 0 };
  } });
  const { output } = await waitForTaskOutput(id, 1000);
  assert.match(output, /进度正常/); assert.match(output, /运行结束/);
  assert.doesNotMatch(output, /synthetic-|interleaved-tail/);
});

test('超长未闭合字段停止记录该输出流并说明原因，另一输出流仍能提供证据', async () => {
  const id = createBackgroundTask({ run: async write => {
    write('TOKEN="' + 'x'.repeat(70 * 1024), 'stdout');
    write('over-limit-private-tail"\n后续输出不再记录\n', 'stdout');
    write('错误流仍可提供核对结果\n', 'stderr');
    return { exitCode: 0 };
  } });
  const { output, status, outputBytes } = await waitForTaskOutput(id, 1000);
  assert.equal(status, 'completed');
  assert.match(output, /过长的未闭合字段/);
  assert.match(output, /错误流仍可提供核对结果/);
  assert.doesNotMatch(output, /xxxxx|over-limit-private-tail|后续输出不再记录/);
  assert.ok(outputBytes < 1024);
});

test('单次大量普通输出仍保留最新尾部，不被通用脱敏长度限制吃掉', async () => {
  const id = createBackgroundTask({ run: async write => { write('正常日志🌧️\n'.repeat(40000) + '最后一条真实证据\n'); return { exitCode: 0 }; } });
  const result = await waitForTaskOutput(id, 1000);
  assert.ok(result.output.endsWith('最后一条真实证据\n'));
  assert.ok(result.outputBytes <= 200 * 1024);
  assert.doesNotMatch(result.output, /�/);
});

test('异常结束时不把尚未闭合的静态凭据前缀刷新为明文', async () => {
  const id = createBackgroundTask({ run: async write => { write('开始\nsk-partial'); throw new Error('执行器中断'); } });
  const { status, output } = await waitForTaskOutput(id, 1000);
  assert.equal(status, 'failed');
  assert.match(output, /执行器中断/);
  assert.doesNotMatch(output, /sk-partial/);
});

test('结果快照保留最新证据，尾部未完成的凭据在 result 和 output 中同时遮蔽', async () => {
  const id = createBackgroundTask({ run: async () => ({ exitCode: 0, output: '普通输出\n'.repeat(10000) + '最终验收证据\nsk-partial' }) });
  const result = await waitForTaskOutput(id, 1000);
  assert.match(result.output, /最终验收证据/);
  assert.match(result.result.output, /最终验收证据/);
  assert.doesNotMatch(JSON.stringify(result), /sk-partial/);
});

test('执行结果对象也必须在内存与持久化前脱敏', async () => {
  const id = createBackgroundTask({ run: async () => ({ exitCode: 0, output: 'TOKEN=synthetic-result-secret\n', metadata: { apiKey: 'synthetic-nested-secret' } }) });
  const result = await waitForTaskOutput(id, 1000);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-result-secret|synthetic-nested-secret/);
  assert.doesNotMatch(JSON.stringify(getBackgroundTask(id).result), /synthetic-result-secret|synthetic-nested-secret/);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM agent_background_tasks WHERE id = ?').get(id)), /synthetic-result-secret|synthetic-nested-secret/);
});

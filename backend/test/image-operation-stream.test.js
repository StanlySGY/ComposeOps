import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { streamImageOperation } from '../src/lib/image-operation-stream.js';

test('慢客户端积压到上限即取消操作，迟到句柄也停止', async () => {
  const raw = new EventEmitter();
  let bytes = 0, killed = 0;
  Object.assign(raw, {
    writeHead() {}, write(frame) { bytes += Buffer.byteLength(frame); return false; },
    destroy() { this.destroyed = true; this.emit('close'); },
    end() { this.writableEnded = true; this.emit('finish'); },
  });
  await streamImageOperation({ raw, hijack() {} }, async ({ onOutput, onChild, signal }) => {
    onOutput('stdout', 'x'.repeat(1_000_000));
    assert.equal(signal.aborted, true);
    onChild({ kill() { killed++; } });
    signal.throwIfAborted();
  });
  assert.equal(killed, 1); assert.equal(raw.destroyed, true);
  assert.ok(bytes < 10_000, 'backpressure writes only the first chunk; queue overflow tears down the stream');
  assert.equal(raw.listenerCount('close'), 0);
});

for (const thrown of [false, true]) {
  test(`SSE ${thrown ? '异常' : '返回值'} 保留未知结果且不能声称成功`, async () => {
    const raw = new EventEmitter(), frames = [];
    Object.assign(raw, {
      writeHead() {}, write(value) { frames.push(JSON.parse(value.slice(6))); return true; },
      end() { this.writableEnded = true; this.emit('finish'); },
    });
    await streamImageOperation({ raw, hijack() {} }, async () => {
      if (thrown) throw Object.assign(new Error('结果未确认'), { outcomeUnknown: true, phase: 'up', code: null });
      return { code: 0, ok: true, outcomeUnknown: true, phase: 'up' };
    });
    const result = frames.findLast(frame => frame.type === 'result').data;
    assert.equal(result.outcomeUnknown, true);
    assert.equal(result.ok, false);
    assert.equal(result.phase, 'up');
    if (thrown) assert.equal(result.code, null);
  });
}

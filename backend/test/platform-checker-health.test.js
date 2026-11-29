import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { checkPlatform } from '../../scripts/platform-checker.mjs';

test('独立检查器只把完整且明确的新鲜响应判为健康，失败说明不宣称通过', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'checker-health-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const tokenFile = path.join(folder, 'token');
  await writeFile(tokenFile, 'a'.repeat(64), { mode: 0o600 });
  const now = Date.now();
  const config = { url: 'http://127.0.0.1/healthz/platform/', tokenFile, location: 'same-host' };
  for (const [name, body, status, expected, reason] of [
    ['明确健康', { at: now, status: 'ok', stale: false }, 200, true, /检查通过/],
    ['缺少过期标识', { at: now, status: 'ok' }, 200, false, /响应无效/],
    ['空过期标识', { at: now, status: 'ok', stale: null }, 200, false, /响应无效/],
    ['数字过期标识', { at: now, status: 'ok', stale: 0 }, 200, false, /响应无效/],
    ['字符串过期标识', { at: now, status: 'ok', stale: 'false' }, 200, false, /响应无效/],
    ['未定义的状态', { at: now, status: 'unknown', stale: false }, 200, false, /响应无效/],
    ['明确过期', { at: now, status: 'ok', stale: true }, 200, false, /观测.*过期/],
    ['历史响应', { at: now - 120000, status: 'ok', stale: false }, 200, false, /时间戳.*过期/],
    ['未来响应', { at: now + 120000, status: 'ok', stale: false }, 200, false, /时间戳/],
    ['HTTP 拒绝', { at: now, status: 'ok', stale: false }, 503, false, /HTTP 503/],
    ['明确异常', { at: now, status: 'degraded', stale: false }, 503, false, /报告异常/],
  ]) {
    await t.test(name, async () => {
      const result = await checkPlatform(config, { now: () => now, fetcher: async () => Response.json(body, { status }) });
      assert.equal(result.ok, expected);
      assert.match(result.reason, reason);
      if (!expected) assert.doesNotMatch(result.reason, /检查通过/);
    });
  }
});

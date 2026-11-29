import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { effectScope } from 'vue';
import { batchRequestId, useBatchReceipt } from '../src/composables/useBatchReceipt.js';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';

const scopes = [];
function receipt(storage = sessionStorage) {
  const scope = effectScope(); scopes.push(scope);
  return scope.run(() => useBatchReceipt(storage));
}
const input = { action: 'restart', projectIds: ['one', 'two'], hostId: 'local' };
const accepted = request => ({ id: request.id, type: 'project.batch', action: request.action, total: request.count,
  context: { requestId: request.requestId, hostId: request.hostId }, status: 'success' });
beforeEach(() => sessionStorage.clear());
afterEach(() => { for (const scope of scopes.splice(0)) scope.stop(); });

describe('批量操作丢失回执恢复', () => {
  it('HTTP 内网没有 randomUUID 时仍使用随机源创建合法且不同的 UUID', () => {
    const cryptoSource = { getRandomValues: values => crypto.getRandomValues(values) };
    const first = batchRequestId(cryptoSource), second = batchRequestId(cryptoSource);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(first).not.toBe(second);
  });
  it('重建页面读取原请求，接收状态未知时禁止生成第二次写入身份', () => {
    const a = receipt(), request = a.begin(input);
    expect(() => a.begin(input)).toThrow('上一次');
    const restored = receipt();
    expect(restored.pending.value).toEqual(request);
    expect(() => restored.begin(input)).toThrow('上一次');
    restored.received(accepted(request));
    expect(restored.pending.value).toBeNull(); expect(receipt().pending.value).toBeNull();
    expect(restored.begin(input).id).not.toBe(request.id);
  });
  it('关闭请求使用原始有序项目列表，旧版缺少目标信息的记录仍只能查询', () => {
    const state = receipt(), request = state.begin({ ...input, projectIds: ['two', 'one', 'two'] });
    expect(request.projectIds).toEqual(['two', 'one']); expect(receipt().canClose.value).toBe(true);
    const legacy = { ...request }; delete legacy.projectIds;
    sessionStorage.setItem('composeops:pending-batch-receipt', JSON.stringify(legacy));
    const restored = receipt(); expect(restored.pending.value.id).toBe(request.id); expect(restored.canClose.value).toBe(false);
    restored.received(accepted(request)); expect(restored.pending.value).toBeNull();
  });
  it('404、超时、5xx 和通用代理错误不能解除未确认请求', () => {
    const state = receipt(), request = state.begin(input);
    for (const error of [{ status: 404 }, { status: 408 }, { status: 409 }, { status: 500 }, { status: 502 }, { status: 504 }, new TypeError('Failed to fetch')]) {
      expect(state.rejected(error, request.id)).toBe(false); expect(state.pending.value.id).toBe(request.id);
    }
  });
  it('明确参数或节点拒绝解除请求，参数冲突不能跟随另一任务', () => {
    for (const error of [{ status: 400, code: 'FST_ERR_VALIDATION' }, { status: 409, code: 'BATCH_HOST_CHANGED' }, { status: 422, code: 'BATCH_REQUEST_REUSED' }]) {
      const state = receipt(), request = state.begin(input);
      expect(state.rejected(error, request.id)).toBe(true); expect(state.pending.value).toBeNull();
    }
  });
  it('错误的任务范围不能清理原请求，即使 ID 相同', () => {
    const state = receipt(), request = state.begin(input);
    for (const patch of [{ action: 'stop' }, { type: 'project.deploy' }, { total: 3 }, { context: { ...accepted(request).context, hostId: 'other' } }]) {
      expect(() => state.received({ ...accepted(request), ...patch })).toThrow('不一致');
      expect(state.pending.value.id).toBe(request.id);
    }
    state.received({ ...accepted(request), id: 'another' }); expect(state.pending.value.id).toBe(request.id);
  });
  it('不能保存查询身份时禁止派发，未发送的请求可以安全释放', () => {
    const broken = receipt({ getItem() { return null; }, setItem() { throw new Error('storage denied'); } });
    expect(() => broken.begin(input)).toThrow('本次未提交'); expect(broken.pending.value).toBeNull();
    const state = receipt(), request = state.begin(input); state.discardUnsent(request.id);
    expect(receipt().pending.value).toBeNull();
  });
  it('更换登录身份清除原账号的本地查询入口，密码更新则保留', () => {
    const state = receipt(), request = state.begin(input);
    advanceAuthEpoch({ identityChanged: false }); expect(state.pending.value.id).toBe(request.id);
    advanceAuthEpoch(); expect(state.pending.value).toBeNull(); expect(receipt().pending.value).toBeNull();
  });
});

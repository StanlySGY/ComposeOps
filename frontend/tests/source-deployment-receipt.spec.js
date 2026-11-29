import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { effectScope } from 'vue';
import { useSourceDeploymentReceipt } from '../src/composables/useSourceDeploymentReceipt.js';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';

const scopes = [];
function receipt(storage = sessionStorage) {
  const scope = effectScope(); scopes.push(scope);
  return scope.run(() => useSourceDeploymentReceipt(storage));
}
const input = { projectId: 'project-one', projectName: 'My project', hostId: 'local' };
const accepted = request => ({ id: request.id, type: 'project.deploy', action: request.action,
  context: { requestId: request.requestId, hostId: request.hostId, projectId: request.projectId }, status: 'success', total: 1,
  items: [{ projectId: request.projectId, status: 'success' }] });
beforeEach(() => sessionStorage.clear());
afterEach(() => { for (const scope of scopes.splice(0)) scope.stop(); });

describe('源码部署回执', () => {
  it('刷新后保持原请求，未知接收状态不能生成第二个请求', () => {
    const a = receipt(), request = a.begin(input);
    expect(() => a.begin(input)).toThrow('上一次');
    expect(receipt().pending.value).toEqual(request);
    a.received(accepted(request));
    expect(a.pending.value).toBeNull(); expect(receipt().pending.value).toBeNull();
  });
  it('404/代理错误/超时/5xx 保留原身份，只有明确的前置拒绝可以释放', () => {
    const state = receipt(), request = state.begin(input);
    for (const error of [{ status: 404 }, { status: 408 }, { status: 409 }, { status: 500 }, { status: 502 }, new TypeError('lost')]) {
      expect(state.rejected(error, request.id)).toBe(false);
      expect(state.pending.value.id).toBe(request.id);
    }
    expect(state.rejected({ status: 409, code: 'SOURCE_HOST_CHANGED' }, request.id)).toBe(true);
    expect(state.pending.value).toBeNull();
  });
  it('同任务 ID 的错误项目、节点或动作不能解除原请求', () => {
    const state = receipt(), request = state.begin(input), job = accepted(request);
    for (const patch of [{ action: 'compose.create' }, { type: 'project.batch' }, { context: { ...job.context, projectId: 'other' } }, { context: { ...job.context, hostId: 'other' } }, { context: { ...job.context, requestId: 'other' } },
      { total: 2 }, { items: [] }, { items: [{ projectId: 'other' }] }, { items: null }, { status: 'unknown' }]) {
      expect(() => state.received({ ...job, ...patch })).toThrow('不一致');
      expect(state.pending.value.id).toBe(request.id);
    }
  });
  it('本服务明确校验拒绝释放请求，普通400不能当作未接收证据', () => {
    const state = receipt(), request = state.begin(input);
    expect(state.rejected({ status: 400, code: 'Bad Request' }, request.id)).toBe(false);
    expect(state.pending.value.id).toBe(request.id);
    expect(state.rejected({ status: 400, code: 'validation_failed' }, request.id)).toBe(true);
    expect(state.pending.value).toBeNull();
  });
  it('会话存储失败不允许派发，撤销未发送身份不会影响新身份', () => {
    const broken = receipt({ getItem: () => null, setItem() { throw new Error('denied'); } });
    expect(() => broken.begin(input)).toThrow('本次未提交');
    const state = receipt(), request = state.begin(input);
    state.discardUnsent(request.id); const next = state.begin(input);
    state.discardUnsent(request.id); expect(state.pending.value.id).toBe(next.id);
  });
  it('账号变化清除入口，密码更新保留；非法存储不恢复', () => {
    const state = receipt(), request = state.begin(input);
    advanceAuthEpoch({ identityChanged: false }); expect(state.pending.value.id).toBe(request.id);
    advanceAuthEpoch(); expect(state.pending.value).toBeNull();
    sessionStorage.setItem('composeops:pending-source-deployment-receipt', JSON.stringify({ ...request, projectId: '../'.repeat(200) }));
    expect(receipt().pending.value).toBeNull();
  });
});

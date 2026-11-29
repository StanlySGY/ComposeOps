import { computed, onScopeDispose, ref } from 'vue';
import { onAuthEpochChange } from '../lib/auth-context.js';

const KEY = 'composeops:pending-batch-receipt';
const actions = new Set(['up', 'restart', 'stop', 'pull', 'ps']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function batchRequestId(cryptoSource = globalThis.crypto) {
  // The panel also runs on HTTP LAN addresses, where randomUUID is unavailable.
  const bytes = cryptoSource.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function useBatchReceipt(storage) {
  let saved;
  try { storage ??= globalThis.sessionStorage; saved = JSON.parse(storage.getItem(KEY) || 'null'); } catch { /* No readable receipt. */ }
  const pending = ref(saved && uuid.test(saved.requestId) && saved.id === `batch-${saved.requestId}`
    && actions.has(saved.action) && typeof saved.hostId === 'string' && saved.hostId.length > 0 && saved.hostId.length <= 200
    && Number.isInteger(saved.count) && saved.count > 0 && saved.count <= 100 ? saved : null);
  const canClose = computed(() => Array.isArray(pending.value?.projectIds)
    && pending.value.projectIds.length === pending.value.count
    && new Set(pending.value.projectIds).size === pending.value.count
    && pending.value.projectIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 200));
  function clear(id) {
    if (id !== pending.value?.id) return;
    pending.value = null;
    try { storage.removeItem(KEY); } catch { /* A stale receipt only causes a read on return. */ }
  }
  function begin({ action, projectIds, hostId }) {
    if (pending.value) throw new Error('请先查询并核对上一次批量请求。');
    const requestId = batchRequestId();
    const uniqueIds = [...new Set(projectIds)];
    const receipt = { requestId, id: `batch-${requestId}`, hostId, action, count: uniqueIds.length, projectIds: uniqueIds };
    // Persist before dispatch. If the browser cannot retain its identity, do
    // not send a write whose receipt could be lost on refresh or navigation.
    try { storage.setItem(KEY, JSON.stringify(receipt)); }
    catch { throw new Error('浏览器无法保存任务查询信息，本次未提交。请允许本站使用会话存储后再试。'); }
    pending.value = receipt;
    return receipt;
  }
  function received(job) {
    const receipt = pending.value;
    if (!receipt || job.id !== receipt.id) return;
    if (job.type !== 'project.batch' || job.action !== receipt.action || job.total !== receipt.count
      || job.context?.hostId !== receipt.hostId || job.context?.requestId !== receipt.requestId) {
      throw new Error('返回的任务与原请求不一致，请保留任务标识并核对后台记录。');
    }
    clear(receipt.id);
  }
  function rejected(error, id) {
    // A transport failure, timeout, 5xx or generic proxy response cannot prove
    // that the server did not accept the write. Only our pre-dispatch errors do.
    const definite = (error.status === 400 && ['FST_ERR_VALIDATION', 'job_create_failed'].includes(error.code))
      || (error.status === 403 && error.code === 'job_create_failed')
      || (error.status === 409 && error.code === 'BATCH_HOST_CHANGED')
      || (error.status === 422 && error.code === 'BATCH_REQUEST_REUSED');
    if (definite) clear(id);
    return definite;
  }
  const unsubscribe = onAuthEpochChange((_epoch, { identityChanged }) => { if (identityChanged) clear(pending.value?.id); });
  onScopeDispose(unsubscribe);
  return { pending, canClose, begin, received, rejected, discardUnsent: clear };
}

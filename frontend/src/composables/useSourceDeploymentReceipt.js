import { onScopeDispose, ref } from 'vue';
import { onAuthEpochChange } from '../lib/auth-context.js';
import { createRequestId } from '../lib/request-id.js';

const KEY = 'composeops:pending-source-deployment-receipt';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
export function useSourceDeploymentReceipt(storage) {
  let saved;
  try { storage ??= globalThis.sessionStorage; saved = JSON.parse(storage.getItem(KEY) || 'null'); } catch { /* Only read retained identity. */ }
  const pending = ref(saved && uuid.test(saved.requestId) && saved.id === `source-${saved.requestId}`
    && validText(saved.hostId, 128) && validText(saved.projectId, 200) && validText(saved.projectName, 200)
    && saved.action === 'source.deploy' ? saved : null);
  function clear(id) {
    if (pending.value?.id !== id) return;
    pending.value = null;
    try { storage.removeItem(KEY); } catch { /* A stale identity can only cause another read. */ }
  }
  function begin({ hostId, projectId, projectName }) {
    if (pending.value) throw new Error('请先查询并核对上一次源码部署请求。');
    if (!validText(hostId, 128) || !validText(projectId, 200) || !validText(projectName, 200)) throw new Error('源码部署的项目或节点信息无效。');
    const requestId = createRequestId();
    const receipt = { id: `source-${requestId}`, requestId, hostId, projectId, projectName, action: 'source.deploy' };
    try { storage.setItem(KEY, JSON.stringify(receipt)); }
    catch { throw new Error('浏览器无法保存任务查询信息，本次未提交。请允许本站使用会话存储后再试。'); }
    pending.value = receipt;
    return receipt;
  }
  function received(job) {
    const receipt = pending.value;
    if (!receipt || job.id !== receipt.id) return;
    if (job.type !== 'project.deploy' || job.action !== receipt.action || job.context?.hostId !== receipt.hostId
      || job.context?.projectId !== receipt.projectId || job.context?.requestId !== receipt.requestId
      || job.total !== 1 || !Array.isArray(job.items) || job.items.length !== 1 || job.items[0]?.projectId !== receipt.projectId
      || !['queued', 'running', 'success', 'failed', 'interrupted'].includes(job.status)) {
      throw new Error('返回的任务与原源码部署请求不一致，请保留任务标识并核对后台记录。');
    }
    clear(receipt.id);
  }
  function rejected(error, id) {
    const definite = (error.status === 400 && ['validation_failed', 'FST_ERR_VALIDATION', 'SOURCE_REQUEST_INVALID'].includes(error.code))
      || (error.status === 403 && error.code === 'SOURCE_DEPLOY_FORBIDDEN')
      || (error.status === 404 && error.code === 'SOURCE_PROJECT_NOT_FOUND')
      || (error.status === 409 && ['SOURCE_HOST_CHANGED', 'SOURCE_DEPLOY_UNSUPPORTED', 'SOURCE_PATH_UNAVAILABLE'].includes(error.code))
      || (error.status === 422 && error.code === 'SOURCE_REQUEST_REUSED');
    if (definite) clear(id);
    return definite;
  }
  const unsubscribe = onAuthEpochChange((_epoch, { identityChanged }) => { if (identityChanged) clear(pending.value?.id); });
  onScopeDispose(unsubscribe);
  return { pending, begin, received, rejected, discardUnsent: clear };
}

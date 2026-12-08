import { storageBudget, liveStorageReservations, capacityError } from './storage-budget.js';
import { getDockerForHost, hostConnectionRevision } from './docker-hosts.js';
import { catalog } from './maintenance-store.js';
import { redactSecrets } from '../lib/secret-redactor.js';

export async function reconcileStorageReservation({ id, hostId, confirmation, reason }, actor) {
  if (confirmation !== 'WRITERS_STOPPED_NO_REPLAY' || typeof reason !== 'string' || reason.trim().length < 8 || reason.length > 500)
    throw capacityError('请先人工核对原执行器和残留文件，并明确确认写入已经停止');
  const record = storageBudget.get(id);
  if (!record || record.hostId !== hostId) throw capacityError('容量预留记录不存在', 'STORAGE_RESERVATION_NOT_FOUND', 404);
  const assertIdle = () => {
    if (liveStorageReservations.has(id) || catalog().tasks.some(t => t.id === record.taskId && t.status === 'running'))
      throw capacityError('原任务仍在执行或等待执行器结果，不能人工解除预留');
  };
  assertIdle();
  for (const sample of record.entries.map(entry => entry.sample)) {
    if (!sample.hostId || !sample.engineId) continue;
    const connection = hostConnectionRevision(sample.hostId);
    const current = await getDockerForHost(sample.hostId).info({ abortSignal: AbortSignal.timeout(10000) });
    if (current.ID !== sample.engineId || connection !== hostConnectionRevision(sample.hostId)) throw capacityError('预留涉及的文件系统节点已变化，请先连接原节点');
  }
  const revision = hostConnectionRevision(hostId);
  const engine = await getDockerForHost(hostId).info({ abortSignal: AbortSignal.timeout(10000) });
  if (engine.ID !== record.engineId || revision !== hostConnectionRevision(hostId)) throw capacityError('请连接原 Docker Engine 后核对预留');
  if (record.operation.startsWith('volume.')) {
    const workers = await getDockerForHost(hostId).listContainers({ all: true,
      filters: { label: ['composeops.storage-reservation=' + id] }, abortSignal: AbortSignal.timeout(10000) });
    if (!Array.isArray(workers) || workers.some(worker => !['exited', 'dead'].includes(worker.State)))
      throw capacityError('原卷操作执行器尚未确认停止');
  }
  const task = catalog().tasks.find(t => t.id === record.taskId);
  if (task?.workerId) {
    try {
      const worker = await getDockerForHost(hostId).getContainer(task.workerId).inspect({ abortSignal: AbortSignal.timeout(10000) });
      if (worker.Config?.Labels?.['composeops.maintenance'] !== task.id || worker.State?.Running !== false
        || !['exited', 'dead'].includes(worker.State?.Status)) throw capacityError('原独立执行器尚未确认停止');
    } catch (error) { if (error.statusCode !== 404) throw error; }
  }
  assertIdle();
  if (revision !== hostConnectionRevision(hostId)) throw capacityError('核对期间节点连接已变化');
  return storageBudget.settle(id, 'reconciled', { actor, reason: redactSecrets(reason.trim()), confirmation,
    reviewedAt: Date.now(), originalOutcome: 'unknown', measuredReleasedBytes: null, canReplay: false });
}

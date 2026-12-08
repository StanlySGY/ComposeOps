import { createHash, randomUUID } from 'node:crypto';
import db from '../lib/db.js';

export const STORAGE_HEADROOM = 256 * 1024 ** 2;
const processId = randomUUID();
export const capacityError = (message, code = 'STORAGE_CAPACITY_UNAVAILABLE', statusCode = 409) =>
  Object.assign(new Error(message), { code, statusCode, executionStarted: false, outcomeUnknown: false });
const integer = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const rowValue = (row, ownerId = processId) => row && ({ id: row.id, hostId: row.host_id, engineId: row.engine_id,
  operation: row.operation, taskId: row.task_id, projectId: row.project_id,
  state: row.state === 'held' && row.owner_id !== ownerId ? 'unknown' : row.state,
  entries: JSON.parse(row.entries_json), evidence: JSON.parse(row.evidence_json), createdAt: row.created_at, updatedAt: row.updated_at });

// Bind mounts have different mount IDs/roots but share a superblock and its free
// space. Keep their path evidence, group by the host's machine ID + fsid + type.
// Reject unsupported/shared/overlay filesystems instead of guessing their disk.
export function filesystemBudgetKey(sample) {
  if (!sample || !/^[a-f0-9]{32}$/i.test(sample.machineId || '') || /^0+$/.test(sample.machineId)
    || !/^[a-f0-9]{1,32}$/i.test(sample.fsid || '') || /^0+$/.test(sample.fsid)
    || !['ef53', '58465342'].includes(sample.fsType)) {
    throw capacityError('无法确认目标的本地文件系统身份；目前容量预留支持 ext 系列和 XFS，其他文件系统需单独适配共享容量身份');
  }
  return digest([sample.machineId.toLowerCase(), sample.fsid.toLowerCase(), sample.fsType]);
}

export function createStorageBudgetStore(database = db, { now = Date.now, ownerId = processId } = {}) {
  const revision = () => database.prepare('SELECT revision FROM storage_budget_clock WHERE id=1').get().revision;
  const get = id => rowValue(database.prepare('SELECT * FROM storage_reservations WHERE id=?').get(id), ownerId);
  const rows = () => database.prepare("SELECT * FROM storage_reservations WHERE state IN ('held','unknown')").all();
  const change = fn => database.transaction(() => {
    // First statement is a write: take SQLite's writer lock before reading sums.
    database.prepare('UPDATE storage_budget_clock SET revision=revision+1 WHERE id=1').run();
    return fn();
  })();
  function reserve({ id = randomUUID(), hostId, engineId, operation, taskId, projectId = null, entries, sampledRevision }) {
    if (![id, hostId, engineId, operation, taskId].every(v => typeof v === 'string' && v.length > 0 && v.length <= 256)
      || !integer(sampledRevision) || !Array.isArray(entries) || !entries.length || entries.length > 16) throw capacityError('容量预留参数无效');
    const at = now(), groups = new Map();
    const normalized = entries.map(entry => {
      const { sample, bytes, purpose } = entry;
      if (!integer(bytes) || bytes === 0 || !integer(sample?.availableBytes) || !integer(sample?.collectedAt)
        || at < sample.collectedAt || at - sample.collectedAt > 30000 || sample.complete !== true
        || typeof purpose !== 'string' || !purpose || purpose.length > 100
        || typeof sample.path !== 'string' || !sample.path.startsWith('/')
        || !/^\d+$/.test(sample.device || '') || !/^\d+$/.test(sample.inode || '')) throw capacityError('容量或需求证据缺失、过期或无效，已阻止写入');
      const filesystem = filesystemBudgetKey(sample);
      const group = groups.get(filesystem) || { bytes: 0, availableBytes: sample.availableBytes };
      group.bytes += bytes;
      group.availableBytes = Math.min(group.availableBytes, sample.availableBytes);
      if (!integer(group.bytes)) throw capacityError('容量需求超出安全整数范围');
      groups.set(filesystem, group);
      return { purpose, bytes, filesystem, sample };
    });
    return change(() => {
      if (get(id)) throw capacityError('该任务已有容量回执，禁止重复派发', 'STORAGE_RESERVATION_EXISTS');
      if (revision() !== sampledRevision + 1) throw capacityError('容量预留期间账本发生变化，需要重新采样', 'STORAGE_CAPACITY_RESCAN');
      const outstanding = rows();
      for (const [filesystem, group] of groups) {
        let reserved = 0;
        for (const row of outstanding) for (const entry of JSON.parse(row.entries_json)) {
          if (entry.filesystem === filesystem) {
            if (!integer(entry.bytes)) throw capacityError('已有容量预留记录无效，需要人工核对');
            reserved += entry.bytes;
          }
        }
        if (!integer(reserved) || group.bytes > group.availableBytes - reserved - STORAGE_HEADROOM) {
          throw capacityError(`磁盘容量不足：实测可用 ${group.availableBytes} 字节，已有预留 ${reserved} 字节，本次预计 ${group.bytes} 字节，另保留 256 MiB 安全余量；不会自动删除数据`, 'STORAGE_CAPACITY_INSUFFICIENT');
        }
      }
      database.prepare(`INSERT INTO storage_reservations
        (id,host_id,engine_id,owner_id,operation,task_id,project_id,state,entries_json,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,'held',?,?,?)`).run(id, hostId, engineId, ownerId, operation, taskId, projectId, JSON.stringify(normalized), at, at);
      return get(id);
    });
  }
  function settle(id, state, evidence = {}) {
    if (!['released', 'unknown', 'reconciled'].includes(state)) throw capacityError('不支持的容量回执状态');
    return change(() => {
      const current = get(id);
      if (!current || ['released', 'reconciled'].includes(current.state)) return current;
      database.prepare('UPDATE storage_reservations SET state=?,evidence_json=?,updated_at=? WHERE id=?')
        .run(state, JSON.stringify(evidence), now(), id);
      return get(id);
    });
  }
  function list(hostId) {
    const reservations = database.prepare(`SELECT * FROM storage_reservations WHERE host_id=? OR EXISTS
      (SELECT 1 FROM json_each(entries_json) WHERE json_extract(value,'$.sample.hostId')=?)
      ORDER BY CASE WHEN state IN ('held','unknown') THEN 0 ELSE 1 END, created_at DESC LIMIT 201`).all(hostId, hostId);
    return { reservations: reservations.slice(0, 200).map(row => rowValue(row, ownerId)), partial: reservations.length > 200, limit: 200,
      measuredReleasedBytes: null, note: '解除预留仅归还预算额度，不代表删除文件或释放了磁盘空间。' };
  }
  return { revision, reserve, settle, list, get };
}

export const storageBudget = createStorageBudgetStore();
export const liveStorageReservations = new Set();

// The revision fence also rejects a sample taken BEFORE another writer finished
// and released its reservation. A fresh df alone without this fence is unsafe.
export async function reserveStorageCapacity(input, collect, store = storageBudget) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const sampledRevision = store.revision();
    const entries = await collect();
    try { return store.reserve({ ...input, entries, sampledRevision }); }
    catch (error) { if (error.code !== 'STORAGE_CAPACITY_RESCAN' || attempt === 3) throw error; }
  }
}

export async function withStorageReservation(input, collect, execute, store = storageBudget) {
  const reservation = await reserveStorageCapacity(input, collect, store);
  liveStorageReservations.add(reservation.id);
  let began = false;
  try {
    const result = await execute(reservation, () => { began = true; });
    const failed = result && Object.hasOwn(result, 'exitCode') && result.exitCode !== 0;
    store.settle(reservation.id, failed ? 'unknown' : 'released', { reason: failed ? 'execution_requires_review' : 'execution_completed', measuredReleasedBytes: null });
    return result;
  } catch (error) {
    try { store.settle(reservation.id, began ? 'unknown' : 'released', { reason: began ? 'execution_requires_review' : 'write_not_started', measuredReleasedBytes: null }); }
    catch { /* Keep the original error and the durable, still-held reservation. */ }
    error.storageReservationId = reservation.id;
    throw error;
  } finally { liveStorageReservations.delete(reservation.id); }
}

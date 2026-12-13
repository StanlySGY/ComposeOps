/**
 * Rollback Manager — 自动回滚基础框架
 *
 * 第一性原理缺口：Plan prompt 要求 rollback 字段但无代码执行；宏步骤失败不逆转已完成步骤。
 *
 * 本模块在执行写操作前记录当前状态快照（容器 ID + state + image tag），
 * 宏步骤失败时对比快照对变化的容器执行恢复动作。
 *
 * 存储：内存 Map + TTL 30min，不落 DB（避免重启恢复复杂度）。
 */

// Use console-based logging consistent with guardian-daemon pattern
const log = {
  info: (...args) => console.log('[rollback-manager]', ...args),
  debug: (...args) => console.log('[rollback-manager]', ...args),
  warn: (...args) => console.warn('[rollback-manager]', ...args),
  error: (...args) => console.error('[rollback-manager]', ...args),
};

/** Checkpoint TTL: 30 minutes */
const CHECKPOINT_TTL_MS = 30 * 60 * 1000;

/** @type {Map<string, { planId: string, containers: Map<string, ContainerSnapshot>, createdAt: number }>} */
const checkpoints = new Map();

/**
 * @typedef {Object} ContainerSnapshot
 * @property {string} containerId
 * @property {string} [name]
 * @property {string} [state] — running/exited/etc
 * @property {string} [image]
 * @property {string} [status]
 */

/**
 * 创建检查点 — 在执行写操作前记录当前状态快照
 * @param {string} planId — 计划/任务 ID
 * @param {Array<{containerId: string, name?: string, state?: string, image?: string, status?: string}>} containers — 当前容器状态列表
 */
export function createCheckpoint(planId, containers = []) {
  // 清理过期检查点
  cleanupExpired();

  const containerMap = new Map();
  for (const c of containers) {
    if (!c || !c.containerId) continue;
    containerMap.set(c.containerId, {
      containerId: c.containerId,
      name: c.name || '',
      state: c.state || '',
      image: c.image || '',
      status: c.status || '',
    });
  }

  checkpoints.set(planId, {
    planId,
    containers: containerMap,
    createdAt: Date.now(),
  });

  log.info({ planId, containerCount: containerMap.size }, 'Rollback checkpoint created');
}

/**
 * 回滚到检查点 — 对比快照，对变化的容器执行恢复动作
 * @param {string} planId — 计划 ID
 * @param {Object} opts
 * @param {Function} opts.getCurrentState — async (containerId) => { state, image, status } 获取当前状态
 * @param {Function} opts.restoreAction — async (containerId, snapshot) => void 执行恢复动作
 * @returns {Promise<{ restored: string[], skipped: string[], errors: Array<{containerId: string, error: string}> }>}
 */
export async function rollbackToCheckpoint(planId, opts = {}) {
  const { getCurrentState, restoreAction } = opts;
  const checkpoint = checkpoints.get(planId);

  if (!checkpoint) {
    log.warn({ planId }, 'No checkpoint found for rollback');
    return { restored: [], skipped: [], errors: [] };
  }

  const result = { restored: [], skipped: [], errors: [] };

  for (const [containerId, snapshot] of checkpoint.containers) {
    try {
      // 获取当前状态
      let currentState = null;
      if (typeof getCurrentState === 'function') {
        currentState = await getCurrentState(containerId);
      }

      // 如果状态没变，跳过
      if (currentState && currentState.state === snapshot.state && currentState.image === snapshot.image) {
        result.skipped.push(containerId);
        continue;
      }

      // 执行恢复动作
      if (typeof restoreAction === 'function') {
        await restoreAction(containerId, snapshot);
        result.restored.push(containerId);
        log.info({ planId, containerId }, 'Container restored to checkpoint state');
      } else {
        result.skipped.push(containerId);
      }
    } catch (e) {
      result.errors.push({ containerId, error: e.message });
      log.error({ err: e.message, planId, containerId }, 'Rollback action failed for container');
    }
  }

  // 回滚后清理检查点
  checkpoints.delete(planId);

  log.info({ planId, restored: result.restored.length, skipped: result.skipped.length, errors: result.errors.length }, 'Rollback completed');
  return result;
}

/**
 * 丢弃检查点 — 成功后清理
 * @param {string} planId
 */
export function discardCheckpoint(planId) {
  const existed = checkpoints.delete(planId);
  if (existed) {
    log.debug({ planId }, 'Rollback checkpoint discarded');
  }
}

/**
 * 检查是否存在检查点
 * @param {string} planId
 * @returns {boolean}
 */
export function hasCheckpoint(planId) {
  const cp = checkpoints.get(planId);
  if (!cp) return false;
  // 检查是否过期
  if (Date.now() - cp.createdAt > CHECKPOINT_TTL_MS) {
    checkpoints.delete(planId);
    return false;
  }
  return true;
}

/**
 * 获取检查点信息（用于测试和调试）
 * @param {string} planId
 * @returns {{ containerCount: number, ageMs: number } | null}
 */
export function getCheckpointInfo(planId) {
  const cp = checkpoints.get(planId);
  if (!cp) return null;
  return {
    containerCount: cp.containers.size,
    ageMs: Date.now() - cp.createdAt,
  };
}

/**
 * 清理所有过期检查点
 */
function cleanupExpired() {
  const now = Date.now();
  for (const [planId, cp] of checkpoints) {
    if (now - cp.createdAt > CHECKPOINT_TTL_MS) {
      checkpoints.delete(planId);
      log.debug({ planId }, 'Expired rollback checkpoint cleaned up');
    }
  }
}

/**
 * 清理所有检查点（用于测试）
 */
export function clearAllCheckpoints() {
  checkpoints.clear();
}
/**
 * Event Perception — Docker 事件感知层
 *
 * 第一性原理缺口：container-events.js 的 subscribeContainerEvents() 只广播给 WebSocket，
 * Agent Tool Loop 从未订阅。容器崩溃/OOM/镜像拉取失败等实时事件 Agent 完全不知道。
 *
 * 本模块为每次 executeWithLoop 创建独立的 Docker 事件订阅，按 sessionId 过滤相关
 * 项目/容器的关键事件类型，维护环形缓冲区供 Tool Loop 每轮 pre-call drain 时搭车注入 system prompt。
 */

import { subscribeContainerEvents } from '../container-events.js';
// Use console-based logging consistent with guardian-daemon pattern
const log = {
  debug: (...args) => console.log('[event-perception]', ...args),
  warn: (...args) => console.warn('[event-perception]', ...args),
};

/** 关键事件类型 — Agent 需要实时感知的 */
const CRITICAL_EVENT_TYPES = new Set(['die', 'oom', 'unhealthy', 'stop', 'kill']);

/** 环形缓冲区容量 */
const BUFFER_SIZE = 50;

/**
 * @typedef {Object} PerceptionEvent
 * @property {string} type — Docker event type (die, oom, unhealthy, stop, kill)
 * @property {string} containerId
 * @property {string} [containerName]
 * @property {string} [image]
 * @property {number} [exitCode]
 * @property {number} timestamp
 */

/**
 * 创建事件感知器 — 订阅 Docker events 并过滤关键事件
 * @param {Object} opts
 * @param {string} opts.sessionId — 会话 ID（用于日志关联）
 * @param {Set<string>} [opts.projectIds] — 相关项目 ID 集合
 * @param {Set<string>} [opts.containerIds] — 相关容器 ID 集合
 * @returns {{ drainEvents: () => PerceptionEvent[], cleanup: () => void, eventCount: () => number }}
 */
export function createEventPerception(opts = {}) {
  const { sessionId = 'unknown', projectIds: _projectIds, containerIds } = opts;
  const buffer = [];
  let subscriptionHandle = null;

  try {
    // 订阅 Docker 事件（复用现有 subscribeContainerEvents）
    subscriptionHandle = subscribeContainerEvents((event) => {
      try {
        const eventType = event.Action || event.Type || '';
        if (!CRITICAL_EVENT_TYPES.has(eventType)) return;

        const containerId = event.Actor?.ID || event.id || event.containerId || '';
        const containerName = event.Actor?.attributes?.name || event.name || '';

        // 如果指定了过滤条件，只保留相关容器的事件
        if (containerIds && containerIds.size > 0 && !containerIds.has(containerId)) return;

        const perceptionEvent = {
          type: eventType,
          containerId,
          containerName,
          image: event.Actor?.attributes?.image || event.from || '',
          exitCode: event.exitCode != null ? Number(event.exitCode) : undefined,
          timestamp: Date.now(),
        };

        // 环形缓冲区：超过容量时移除最旧的
        if (buffer.length >= BUFFER_SIZE) buffer.shift();
        buffer.push(perceptionEvent);

        log.debug({ sessionId, eventType, containerId }, 'Docker event captured for agent perception');
      } catch (e) {
        log.warn({ err: e.message, sessionId }, 'Error processing Docker event in perception');
      }
    });
  } catch (e) {
    // Docker API 不可用时静默降级（TCP-only 节点可能不支持 events）
    log.debug({ err: e.message, sessionId }, 'Docker event subscription unavailable for agent perception');
  }

  return {
    /**
     * Drain — 返回并清空待注入事件列表
     * Tool Loop 每轮 LLM 调用前调用，有内容则追加到 system prompt
     */
    drainEvents() {
      if (buffer.length === 0) return [];
      const events = buffer.splice(0, buffer.length);
      return events;
    },

    /**
     * Cleanup — 取消事件订阅（在 executeWithLoop finally 中调用）
     */
    cleanup() {
      if (subscriptionHandle && typeof subscriptionHandle === 'function') {
        try { subscriptionHandle(); } catch { /* ignore */ }
        subscriptionHandle = null;
      }
      buffer.length = 0;
    },

    /**
     * eventCount — 当前缓冲区中的事件数（用于测试）
     */
    eventCount() {
      return buffer.length;
    },
  };
}

/**
 * 格式化感知事件为 system prompt 注入文本
 * @param {PerceptionEvent[]} events
 * @returns {string}
 */
export function formatEventsForPrompt(events) {
  if (!events || events.length === 0) return '';
  const lines = events.map((e) => {
    const time = new Date(e.timestamp).toISOString();
    const name = e.containerName || (e.containerId ? e.containerId.slice(0, 12) : 'unknown');
    const exitInfo = e.exitCode != null ? ' (exit code: ' + e.exitCode + ')' : '';
    return '[' + time + '] Container "' + name + '" event: ' + e.type + exitInfo;
  });
  return '<docker-event-perception>\n实时 Docker 事件（Agent 执行期间发生）:\n' + lines.join('\n') + '\n</docker-event-perception>';
}
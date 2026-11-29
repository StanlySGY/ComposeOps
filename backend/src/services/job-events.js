import { EventEmitter } from 'node:events';

/**
 * 进程内批量任务广播 hub。
 *
 * 广播只转发轻量变更信号（jobId + event + 精简字段），不携带任务正文；
 * 订阅方收到信号后读取任务快照；未落盘部署观察值必须显式标记。
 * 无需额外依赖，模块加载时创建一个单例 EventEmitter。
 */
const emitter = new EventEmitter();

/** 订阅批量任务更新事件，返回取消订阅函数。 */
export function subscribeJobEvents(listener) {
  const isolated = payload => {
    try {
      // A disconnected observer must not fail a deployment or other observers.
      Promise.resolve(listener(payload)).catch(() => {});
    } catch { /* Observation failure is independent of the operation. */ }
  };
  emitter.on('job:update', isolated);
  return () => emitter.off('job:update', isolated);
}

/** 广播一次批量任务更新信号。 */
export function emitJobUpdate(jobId, detail = {}) {
  emitter.emit('job:update', { jobId, ...detail });
}

import db, { getBackgroundJob, listBackgroundJobs, updateBackgroundJob, updateBackgroundJobItem, updateDeploymentJob } from '../lib/db.js';

const MAX_OBSERVATIONS = 100;
export const jobObservations = new Map();
const observations = jobObservations;
export const STORAGE_WARNING = '任务记录暂未保存，当前显示本进程观察值；请保留信息并核对项目状态。';

/** Never replace a durable fact with an unmarked in-memory success. */
export function getObservedBackgroundJob(id) {
  const observation = observations.get(id);
  return observation ? structuredClone(observation.job) : getBackgroundJob(id);
}

export function listObservedBackgroundJobs(limit = 20) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
  const jobs = listBackgroundJobs(100).map(job => getObservedSummary(job.id) || job);
  const ids = new Set(jobs.map(job => job.id));
  for (const [id] of observations) if (!ids.has(id)) jobs.push(getObservedSummary(id));
  return jobs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, safeLimit);
}

function getObservedSummary(id) {
  const snapshot = observations.get(id)?.job;
  if (!snapshot) return null;
  const { items: _items, ...summary } = snapshot;
  return structuredClone(summary);
}

export function persistObservedJob(observation) {
  const { job } = observation;
  db.transaction(() => {
    updateDeploymentJob(job.id, { result: job.result });
    for (const item of job.items) updateBackgroundJobItem(item.id, item);
    updateBackgroundJob(job.id, job.status, job.completed);
  })();
  observations.delete(job.id);
}

export function reserveJobObservationCapacity() {
  // Retry only storing completed observations. Never replay their executors or
  // promote an unknown outcome to success after storage recovers.
  for (const observation of observations.values()) {
    if (!observation.finished) continue;
    try { persistObservedJob(observation); } catch { /* Retain evidence until storage recovers. */ }
  }
  if (observations.size >= MAX_OBSERVATIONS) {
    throw Object.assign(new Error('后台任务观察记录已满，请等待任务完成或恢复任务存储后再创建。'), { statusCode: 503 });
  }
}


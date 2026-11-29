import { randomUUID } from 'node:crypto';
import db, { createBackgroundJob, getBackgroundJob, listBackgroundJobs, updateBackgroundJob, updateBackgroundJobItem, updateDeploymentJob } from '../lib/db.js';
import { emitJobUpdate, subscribeJobEvents } from './job-events.js';
import { harvestSecretValues, redactSecrets, redactSecretValue } from '../lib/secret-redactor.js';
import { createRedactedOutputStream } from '../lib/redacted-output-stream.js';

const MAX_OBSERVATIONS = 100;
const observations = new Map();
const STORAGE_WARNING = '任务记录暂未保存，当前显示本进程观察值；请保留信息并核对项目状态。';
const UNKNOWN_MESSAGE = '部署记录保存失败，执行结果需核对。请先检查项目与容器状态，不要重复提交。';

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

function persistFinal(observation) {
  const { job } = observation;
  db.transaction(() => {
    updateDeploymentJob(job.id, { result: job.result });
    updateBackgroundJobItem(job.items[0].id, job.items[0]);
    updateBackgroundJob(job.id, job.status, job.completed);
  })();
  observations.delete(job.id);
}

function reserveCapacity() {
  // Retry only storing completed observations. Never replay their executors or
  // promote an unknown outcome to success after storage recovers.
  for (const observation of observations.values()) {
    if (!observation.finished) continue;
    try { persistFinal(observation); } catch { /* Retain evidence until storage recovers. */ }
  }
  if (observations.size >= MAX_OBSERVATIONS) {
    throw Object.assign(new Error('部署任务观察记录已满，请等待任务完成或恢复任务存储后再创建。'), { statusCode: 503 });
  }
}

/** 只持久化身份、阶段与结果；Compose/env 明文留在执行闭包中，不进入任务 DB。 */
export function createDeploymentJob({ action, project, hostId, hostName, execute }) {
  reserveCapacity();
  const job = createBackgroundJob({ id: randomUUID(), type: 'project.deploy', action, projects: [project],
    context: { hostId, hostName, projectId: project.id, projectName: project.projectName, workingDir: project.workingDir } });
  observations.set(job.id, { job, started: false, finished: false });
  emitJobUpdate(job.id, { event: 'created' });
  setImmediate(() => {
    void runDeploymentJob(job.id, execute).catch(() => {
      const observation = observations.get(job.id);
      if (!observation || observation.finished) return;
      finish(observation, { ok: false, outcomeUnknown: observation.started, executionStarted: observation.started,
        message: observation.started ? '部署执行已中断，请核对项目与容器状态。' : '部署未能开始，本次未执行部署。' }, observation.job.items[0]?.output || '');
    });
  });
  return structuredClone(job);
}

function safeResult(value) {
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized || '', 'utf8') > 256 * 1024) throw new Error('部署结果超出记录上限，需要核对实际状态');
  harvestSecretValues(serialized);
  return redactSecretValue(JSON.parse(serialized));
}

function finish(observation, result, output) {
  const { job } = observation;
  const status = result.outcomeUnknown ? 'interrupted' : result.ok ? 'success' : 'failed';
  job.status = status; job.completed = 1; job.finishedAt = new Date().toISOString(); job.result = result;
  Object.assign(job.items[0], { status, output, exitCode: result.outcomeUnknown ? null : result.ok ? 0 : 1, finishedAt: job.finishedAt });
  observation.finished = true;
  try { persistFinal(observation); } catch {
    job.persistenceWarning = STORAGE_WARNING;
    job.result = { ...result, ok: false, persistenceError: true, executionStarted: observation.started,
      outcomeUnknown: observation.started, message: observation.started ? UNKNOWN_MESSAGE : '部署开始记录保存失败，本次未执行部署。',
      observedResult: result };
    job.status = observation.started ? 'interrupted' : 'failed';
    job.items[0].status = job.status; job.items[0].exitCode = observation.started ? null : 1;
  }
  emitJobUpdate(job.id, { event: 'done' });
}

export async function runDeploymentJob(jobId, execute) {
  let observation = observations.get(jobId);
  if (observation?.started || observation?.finished) return;
  if (!observation) {
    const job = getBackgroundJob(jobId);
    if (!job || job.type !== 'project.deploy' || job.status !== 'queued') return;
    reserveCapacity(); observation = { job, started: false, finished: false }; observations.set(jobId, observation);
  }
  const { job } = observation, item = job.items[0];
  try {
    db.transaction(() => {
      updateBackgroundJob(jobId, 'running', 0);
      updateBackgroundJobItem(item.id, { status: 'running' });
    })();
  } catch {
    finish(observation, { ok: false, executionStarted: false, outcomeUnknown: false, directoryCreated: false, filesCreated: false,
      message: '部署开始记录保存失败，本次未执行部署。' }, '');
    return;
  }
  observation.started = true; job.status = 'running'; item.status = 'running';
  job.startedAt = item.startedAt = new Date().toISOString();
  emitJobUpdate(jobId, { event: 'start' });
  let output = '', lastFlush = 0, progress = {}, accepting = true;
  const streams = new Map();
  const append = text => { output = (output + text).slice(-20000); item.output = output; };
  const persistProgress = () => {
    try {
      db.transaction(() => {
        updateBackgroundJobItem(item.id, { status: 'running', output });
        updateDeploymentJob(jobId, { result: progress });
      })();
      delete job.persistenceWarning;
    } catch { job.persistenceWarning = STORAGE_WARNING; }
    lastFlush = Date.now(); emitJobUpdate(jobId, { event: 'progress' });
  };
  let result;
  try {
    const returned = await execute({
      onOutput: (type, text) => {
        if (!accepting) return;
        const name = type === 'stderr' ? 'stderr' : 'stdout';
        if (!streams.has(name)) streams.set(name, createRedactedOutputStream(append));
        streams.get(name).write(text);
        if (Date.now() - lastFlush > 250) persistProgress();
      },
      onPhase: phase => {
        if (!accepting) return;
        progress = safeResult({ ...progress, ...phase }); job.result = progress; persistProgress();
      },
    });
    try { result = safeResult({ ...progress, ...returned, ok: returned?.ok !== false }); }
    catch { result = { ...progress, ok: false, outcomeUnknown: true, message: '部署结果无法记录，请核对项目与容器状态。' }; }
  } catch (error) {
    result = safeResult({ ...progress, ok: false, code: 1, message: redactSecrets(error?.message || '部署执行失败'),
      projectId: error?.projectId || progress.projectId || item.projectId,
      workingDir: error?.workingDir || job.context.workingDir,
      directoryCreated: !!error?.directoryCreated || !!progress.directoryCreated, filesCreated: !!error?.filesCreated || !!progress.filesCreated,
      outcomeUnknown: error?.code === 'STREAM_CLOSED' || error?.name === 'AbortError' || error?.statusCode === 504,
    });
  }
  accepting = false;
  for (const stream of streams.values()) stream.end();
  if (result.outcomeUnknown) result.message = '执行结果需核对，远端命令可能仍在执行。请检查项目与容器状态后再决定下一步。';
  append('\n' + redactSecrets(result.message || '') + '\n');
  finish(observation, result, output);
}

/** 连接只观察任务；关闭页面不取消后台执行。服务重启标记 interrupted，绝不自动重放。 */
export function streamDeploymentJob(reply, jobId) {
  reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  let previous = '', closed = false, heartbeat, unsubscribe;
  const cleanup = () => { closed = true; clearInterval(heartbeat); unsubscribe?.(); };
  const send = (type, data) => {
    if (closed || reply.raw.destroyed || reply.raw.writableEnded) return;
    try { reply.raw.write(`data: ${JSON.stringify({ type, data })}\n\n`); } catch { cleanup(); }
  };
  const update = () => {
    if (closed) return;
    let job;
    try { job = getObservedBackgroundJob(jobId); } catch { send('observation-error', { message: '任务状态暂时无法读取，请稍后重新观察。' }); return; }
    if (!job) return;
    const output = job.items[0]?.output || '';
    if (output !== previous) { send('output', output); previous = output; }
    if (job.result?.phase) send('phase', job.result);
    if (!['queued', 'running'].includes(job.status)) {
      send('result', job.result); send('exit', { code: job.status === 'success' ? 0 : 1 });
      cleanup();
      try { reply.raw.end(); } catch { /* A broken observer cannot affect the task. */ }
    }
  };
  unsubscribe = subscribeJobEvents(event => { if (event.jobId === jobId) update(); });
  heartbeat = setInterval(() => { update(); send('stdout', ''); }, 15000);
  heartbeat.unref?.();
  reply.raw.once('close', cleanup);
  let context = {};
  try { context = getObservedBackgroundJob(jobId)?.context; } catch { /* update reports a temporary observation error. */ }
  send('job', { jobId, ...context });
  update();
}

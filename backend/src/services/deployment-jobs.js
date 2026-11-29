import { randomUUID } from 'node:crypto';
import db, { createBackgroundJob, getBackgroundJob, updateBackgroundJob, updateBackgroundJobItem, updateDeploymentJob } from '../lib/db.js';
import { emitJobUpdate, subscribeJobEvents } from './job-events.js';
import { harvestSecretValues, redactSecrets, redactSecretValue } from '../lib/secret-redactor.js';
import { createRedactedOutputStream } from '../lib/redacted-output-stream.js';

import { jobObservations as observations, getObservedBackgroundJob, persistObservedJob as persistFinal, reserveJobObservationCapacity as reserveCapacity, STORAGE_WARNING } from './job-observations.js';
export { getObservedBackgroundJob, listObservedBackgroundJobs } from './job-observations.js';

const UNKNOWN_MESSAGE = '部署记录保存失败，执行结果需核对。请先检查项目与容器状态，不要重复提交。';

/** 只持久化身份、阶段与结果；Compose/env 明文留在执行闭包中，不进入任务 DB。 */
export function createDeploymentJob({ id = randomUUID(), action, project, hostId, hostName, context = {}, execute }) {
  reserveCapacity();
  const job = createBackgroundJob({ id, type: 'project.deploy', action, projects: [project],
    context: { ...context, hostId, hostName, projectId: project.id, projectName: project.projectName, workingDir: project.workingDir } });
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
  Object.assign(job.items[0], { status, output, exitCode: result.outcomeUnknown || result.code === null ? null : Number.isInteger(result.code) ? result.code : result.ok ? 0 : 1, finishedAt: job.finishedAt });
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
  if (observation?.claimed || observation?.started || observation?.finished) return;
  if (!observation) {
    const job = getBackgroundJob(jobId);
    if (!job || job.type !== 'project.deploy' || job.status !== 'queued') return;
    reserveCapacity(); observation = { job, started: false, finished: false }; observations.set(jobId, observation);
  }
  const { job } = observation, item = job.items[0];
  if (job.type !== 'project.deploy' || job.status !== 'queued') return;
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
    const outcomeUnknown = typeof error?.outcomeUnknown === 'boolean' ? error.outcomeUnknown
      : error?.code === 'STREAM_CLOSED' || error?.name === 'AbortError' || error?.statusCode === 504;
    // Business error codes and preflight failures are not process exit status.
    // Keep an unreported exit null even when the operation failure is known.
    const code = Number.isInteger(error?.exitCode) && error.exitCode > 0 && error.exitCode <= 255
      ? error.exitCode : null;
    result = safeResult({ ...progress, ok: false, code, message: redactSecrets(error?.message || '部署执行失败'),
      projectId: error?.projectId || progress.projectId || item.projectId,
      workingDir: error?.workingDir || job.context.workingDir,
      directoryCreated: !!error?.directoryCreated || !!progress.directoryCreated, filesCreated: !!error?.filesCreated || !!progress.filesCreated,
      stage: error?.stage, warnings: error?.warnings,
      outcomeUnknown,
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
      send('result', job.result); send('exit', { code: job.result?.outcomeUnknown || job.items[0]?.exitCode === null ? null : job.items[0]?.exitCode ?? (job.status === 'success' ? 0 : 1) });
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

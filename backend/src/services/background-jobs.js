import { createHash, randomUUID } from 'crypto';
import db, {
  addOperation,
  createBackgroundJob,
  getBackgroundJob,
  interruptRunningBackgroundJobs,
  updateBackgroundJob,
  updateBackgroundJobItem,
} from '../lib/db.js';
import { findProject as scannerFindProject, scanProjects } from './scanner.js';
import {
  assertProjectActionAllowed,
  prepareProjectAction as runnerPrepareProjectAction,
} from './project-action-runner.js';
import { emitJobUpdate } from './job-events.js';
import { createRedactedOutputStream } from '../lib/redacted-output-stream.js';
import { redactSecrets } from '../lib/secret-redactor.js';
import { getObservedBackgroundJob, jobObservations, persistObservedJob, reserveJobObservationCapacity, STORAGE_WARNING } from './job-observations.js';
import { getActiveHostId, getHost, hostConnectionRevision } from './docker-hosts.js';

const ACTIONS = new Set(['up', 'restart', 'stop', 'pull', 'ps']);

export function initializeBackgroundJobs() {
  return interruptRunningBackgroundJobs();
}

function identifyBatchRequest(projectIds, action, { requestId, expectedHostId } = {}) {
  if (!ACTIONS.has(action)) throw Object.assign(new Error('不支持的批量操作'), { statusCode: 400 });
  if (!Array.isArray(projectIds) || !projectIds.length || projectIds.length > 100 || projectIds.some((id) => typeof id !== 'string' || !id || id.length > 200)) {
    throw Object.assign(new Error('项目选择格式无效'), { statusCode: 400 });
  }
  const uniqueIds = [...new Set(projectIds)];
  if (requestId !== undefined && (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
    || typeof expectedHostId !== 'string' || !expectedHostId || expectedHostId.length > 200)) {
    throw Object.assign(new Error('批量请求标识和目标节点格式无效'), { statusCode: 400 });
  }
  const id = requestId === undefined ? randomUUID() : `batch-${requestId.toLowerCase()}`;
  const fingerprint = requestId === undefined ? null : createHash('sha256').update(JSON.stringify([uniqueIds, action, expectedHostId])).digest('hex');
  const previousRequest = () => {
    if (!fingerprint) return null;
    const previous = getObservedBackgroundJob(id);
    if (previous && (previous.type !== 'project.batch' || previous.context?.requestFingerprint !== fingerprint)) {
      throw Object.assign(new Error('请求标识已用于不同的批量操作，请核对原任务。'), { statusCode: 422, code: 'BATCH_REQUEST_REUSED' });
    }
    return previous;
  };
  return { id, fingerprint, uniqueIds, previousRequest };
}

export function closeUnreceivedBatchRequest(projectIds, action, options = {}) {
  if (options.confirmed !== true || !options.requestId) throw Object.assign(new Error('关闭未接收请求需要原请求标识和明确确认'), { statusCode: 400 });
  const { id, fingerprint, uniqueIds, previousRequest } = identifyBatchRequest(projectIds, action, options);
  const previous = previousRequest();
  if (previous) return previous;
  // This durable terminal record fences a POST that is still preparing or has
  // not arrived yet. Never cancel, rewrite or re-dispatch an existing job.
  const context = { hostId: options.expectedHostId, requestId: options.requestId.toLowerCase(), requestFingerprint: fingerprint };
  const job = createBackgroundJob({ id, type: 'project.batch', action, projects: uniqueIds.map(projectId => ({ id: projectId, projectName: projectId })), context, unreceived: true });
  emitJobUpdate(id, { event: 'done' });
  return job;
}

export async function createProjectBatchJob(projectIds, action, { requestId, expectedHostId } = {}) {
  const { id, fingerprint, uniqueIds, previousRequest } = identifyBatchRequest(projectIds, action, { requestId, expectedHostId });
  // A repeated receipt lookup must not scan, schedule or require the old node
  // to still be selected. Interrupted and queued records are also read-only.
  const previous = previousRequest();
  if (previous) return previous;
  const hostId = expectedHostId ?? getActiveHostId();
  if (hostId !== getActiveHostId()) throw batchHostChanged();
  const context = { hostId, hostName: getHost(hostId)?.name || hostId, hostRevision: hostConnectionRevision(hostId),
    ...(fingerprint ? { requestId: requestId.toLowerCase(), requestFingerprint: fingerprint } : {}) };
  const projects = await scanProjects();
  const concurrent = previousRequest();
  if (concurrent) return concurrent;
  assertBatchHost(context);
  const selected = uniqueIds.map((id) => projects.find((project) => project.id === id));
  if (selected.some((project) => !project)) throw Object.assign(new Error('选择中包含当前未发现的项目'), { statusCode: 400 });
  for (const project of selected) assertProjectActionAllowed(project, action);
  reserveJobObservationCapacity();
  const job = createBackgroundJob({ id, type: 'project.batch', action, projects: selected, context });
  jobObservations.set(id, { job, started: false, finished: false });
  emitJobUpdate(id, { event: 'created' });
  queueMicrotask(() => {
    void runProjectBatchJob(id).catch(() => {
      const observation = jobObservations.get(id);
      if (observation && !observation.finished) interruptBatch(observation, null, observation.started);
    });
  });
  return job;
}

function batchHostChanged() {
  return Object.assign(new Error('批量操作所属节点或连接配置已变化，请核对节点后重新选择项目。'), { statusCode: 409, code: 'BATCH_HOST_CHANGED' });
}

function assertBatchHost(context) {
  if (!context?.hostId) return; // Legacy persisted jobs have no node binding.
  if (context.hostId !== getActiveHostId() || !getHost(context.hostId) || hostConnectionRevision(context.hostId) !== context.hostRevision) throw batchHostChanged();
}

const HISTORY_WARNING = '\n[操作历史未能保存；命令结果不因此改变，请保留本任务记录。]\n';
const UNKNOWN_WARNING = '批量任务记录或执行结果需核对，后续项目未执行，请勿重做整个批次。';

function interruptBatch(observation, current, unknown) {
  const { job } = observation;
  if (!current && unknown) current = job.items.find(item => item.status === 'running');
  job.status = 'interrupted'; job.finishedAt = new Date().toISOString();
  job.result = { ok: false, outcomeUnknown: unknown, executionStarted: observation.started, message: UNKNOWN_WARNING, notExecutedProjectIds: [] };
  for (const item of job.items) {
    if (item === current || ['pending', 'running'].includes(item.status)) {
      const observedExitCode = item.exitCode;
      item.status = 'interrupted'; item.exitCode = null; item.finishedAt = job.finishedAt;
      if (item === current && unknown) {
        job.result.observedItem = { id: item.id, projectId: item.projectId, exitCode: observedExitCode };
        item.output = (item.output + '\n[本项目执行结果需核对；后续项目未执行。]\n').slice(-20000);
      } else {
        job.result.notExecutedProjectIds.push(item.projectId);
        item.output = (item.output + '\n[批次已停止，本项目未执行。]\n').slice(-20000);
      }
    }
  }
  observation.finished = true;
  try { persistObservedJob(observation); } catch {
    job.persistenceWarning = STORAGE_WARNING;
    job.result.persistenceError = true;
  }
  emitJobUpdate(job.id, { event: 'done' });
}

/** Start each item durably; an unknown item stops the rest without replay. */
export async function runProjectBatchJob(jobId, deps = {}) {
  const {
    findProject = (id) => scannerFindProject(id),
    prepareProjectAction = (project, action) => runnerPrepareProjectAction(project, action),
    updateJobItem = (id, patch) => updateBackgroundJobItem(id, patch),
    updateJob = (id, status, completed) => updateBackgroundJob(id, status, completed),
    recordOperation = (op) => addOperation(op),
    emit = (id, event, payload) => emitJobUpdate(id, { event, ...payload }),
    flushInterval = 250,
  } = deps;
  let observation = jobObservations.get(jobId);
  if (observation?.claimed || observation?.started || observation?.finished) return;
  if (!observation) {
    const job = getBackgroundJob(jobId);
    if (!job || job.type !== 'project.batch' || job.status !== 'queued') return;
    reserveJobObservationCapacity();
    observation = { job, started: false, finished: false }; jobObservations.set(jobId, observation);
  }
  const { job } = observation;
  if (job.type !== 'project.batch' || job.status !== 'queued') return;
  // Claim before the first await; even callers injecting storage helpers cannot
  // enter the same batch twice while it is executing.
  observation.claimed = true;
  const notify = (event, payload = {}) => {
    try { Promise.resolve(emit(jobId, event, payload)).catch(() => {}); } catch { /* Independent observer. */ }
  };
  try { updateJob(jobId, 'running', 0); } catch {
    interruptBatch(observation, null, false); return;
  }
  job.status = 'running'; job.startedAt = new Date().toISOString();
  notify('start', { total: job.items.length });
  let completed = 0, failed = 0;
  for (const item of job.items) {
    let output = '', lastFlush = 0, accepting = true, executionStarted = false;
    const streams = new Map();
    const append = text => { output = (output + text).slice(-20000); item.output = output; };
    const flush = () => {
      try { updateJobItem(item.id, { status: 'running', output }); delete job.persistenceWarning; }
      catch { job.persistenceWarning = STORAGE_WARNING; }
      lastFlush = Date.now(); notify('item', { itemId: item.id, status: 'running', completed });
    };
    try { updateJobItem(item.id, { status: 'running' }); } catch {
      interruptBatch(observation, null, false); return;
    }
    item.status = 'running'; item.startedAt = new Date().toISOString();
    notify('item', { itemId: item.id, status: 'running', completed });
    let project, prepared, code = 1, unknown = false, hostChanged = false;
    try {
      assertBatchHost(job.context);
      project = await findProject(item.projectId);
      assertBatchHost(job.context);
      if (!project) throw new Error('项目已不可见');
      prepared = await prepareProjectAction(project, job.action);
      assertBatchHost(job.context);
      executionStarted = true; observation.started = true;
      code = await prepared.run((type, text) => {
        if (!accepting) return;
        const name = type === 'stderr' ? 'stderr' : 'stdout';
        if (!streams.has(name)) streams.set(name, createRedactedOutputStream(append));
        streams.get(name).write(text);
        if (Date.now() - lastFlush > flushInterval) flush();
      });
      if (!Number.isInteger(code) || code < 0 || [124, 137, 143].includes(code)) { code = null; unknown = true; }
    } catch (error) {
      append(redactSecrets(error?.message || '批量项目操作失败') + '\n');
      hostChanged = ['BATCH_HOST_CHANGED', 'HOST_CHANGED'].includes(error?.code);
      // Only a returned exit code confirms the command outcome. Transport and
      // executor exceptions after dispatch may follow an actual remote write.
      unknown = executionStarted;
      code = unknown ? null : 1;
    } finally {
      accepting = false;
      for (const stream of streams.values()) stream.end();
    }
    if (!executionStarted && hostChanged) {
      interruptBatch(observation, null, false); return;
    }
    if (unknown) { Object.assign(item, { exitCode: code }); interruptBatch(observation, item, true); return; }
    const status = code === 0 ? 'success' : 'failed';
    Object.assign(item, { status, exitCode: code, finishedAt: new Date().toISOString() });
    // Persist the primary operation result before attempting secondary history.
    try {
      db.transaction(() => { updateJobItem(item.id, { status, output, exitCode: code }); updateJob(jobId, 'running', completed + 1); })();
    } catch { interruptBatch(observation, item, true); return; }
    completed++; Object.assign(job, { completed });
    if (status === 'failed') failed++;
    try {
      await recordOperation({ projectId: item.projectId, projectName: project?.projectName || item.projectName,
        action: `${prepared?.mode || 'batch'}.${job.action}`, status, detail: output });
    } catch {
      append(HISTORY_WARNING);
      try { updateJobItem(item.id, { status, output, exitCode: code }); }
      catch { interruptBatch(observation, null, false); return; }
    }
    notify('progress', { status: 'running', completed });
  }
  Object.assign(job, { status: failed ? 'failed' : 'success', completed, finishedAt: new Date().toISOString(), result: { ok: !failed } });
  observation.finished = true;
  try { persistObservedJob(observation); } catch {
    const observedStatus = job.status;
    job.status = 'interrupted'; job.persistenceWarning = STORAGE_WARNING;
    job.result = { ok: false, outcomeUnknown: true, persistenceError: true, observedStatus,
      message: '批量任务结束记录未能保存，请核对已处理项目，不要重复执行。' };
  }
  notify('done', { status: job.status });
}

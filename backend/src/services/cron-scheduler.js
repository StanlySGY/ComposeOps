import { redactSecrets } from '../lib/secret-redactor.js';
import { addCronWarning, withCronFailureWarnings } from './cron-outcomes.js';
import { volumeWarningSummary } from './volume-backup-outcomes.js';
import { recordEvent } from './event-center.js';
import { readFile } from 'fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { randomBytes } from 'node:crypto';
import { pruneScheduledStorage } from './docker-storage.js';
import { assertScheduledHost, captureScheduledHost, captureScheduledPruneHost } from './scheduled-host-scope.js';
import { captureScheduledProject, resolveScheduledProject, assertScheduledProject, assertScheduledProjectPermission } from './scheduled-project-scope.js';
import { withProjectOperationLock } from './project-operation-lock.js';
import { checkAllUpdates } from './image-updater.js';
import { listProjectDbContainers, runDbDump } from './db-dumper.js';
import { getNotificationConfig, sendNotification } from './notifications.js';
import { scanAllProjects as scanProjects } from './scanner.js';
import db, { addAlertEvent } from '../lib/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const CRON_DATA_FILE = process.env.CRON_DATA_FILE || path.join(__dirname, '../../data/cron-jobs.json');

const JOB_TYPES = {
  'db-backup': { scope: 'all', label: '数据库自动备份', description: '对所有纳管项目中运行的数据库容器执行 Dump 并留存本地' },
  'prune-safe': { label: 'Docker 安全清理', scope: 'host', description: '固定节点：清理悬空镜像与默认可清理缓存；包括未纳管资源，保留全部容器和数据卷' },
  'prune-all': { label: 'Docker 自动深度清理', scope: 'host', description: '固定节点：清理悬空镜像与全部未使用缓存；包括未纳管资源，保留全部容器和数据卷' },
  'images-check': { scope: 'all', label: '镜像更新检查', description: '只读查询纳管项目的远端镜像更新；不会拉取或重建容器' },
  'pull-images': { scope: 'all', label: '定时拉取镜像', description: '对所有可编辑项目执行 docker compose pull' },
  'volume-backup': { scope: 'all', label: '数据卷备份', description: '对所有纳管项目的命名卷执行 tar 备份,保留最近份数' },
  'inspection': { label: 'AI 巡检', scope: 'host', description: '执行一次只读巡检并留存报告(容器/磁盘/内存/备份时效)' },
};

/** 汇总镜像拉取结果;部分失败必须抛错,由调度器记录 failed 并触发告警。 */
export function summarizePullImagesResult(pulled, errors) {
  if (errors.length && !pulled) throw new Error(`拉取镜像全部失败:${errors.slice(0, 3).join(', ')}`);
  if (errors.length) throw new Error(`拉取镜像部分失败: ${pulled} 个成功,${errors.length} 个失败:${errors.slice(0, 5).join(', ')}`);
  return pulled ? `已拉取 ${pulled} 个项目的镜像` : '没有可拉取镜像的项目';
}

import { cronTiming, scheduleAnchor, timingEvidence, timingOptions } from '../lib/cron-timing.js';
import { closeSreAlerts } from './sre-alerts.js';
import { nextRunTime, validateCron } from '../lib/cron-expression.js';
export { parseField, parseCron, validateCron, nextRunTime } from '../lib/cron-expression.js';

export { JOB_TYPES };

/* ---------------- 持久化 ---------------- */

let jobs = [];
let history = [];
const editingJobs = new Set();
const fileState = { loaded: false, promise: null };

async function ensureFile() {
  if (fileState.loaded) return;
  if (!fileState.promise) fileState.promise = loadFile().finally(() => { fileState.promise = null; });
  return fileState.promise;
}

async function loadFile() {
  let data, saved;
  try {
    saved = db.prepare('SELECT payload FROM cron_state WHERE id = 1').get();
    const raw = saved?.payload ?? await readFile(CRON_DATA_FILE, 'utf8');
    data = JSON.parse(raw);
    if (!Array.isArray(data?.jobs) || !Array.isArray(data?.history)) throw new SyntaxError('任务文件结构无效');
  } catch (err) {
    if (err.code === 'ENOENT') { fileState.loaded = true; return; }
    const message = err instanceof SyntaxError ? '定时任务数据损坏，已阻止覆盖原文件' : '定时任务读取失败，已暂停调度，请检查平台数据库与文件权限';
    try { addAlertEvent({ key: 'cron:persistence', title: '定时任务读取失败', detail: message, priority: 'danger', to: '/cron' }); } catch { /* Do not replace the original read failure. */ }
    throw new Error(message, { cause: err });
  }
  try {
    jobs = data.jobs;
    history = data.history;
    // 升级时为从未运行过的旧任务建立固定起点，避免补跑历史任务。
    let initialized = false;
    for (const job of jobs) {
      const options = timingOptions({}, job);
      if (Object.keys(options).some(key => job[key] !== options[key])) { Object.assign(job, options); initialized = true; }
      if (JOB_TYPES[job.type]?.scope === 'host' && !job.target) {
        job.wasEnabledBeforeTargetBinding ??= job.enabled; job.enabled = false; job.targetRequired = true; initialized = true;
      }
      if (job.pendingRun && (job.pendingRun.status !== 'outcome_unknown' || job.enabled)) {
        markOutcomeUnknown(job, job.pendingRun, job.pendingRun.observedStatus || null, '进程中断或执行结果尚未确认，请核对实际目标后解除暂停');
        initialized = true;
      }
      if (!job.scheduleFromAt && !job.lastRunAt) { job.scheduleFromAt = Date.now(); initialized = true; }
    }
    if (!saved || initialized) persist();
    fileState.loaded = true;
  } catch (err) {
    throw new Error('定时任务恢复状态保存失败，已暂停调度；请修复平台数据库后重试', { cause: err });
  }
}

function persist(nextJobs = jobs, nextHistory = history) {
  db.prepare('INSERT INTO cron_state(id, payload) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload')
    .run(JSON.stringify({ jobs: nextJobs, history: nextHistory }));
}

export async function listJobs() {
  await ensureFile();
  return jobs.map((job) => enrich(job));
}

export async function getJob(id) {
  await ensureFile();
  return jobs.find((job) => job.id === id) || null;
}

function jobScope(job) { return job.scope || (job.target?.projectId ? 'project' : JOB_TYPES[job.type]?.scope || 'all'); }
function requestedScope(type, input, current) {
  const scope = input.scope ?? (input.projectId ? 'project' : current?.scope === 'project' || current?.target?.projectId ? 'project' : JOB_TYPES[type]?.scope || 'all');
  if (!['all', 'host', 'project'].includes(scope)) throw Object.assign(new Error('未知计划范围'), { statusCode: 400 });
  if (input.projectId && scope !== 'project') throw Object.assign(new Error('项目ID与计划范围不一致，已拒绝扩大范围'), { statusCode: 400 });
  if (scope !== 'project' && scope !== JOB_TYPES[type]?.scope) throw Object.assign(new Error('计划范围与任务类型不一致'), { statusCode: 400 });
  return scope;
}
async function prepareJobTarget(type, input, current) {
  const scope = requestedScope(type, input, current);
  if (scope === 'project') {
    if (current?.target?.projectId && (!input.projectId || input.projectId === current.target.projectId) &&
        (!input.hostId || input.hostId === current.target.hostId) && (!input.connectionRevision || input.connectionRevision === current.target.connectionRevision)) {
      await resolveScheduledProject(current.target, type);
      return current.target;
    }
    return captureScheduledProject({ ...current?.target, ...input }, type);
  }
  if (JOB_TYPES[type]?.scope !== 'host') return null;
  if (input.hostId === undefined && current?.target && type === current.type) {
    assertScheduledHost(current.target);
    if (type.startsWith('prune-') && !current.target.engineId) throw Object.assign(new Error('请重新选择清理节点并确认 Engine 身份'), { statusCode: 409 });
    return current.target;
  }
  return type.startsWith('prune-') ? captureScheduledPruneHost(input.hostId, input.connectionRevision) : captureScheduledHost(input.hostId, input.connectionRevision);
}
function targetError(job) {
  if (jobScope(job) === 'project') {
    try { assertScheduledProjectPermission(job.target, job.type); return ''; }
    catch (error) { return error.message; }
  }
  if (JOB_TYPES[job.type]?.scope !== 'host') return '';
  try {
    assertScheduledHost(job.target);
    if (job.type.startsWith('prune-') && !job.target.engineId) return '请编辑计划并重新确认 Docker Engine 身份';
    return '';
  } catch (error) { return error.message; }
}

export async function createJob(input = {}) {
  await ensureFile();
  const type = String(input.type || '');
  if (!JOB_TYPES[type]) throw Object.assign(new Error('未知任务类型'), { statusCode: 400 });
  const name = String(input.name || '').trim().slice(0, 60);
  if (!name) throw Object.assign(new Error('请填写任务名称'), { statusCode: 400 });
  const expr = String(input.cron || '').trim();
  validateCron(expr);
  const target = await prepareJobTarget(type, input);
  const job = {
    id: randomBytes(4).toString('hex'),
    name,
    cron: expr,
    ...timingOptions(input),
    timingRevision: 1,
    type,
    scope: requestedScope(type, input),
    target,
    enabled: input.enabled !== false,
    createdAt: Date.now(),
    scheduleFromAt: Date.now(),
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
  };
  const nextJobs = [...jobs, job];
  persist(nextJobs);
  jobs = nextJobs;
  return enrich(job);
}

export async function updateJob(id, patch = {}) {
  await ensureFile();
  const job = jobs.find(item => item.id === id);
  if (!job) throw Object.assign(new Error('任务不存在'), { statusCode: 404 });
  if (running.has(id) || editingJobs.has(id)) throw Object.assign(new Error('任务正在执行或修改，请稍后再编辑'), { statusCode: 409 });
  assertRunReviewed(job);
  editingJobs.add(id);
  try {
    if (patch.cron !== undefined) validateCron(patch.cron);
    if (patch.type !== undefined && !JOB_TYPES[patch.type]) throw Object.assign(new Error('未知任务类型'), { statusCode: 400 });
    const next = { ...job, ...timingOptions(patch, job) };
    const targetChange = patch.hostId !== undefined || patch.connectionRevision !== undefined || patch.scope !== undefined || patch.projectId !== undefined || (patch.type !== undefined && patch.type !== job.type);
    if (patch.enabled === true && !targetChange && JOB_TYPES[job.type]?.scope === 'host' && !job.target) {
      throw Object.assign(new Error('请先编辑旧计划并明确选择目标节点，再启用'), { statusCode: 409 });
    }
    if (targetChange || patch.enabled === true) next.target = await prepareJobTarget(patch.type || job.type, patch, job);
    if (targetChange) next.scope = requestedScope(patch.type || job.type, patch, job);
    if ((patch.enabled === true && !job.enabled) || (patch.cron !== undefined && String(patch.cron).trim() !== job.cron) || next.timezone !== job.timezone || targetChange) next.scheduleFromAt = Date.now();
    if (patch.name !== undefined) next.name = String(patch.name).trim().slice(0, 60) || job.name;
    if (patch.cron !== undefined) next.cron = String(patch.cron).trim();
    if (patch.type !== undefined) next.type = patch.type;
    if (patch.enabled !== undefined) next.enabled = !!patch.enabled;
    if (next.target) next.targetRequired = false;
    // Do not expose uncommitted intent to the scheduler or another concurrent writer.
    const timingChanged = next.scheduleFromAt !== job.scheduleFromAt || next.cron !== job.cron || next.timezone !== job.timezone || targetChange || next.enabled !== job.enabled ||
      next.graceMinutes !== job.graceMinutes || next.maxRuntimeMinutes !== job.maxRuntimeMinutes;
    if (timingChanged) next.timingRevision = (job.timingRevision || 1) + 1;
    db.transaction(() => {
      persist(jobs.map(item => item === job ? next : item));
      if (timingChanged) closeSreAlerts(`cron:${job.id}`, next.timingRevision, '计划设置已修改；关闭旧告警不代表补跑成功', Date.now(), { withinTransaction: true });
    })();
    Object.assign(job, next);
    return enrich(job);
  } finally { editingJobs.delete(id); }
}

export async function deleteJob(id) {
  await ensureFile();
  if (running.has(id) || editingJobs.has(id)) throw Object.assign(new Error('任务正在执行或修改，请稍后再删除'), { statusCode: 409 });
  const index = jobs.findIndex((job) => job.id === id);
  if (index < 0) throw Object.assign(new Error('任务不存在'), { statusCode: 404 });
  assertRunReviewed(jobs[index]);
  const nextJobs = jobs.filter((_, position) => position !== index);
  db.transaction(() => {
    persist(nextJobs);
    closeSreAlerts(`cron:${id}`, 'deleted', '计划已删除；关闭告警不代表恢复', Date.now(), { withinTransaction: true });
  })();
  jobs = nextJobs;
  return { ok: true };
}

export async function listHistory(limit = 50) {
  await ensureFile();
  return history.slice(0, Math.max(1, Math.min(Number(limit) || 50, 200)));
}

export function nextScheduledRun(job) {
  if (!job.enabled || job.pendingRun) return null;
  const anchor = scheduleAnchor(job);
  return anchor > 0 ? nextRunTime(job.cron, new Date(anchor), job.timezone) : null;
}

function enrich(job) {
  const error = targetError(job);
  const next = error ? null : nextScheduledRun(job);
  return { ...job, timing: cronTiming(job), scope: jobScope(job), targetError: error, hostId: job.target?.hostId || null, hostName: job.target?.hostName || null, nextRunAt: next ? next.getTime() : null, typeLabel: JOB_TYPES[job.type]?.label || job.type };
}

/* ---------------- 执行 ---------------- */

function assertRunReviewed(job) {
  if (job.pendingRun) throw Object.assign(new Error('上次执行结果待核对，请先检查实际目标并完成核对，不能直接重做、编辑或删除计划'), { statusCode: 409, code: 'cron_review_required' });
}
function runRow(job, run) {
  return { id: run.id, jobId: job.id, jobName: job.name, type: run.type, scope: run.scope,
    target: run.target, scheduledAt: run.scheduledAt ?? null, timezone: run.timezone, timing: run.timing || {},
    hostId: run.target?.hostId || null, hostName: run.target?.hostName || null,
    projectId: run.target?.projectId || null, projectName: run.target?.projectName || null,
    status: run.status, error: run.reason || '', summary: '', observedStatus: run.observedStatus || null,
    observedError: run.observedError || '', observedSummary: run.observedSummary || '', durationMs: null, at: run.startedAt, trigger: run.trigger };
}
function replaceRunHistory(row) {
  return [row, ...history.filter(item => item.id !== row.id)].slice(0, 200);
}
function markOutcomeUnknown(job, run, observedStatus, reason, evidence = {}) {
  const pending = { ...run, ...evidence, status: 'outcome_unknown', observedStatus, reason, interruptedAt: run.interruptedAt || Date.now() };
  Object.assign(job, { pendingRun: pending, enabled: false, lastStatus: 'outcome_unknown', lastRunAt: run.startedAt, lastError: reason });
  const previous = history.find(item => item.id === run.id) || runRow(job, run);
  history = replaceRunHistory({ ...previous, ...evidence, status: 'outcome_unknown', error: reason, observedStatus });
}
function beginRun(job, trigger) {
  assertRunReviewed(job);
  const startedAt = Date.now(), scheduledAt = trigger === 'schedule' ? nextScheduledRun(job)?.getTime() ?? null : null;
  const late = scheduledAt !== null && startedAt > scheduledAt + job.graceMinutes * 60000;
  const timing = { ...timingEvidence(job, startedAt), ...(late ? { lateStartAt: startedAt, scheduledAt, delayMs: startedAt - scheduledAt } : {}) };
  const run = { id: randomBytes(12).toString('hex'), status: 'running', startedAt, trigger, scheduledAt, timezone: job.timezone, timing,
    type: job.type, scope: jobScope(job), target: job.target ? structuredClone(job.target) : null };
  const next = { ...job, pendingRun: run, scheduleThroughAt: Math.max(scheduleAnchor(job), startedAt),
    ...(Object.keys(timing).length ? { lastTimingIncident: { ...timing, revision: job.timingRevision || 1, runId: run.id } } : {}) }, nextHistory = replaceRunHistory(runRow(job, run));
  try { persist(jobs.map(item => item === job ? next : item), nextHistory); }
  catch (cause) { throw Object.assign(new Error('无法保存本次执行开始记录，尚未执行任务，请检查平台数据库后重试', { cause }), { statusCode: 503, code: 'cron_start_not_saved' }); }
  Object.assign(job, next); history = nextHistory;
  return run;
}

export async function reconcileJob(id, input = {}, actor = 'admin') {
  const job = await getJob(id);
  if (!job) throw Object.assign(new Error('任务不存在'), { statusCode: 404 });
  if (running.has(id) || editingJobs.has(id)) throw Object.assign(new Error('任务正在执行或修改，不能提前核对'), { statusCode: 409 });
  const pending = job.pendingRun;
  if (!pending || pending.status !== 'outcome_unknown' || input.runId !== pending.id) throw Object.assign(new Error('待核对的执行记录已变化，请重新读取'), { statusCode: 409 });
  const note = String(input.note || '').trim();
  if (input.confirm !== 'ACKNOWLEDGE_CRON_RUN' || note.length < 5 || note.length > 2000) throw Object.assign(new Error('请确认已核对实际结果，并填写 5 至 2000 字的核对说明'), { statusCode: 400 });
  const at = Date.now(), previous = history.find(item => item.id === pending.id) || runRow(job, pending);
  const reviewed = { ...previous, status: 'outcome_unknown', review: { at, actor: String(actor).slice(0, 160), note: redactSecrets(note) } };
  const next = { ...job, pendingRun: null, enabled: false, scheduleFromAt: at, timingRevision: (job.timingRevision || 1) + 1 };
  const nextHistory = replaceRunHistory(reviewed);
  db.transaction(() => {
    persist(jobs.map(item => item === job ? next : item), nextHistory);
    closeSreAlerts(`cron:${job.id}`, next.timingRevision, '已人工核对，计划仍停用；保留原始执行状态', at, { withinTransaction: true });
  })();
  Object.assign(job, next); history = nextHistory;
  return enrich(job);
}

async function recordRun(job, pending, status, error = '', summary = '') {
  const safeSummary = redactSecrets(String(summary || '')).slice(0, 2000);
  const safeError = redactSecrets(String(error || '')).slice(0, 2000), finishedAt = Date.now(), duration = Math.max(0, finishedAt - pending.startedAt);
  const timing = timingEvidence(job, finishedAt);
  const next = { ...job, pendingRun: null, scheduleThroughAt: Math.max(scheduleAnchor(job), finishedAt),
    ...(Object.keys(timing).length ? { lastTimingIncident: { ...timing, revision: job.timingRevision || 1, runId: pending.id } } : {}), lastRunAt: finishedAt, lastStatus: status, lastError: safeError ? safeError.slice(0, 300) : null };
  const run = { ...(history.find(item => item.id === pending.id) || runRow(job, pending)), status,
    summary: safeSummary, error: safeError.slice(0, 500), durationMs: Math.round(duration), finishedAt, timing };
  const nextHistory = replaceRunHistory(run);
  persist(jobs.map(item => item === job ? next : item), nextHistory);
  Object.assign(job, next); history = nextHistory;
  const warnings = [];
  try {
    recordEvent({ eventType: 'cron', source: 'cron', title: `定时任务${status === 'success' ? '完成' : '失败'} · ${job.name}`, detail: error || safeSummary || `${Math.round(duration)} ms`, severity: status === 'success' ? 'info' : 'warning', status: status === 'success' ? 'resolved' : 'open', payload: { jobId: job.id, runId: run.id, to: `/cron?job=${encodeURIComponent(job.id)}&from=ops-center` } });
  } catch (recordError) {
    addCronWarning(warnings, 'event_not_recorded', recordError);
    run.warnings = warnings;
    // The main run and schedule anchor were saved already. Report a failed
    // warning update without changing that confirmed execution result.
    try { persist(); }
    catch (saveError) { addCronWarning(warnings, 'warning_not_saved', saveError); }
  }
  // 失败告警:通过既有通知渠道
  if (status === 'failed') {
    try {
      const config = getNotificationConfig(false);
      if (config.enabled) {
        await sendNotification(
          `ComposeOps:Cron 任务失败 · ${job.name}`,
          `任务「${job.name}」(${JOB_TYPES[job.type]?.label || job.type}) 执行失败。\n错误:${error}\n时间:${new Date().toLocaleString('zh-CN')}`,
          config,
        ).catch(() => {});
      }
    } catch { /* 单个任务状态异常不应阻断其他任务。 */ }
  }
  return warnings;
}

async function executeJob(job) {
  if (jobScope(job) === 'project') return withProjectOperationLock(job.target?.projectId, async () => {
    const project = await resolveScheduledProject(job.target, job.type);
    return executeJobBody(job, [project], () => assertScheduledProject(job.target, job.type));
  });
  return executeJobBody(job);
}
function unrecordedOutcome(job, pending, status, recordError, evidence) {
  markOutcomeUnknown(job, job.pendingRun || pending, status, `任务${status === 'success' ? '已完成' : '执行失败'}，但结果未能保存；计划已暂停，请核对实际目标后处理`, evidence);
  const warnings = [];
  addCronWarning(warnings, 'run_not_recorded', recordError);
  return warnings;
}
async function executeTrackedJob(job, trigger) {
  const pending = beginRun(job, trigger);
  let summary;
  try { summary = await executeJob(job); }
  catch (error) {
    let warnings;
    try { warnings = await recordRun(job, pending, 'failed', error.message); }
    catch (recordError) { warnings = unrecordedOutcome(job, pending, 'failed', recordError, { observedError: redactSecrets(String(error.message || '')).slice(0, 2000) }); }
    throw withCronFailureWarnings(error, warnings);
  }
  let warnings;
  try { warnings = await recordRun(job, pending, 'success', '', summary); }
  catch (recordError) { warnings = unrecordedOutcome(job, pending, 'success', recordError, { observedSummary: redactSecrets(String(summary || '')).slice(0, 2000) }); }
  return { ok: true, summary, ...(warnings.length ? { warnings } : {}), ...(job.pendingRun ? { requiresReview: true, pendingRunId: pending.id, job: enrich(job) } : {}) };
}

async function executeJobBody(job, fixedProjects, beforeEffect = async () => {}) {
    if (JOB_TYPES[job.type]?.scope === 'host') assertScheduledHost(job.target);
    switch (job.type) {
      case 'db-backup': {
        const projects = fixedProjects || (await scanProjects()).filter((project) => project.managed);
        let dumped = 0;
        const errors = [];
        for (const project of projects) {
          let targets;
          try { targets = await listProjectDbContainers(project); }
          catch (error) { errors.push(`${project.projectName}:数据库容器列表读取失败`); continue; }
          for (const target of targets) {
            try {
              await beforeEffect();
              const result = await runDbDump(project, target.containerId, { download: false, beforeEffect });
              if (result.exitCode === 0) dumped += 1;
              else errors.push(`${project.projectName}/${target.containerName}`);
            } catch (e) {
              errors.push(`${project.projectName}/${target.containerName}:${e.message}`);
            }
          }
        }
        if (errors.length && !dumped) throw new Error(`所有备份失败:${errors.slice(0, 3).join('; ')}`);
        if (errors.length) {
          // 部分失败也算失败并告警
          throw new Error(`备份 ${dumped} 个成功,${errors.length} 个失败:${errors.slice(0, 2).join('; ')}`);
        }
        if (!dumped) throw new Error('没有找到可备份的数据库容器');
        return `数据库备份完成,共导出 ${dumped} 个容器`;
      }
      case 'prune-safe':
      case 'prune-all': {
        // 定时任务无人值守,即使类型名为 prune-all 也不得删除孤儿数据卷。
        // 数据卷清理只允许通过需要显式 PRUNE 确认的手动接口执行。
        const result = await pruneScheduledStorage(job.type, job.target);
        return `节点「${job.target.hostName}」Docker 清理完成，释放 ${result.reclaimedMB} MB`;
      }
      case 'images-check': {
        const result = await checkAllUpdates();
        if (!result.complete) throw new Error(`镜像检查未完整完成：${result.nodeErrors.length} 个节点未读取，部分项目或服务仍待确认`);
        return `镜像更新检查完成,共 ${result.projects.length} 个项目`;
      }
      case 'volume-backup': {
        const { listProjectVolumes, createVolumeBackup } = await import('./volume-backup.js');
        const projects = fixedProjects || (await scanProjects()).filter((project) => project.managed);
        let backed = 0;
        const errors = [], warnings = [];
        for (const project of projects) {
          let volumes;
          try {
            volumes = (await listProjectVolumes(project)).filter((item) => !item.skip && item.exists !== false);
          } catch (error) {
            errors.push(`${project.projectName}:${error.message}`);
            continue;
          }
          for (const volume of volumes) {
            try {
              await beforeEffect();
              const result = await createVolumeBackup(project, volume.name, { beforeEffect });
              for (const warning of result.warnings || []) if (!warnings.some(item => item.code === warning.code)) warnings.push(warning);
              backed += 1;
            } catch (error) {
              errors.push(`${project.projectName}/${volume.name}:${error.message}`);
            }
          }
        }
        if (errors.length && !backed) throw new Error(`所有卷备份失败:${errors.slice(0, 3).join('; ')}`);
        if (errors.length) throw new Error(`备份 ${backed} 个成功,${errors.length} 个失败:${errors.slice(0, 2).join('; ')}`);
        if (!backed) throw new Error('没有找到可备份的命名卷');
        return `数据卷备份完成,共 ${backed} 个卷${volumeWarningSummary(warnings)}`;
      }
      case 'pull-images': {
        const { prepareProjectAction } = await import('./project-action-runner.js');
        const projects = fixedProjects || (await scanProjects()).filter((project) => project.managed && project.editable);
        let pulled = 0;
        const errors = [];
        for (const project of projects) {
          try {
            const prepared = await prepareProjectAction(project, 'pull');
            const code = await prepared.run(() => {}, () => {}, { timeoutMs: 900000, beforeRun: beforeEffect });
            if (code === 0) pulled += 1;
            else errors.push(project.projectName);
          } catch (e) {
            errors.push(project.projectName);
          }
        }
        return summarizePullImagesResult(pulled, errors);
      }
      case 'inspection': {
        const { runInspection } = await import('./inspection.js');
        const report = await runInspection({ source: 'cron', hostId: job.target.hostId });
        return `巡检完成:${report.summary}(${report.score == null ? '采集不完整，无整体评分' : `评分 ${report.score}`})`;
      }
      default:
        throw new Error('未知任务类型');
    }
}

/* ---------------- 调度器 ---------------- */

let timer = null;
const running = new Set();

export async function runJobNow(id) {
  const job = await getJob(id);
  if (!job) throw Object.assign(new Error('任务不存在'), { statusCode: 404 });
  if (running.has(job.id) || editingJobs.has(job.id)) throw Object.assign(new Error('该任务正在执行中'), { statusCode: 409 });
  assertRunReviewed(job);
  running.add(job.id);
  try { return await executeTrackedJob(job, 'manual'); }
  finally { running.delete(job.id); }
}

export async function tick() {
  // A failed load/recovery must never dispatch from a partially populated cache.
  try { await ensureFile(); }
  catch (error) { console.error('[cron-scheduler] 调度状态未就绪，跳过本轮:', redactSecrets(error.message)); return; }
  const now = Date.now();
  try { await observeCronTiming(now); }
  catch (error) { console.error('[cron-scheduler] 监测证据保存失败，跳过本轮:', redactSecrets(error.message)); return; }
  for (const job of jobs) {
    if (!job.enabled || job.pendingRun || running.has(job.id) || editingJobs.has(job.id) || targetError(job)) continue;
    const next = nextScheduledRun(job);
    if (!next || next.getTime() > now) continue;
    running.add(job.id);
    void executeTrackedJob(job, 'schedule')
      .catch(error => console.error(`[cron-scheduler] Job ${job.name} (${job.id}) execution failed:`, redactSecrets(error.message)))
      .finally(() => running.delete(job.id));
  }
}

/** Called by both dispatch ticks and the independent platform sampling loop. */
export async function observeCronTiming(now = Date.now()) {
  await ensureFile();
  for (const job of jobs) {
    if (editingJobs.has(job.id)) continue;
    const timing = timingEvidence(job, now);
    if (!Object.keys(timing).length) continue;
    if (!job.pendingRun && timing.missedAt === job.lastTimingIncident?.missedAt) timing.missedObservedAt = job.lastTimingIncident.missedObservedAt;
    const incident = { ...timing, revision: job.timingRevision || 1, runId: job.pendingRun?.id || null };
    if (JSON.stringify(incident) === JSON.stringify(job.lastTimingIncident)) continue;
    const next = { ...job, lastTimingIncident: incident,
      ...(job.pendingRun ? { pendingRun: { ...job.pendingRun, timing } } : {}) };
    const nextHistory = job.pendingRun ? replaceRunHistory({ ...(history.find(row => row.id === job.pendingRun.id) || runRow(job, job.pendingRun)), timing }) : history;
    persist(jobs.map(item => item === job ? next : item), nextHistory);
    Object.assign(job, next); history = nextHistory;
  }
  return jobs.map(job => ({ id: job.id, name: job.name, revision: job.timingRevision || 1,
    enabled: job.enabled, timezone: job.timezone, graceMinutes: job.graceMinutes, maxRuntimeMinutes: job.maxRuntimeMinutes,
    ...cronTiming(job, now) }));
}

export function startCronScheduler() {
  if (timer || process.env.DISABLE_BACKGROUND_JOBS === '1') return;
  void ensureFile().catch(error => console.error('[cron-scheduler]', error.message));
  timer = setInterval(() => { void tick(); }, 15000);
  timer.unref();
}

export function stopCronScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}

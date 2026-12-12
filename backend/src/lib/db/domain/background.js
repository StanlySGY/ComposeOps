import { safeParse } from './utils.js';
import db from '../connection.js';

export function createBackgroundJob({ id, type, action, projects, context, unreceived = false }) {
  if (unreceived && type !== 'project.batch' && !(type === 'project.deploy' && action === 'source.deploy' && projects.length === 1)) {
    throw new Error('只有未接收的批量或源码部署请求可以创建关闭记录');
  }
  const insert = db.transaction(() => {
    db.prepare('INSERT INTO background_jobs(id, type, action, status, total) VALUES(?, ?, ?, ?, ?)')
      .run(id, type, action, 'queued', projects.length);
    const statement = db.prepare('INSERT INTO background_job_items(job_id, project_id, project_name, status) VALUES(?, ?, ?, ?)');
    for (const project of projects) statement.run(id, project.id, project.projectName, 'pending');
    if (context) updateDeploymentJob(id, { context });
    if (unreceived) {
      const message = '该请求已关闭，所选项目均未执行。迟到的同标识请求不会启动任务。';
      updateDeploymentJob(id, { result: { ok: false, requestClosed: true, executionStarted: false, outcomeUnknown: false,
        notExecutedProjectIds: projects.map(project => project.id), message } });
      db.prepare("UPDATE background_job_items SET status = 'interrupted', output = ?, finished_at = datetime('now') WHERE job_id = ?")
        .run(message, id);
      updateBackgroundJob(id, 'interrupted', 0);
    }
  });
  insert();
  return getBackgroundJob(id);
}

export function updateBackgroundJob(id, status, completed = null) {
  const timestamps = status === 'running'
    ? "started_at = COALESCE(started_at, datetime('now'))"
    : ['success', 'failed', 'interrupted'].includes(status) ? "finished_at = datetime('now')" : 'finished_at = finished_at';
  db.prepare(`UPDATE background_jobs SET status = ?, completed = COALESCE(?, completed), ${timestamps} WHERE id = ?`)
    .run(status, completed, id);
}

export function updateBackgroundJobItem(id, { status, output = '', exitCode = null }) {
  const timestamps = status === 'running'
    ? "started_at = COALESCE(started_at, datetime('now'))"
    : ['success', 'failed', 'interrupted'].includes(status) ? "finished_at = datetime('now')" : 'finished_at = finished_at';
  db.prepare(`UPDATE background_job_items SET status = ?, output = ?, exit_code = ?, ${timestamps} WHERE id = ?`)
    .run(status, String(output || '').slice(-20000), exitCode, id);
}

export function updateDeploymentJob(id, { context, result } = {}) {
  if (context) db.prepare('UPDATE background_jobs SET context_json = ? WHERE id = ?').run(JSON.stringify(context), id);
  if (result) db.prepare('UPDATE background_jobs SET result_json = ? WHERE id = ?').run(JSON.stringify(result), id);
}

export function getBackgroundJob(id) {
  const job = db.prepare(`
    SELECT id, type, action, status, total, completed, created_at AS createdAt,
           started_at AS startedAt, finished_at AS finishedAt, context_json, result_json
    FROM background_jobs WHERE id = ?
  `).get(id);
  if (!job) return null;
  job.context = safeParse(job.context_json, {}); job.result = safeParse(job.result_json, {});
  delete job.context_json; delete job.result_json;
  job.items = db.prepare(`
    SELECT id, project_id AS projectId, project_name AS projectName, status, output,
           exit_code AS exitCode, started_at AS startedAt, finished_at AS finishedAt
    FROM background_job_items WHERE job_id = ? ORDER BY id
  `).all(id);
  return job;
}

export function listBackgroundJobs(limit = 20) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
  return db.prepare(`
    SELECT id, type, action, status, total, completed, created_at AS createdAt,
           started_at AS startedAt, finished_at AS finishedAt
    FROM background_jobs ORDER BY created_at DESC, rowid DESC LIMIT ?
  `).all(safeLimit);
}

export function interruptRunningBackgroundJobs() {
  const jobs = db.prepare("SELECT id FROM background_jobs WHERE status IN ('queued', 'running')").all();
  const interrupt = db.transaction(() => {
    db.prepare("UPDATE background_jobs SET result_json = json_set(result_json, '$.ok', json('false'), '$.outcomeUnknown', json('true'), '$.message', '服务进程中断，执行结果需核对；不会自动重试') WHERE type IN ('project.deploy', 'project.batch') AND status IN ('queued', 'running')").run();
    db.prepare("UPDATE background_job_items SET status = 'interrupted', finished_at = datetime('now') WHERE status IN ('pending', 'running')").run();
    db.prepare("UPDATE background_jobs SET status = 'interrupted', finished_at = datetime('now') WHERE status IN ('queued', 'running')").run();
  });
  interrupt();
  return jobs.map((job) => job.id);
}

export function createAgentBackgroundTask({ id, sessionId = 0, projectId = null, hostId = null, taskType = 'agent', label = '', idempotencyKey = null }) {
  const taskId = id || `agt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const existing = idempotencyKey
    ? db.prepare('SELECT * FROM agent_background_tasks WHERE idempotency_key = ?').get(String(idempotencyKey))
    : null;
  if (existing) return { ...mapAgentBackgroundTaskRow(existing), replayed: true };
  db.prepare(`
    INSERT INTO agent_background_tasks(id, session_id, project_id, host_id, task_type, label, status, idempotency_key)
    VALUES(?, ?, ?, ?, ?, ?, 'queued', ?)
  `).run(taskId, Number(sessionId) || 0, projectId || null, hostId || null, String(taskType || 'agent').slice(0, 64), String(label || '').slice(0, 200), idempotencyKey ? String(idempotencyKey) : null);
  return getAgentBackgroundTask(taskId);
}

export function getAgentBackgroundTask(id) {
  const row = db.prepare('SELECT * FROM agent_background_tasks WHERE id = ?').get(String(id || ''));
  return row ? mapAgentBackgroundTaskRow(row) : null;
}

export function listAgentBackgroundTasks({ sessionId = null, status = '', limit = 100 } = {}) {
  const conditions = [];
  const params = [];
  if (sessionId !== null && sessionId !== undefined && Number(sessionId) !== 0) {
    conditions.push('session_id = ?');
    params.push(Number(sessionId));
  }
  if (status) { conditions.push('status = ?'); params.push(String(status)); }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return db.prepare(`SELECT * FROM agent_background_tasks ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
    .all(...params, safeLimit).map(mapAgentBackgroundTaskRow);
}

export function updateAgentBackgroundTask(id, patch = {}) {
  const current = getAgentBackgroundTask(id);
  if (!current) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const output = patch.output !== undefined ? String(patch.output || '').slice(-200 * 1024) : current.output;
  const outputBytes = patch.outputBytes !== undefined ? Math.max(0, Number(patch.outputBytes) || 0) : Buffer.byteLength(output, 'utf8');
  const exitCode = patch.exitCode !== undefined ? patch.exitCode : current.exitCode;
  const error = patch.error !== undefined ? String(patch.error || '').slice(0, 2000) : current.error;
  const result = patch.result !== undefined ? JSON.stringify(patch.result || {}) : JSON.stringify(current.result || {});
  const consumed = patch.consumed !== undefined ? Number(!!patch.consumed) : Number(current.consumed);
  const attempt = patch.attempt !== undefined ? Math.max(1, Number(patch.attempt) || 1) : Number(current.attempt) || 1;
  const timestamps = {
    startedAt: patch.startedAt !== undefined ? patch.startedAt : current.startedAt,
    heartbeatAt: patch.heartbeatAt !== undefined ? patch.heartbeatAt : current.heartbeatAt,
    finishedAt: patch.finishedAt !== undefined ? patch.finishedAt : current.finishedAt,
  };
  if (status === 'running' && !timestamps.startedAt) timestamps.startedAt = new Date().toISOString();
  if (['completed', 'failed', 'stopped', 'outcome_unknown'].includes(status) && !timestamps.finishedAt) timestamps.finishedAt = new Date().toISOString();
  db.prepare(`
    UPDATE agent_background_tasks SET status = ?, output = ?, output_bytes = ?, exit_code = ?, error = ?, result_json = ?,
      consumed = ?, attempt = ?, started_at = ?, heartbeat_at = ?, finished_at = ? WHERE id = ?
  `).run(status, output, outputBytes, exitCode, error, result, consumed, attempt,
    timestamps.startedAt, timestamps.heartbeatAt, timestamps.finishedAt, String(id));
  return getAgentBackgroundTask(id);
}

export function markAgentBackgroundTasksUnknown() {
  const rows = db.prepare("SELECT id FROM agent_background_tasks WHERE status IN ('queued', 'running', 'stopping')").all();
  db.prepare("UPDATE agent_background_tasks SET status = 'failed', error = CASE WHEN error = '' THEN '服务进程重启时任务仍在队列中，尚未开始执行；任务参数未持久化，无法安全恢复，请重新发起。' ELSE error END, exit_code = 1, finished_at = datetime('now'), heartbeat_at = datetime('now') WHERE status = 'queued'").run();
  db.prepare("UPDATE agent_background_tasks SET status = 'outcome_unknown', error = CASE WHEN error = '' THEN '服务进程在任务结束前退出；请核对 Docker 实际状态后再决定是否重新执行。' ELSE error END, finished_at = datetime('now'), heartbeat_at = datetime('now') WHERE status IN ('running', 'stopping')").run();
  return rows.map((row) => row.id);
}
export function pruneAgentBackgroundTasks(retentionDays = 7) {
  const days = Math.max(1, Math.min(Number(retentionDays) || 7, 90));
  return db.prepare("DELETE FROM agent_background_tasks WHERE status IN ('completed', 'failed', 'stopped') AND consumed = 1 AND julianday('now') - julianday(finished_at) > ?")
    .run(days).changes;
}

export function clearAgentBackgroundTasks() {
  db.prepare('DELETE FROM agent_background_tasks').run();
}

function mapAgentBackgroundTaskRow(row) {
  return {
    id: row.id,
    sessionId: Number(row.session_id) || 0,
    projectId: row.project_id || null,
    hostId: row.host_id || null,
    taskType: row.task_type,
    label: row.label,
    status: row.status,
    output: row.output || '',
    outputBytes: Number(row.output_bytes) || 0,
    exitCode: row.exit_code == null ? null : Number(row.exit_code),
    error: row.error || '',
    result: safeParse(row.result_json, {}),
    consumed: !!Number(row.consumed),
    attempt: Number(row.attempt) || 1,
    idempotencyKey: row.idempotency_key || null,
    createdAt: row.created_at,
    startedAt: row.started_at,
    heartbeatAt: row.heartbeat_at,
    finishedAt: row.finished_at,
  };
}


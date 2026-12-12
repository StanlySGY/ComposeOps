import { redactSecretValue } from '../../secret-redactor.js';
import { toSessionId } from './ai.js';
import { createHash } from 'node:crypto';
import db from '../connection.js';

export function createAgentPlan(sessionId, userMessage, planJson, projectId = null, containerId = null) {
  const planId = `plan-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  db.prepare(
    'INSERT INTO agent_plans(id, session_id, user_message, plan_json, status, project_id, container_id) VALUES(?, ?, ?, ?, ?, ?, ?)'
  ).run(
    planId,
    toSessionId(sessionId),
    String(redactSecretValue(String(userMessage || ''))),
    JSON.stringify(planJson || {}),
    'pending',
    projectId || null,
    containerId || null
  );
  return planId;
}

export function getAgentPlan(planId) {
  return db.prepare('SELECT * FROM agent_plans WHERE id = ?').get(planId) || null;
}

export function updateAgentPlan(planId, patch = {}) {
  const current = getAgentPlan(planId);
  if (!current) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const resultJson = patch.resultJson !== undefined ? JSON.stringify(redactSecretValue(patch.resultJson)) : current.result_json;
  const executedAt = patch.executedAt !== undefined ? patch.executedAt : current.executed_at;
  // plan_json 也承担待恢复执行的输入载荷；不能在落库时改写它，否则会改变 env/config 等写操作语义。
  // 所有 API 返回计划前统一执行递归脱敏；SQLite 文件本身不提供静态加密，须限制文件与备份访问。
  const planJson = patch.planJson !== undefined ? JSON.stringify(patch.planJson) : current.plan_json;
  const progressStage = patch.progressStage !== undefined ? String(patch.progressStage || '') : current.progress_stage;
  const progressPercent = patch.progressPercent !== undefined ? Number(patch.progressPercent) : current.progress_percent;
  const currentStepIndex = patch.currentStepIndex !== undefined ? Number(patch.currentStepIndex) : current.current_step_index;
  const updatedAt = patch.updatedAt !== undefined ? patch.updatedAt : current.updated_at;
  db.prepare(`
    UPDATE agent_plans
    SET status = ?, result_json = ?, executed_at = ?, plan_json = ?,
        progress_stage = ?, progress_percent = ?, current_step_index = ?, updated_at = ?
    WHERE id = ?
  `).run(status, resultJson, executedAt, planJson, progressStage, progressPercent, currentStepIndex, updatedAt, planId);
  return getAgentPlan(planId);
}

export function listAgentPlans(limit = 30) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 30, 100));
  return db.prepare('SELECT * FROM agent_plans ORDER BY id DESC LIMIT ?').all(safeLimit);
}

function canonicalAgentAuditValue(value) {
  if (Array.isArray(value)) return value.map(canonicalAgentAuditValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalAgentAuditValue(value[key])]));
  }
  return value;
}

function canonicalAgentAuditJson(value) {
  return JSON.stringify(redactSecretValue(canonicalAgentAuditValue(value || {})));
}

export function recordAgentExecution(planId, toolName, params, status = 'pending') {
  const execId = `exec-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  // 参数正文与指纹均基于脱敏视图，避免在审计字段或可离线猜测的哈希中保存秘密。
  const safeParamsJson = canonicalAgentAuditJson(params);
  db.prepare(
    'INSERT INTO agent_executions(id, plan_id, tool_name, parameters, status) VALUES(?, ?, ?, ?, ?)'
  ).run(execId, planId, String(toolName || ''), safeParamsJson, String(status || 'pending'));
  db.prepare('UPDATE agent_executions SET parameters_hash = ? WHERE id = ?')
    .run(createHash('sha256').update(safeParamsJson).digest('hex'), execId);
  return execId;
}

export function updateAgentExecution(execId, { status, result, error, durationMs, confirmedBy, confirmedAt, confirmationStatus, parameters, parametersHash } = {}) {
  const current = db.prepare('SELECT * FROM agent_executions WHERE id = ?').get(execId);
  if (!current) return null;
  const nextStatus = status !== undefined ? String(status) : current.status;
  const nextResult = result !== undefined ? JSON.stringify(redactSecretValue(result)) : current.result;
  const nextError = error !== undefined ? redactSecretValue(String(error)) : current.error;
  const nextDuration = durationMs !== undefined ? Number(durationMs) : current.duration_ms;
  const nextConfirmedBy = confirmedBy !== undefined ? confirmedBy : current.confirmed_by;
  const nextConfirmedAt = confirmedAt !== undefined ? confirmedAt : current.confirmed_at;
  const nextConfirmationStatus = confirmationStatus !== undefined ? String(confirmationStatus) : current.confirmation_status;
  const nextParameters = parameters !== undefined ? canonicalAgentAuditJson(parameters) : current.parameters;
  const nextParametersHash = parametersHash !== undefined
    ? String(parametersHash)
    : parameters !== undefined
      ? createHash('sha256').update(nextParameters).digest('hex')
      : current.parameters_hash;
  db.prepare(`
    UPDATE agent_executions
    SET status = ?, result = ?, error = ?, duration_ms = ?, confirmed_by = ?, confirmed_at = ?,
        confirmation_status = ?, parameters = ?, parameters_hash = ?
    WHERE id = ?
  `).run(nextStatus, nextResult, nextError, nextDuration, nextConfirmedBy, nextConfirmedAt,
    nextConfirmationStatus, nextParameters, nextParametersHash, execId);
  return db.prepare('SELECT * FROM agent_executions WHERE id = ?').get(execId);
}

export function listAgentExecutions(planId, limit = 100) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  if (planId) {
    return db.prepare('SELECT * FROM agent_executions WHERE plan_id = ? ORDER BY id ASC LIMIT ?').all(planId, safeLimit);
  }
  return db.prepare('SELECT * FROM agent_executions ORDER BY id DESC LIMIT ?').all(safeLimit);
}

/** 记录用户对某次执行计划的评分与反馈。 */
export function recordAgentFeedback(planId, rating, feedbackText = '') {
  const current = getAgentPlan(planId);
  if (!current) return null;
  const safeRating = rating == null ? null : Math.max(1, Math.min(Number(rating) || 5, 5));
  db.prepare(`
    UPDATE agent_plans
    SET rating = ?, feedback_text = ?, feedback_at = ?
    WHERE id = ?
  `).run(safeRating, String(redactSecretValue(String(feedbackText || ''))).slice(0, 2000), new Date().toISOString(), planId);
  return getAgentPlan(planId);
}

/** 带反馈的计划列表,供反馈循环 UI 使用。 */
export function listAgentFeedback(limit = 50) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare(`
    SELECT id, user_message AS userMessage, status, rating, feedback_text AS feedbackText,
           feedback_at AS feedbackAt, created_at AS createdAt
    FROM agent_plans
    WHERE feedback_text <> '' OR rating IS NOT NULL
    ORDER BY id DESC LIMIT ?
  `).all(safeLimit);
}

export function addPerformanceBaseline(label, snapshot) {
  const result = db.prepare(
    'INSERT INTO performance_baselines(label, snapshot) VALUES(?, ?)'
  ).run(String(label || ''), JSON.stringify(snapshot || {}));
  return Number(result.lastInsertRowid);
}

export function listPerformanceBaselines(limit = 20) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
  return db.prepare('SELECT * FROM performance_baselines ORDER BY id DESC LIMIT ?').all(safeLimit);
}


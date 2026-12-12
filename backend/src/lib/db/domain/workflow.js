import { safeParse } from './utils.js';
import db from '../connection.js';

export function createWorkflowDefinition({ id, name, description = '', triggerType = 'manual', triggerConfig = {}, nodes = [], enabled = 1 }) {
  const defId = id || `wf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(`
    INSERT INTO workflow_definitions(id, name, description, trigger_type, trigger_config, nodes, enabled)
    VALUES(?, ?, ?, ?, ?, ?, ?)
  `).run(
    defId,
    String(name || ''),
    String(description || ''),
    String(triggerType || 'manual'),
    JSON.stringify(triggerConfig || {}),
    JSON.stringify(nodes || []),
    enabled ? 1 : 0
  );
  return getWorkflowDefinition(defId);
}

export function getWorkflowDefinition(id) {
  const row = db.prepare('SELECT * FROM workflow_definitions WHERE id = ?').get(id);
  return row ? mapWorkflowDefinitionRow(row) : null;
}

export function listWorkflowDefinitions() {
  return db.prepare('SELECT * FROM workflow_definitions ORDER BY created_at DESC').all().map(mapWorkflowDefinitionRow);
}

export function updateWorkflowDefinition(id, patch = {}) {
  const current = getWorkflowDefinition(id);
  if (!current) return null;
  const name = patch.name !== undefined ? String(patch.name) : current.name;
  const description = patch.description !== undefined ? String(patch.description) : current.description;
  const triggerType = patch.triggerType !== undefined ? String(patch.triggerType) : current.triggerType;
  const triggerConfig = patch.triggerConfig !== undefined ? JSON.stringify(patch.triggerConfig) : JSON.stringify(current.triggerConfig);
  const nodes = patch.nodes !== undefined ? JSON.stringify(patch.nodes) : JSON.stringify(current.nodes);
  const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : current.enabled;
  db.prepare(`
    UPDATE workflow_definitions SET name = ?, description = ?, trigger_type = ?, trigger_config = ?, nodes = ?, enabled = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(name, description, triggerType, triggerConfig, nodes, enabled, id);
  return getWorkflowDefinition(id);
}

export function deleteWorkflowDefinition(id) {
  return db.transaction(() => {
    const active = db.prepare(`SELECT COUNT(*) AS count FROM workflow_instances WHERE definition_id = ? AND status IN ('pending', 'running', 'waiting_approval')`).get(id);
    if (Number(active?.count) > 0) {
      throw Object.assign(new Error('此工作流仍有未结束的运行或待审批实例，请先处理或取消这些实例。'), { statusCode: 409, code: 'WORKFLOW_HAS_ACTIVE_INSTANCES' });
    }
    return db.prepare('DELETE FROM workflow_definitions WHERE id = ?').run(id).changes > 0;
  })();
}

export function createWorkflowInstance({ id, definitionId, name = '', status = 'pending', context = {}, idempotencyKey = null, triggerEventId = null }) {
  const instanceId = id || `wfi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const insert = idempotencyKey
    ? db.prepare(`
        INSERT OR IGNORE INTO workflow_instances(id, definition_id, name, status, context, idempotency_key, trigger_event_id)
        VALUES(?, ?, ?, ?, ?, ?, ?)
      `)
    : db.prepare(`
        INSERT INTO workflow_instances(id, definition_id, name, status, context, idempotency_key, trigger_event_id)
        VALUES(?, ?, ?, ?, ?, ?, ?)
      `);
  const inserted = insert.run(instanceId, definitionId, String(name || ''), String(status || 'pending'), JSON.stringify(context || {}), idempotencyKey || null, triggerEventId || null);
  if (idempotencyKey) {
    const row = db.prepare('SELECT id FROM workflow_instances WHERE idempotency_key = ?').get(String(idempotencyKey));
    if (row) return { ...getWorkflowInstance(row.id), replayed: Number(inserted.changes) === 0 };
  }
  return getWorkflowInstance(instanceId);
}

export function getWorkflowInstance(id) {
  const row = db.prepare('SELECT * FROM workflow_instances WHERE id = ?').get(id);
  if (!row) return null;
  const instance = mapWorkflowInstanceRow(row);
  instance.steps = db.prepare('SELECT * FROM workflow_steps WHERE instance_id = ? ORDER BY id').all(id).map(mapWorkflowStepRow);
  return instance;
}

export function markRunningWorkflowInstancesUnknown() {
  const rows = db.prepare("SELECT id FROM workflow_instances WHERE status = 'running'").all();
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(',');
  const mark = db.transaction(() => {
    db.prepare(`UPDATE workflow_steps SET status = 'outcome_unknown', error = '服务进程在步骤结束前退出；请核对实际环境后再决定如何处理。', finished_at = datetime('now') WHERE instance_id IN (${placeholders}) AND status = 'running'`).run(...ids);
    db.prepare(`UPDATE workflow_instances SET status = 'outcome_unknown', result = ?, finished_at = datetime('now'), heartbeat_at = datetime('now') WHERE id IN (${placeholders}) AND status = 'running'`)
      .run(JSON.stringify({ outcomeUnknown: true, reason: 'process_restart' }), ...ids);
  });
  mark();
  return ids;
}

export function touchWorkflowInstance(id, heartbeatAt = new Date().toISOString()) {
  return db.prepare("UPDATE workflow_instances SET heartbeat_at = ? WHERE id = ? AND status = 'running'")
    .run(heartbeatAt, String(id)).changes > 0;
}

export function listWorkflowInstances({ status = '', limit = 50 } = {}) {
  const conditions = [];
  const params = [];
  if (status) { conditions.push('status = ?'); params.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  const rows = db.prepare(`SELECT * FROM workflow_instances ${where} ORDER BY created_at DESC LIMIT ?`).all(...params, safeLimit);
  return rows.map(mapWorkflowInstanceRow);
}
export function updateWorkflowInstance(id, patch = {}) {
  const current = db.prepare('SELECT * FROM workflow_instances WHERE id = ?').get(id);
  if (!current) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const currentNode = patch.currentNode !== undefined ? String(patch.currentNode) : current.current_node;
  const context = patch.context !== undefined ? JSON.stringify(patch.context) : current.context;
  const result = patch.result !== undefined ? JSON.stringify(patch.result) : current.result;
  const startedAt = patch.startedAt !== undefined ? patch.startedAt : current.started_at;
  const finishedAt = patch.finishedAt !== undefined ? patch.finishedAt : current.finished_at;
  const heartbeatAt = patch.heartbeatAt !== undefined ? patch.heartbeatAt : current.heartbeat_at;
  db.prepare(`
    UPDATE workflow_instances SET status = ?, current_node = ?, context = ?, result = ?, started_at = ?, finished_at = ?, heartbeat_at = ?
    WHERE id = ?
  `).run(status, currentNode, context, result, startedAt, finishedAt, heartbeatAt, id);
  return getWorkflowInstance(id);
}

/** 仅当实例仍处于指定状态时更新，避免取消与执行完成互相覆盖。 */
export function updateWorkflowInstanceIfStatus(id, expectedStatuses, patch = {}) {
  const current = db.prepare('SELECT * FROM workflow_instances WHERE id = ?').get(id);
  if (!current) return null;
  const expected = Array.isArray(expectedStatuses) ? expectedStatuses.map(String) : [String(expectedStatuses)];
  if (!expected.includes(String(current.status))) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const currentNode = patch.currentNode !== undefined ? String(patch.currentNode) : current.current_node;
  const context = patch.context !== undefined ? JSON.stringify(patch.context) : current.context;
  const result = patch.result !== undefined ? JSON.stringify(patch.result) : current.result;
  const startedAt = patch.startedAt !== undefined ? patch.startedAt : current.started_at;
  const finishedAt = patch.finishedAt !== undefined ? patch.finishedAt : current.finished_at;
  const heartbeatAt = patch.heartbeatAt !== undefined ? patch.heartbeatAt : current.heartbeat_at;
  const placeholders = expected.map(() => '?').join(',');
  const changed = db.prepare(`
    UPDATE workflow_instances SET status = ?, current_node = ?, context = ?, result = ?, started_at = ?, finished_at = ?, heartbeat_at = ?
    WHERE id = ? AND status IN (${placeholders})
  `).run(status, currentNode, context, result, startedAt, finishedAt, heartbeatAt, id, ...expected).changes;
  return changed ? getWorkflowInstance(id) : null;
}

export function addWorkflowStep({ instanceId, nodeId = '', nodeType = '', status = 'pending', input = {}, output = {}, error = '' }) {
  const result = db.prepare(`
    INSERT INTO workflow_steps(instance_id, node_id, node_type, status, input, output, error)
    VALUES(?, ?, ?, ?, ?, ?, ?)
  `).run(instanceId, String(nodeId || ''), String(nodeType || ''), String(status || 'pending'), JSON.stringify(input || {}), JSON.stringify(output || {}), String(error || ''));
  return Number(result.lastInsertRowid);
}

export function updateWorkflowStep(id, patch = {}) {
  const current = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(Number(id));
  if (!current) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const output = patch.output !== undefined ? JSON.stringify(patch.output) : current.output;
  const error = patch.error !== undefined ? String(patch.error) : current.error;
  const startedAt = patch.startedAt !== undefined ? patch.startedAt : current.started_at;
  const finishedAt = patch.finishedAt !== undefined ? patch.finishedAt : current.finished_at;
  db.prepare(`
    UPDATE workflow_steps SET status = ?, output = ?, error = ?, started_at = ?, finished_at = ?
    WHERE id = ?
  `).run(status, output, error, startedAt, finishedAt, Number(id));
  return db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(Number(id));
}

function mapWorkflowDefinitionRow(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    triggerType: row.trigger_type,
    triggerConfig: safeParse(row.trigger_config, {}),
    nodes: safeParse(row.nodes, []),
    enabled: Number(row.enabled) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapWorkflowInstanceRow(row) {
  return {
    id: row.id,
    definitionId: row.definition_id,
    name: row.name,
    status: row.status,
    currentNode: row.current_node,
    context: safeParse(row.context, {}),
    result: safeParse(row.result, {}),
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    heartbeatAt: row.heartbeat_at || null,
    idempotencyKey: row.idempotency_key || null,
    triggerEventId: row.trigger_event_id || null,
  };
}

function mapWorkflowStepRow(row) {
  return {
    id: Number(row.id),
    instanceId: row.instance_id,
    nodeId: row.node_id,
    nodeType: row.node_type,
    status: row.status,
    input: safeParse(row.input, {}),
    output: safeParse(row.output, {}),
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}


// ===== 会话/Agent 审计数据保留策略 =====

/** AI 历史只有一个保留期限来源；边界时刻保留，早于边界才清理。 */

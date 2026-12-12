import db from '../connection.js';
import { archiveSettledRecords, toNullableNumber } from './utils.js';

export function addAlertEvent({ key, title, detail, priority = 'warning', to = null, logs = '' }) {
  // 同一 key 的未读事件先静默,避免重复刷屏
  db.prepare('UPDATE alert_events SET muted = 1 WHERE key = ? AND read = 0 AND muted = 0').run(key);
  const result = db.prepare(`
    INSERT INTO alert_events(key, title, detail, priority, target, logs)
    VALUES(?, ?, ?, ?, ?, ?)
  `).run(key || '', String(title || ''), String(detail || ''), String(priority || 'warning'), to || null, String(logs || '').slice(0, 20000));
  return db.prepare('SELECT * FROM alert_events WHERE id = ?').get(Number(result.lastInsertRowid));
}

export function listAlertEvents(limit = 50) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare("SELECT * FROM alert_events WHERE NOT EXISTS (SELECT 1 FROM event_dispositions d WHERE d.event_key='legacy-alert-' || alert_events.id AND d.archived_at IS NOT NULL) ORDER BY id DESC LIMIT ?").all(safeLimit);
}

export function updateAlertEvent(id, patch = {}) {
  const current = db.prepare('SELECT * FROM alert_events WHERE id = ?').get(id);
  if (!current) return null;
  const read = patch.read !== undefined ? (patch.read ? 1 : 0) : current.read;
  const muted = patch.muted !== undefined ? (patch.muted ? 1 : 0) : current.muted;
  db.prepare("UPDATE alert_events SET read = ?, muted = ?, updated_at = datetime('now') WHERE id = ?").run(read, muted, id);
  return db.prepare('SELECT * FROM alert_events WHERE id = ?').get(id);
}

export function pruneAlertEvents(days = 7) {
  const safeDays = Math.max(1, Number(days) || 7);
  return archiveSettledRecords('alert_events', 'legacy-alert-', "read=1 AND muted=1", safeDays);
}

/** 守护模式:写入某条告警事件的 AI 诊断结果。 */
export function setAlertEventDiagnosis(id, diagnosis) {
  return db.prepare("UPDATE alert_events SET diagnosis = ?, updated_at = datetime('now') WHERE id = ?")
    .run(String(diagnosis || '').slice(0, 20000), Number(id)).changes > 0;
}



export function addContainerStateEvent({ hostId = 'local', containerId, containerName = '', projectId, projectName = '', action, healthStatus = '', exitCode = null, execDuration = null, timestamp }) {
  const result = db.prepare(`
    INSERT INTO container_state_events(host_id, container_id, container_name, project_id, project_name, action, health_status, exit_code, exec_duration, timestamp)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    hostId,
    String(containerId || ''),
    String(containerName || ''),
    String(projectId || ''),
    String(projectName || ''),
    String(action || ''),
    String(healthStatus || ''),
    toNullableNumber(exitCode),
    toNullableNumber(execDuration),
    Math.floor(toNullableNumber(timestamp) ?? Date.now() / 1000)
  );
  return getContainerStateEvent(Number(result.lastInsertRowid));
}

export function getContainerStateEvent(id) {
  const row = db.prepare('SELECT * FROM container_state_events WHERE id = ?').get(Number(id));
  return row ? mapContainerStateRow(row) : null;
}

export function listContainerStateEvents({ projectId = '', containerId = '', action = '', limit = 200 } = {}) {
  const conditions = [];
  const params = [];
  if (projectId) { conditions.push('project_id = ?'); params.push(projectId); }
  if (containerId) { conditions.push('container_id = ?'); params.push(containerId); }
  if (action) { conditions.push('action = ?'); params.push(action); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 200, 1000));
  const rows = db.prepare(`SELECT * FROM container_state_events ${where} ORDER BY timestamp DESC, id DESC LIMIT ?`).all(...params, safeLimit);
  return rows.map(mapContainerStateRow);
}

/** 取某个时间点(含)之前最近的一条事件,用于推断统计窗口起点的状态。 */
export function getContainerStateEventBefore(containerId, timestamp) {
  const row = db.prepare(
    'SELECT * FROM container_state_events WHERE container_id = ? AND timestamp <= ? ORDER BY timestamp DESC, id DESC LIMIT 1'
  ).get(String(containerId), Math.floor(Number(timestamp)));
  return row ? mapContainerStateRow(row) : null;
}

/** 按窗口批量取事件,按容器分组返回(升序),供可用率计算一次查询完成。 */
export function stateContainerKey(event) { return `${event.hostId || 'local'}:${event.projectId}:${event.containerId}`; }

export function listContainerStateEventsWindow({ projectId = '', since = 0, until = Date.now() / 1000, limit = 5000 } = {}) {
  const conditions = ['timestamp >= ?', 'timestamp <= ?'];
  const params = [Math.floor(Number(since) || 0), Math.floor(Number(until))];
  if (projectId) { conditions.push('project_id = ?'); params.push(projectId); }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 5000, 20000));
  const rows = db.prepare(
    `SELECT * FROM container_state_events WHERE ${conditions.join(' AND ')} ORDER BY container_id, timestamp ASC, id ASC LIMIT ?`
  ).all(...params, safeLimit);
  const grouped = new Map();
  for (const row of rows) {
    const event = mapContainerStateRow(row);
    if (!grouped.has(stateContainerKey(event))) grouped.set(stateContainerKey(event), []);
    grouped.get(stateContainerKey(event)).push(event);
  }
  return { groups: grouped, truncated: rows.length >= safeLimit };
}

/**
 * 每个容器在统计窗口开始之前的最近历史事件与最近状态转换。
 * health_status/create 等事件不改变运行状态,因此状态推断必须单独找最近一次
 * start/stop/die 等状态转换;同时保留最近任意事件用于展示最后活动时间。
 */
export function listContainerStateEventsBeforeWindow({ projectId = '', before = 0, limit = 5000 } = {}) {
  const conditions = ['timestamp < ?'];
  const params = [Math.floor(Number(before) || 0)];
  if (projectId) { conditions.push('project_id = ?'); params.push(projectId); }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 5000, 20000));
  const latestSql = `
    SELECT * FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY host_id, project_id, container_id ORDER BY timestamp DESC, id DESC) AS row_rank
      FROM container_state_events
      WHERE ${conditions.join(' AND ')}
    )
    WHERE row_rank = 1
    ORDER BY container_id
    LIMIT ?
  `;
  const events = db.prepare(latestSql).all(...params, safeLimit).map(mapContainerStateRow);
  const stateActions = ['start', 'unpause', 'restart', 'stop', 'die', 'kill', 'pause', 'destroy'];
  const stateConditions = [...conditions, `action IN (${stateActions.map(() => '?').join(', ')})`];
  const stateEvents = db.prepare(`
    SELECT * FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY host_id, project_id, container_id ORDER BY timestamp DESC, id DESC) AS row_rank
      FROM container_state_events
      WHERE ${stateConditions.join(' AND ')}
    )
    WHERE row_rank = 1
    ORDER BY container_id
    LIMIT ?
  `).all(...params, ...stateActions, safeLimit).map(mapContainerStateRow);
  return {
    events,
    stateEvents,
    truncated: events.length >= safeLimit || stateEvents.length >= safeLimit,
  };
}

/** 窗口内每个容器的最近事件与退出统计,用于列表页的"当前状态"列。 */
export function listContainerStateLatest({ projectId = '', since = 0, limit = 500 } = {}) {
  const conditions = [];
  const params = [];
  if (projectId) { conditions.push('project_id = ?'); params.push(projectId); }
  if (since) { conditions.push('timestamp >= ?'); params.push(Math.floor(Number(since))); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 500, 2000));
  const rows = db.prepare(`
    SELECT * FROM container_state_events
    ${where}
    ORDER BY timestamp DESC, id DESC
    LIMIT ?
  `).all(...params, safeLimit);
  const latest = new Map();
  for (const row of rows) {
    const event = mapContainerStateRow(row);
    if (!latest.has(stateContainerKey(event))) latest.set(stateContainerKey(event), event);
  }
  return latest;
}

export function pruneContainerStateEvents(days = 90) {
  const safeDays = Math.max(1, Number(days) || 90);
  return db.prepare('DELETE FROM container_state_events WHERE timestamp < ?').run(Math.floor(Date.now() / 1000) - safeDays * 86400);
}

function mapContainerStateRow(row) {
  return {
    hostId: row.host_id,
    id: Number(row.id),
    containerId: row.container_id,
    containerName: row.container_name,
    projectId: row.project_id,
    projectName: row.project_name,
    action: row.action,
    healthStatus: row.health_status,
    exitCode: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
    execDuration: row.exec_duration === null || row.exec_duration === undefined ? null : Number(row.exec_duration),
    timestamp: Number(row.timestamp),
    createdAt: row.created_at,
  };
}

// ===== 工作流引擎 =====

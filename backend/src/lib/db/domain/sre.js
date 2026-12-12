import { safeParse, archiveSettledRecords } from './utils.js';
import db from '../connection.js';


const VOLUME_BACKUP_KEEP = 20; // 每个卷最多保留的备份份数,与 compose 备份策略一致
export function addVolumeBackup({ projectId, projectName, volume, file, bytes = 0, host = 'local', archiveDir = null }) {
  const result = db.prepare(
    'INSERT INTO volume_backups(project_id, project_name, volume, file, bytes, host, archive_dir) VALUES(?, ?, ?, ?, ?, ?, ?)'
  ).run(projectId, projectName, volume, file, Number(bytes) || 0, host, archiveDir);
  // 超限清理由服务层负责(pruneVolumeBackups 只查询,删文件与删行必须同处执行)
  return Number(result.lastInsertRowid);
}

export function listVolumeBackups(projectId = '') {
  const rows = projectId
    ? db.prepare('SELECT * FROM volume_backups WHERE project_id = ? ORDER BY id DESC LIMIT 200').all(projectId)
    : db.prepare('SELECT * FROM volume_backups ORDER BY id DESC LIMIT 500').all();
  return rows.map(mapVolumeBackupRow);
}

export function listHostVolumeBackups(hostId) {
  return db.prepare(`SELECT * FROM volume_backups
    WHERE COALESCE(NULLIF(host, ''), 'local') = ?
    ORDER BY id DESC LIMIT 500`).all(hostId).map(mapVolumeBackupRow);
}

function mapVolumeBackupRow(row) {
  return {
    id: Number(row.id),
    projectId: row.project_id,
    projectName: row.project_name,
    volume: row.volume,
    file: row.file,
    bytes: Number(row.bytes) || 0,
    host: row.host,
    verifyStatus: row.verify_status || '',
    verifyFiles: row.verify_files == null ? null : Number(row.verify_files),
    verifyAt: row.verify_at || '',
    createdAt: row.created_at,
  };
}

export function getVolumeBackup(id) {
  const row = db.prepare('SELECT * FROM volume_backups WHERE id = ?').get(Number(id));
  return row ? { ...mapVolumeBackupRow(row), archiveDir: row.archive_dir } : null;
}

/** 记录还原演练结果(status: verified | empty | failed)。 */
export function updateVolumeBackupVerify(id, { status, files = null }) {
  return db.prepare(`
    UPDATE volume_backups
    SET verify_status = ?, verify_files = ?, verify_at = datetime('now')
    WHERE id = ?
  `).run(String(status || ''), files == null ? null : Number(files) || 0, Number(id)).changes > 0;
}

export function deleteVolumeBackupRow(id) {
  return db.prepare('DELETE FROM volume_backups WHERE id = ?').run(Number(id)).changes > 0;
}

/** 同一宿主的(project, volume)只保留最近 N 份,返回被清理的记录(调用方负责删文件)。 */
export function pruneVolumeBackups(projectId, volume, keepOrOptions = VOLUME_BACKUP_KEEP, host = null) {
  const options = keepOrOptions && typeof keepOrOptions === 'object' ? keepOrOptions : {};
  const keep = Number.isInteger(options.keep) && options.keep >= 0
    ? options.keep
    : (Number.isInteger(keepOrOptions) && keepOrOptions >= 0 ? keepOrOptions : VOLUME_BACKUP_KEEP);
  const scopedHost = options.host ?? host;
  const hostClause = scopedHost ? ' AND host = ?' : '';
  const params = scopedHost
    ? [projectId, volume, scopedHost, projectId, volume, scopedHost, keep]
    : [projectId, volume, projectId, volume, keep];
  return db.prepare(`
    SELECT * FROM volume_backups
    WHERE project_id = ? AND volume = ?${hostClause} AND id NOT IN (
      SELECT id FROM volume_backups WHERE project_id = ? AND volume = ?${hostClause} ORDER BY id DESC LIMIT ?
    )
  `).all(...params).map((row) => ({ id: Number(row.id), file: row.file, host: row.host || 'local', archiveDir: row.archive_dir }));
}

// ===== 巡检报告 =====

const INSPECTION_KEEP = 120; // 报告留最近 120 次,容量预测最多回看 30 天,足够

/** 落一条巡检报告,返回行 id。 */
export function addInspection({ source = 'manual', score = 100, grade = 'healthy', findings = [], predictions = [], summary = '', stats = {}, diskUsed = null, diskTotal = null, durationMs = null }) {
  const result = db.prepare(`
    INSERT INTO inspections(source, score, grade, findings_json, predictions_json, summary, stats_json, disk_used, disk_total, duration_ms)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(source || 'manual'),
    Math.max(0, Math.min(Number(score) || 0, 100)),
    String(grade || 'healthy'),
    JSON.stringify(findings || []),
    JSON.stringify(predictions || []),
    String(summary || '').slice(0, 4000),
    JSON.stringify(stats || {}),
    diskUsed == null ? null : Math.round(Number(diskUsed) || 0),
    diskTotal == null ? null : Math.round(Number(diskTotal) || 0),
    durationMs == null ? null : Math.round(Number(durationMs) || 0)
  );
  const id = Number(result.lastInsertRowid);
  // 超限裁剪:同一张表既存报告又存预测样本,不能无限增长。
  db.prepare(`
    DELETE FROM inspections WHERE id NOT IN (SELECT id FROM inspections ORDER BY id DESC LIMIT ?)
  `).run(INSPECTION_KEEP);
  return id;
}

/** 读取一条巡检报告(含解析后的 findings/predictions)。 */
export function getInspection(id) {
  const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(Number(id));
  return row ? mapInspectionRow(row) : null;
}

/** 列出巡检报告,仅返回摘要所需的字段(不含 findings 明细,避免列表接口过重)。 */
export function listInspections(limit = 20) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
  return db.prepare('SELECT * FROM inspections ORDER BY id DESC LIMIT ?').all(safeLimit).map(mapInspectionRow);
}

/** 供容量预测使用的磁盘采样点(按时间正序)。 */
export function listDiskSamples(days = 30, scope = null) {
  const safeDays = Math.max(1, Math.min(Number(days) || 30, 365));
  const cutoff = new Date(Date.now() - safeDays * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  return db.prepare(`
    SELECT created_at AS createdAt, disk_used AS diskUsed, disk_total AS diskTotal
    FROM inspections
    WHERE created_at >= ? AND disk_used IS NOT NULL AND disk_total IS NOT NULL
      AND (? IS NULL OR (json_valid(stats_json) AND
        CASE WHEN json_valid(stats_json) THEN json_extract(stats_json, '$.scope.hostId') END = ? AND
        CASE WHEN json_valid(stats_json) THEN json_extract(stats_json, '$.scope.connectionRevision') END = ? AND
        CASE WHEN json_valid(stats_json) THEN json_extract(stats_json, '$.scope.engineId') END = ? AND
        CASE WHEN json_valid(stats_json) THEN json_extract(stats_json, '$.scope.diskKey') END = ?))
    ORDER BY id ASC
  `).all(cutoff, scope?.hostId ?? null, scope?.hostId ?? null, scope?.connectionRevision ?? null, scope?.engineId ?? null, scope?.diskKey ?? null)
    .map((row) => ({ createdAt: row.createdAt, diskUsed: Number(row.diskUsed) || 0, diskTotal: Number(row.diskTotal) || 0 }));
}

/** 清理超过保留期的巡检报告,返回删除行数。 */
export function pruneInspections(days = 180) {
  const safeDays = Math.max(7, Number(days) || 180);
  return db.prepare("DELETE FROM inspections WHERE julianday('now') - julianday(created_at) > ?").run(safeDays);
}

function mapInspectionRow(row) {
  const parse = (value, fallback) => {
    try { const parsed = JSON.parse(value); return parsed ?? fallback; } catch { return fallback; }
  };
  const stats = parse(row.stats_json, {});
  return {
    id: Number(row.id),
    source: row.source,
    score: stats.assessment?.complete === false ? null : Number(row.score) || 0,
    hostId: stats.scope?.hostId || null,
    hostName: stats.scope?.hostName || null,
    grade: row.grade,
    findings: parse(row.findings_json, []),
    predictions: parse(row.predictions_json, []),
    summary: row.summary,
    stats,
    durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
    createdAt: row.created_at,
  };
}

// ===== 统一资产模型(CMDB) =====

export function upsertAsset({ id, kind, name, displayName = '', hostId = 'local', status = 'unknown', properties = {}, tags = [], owner = '', environment = '', source = 'manual' }) {
  const assetId = id || `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(`
    INSERT INTO assets(id, kind, name, display_name, host_id, status, properties, tags, owner, environment, source, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      kind = excluded.kind,
      name = excluded.name,
      display_name = excluded.display_name,
      host_id = excluded.host_id,
      status = excluded.status,
      properties = excluded.properties,
      tags = excluded.tags,
      owner = excluded.owner,
      environment = excluded.environment,
      source = excluded.source,
      updated_at = excluded.updated_at
  `).run(
    assetId,
    String(kind || 'service'),
    String(name || ''),
    String(displayName || ''),
    String(hostId || 'local'),
    String(status || 'unknown'),
    JSON.stringify(properties || {}),
    JSON.stringify(tags || []),
    String(owner || ''),
    String(environment || ''),
    String(source || 'manual')
  );
  return getAsset(assetId);
}

export function getAsset(id) {
  const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id);
  return row ? mapAssetRow(row) : null;
}

export function listAssets({ kind = '', hostId = '', query = '', limit = 500, offset = 0 } = {}) {
  const conditions = [];
  const params = [];
  if (kind) { conditions.push('kind = ?'); params.push(kind); }
  if (hostId) { conditions.push('host_id = ?'); params.push(hostId); }
  if (query) { conditions.push('(name LIKE ? OR display_name LIKE ? OR owner LIKE ?)'); const like = `%${query}%`; params.push(like, like, like); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 500, 500));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 100000));
  const rows = db.prepare(`SELECT * FROM assets ${where} ORDER BY kind, name LIMIT ? OFFSET ?`).all(...params, safeLimit, safeOffset);
  return rows.map(mapAssetRow);
}

export function deleteAsset(id) {
  return db.prepare('DELETE FROM assets WHERE id = ?').run(id).changes > 0;
}

export function addAssetRelation(sourceId, targetId, relation, properties = {}) {
  db.prepare(`
    INSERT INTO asset_relations(source_id, target_id, relation, properties)
    VALUES(?, ?, ?, ?)
    ON CONFLICT(source_id, target_id, relation) DO UPDATE SET properties = excluded.properties
  `).run(sourceId, targetId, String(relation || 'depends_on'), JSON.stringify(properties || {}));
  return true;
}

export function listAssetRelations({ limit = 500, offset = 0, assetIds = null } = {}) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 500, 500));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 100000));
  const params = [];
  let filter = '';
  if (Array.isArray(assetIds) && assetIds.length) {
    const placeholders = assetIds.map(() => '?').join(',');
    filter = `WHERE r.source_id IN (${placeholders}) AND r.target_id IN (${placeholders})`;
    params.push(...assetIds, ...assetIds);
  }
  return db.prepare(`
    SELECT r.id, r.source_id AS sourceId, r.target_id AS targetId, r.relation, r.properties, r.created_at AS createdAt,
           s.name AS sourceName, s.kind AS sourceKind, t.name AS targetName, t.kind AS targetKind
    FROM asset_relations r
    JOIN assets s ON s.id = r.source_id
    JOIN assets t ON t.id = r.target_id
    ${filter}
    ORDER BY r.id LIMIT ? OFFSET ?
  `).all(...params, safeLimit, safeOffset).map((row) => ({ ...row, properties: safeParse(row.properties, {}) }));
}

export function deleteAssetRelation(id) {
  return db.prepare('DELETE FROM asset_relations WHERE id = ?').run(Number(id)).changes > 0;
}

function mapAssetRow(row) {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    displayName: row.display_name,
    hostId: row.host_id,
    status: row.status,
    properties: safeParse(row.properties, {}),
    tags: safeParse(row.tags, []),
    owner: row.owner,
    environment: row.environment,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ===== 统一事件中心 =====

export function addEventRecord({ eventType = 'alert', source = 'system', title, detail = '', severity = 'info', status = 'open', assetId = null, assetName = '', payload = {} }) {
  const result = db.prepare(`
    INSERT INTO event_records(event_type, source, title, detail, severity, status, asset_id, asset_name, payload)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(eventType || 'alert'),
    String(source || 'system'),
    String(title || ''),
    String(detail || ''),
    String(severity || 'info'),
    String(status || 'open'),
    assetId || null,
    String(assetName || ''),
    JSON.stringify(payload || {})
  );
  return getEventRecord(Number(result.lastInsertRowid));
}

export function getEventRecord(id) {
  const row = db.prepare('SELECT * FROM event_records WHERE id = ?').get(Number(id));
  return row ? mapEventRecordRow(row) : null;
}

export function listEventRecords({ eventType = '', severity = '', status = '', limit = 100 } = {}) {
  const conditions = [];
  const params = [];
  if (eventType) { conditions.push('event_type = ?'); params.push(eventType); }
  if (severity) { conditions.push('severity = ?'); params.push(severity); }
  if (status) { conditions.push('status = ?'); params.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  const rows = db.prepare(`SELECT * FROM event_records ${where} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...params, safeLimit);
  return rows.map(mapEventRecordRow);
}

/** 统一事件视图专用：先过滤旧告警并排除已迁移记录，再限制数量。 */
export function listLegacyEventRecords({ severity = '', status = '', limit = 100 } = {}) {
  // CASE protects historical malformed JSON. Exclude NULL from NOT IN so one
  // unrelated event cannot suppress every legacy alert. SQLite builds the ID
  // set once, rather than scanning all unified events for each candidate alert.
  const legacyId = "json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END, '$.legacyAlertId')";
  const conditions = [`id NOT IN (SELECT ${legacyId} FROM event_records WHERE ${legacyId} IS NOT NULL)`];
  const params = [];
  if (severity) {
    conditions.push("CASE WHEN priority = 'danger' THEN 'danger' WHEN priority = 'info' THEN 'info' ELSE 'warning' END = ?");
    params.push(severity);
  }
  if (status) {
    conditions.push("CASE WHEN read = 0 THEN 'open' WHEN muted = 0 THEN 'acknowledged' ELSE 'resolved' END = ?");
    params.push(status);
  }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  return db.prepare(`SELECT * FROM alert_events WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...params, safeLimit);
}

export function updateEventRecord(id, patch = {}) {
  const current = db.prepare('SELECT * FROM event_records WHERE id = ?').get(Number(id));
  if (!current) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const read = patch.read !== undefined ? (patch.read ? 1 : 0) : current.read;
  db.prepare("UPDATE event_records SET status = ?, read = ?, updated_at = datetime('now') WHERE id = ?").run(status, read, Number(id));
  return getEventRecord(Number(id));
}

export function pruneEventRecords(days = 30) {
  const safeDays = Math.max(1, Number(days) || 30);
  return archiveSettledRecords('event_records', 'event-', "status IN ('resolved','closed','recorded')", safeDays);
}



function mapEventRecordRow(row) {
  return {
    id: Number(row.id),
    eventType: row.event_type,
    source: row.source,
    title: row.title,
    detail: row.detail,
    severity: row.severity,
    status: row.status,
    assetId: row.asset_id,
    assetName: row.asset_name,
    payload: safeParse(row.payload, {}),
    read: Number(row.read) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ===== 容器状态转换历史 =====




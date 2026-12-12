import { redactSecretValue } from '../../secret-redactor.js';
import db from '../connection.js';

export function getProjectPreference(projectId) {
  return db.prepare(
    'SELECT managed, favorite, note, operational_intent AS operationalIntent FROM project_preferences WHERE project_id = ?'
  ).get(projectId) || { managed: 0, favorite: 0, note: '', operationalIntent: 'unknown' };
}

export function getProjectMountEnabled(projectId) {
  return !!db.prepare('SELECT mount_enabled FROM project_preferences WHERE project_id = ?').get(projectId)?.mount_enabled;
}

export function setProjectPreference(projectId, { managed, mountEnabled, favorite, note, operationalIntent }) {
  if (operationalIntent !== undefined && !['unknown', 'running', 'stopped', 'maintenance'].includes(operationalIntent)) throw new Error('无效的项目运行意图');
  const current = getProjectPreference(projectId);
  const currentMountEnabled = getProjectMountEnabled(projectId);
  const nextManaged = typeof managed === 'boolean' ? Number(managed) : current.managed;
  const nextMountEnabled = typeof mountEnabled === 'boolean' ? Number(mountEnabled) : Number(currentMountEnabled);
  const nextFavorite = typeof favorite === 'boolean' ? Number(favorite) : current.favorite;
  const nextIntent = operationalIntent ?? current.operationalIntent;
  const nextNote = typeof note === 'string' ? note.slice(0, 500) : current.note;
  db.prepare(`
    INSERT INTO project_preferences(project_id, managed, mount_enabled, favorite, note, operational_intent, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(project_id) DO UPDATE SET
      managed = excluded.managed,
      mount_enabled = excluded.mount_enabled,
      favorite = excluded.favorite,
      note = excluded.note,
      operational_intent = excluded.operational_intent,
      updated_at = excluded.updated_at
  `).run(projectId, nextManaged, nextMountEnabled, nextFavorite, nextNote, nextIntent);
  return { managed: !!nextManaged, favorite: !!nextFavorite, note: nextNote, operationalIntent: nextIntent };
}

/** Register new projects before their first container exists so failed deployments remain editable. */
export function registerCustomComposeProject({ projectId, hostId, projectName, workingDir, composeFile, owner = 'Personal' }) {
  db.prepare(`
    INSERT INTO custom_compose_projects(project_id, host_id, project_name, working_dir, compose_file, owner)
    VALUES(?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      host_id = excluded.host_id,
      project_name = excluded.project_name,
      working_dir = excluded.working_dir,
      compose_file = excluded.compose_file,
      owner = excluded.owner
  `).run(projectId, hostId, projectName, workingDir, composeFile, owner);
}

export function listCustomComposeProjects(hostId) {
  return db.prepare(`
    SELECT project_id AS projectId, host_id AS hostId, project_name AS projectName,
           working_dir AS workingDir, compose_file AS composeFile, owner,
           created_at AS createdAt
    FROM custom_compose_projects WHERE host_id = ? ORDER BY created_at, project_name
  `).all(hostId);
}

export function deleteCustomComposeProject(projectId) {
  return db.prepare('DELETE FROM custom_compose_projects WHERE project_id = ?').run(projectId).changes > 0;
}

export function setProjectManagement(discoveredProjectIds, managedProjectIds, mountProjectIds = null) {
  const managedSet = new Set(managedProjectIds);
  const mountSet = new Set(mountProjectIds || []);
  const update = db.transaction(() => {
    // 保存的是完整允许列表；先撤销旧授权，避免暂时消失的项目日后自动恢复权限。
    db.prepare("UPDATE project_preferences SET managed = 0, mount_enabled = 0, updated_at = datetime('now') WHERE managed <> 0 OR mount_enabled <> 0").run();
    for (const projectId of discoveredProjectIds.filter((id) => managedSet.has(id))) {
      setProjectPreference(projectId, { managed: true, mountEnabled: mountSet.has(projectId) });
    }
  });
  update();
  return {
    managedProjectIds: discoveredProjectIds.filter((id) => managedSet.has(id)),
    mountProjectIds: discoveredProjectIds.filter((id) => managedSet.has(id) && mountSet.has(id)),
  };
}

export function setProjectMounts(discoveredProjectIds, managedProjectIds, mountProjectIds) {
  return setProjectManagement(discoveredProjectIds, managedProjectIds, mountProjectIds);
}

/** Compose 备份每项目保留份数:maintenance.pruneComposeBackups 与这里共用同一常量,防止两处漂移。 */
export const COMPOSE_BACKUP_KEEP = 20;

export function addComposeBackup(projectId, filePath, content, reason = 'save') {
  // 插入与保留策略必须是同一事务，避免清理失败时留下半完成的备份写入。
  return db.transaction(() => {
    const result = db.prepare(
      'INSERT INTO compose_backups(project_id, file_path, content, reason) VALUES(?, ?, ?, ?)'
    ).run(projectId, filePath, content, reason);
    db.prepare(`
      DELETE FROM compose_backups
      WHERE project_id = ? AND id NOT IN (
        SELECT id FROM compose_backups WHERE project_id = ? ORDER BY id DESC LIMIT ${COMPOSE_BACKUP_KEEP}
      )
    `).run(projectId, projectId);
    return Number(result.lastInsertRowid);
  })();
}

/** 将同一次升级的多个 Compose 文件作为一个备份批次原子写入。 */
export function addComposeBackupBatch(projectId, snapshots, reason = 'save') {
  if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('Compose 备份项目标识无效');
  if (!Array.isArray(snapshots) || !snapshots.length || snapshots.length > COMPOSE_BACKUP_KEEP) {
    throw new Error('Compose 备份批次文件数量无效');
  }
  const filePaths = new Set();
  for (const snapshot of snapshots) {
    if (!snapshot || typeof snapshot.filePath !== 'string' || !snapshot.filePath.trim()
      || typeof snapshot.content !== 'string' || filePaths.has(snapshot.filePath)) {
      throw new Error('Compose 备份批次包含无效或重复文件');
    }
    filePaths.add(snapshot.filePath);
  }
  if (typeof reason !== 'string' || !reason.trim()) throw new Error('Compose 备份原因无效');

  return db.transaction(() => {
    const insert = db.prepare(
      'INSERT INTO compose_backups(project_id, file_path, content, reason) VALUES(?, ?, ?, ?)'
    );
    const ids = snapshots.map((snapshot) => Number(
      insert.run(projectId, snapshot.filePath, snapshot.content, reason).lastInsertRowid
    ));
    db.prepare(`
      DELETE FROM compose_backups
      WHERE project_id = ? AND id NOT IN (
        SELECT id FROM compose_backups WHERE project_id = ? ORDER BY id DESC LIMIT ${COMPOSE_BACKUP_KEEP}
      )
    `).run(projectId, projectId);
    return ids;
  })();
}

export function listComposeBackups(projectId) {
  return db.prepare(`
    SELECT id, project_id AS projectId, file_path AS filePath, reason, created_at AS createdAt,
           length(content) AS size
    FROM compose_backups WHERE project_id = ? ORDER BY id DESC LIMIT ${COMPOSE_BACKUP_KEEP}
  `).all(projectId);
}

export function getComposeBackup(projectId, id) {
  return db.prepare(`
    SELECT id, project_id AS projectId, file_path AS filePath, content, reason,
           created_at AS createdAt
    FROM compose_backups WHERE project_id = ? AND id = ?
  `).get(projectId, id);
}

export function addOperation({ projectId = null, projectName = null, action, status, detail = '' }) {
  const result = db.prepare(`
    INSERT INTO operation_history(project_id, project_name, action, status, detail)
    VALUES(?, ?, ?, ?, ?)
  `).run(projectId, projectName, action, status, String(redactSecretValue(String(detail || ''))).slice(-20000));
  return Number(result.lastInsertRowid);
}

export function pruneOperationHistory(days = 30) {
  const safeDays = Math.max(1, Math.min(Math.floor(Number(days) || 30), 3650));
  return db.prepare(
    "DELETE FROM operation_history WHERE julianday('now') - julianday(created_at) > ?"
  ).run(safeDays);
}

export function listOperations(limit = 100) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  return db.prepare(`
    SELECT id, project_id AS projectId, project_name AS projectName, action, status, detail,
           created_at AS createdAt
    FROM operation_history ORDER BY id DESC LIMIT ?
  `).all(safeLimit);
}

export function listProjectOperations(projectId, limit = 50) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare(`
    SELECT id, project_id AS projectId, project_name AS projectName, action, status, detail,
           created_at AS createdAt
    FROM operation_history WHERE project_id = ? ORDER BY id DESC LIMIT ?
  `).all(projectId, safeLimit);
}


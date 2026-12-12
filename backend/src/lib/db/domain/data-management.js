import { randomUUID } from 'node:crypto';
import db from '../connection.js';
import { listOperations, setProjectPreference } from './projects.js';
import { getSetting, setSetting } from './settings.js';

export function exportUserData() {
  // docker.hosts 必须整键排除(而非脱敏后导出):SSH 密码/私钥/TLS 证书是明文落库的,
  // 脱敏导出再导入会把无凭据条目回灌覆盖真实凭据;导入侧 allowlist 本就不含该键。
  const settings = Object.fromEntries(
    db.prepare("SELECT key, value FROM settings WHERE key NOT IN ('ai.api_key', 'ai.channels', 'ai.search.api_key', 'auth.password_hash', 'notifications.config', 'docker.hosts')").all()
      .map((row) => [row.key, row.value])
  );
  return {
    exportedAt: new Date().toISOString(),
    settings,
    projectGroups: db.prepare('SELECT id, name, pinned FROM project_groups').all(),
    projectPreferences: db.prepare(
      'SELECT project_id AS projectId, managed, mount_enabled AS mountEnabled, favorite, note, operational_intent AS operationalIntent, group_id AS groupId, host_id AS hostId, updated_at AS updatedAt FROM project_preferences'
    ).all(),
    operations: listOperations(500),
    cron: JSON.parse(db.prepare('SELECT payload FROM cron_state WHERE id = 1').get()?.payload || '{"jobs":[],"history":[]}'),
  };
}

export function importUserData(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('导入文件格式无效');
  const allowedSettings = new Set([
    'ai.base_url', 'ai.model', 'ai.system_prompt', 'ui.refresh_interval', 'ui.log_tail',
    'updates.auto_enabled', 'updates.interval_hours',
  ]);
  const transaction = db.transaction(() => {
    const importedGroups = new Map();
    for (const group of Array.isArray(payload.projectGroups) ? payload.projectGroups.slice(0, 1000) : []) {
      const name = typeof group?.name === 'string' ? group.name.trim() : '';
      if (!name || name.length > 40 || [...name].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) || typeof group.id !== 'string') continue;
      const current = db.prepare('SELECT id FROM project_groups WHERE name=? COLLATE NOCASE').get(name);
      const id = current?.id || randomUUID();
      if (!current) db.prepare('INSERT INTO project_groups(id,name,pinned) VALUES(?,?,?)').run(id, name, Number(!!group.pinned));
      importedGroups.set(group.id, id);
    }
    for (const [key, value] of Object.entries(payload.settings || {})) {
      if (allowedSettings.has(key) && typeof value === 'string') setSetting(key, value);
    }
    for (const preference of payload.projectPreferences || []) {
      if (typeof preference?.projectId !== 'string') continue;
      setProjectPreference(preference.projectId, {
        managed: !!preference.managed,
        mountEnabled: !!preference.mountEnabled,
        favorite: !!preference.favorite,
        note: typeof preference.note === 'string' ? preference.note : '',
        ...(['unknown', 'running', 'stopped', 'maintenance'].includes(preference.operationalIntent) ? { operationalIntent: preference.operationalIntent } : {}),
      });
      if (preference.groupId === null || importedGroups.has(preference.groupId)) db.prepare('UPDATE project_preferences SET group_id=? WHERE project_id=?').run(importedGroups.get(preference.groupId) || null, preference.projectId);
      if (typeof preference.hostId === 'string' && preference.hostId.length <= 128) db.prepare('UPDATE project_preferences SET host_id=? WHERE project_id=?').run(preference.hostId, preference.projectId);
    }
  });
  transaction();
  return { ok: true };
}

export function normalizeAiRetentionDays(value = getSetting('retention.ai_days', '90')) {
  const days = Number(value);
  return Number.isFinite(days) && days > 0 ? Math.max(7, Math.min(Math.floor(days), 3650)) : 90;
}

function aiRetentionCutoff(days, now) {
  return new Date(Number(now) - normalizeAiRetentionDays(days) * 86400000).toISOString();
}

export function previewAiData(retentionDays, now = Date.now()) {
  const days = normalizeAiRetentionDays(retentionDays);
  const cutoff = aiRetentionCutoff(days, now);
  const count = (table) => db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown')))`).get(cutoff).count;
  return {
    days, cutoff,
    counts: {
      plans: count('agent_plans'), history: count('ai_history'), usage: count('ai_usage'),
      executions: db.prepare(`SELECT COUNT(*) AS count FROM agent_executions WHERE plan_id IN (SELECT id FROM agent_plans WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown'))))`).get(cutoff).count,
    },
  };
}

/** 全部定时和手动清理共用事务、期限与计数，并持久化最近成功结果。 */
export function pruneAiData(retentionDays, now = Date.now()) {
  const days = normalizeAiRetentionDays(retentionDays);
  const cutoff = aiRetentionCutoff(days, now);
  return db.transaction(() => {
    const executions = db.prepare(`DELETE FROM agent_executions WHERE plan_id IN (SELECT id FROM agent_plans WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown'))))`).run(cutoff).changes;
    const plans = db.prepare(`DELETE FROM agent_plans WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown')))`).run(cutoff).changes;
    const history = db.prepare(`DELETE FROM ai_history WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown')))`).run(cutoff).changes;
    const usage = db.prepare(`DELETE FROM ai_usage WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown')))`).run(cutoff).changes;
    const counts = { plans, executions, history, usage };
    const at = new Date(now).toISOString();
    setSetting('retention.ai_last_pruned_at', at);
    setSetting('retention.ai_last_result', JSON.stringify({ days, cutoff, at, counts }));
    return counts;
  })();
}

export function getAiRetentionStatus() {
  let lastResult = null;
  try { lastResult = JSON.parse(getSetting('retention.ai_last_result', 'null')); } catch { /* 旧记录损坏不影响预览。 */ }
  return { ...previewAiData(), lastResult };
}

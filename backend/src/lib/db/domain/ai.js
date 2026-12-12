import db from '../connection.js';
import { redactSecretValue } from '../../secret-redactor.js';
import { isSensitiveKey } from '../../redaction.js';

/**
 * 会话 id 归一:非数字一律视为匿名会话 0。
 * 路由 schema(numericId)允许字符串 id,客户端传 "abc" 时 Number() 得到 NaN,
 * better-sqlite3 会把 NaN 绑成 NULL,撞上 session_id 的 NOT NULL 约束直接抛库错误,
 * 用户看到的是"NOT NULL constraint failed: agent_plans.session_id"这种无从下手的信息。
 */
export function toSessionId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

export function addAiMessage(role, content, context = null, sessionId = null) {
  const sid = toSessionId(sessionId);
  // 原始消息可用于本轮推理，但历史落库只保存脱敏版本。
  const safeContent = String(redactSecretValue(String(content ?? '')));
  const safeContext = context ? JSON.stringify(redactSecretValue(context)) : null;
  db.prepare(
    'INSERT INTO ai_history(role, content, context, session_id) VALUES(?, ?, ?, ?)'
  ).run(role, safeContent, safeContext, sid);
  // 必须在下面那次 ai_sessions 写入之前取 rowid:会话行是新建时,后续的
  // last_insert_rowid() 会变成 ai_sessions 的 rowid,返回值就不再是消息 id
  // (调用方拿它做历史截断定位,错位会删到别的区间)。
  const messageId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
  if (sid !== 0) {
    db.prepare(`
      INSERT INTO ai_sessions(session_id, updated_at) VALUES(?, datetime('now'))
      ON CONFLICT(session_id) DO UPDATE SET updated_at = datetime('now')
    `).run(sid);
  }
  return messageId;
}

function normalizeTokenCount(value) {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : null;
}

/** 记录一次 LLM 调用的 token 用量;无有效 usage 时不写空行。 */
export function recordAiUsage({ sessionId = 0, model = 'unknown', usage = {} } = {}) {
  if (!usage || typeof usage !== 'object') return null;
  const promptTokens = normalizeTokenCount(usage.prompt_tokens);
  const completionTokens = normalizeTokenCount(usage.completion_tokens);
  const reportedTotal = normalizeTokenCount(usage.total_tokens);
  if (promptTokens === null && completionTokens === null && reportedTotal === null) return null;

  const prompt = promptTokens ?? 0;
  const completion = completionTokens ?? 0;
  const total = reportedTotal ?? prompt + completion;
  const result = db.prepare(`
    INSERT INTO ai_usage(session_id, model, prompt_tokens, completion_tokens, total_tokens)
    VALUES(?, ?, ?, ?, ?)
  `).run(
    toSessionId(sessionId),
    String(model || 'unknown').trim().slice(0, 200) || 'unknown',
    prompt,
    completion,
    total,
  );
  return Number(result.lastInsertRowid);
}

/**
 * 汇总 Agent LLM 用量,只返回统计值,不暴露会话内容或 session id。
 * days 是滚动窗口,同时提供模型与自然日维度,供历史页和后续评测/成本统计复用。
 */
export function getAiUsageSummary(days = 30) {
  const safeDays = Math.max(1, Math.min(Math.floor(Number(days) || 30), 365));
  const modifier = `-${safeDays} days`;
  const totals = db.prepare(`
    SELECT
      COUNT(*) AS calls,
      COUNT(DISTINCT CASE WHEN session_id > 0 THEN session_id END) AS sessions,
      COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
      COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens
    FROM ai_usage
    WHERE datetime(created_at) >= datetime('now', ?)
  `).get(modifier);
  const byModel = db.prepare(`
    SELECT
      model,
      COUNT(*) AS calls,
      COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
      COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens
    FROM ai_usage
    WHERE datetime(created_at) >= datetime('now', ?)
    GROUP BY model
    ORDER BY total_tokens DESC, model ASC
    LIMIT 50
  `).all(modifier);
  const daily = db.prepare(`
    SELECT
      date(created_at) AS day,
      COUNT(*) AS calls,
      COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
      COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens
    FROM ai_usage
    WHERE datetime(created_at) >= datetime('now', ?)
    GROUP BY date(created_at)
    ORDER BY day ASC
  `).all(modifier);

  const numbers = (row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [
    key,
    ['model', 'day'].includes(key) ? value : Number(value) || 0,
  ]));
  return {
    days: safeDays,
    totals: numbers(totals),
    byModel: byModel.map(numbers),
    daily: daily.map(numbers),
  };
}

export function getAiHistory(limit = 50, sessionId = null, beforeId = null) {
  const hasBeforeId = Number.isSafeInteger(Number(beforeId)) && Number(beforeId) > 0;
  if (sessionId != null) {
    if (hasBeforeId) {
      return db.prepare(
        'SELECT id, role, content, context, session_id AS sessionId, created_at FROM ai_history WHERE session_id = ? AND id < ? ORDER BY id DESC LIMIT ?'
      ).all(sessionId, Number(beforeId), limit).reverse();
    }
    return db.prepare(
      'SELECT id, role, content, context, session_id AS sessionId, created_at FROM ai_history WHERE session_id = ? ORDER BY id DESC LIMIT ?'
    ).all(sessionId, limit).reverse();
  }
  if (hasBeforeId) {
    return db.prepare(
      'SELECT id, role, content, context, session_id AS sessionId, created_at FROM ai_history WHERE id < ? ORDER BY id DESC LIMIT ?'
    ).all(Number(beforeId), limit).reverse();
  }
  return db.prepare(
    'SELECT id, role, content, context, session_id AS sessionId, created_at FROM ai_history ORDER BY id DESC LIMIT ?'
  ).all(limit).reverse();
}

export function listAiSessions(limit = 30, kind = '') {
  const sessions = db.prepare(`
    SELECT h.session_id AS sessionId,
           COALESCE(s.title, '') AS sessionTitle,
           MAX(h.created_at) AS createdAt,
           (SELECT content FROM ai_history h2 WHERE h2.session_id = h.session_id AND h2.role = 'user' ORDER BY h2.id ASC LIMIT 1) AS firstUserMessage,
           COUNT(*) AS messageCount
    FROM ai_history h
    LEFT JOIN ai_sessions s ON s.session_id = h.session_id
    WHERE h.session_id <> 0
      AND (s.archived_at IS NULL OR s.session_id IS NULL)
      AND (? = '' OR EXISTS (
        SELECT 1 FROM ai_history hk
        WHERE hk.session_id = h.session_id AND hk.context LIKE ?
      ))
    GROUP BY h.session_id
    ORDER BY MAX(id) DESC
    LIMIT ?
  `).all(
    String(kind || '') === 'agent' ? 'agent' : '',
    String(kind || '') === 'agent' ? '%"agent":true%' : '',
    Math.max(1, Math.min(Number(limit) || 30, 100)),
  );
  return sessions.map((session) => ({
    ...session,
    title: String(session.sessionTitle || session.firstUserMessage || '').replace(/\s+/g, ' ').slice(0, 80),
  }));
}

/** 创建一个新的聊天会话 ID。空会话不写入历史,首次发送消息后才会出现在列表。 */
/** 会话压缩分界:分界 id 之前的历史只用于渲染,不再发给模型。 */
export function getAiSessionCompaction(sessionId) {
  const row = db.prepare('SELECT compacted_before_id AS boundary FROM ai_sessions WHERE session_id = ?').get(Number(sessionId));
  return row ? Number(row.boundary || 0) : 0;
}

export function setAiSessionCompaction(sessionId, boundaryId) {
  db.prepare('UPDATE ai_sessions SET compacted_before_id = ? WHERE session_id = ?').run(Number(boundaryId) || 0, Number(sessionId));
}

/** 会话压缩摘要:分界前历史的交接文档,由引擎注入 system 供模型参考。 */
export function getAiSessionSummary(sessionId) {
  const row = db.prepare('SELECT compact_summary AS summary FROM ai_sessions WHERE session_id = ?').get(Number(sessionId));
  return row ? String(row.summary || '') : '';
}

export function setAiSessionSummary(sessionId, summary) {
  db.prepare('UPDATE ai_sessions SET compact_summary = ? WHERE session_id = ?').run(String(summary || '').slice(0, 20000), Number(sessionId));
}

/** Get the fact archive for a session (JSON array of previous compaction facts). */
export function getAiSessionFactArchive(sessionId) {
  const row = db.prepare('SELECT fact_archive FROM ai_sessions WHERE session_id = ?').get(Number(sessionId));
  if (!row || !row.fact_archive) return [];
  try { return JSON.parse(row.fact_archive); } catch { return []; }
}

/** Append facts to the archive and update compact_history. */
export function appendAiSessionFacts(sessionId, facts, summaryText) {
  const id = Number(sessionId);
  const existing = getAiSessionFactArchive(id);
  // Keep at most 20 fact entries to bound storage
  const updated = [...existing, { ts: new Date().toISOString(), facts }].slice(-20);
  // Also maintain compact_history as a JSON array of summaries
  const row = db.prepare('SELECT compact_history FROM ai_sessions WHERE session_id = ?').get(id);
  let history = [];
  try { history = row && row.compact_history ? JSON.parse(row.compact_history) : []; } catch { /* */ }
  history.push({ ts: new Date().toISOString(), summary: String(summaryText || '').slice(0, 2000) });
  history = history.slice(-10); // keep at most 10 summary snapshots
  db.prepare('UPDATE ai_sessions SET fact_archive = ?, compact_history = ? WHERE session_id = ?')
    .run(JSON.stringify(updated), JSON.stringify(history), id);
}

/** Fork a session: create a new session inheriting summary+facts but not message rows. */
export function forkAiSession(sessionId, forkPointId = null) {
  const sourceId = Number(sessionId);
  const source = db.prepare('SELECT * FROM ai_sessions WHERE session_id = ?').get(sourceId);
  if (!source) throw Object.assign(new Error('源会话不存在'), { statusCode: 404 });

  let newSessionId = Date.now();
  while (db.prepare('SELECT 1 FROM ai_sessions WHERE session_id = ? UNION ALL SELECT 1 FROM ai_history WHERE session_id = ? LIMIT 1').get(newSessionId, newSessionId)) newSessionId += 1;

  const forkPoint = forkPointId ? Number(forkPointId) : null;
  db.prepare(`
    INSERT INTO ai_sessions(session_id, title, compact_summary, compacted_before_id, fact_archive, compact_history, parent_session_id, fork_point_id)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    newSessionId,
    (source.title || '') + ' (Fork)',
    source.compact_summary || '',
    forkPoint || source.compacted_before_id || 0,
    source.fact_archive || null,
    source.compact_history || null,
    sourceId,
    forkPoint
  );
  return { sessionId: newSessionId, parentSessionId: sourceId, forkPointId: forkPoint };
}

/** Get fork lineage for a session. */
export function getAiSessionForkInfo(sessionId) {
  const row = db.prepare('SELECT parent_session_id AS parentId, fork_point_id AS forkPointId FROM ai_sessions WHERE session_id = ?').get(Number(sessionId));
  if (!row || !row.parentId) return null;
  return { parentSessionId: row.parentId, forkPointId: row.forkPointId };
}

/** 读取发给模型的活跃区历史(分界点之后);渲染层请继续用 getAiHistory 取全量。 */
export function getAiActiveHistory(limit = 50, sessionId = null) {
  const boundary = sessionId != null ? getAiSessionCompaction(sessionId) : 0;
  if (sessionId != null) {
    return db.prepare(
      'SELECT id, role, content, context, session_id AS sessionId, created_at FROM ai_history WHERE session_id = ? AND id > ? ORDER BY id DESC LIMIT ?'
    ).all(sessionId, boundary, limit).reverse();
  }
  return getAiHistory(limit);
}

/** 统计会话活跃区(分界点之后)的消息数,供自动压缩阈值判断,避免拉全量内容。 */
export function getAiActiveMessageCount(sessionId) {
  if (sessionId == null) return 0;
  const boundary = getAiSessionCompaction(sessionId);
  return db.prepare(
    'SELECT COUNT(*) AS count FROM ai_history WHERE session_id = ? AND id > ?'
  ).get(Number(sessionId), boundary)?.count || 0;
}

export function createAiSession() {
  let sessionId = Date.now();
  while (db.prepare('SELECT 1 FROM ai_sessions WHERE session_id = ? UNION ALL SELECT 1 FROM ai_history WHERE session_id = ? LIMIT 1').get(sessionId, sessionId)) sessionId += 1;
  db.prepare('INSERT INTO ai_sessions(session_id) VALUES(?)').run(sessionId);
  return sessionId;
}

export function renameAiSession(sessionId, title) {
  const id = Number(sessionId);
  const value = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('会话 ID 无效'), { statusCode: 400 });
  if (!value) throw Object.assign(new Error('会话名称不能为空'), { statusCode: 400 });
  const result = db.prepare(`
    INSERT INTO ai_sessions(session_id, title, updated_at) VALUES(?, ?, datetime('now'))
    ON CONFLICT(session_id) DO UPDATE SET title = excluded.title, updated_at = datetime('now')
  `).run(id, value);
  return result.changes > 0;
}

function assertNoRunningChat(sessionIds = null) {
  const active = db.prepare("SELECT session_id FROM agent_runs WHERE status IN ('running','waiting_approval','stopping')").all();
  if (active.some(row => !sessionIds || sessionIds.includes(row.session_id))) throw Object.assign(new Error('会话仍有持久任务运行，请先停止并等待任务结束'), { statusCode: 409 });
}

export function clearAiSession(sessionId) {
  assertNoRunningChat([Number(sessionId)]);
  // Soft delete: archive the session metadata, but clean up messages and usage
  db.prepare("UPDATE ai_sessions SET archived_at = datetime('now') WHERE session_id = ? AND archived_at IS NULL").run(sessionId);
  db.prepare('DELETE FROM ai_history WHERE session_id = ?').run(sessionId);
  db.prepare('DELETE FROM ai_usage WHERE session_id = ?').run(toSessionId(sessionId));
}

/** Permanently delete an archived session and all its data. Admin-only operation. */
export function purgeAiSession(sessionId) {
  assertNoRunningChat([Number(sessionId)]);
  db.prepare('DELETE FROM ai_history WHERE session_id = ?').run(sessionId);
  db.prepare('DELETE FROM ai_usage WHERE session_id = ?').run(toSessionId(sessionId));
  db.prepare('DELETE FROM ai_sessions WHERE session_id = ?').run(sessionId);
}

/** List archived (soft-deleted) sessions. */
export function listArchivedAiSessions(limit = 50) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare(`
    SELECT s.session_id AS sessionId, s.title, s.archived_at AS archivedAt,
           (SELECT COUNT(*) FROM ai_history h WHERE h.session_id = s.session_id) AS messageCount
    FROM ai_sessions s
    WHERE s.archived_at IS NOT NULL
    ORDER BY s.archived_at DESC
    LIMIT ?
  `).all(safeLimit);
}

/** Restore a soft-deleted session. */
export function restoreAiSession(sessionId) {
  return db.prepare("UPDATE ai_sessions SET archived_at = NULL WHERE session_id = ? AND archived_at IS NOT NULL").run(Number(sessionId)).changes > 0;
}

export function clearAiSessions(sessionIds = []) {
  const ids = [...new Set(sessionIds.map((value) => Number(value)).filter((value) => Number.isSafeInteger(value) && value > 0))];
  if (!ids.length) return 0;
  assertNoRunningChat(ids);
  const archive = db.transaction((values) => {
    const archiveSession = db.prepare("UPDATE ai_sessions SET archived_at = datetime('now') WHERE session_id = ? AND archived_at IS NULL");
    const deleteHistory = db.prepare('DELETE FROM ai_history WHERE session_id = ?');
    const deleteUsage = db.prepare('DELETE FROM ai_usage WHERE session_id = ?');
    let archived = 0;
    for (const id of values) {
      if (archiveSession.run(id).changes) archived += 1;
      deleteHistory.run(id);
      deleteUsage.run(toSessionId(id));
    }
    return archived;
  });
  return archive(ids);
}

/** 删除某会话中 id >= fromMessageId 的全部消息 —— 用于"编辑并重发"时让持久化历史与前端保持一致。 */
export function truncateAiHistoryFrom(sessionId, fromMessageId) {
  assertNoRunningChat([Number(sessionId)]);
  const id = Number(sessionId);
  const fromId = Number(fromMessageId);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(fromId) || fromId <= 0) return 0;
  return db.prepare('DELETE FROM ai_history WHERE session_id = ? AND id >= ?').run(id, fromId).changes;
}

export function clearAiHistory() {
  assertNoRunningChat();
  db.prepare('DELETE FROM ai_history').run();
  db.prepare('DELETE FROM ai_usage').run();
  db.prepare('DELETE FROM ai_sessions').run();
}

/**
 * 读取长期记忆(OneSSH 式加权召回):
 * 先按 updated_at 取 4 倍候选,再在 JS 里按
 *   score = importance × veracityWeight × (0.7 + 0.3 × recency)
 * 排序,recency 为 72h 半衰期(基于 updated_at,重存即续命);
 * veracity 权重 stated=1.0 > unknown=0.8 > inferred=0.7 > tool=0.5。
 * 老而重要的记忆不再被纯时间排序挤掉。
 */
const VERACITY_WEIGHT = { stated: 1.0, unknown: 0.8, inferred: 0.7, tool: 0.5 };
const RECALL_HALF_LIFE_HOURS = 72;
const AI_MEMORY_SELECT = `SELECT id, scope, scope_id AS scopeId, memory_key AS memoryKey, value, source, confidence,
  importance, veracity, last_recalled_at AS lastRecalledAt, recall_count AS recallCount,
  event_type AS eventType, occurred_at AS occurredAt, related_keys AS relatedKeys,
  created_at AS createdAt, updated_at AS updatedAt FROM ai_memories`;

function aiMemoryTimestamp(value) {
  const text = String(value || '').trim();
  // SQLite datetime('now') is UTC; an offset-free JS Date would use the host TZ.
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(text)
    ? text.replace(' ', 'T') + 'Z' : text;
  const stamp = Date.parse(normalized);
  return Number.isFinite(stamp) ? stamp : null;
}

function rankAiMemory(row, now = Date.now()) {
  const stamp = aiMemoryTimestamp(row.updatedAt) ?? aiMemoryTimestamp(row.createdAt) ?? now;
  const ageHours = Math.max(0, (now - stamp) / 3600000);
  const recency = Math.exp((-Math.LN2 * ageHours) / RECALL_HALF_LIFE_HOURS);
  const weight = VERACITY_WEIGHT[row.veracity] ?? 0.8;
  return { ...row, score: Number((Number(row.importance ?? 0.5) * weight * (0.7 + 0.3 * recency)).toFixed(4)) };
}

export function listAiMemories(limit = 100, query = '', database = db) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 200));
  const text = String(query || '').trim();
  const candidateLimit = Math.min(Math.max(safeLimit * 4, 50), 400);
  const where = text ? `WHERE memory_key LIKE ? ESCAPE '\\' OR value LIKE ? ESCAPE '\\'` : '';
  const like = text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : '';
  const rows = database.prepare(`${AI_MEMORY_SELECT} ${where}
    ORDER BY updated_at DESC, id DESC LIMIT ?
  `).all(...(text ? [like, like, candidateLimit] : [candidateLimit]));
  const now = Date.now();
  return rows
    .map((row) => rankAiMemory(row, now))
    .sort((a, b) => b.score - a.score || b.recallCount - a.recallCount || (aiMemoryTimestamp(b.updatedAt) ?? 0) - (aiMemoryTimestamp(a.updatedAt) ?? 0))
    .slice(0, safeLimit);
}

/** 召回即计数:recall_count+1、last_recalled_at=now,作为衰减与排序的输入。 */
export function recordAiMemoryRecall(ids = [], database = db) {
  const clean = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((value) => Number.isSafeInteger(value) && value > 0))];
  if (!clean.length) return 0;
  const touch = database.transaction((list) => {
    const stmt = database.prepare(`UPDATE ai_memories SET recall_count = recall_count + 1, last_recalled_at = datetime('now') WHERE id = ?`);
    let touched = 0;
    for (const id of list) touched += stmt.run(id).changes;
    return touched;
  });
  return touch(clean);
}

/**
 * memory_sleep 记忆维护(借鉴 OneSSH engine.Sleep,纯确定性,无 LLM):
 *  1) 去重:同 value(同银行)保留重要度最高/最早一条,合并 recall_count;
 *  2) 衰减:内容更新与最近召回均早于 decayDays 的记忆 importance×0.9(地板 0.05);
 *  3) 清理:创建与更新均超 pruneDays、importance≤0.1 且从未被召回的记忆删除。
 */
export function sleepAiMemories({ decayDays = 30, pruneDays = 90, decayFactor = 0.9, importanceFloor = 0.05, database = db } = {}) {
  const report = { deduped: 0, decayed: 0, pruned: 0 };
  const sqliteDate = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  const sleep = database.transaction(() => {
    const rows = database.prepare('SELECT id, scope, scope_id, value, importance, recall_count, last_recalled_at, created_at, updated_at FROM ai_memories ORDER BY id ASC').all();
    const groups = new Map();
    for (const row of rows) {
      const groupKey = JSON.stringify([row.scope, row.scope_id, row.value]);
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push(row);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const keeper = group.reduce((best, item) => (Number(item.importance) > Number(best.importance) ? item : best), group[0]);
      const totalRecalls = group.reduce((sum, item) => sum + Number(item.recall_count || 0), 0);
      const maxImportance = Math.max(...group.map((item) => Number(item.importance || 0)));
      const dates = field => group.map(item => item[field]).filter(Boolean)
        .sort((a, b) => (aiMemoryTimestamp(a) ?? 0) - (aiMemoryTimestamp(b) ?? 0));
      // Maintenance is not a new user fact or recall. Preserve the group's real
      // history, including a recent recall belonging to a lower-ranked duplicate.
      database.prepare('UPDATE ai_memories SET importance = ?, recall_count = ?, last_recalled_at = ?, created_at = ?, updated_at = ? WHERE id = ?')
        .run(maxImportance, totalRecalls, dates('last_recalled_at').at(-1) ?? null,
          dates('created_at')[0], dates('updated_at').at(-1), keeper.id);
      const drop = database.prepare('DELETE FROM ai_memories WHERE id = ?');
      for (const item of group) if (item.id !== keeper.id) report.deduped += drop.run(item.id).changes;
    }
    const decayCutoff = sqliteDate(Date.now() - (Number(decayDays) || 30) * 86400000);
    report.decayed = database.prepare(
      `UPDATE ai_memories SET importance = MAX(?, importance * ?) WHERE importance > ?
       AND julianday(updated_at) < julianday(?)
       AND (last_recalled_at IS NULL OR julianday(last_recalled_at) < julianday(?))`
    ).run(importanceFloor, decayFactor, importanceFloor, decayCutoff, decayCutoff).changes;
    const pruneCutoff = sqliteDate(Date.now() - (Number(pruneDays) || 90) * 86400000);
    report.pruned = database.prepare(
      `DELETE FROM ai_memories WHERE importance <= 0.1 AND recall_count = 0
       AND julianday(created_at) < julianday(?) AND julianday(updated_at) < julianday(?)`
    ).run(pruneCutoff, pruneCutoff).changes;
  });
  sleep();
  return report;
}

const VERACITY_ENUM = ['stated', 'inferred', 'tool', 'unknown'];

export function upsertAiMemory(memoryKey, value, source = 'conversation', confidence = 'medium', { importance, veracity, eventType, occurredAt, relatedKeys } = {}) {
  const rawKey = String(memoryKey || '').trim().slice(0, 160);
  if (isSensitiveKey(rawKey) || String(redactSecretValue(rawKey)) !== rawKey) {
    throw Object.assign(new Error('长期记忆不能使用密钥字段名或包含已知密钥值的 key'), { statusCode: 400 });
  }
  const key = rawKey;
  const content = String(redactSecretValue(String(value || '').trim())).slice(0, 4000);
  if (!key || !content || content === '[REDACTED]') {
    throw Object.assign(new Error('记忆 key 和非敏感内容不能为空'), { statusCode: 400 });
  }
  const importanceValue = Number.isFinite(Number(importance))
    ? Math.min(Math.max(Number(importance), 0), 1)
    : 0.5;
  const veracityValue = VERACITY_ENUM.includes(String(veracity || '')) ? String(veracity) : 'stated';
  const eventTypeValue = ['semantic', 'episodic', 'procedural'].includes(String(eventType || '')) ? String(eventType) : 'semantic';
  const occurredAtValue = occurredAt ? String(occurredAt).slice(0, 32) : null;
  const relatedKeysValue = relatedKeys ? JSON.stringify(Array.isArray(relatedKeys) ? relatedKeys.slice(0, 20) : [String(relatedKeys)]).slice(0, 2000) : null;
  db.prepare(`
    INSERT INTO ai_memories(scope, scope_id, memory_key, value, source, confidence, importance, veracity, event_type, occurred_at, related_keys, updated_at)
    VALUES('global', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(scope, scope_id, memory_key) DO UPDATE SET
      value = excluded.value, source = excluded.source, confidence = excluded.confidence,
      importance = MAX(ai_memories.importance, excluded.importance),
      veracity = excluded.veracity, event_type = excluded.event_type,
      occurred_at = COALESCE(excluded.occurred_at, ai_memories.occurred_at),
      related_keys = COALESCE(excluded.related_keys, ai_memories.related_keys),
      updated_at = datetime('now')
  `).run(
    key,
    content,
    String(source || 'conversation').slice(0, 64),
    String(confidence || 'medium').slice(0, 32),
    importanceValue,
    veracityValue,
    eventTypeValue,
    occurredAtValue,
    relatedKeysValue,
  );
  const saved = db.prepare(`${AI_MEMORY_SELECT} WHERE scope = 'global' AND scope_id = '' AND memory_key = ?`).get(key);
  return saved ? rankAiMemory(saved) : null;
}

export function deleteAiMemory(memoryKey) {
  return db.prepare('DELETE FROM ai_memories WHERE memory_key = ?').run(String(memoryKey || '').trim()).changes > 0;
}

/** List episodic memories (event-type filtered, time-ordered). */
export function listEpisodicMemories(limit = 50, eventType = null) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  let where = '';
  const params = [];
  if (eventType) {
    where = 'WHERE event_type = ?';
    params.push(String(eventType).slice(0, 32));
  }
  params.push(safeLimit);
  const rows = db.prepare(`${AI_MEMORY_SELECT} ${where} ORDER BY COALESCE(occurred_at, created_at) DESC LIMIT ?`).all(...params);
  return rows.map(row => ({
    ...row,
    relatedKeys: row.relatedKeys ? (() => { try { return JSON.parse(row.relatedKeys); } catch { return []; } })() : [],
  }));
}

/** 创建 Agent 执行计划,返回 planId。 */

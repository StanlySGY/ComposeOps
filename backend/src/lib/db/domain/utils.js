import db from '../connection.js';
// lib/db/domain/utils.js — Shared utilities for domain modules.

/**
 * Safe JSON parse with fallback.
 * @param {string} value - JSON string to parse
 * @param {*} fallback - Value to return if parsing fails
 * @returns {*} Parsed value or fallback
 */
export function safeParse(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}
/**
 * Archive settled event records using disposition tracking.
 * @param {string} table - Table name (fixed by callers, no user input)
 * @param {string} prefix - Key prefix for disposition records
 * @param {string} settled - SQL condition for settled records
 * @param {number} days - Retention days
 */
export function archiveSettledRecords(table, prefix, settled, days) {
  // Callers above fix table and predicates; no user-provided SQL identifiers.
  return db.transaction(() => {
    const rows=db.prepare(`SELECT id FROM ${table} WHERE ${settled} AND julianday('now')-julianday(created_at)>? AND NOT EXISTS (SELECT 1 FROM event_dispositions d WHERE d.event_key=? || ${table}.id AND (d.archived_at IS NOT NULL OR d.status IN ('open','acknowledged')))` ).all(days,prefix);
    for(const row of rows) {
      const key=prefix+row.id;
      db.prepare("INSERT INTO event_dispositions(event_key,archived_at) VALUES(?,datetime('now')) ON CONFLICT(event_key) DO UPDATE SET archived_at=excluded.archived_at").run(key);
      db.prepare("INSERT INTO event_disposition_history(event_key,action,actor,detail) VALUES(?,'archived','retention',?)").run(key,JSON.stringify({retained:true,days}));
    }
    return {changes:rows.length};
  })();
}

/**
 * Convert value to nullable number (null for null/undefined/empty/non-finite).
 */
export function toNullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

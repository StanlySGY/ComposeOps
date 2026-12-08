import { DateTime } from 'luxon';

/** 解析单个 cron 字段 → 匹配函数(纯函数,便于单测)。 */
export function parseField(value, min, max) {
  if (value === '*' || value.trim() === '') return () => true;
  const matchers = [];
  for (const part of String(value).split(',')) {
    const trimmed = part.trim();
    if (!/^(?:\*|\d+(?:-\d+)?)(?:\/[1-9]\d*)?$/.test(trimmed)) throw new Error(`无效的 cron 字段 "${trimmed}"`);
    if (trimmed === '*') { matchers.push(() => true); continue; }
    const stepMatch = /^(.+?)\/(\d+)$/.exec(trimmed);
    let range = trimmed;
    let step = 1;
    if (stepMatch) { range = stepMatch[1]; step = Number(stepMatch[2]); }
    let lo = min;
    let hi = max;
    if (range !== '*') {
      const [a, b] = range.split('-');
      lo = Number(a);
      hi = b !== undefined ? Number(b) : lo;
    }
    if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || !Number.isSafeInteger(step) || lo < min || hi > max || lo > hi || step < 1) {
      throw new Error(`无效的 cron 字段 "${trimmed}"`);
    }
    matchers.push((value) => value >= lo && value <= hi && (value - lo) % step === 0);
  }
  return (value) => matchers.some((match) => match(value));
}

/** 校验并解析 5 段 cron 表达式 → { minute, hour, day, month, weekday }(纯函数)。 */
export function parseCron(expr = '') {
  const parts = String(expr).trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('cron 表达式需要 5 段(分 时 日 月 周)');
  return {
    minute: parseField(parts[0], 0, 59),
    hour: parseField(parts[1], 0, 23),
    day: parseField(parts[2], 1, 31),
    month: parseField(parts[3], 1, 12),
    weekday: parseField(parts[4], 0, 7),
  };
}

/** 校验 cron 表达式,合法返回 true,否则抛错(纯函数)。 */
export function validateCron(expr) {
  try {
    parseCron(expr);
    return true;
  } catch (error) {
    error.statusCode = 400;
    throw error;
  }
}

export const defaultTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export function validateTimezone(timezone = defaultTimezone()) {
  try {
    if (typeof timezone !== 'string' || !timezone || timezone.length > 100) throw new Error();
    return new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone;
  } catch { throw Object.assign(new Error('无效的 IANA 时区，请使用 Asia/Shanghai 等时区名称'), { statusCode: 400 }); }
}

// Cache bounded daily occurrence lists, not millions of minute-by-minute Intl calls.
const days = new Map();
function occurrences(expr, cron, calendar, timezone) {
  const year = calendar.getUTCFullYear(), month = calendar.getUTCMonth() + 1, day = calendar.getUTCDate();
  const key = `${expr}|${timezone}|${year}-${month}-${day}`;
  if (days.has(key)) return days.get(key);
  const result = [];
  for (let hour = 0; hour < 24; hour++) {
    if (!cron.hour(hour)) continue;
    for (let minute = 0; minute < 60; minute++) {
      if (!cron.minute(minute)) continue;
      const local = DateTime.fromObject({ year, month, day, hour, minute }, { zone: timezone });
      // Spring-forward gaps (including a skipped calendar day) are not runs.
      if (!local.isValid || local.year !== year || local.month !== month || local.day !== day || local.hour !== hour || local.minute !== minute) continue;
      // Repeated local minutes execute once, at the earlier instant. Never
      // dispatch the same wall-clock occurrence again after a DST rollback.
      result.push(Math.min(...local.getPossibleOffsets().map(value => value.toMillis())));
    }
  }
  result.sort((a, b) => a - b);
  if (days.size >= 64) days.delete(days.keys().next().value);
  days.set(key, result);
  return result;
}

/** Strictly after from; day AND weekday semantics; bounded to five years. */
export function nextRunTime(expr, from = new Date(), timezone = defaultTimezone()) {
  const cron = parseCron(expr), zone = validateTimezone(timezone), since = from.getTime();
  if (!Number.isFinite(since)) throw Object.assign(new Error('无效的调度起点'), { statusCode: 400 });
  const local = DateTime.fromMillis(since, { zone });
  const calendar = new Date(Date.UTC(local.year, local.month - 1, local.day));
  const deadline = since + 5 * 366 * 86400000;
  while (calendar.getTime() <= deadline) {
    const weekday = calendar.getUTCDay();
    if (cron.month(calendar.getUTCMonth() + 1) && cron.day(calendar.getUTCDate()) &&
        (cron.weekday(weekday) || (weekday === 0 && cron.weekday(7)))) {
      const next = occurrences(expr, cron, calendar, zone).find(at => at > since && at <= deadline);
      if (next !== undefined) return new Date(next);
    }
    calendar.setUTCDate(calendar.getUTCDate() + 1);
  }
  return null;
}

/** Preview and dispatch share the same timezone and DST rules. */
export function previewSchedule(expr, from = new Date(), timezone = defaultTimezone()) {
  validateCron(expr);
  const zone = validateTimezone(timezone), nextRuns = [];
  let cursor = from;
  for (let index = 0; index < 3; index++) {
    cursor = nextRunTime(expr, cursor, zone);
    if (!cursor) break;
    nextRuns.push(cursor.toISOString());
  }
  if (!nextRuns.length) throw Object.assign(new Error('未来五年内没有匹配时间，请检查日期与星期条件'), { statusCode: 400 });
  return { timezone: zone, nextRuns };
}

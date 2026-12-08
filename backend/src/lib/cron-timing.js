import { defaultTimezone, nextRunTime, validateTimezone } from './cron-expression.js';

export function timingOptions(input = {}, current = {}) {
  const options = { timezone: validateTimezone(input.timezone !== undefined ? input.timezone : current.timezone ?? defaultTimezone()) };
  for (const [key, fallback, minimum, maximum] of [['graceMinutes', 5, 0, 1440], ['maxRuntimeMinutes', 60, 1, 10080]]) {
    const value = input[key] !== undefined ? input[key] : current[key] ?? fallback;
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
      throw Object.assign(new Error(`${key} 必须是 ${minimum} 至 ${maximum} 的整数`), { statusCode: 400 });
    }
    options[key] = value;
  }
  return options;
}

export function scheduleAnchor(job) {
  return Math.max(Number(job.scheduleFromAt) || Number(job.createdAt) || 0, Number(job.lastRunAt) || 0, Number(job.scheduleThroughAt) || 0);
}

// A read-only view. Clock rollback is explicit and never moves the cursor back.
export function cronTiming(job, now = Date.now()) {
  const pending = job.pendingRun, options = timingOptions({}, job);
  const clockRollback = !!(job.enabled || pending) && now < Math.max(scheduleAnchor(job), pending?.startedAt || 0, pending?.timing?.missedObservedAt || 0, pending?.timing?.overrunObservedAt || 0);
  const anchor = pending ? Math.max(scheduleAnchor(job), pending.startedAt) : scheduleAnchor(job);
  const due = job.enabled && anchor > 0 ? nextRunTime(job.cron, new Date(anchor), options.timezone)?.getTime() ?? null : null;
  const overdue = !clockRollback && due !== null && now > due + options.graceMinutes * 60000;
  const overrun = !clockRollback && pending?.status === 'running' && now > pending.startedAt + options.maxRuntimeMinutes * 60000;
  const state = pending?.status === 'outcome_unknown' ? 'outcome_unknown' : clockRollback ? 'clock_rollback' : overrun ? 'overrun' : overdue ? 'missed' : !job.enabled ? 'disabled' : pending ? 'running' : 'scheduled';
  return { state, dueAt: due, overdue, overrun: !!overrun, clockRollback, startedAt: pending?.startedAt ?? null,
    lastIncident: job.lastTimingIncident || null };
}

// Keep evidence on both the run and job; finishing late must not erase it.
export function timingEvidence(job, now = Date.now()) {
  const status = cronTiming(job, now), previous = job.pendingRun?.timing || {};
  const timing = { ...previous };
  if (status.overdue && !timing.missedAt) Object.assign(timing, { missedAt: status.dueAt, missedObservedAt: now });
  if (status.overrun && !timing.overrunAt) Object.assign(timing, { overrunAt: job.pendingRun.startedAt + (job.maxRuntimeMinutes ?? 60) * 60000, overrunObservedAt: now });
  return timing;
}

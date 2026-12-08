import db from '../lib/db.js';
import { observeSreAlert } from './sre-alerts.js';

// The platform sampler runs independently of the dispatcher. Dedicated external
// monitoring can see these alerts without access to schedule targets or actions.
export function evaluateCronTiming(plans, now, suppressed = false, dependencies = {}) {
  if (!Array.isArray(plans)) return;
  const saved = db.prepare('SELECT payload FROM cron_state WHERE id=1').get();
  const current = new Map((saved ? JSON.parse(saved.payload).jobs : []).map(job => [job.id, job.timingRevision || 1]));
  for (const plan of plans) {
    if (current.get(plan.id) !== plan.revision) continue;
    const key = `cron:${plan.id}:${plan.revision}`;
    const previous = db.prepare('SELECT detail_json FROM sre_alert_states WHERE key=?').get(key);
    const seen = previous ? JSON.parse(previous.detail_json).lastIncident : null;
    const incident = plan.lastIncident;
    const recentIncident = incident && now - Math.max(incident.lateStartAt || 0, incident.missedObservedAt || 0, incident.overrunObservedAt || incident.overrunAt || 0) <= 90 * 86400000;
    const freshIncident = recentIncident && incident?.revision === plan.revision &&
      JSON.stringify(incident) !== JSON.stringify(seen);
    if (plan.state === 'disabled' && !previous) continue;
    observeSreAlert({ key, scope: `cron:${plan.id}`, revision: String(plan.revision),
      title: `定时计划时效 · ${plan.name}`, at: now, suppressed, fireAfter: 1,
      condition: freshIncident || ['missed', 'overrun', 'outcome_unknown', 'clock_rollback'].includes(plan.state) ? 'bad' : 'good',
      detail: plan }, dependencies);
  }
}

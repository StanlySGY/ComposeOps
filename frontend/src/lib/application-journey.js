import { matchesApplication } from './application-scope.js';

const stamp = value => {
  const time = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time > 0 ? time : 0;
};
const successful = row => ['verified', 'passed', 'succeeded'].includes(row.status);
// Equal timestamps must not let a successful record hide a failure.
const newest = rows => [...rows].sort((a, b) => stamp(b.createdAt) - stamp(a.createdAt) || Number(successful(a)) - Number(successful(b)))[0];
const unresolved = row => ['queued', 'running', 'outcome_unknown', 'interrupted'].includes(row.status);
const priority = { unknown: 0, warning: 1, running: 2, pending: 3, ok: 4 };
const attention = rows => [...rows].sort((a, b) => priority[a.tone] - priority[b.tone])[0];

function executionState(row, kind) {
  if (!row) return { tone: 'pending', status: kind === 'backup' ? '未读到当前版本备份' : '未读到当前版本演练' };
  if (['outcome_unknown', 'interrupted'].includes(row.status)) return { tone: 'unknown', status: '结果未知，需人工核对' };
  if (['queued', 'running'].includes(row.status)) return { tone: 'running', status: '任务进行中，查看原记录' };
  return { tone: 'warning', status: kind === 'backup' ? '最近备份需核对' : '最近恢复需核对' };
}

function planEvidence(plan, rows, kind, now) {
  // An unresolved write still needs reconciliation after a configuration edit.
  const jobs = rows.filter(row => row.planId === plan.id);
  const blockers = jobs.filter(unresolved);
  const row = newest(blockers.filter(item => ['outcome_unknown', 'interrupted'].includes(item.status))) || newest(blockers)
    || newest(jobs.filter(item => item.version === plan.version && item.snapshot?.plan?.version === plan.version));
  const state = executionState(row, kind);
  const evidenceAt = stamp(kind === 'backup' ? row?.result?.snapshotAt : row?.finishedAt || row?.createdAt);
  if (row && !unresolved(row) && kind === 'backup' && row.status === 'verified') {
    const rpo = plan.config?.rpoMinutes;
    if (!evidenceAt || now < evidenceAt || !Number.isFinite(rpo) || rpo <= 0) state.status = '备份时间或恢复点目标待核对';
    else if (now - evidenceAt > rpo * 60000) state.status = '备份已超过恢复点目标';
    else Object.assign(state, { tone: 'ok', status: '备份已校验' });
  }
  if (row && kind === 'recovery' && row.status === 'passed' && row.result?.businessRecoveryVerified === true && row.result?.cleanupComplete === true) {
    Object.assign(state, { tone: 'ok', status: '最近业务恢复通过' });
  }
  return { planId: plan.id, label: plan.config?.dbService || plan.id, database: plan.config?.database || '', version: plan.version,
    recordVersion: row?.version, operationId: row?.id, evidenceAt, ...state };
}

function recoveryStep(kind, context, business, now) {
  const plans = context.recoveryPlans.filter(row => row.enabled && matchesApplication(row, context));
  const base = { key: kind, title: kind === 'backup' ? '业务备份' : '业务恢复', tab: 'business',
    detail: kind === 'backup' ? '逐个核对启用计划的当前版本备份，并检查备份年龄是否超过恢复点目标。' : '逐个核对启用计划最近一次 SQL、HTTP 和资源清理证据；旧成功不覆盖新失败。' };
  if (!business) return { ...base, status: '记录读取失败', tone: 'unknown', evidence: [] };
  const rows = (kind === 'backup' ? business.backups : business.runs).filter(row => matchesApplication(row, context));
  const evidence = plans.map(plan => planEvidence(plan, rows, kind, now));
  // Paused or no-longer-listed plans can still have unresolved side effects.
  for (const row of rows.filter(row => unresolved(row) && !plans.some(plan => plan.id === row.planId))) {
    evidence.push({ planId: row.planId, label: row.snapshot?.plan?.config?.dbService || row.planId, version: row.version,
      operationId: row.id, ...executionState(row, kind), outsideCurrentPlans: true });
  }
  const next = attention(evidence), passed = evidence.filter(row => row.tone === 'ok').length;
  return { ...base, status: next?.status || '恢复计划待配置', tone: next?.tone || 'pending', operationId: next?.operationId,
    evidence, coverage: { passed, total: plans.length }, evidenceAt: next?.evidenceAt || 0 };
}

export function applicationJourney(context, business, releases, now = Date.now()) {
  if (!context) return [];
  const profiles = context.profiles.filter(row => row.enabled && !row.archivedAt);
  const healthy = profiles.filter(row => row.latest?.outcome === 'good' && stamp(row.latest.at) > 0 && now - stamp(row.latest.at) >= 0 && now - stamp(row.latest.at) <= 60000).length;
  const release = releases && newest(releases.filter(row => matchesApplication(row, context)));
  const releaseState = !releases ? { tone: 'unknown', status: '记录读取失败' } : !release ? { tone: 'pending', status: '未读到发布记录' }
    : unresolved(release) ? executionState(release) : release.status === 'succeeded' ? { tone: 'ok', status: '最近发布验收通过' }
      : { tone: 'warning', status: release.status === 'rolled_back' ? '最近发布已回退' : '最近发布需核对' };
  return [
    { key: 'health', title: '健康目标', tab: 'targets', status: !profiles.length ? '待配置' : healthy === profiles.length ? '当前探针达标' : '需要核对观测',
      tone: !profiles.length ? 'pending' : healthy === profiles.length ? 'ok' : 'warning', coverage: { passed: healthy, total: profiles.length },
      detail: '探针达标只代表当前检查，长期可用性仍看覆盖率与统计窗口。' },
    { key: 'notifications', title: '告警与通知', tab: 'alerts', tone: 'pending', status: context.notifications.ready ? '通知渠道已配置，送达待验收' : '外部通知待配置', detail: '告警规则和实际送达需分别核对；渠道启用不代表通知已送达。' },
    recoveryStep('backup', context, business, now),
    recoveryStep('recovery', context, business, now),
    { key: 'release', title: '应用发布', tab: 'releases', ...releaseState, operationId: release?.id, evidenceAt: stamp(release?.finishedAt || release?.createdAt),
      detail: '打开原记录核对依赖顺序、审批和验收；不会重新派发。' },
  ];
}

export function nextApplicationStep(steps) {
  return attention(steps.filter(row => row.tone !== 'ok')) || null;
}

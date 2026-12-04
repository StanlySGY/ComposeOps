import { matchesApplication } from './application-scope.js';

const stamp = value => typeof value === 'number' ? value : Date.parse(value) || 0;
const newest = rows => [...rows].sort((a, b) => stamp(b.createdAt) - stamp(a.createdAt))[0];
export function applicationJourney(context, business, releases, now = Date.now()) {
  if (!context) return [];
  const profiles = context.profiles.filter(row => row.enabled && !row.archivedAt);
  const healthy = profiles.length && profiles.every(row => row.latest?.outcome === 'good' && now - stamp(row.latest.at) >= 0 && now - stamp(row.latest.at) <= 60000);
  const plans = context.recoveryPlans.filter(row => row.enabled);
  const currentJob = row => matchesApplication(row, context) && plans.some(plan => plan.id === row.planId && plan.version === row.version);
  const backup = business && newest(business.backups.filter(currentJob));
  const recovery = business && newest(business.runs.filter(currentJob));
  const release = releases && newest(releases.filter(row => matchesApplication(row, context)));
  return [
    { key: 'health', title: '健康目标', tab: 'targets', status: !profiles.length ? '待配置' : healthy ? '当前探针达标' : '需要核对观测', detail: '探针达标只代表当前检查，长期可用性仍看覆盖率与统计窗口。' },
    { key: 'notifications', title: '告警与通知', tab: 'alerts', status: context.notifications.ready ? '通知渠道已配置，送达待验收' : '外部通知待配置', detail: '告警规则和实际送达需分别核对；渠道启用不代表通知已送达。' },
    { key: 'backup', title: '业务备份', tab: 'business', status: !business ? '记录读取失败' : !plans.length ? '恢复计划待配置' : !backup ? '未读到当前版本备份' : backup.status === 'verified' ? '备份已校验' : '最近备份需核对', operationId: backup?.id, detail: '备份校验不能替代恢复演练；计划修改后需重新验证。' },
    { key: 'recovery', title: '业务恢复', tab: 'business', status: !business ? '记录读取失败' : !recovery ? '未读到当前版本演练' : recovery.status === 'passed' && recovery.result?.businessRecoveryVerified && recovery.result?.cleanupComplete ? '最近业务恢复通过' : '最近恢复需核对', operationId: recovery?.id, detail: '以最近一次 SQL、HTTP 和资源清理证据为准，不用旧成功覆盖新失败。' },
    { key: 'release', title: '应用发布', tab: 'releases', status: !releases ? '记录读取失败' : !release ? '未读到发布记录' : release.status === 'succeeded' ? '最近发布验收通过' : release.status === 'rolled_back' ? '最近发布已回退' : '最近发布需核对', operationId: release?.id, detail: '打开原记录核对依赖顺序、审批和验收；不会重新派发。' },
  ];
}

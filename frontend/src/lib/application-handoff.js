import { applicationJourney, nextApplicationStep } from './application-journey.js';
import { applicationLocation, matchesApplication } from './application-scope.js';

const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 512 ? value : null;
const timestamp = value => Number.isFinite(value) && value > 0 && value <= 8640000000000000 ? new Date(value).toISOString() : null;
const version = value => Number.isSafeInteger(value) && value > 0 ? value : null;

function location(step, scope) {
  const operationId = identifier(step.operationId);
  const { query } = applicationLocation(step.tab, scope, operationId ? { operationId } : {});
  return '#/reliability?' + new URLSearchParams(query);
}

// Build from the same scoped evidence as the page, never serialize API objects or
// spread their nested config/results. This is a handoff snapshot, not an approval.
export function applicationHandoff({ scope, context, business, releases, releaseListing = null, observedAt, now = Date.now(), healthReadFailed = false }) {
  if (!identifier(scope?.hostId) || !identifier(scope?.projectId) || !matchesApplication(context, scope) ||
      !timestamp(now) || !timestamp(observedAt) || observedAt > now) throw new Error('应用范围或读取时间无效，请刷新后重试。');
  const steps = applicationJourney(context, business, releases, now);
  const stale = now - observedAt > 60000;
  const gaps = [
    ...(!business ? ['业务恢复记录读取失败，请重新读取。'] : []),
    ...(!releases ? ['发布记录读取失败，请重新读取。'] : []),
    ...(healthReadFailed ? ['健康观测读取失败，请重新读取。'] : []),
    ...(releaseListing?.truncated === true ? ['发布记录列表已截断，未显示的历史仍需另行核对。'] : []),
  ];
  const next = nextApplicationStep(steps);
  return {
    schemaVersion: 1,
    kind: 'composeops-application-handoff',
    generatedAt: timestamp(now),
    observedAt: timestamp(observedAt),
    scope: { hostId: scope.hostId, projectId: scope.projectId },
    freshness: { status: stale ? 'stale' : 'recent', ageSeconds: Math.floor((now - observedAt) / 1000), maxAgeSeconds: 60 },
    readGaps: gaps,
    releaseListing: { limit: Number.isSafeInteger(releaseListing?.limit) ? releaseListing.limit : null,
      truncated: typeof releaseListing?.truncated === 'boolean' ? releaseListing.truncated : null },
    limitations: [
      '仅汇总本次已读取的记录，不是全量审计、上线批准或恢复保证。',
      '历史列表有数量限制，未读到记录不代表从未执行。',
      '探针达标只代表当前检查，通知渠道配置不等于实际送达。',
      '记录链接只能在原实例中核对；离线摘要不会跟随任务更新。',
      '仅导出节点、项目、计划与任务标识及状态；不包含配置正文、日志、凭据或原始执行结果。',
    ],
    nextStep: next ? { key: next.key, status: next.status, tone: next.tone, location: location(next, scope) } : null,
    steps: steps.map(step => ({
      key: step.key, title: step.title, status: step.status, tone: step.tone,
      operationId: identifier(step.operationId), evidenceAt: timestamp(step.evidenceAt),
      coverage: step.coverage ? { passed: step.coverage.passed, total: step.coverage.total } : null,
      location: location(step, scope),
      evidence: (step.evidence || []).map(entry => ({
        planId: identifier(entry.planId), version: version(entry.version), recordVersion: version(entry.recordVersion),
        operationId: identifier(entry.operationId), evidenceAt: timestamp(entry.evidenceAt),
        tone: entry.tone, status: entry.status, outsideCurrentPlans: entry.outsideCurrentPlans === true,
        location: location({ tab: step.tab, operationId: entry.operationId }, scope),
      })),
    })),
  };
}

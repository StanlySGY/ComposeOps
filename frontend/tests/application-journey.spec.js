import { expect, it } from 'vitest';
import { applicationJourney } from '../src/lib/application-journey.js';
import { applicationScope, matchesApplication, applicationLocation } from '../src/lib/application-scope.js';
const scope = { hostId: 'a', projectId: 'same-name' };
const plan = { ...scope, id: 'plan', version: 2, enabled: true };
const context = () => ({ ...scope, profiles: [{ enabled: true, latest: { outcome: 'good', at: 100000 } }], recoveryPlans: [plan], notifications: { ready: true } });
const job = (id, createdAt, extra = {}) => ({ id, createdAt, version: 2, planId: 'plan', snapshot: { plan }, status: 'passed', result: { businessRecoveryVerified: true, cleanupComplete: true }, ...extra });
it('同名项目按节点匹配，快照记录也要匹配范围，查询不会携带执行参数', () => {
  expect(matchesApplication({ ...scope, hostId: 'b' }, scope)).toBe(false);
  expect(matchesApplication(job('ok', 1), scope)).toBe(true);
  expect(applicationScope({ hostId: ['a'], projectId: 'p' })).toBeNull();
  expect(applicationLocation('business', { ...scope, password: 'never' }).query).toEqual({ tab: 'business', ...scope });
});
it('最近失败或未知覆盖旧成功，旧计划版本和其他节点不能作为当前证据', () => {
  const runs = [job('old-pass', 1), job('latest-failure', 2, { status: 'outcome_unknown' }), job('old-version', 5, { version: 1 }), job('other-host', 8, { snapshot: { plan: { ...plan, hostId: 'b' } } })];
  const steps = applicationJourney(context(), { backups: [], runs }, [], 110000);
  expect(steps.find(row => row.key === 'recovery')).toMatchObject({ operationId: 'latest-failure', status: '最近恢复需核对' });
  expect(steps.find(row => row.key === 'backup').status).toBe('未读到当前版本备份');
  expect(steps.find(row => row.key === 'notifications').status).toBe('通知渠道已配置，送达待验收');
});
it('缺少独立验收或清理证据不显示恢复通过，过期探针不能冒充当前健康', () => {
  const steps = applicationJourney(context(), { backups: [job('backup', 1, { status: 'verified' })], runs: [job('run', 1, { result: { cleanupComplete: false } })] }, null, 200000);
  expect(steps.find(row => row.key === 'health').status).toBe('需要核对观测');
  expect(steps.find(row => row.key === 'recovery').status).toBe('最近恢复需核对');
  expect(steps.find(row => row.key === 'release').status).toBe('记录读取失败');
});

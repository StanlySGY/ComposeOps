import { expect, it } from 'vitest';
import { applicationJourney, nextApplicationStep } from '../src/lib/application-journey.js';
import { applicationScope, matchesApplication, applicationLocation } from '../src/lib/application-scope.js';
const scope = { hostId: 'a', projectId: 'same-name' };
const plan = { ...scope, id: 'plan', version: 2, enabled: true, config: { dbService: 'db', database: 'app', rpoMinutes: 1 } };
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
  expect(steps.find(row => row.key === 'recovery')).toMatchObject({ operationId: 'latest-failure', status: '结果未知，需人工核对' });
  expect(steps.find(row => row.key === 'backup').status).toBe('未读到当前版本备份');
  expect(steps.find(row => row.key === 'notifications').status).toBe('通知渠道已配置，送达待验收');
});
const step = (key, ctx, business, now = 110000) => applicationJourney(ctx, business, [], now).find(row => row.key === key);
const secondPlan = { ...plan, id: 'plan-2', config: { ...plan.config, dbService: 'orders' } };
const forPlan = (target, id, createdAt, extra = {}) => job(id, createdAt, { planId: target.id, version: target.version, snapshot: { plan: target }, ...extra });
it('一个计划成功不能覆盖其他计划缺少证据或失败，入口定位需要核对的记录', () => {
  const ctx = { ...context(), recoveryPlans: [plan, secondPlan] };
  const business = { backups: [], runs: [job('good', 100000)] };
  expect(step('recovery', ctx, business)).toMatchObject({ tone: 'pending', status: '未读到当前版本演练', coverage: { passed: 1, total: 2 }, operationId: undefined });
  business.runs.push(forPlan(secondPlan, 'failed', 90000, { status: 'failed' }));
  expect(step('recovery', ctx, business)).toMatchObject({ tone: 'warning', operationId: 'failed', coverage: { passed: 1, total: 2 } });
  business.runs.push(forPlan(secondPlan, 'passed', 105000));
  expect(step('recovery', ctx, business)).toMatchObject({ tone: 'ok', coverage: { passed: 2, total: 2 } });
});
it('按备份快照时间检查恢复点年龄，不能用较新的入队或完成时间掩盖过期', () => {
  const business = { backups: [job('backup', 100000, { status: 'verified', finishedAt: 109000, result: { snapshotAt: 50000 } })], runs: [] };
  expect(step('backup', context(), business, 110000)).toMatchObject({ tone: 'ok', evidenceAt: 50000 });
  expect(step('backup', context(), business, 110001)).toMatchObject({ tone: 'warning', status: '备份已超过恢复点目标', coverage: { passed: 0, total: 1 } });
  for (const snapshotAt of [null, undefined, NaN, Infinity, -1, 120000]) {
    business.backups[0].result.snapshotAt = snapshotAt;
    expect(step('backup', context(), business)).toMatchObject({ tone: 'warning', status: '备份时间或恢复点目标待核对' });
  }
});
it('备份目标缺失时不能推断备份仍在目标内', () => {
  const ctx = { ...context(), recoveryPlans: [{ ...plan, config: {} }] };
  expect(step('backup', ctx, { backups: [job('backup', 100000, { status: 'verified', result: { snapshotAt: 100000 } })], runs: [] }).tone).toBe('warning');
});
it('旧版本和停用计划的未知副作用保留，其他节点不混入', () => {
  const oldPlan = { ...plan, version: 1 };
  const paused = { ...secondPlan, enabled: false };
  const business = { backups: [], runs: [job('current-good', 100000), forPlan(oldPlan, 'old-unknown', 80000, { status: 'outcome_unknown' }),
    forPlan(paused, 'paused-unknown', 90000, { status: 'interrupted' }), forPlan({ ...plan, hostId: 'other' }, 'other-node', 105000, { status: 'outcome_unknown' })] };
  const value = step('recovery', { ...context(), recoveryPlans: [plan, paused] }, business);
  expect(value).toMatchObject({ tone: 'unknown', operationId: 'old-unknown', coverage: { passed: 0, total: 1 } });
  expect(value.evidence).toHaveLength(2);
  expect(value.evidence[0]).toMatchObject({ version: 2, recordVersion: 1 });
  expect(value.evidence[1]).toMatchObject({ operationId: 'paused-unknown', outsideCurrentPlans: true });
});
it('当前计划为空时，未完成记录也不会被显示成单纯待配置', () => {
  const value = step('backup', { ...context(), recoveryPlans: [] }, { backups: [job('unknown', 1, { status: 'outcome_unknown' })], runs: [] });
  expect(value).toMatchObject({ tone: 'unknown', operationId: 'unknown', coverage: { passed: 0, total: 0 } });
});
it('进行中任务定位原记录，状态与失败分开；相同时间戳的失败不会被成功覆盖', () => {
  for (const status of ['queued', 'running']) expect(step('recovery', context(), { backups: [], runs: [job('running', 10, { status })] })).toMatchObject({ tone: 'running', status: '任务进行中，查看原记录', operationId: 'running' });
  for (const runs of [[job('ok', 10), job('fail', 10, { status: 'failed' })], [job('fail', 10, { status: 'failed' }), job('ok', 10)]]) {
    expect(step('recovery', context(), { backups: [], runs })).toMatchObject({ tone: 'warning', operationId: 'fail' });
  }
});
it('优先处理未知结果而不是待配置项，下一步只指向原记录或配置页面', () => {
  const steps = applicationJourney(context(), { backups: [], runs: [job('unknown', 1, { status: 'outcome_unknown' })] }, [], 110000);
  expect(nextApplicationStep(steps)).toMatchObject({ key: 'recovery', operationId: 'unknown', tab: 'business' });
  expect(nextApplicationStep([{ tone: 'ok' }])).toBeNull();
});
it('旧版本成功或不匹配的快照版本不能算当前计划证据', () => {
  const runs = [job('old', 100000, { version: 1 }), job('mismatch', 100001, { snapshot: { plan: { ...plan, version: 1 } } })];
  expect(step('recovery', context(), { backups: [], runs })).toMatchObject({ tone: 'pending', coverage: { passed: 0, total: 1 } });
});
it('缺少独立验收或清理证据不显示恢复通过，过期探针不能冒充当前健康', () => {
  const steps = applicationJourney(context(), { backups: [job('backup', 1, { status: 'verified' })], runs: [job('run', 1, { result: { cleanupComplete: false } })] }, null, 200000);
  expect(steps.find(row => row.key === 'health').status).toBe('需要核对观测');
  expect(steps.find(row => row.key === 'recovery').status).toBe('最近恢复需核对');
  expect(steps.find(row => row.key === 'release').status).toBe('记录读取失败');
});

const releaseStep = releases => applicationJourney(context(), { backups: [], runs: [] }, releases, 110000).find(row => row.key === 'release');
it.each(['unrecognized', 'toString', '__proto__'])('未识别的发布状态 %s 保留待核对提示', status => {
  expect(releaseStep([{ ...scope, id: 'unexpected', status }])).toMatchObject({ tone: 'warning', status: '最近发布需核对' });
});
it.each(['queued', 'running', 'checking', 'executing', 'verifying', 'rolling_back', 'verifying_rollback'])('发布阶段 %s 保留进行中语义并定位原任务', status => {
  const step = releaseStep([{ ...scope, id: 'active', status, createdAt: 100000, updatedAt: 105000 }]);
  expect(step).toMatchObject({ tone: 'running', operationId: 'active', evidenceAt: 105000 });
  expect(step.evidence).toHaveLength(1);
  expect(step.status).toContain('查看原记录');
});
it('新成功和新评审不能隐藏旧未知或正在回退的发布，其他节点不混入', () => {
  const releases = [
    { ...scope, id: 'new-pass', status: 'succeeded', createdAt: 109000 },
    { ...scope, id: 'new-review', status: 'reviewed', createdAt: 109500, expiresAt: 120000 },
    { ...scope, id: 'rolling', status: 'rolling_back', createdAt: 105000 },
    { ...scope, id: 'old-unknown', status: 'outcome_unknown', createdAt: 90000 },
    { ...scope, hostId: 'other', id: 'foreign', status: 'outcome_unknown', createdAt: 110000 },
  ];
  for (const rows of [releases, [...releases].reverse()]) {
    const value = releaseStep(rows);
    expect(value).toMatchObject({ tone: 'unknown', operationId: 'old-unknown' });
    expect(value.evidence.map(row => row.operationId).sort()).toEqual(['old-unknown', 'rolling']);
  }
});
it('人工核对关闭不等于成功；已过期评审不能显示为仍可批准', () => {
  expect(releaseStep([{ ...scope, id: 'closed', status: 'closed', createdAt: 100000 }])).toMatchObject({ tone: 'warning', status: '已核对关闭，未验证成功' });
  for (const expiresAt of [null, undefined, 0, 109999, 110000]) {
    expect(releaseStep([{ ...scope, id: 'review', status: 'reviewed', expiresAt }])).toMatchObject({ tone: 'warning', status: '发布评审已过期或期限未知' });
  }
  expect(releaseStep([{ ...scope, id: 'review', status: 'reviewed', expiresAt: 110001 }])).toMatchObject({ tone: 'pending', status: '发布待批准，查看原评审' });
});

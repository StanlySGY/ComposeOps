import { expect, it } from 'vitest';
import { applicationHandoff } from '../src/lib/application-handoff.js';

const scope = { hostId: 'local', projectId: 'app' };
const plan = { ...scope, id: 'p', version: 2, enabled: true, config: { dbService: 'sensitive-service', database: 'private-db', rpoMinutes: 1, password: 'secret-password' } };
const context = { ...scope, projectName: 'private-project-name', profiles: [], recoveryPlans: [plan], notifications: { ready: true, token: 'secret-token' } };
const job = { id: 'b', planId: 'p', version: 2, snapshot: { plan }, status: 'verified', createdAt: 105000, result: { snapshotAt: 100000, raw: 'private-output' } };
const input = { scope, context, business: { backups: [job], runs: [] }, releases: [], observedAt: 109000, now: 110000 };
it('交接保留范围和逐计划版本证据，只投影状态与标识，不导出嵌套秘密或配置', () => {
  const result = applicationHandoff(input);
  expect(result.scope).toEqual(scope);
  expect(result.freshness).toEqual({ status: 'recent', ageSeconds: 1, maxAgeSeconds: 60 });
  expect(result.steps.find(row => row.key === 'backup')).toMatchObject({ tone: 'ok', coverage: { passed: 1, total: 1 }, evidence: [{ planId: 'p', version: 2, recordVersion: 2, operationId: 'b' }] });
  const body = JSON.stringify(result);
  for (const forbidden of ['secret-password', 'secret-token', 'private-output', 'private-project-name', 'sensitive-service', 'private-db']) expect(body).not.toContain(forbidden);
  expect(body).not.toContain('confirm=');
  expect(result.steps.every(row => row.location.includes('hostId=local&projectId=app'))).toBe(true);
});
it('导出时重新计算年龄：缓存摘要不能把已过期备份或读取失败写成健康', () => {
  const result = applicationHandoff({ ...input, now: 200000, releases: null, healthReadFailed: true });
  expect(result.freshness.status).toBe('stale');
  expect(result.steps.find(row => row.key === 'backup')).toMatchObject({ tone: 'warning', status: '备份已超过恢复点目标' });
  expect(result.steps.find(row => row.key === 'release').tone).toBe('unknown');
  expect(result.readGaps).toEqual(['发布记录读取失败，请重新读取。', '健康观测读取失败，请重新读取。']);
  expect(applicationHandoff({ ...input, business: null }).readGaps).toContain('业务恢复记录读取失败，请重新读取。');
});
it('新成功不能覆盖旧未知发布，链接指向原实例同范围，不携带任意执行参数', () => {
  const releases = [{ ...scope, id: 'unknown&confirm=true', status: 'outcome_unknown', createdAt: 1, error: 'private-error' },
    { ...scope, id: 'new', status: 'succeeded', createdAt: 2 }, { ...scope, hostId: 'other', id: 'foreign', status: 'outcome_unknown' }];
  const result = applicationHandoff({ ...input, releases });
  expect(result.nextStep).toMatchObject({ key: 'release', tone: 'unknown' });
  expect(result.nextStep.location).toContain('operationId=unknown%26confirm%3Dtrue');
  expect(JSON.stringify(result)).not.toContain('private-error'); expect(JSON.stringify(result)).not.toContain('foreign');
});
it('节点/项目不匹配或无效、未来读取时间拒绝导出', () => {
  for (const change of [{ scope: { ...scope, hostId: 'other' } }, { scope: null }, { context: null }, { observedAt: 0 }, { observedAt: 110001 }, { now: NaN }]) {
    expect(() => applicationHandoff({ ...input, ...change })).toThrow();
  }
});
it('截断及缺少列表元数据如实保存，不能推断为完整', () => {
  expect(applicationHandoff(input).releaseListing).toEqual({ limit: null, truncated: null });
  const result = applicationHandoff({ ...input, releaseListing: { limit: 100, truncated: true, secret: 'not-exported' } });
  expect(result.releaseListing).toEqual({ limit: 100, truncated: true });
  expect(result.readGaps).toContain('发布记录列表已截断，未显示的历史仍需另行核对。');
  expect(JSON.stringify(result)).not.toContain('not-exported');
});

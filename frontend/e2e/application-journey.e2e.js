import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('从接入到应用进度、健康、发布与通知设置始终保持原应用', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('./#/reliability?tab=onboarding&hostId=local&projectId=knowledge-base');
  await page.getByRole('button', { name: '接入一个应用', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '应用与节点', exact: true })).toHaveValue('local:knowledge-base');
  await page.getByRole('button', { name: '下一步', exact: true }).click();
  await page.getByRole('button', { name: '下一步', exact: true }).click();
  await page.getByRole('textbox', { name: '待配置原因', exact: true }).fill('业务恢复镜像尚未准备，保留待办');
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '下一步', exact: true }).click();
  await page.getByRole('button', { name: '确认配置并接入', exact: true }).click();
  await expect(page.getByText('接入配置已提交', { exact: true })).toBeVisible();
  await page.locator('[data-operation-id]').getByRole('link', { name: '查看应用进度', exact: true }).click();
  const progress = page.getByRole('region', { name: '应用进度', exact: true });
  await expect(progress.getByText('外部通知待配置', { exact: true })).toBeVisible();
  await progress.getByRole('article', { name: '健康目标', exact: true }).getByRole('link', { name: '查看与继续' }).click();
  await expect(page).toHaveURL(/tab=targets&hostId=local&projectId=knowledge-base/);
  await expect(page.getByText('knowledge-base / wiki-api', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: '查看应用进度', exact: true }).first().click();
  await progress.getByRole('article', { name: '应用发布', exact: true }).getByRole('link', { name: '查看与继续' }).click();
  await expect(page).toHaveURL(/tab=releases&hostId=local&projectId=knowledge-base/);
  await page.getByRole('link', { name: '查看应用进度', exact: true }).first().click();
  await progress.getByRole('link', { name: '前往通知设置', exact: true }).click();
  await expect(page).toHaveURL(/tab=notifications/);
  await page.reload();
  await page.getByRole('navigation', { name: '页面导航', exact: true }).getByRole('button', { name: '返回应用可靠性', exact: true }).click();
  await expect(page).toHaveURL(/tab=journey&hostId=local&projectId=knowledge-base/);
  await expect(progress).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  expect(errors).toEqual([]);
});

test('未知应用不退回其他应用，切换功能不带走旧记录定位', async ({ page }) => {
  await page.goto('./#/reliability?tab=journey&hostId=other-node&projectId=knowledge-base');
  await expect(page.getByRole('alert').filter({ hasText: '应用或节点不可用' })).toBeVisible();
  await expect(page.getByRole('article', { name: '业务恢复', exact: true })).toHaveCount(0);
  await page.goto('./#/reliability?tab=business&hostId=local&projectId=knowledge-base&operationId=missing');
  await expect(page.getByText('未在当前应用范围内读到该记录，请核对应用与记录标识。')).toBeVisible();
  await page.getByRole('button', { name: '应用发布', exact: true }).click();
  await expect(page).toHaveURL(/tab=releases&hostId=local&projectId=knowledge-base$/);
});

test('多个计划分别核对，过期备份和旧版本未知任务保留并能打开原记录', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch, now = Date.now();
    const scope = { hostId: 'local', projectId: 'journey-fixture', projectName: '订单与账户' };
    const plans = ['accounts', 'orders'].map((dbService, i) => ({ ...scope, id: 'plan-' + i, version: 2, enabled: true,
      config: { dbService, appService: 'web', database: dbService, engine: 'postgres', assertions: [], rpoMinutes: 1, rtoMinutes: 10 } }));
    const job = (plan, id, status, at, result) => ({ id, planId: plan.id, version: plan.version, status, createdAt: at, snapshot: { plan }, result });
    const backups = plans.map((plan, i) => job(plan, 'backup-' + i, 'verified', now, { snapshotAt: now - (i ? 120000 : 1000) }));
    const runs = plans.map((plan, i) => job(plan, 'run-' + i, i ? 'failed' : 'passed', now, { businessRecoveryVerified: !i, cleanupComplete: true }));
    runs.push(job({ ...plans[1], version: 1 }, 'old-unknown', 'outcome_unknown', now - 50000, {}));
    const profile = { ...scope, id: 'health', version: 1, enabled: true, serviceName: 'web', config: {}, latest: { outcome: 'good', at: now }, statistics: {} };
    const fixture = window.journeyFixture = { writes: [], plans, backups, runs };
    fixture.releases = [
      { ...scope, id: 'new-success', status: 'succeeded', createdAt: now },
      { ...scope, id: 'old-release-unknown', status: 'outcome_unknown', createdAt: now - 10000, result: { secret: 'never-export-release-result' } },
      { ...scope, id: 'active-rollback', status: 'rolling_back', createdAt: now - 5000 },
      { ...scope, hostId: 'other', id: 'foreign-release', status: 'outcome_unknown', createdAt: now },
    ];
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname, method = init.method || 'GET';
      const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
      if (method !== 'GET' && path.startsWith('/api/v1/sre/')) fixture.writes.push(path);
      if (path === '/api/v1/sre/targets') return json({ targets: [{ ...scope, services: ['web', 'accounts', 'orders'] }] });
      if (path === '/api/v1/sre/profiles') return json({ profiles: [profile], insights: {} });
      if (path === '/api/v1/sre/onboarding/context') return json({ ...scope, profiles: [profile], recoveryPlans: plans, notifications: { ready: false } });
      if (path === '/api/v1/sre/business-recovery') return json({ protection: { ready: true, activeKeyId: 'fixture' }, plans, backups, runs });
      if (path === '/api/v1/sre/releases') return json({ releases: fixture.releases, listing: { limit: 100, truncated: true, scope } });
      return original(input, init);
    };
  });
  await page.goto('./#/reliability?tab=journey&hostId=local&projectId=journey-fixture');
  const progress = page.getByRole('region', { name: '应用进度', exact: true });
  const backup = progress.getByRole('article', { name: '业务备份', exact: true });
  await expect(backup.getByText('1 / 2 个启用计划证据达标', { exact: true })).toBeVisible();
  await expect(backup.getByText('备份已超过恢复点目标', { exact: true }).first()).toBeVisible();
  const recovery = progress.getByRole('article', { name: '业务恢复', exact: true });
  await recovery.locator('summary').click();
  await expect(recovery.getByText('未完成记录来自版本 1', { exact: true })).toBeVisible();
  const next = progress.getByRole('complementary', { name: '建议先处理', exact: true });
  await expect(next).toContainText('结果未知，需人工核对');
  const release = progress.getByRole('article', { name: '应用发布', exact: true });
  await release.locator('summary').click();
  await expect(release.getByText('发布回退中，查看原记录', { exact: true })).toBeVisible();
  await expect(release.getByText('最近发布验收通过', { exact: true })).toHaveCount(0);
  const downloadPromise = page.waitForEvent('download');
  await progress.getByRole('button', { name: '下载运维交接摘要', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('composeops-application-handoff.json');
  const body = await readFile(await download.path(), 'utf8'), report = JSON.parse(body);
  expect(report.scope).toEqual({ hostId: 'local', projectId: 'journey-fixture' });
  expect(report.steps.find(row => row.key === 'release')).toMatchObject({ tone: 'unknown', operationId: 'old-release-unknown' });
  expect(report.steps.find(row => row.key === 'backup')).toMatchObject({ tone: 'warning', status: '备份已超过恢复点目标' });
  expect(body).not.toContain('never-export-release-result'); expect(body).not.toContain('foreign-release');
  expect(report.freshness.status).toBe('recent');
  expect(report.releaseListing.truncated).toBe(true);
  await expect(progress.getByText('发布记录列表已截断，未显示的历史仍需另行核对。', { exact: true })).toBeVisible();
  await download.saveAs(test.info().outputPath('application-handoff.json'));
  await page.screenshot({ path: test.info().outputPath('journey-plan-evidence.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await next.getByRole('link', { name: '核对原记录', exact: true }).click();
  await expect(page).toHaveURL(/tab=business&hostId=local&projectId=journey-fixture&operationId=old-unknown$/);
  await expect(page.locator('[data-operation-id="old-unknown"]')).toBeVisible();
  expect(await page.evaluate(() => window.journeyFixture.writes)).toEqual([]);
  expect(errors).toEqual([]);
});

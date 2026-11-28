import { test, expect } from '@playwright/test';

async function install(page) {
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const fixture = window.maintenanceFixture = { writes: [], failCapacity: false, failArchive: false, failAiRead: false, failAiPrune: false, failMetricPreview: false, holdMetricWrite: false, releaseMetricWrite: null };
    const capacity = () => ({ databaseBytes: 10485760, walBytes: 4096, reusableBytes: 2048, freeBytes: 10737418240, warnings: [], note: '独立验收容量数据', archiveConfigured: true, archiveEnabled: true, archiveStorage: { ready: true, files: 3, bytes: 3000, freeBytes: 4000, sampledAt: Date.now() } });
    const retention = () => ({ days: 90, cutoff: '2026-08-12T00:00:00Z', counts: { history: 12, usage: 1, plans: 0, executions: 0 }, lastResult: null });
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      const method = init.method || 'GET';
      const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
      if (path.startsWith('/api/v1/personal/maintenance/') || path === '/api/v1/metrics/retention-policy') {
        if (method !== 'GET') fixture.writes.push({ path, method });
        if (path.endsWith('/data-lifecycle') && method === 'GET') return fixture.failCapacity ? json({ message: '容量读取失败' }, 503) : json(capacity());
        if (path.endsWith('/data-lifecycle/archive')) return fixture.failArchive ? json({ message: '归档响应中断' }, 503) : json({ ...capacity(), result: { archived: 0 } });
        if (path.endsWith('/ai-retention') && method === 'GET') return fixture.failAiRead ? json({ message: '策略读取失败' }, 503) : json(retention());
        if (path.endsWith('/ai-retention/prune')) return fixture.failAiPrune ? json({ message: '清理响应中断' }, 503) : json(retention());
        if (path.endsWith('/retention-policy') && method === 'GET') return fixture.failMetricPreview ? json({ message: '指标预览失败' }, 503) : json({ preview: { deleted30d: 20, compactedRows: 50 } });
        if (path.endsWith('/retention-policy') && method === 'POST') { if (fixture.holdMetricWrite) await new Promise(resolve => { fixture.releaseMetricWrite = resolve; }); return json({ result: { deleted30d: 20 } }); }
      }
      return original(input, init);
    };
  });
  await page.goto('./#/settings?tab=maintenance');
  await expect(page.getByRole('heading', { name: '数据库容量与事件归档' })).toBeVisible();
}

test('容量刷新失败和未知归档结果要求先重新核对', async ({ page }) => {
  await install(page);
  await page.evaluate(() => { window.maintenanceFixture.failCapacity = true; });
  await page.getByRole('button', { name: '刷新容量', exact: true }).click();
  await expect(page.getByText('容量读取失败', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '暂停自动归档', exact: true })).toBeDisabled();
  await expect(page.getByText(/上次读取的容量信息/)).toBeVisible();
  await page.evaluate(() => { window.maintenanceFixture.failCapacity = false; window.maintenanceFixture.failArchive = true; });
  await page.getByRole('button', { name: '刷新容量', exact: true }).click();
  await page.getByRole('button', { name: '归档一批已过期事件', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: '操作结果未确认' })).toBeVisible();
  await expect(page.getByRole('button', { name: '归档一批已过期事件', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => window.maintenanceFixture.writes.filter(row => row.path.endsWith('/archive')).length)).toBe(1);
  await page.screenshot({ path: test.info().outputPath('maintenance-uncertain.png'), fullPage: true });
});

test('AI 清理未知结果清除旧预览，重新读取后必须再次预览', async ({ page }) => {
  await install(page);
  await page.getByRole('button', { name: '预览 AI 清理', exact: true }).click();
  await page.getByRole('button', { name: '清理过期 AI 历史', exact: true }).click();
  await page.evaluate(() => { window.maintenanceFixture.failAiPrune = true; });
  await page.getByRole('dialog').getByRole('button', { name: '执行清理', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: '操作结果未确认' })).toBeVisible();
  await expect(page.getByRole('button', { name: '清理过期 AI 历史', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('AI 历史保留天数')).toBeDisabled();
  await page.getByRole('button', { name: '重新读取 AI 保留策略', exact: true }).click();
  await expect(page.getByLabel('AI 历史保留天数')).toBeEnabled();
  await expect(page.getByRole('button', { name: '清理过期 AI 历史', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.maintenanceFixture.writes.filter(row => row.path.endsWith('/prune')).length)).toBe(1);
});

test('指标预览失败清除确认入口，离开页面不显示迟到成功', async ({ page }) => {
  await install(page);
  await page.getByRole('button', { name: '预览清理影响', exact: true }).click();
  await page.evaluate(() => { window.maintenanceFixture.failMetricPreview = true; });
  await page.getByRole('button', { name: '预览清理影响', exact: true }).click();
  await expect(page.getByText('指标预览失败', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '执行保留策略', exact: true })).toHaveCount(0);
  await page.evaluate(() => { window.maintenanceFixture.failMetricPreview = false; window.maintenanceFixture.holdMetricWrite = true; });
  await page.getByRole('button', { name: '预览清理影响', exact: true }).click();
  await page.getByRole('button', { name: '执行保留策略', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '执行清理', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!window.maintenanceFixture.releaseMetricWrite)).toBe(true);
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => window.maintenanceFixture.releaseMetricWrite());
  await expect(page.getByText('已清理 20 条过期指标', { exact: true })).toHaveCount(0);
  await page.goto('./#/settings?tab=maintenance');
  await expect(page.getByRole('heading', { name: '数据库容量与事件归档' })).toBeVisible();
  await expect(page.getByRole('button', { name: '执行保留策略', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

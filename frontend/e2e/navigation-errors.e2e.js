import { test, expect } from '@playwright/test';

async function failChunk(page) {
  let failing = true;
  await page.route('**/assets/CronTasksView-*.js', route => failing
    ? route.fulfill({ status: 503, contentType: 'text/plain', headers: { 'Cache-Control': 'no-store' }, body: 'temporary asset outage' })
    : route.continue());
  return () => { failing = false; };
}
async function failedNavigation(page) {
  const recover = await failChunk(page);
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await expect(page.locator('.navigation-error')).toHaveCount(0);
  await page.goto('./#/cron?filter=enabled');
  const notice = page.locator('.navigation-error');
  await expect(notice).toContainText('未能打开「定时任务」');
  return { notice, recover };
}

test('资源加载失败保留当前页，重复失败后可在新标签页恢复目标', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const { notice, recover } = await failedNavigation(page);
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await expect(notice).toContainText('未保存');
  await notice.getByRole('button', { name: '重试打开' }).click();
  await expect(notice.getByRole('button', { name: '重试打开' })).toBeEnabled();
  await expect(notice).toContainText('未能打开');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('navigation-failed-mobile.png') });
  recover();
  const newTab = page.waitForEvent('popup');
  await notice.getByRole('link', { name: '新标签页打开', exact: true }).click();
  const target = await newTab;
  await expect(target.getByRole('heading', { name: '定时任务', exact: true })).toBeVisible();
  await expect(target).toHaveURL(/#\/cron\?filter=enabled$/);
  await expect(target.locator('.navigation-error')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await target.close();
});

test('失败后可关闭提示并继续打开其他页面', async ({ page }) => {
  const { notice } = await failedNavigation(page);
  await notice.getByRole('button', { name: '关闭提示' }).click();
  await expect(notice).toHaveCount(0);
  await page.goto('./#/settings');
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test('直接进入页面时资源加载失败也有恢复提示', async ({ page }) => {
  const recover = await failChunk(page);
  await page.goto('./#/cron');
  await expect(page.locator('.navigation-error')).toContainText('未能打开「定时任务」');
  recover();
  const newTab = page.waitForEvent('popup');
  await page.locator('.navigation-error').getByRole('link', { name: '新标签页打开', exact: true }).click();
  const target = await newTab;
  await expect(target.getByRole('heading', { name: '定时任务', exact: true })).toBeVisible();
  await target.close();
});

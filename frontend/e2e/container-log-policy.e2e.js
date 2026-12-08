import { test, expect } from '@playwright/test';

test('日志增长风险保留未知状态，可筛选、复制配置并切换语言', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('./#/resources?tab=overview&view=logging');
  const panel = page.getByRole('region', { name: '日志增长风险', exact: true });
  await expect(panel.locator('.policy-row')).toHaveCount(5);
  await expect(panel.getByText('本次检查不完整，未覆盖和检查失败的容器仍需核对。')).toBeVisible();
  await panel.getByRole('combobox').selectOption('unbounded');
  await expect(panel.locator('.policy-row')).toHaveCount(1);
  await expect(panel.locator('.policy-row')).toContainText('wiki-api');
  await expect(panel.locator('.policy-row')).toContainText('exited');
  await panel.getByRole('button', { name: '复制配置示例' }).click();
  await expect(panel.getByRole('button', { name: '已复制' })).toBeVisible();
  await expect(panel.locator('pre')).toContainText('max-size: "10m"');
  await page.locator('.language-trigger').click();
  await page.locator('button[data-locale="en"]').click();
  const english = page.getByRole('region', { name: 'Log growth risk', exact: true });
  await expect(english.getByRole('heading', { name: 'Container log growth risk' })).toBeVisible();
  await english.getByRole('combobox').selectOption('unknown');
  await expect(english.locator('.policy-row')).toHaveCount(1);
  await expect(english.locator('.policy-row')).toContainText('worker');
  await expect(english.locator('.policy-row')).toContainText('Could not read container settings');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.evaluate(() => window.__previewUnsupported)).toEqual([]);
  expect(errors).toEqual([]);
});

import { test, expect } from '@playwright/test';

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

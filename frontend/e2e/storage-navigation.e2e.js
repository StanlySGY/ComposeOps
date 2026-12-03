import { test, expect } from '@playwright/test';

test('存储子视图跟随地址和浏览历史，完整备份与空间分析可以往返', async ({ page }) => {
  await page.goto('./#/resources');
  const views = page.getByRole('navigation', { name: '存储分析视图' });
  await expect(views.getByRole('button', { name: '清理建议', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => { location.hash = '/resources?view=directories'; });
  await expect(views.getByRole('button', { name: '目录与大文件', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('一级目录占用', { exact: true })).toBeVisible();
  await views.getByRole('button', { name: '清理历史', exact: true }).click();
  await expect(page).toHaveURL(/view=history/);
  await page.goBack();
  await expect(views.getByRole('button', { name: '目录与大文件', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: '完整备份与自动保留', exact: true }).click();
  await expect(page.locator('#maintenance-tab-backups')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.maintenance-backup-settings')).toBeVisible();
  await page.getByRole('link', { name: '查看存储空间', exact: true }).click();
  await expect(views.getByRole('button', { name: '目录与大文件', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/hostId=local/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('storage-backup-navigation.png') });
});

test('完整备份深链接先切换目标节点再读取备份', async ({ page }) => {
  await page.goto('./#/dashboard');
  await expect(page.locator('.app-header')).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const fixture = window.backupNavigation = { host: 'local', reads: [] };
    const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/hosts') return json({ hosts: [
        { id: 'local', name: '本机', type: 'local', active: fixture.host === 'local', status: 'online' },
        { id: 'remote', name: '备份节点', type: 'ssh', active: fixture.host === 'remote', status: 'online' },
      ] });
      if (path === '/api/v1/hosts/active' && init.method === 'PUT') {
        fixture.host = JSON.parse(init.body).hostId;
        return json({ activeHostId: fixture.host });
      }
      if (path === '/api/v1/maintenance/') {
        fixture.reads.push(fixture.host);
        return json({ hostId: fixture.host, containers: [], backups: [], tasks: [], settings: {} });
      }
      return original(input, init);
    };
    location.hash = '/maintenance?hostId=remote&tab=backups';
  });
  await expect(page.locator('.maintenance-backup-settings')).toBeVisible();
  expect(await page.evaluate(() => window.backupNavigation.reads)).toEqual(['remote']);
  await expect(page.getByRole('link', { name: '查看存储空间', exact: true })).toHaveAttribute('href', /hostId=remote/);
  await page.getByRole('button', { name: '切换 Docker 节点', exact: true }).click();
  await page.locator('.host-item').filter({ hasText: '本机' }).click();
  await expect(page).toHaveURL(/hostId=local/);
  await expect(page.getByRole('link', { name: '查看存储空间', exact: true })).toHaveAttribute('href', /hostId=local/);
  expect(await page.evaluate(() => window.backupNavigation.reads.at(-1))).toBe('local');
});

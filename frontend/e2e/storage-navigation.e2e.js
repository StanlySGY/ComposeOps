import { test, expect } from '@playwright/test';

test('宿主清理展示权限和删除引用证据，复制命令不会派发清理', async ({ page }) => {
  await page.goto('./#/dashboard');
  await expect(page.locator('.app-header')).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    window.housekeepingFixture = { writes: [], copied: '' };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.housekeepingFixture.copied = text; } } });
    window.fetch = async (input, init = {}) => {
      const pathname = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (init.method && init.method !== 'GET') window.housekeepingFixture.writes.push(pathname);
      const response = await original(input, init);
      if (pathname !== '/api/v1/ops/storage/analysis') return response;
      const body = await response.json();
      body.native.housekeeping = {
        collectedAt: Date.now(),
        snap: { status: 'ready', count: 1, bytes: 1048576, rows: [{ name: 'code', revision: '281', allocatedBytes: 1048576 }] },
        snapCache: { status: 'ready', count: 2, bytes: 8192, hardlinkedBytes: 4096 },
        apt: { status: 'permission_denied', count: null, bytes: null },
        journal: { status: 'partial', bytes: null, knownBytes: 2097152 },
        deletedLoops: { complete: true, rows: [{ device: '/dev/loop9', backingFile: '/var/lib/snapd/snaps/core26_750.snap' }] },
        commands: [{ id: 'snap-disabled', title: '清理已核对的旧 Snap 修订', consequence: '保留当前版本；旧修订无法直接回退。', script: 'sudo snap remove code --revision=281' }],
        measurementNote: '文件块占用不是可释放承诺。', protectedNote: '数据库、业务卷和回滚镜像保留。',
      };
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    };
    location.hash = '/resources';
  });
  const panel = page.getByRole('region', { name: '宿主缓存与系统清理' });
  await expect(panel.getByText('权限不足', { exact: true })).toBeVisible();
  await expect(panel.getByText('文件已删除，设备仍在引用', { exact: true })).toBeVisible();
  await panel.locator('.housekeeping-command summary').click();
  await panel.getByRole('button', { name: '复制命令', exact: true }).click();
  await expect(panel.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.housekeepingFixture.copied)).toBe('sudo snap remove code --revision=281');
  expect(await page.evaluate(() => window.housekeepingFixture.writes.filter(p => p.includes('/storage/')))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await panel.screenshot({ path: test.info().outputPath('host-housekeeping.png') });
});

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

import { test, expect } from '@playwright/test';

test('离开服务页取消卡片读取，返回时重新读取并丢弃迟到数据', async ({ page }) => {
  await page.goto('./#/dashboard');
  await expect(page.locator('.app-header')).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    window.cardReads = [];
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (/\/projects\/cache\/(webui|compose)$/.test(path)) {
        const entry = { path, aborted: false };
        window.cardReads.push(entry);
        init.signal?.addEventListener('abort', () => { entry.aborted = true; });
        return new Promise(resolve => {
          entry.release = () => resolve(new Response(JSON.stringify(path.endsWith('/webui')
            ? { links: [{ containerId: 'cache-redis', ports: [{ url: 'https://stale.example.invalid', port: 80 }] }] }
            : { content: 'services:\n  stale-api:\n    depends_on: [stale-db]\n' }), { headers: { 'content-type': 'application/json' } }));
        });
      }
      return original(input, init);
    };
  });
  await page.goto('./#/services?focus=cache');
  await expect(page.locator('#project-cache .project-detail')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.cardReads.length)).toBe(2);
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.cardReads.every(read => read.aborted))).toBe(true);
  await page.goto('./#/services?focus=cache');
  await expect(page.locator('#project-cache .project-detail')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.cardReads.length)).toBe(4);
  await page.evaluate(() => { window.cardReads.slice(0, 2).forEach(read => read.release()); });
  await expect(page.locator('#project-cache')).not.toContainText('stale-db');
  await expect(page.locator('#project-cache a[href*="stale.example.invalid"]')).toHaveCount(0);
});

async function install(page) {
  await page.goto('./#/dashboard'); await expect(page.locator('.app-header')).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const f = window.cardFixture = { active: 'local', calls: [], resolvers: [] };
    const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/hosts' && (!init.method || init.method === 'GET')) return json({ hosts: [
        { id: 'local', name: '原节点', type: 'local', active: f.active === 'local', status: 'online' },
        { id: 'second', name: '第二节点', type: 'ssh', active: f.active === 'second', status: 'online', host: 'fixture.invalid', port: 22 },
      ] });
      if (path === '/api/v1/hosts/active' && init.method === 'PUT') { f.active = JSON.parse(init.body).hostId; return json({ activeHostId: f.active }); }
      if (path === '/api/v1/projects/cache/services/redis/actions') {
        const index = f.calls.length; f.calls.push(JSON.parse(init.body));
        return new Promise(resolve => { f.resolvers[index] = () => resolve(json({ ok: true, service: 'redis', projectId: 'cache' })); });
      }
      return original(input, init);
    };
  });
  await page.goto('./#/services');
}

async function restart(page) {
  const card = page.locator('#project-cache');
  if (await card.locator('.service-project-card__toggle').getAttribute('aria-expanded') !== 'true') await card.locator('.service-project-card__toggle').click();
  const control = card.getByRole('group', { name: 'redis 服务级操作（作用于全部副本）', exact: true }).getByRole('button', { name: '重启', exact: true });
  await control.click();
  await page.getByRole('dialog', { name: '确认重启服务', exact: true }).getByRole('button', { name: '重启服务', exact: true }).click();
  return control;
}

for (const context of ['host', 'page']) test(`服务卡片 ${context} 切换后旧回执不误报成功或解锁新操作`, async ({ page }) => {
  await install(page); await restart(page);
  await expect.poll(() => page.evaluate(() => window.cardFixture.calls.length)).toBe(1);
  if (context === 'host') {
    await page.getByRole('button', { name: '切换 Docker 节点', exact: true }).click();
    await page.getByRole('button', { name: '刷新节点状态', exact: true }).click();
    await page.locator('.host-item').filter({ hasText: '第二节点' }).click();
    await expect(page.getByRole('button', { name: '切换 Docker 节点', exact: true })).toContainText('第二节点');
  } else {
    await page.goto('./#/dashboard');
    await expect(page.getByRole('heading', { name: '服务总览', exact: true })).toHaveCount(0);
    await page.goto('./#/services');
  }
  const control = await restart(page);
  await expect.poll(() => page.evaluate(() => window.cardFixture.calls.length)).toBe(2);
  await page.evaluate(() => window.cardFixture.resolvers[0]());
  await expect(control).toBeDisabled();
  await expect(page.getByText('服务 redis 已重启', { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.cardFixture.resolvers[1]());
  await expect(control).toBeEnabled();
  await expect(page.getByText('服务 redis 已重启', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.cardFixture.calls)).toEqual([{ action: 'restart' }, { action: 'restart' }]);
});

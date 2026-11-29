import { test, expect } from '@playwright/test';

test('离线预览使用真实源码回执契约并明确标示模拟结果', async ({ page }) => {
  await page.goto('./#/services');
  const card = page.locator('#project-cache');
  if (await card.locator('.service-project-card__toggle').getAttribute('aria-expanded') !== 'true') await card.locator('.service-project-card__toggle').click();
  await card.getByRole('button', { name: '更多操作', exact: true }).click();
  await card.getByRole('button', { name: '拉取源码并重建', exact: true }).click();
  await page.getByRole('dialog', { name: '拉取源码并重建', exact: true }).getByRole('button', { name: '拉取源码并重建', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await expect(drawer).toContainText('离线模拟源码部署完成，未连接 Git 或 Docker');
  await expect(drawer).toContainText('1 / 1 项结果已确认');
  await expect(page.getByRole('status', { name: '源码部署请求接收状态' })).toHaveCount(0);
});

test('离线预览关闭后的同身份请求只返回未执行记录，冲突仍拒绝', async ({ page }) => {
  await page.goto('./#/dashboard'); await expect(page.locator('.app-header')).toBeVisible();
  const result = await page.evaluate(async () => {
    const body = { requestId: '10000000-0000-4000-8000-000000000021', expectedHostId: 'local', confirmed: true };
    const post = (path, payload = body) => fetch('/api/v1' + path, { method: 'POST', body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } });
    const closed = await (await post('/projects/cache/source-deploy/receipt/close')).json();
    const late = await (await post('/projects/cache/source-deploy')).text();
    const conflict = await post('/projects/homepage/source-deploy');
    const read = await (await fetch('/api/v1/jobs/' + closed.id)).json();
    return { closed, late, conflict: conflict.status, read };
  });
  expect(result.closed.result.executionStarted).toBe(false);
  expect(result.late).toContain('"requestClosed":true'); expect(result.conflict).toBe(422);
  expect(result.read).toEqual(result.closed);
});

async function openPending(page, mode) {
  await page.goto('./#/dashboard'); await expect(page.locator('.app-header')).toBeVisible();
  await page.evaluate(mode => {
    const original = window.fetch;
    const f = window.sourceContextFixture = { posts: [], reads: [], authenticated: true, second: false, active: 'local' };
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/hosts' && (!init.method || init.method === 'GET')) return json({ hosts: [
        { id: 'local', name: '原节点', type: 'local', active: f.active === 'local', status: 'online' },
        { id: 'second', name: '第二节点', type: 'ssh', active: f.active === 'second', status: 'online', host: 'fixture.invalid', port: 22 },
      ] });
      if (path === '/api/v1/hosts/active' && init.method === 'PUT') { f.active = JSON.parse(init.body).hostId; return json({ activeHostId: f.active }); }
      if (path === '/api/v1/auth/logout') { f.authenticated = false; return json({ ok: true }); }
      if (path === '/api/v1/auth/login') { f.authenticated = f.second = true; return json({ ok: true }); }
      if (path === '/api/v1/auth/status') return json({ authenticated: f.authenticated, setupRequired: false,
        principal: f.authenticated ? { id: f.second ? 'second' : 'first', role: 'admin', enabled: true } : null });
      if (path === '/api/v1/projects/cache/source-deploy') {
        f.posts.push(JSON.parse(init.body));
        return new Promise(resolve => { window.resolveSourceContext = () => resolve(new Response(
          `data: ${JSON.stringify({ type: 'job', data: { jobId: 'source-' + f.posts[0].requestId } })}\n\n`,
          { headers: { 'Content-Type': 'text/event-stream' } })); });
      }
      if (path.startsWith('/api/v1/jobs/source-')) {
        f.reads.push(path);
        return json({ error: 'job_not_found', message: '原任务暂未可见' }, 404);
      }
      return original(input, init);
    };
    if (mode === 'storage') {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'composeops:pending-source-deployment-receipt') throw new DOMException('denied', 'SecurityError');
        return set.call(this, key, value);
      };
    }
  }, mode);
  await page.goto('./#/services');
  const card = page.locator('#project-cache');
  if (await card.locator('.service-project-card__toggle').getAttribute('aria-expanded') !== 'true') await card.locator('.service-project-card__toggle').click();
  await card.getByRole('button', { name: '更多操作', exact: true }).click();
  await card.getByRole('button', { name: '拉取源码并重建', exact: true }).click();
  await page.getByRole('dialog', { name: '拉取源码并重建', exact: true }).getByRole('button', { name: '拉取源码并重建', exact: true }).click();
}

test('源码部署在会话存储不可写时不派发请求', async ({ page }) => {
  await openPending(page, 'storage');
  await expect(page.getByText('浏览器无法保存任务查询信息，本次未提交。请允许本站使用会话存储后再试。', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.sourceContextFixture.posts.length)).toBe(0);
  expect(new URL(page.url()).hash).not.toContain('job=');
});

test('切换实际节点后迟到源码回执不覆盖新节点，原请求仍可查询', async ({ page }) => {
  await openPending(page, 'host');
  await expect.poll(() => page.evaluate(() => window.sourceContextFixture.posts.length)).toBe(1);
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await drawer.getByRole('button', { name: '关闭输出面板' }).click();
  await page.getByRole('button', { name: '切换 Docker 节点', exact: true }).click();
  await page.getByRole('button', { name: '刷新节点状态', exact: true }).click();
  await page.locator('.host-item').filter({ hasText: '第二节点' }).click();
  await expect(page.getByRole('button', { name: '切换 Docker 节点', exact: true })).toContainText('第二节点');
  await page.evaluate(() => window.resolveSourceContext()); await expect(drawer).toHaveCount(0);
  const notice = page.getByRole('status', { name: '源码部署请求接收状态' });
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: '重新查询任务', exact: true }).click();
  await expect(drawer).toContainText('暂未查到任务记录');
  expect(await page.evaluate(() => window.sourceContextFixture.posts.length)).toBe(1);
  expect(await page.evaluate(() => window.sourceContextFixture.posts[0].expectedHostId)).toBe('local');
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('composeops:pending-source-deployment-receipt')).hostId)).toBe('local');
});

test('退出换账号后丢弃迟到源码回执与旧查询入口', async ({ page }) => {
  await openPending(page, 'auth');
  await expect.poll(() => page.evaluate(() => window.sourceContextFixture.posts.length)).toBe(1);
  await page.getByRole('dialog', { name: /操作输出/ }).getByRole('button', { name: '关闭输出面板' }).click();
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
  await page.evaluate(() => window.resolveSourceContext());
  expect(await page.evaluate(() => sessionStorage.getItem('composeops:pending-source-deployment-receipt'))).toBeNull();
  await page.getByLabel('账号', { exact: true }).fill('second');
  await page.getByLabel('密码', { exact: true }).fill('synthetic-second-password');
  await page.getByRole('button', { name: '安全登录', exact: true }).click();
  await expect(page.locator('.app-header')).toBeVisible();
  await expect(page.getByRole('heading', { name: '服务总览', exact: true })).toBeVisible();
  await expect(page.getByRole('status', { name: '源码部署请求接收状态' })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: /操作输出/ })).toHaveCount(0);
  expect(new URL(page.url()).hash).not.toContain('job=');
  expect(await page.evaluate(() => window.sourceContextFixture.reads.length)).toBe(0);
  expect(await page.evaluate(() => window.sourceContextFixture.posts.length)).toBe(1);
});

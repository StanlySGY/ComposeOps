import { test, expect } from '@playwright/test';

async function install(page) {
  await page.goto('./#/dashboard'); await expect(page.locator('.app-header')).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const f = window.controlContext = { active: 'local', requests: [], controllers: [], cancelled: [], cancelResolvers: [], authenticated: true, second: false };
    const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    window.sendControl = (index, text, finish = false) => {
      const controller = f.controllers[index]; if (f.cancelled.includes(index)) return;
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'stdout', data: text })}\n\n`));
      if (finish) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"result","data":{"ok":true,"upgraded":true}}\n\ndata: {"type":"exit","data":{"code":0}}\n\n'));
        controller.close();
      }
    };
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
      if (path === '/api/v1/projects/cache/updates') return json({ hasUpdate: true, checkedAt: new Date().toISOString(),
        images: [{ service: 'redis', image: 'redis:7-alpine', status: 'update_available', hasUpdate: true }] });
      if (/\/projects\/cache\/(actions|env\/apply|upgrade)$/.test(path)) {
        const index = f.requests.length; f.requests.push({ ...JSON.parse(init.body), path, hostId: f.active });
        return new Response(new ReadableStream({
          start(controller) { f.controllers[index] = controller; },
          // Hold cancellation completion until a new operation is already running.
          cancel() { f.cancelled.push(index); return new Promise(resolve => { f.cancelResolvers[index] = resolve; }); },
        }), { headers: { 'content-type': 'text/event-stream' } });
      }
      return original(input, init);
    };
  });
  await page.goto('./#/services');
}

async function startControl(page, kind = 'restart') {
  const card = page.locator('#project-cache');
  if (await card.locator('.service-project-card__toggle').getAttribute('aria-expanded') !== 'true') await card.locator('.service-project-card__toggle').click();
  if (kind === 'env') {
    await card.getByRole('button', { name: '环境变量', exact: true }).click();
    await page.getByRole('button', { name: '保存并应用', exact: true }).click();
    await page.getByRole('button', { name: '确认保存并重建', exact: true }).click();
    return;
  }
  if (kind === 'upgrade') {
    // The update overview links to the same modal through this supported query.
    await page.goto('./#/services?upgrade=cache');
    await page.getByRole('button', { name: /升级所选服务/ }).click();
    await page.getByRole('dialog', { name: '确认升级所选服务', exact: true }).getByRole('button', { name: '拉取并重建', exact: true }).click();
    return;
  }
  const menu = card.getByRole('button', { name: '更多操作', exact: true });
  if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
  await card.getByRole('button', { name: '重启项目', exact: true }).click();
  await page.getByRole('dialog', { name: '重启项目', exact: true }).getByRole('button', { name: '重启项目', exact: true }).click();
}

async function changeContext(page, context) {
  if (context === 'host') {
    await page.getByRole('button', { name: '切换 Docker 节点', exact: true }).click();
    await page.getByRole('button', { name: '刷新节点状态', exact: true }).click();
    await page.locator('.host-item').filter({ hasText: '第二节点' }).click();
    await expect(page.getByRole('button', { name: '切换 Docker 节点', exact: true })).toContainText('第二节点');
  } else if (context === 'page') {
    await page.goto('./#/dashboard');
    await expect(page.getByRole('heading', { name: '服务总览', exact: true })).toHaveCount(0);
    await page.goto('./#/services');
    await expect(page.getByRole('heading', { name: '服务总览', exact: true })).toBeVisible();
  } else {
    await page.getByRole('button', { name: '退出登录', exact: true }).click();
    await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
    await page.getByLabel('账号', { exact: true }).fill('second');
    await page.getByLabel('密码', { exact: true }).fill('synthetic-second-password');
    await page.getByRole('button', { name: '安全登录', exact: true }).click();
    await expect(page.getByRole('heading', { name: '服务总览', exact: true })).toBeVisible();
  }
}

for (const kind of ['restart', 'env', 'upgrade']) for (const context of ['host', 'page', 'auth']) {
  test(`${kind} 操作在 ${context} 变化后丢弃旧输出与旧收尾，新操作继续执行`, async ({ page }) => {
    await install(page); await startControl(page, kind);
    await expect.poll(() => page.evaluate(() => window.controlContext.requests.length)).toBe(1);
    const drawer = page.getByRole('dialog', { name: /操作输出/ });
    await page.evaluate(() => window.sendControl(0, 'OLD_INITIAL\n'));
    await expect(drawer).toContainText('OLD_INITIAL');
    await drawer.getByRole('button', { name: '关闭输出面板' }).click();
    // Closing the drawer alone does not abort observation or stop the server.
    expect(await page.evaluate(() => window.controlContext.cancelled)).toEqual([]);
    await changeContext(page, context);
    await startControl(page, kind);
    await expect.poll(() => page.evaluate(() => window.controlContext.requests.length)).toBe(2);
    await page.evaluate(() => { window.sendControl(1, 'NEW_RUNNING\n'); window.sendControl(0, 'OLD_LATE\n', true); });
    await expect.poll(() => page.evaluate(() => window.controlContext.cancelled)).toContain(0);
    await page.evaluate(() => window.controlContext.cancelResolvers[0]());
    await expect(drawer).toContainText('NEW_RUNNING');
    await expect(drawer).not.toContainText('OLD_LATE');
    await expect(drawer.locator('.operation-result')).toHaveAttribute('data-state', 'running');
    await page.evaluate(() => window.sendControl(1, 'NEW_DONE\n', true));
    await expect(drawer.locator('.operation-result')).toHaveAttribute('data-state', 'success');
    await expect(drawer).not.toContainText('当前节点已切换');
    expect(await page.evaluate(() => window.controlContext.requests.length)).toBe(2);
  });
}

test('普通操作连接中断不虚构退出码', async ({ page }) => {
  await install(page); await startControl(page);
  await expect.poll(() => page.evaluate(() => window.controlContext.requests.length)).toBe(1);
  await page.evaluate(() => window.controlContext.controllers[0].error(new Error('synthetic connection lost')));
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await expect(drawer).toContainText('未能完整接收操作结果，请核对服务实际状态');
  await expect(drawer.locator('.operation-result')).toHaveAttribute('data-state', 'unknown');
  await expect(drawer.getByLabel('命令退出状态')).toHaveCount(0);
  await expect(drawer).not.toContainText('[退出码 1]');
});

for (const code of [null, 143]) test(`镜像升级结果未知 ${code} 保留核对提示且后续操作状态独立`, async ({ page }) => {
  await install(page); await startControl(page, 'upgrade');
  await expect.poll(() => page.evaluate(() => window.controlContext.requests.length)).toBe(1);
  await page.evaluate(code => {
    const controller = window.controlContext.controllers[0];
    for (const frame of [{ type: 'exit', data: { code } }, { type: 'result', data: { ok: false, outcomeUnknown: true, phase: 'up', message: '容器重建结果未确认，请勿重复提交' } }]) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`));
    }
    controller.close();
  }, code);
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await expect(drawer.locator('.operation-result')).toHaveAttribute('data-state', 'unknown');
  await expect(drawer.locator('.operation-result')).toContainText('请勿重复提交');
  if (code !== null) await expect(drawer.getByLabel('命令退出状态')).toContainText(String(code));
  await drawer.getByRole('button', { name: '关闭输出面板' }).click();
  await expect(page.locator('.operation-receipt')).toHaveAttribute('data-state', 'unknown');
  expect(await page.evaluate(() => window.controlContext.requests.length)).toBe(1);
  // A separately confirmed action gets a fresh result state; no automatic retry.
  await startControl(page, 'restart');
  await expect.poll(() => page.evaluate(() => window.controlContext.requests.length)).toBe(2);
  await page.evaluate(() => window.sendControl(1, 'NEW_DONE\n', true));
  await expect(drawer.locator('.operation-result')).toHaveAttribute('data-state', 'success');
});

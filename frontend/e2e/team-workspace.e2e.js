import { test, expect } from '@playwright/test';
async function install(page, flags = {}) {
  await page.addInitScript(flags => {
    let transport = window.fetch;
    const f = window.memberFixture = { role: 'operator', listFail: false, logsFail: false, unavailable: false, actionOk: true, actions: [], passwordCalls: 0, holdPassword: false, ...flags };
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    const intercepted = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/auth/status') return json({ authenticated: true, setupRequired: false, principal: { id: 'synthetic-member', username: 'operator', displayName: '合成运维成员', role: f.role, enabled: true } });
      if (path === '/api/v1/team/agent/runs') return json({ runs: [] });
      if (path === '/api/v1/team/projects') return f.listFail ? json({ message: '合成授权读取失败' }, 503) : json({
        projects: f.unavailable ? [] : [{ id: 'p', hostId: 'h', hostName: '合成节点', projectName: '合成应用', groupName: '验收组', containers: [{ id: 'c', service: 'web', state: 'running', status: 'Up', image: 'synthetic:v1' }] }],
        unavailable: f.unavailable ? [{ hostId: 'h', message: '合成节点离线' }] : [],
      });
      if (path.endsWith('/containers/c/logs')) return f.logsFail ? json({ message: '合成日志读取失败' }, 503) : json({ logs: '最新合成日志', truncated: true });
      if (path.endsWith('/containers/c/action')) { f.actions.push(JSON.parse(init.body)); return json({ ok: f.actionOk, verification: f.actionOk ? '容器运行状态已核对' : '容器状态未达到预期，请检查日志' }); }
      if (path === '/api/v1/auth/password') {
        ++f.passwordCalls; if (f.holdPassword) await new Promise(resolve => { f.finishPassword = resolve; }); return json({ ok: true });
      }
      return transport(input, init);
    };
    Object.defineProperty(window, 'fetch', { configurable: true, get: () => intercepted, set: next => { transport = next; } });
  }, flags);
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '我的服务' })).toBeVisible();
}
test('授权读取失败和离线节点不误导为未分配，恢复后可查看日志', async ({ page }) => {
  await install(page, { listFail: true }); await expect(page.getByRole('alert')).toContainText('合成授权读取失败');
  await expect(page.getByText('暂无可访问的纳管项目。', { exact: false })).toHaveCount(0);
  await page.evaluate(() => { window.memberFixture.listFail = false; window.memberFixture.unavailable = true; }); await page.getByRole('button', { name: '刷新状态' }).click();
  await expect(page.getByText('h：合成节点离线')).toBeVisible(); await expect(page.getByText('请联系管理员分配', { exact: false })).toHaveCount(0);
  await page.evaluate(() => { window.memberFixture.unavailable = false; }); await page.getByRole('button', { name: '刷新状态' }).click();
  await expect(page.getByRole('heading', { name: '合成应用' })).toBeVisible();
});
test('日志错误独立重试并显示截断，容器验收失败保持错误样式', async ({ page }, testInfo) => {
  await install(page, { logsFail: true, actionOk: false }); await page.getByRole('button', { name: '日志', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'web 日志' }); await expect(dialog.getByRole('alert')).toContainText('合成日志读取失败');
  await page.evaluate(() => { window.memberFixture.logsFail = false; }); await dialog.getByRole('button', { name: '重新读取日志' }).click();
  await expect(dialog.locator('pre')).toHaveText('最新合成日志'); await expect(dialog).toContainText('日志已截断');
  await dialog.getByRole('button', { name: '关闭', exact: true }).click(); await page.getByRole('button', { name: '重启', exact: true }).click();
  await page.getByRole('dialog', { name: '确认容器操作' }).getByRole('button', { name: '重启', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('容器状态未达到预期'); await expect(page.locator('.alert-success')).toHaveCount(0);
  await page.getByRole('button', { name: '刷新状态' }).click(); await expect(page.getByRole('alert')).toContainText('容器状态未达到预期');
  expect(await page.evaluate(() => window.memberFixture.actions.length)).toBe(1);
  await page.screenshot({ path: testInfo.outputPath('member-workspace.png'), fullPage: true });
});
test('本人改密锁定表单且只发送一次，同身份凭据更新后清空草稿', async ({ page }) => {
  await install(page, { holdPassword: true }); await page.getByRole('button', { name: '修改密码', exact: true }).click();
  await page.getByLabel('当前密码', { exact: true }).fill('synthetic-old-password'); await page.getByLabel('新密码', { exact: true }).fill('synthetic-new-password');
  await page.getByRole('button', { name: '保存新密码', exact: true }).click(); await expect(page.getByLabel('当前密码', { exact: true })).toBeDisabled();
  await page.getByLabel('当前密码', { exact: true }).locator('..').dispatchEvent('submit');
  expect(await page.evaluate(() => window.memberFixture.passwordCalls)).toBe(1);
  await page.evaluate(() => { window.memberFixture.finishPassword(); }); await expect(page.getByText('密码已更新', { exact: true })).toBeVisible();
  await expect(page.getByLabel('当前密码', { exact: true })).toHaveCount(0); await expect(page.locator('.runtime-error-bar')).toHaveCount(0);
});

import { test, expect } from '@playwright/test';
async function install(page, flags = {}) {
  await page.goto('./#/dashboard'); await expect(page.locator('.app-header')).toBeVisible();
  await page.evaluate(flags => {
    const original = window.fetch;
    const f = window.teamFixture = { listFail: false, catalogFail: false, saveFail: false, holdSave: false, writes: [], reads: 0, ...flags };
    const member = { id: 'alice', revision: 1, username: 'alice', displayName: '合成成员', role: 'viewer', enabled: true, grants: [{ hostId: 'offline', projectId: 'old' }] };
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/team/accounts') {
        if (init.method === 'PUT') {
          f.writes.push(JSON.parse(init.body));
          if (f.holdSave) await new Promise(resolve => { f.finishSave = resolve; });
          if (f.saveFail) throw new TypeError('Failed to fetch');
          return json({ account: { ...member, ...f.writes.at(-1), revision: 2 } });
        }
        ++f.reads; return f.listFail ? json({ message: '合成成员列表失败' }, 503) : json({ accounts: [member] });
      }
      if (path === '/api/v1/team/catalog') return f.catalogFail ? json({ message: '合成项目目录失败' }, 503) : json({ complete: true, projects: [{ id: 'app', projectName: '合成项目', hostId: 'local', hostName: '本机', managed: true }] });
      return original(input, init);
    };
  }, flags);
  await page.goto('./#/settings?tab=team'); await expect(page.getByRole('heading', { name: '成员与项目权限' })).toBeVisible();
}
test('列表与目录失败可分别重试，离线授权不会丢失', async ({ page }, testInfo) => {
  await install(page, { listFail: true, catalogFail: true });
  await expect(page.getByRole('alert')).toContainText('合成成员列表失败'); await expect(page.getByText('还没有成员。', { exact: false })).toHaveCount(0);
  await page.evaluate(() => { window.teamFixture.listFail = false; }); await page.getByRole('button', { name: '重新读取成员' }).click();
  await page.getByRole('button', { name: '编辑权限' }).click(); const dialog = page.getByRole('dialog', { name: '编辑成员权限' });
  await expect(dialog).toContainText('合成项目目录失败'); await expect(dialog.getByLabel('offline / old（暂不可达或已移除）')).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath('permission-editor.png'), fullPage: true });
  await page.evaluate(() => { window.teamFixture.catalogFail = false; }); await dialog.getByRole('button', { name: '重试项目目录' }).click();
  await dialog.getByLabel('本机 / 合成项目', { exact: true }).check(); await dialog.getByRole('button', { name: '保存成员与权限' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.teamFixture.writes[0].grants)).toEqual([{ hostId: 'offline', projectId: 'old' }, { hostId: 'local', projectId: 'app' }]);
});
test('保存期间锁表单和关闭入口，写入成功后只重试读取', async ({ page }) => {
  await install(page, { holdSave: true }); await page.getByRole('button', { name: '编辑权限' }).click();
  const dialog = page.getByRole('dialog', { name: '编辑成员权限' }); await dialog.getByRole('button', { name: '保存成员与权限' }).click();
  await expect(dialog.getByLabel('账号', { exact: true })).toBeDisabled(); await expect(dialog.getByLabel('关闭', { exact: true })).toBeDisabled();
  await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
  await dialog.locator('form').dispatchEvent('submit'); expect(await page.evaluate(() => window.teamFixture.writes.length)).toBe(1);
  await page.evaluate(() => { window.teamFixture.listFail = true; window.teamFixture.finishSave(); });
  await expect(dialog).toHaveCount(0); await expect(page.getByText('成员权限已保存；该成员的旧登录会话已失效。')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('合成成员列表失败');
  await page.evaluate(() => { window.teamFixture.listFail = false; }); await page.getByRole('button', { name: '重新读取成员' }).click();
  await expect(page.getByText('合成成员', { exact: true })).toBeVisible(); expect(await page.evaluate(() => window.teamFixture.writes.length)).toBe(1);
});
test('未知写入结果只允许核对，离开缓存页清除敏感草稿', async ({ page }) => {
  await install(page, { saveFail: true }); await page.getByRole('button', { name: '编辑权限' }).click();
  const dialog = page.getByRole('dialog', { name: '编辑成员权限' }); await dialog.getByRole('button', { name: '保存成员与权限' }).click();
  await expect(dialog).toContainText('保存结果未确认'); await expect(dialog.getByRole('button', { name: '保存成员与权限' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '关闭并核对成员' }).click(); expect(await page.evaluate(() => window.teamFixture.writes.length)).toBe(1);
  await page.getByRole('button', { name: '编辑权限' }).click(); await dialog.getByLabel('重置密码（留空保留）').fill('synthetic-password');
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.goto('./#/settings?tab=team'); await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '编辑权限' }).click(); await expect(dialog.getByLabel('重置密码（留空保留）')).toHaveValue('');
  await expect(page.locator('.runtime-error-bar')).toHaveCount(0);
});

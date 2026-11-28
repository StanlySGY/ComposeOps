import { test, expect } from '@playwright/test';

async function install(page) {
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const fixture = window.telemetryFixture = { credentials: [], writes: [], failCreate: false, failRead: false, holdCreate: false, release: null };
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname, method = init.method || 'GET';
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/v1/sre/targets') return json({ targets: [{ hostId: 'local', projectId: 'synthetic-app', projectName: '验收应用', services: ['web'] }] });
      if (path === '/api/v1/sre/telemetry/credentials') {
        if (method === 'GET') return fixture.failRead ? json({ message: '凭据目录暂不可用' }, 503) : json({ credentials: fixture.credentials });
        fixture.writes.push(JSON.parse(init.body));
        const credential = { id: 'synthetic-credential', name: '浏览器验收凭据', hostId: 'local', projectId: 'synthetic-app', services: ['web'], enabled: true };
        fixture.credentials = [credential];
        if (fixture.holdCreate) await new Promise(resolve => { fixture.release = resolve; });
        return fixture.failCreate ? json({ message: '创建响应中断' }, 503) : json({ token: 'synthetic-one-time-token', credential });
      }
      return original(input, init);
    };
  });
  await page.goto('./#/reliability?tab=telemetry');
  await page.getByRole('button', { name: '创建接入凭据', exact: true }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('凭据名称').fill('浏览器验收凭据');
  await form.getByLabel('节点与应用').selectOption('local:synthetic-app');
  await form.getByLabel('web', { exact: true }).check();
}

test('创建响应丢失后必须先核对现有凭据，不重复提交', async ({ page }) => {
  await install(page);
  await page.evaluate(() => { window.telemetryFixture.failCreate = true; });
  await page.getByRole('dialog').getByRole('button', { name: '创建凭据', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: '操作结果未确认' })).toBeVisible();
  await expect(page.getByRole('dialog').getByLabel('凭据名称')).toBeDisabled();
  await expect(page.getByRole('button', { name: '创建凭据', exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('telemetry-unknown.png'), fullPage: true });
  await page.getByRole('button', { name: '关闭并核对凭据', exact: true }).click();
  await expect(page.getByRole('heading', { name: '浏览器验收凭据', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '停用该凭据', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => window.telemetryFixture.writes.length)).toBe(1);
});

test('创建成功后的刷新失败保留一次性密钥，离开页面后清除', async ({ page }) => {
  await install(page);
  await page.evaluate(() => { window.telemetryFixture.failRead = true; });
  await page.getByRole('dialog').getByRole('button', { name: '创建凭据', exact: true }).click();
  await expect(page.getByLabel('遥测接入凭据')).toHaveValue('synthetic-one-time-token');
  await expect(page.getByText('接入凭据已创建。', { exact: true })).toBeVisible();
  await page.getByRole('dialog', { name: '遥测凭据（仅显示一次）', exact: true }).getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: '凭据目录暂不可用' })).toBeVisible();
  await expect(page.getByRole('button', { name: '创建接入凭据', exact: true })).toBeDisabled();
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => { window.telemetryFixture.failRead = false; });
  await page.goto('./#/reliability?tab=telemetry');
  await expect(page.getByRole('button', { name: '创建接入凭据', exact: true })).toBeEnabled();
  await expect(page.getByLabel('遥测接入凭据')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('离开页面后迟到密钥不会出现，返回重新读取凭据目录', async ({ page }) => {
  await install(page);
  await page.evaluate(() => { window.telemetryFixture.holdCreate = true; });
  await page.getByRole('dialog').getByRole('button', { name: '创建凭据', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!window.telemetryFixture.release)).toBe(true);
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => window.telemetryFixture.release());
  await expect(page.getByLabel('遥测接入凭据')).toHaveCount(0);
  await page.goto('./#/reliability?tab=telemetry');
  await expect(page.getByRole('heading', { name: '浏览器验收凭据', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '创建接入凭据', exact: true })).toBeEnabled();
  await expect(page.getByLabel('遥测接入凭据')).toHaveCount(0);
  expect(await page.evaluate(() => window.telemetryFixture.writes.length)).toBe(1);
});

import { test, expect } from '@playwright/test';

async function install(page) {
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const profile = { id: 'synthetic-sre', version: 1, hostId: 'local', projectId: 'synthetic-app', projectName: '验收应用', serviceName: 'web', enabled: true,
      config: { url: 'https://example.test/health', expectedStatus: 200, timeoutMs: 3000, maxLatencyMs: 1000, failureThreshold: 3, targetPercent: 99.9, windowDays: 7 },
      statistics: { observedAvailabilityPercent: 99, coveragePercent: 95, unknownMs: 30000, samples: 50, budgetRemainingMs: -1000 }, policy: null };
    const fixture = window.reliabilityFixture = { profile, writes: [], failRead: false, failSave: false, holdAuthorization: false, release: null };
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname, method = init.method || 'GET';
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/v1/sre/profiles' && method === 'GET') return fixture.failRead ? json({ message: '目标目录读取失败' }, 503) : json({ profiles: [fixture.profile], insights: {} });
      if (path === '/api/v1/sre/profiles/synthetic-sre' && method === 'PUT') {
        const body = JSON.parse(init.body); fixture.writes.push({ path, body });
        Object.assign(fixture.profile, { config: body.config, enabled: body.enabled, version: fixture.profile.version + 1 });
        return fixture.failSave ? json({ message: '目标保存响应中断' }, 503) : json({ profile: fixture.profile });
      }
      if (path === '/api/v1/sre/profiles/synthetic-sre/autonomy' && method === 'PUT') {
        const body = JSON.parse(init.body); fixture.writes.push({ path, body });
        if (body.profileVersion !== fixture.profile.version) return json({ message: '应用目标版本已变化，请重新审阅' }, 409);
        fixture.profile.policy = { ...body, id: 'synthetic-policy', version: 1 };
        if (fixture.holdAuthorization) await new Promise(resolve => { fixture.release = resolve; });
        return json({ policy: fixture.profile.policy });
      }
      return original(input, init);
    };
  });
  await page.goto('./#/reliability');
  await expect(page.getByRole('heading', { name: '验收应用 / web', exact: true })).toBeVisible();
}
async function review(page) {
  await page.getByRole('button', { name: '审阅自动授权', exact: true }).click();
  await page.getByRole('button', { name: '核对并继续', exact: true }).click();
  return page.getByRole('dialog', { name: '启用有界自动重启', exact: true });
}

test('保存响应丢失后冻结旧表单，核对已保存版本再继续', async ({ page }) => {
  await install(page);
  await page.getByRole('button', { name: '编辑目标', exact: true }).click();
  await page.getByLabel('HTTP 健康检查地址').fill('https://example.test/ready');
  await page.evaluate(() => { window.reliabilityFixture.failSave = true; });
  await page.getByRole('button', { name: '保存目标', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('结果未确认');
  await expect(page.getByLabel('HTTP 健康检查地址')).toBeDisabled();
  await expect(page.getByRole('button', { name: '保存目标', exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('reliability-unknown.png'), fullPage: true });
  await page.getByRole('button', { name: '关闭并核对目标', exact: true }).click();
  await expect(page.getByText('https://example.test/ready', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '编辑目标', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => window.reliabilityFixture.writes.length)).toBe(1);
});

test('旧目标版本授权被拒绝，刷新后重新审阅精确版本', async ({ page }) => {
  await install(page); const dialog = await review(page);
  await expect(dialog).toContainText('目标版本 1');
  await page.evaluate(() => { window.reliabilityFixture.profile.version = 2; });
  await dialog.getByRole('button', { name: '确认授权', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('应用目标版本已变化');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: '审阅自动授权', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => window.reliabilityFixture.writes[0].body.profileVersion)).toBe(1);
  await page.getByRole('button', { name: '刷新数据', exact: true }).click();
  const renewed = await review(page); await expect(renewed).toContainText('目标版本 2');
  await renewed.getByRole('button', { name: '确认授权', exact: true }).click();
  await expect(page.getByText('预授权生效', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.reliabilityFixture.writes[1].body.profileVersion)).toBe(2);
});

test('保存后的刷新失败保留成功提示与旧快照，暂停新的写入', async ({ page }) => {
  await install(page); await page.getByRole('button', { name: '编辑目标', exact: true }).click();
  await page.evaluate(() => { window.reliabilityFixture.failRead = true; });
  await page.getByRole('button', { name: '保存目标', exact: true }).click();
  await expect(page.getByText('应用目标已保存，自动授权需要独立确认。', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('目标目录读取失败');
  await expect(page.getByRole('button', { name: '审阅自动授权', exact: true })).toBeDisabled();
  await expect(page.getByText(/当前为上次读取的目标/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('离开页面后的授权响应不会在其他页面弹成功提示', async ({ page }) => {
  await install(page); const dialog = await review(page);
  await page.evaluate(() => { window.reliabilityFixture.holdAuthorization = true; });
  await dialog.getByRole('button', { name: '确认授权', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!window.reliabilityFixture.release)).toBe(true);
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => window.reliabilityFixture.release());
  await expect(page.getByText('应用自动处置授权已保存。', { exact: true })).toHaveCount(0);
  await page.goto('./#/reliability'); await expect(page.getByText('预授权生效', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => window.reliabilityFixture.writes.length)).toBe(1);
});

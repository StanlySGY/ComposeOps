import { test, expect } from '@playwright/test';

async function install(page) {
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const fixture = window.oncallFixture = { writes: 0, failRead: false, failWrite: false, malformed: false, hold: false, release: null };
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname, method = init.method || 'GET';
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/v1/incidents/demo-incident' && method === 'GET' && fixture.failRead) return json({ message: 'synthetic 详情暂不可用' }, 503);
      if (path.includes('/ops-tickets/demo-incident/effects/') && path.endsWith('/cancel') && method === 'POST') {
        fixture.writes++;
        const result = await original(input, init);
        if (fixture.hold) await new Promise(resolve => { fixture.release = resolve; });
        if (fixture.failWrite) return json({ message: 'synthetic 取消回执丢失' }, 503);
        if (fixture.malformed) return json({});
        return result;
      }
      return original(input, init);
    };
  });
  await page.goto('./#/oncall?incident=demo-incident'); await page.getByRole('button', { name: '生成重启处置', exact: true }).click();
  await expect(page.getByRole('button', { name: '审阅并批准', exact: true })).toBeEnabled();
}
test('详情读取失败保留旧证据并阻止审批，恢复后可重新审阅', async ({ page }) => {
  await install(page); await page.evaluate(() => { window.oncallFixture.failRead = true; });
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByText(/当前展示上次读取快照/)).toBeVisible();
  await expect(page.getByRole('button', { name: '审阅并批准', exact: true })).toBeDisabled();
  await expect(page.getByText('容器异常退出（离线示例）', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('oncall-stale.png'), fullPage: true });
  await page.evaluate(() => { window.oncallFixture.failRead = false; });
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByRole('button', { name: '审阅并批准', exact: true })).toBeEnabled();
});
for (const mode of ['failWrite', 'malformed']) test('取消' + mode + '后核对服务端状态，不能重复提交', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message)); await install(page);
  await page.evaluate(key => { window.oncallFixture[key] = true; }, mode);
  await page.getByRole('button', { name: '取消处置', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: '操作结果未确认' })).toBeVisible();
  await expect(page.getByRole('button', { name: '取消处置', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '核对最新状态', exact: true }).click();
  await expect(page.getByText('已取消', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '取消处置', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.oncallFixture.writes)).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true); expect(errors).toEqual([]);
});
test('取消成功后刷新失败仍明确成功回执，旧按钮禁止操作', async ({ page }) => {
  await install(page); await page.evaluate(() => { window.oncallFixture.failRead = true; });
  await page.getByRole('button', { name: '取消处置', exact: true }).click();
  await expect(page.getByText('处置已取消。', { exact: true })).toBeVisible();
  await expect(page.getByText(/当前展示上次读取快照/)).toBeVisible();
  await expect(page.getByRole('button', { name: '取消处置', exact: true })).toBeDisabled();
  await expect(page.getByText(/操作结果未确认/)).toHaveCount(0);
});
test('离开值守页后迟到回执不显示，返回读取实际处置状态', async ({ page }) => {
  await install(page); await page.evaluate(() => { window.oncallFixture.hold = true; });
  await page.getByRole('button', { name: '取消处置', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!window.oncallFixture.release)).toBe(true);
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => window.oncallFixture.release());
  await page.goto('./#/oncall?incident=demo-incident');
  await expect(page.getByText('已取消', { exact: true })).toBeVisible(); await expect(page.getByText('处置已取消。', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.oncallFixture.writes)).toBe(1);
});
test('总览对过期观测明确降级，人工关闭事件不再作为待处理入口', async ({ page }) => {
  await page.goto('./#/settings');
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/incidents') return new Response(JSON.stringify({
        incidents: [{ id: 'synthetic-closed', title: '已退役的旧故障', projectName: '合成退役项目', status: 'closed', closedAt: new Date().toISOString() }],
        observer: { running: true, last: { checkedAt: new Date(Date.now() - 120000).toISOString() } },
      }), { headers: { 'Content-Type': 'application/json' } });
      return original(input, init);
    };
  });
  await page.goto('./#/dashboard');
  const summary = page.getByRole('region', { name: 'AI 值守概况' });
  await expect(summary.getByText(/观测已过期或不完整/)).toBeVisible();
  await expect(summary.getByText('合成退役项目', { exact: true })).toHaveCount(0);
});

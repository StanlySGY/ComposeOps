import { test, expect } from '@playwright/test';

async function install(page) {
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const fixture = window.correlationFixture = { fail: false, malformed: false, hold: false, release: null, calls: 0 };
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/incidents/demo-incident/correlation') {
        fixture.calls++;
        if (fixture.hold) await new Promise(resolve => { fixture.release = resolve; });
        const now = Date.now();
        const body = fixture.fail ? { message: 'synthetic 关联暂不可用' } : fixture.malformed ? { scope: null, timeline: [null] } : {
          scope: { hostId: 'local', projectId: 'synthetic-app' }, start: now - 3600000, end: now, collectedAt: now,
          gaps: ['这是隔离验收数据'], dependencies: [], hypotheses: [], traces: [], limitations: '采集快照，不推断因果。',
          timeline: [{ id: 'live-logs:synthetic', kind: 'logs_snapshot', at: now, serviceName: 'web', summary: '验收最新故障日志', data: { logs: 'LAST-REAL-FAILURE', truncated: true, timestampMeaning: 'collected_at' } }],
        };
        return new Response(JSON.stringify(body), { status: fixture.fail ? 503 : 200, headers: { 'Content-Type': 'application/json' } });
      }
      return original(input, init);
    };
  });
  await page.goto('./#/oncall?incident=demo-incident');
  await page.getByRole('button', { name: '关联日志、指标与依赖' }).click();
  await expect(page.getByText('验收最新故障日志', { exact: true })).toBeVisible();
}

test('日志来源明确截断和采集时间，刷新失败标记上次快照', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await install(page);
  await page.getByRole('button', { name: '查看来源 live-logs:synthetic', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '关联来源证据', exact: true });
  await expect(dialog.getByText('日志已截断，仅展示脱敏后的最新尾部。', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/不是日志原始发生时间/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('correlation-source.png'), fullPage: true });
  await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();
  await page.evaluate(() => { window.correlationFixture.fail = true; });
  await page.getByRole('button', { name: '刷新关联证据', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'synthetic 关联暂不可用' })).toBeVisible();
  await expect(page.getByText(/当前展示上次采集快照/)).toBeVisible();
  await expect(page.getByText('验收最新故障日志', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  expect(errors).toEqual([]);
});

test('畸形关联结果保留旧证据并支持重新采集恢复', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await install(page); await page.evaluate(() => { window.correlationFixture.malformed = true; });
  await page.getByRole('button', { name: '刷新关联证据', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: '关联结果不完整' })).toBeVisible();
  await expect(page.getByText('验收最新故障日志', { exact: true })).toBeVisible();
  await page.evaluate(() => { window.correlationFixture.malformed = false; });
  await page.getByRole('button', { name: '刷新关联证据', exact: true }).click();
  await expect(page.getByText(/当前展示上次采集快照/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('离开故障页后迟到关联不会显示，返回需显式采集', async ({ page }) => {
  await install(page); await page.evaluate(() => { window.correlationFixture.hold = true; });
  await page.getByRole('button', { name: '刷新关联证据', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!window.correlationFixture.release)).toBe(true);
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => window.correlationFixture.release());
  await page.goto('./#/oncall?incident=demo-incident');
  await expect(page.getByRole('button', { name: '关联日志、指标与依赖' })).toBeVisible();
  await expect(page.getByText('验收最新故障日志', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.correlationFixture.calls)).toBe(2);
});

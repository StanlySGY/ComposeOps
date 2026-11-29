import { test, expect } from '@playwright/test';

async function installMetrics(page) {
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch, streams = new Set(), encoder = new TextEncoder();
    window.metricFixture = { send(cpu, memory) {
      for (const stream of streams) stream.enqueue(encoder.encode(`data: ${JSON.stringify({
        type: 'stats', projectId: 'cache', data: [{ containerId: 'demo-redis', cpuPercent: cpu,
          cpuReady: cpu !== null, memUsageMB: memory, memPercent: memory, memReady: memory !== null }], ts: Date.now(),
      })}\n\n`));
    }, get connections() { return streams.size; } };
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path !== '/api/v1/projects/stats/stream') return original(input, init);
      let controller;
      const body = new ReadableStream({
        start(value) {
          controller = value; streams.add(value);
          init.signal?.addEventListener('abort', () => { if (streams.delete(value)) value.close(); }, { once: true });
        },
        cancel() { streams.delete(controller); },
      });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    };
  });
}

test('服务资源未知、真实零值与趋势缺口在各屏幕正确显示', async ({ page }) => {
  await installMetrics(page);
  await page.goto('./#/services?focus=cache');
  const row = page.locator('#project-cache [data-container="demo-redis"]');
  await expect(row).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.metricFixture.connections)).toBeGreaterThan(0);
  await page.evaluate(() => {
    for (const [cpu, memory] of [[10, 20], [20, 30], [null, null], [40, 50], [50, 60], [null, null]]) window.metricFixture.send(cpu, memory);
  });
  await expect(row).toContainText('CPU —'); await expect(row).toContainText('内存 —');
  await expect(row).not.toContainText('内存 0 MB');
  await expect(row.locator('svg.sparkline path[fill="none"]')).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('unknown-resource.png'), animations: 'disabled' });
  await page.evaluate(() => window.metricFixture.send(0, 0));
  await expect(row).toContainText('CPU 0.0%'); await expect(row).toContainText('内存 0 MB');
});

test('日志旁栏未知值与零值区分，切换页面关闭旧订阅', async ({ page }) => {
  await installMetrics(page);
  await page.goto('./#/logs?projectId=cache&containerId=demo-redis');
  await expect.poll(() => page.evaluate(() => window.metricFixture.connections)).toBeGreaterThan(0);
  await page.evaluate(() => window.metricFixture.send(null, null));
  await expect(page.locator('.metric-chip')).toHaveText('— · —');
  await page.evaluate(() => window.metricFixture.send(0, 0));
  await expect(page.locator('.metric-chip')).toHaveText('0% · 0MB');
  await page.goto('./#/dashboard');
  await expect.poll(() => page.evaluate(() => window.metricFixture.connections)).toBe(0);
});

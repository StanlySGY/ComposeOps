import { test, expect } from '@playwright/test';

for (const failInitial of [false, true]) {
  test(`首屏资源尚未完成时切换地址保留新页面，旧加载${failInitial ? '失败' : '成功'}不覆盖`, async ({ page }) => {
    let release;
    let requested = false;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/assets/DashboardView-*.js', async route => {
      requested = true;
      await pending;
      if (failInitial) await route.fulfill({ status: 503, contentType: 'text/plain', body: 'delayed initial asset failure' });
      else await route.continue();
    });
    try {
      await page.goto('./#/dashboard', { waitUntil: 'domcontentloaded' });
      await expect(page.locator('.app-header')).toBeVisible();
      await expect.poll(() => requested).toBe(true);
      // Same-document address navigation can happen before the first lazy route
      // has loaded, just as with the browser's address bar or back/forward.
      await page.goto('./#/services');
      await expect(page.getByRole('heading', { name: '服务总览', exact: true })).toBeVisible();
      const initialResponse = page.waitForResponse(/\/assets\/DashboardView-.*\.js/);
      release();
      await initialResponse;
      await expect(page).toHaveURL(/#\/services$/);
      await expect(page.getByRole('heading', { name: '服务总览', exact: true })).toBeVisible();
      await expect(page.locator('.navigation-error')).toHaveCount(0);
    } finally {
      release();
    }
  });
}

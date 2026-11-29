import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../frontend/package.json', import.meta.url));
const { chromium, expect } = require('@playwright/test');
const candidate = process.argv[2];
if (!candidate) throw new Error('Usage: node scripts/navigation-recovery-browser.mjs <candidate-image>');
const name = 'composeops-route-probe-' + randomBytes(5).toString('hex');
const docker = args => execFileSync('docker', args, { encoding: 'utf8', timeout: 120000 }).trim();
let browser;
try {
  // No Docker socket, production volume, host directory or persistent key mount.
  docker(['run', '-d', '--name', name, '-p', '127.0.0.1::3001', '-e', 'LOG_LEVEL=error', '-e', 'OPS_EFFECT_WORKER_ENABLED=0', candidate]);
  const base = 'http://' + docker(['port', name, '3001/tcp']);
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(base + '/health', { signal: AbortSignal.timeout(2000) })).ok) { ready = true; break; } } catch { /* starting */ }
    await delay(500);
  }
  assert.ok(ready, 'isolated candidate starts');
  const password = randomBytes(24).toString('hex');
  const auth = await fetch(base + '/api/v1/auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }), signal: AbortSignal.timeout(10000) });
  assert.equal(auth.status, 200);
  const cookie = auth.headers.get('set-cookie').split(';')[0], separator = cookie.indexOf('=');
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  for (const width of [1440, 320]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: base }]);
    await context.addInitScript(() => localStorage.setItem('composeops:onboarding-dismissed', '1'));
    const page = await context.newPage();
    let authReleased = false, chunkFailedBeforeAuth = false;
    await page.route('**/api/v1/auth/status', async route => { await delay(1500); authReleased = true; await route.continue(); });
    await page.route('**/assets/CronTasksView-*.js', route => {
      chunkFailedBeforeAuth ||= !authReleased;
      return route.fulfill({ status: 503, headers: { 'Cache-Control': 'no-store' }, body: 'temporary asset outage' });
    });
    await page.goto(base + '/#/cron?filter=enabled');
    const notice = page.locator('.navigation-error');
    await expect(notice).toContainText('未能打开「定时任务」');
    assert.ok(chunkFailedBeforeAuth, 'the import failed before authentication completed');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const opening = page.waitForEvent('popup');
    await notice.getByRole('link', { name: '新标签页打开' }).click();
    const target = await opening;
    await expect(target.getByRole('heading', { name: '定时任务', exact: true })).toBeVisible();
    assert.equal(new URL(target.url()).hash, '#/cron?filter=enabled');
    assert.equal(await target.evaluate(() => window.opener), null);
    await expect(notice).toBeVisible();
    console.log(`PASS ${width}px: initial chunk failure before authentication stays visible; new tab recovers the exact target and preserves the original page`);
    await context.close();
  }
} finally {
  await browser?.close();
  try { docker(['rm', '-f', name]); } catch { /* report original assertion */ }
}

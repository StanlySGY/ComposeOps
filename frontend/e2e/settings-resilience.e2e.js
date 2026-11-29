import { test, expect } from '@playwright/test';

async function installSettingsFixture(page) {
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    window.settingsFixture = { aiFailure: false, updatesBlocked: false, mcpFailure: false, mcpSaveFailure: false, calls: [], writes: [], releaseUpdates: null };
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      const f = window.settingsFixture;
      const method = init.method || 'GET';
      f.calls.push({ path, method });
      if (method !== 'GET') f.writes.push({ path, body: init.body });
      const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/v1/ai/config' && f.aiFailure) return json({ error: 'AI 配置暂时不可用' }, 503);
      if (path === '/api/v1/personal/notifications' && method === 'GET') return json({ enabled: true, intervalSeconds: 60, memoryThreshold: 85, dockerStorageThresholdGb: 15, channels: [] });
      if (path === '/api/v1/ops/notifications/events') return json({ events: ['exit', 'oom'] });
      if (path === '/api/v1/personal/updates' && method === 'GET') {
        if (f.updatesBlocked) await new Promise(resolve => { f.releaseUpdates = resolve; });
        return json({ autoEnabled: true, intervalHours: 72 });
      }
      if (path === '/api/v1/system/mcp' && method === 'GET') {
        if (f.mcpFailure) return json({ error: 'MCP 配置读取超时' }, 503);
        return json({ enabled: true, mode: 'all', toolsExported: 12, httpUrl: '/mcp', sseUrl: '/mcp/sse', sessionCount: 0 });
      }
      if (path === '/api/v1/system/mcp' && method === 'POST' && f.mcpSaveFailure) return json({ error: 'MCP 设置保存失败，请重试' }, 503);
      if (path === '/api/v1/system/mcp/reveal-token') return json({ token: 'fixture-only-not-a-real-secret' });
      return original(input, init);
    };
  });
}

test('AI 配置失败只影响本面板，通知与维护仍可操作且草稿不会被刷新覆盖', async ({ page }) => {
  await installSettingsFixture(page);
  await page.evaluate(() => { window.settingsFixture.aiFailure = true; });
  await page.goto('./#/settings?tab=notifications');
  await expect(page.getByRole('spinbutton', { name: '通知轮询间隔（秒）' })).toHaveValue('60');
  const exit = page.getByRole('checkbox', { name: '容器崩溃退出' });
  await exit.uncheck();
  await page.evaluate(() => window.dispatchEvent(new Event('composeops:refresh')));
  await page.getByRole('button', { name: '维护', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: '镜像更新检查间隔（小时）' })).toHaveValue('72');
  await page.getByLabel('设置分类导航').getByRole('button', { name: '通知', exact: true }).click();
  await expect(exit).not.toBeChecked();
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  await expect(page.locator('[data-settings-load="ai"]')).toContainText('AI 配置暂时不可用');
  await expect(page.getByText('还没有 AI 渠道', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '保存通用设置', exact: true })).toBeDisabled();
  await page.evaluate(() => { window.settingsFixture.aiFailure = false; });
  await page.getByRole('button', { name: '重新读取AI 设置' }).click();
  await expect(page.getByRole('button', { name: '保存通用设置', exact: true })).toBeEnabled();
});

test('慢更新策略不开放默认值，完成后显示服务器设置', async ({ page }) => {
  await installSettingsFixture(page);
  await page.evaluate(() => { window.settingsFixture.updatesBlocked = true; });
  await page.goto('./#/settings?tab=maintenance');
  const save = page.getByRole('button', { name: '保存更新策略', exact: true });
  await expect(page.locator('[data-settings-load="updates"]')).toContainText('正在读取');
  await expect(save).toBeDisabled();
  await expect(page.getByRole('spinbutton', { name: '镜像更新检查间隔（小时）' })).toBeDisabled();
  await page.evaluate(() => window.settingsFixture.releaseUpdates());
  await expect(save).toBeEnabled();
  await expect(page.getByRole('spinbutton', { name: '镜像更新检查间隔（小时）' })).toHaveValue('72');
  expect(await page.evaluate(() => window.settingsFixture.writes)).toEqual([]);
});

test('MCP 深链直接加载，错误可重试，复制失败如实反馈且窄屏不溢出', async ({ page }) => {
  await installSettingsFixture(page);
  await page.evaluate(() => { window.settingsFixture.mcpFailure = true; });
  await page.goto('./#/settings?tab=mcp');
  await expect(page.locator('[data-settings-load="mcp"]')).toContainText('读取超时');
  await expect(page.getByRole('checkbox', { name: '启用 MCP 服务' })).toBeDisabled();
  await page.evaluate(() => { window.settingsFixture.mcpFailure = false; });
  await page.getByRole('button', { name: '重新读取MCP 配置' }).click();
  await expect(page.getByRole('checkbox', { name: '启用 MCP 服务' })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'MCP 工具模式' })).toHaveValue('all');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('剪贴板权限未开放'); } } }));
  await page.getByRole('button', { name: '复制 Token', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('剪贴板权限未开放');
  await expect(page.getByText('Token 已复制到剪贴板', { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('MCP 即时设置保存失败后恢复已确认值', async ({ page }) => {
  await installSettingsFixture(page);
  await page.evaluate(() => { window.settingsFixture.mcpSaveFailure = true; });
  await page.goto('./#/settings?tab=mcp');
  const enabled = page.getByRole('checkbox', { name: '启用 MCP 服务' });
  await expect(enabled).toBeChecked();
  // 点击后预期因保存失败立即回滚；uncheck 自带的“必须变为未勾选”断言与此相反。
  await enabled.click();
  await expect(page.getByRole('alert')).toContainText('MCP 设置保存失败');
  await expect(enabled).toBeChecked();
  const mode = page.getByRole('combobox', { name: 'MCP 工具模式' });
  await mode.selectOption('readonly');
  await expect(mode).toHaveValue('all');
  expect(await page.evaluate(() => window.settingsFixture.writes.filter(call => call.path === '/api/v1/system/mcp').map(call => JSON.parse(call.body)))).toEqual([
    { enabled: false, mode: 'all' }, { enabled: true, mode: 'readonly' },
  ]);
});

test('Docker 节点连接失败明确显示原因，重试成功清除错误', async ({ page }) => {
  await installSettingsFixture(page);
  await page.evaluate(() => {
    const original = window.fetch;
    window.probeOffline = true;
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path.match(/\/hosts\/[^/]+\/ping$/)) {
        return new Response(JSON.stringify(window.probeOffline
          ? { ok: false, message: '节点连接检测超时，请检查地址与网络' }
          : { ok: true }), { headers: { 'Content-Type': 'application/json' } });
      }
      return original(input, init);
    };
  });
  await page.goto('./#/settings?tab=hosts');
  const probe = page.getByRole('button', { name: '测试连接', exact: true }).first();
  await probe.click();
  await expect(page.getByRole('alert')).toContainText('节点连接检测超时');
  await page.evaluate(() => { window.probeOffline = false; });
  await probe.click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText(/节点 .* 连接正常/)).toBeVisible();
});

test('多渠道通知测试保留部分成功与未知回执，编辑后清除旧结果', async ({ page }, testInfo) => {
  await installSettingsFixture(page);
  await page.evaluate(() => {
    const original = window.fetch;
    window.notificationCalls = 0;
    window.notificationAllConfirmed = false;
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/personal/notifications' && (!init.method || init.method === 'GET')) return Response.json({ enabled: true, channels: [
        { type: 'webhook', enabled: true, endpoint: 'https://fixture.invalid/notify' },
        { type: 'telegram', enabled: true, token: 'configured', chatId: 'fixture' },
      ] });
      if (path === '/api/v1/personal/notifications/test') {
        window.notificationCalls++;
        return Response.json({ ok: true, results: [
          { type: 'webhook', ok: true },
          window.notificationAllConfirmed ? { type: 'telegram', ok: true } : { type: 'telegram', ok: false, outcomeUnknown: true, error: '未收到通知回执，请核对接收端' },
        ] });
      }
      return original(input, init);
    };
  });
  await page.goto('./#/settings?tab=notifications');
  const send = page.getByRole('button', { name: '发送测试', exact: true });
  await send.click();
  const result = page.locator('[data-notification-test]');
  await expect(result).toHaveAttribute('role', 'alert');
  await expect(result).toContainText('1 / 2');
  await expect(result).toContainText('Webhook：已确认');
  await expect(result).toContainText('Telegram：结果未知');
  await expect(page.getByText('测试通知已发送', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.notificationCalls)).toBe(1);
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await result.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('notification-partial-320.png') });
  await page.getByRole('textbox', { name: 'Telegram Chat ID', exact: true }).fill('updated-recipient');
  await expect(result).toHaveCount(0);
  expect(await page.evaluate(() => window.notificationCalls)).toBe(1);
  await page.evaluate(() => { window.notificationAllConfirmed = true; });
  await send.click();
  await expect(result).toHaveAttribute('role', 'status');
  await expect(result).toContainText('2 / 2');
});

test('邮件部分接收与服务器全体接受有不同反馈，窄屏保留手动核对提示', async ({ page }, testInfo) => {
  await installSettingsFixture(page);
  await page.evaluate(() => {
    const original = window.fetch; window.smtpAllAccepted = false; window.smtpTests = 0;
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/personal/notifications' && (!init.method || init.method === 'GET')) return Response.json({ enabled: true, channels: [
        { type: 'email', enabled: true, smtpHost: 'fixture.invalid', smtpPort: 465, smtpSecure: true, emailFrom: 'fixture@localhost.test', emailTo: 'first@localhost.test,second@localhost.test' },
      ] });
      if (path === '/api/v1/personal/notifications/test') {
        window.smtpTests++;
        return Response.json({ ok: true, results: [window.smtpAllAccepted
          ? { type: 'email', ok: true, acknowledgement: 'smtp', acceptedCount: 2, rejectedCount: 0 }
          : { type: 'email', ok: false, partial: true, acceptedCount: 1, rejectedCount: 1, error: '邮件服务器接受 1 个收件人，拒绝 1 个；请核对收件配置，不会自动重发' }] });
      }
      return original(input, init);
    };
  });
  await page.setViewportSize({ width: 320, height: 780 }); await page.goto('./#/settings?tab=notifications');
  await page.getByRole('button', { name: '发送测试', exact: true }).click();
  const result = page.locator('[data-notification-test]');
  await expect(result).toHaveAttribute('role', 'alert'); await expect(result).toContainText('部分接收');
  await expect(result).toContainText('不会自动重发'); await expect(result).toContainText('0 / 1');
  await result.scrollIntoViewIfNeeded(); expect(await result.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('smtp-partial-320.png') });
  expect(await page.evaluate(() => window.smtpTests)).toBe(1);
  await page.evaluate(() => { window.smtpAllAccepted = true; });
  await page.getByRole('button', { name: '发送测试', exact: true }).click();
  await expect(result).toHaveAttribute('role', 'status'); await expect(result).toContainText('邮件服务器已接收，最终投递请核对收件箱');
});

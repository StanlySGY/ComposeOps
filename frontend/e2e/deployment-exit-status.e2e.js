import { test, expect } from '@playwright/test';

for (const exitCode of [17, null]) test(`源码任务详情保留真实退出状态 ${exitCode ?? 'unknown'}`, async ({ page }, testInfo) => {
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(exitCode => {
    const original = window.fetch;
    window.fetch = async (input, init) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/jobs/source-exit-fixture') return new Response(JSON.stringify({
        id: 'source-exit-fixture', type: 'project.deploy', action: 'source.deploy', status: 'failed', total: 1, completed: 1,
        context: { hostId: 'local', projectId: 'cache', projectName: 'cache' },
        result: { ok: false, code: exitCode, outcomeUnknown: false, message: '源码步骤失败，保留原始命令结果' },
        items: [{ id: 1, projectId: 'cache', projectName: 'cache', status: 'failed', exitCode, output: '测试命令输出' }],
      }), { headers: { 'content-type': 'application/json' } });
      return original(input, init);
    };
  }, exitCode);
  await page.goto('./#/services?job=source-exit-fixture');
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await expect(drawer).toContainText('源码步骤失败，保留原始命令结果');
  if (exitCode === null) await expect(drawer).not.toContainText(/退出码/);
  else await expect(drawer).toContainText(/退出码\s*17/);
  await expect(drawer).not.toContainText(/退出码\s*1(?:\s|$)/);
  if (testInfo.project.name.includes('mobile')) await page.setViewportSize({ width: 320, height: 740 });
  expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await drawer.screenshot({ path: testInfo.outputPath('source-exit-code.png'), animations: 'disabled' });
  const inspect = drawer.getByRole('button', { name: '查看项目状态', exact: true });
  await inspect.scrollIntoViewIfNeeded();
  await expect(inspect).toBeInViewport();
});

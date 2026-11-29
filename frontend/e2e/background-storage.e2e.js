import { test, expect } from '@playwright/test';

test('结束记录未保存的后台任务展示待核对与输出，不提供停止或重做', async ({ page }, testInfo) => {
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const task = { id: 'storage-unknown-fixture', sessionId: 1, label: '记录异常的后台拉取', projectId: 'fixture-project', hostId: 'local', taskType: 'compose.pull',
      status: 'outcome_unknown', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), exitCode: 0,
      error: '后台任务记录未能保存，请保留当前输出并检查数据库；执行结果需要核对，不能自动重做。',
      output: '执行器已完成镜像拉取，结束记录暂不可写。', stillRunning: false, result: { observedStatus: 'completed' } };
    window.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (url.pathname === '/api/v1/ai/agent/tasks') return new Response(JSON.stringify({ tasks: [task] }), { headers: { 'Content-Type': 'application/json' } });
      if (url.pathname === '/api/v1/ai/agent/tasks/storage-unknown-fixture') return new Response(JSON.stringify({ task }), { headers: { 'Content-Type': 'application/json' } });
      return original(input, init);
    };
  });
  await page.goto('./#/maintenance-plan');
  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Agent 后台任务', exact: true }) });
  await expect(section).toContainText('记录异常的后台拉取');
  await expect(section).toContainText('待核对');
  await expect(section.getByRole('button', { name: '停止', exact: true })).toHaveCount(0);
  await section.getByRole('button', { name: '输出', exact: true }).click();
  await expect(section.locator('pre')).toContainText('执行器已完成镜像拉取');
  await expect(section).toContainText('不要直接重放原操作');
  await section.locator('pre').scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await section.locator('.table-wrap').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  expect(await section.locator('pre').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('background-storage-unknown.png') });
  if (testInfo.project.name.includes('mobile')) {
    await page.setViewportSize({ width: 320, height: 740 });
    expect(await section.locator('.table-wrap').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(await section.locator('pre').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await section.locator('.table-wrap').screenshot({ path: testInfo.outputPath('background-storage-320.png') });
  }
});

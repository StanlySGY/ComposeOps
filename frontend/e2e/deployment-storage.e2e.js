import { test, expect } from '@playwright/test';

test('部署记录保存失败保持待核对，后台详情可读且不诱导重复提交', async ({ page }, testInfo) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const job = { id: 'deployment-storage-fixture', type: 'project.deploy', action: 'compose.create', status: 'interrupted', total: 1, completed: 1,
      createdAt: new Date().toISOString(), context: { hostId: 'local', hostName: '本地节点', workingDir: '/projects/storage-fixture' },
      persistenceWarning: '任务记录暂未保存，当前显示本进程观察值；请保留信息并核对项目状态。',
      result: { ok: false, outcomeUnknown: true, persistenceError: true, filesCreated: true, projectId: 'storage-fixture',
        message: '部署记录保存失败，执行结果需核对。请先检查项目与容器状态，不要重复提交。', observedResult: { ok: true } },
      items: [{ id: 1, projectId: 'storage-fixture', projectName: 'storage-fixture', status: 'interrupted', exitCode: null, output: '已观察到配置写入和服务启动，结果尚未保存。\nAPI_KEY=[REDACTED]\n' }] };
    window.deploymentStorageFixture = { posts: 0, reads: 0 };
    const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (url.pathname === '/api/v1/projects/create-options') return json({ hostId: 'local', hostName: '本地节点', supported: true, roots: ['/projects'] });
      if (url.pathname === '/api/v1/projects/create') {
        window.deploymentStorageFixture.posts++;
        const frames = [{ type: 'job', data: { jobId: job.id } }, { type: 'output', data: job.items[0].output }, { type: 'result', data: job.result }, { type: 'exit', data: { code: 1 } }];
        return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (url.pathname === '/api/v1/jobs') return json({ jobs: [job] });
      if (url.pathname === '/api/v1/jobs/' + job.id) { window.deploymentStorageFixture.reads++; return json(job); }
      return original(input, init);
    };
  });
  await page.goto('./#/services');
  await page.getByRole('button', { name: '新建 Compose', exact: true }).click();
  const create = page.getByRole('dialog', { name: '新建 Compose 项目', exact: true });
  await create.getByLabel('项目名称', { exact: true }).fill('storage-fixture');
  await create.getByLabel('Compose YAML', { exact: true }).fill('services:\n  web:\n    image: nginx:alpine\n');
  await create.getByRole('button', { name: '创建并部署', exact: true }).click();
  await expect(create).toContainText('请保留当前信息');
  await expect(create).toContainText('结果尚未确认');
  await expect(create).not.toContainText('任务已保存');
  await expect(create.getByRole('button', { name: '创建并部署', exact: true })).toBeDisabled();
  await expect(create.getByRole('button', { name: '新建另一项目', exact: true })).toHaveCount(0);
  await expect(create.getByLabel('Compose YAML', { exact: true })).toBeDisabled();
  await create.getByRole('link', { name: '查看后台任务', exact: true }).click();
  const detail = page.getByRole('dialog', { name: '创建 Compose 项目 · 1 个项目', exact: true });
  await expect(detail).toContainText('当前显示本进程观察值');
  await expect(detail).toContainText('不要重复提交');
  await expect(detail.locator('pre')).toContainText('API_KEY=[REDACTED]');
  expect(await page.evaluate(() => window.deploymentStorageFixture.posts)).toBe(1);
  expect(await page.evaluate(() => window.deploymentStorageFixture.reads)).toBeGreaterThan(0);
  if (testInfo.project.name.includes('mobile')) await page.setViewportSize({ width: 320, height: 740 });
  expect(await detail.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('deployment-storage-unknown.png') });
  expect(errors).toEqual([]);
});

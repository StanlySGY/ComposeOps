import { test, expect } from '@playwright/test';

for (const unknown of [false, true]) test(`部署${unknown ? '结果未知停止重试' : '完成但历史异常保留成功与警告'}，详情与创建窗口一致`, async ({ page }, testInfo) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(unknown => {
    const original = window.fetch;
    const warning = '操作历史未保存，请保留本次任务结果；请勿仅因此重复部署。';
    const job = { id: 'deployment-outcome-fixture', type: 'project.deploy', action: 'compose.create', status: unknown ? 'interrupted' : 'success', total: 1, completed: 1,
      createdAt: new Date().toISOString(), context: { hostId: 'local', hostName: '本地节点', projectName: 'outcome-fixture', workingDir: '/projects/outcome-fixture' },
      result: { ok: !unknown, outcomeUnknown: unknown, filesCreated: true, directoryCreated: true, projectId: 'outcome-fixture', warnings: [warning],
        message: unknown ? '执行结果需核对，远端命令可能仍在执行。请检查项目与容器状态后再决定下一步。' : '项目配置已保存，Compose 启动命令已完成；请继续检查容器健康状态。' },
      items: [{ id: 1, projectId: 'outcome-fixture', projectName: 'outcome-fixture', status: unknown ? 'interrupted' : 'success', exitCode: unknown ? null : 0, output: '命令输出 fixture\n' }] };
    window.deploymentOutcomeFixture = { posts: 0, reads: 0 };
    const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (url.pathname === '/api/v1/projects/create-options') return json({ hostId: 'local', hostName: '本地节点', supported: true, roots: ['/projects'] });
      if (url.pathname === '/api/v1/projects/create') {
        window.deploymentOutcomeFixture.posts++;
        const frames = [{ type: 'job', data: { jobId: job.id } }, { type: 'output', data: job.items[0].output }, { type: 'result', data: job.result }, { type: 'exit', data: { code: unknown ? null : 0 } }];
        return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (url.pathname === '/api/v1/jobs') return json({ jobs: [job] });
      if (url.pathname === '/api/v1/jobs/' + job.id) { window.deploymentOutcomeFixture.reads++; return json(job); }
      return original(input, init);
    };
  }, unknown);
  await page.goto('./#/services');
  await page.getByRole('button', { name: '新建 Compose', exact: true }).click();
  const create = page.getByRole('dialog', { name: '新建 Compose 项目', exact: true });
  await create.getByLabel('项目名称', { exact: true }).fill('outcome-fixture');
  await create.getByLabel('Compose YAML', { exact: true }).fill('services:\n  web:\n    image: nginx:alpine\n');
  await create.getByRole('button', { name: '创建并部署', exact: true }).click();
  await expect(create.getByLabel('部署附属记录警告')).toContainText('请勿仅因此重复部署');
  await expect(create.getByRole('button', { name: '创建并部署', exact: true })).toBeDisabled();
  await expect(create.getByRole('button', { name: '新建另一项目', exact: true })).toHaveCount(unknown ? 0 : 1);
  if (unknown) await expect(create).toContainText('结果尚未确认');
  else await expect(create.getByText('命令完成', { exact: true })).toBeVisible();
  await create.getByRole('link', { name: '查看后台任务', exact: true }).click();
  const detail = page.getByRole('dialog', { name: '创建 Compose 项目 · 1 个项目', exact: true });
  await expect(detail.getByLabel('部署附属记录警告')).toContainText('操作历史未保存');
  await expect(detail).toContainText(unknown ? '结果未确认' : '成功');
  if (unknown) await expect(detail).not.toContainText('退出码 1');
  else await expect(detail).toContainText('退出码 0');
  expect(await page.evaluate(() => window.deploymentOutcomeFixture.posts)).toBe(1);
  expect(await page.evaluate(() => window.deploymentOutcomeFixture.reads)).toBeGreaterThan(0);
  if (testInfo.project.name.includes('mobile')) await page.setViewportSize({ width: 320, height: 740 });
  expect(await detail.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await expect(detail).toBeVisible();
  await detail.screenshot({ animations: 'disabled', path: testInfo.outputPath(`deployment-${unknown ? 'unknown' : 'warning'}.png`) });
  expect(errors).toEqual([]);
});

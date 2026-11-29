import { test, expect } from '@playwright/test';

async function installFixture(page, { mode = 'lost', missing = true } = {}) {
  await page.evaluate(({ mode, missing }) => {
    const original = window.fetch;
    const previous = JSON.parse(sessionStorage.getItem('batch-receipt-fixture') || 'null');
    const state = window.batchReceiptFixture = { posts: previous?.posts || 0, reads: 0, payload: previous?.payload, missing, mode };
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    const job = () => {
      const data = state.payload;
      return { id: 'batch-' + data.requestId, type: 'project.batch', action: data.action, total: data.projectIds.length,
        completed: data.projectIds.length, status: 'success', result: { ok: true }, context: { hostId: data.expectedHostId, requestId: data.requestId },
        items: data.projectIds.map((id, index) => ({ id: index + 1, projectId: id, projectName: id, status: 'success', exitCode: 0, output: '已完成一次测试重启\n' })) };
    };
    window.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (url.pathname === '/api/v1/jobs' && init.method === 'POST') {
        state.posts++; state.payload = JSON.parse(init.body);
        sessionStorage.setItem('batch-receipt-fixture', JSON.stringify({ posts: state.posts, payload: state.payload }));
        if (state.mode === 'rejected') return json({ code: 'BATCH_HOST_CHANGED', message: '批量操作所属节点已变化，本次未执行。' }, 409);
        if (state.mode === 'conflict') return json({ code: 'BATCH_REQUEST_REUSED', message: '请求标识已用于不同操作。' }, 422);
        if (state.mode === 'delayed') return new Promise(resolve => { window.resolveBatchReceipt = () => resolve(json(job(), 202)); });
        if (state.mode === 'success') return json(job(), 202);
        throw new TypeError('Failed to fetch');
      }
      if (url.pathname.startsWith('/api/v1/jobs/batch-')) {
        state.reads++;
        if (state.missing || !state.payload) return json({ error: 'job_not_found', message: '后台任务不存在' }, 404);
        if (state.mode === 'slow-read') return new Promise(resolve => { window.resolveBatchRead = () => resolve(json(job())); });
        return json(job());
      }
      return original(input, init);
    };
  }, { mode, missing });
}
async function startBatch(page) {
  await page.locator('input[type="checkbox"][aria-label^="选择 "]:not(:disabled)').first().check();
  await page.getByRole('region', { name: '批量项目操作' }).getByRole('button', { name: '重启', exact: true }).click();
  await page.getByRole('dialog', { name: '批量重启', exact: true }).getByRole('button', { name: '确认重启', exact: true }).click();
}

test('回执丢失与暂时 404 保留原任务，刷新后只查询且不重复写入', async ({ page }, testInfo) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('./#/services'); await expect(page.getByRole('heading', { name: '服务总览' })).toBeVisible();
  await installFixture(page); await startBatch(page);
  const notice = page.getByRole('status', { name: '批量请求接收状态' });
  await expect(notice).toContainText('接收状态未知'); await expect(notice).toContainText('不能证明原请求未被接收');
  await expect(page.getByRole('button', { name: '确认重启', exact: true })).toHaveCount(0);
  await page.getByRole('dialog', { name: /操作输出/ }).getByRole('button', { name: '关闭输出面板' }).click();
  const restart = page.getByRole('region', { name: '批量项目操作' }).getByRole('button', { name: '重启', exact: true });
  await expect(restart).toBeDisabled();
  await notice.getByRole('button', { name: '重新查询任务', exact: true }).click();
  await expect(notice).toContainText('接收状态未知');
  expect(await page.evaluate(() => window.batchReceiptFixture.posts)).toBe(1);
  const taskId = await notice.locator('code').innerText(); expect(new URL(page.url()).hash).toContain(taskId);
  await page.reload(); await expect(notice).toContainText(taskId);
  await installFixture(page, { missing: false });
  const queryButton = page.getByRole('dialog', { name: /操作输出/ }).getByRole('button', { name: '重新查询任务' });
  await expect(queryButton).toBeEnabled();
  await queryButton.click();
  await expect(notice).toHaveCount(0);
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await expect(drawer).toContainText('1 / 1 项结果已确认'); await expect(drawer).toContainText('已完成一次测试重启');
  expect(await page.evaluate(() => window.batchReceiptFixture.posts)).toBe(1);
  if (testInfo.project.name.includes('mobile')) await page.setViewportSize({ width: 320, height: 740 });
  await expect(drawer).toBeInViewport(); expect(await drawer.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await drawer.screenshot({ path: testInfo.outputPath('batch-receipt-recovered.png') });
  expect(errors).toEqual([]);
});

for (const mode of ['rejected', 'conflict']) test(`明确拒绝 ${mode} 解除待查询状态且不跟随旧任务`, async ({ page }) => {
  await page.goto('./#/services'); await expect(page.getByRole('heading', { name: '服务总览' })).toBeVisible();
  await installFixture(page, { mode }); await startBatch(page);
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await expect(drawer).toContainText('[请求未执行]');
  await expect(page.getByRole('status', { name: '批量请求接收状态' })).toHaveCount(0);
  expect(new URL(page.url()).hash).not.toContain('job=');
  expect(await page.evaluate(() => window.batchReceiptFixture.reads)).toBe(0);
  expect(await page.evaluate(() => window.batchReceiptFixture.posts)).toBe(1);
});

test('页面离开后丢弃迟到写回执，返回只查询原任务', async ({ page }) => {
  await page.goto('./#/services'); await expect(page.getByRole('heading', { name: '服务总览' })).toBeVisible();
  await installFixture(page, { mode: 'delayed', missing: false }); await startBatch(page);
  await expect.poll(() => page.evaluate(() => window.batchReceiptFixture.posts)).toBe(1);
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => window.resolveBatchReceipt());
  await expect(page.getByRole('dialog', { name: /操作输出/ })).toHaveCount(0);
  expect(new URL(page.url()).hash).not.toContain('job=');
  await page.goto('./#/services');
  await expect(page.getByRole('dialog', { name: /操作输出/ })).toContainText('1 / 1 项结果已确认');
  expect(await page.evaluate(() => window.batchReceiptFixture.posts)).toBe(1);
});

test('页面离开后的迟到查询不重新打开抽屉', async ({ page }) => {
  await page.goto('./#/services'); await expect(page.getByRole('heading', { name: '服务总览' })).toBeVisible();
  await installFixture(page, { mode: 'slow-read', missing: false }); await startBatch(page);
  await expect.poll(() => page.evaluate(() => typeof window.resolveBatchRead)).toBe('function');
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => window.resolveBatchRead());
  await expect(page.getByRole('dialog', { name: /操作输出/ })).toHaveCount(0);
  expect(await page.evaluate(() => window.batchReceiptFixture.posts)).toBe(1);
});

test('提交后主动关闭输出，迟到成功回执只更新记录而不重开抽屉', async ({ page }) => {
  await page.goto('./#/services'); await expect(page.getByRole('heading', { name: '服务总览' })).toBeVisible();
  await installFixture(page, { mode: 'delayed', missing: false }); await startBatch(page);
  await expect.poll(() => page.evaluate(() => window.batchReceiptFixture.posts)).toBe(1);
  await page.getByRole('dialog', { name: /操作输出/ }).getByRole('button', { name: '关闭输出面板' }).click();
  await page.evaluate(() => window.resolveBatchReceipt());
  await expect(page.getByRole('status', { name: '批量请求接收状态' })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: /操作输出/ })).toHaveCount(0);
  await page.locator('.operation-receipt').click();
  await expect(page.getByRole('dialog', { name: /操作输出/ })).toContainText('1 / 1 项结果已确认');
  expect(await page.evaluate(() => window.batchReceiptFixture.posts)).toBe(1);
});

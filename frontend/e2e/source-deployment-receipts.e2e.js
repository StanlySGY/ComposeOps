import { test, expect } from '@playwright/test';

async function install(page, options = {}) {
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await fixture(page, options);
  await page.goto('./#/services');
  const card = page.locator('#project-cache');
  if (await card.locator('.service-project-card__toggle').getAttribute('aria-expanded') !== 'true') await card.locator('.service-project-card__toggle').click();
  return card;
}
async function fixture(page, { mode = 'lost', available = false, closeOutcome = 'success' } = {}) {
  await page.evaluate(({ mode, available, closeOutcome }) => {
    const original = window.fetch;
    const previous = JSON.parse(sessionStorage.getItem('source-receipt-fixture') || 'null');
    const f = window.sourceReceiptFixture = { posts: previous?.posts || [], reads: [], closures: [], closed: previous?.closed, mode, available, closeOutcome };
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const save = () => sessionStorage.setItem('source-receipt-fixture', JSON.stringify({ posts: f.posts, closed: f.closed }));
    const job = () => {
      const input = f.posts[0];
      const status = f.closed ? 'interrupted' : f.closeOutcome === 'running' ? 'running' : 'success';
      return { id: 'source-' + input.requestId, type: 'project.deploy', action: 'source.deploy', status,
        total: 1, completed: status === 'success' ? 1 : 0,
        context: { hostId: input.expectedHostId, requestId: input.requestId, projectId: 'cache', projectName: 'cache' },
        result: f.closed ? { ok: false, requestClosed: true, executionStarted: false, outcomeUnknown: false,
          notExecutedProjectIds: ['cache'], message: '该请求已关闭，所选项目均未执行。迟到的同标识请求不会启动任务。' } : { ok: status === 'success' },
        items: [{ id: 1, projectId: 'cache', projectName: 'cache', status, exitCode: status === 'success' ? 0 : null,
          output: f.closed ? '该请求已关闭，项目未执行。' : '固定身份的源码部署记录' }] };
    };
    const stream = () => new Response(`data: ${JSON.stringify({ type: 'job', data: { jobId: 'source-' + f.posts[0].requestId } })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/projects/cache/source-deploy/receipt/close') {
        f.closures.push(JSON.parse(init.body));
        if (f.closeOutcome === 'error') return json({ error: 'source_receipt_close_failed', message: '关闭记录暂未保存' }, 500);
        f.closed = !['existing', 'running'].includes(f.closeOutcome); f.available = true; save();
        if (f.closeOutcome === 'lost') throw new TypeError('synthetic close receipt lost');
        if (f.closeOutcome === 'delayed') return new Promise(resolve => { window.resolveSourceClose = () => resolve(json(job())); });
        return json(job());
      }
      if (path === '/api/v1/projects/cache/source-deploy') {
        f.posts.push(JSON.parse(init.body)); save();
        if (f.mode === 'delayed') return new Promise(resolve => { window.resolveSourcePost = () => resolve(stream()); });
        if (f.mode === 'success') return stream();
        if (f.mode === 'rejected') return json({ error: 'SOURCE_HOST_CHANGED', message: '原节点已变化，本次未执行' }, 409);
        if (f.mode === 'validation') return json({ error: 'validation_failed', message: '请求参数校验失败' }, 400);
        if (f.mode === 'proxy404') return json({ error: 'not_found', message: 'gateway did not find target' }, 404);
        throw new TypeError('synthetic receipt lost after accept');
      }
      if (path.startsWith('/api/v1/jobs/source-')) {
        f.reads.push(path);
        if (!f.available || !f.posts.length) return json({ error: 'job_not_found', message: '暂未查到任务' }, 404);
        if (f.mode === 'slow-read') return new Promise(resolve => { window.resolveSourceRead = () => resolve(json(job())); });
        if (f.mode === 'wrong-project') return json({ ...job(), items: [{ projectId: 'wrong-project' }] });
        return json(job());
      }
      return original(input, init);
    };
  }, { mode, available, closeOutcome });
}
async function start(page, card) {
  await card.getByText('更多操作', { exact: true }).click();
  await card.getByRole('button', { name: '拉取源码并重建', exact: true }).click();
  await page.getByRole('dialog', { name: '拉取源码并重建', exact: true }).getByRole('button', { name: '拉取源码并重建', exact: true }).click();
}

test('源码部署回执丢失与查询404不能重新派发', async ({ page }) => {
  const card = await install(page);
  await start(page, card);
  const drawer = page.getByRole('dialog', { name: /拉取源码并重建.*操作输出/ });
  await expect(drawer).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.sourceReceiptFixture.posts.length)).toBe(1);
  await drawer.getByRole('button', { name: '关闭输出面板', exact: true }).click();
  const menu = card.getByRole('button', { name: '更多操作', exact: true });
  if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
  const again = card.getByRole('button', { name: '拉取源码并重建', exact: true });
  if (await again.isEnabled()) {
    await again.click();
    await page.getByRole('dialog', { name: '拉取源码并重建', exact: true }).getByRole('button', { name: '拉取源码并重建', exact: true }).click();
  }
  expect(await page.evaluate(() => window.sourceReceiptFixture.posts.length)).toBe(1);
  await expect(again).toBeDisabled();
  const first = await page.evaluate(() => window.sourceReceiptFixture.posts[0]);
  expect(first.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(first.expectedHostId).toBe('local');
});

test('源码回执刷新后按原身份恢复，成功结果可在窄屏查看', async ({ page }, testInfo) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const card = await install(page); await start(page, card);
  const notice = page.getByRole('status', { name: '源码部署请求接收状态' });
  await expect(notice).toContainText('不能证明原请求未被接收');
  const id = await notice.locator('code').innerText();
  await page.reload(); await expect(notice).toContainText(id);
  await fixture(page, { available: true });
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await drawer.getByRole('button', { name: '重新查询任务', exact: true }).click();
  await expect(notice).toHaveCount(0); await expect(drawer).toContainText('固定身份的源码部署记录');
  expect(await page.evaluate(() => window.sourceReceiptFixture.posts.length)).toBe(1);
  expect(await page.evaluate(() => window.sourceReceiptFixture.reads.every(path => path.endsWith('source-' + window.sourceReceiptFixture.posts[0].requestId)))).toBe(true);
  if (testInfo.project.name.includes('mobile')) await page.setViewportSize({ width: 320, height: 740 });
  expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await drawer.screenshot({ path: testInfo.outputPath('source-receipt-recovered.png'), animations: 'disabled' });
  expect(errors).toEqual([]);
});

for (const mode of ['rejected', 'validation', 'proxy404', 'wrong-project']) test(`源码回执按明确拒绝分类并检查项目身份：${mode}`, async ({ page }) => {
  const card = await install(page, { mode, available: mode === 'wrong-project' }); await start(page, card);
  const notice = page.getByRole('status', { name: '源码部署请求接收状态' });
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  if (['rejected', 'validation'].includes(mode)) {
    await expect(drawer).toContainText('[请求未执行]'); await expect(notice).toHaveCount(0);
    expect(new URL(page.url()).hash).not.toContain('job=');
    expect(await page.evaluate(() => window.sourceReceiptFixture.reads.length)).toBe(0);
  } else {
    await expect(notice).toContainText(mode === 'wrong-project' ? '不一致' : '不能证明原请求未被接收');
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('composeops:pending-source-deployment-receipt'))?.requestId)).toBeTruthy();
  }
  expect(await page.evaluate(() => window.sourceReceiptFixture.posts.length)).toBe(1);
});

for (const mode of ['delayed', 'slow-read']) test(`源码部署迟到的${mode}响应不能跨页面重开抽屉，返回只读原任务`, async ({ page }) => {
  const card = await install(page, { mode, available: true }); await start(page, card);
  const resolveName = mode === 'delayed' ? 'resolveSourcePost' : 'resolveSourceRead';
  await expect.poll(() => page.evaluate(name => typeof window[name], resolveName)).toBe('function');
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(name => { window.sourceReceiptFixture.mode = 'lost'; window[name](); }, resolveName);
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await expect(drawer).toHaveCount(0); expect(new URL(page.url()).hash).not.toContain('job=');
  await page.goto('./#/services'); await expect(drawer).toContainText('固定身份的源码部署记录');
  expect(await page.evaluate(() => window.sourceReceiptFixture.posts.length)).toBe(1);
});

test('主动关闭源码部署输出后，迟到回执不重开抽屉', async ({ page }) => {
  const card = await install(page, { mode: 'delayed', available: true }); await start(page, card);
  await expect.poll(() => page.evaluate(() => typeof window.resolveSourcePost)).toBe('function');
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await drawer.getByRole('button', { name: '关闭输出面板' }).click();
  await page.evaluate(() => window.resolveSourcePost());
  await expect(page.getByRole('status', { name: '源码部署请求接收状态' })).toHaveCount(0);
  await expect(drawer).toHaveCount(0);
  await page.locator('.operation-receipt').click(); await expect(drawer).toContainText('固定身份的源码部署记录');
  expect(await page.evaluate(() => window.sourceReceiptFixture.posts.length)).toBe(1);
});

for (const closeOutcome of ['success', 'lost', 'existing', 'running', 'error']) test(`源码关闭请求${closeOutcome}保持原身份且不重做部署`, async ({ page }, testInfo) => {
  const card = await install(page, { closeOutcome }); await start(page, card);
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  const notice = page.getByRole('status', { name: '源码部署请求接收状态' });
  await expect(drawer).toContainText('暂未查到任务记录');
  await drawer.getByRole('button', { name: '关闭未接收请求', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '关闭未接收的源码部署请求', exact: true });
  await expect(confirm).toContainText('不会取消已经接收或正在运行');
  expect(await page.evaluate(() => window.sourceReceiptFixture.closures.length)).toBe(0);
  await confirm.getByRole('button', { name: '取消', exact: true }).click(); await expect(notice).toBeVisible();
  await drawer.getByRole('button', { name: '关闭未接收请求', exact: true }).click();
  await confirm.getByRole('button', { name: '核查并关闭未接收请求', exact: true }).click();
  if (closeOutcome === 'error') { await expect(notice).toContainText('接收状态未知'); await expect(drawer).toContainText('关闭记录暂未保存'); }
  else {
    await expect(notice).toHaveCount(0);
    if (['existing', 'running'].includes(closeOutcome)) { await expect(drawer).toContainText('固定身份的源码部署记录'); await expect(drawer).not.toContainText('该请求已关闭'); }
    else { await expect(drawer).toContainText('该请求已关闭'); await expect(drawer.locator('.batch-task')).toContainText('未执行'); }
  }
  const state = await page.evaluate(() => window.sourceReceiptFixture);
  expect(state.posts.length).toBe(1); expect(state.closures).toEqual([state.posts[0]]);
  if (testInfo.project.name.includes('mobile')) await page.setViewportSize({ width: 320, height: 740 });
  expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('源码关闭请求的迟到回执不能跨页面打开抽屉', async ({ page }) => {
  const card = await install(page, { closeOutcome: 'delayed' }); await start(page, card);
  const drawer = page.getByRole('dialog', { name: /操作输出/ });
  await expect(drawer).toContainText('暂未查到任务记录');
  await drawer.getByRole('button', { name: '关闭未接收请求', exact: true }).click();
  await page.getByRole('dialog', { name: '关闭未接收的源码部署请求', exact: true }).getByRole('button', { name: '核查并关闭未接收请求', exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof window.resolveSourceClose)).toBe('function');
  await page.goto('./#/dashboard'); await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(() => window.resolveSourceClose()); await expect(drawer).toHaveCount(0);
  await page.goto('./#/services'); await expect(drawer).toContainText('该请求已关闭');
  expect(await page.evaluate(() => window.sourceReceiptFixture.posts.length)).toBe(1);
});

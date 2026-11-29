import { test, expect } from '@playwright/test';

async function installCronFixture(page, { historyFailure = false } = {}) {
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '运维总览', exact: true })).toBeVisible();
  await page.evaluate(({ historyFailure }) => {
    const original = window.fetch;
    window.cronFixture = {
      historyFailure, listFailure: false, failAfterWrite: false, blockedWrite: false, writeFailure: false,
      blockedDelete: false, deleteFailure: false, blockedRun: false, releaseWrite: null, releaseDelete: null, releaseRun: null,
      writes: [], listReads: 0, historyReads: 0, warnings: [], runSuccess: false, reviewFailure: false, blockedReview: false, releaseReview: null,
      jobs: [
        { id: 'nightly', name: '夜间镜像检查', type: 'images-check', typeLabel: '镜像更新检查', cron: '*/15 * * * *', enabled: true, nextRunAt: 1794171600000, lastRunAt: 1794080000000, lastStatus: 'failed', lastError: '远端仓库连接超时。'.repeat(30) },
        { id: 'backup', name: '数据库归档', type: 'db-backup', typeLabel: '数据库自动备份', cron: '0 3 * * *', enabled: false, nextRunAt: null },
      ],
      history: [
        { id: 'old', jobId: 'backup', jobName: '旧执行记录', at: 1794000000000, durationMs: 1200, status: 'success', summary: '数据卷备份完成,共 1 个卷；事件中心记录未确认，无需重复执行。' },
        { id: 'recent', jobId: 'nightly', jobName: '最新失败记录', at: 1794080000000, durationMs: 1600, status: 'failed', error: '远端仓库连接超时' },
      ],
    };
    window.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      const path = url.pathname;
      const method = init.method || 'GET';
      const f = window.cronFixture;
      const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/v1/cron' && method === 'GET') {
        f.listReads++;
        return f.listFailure ? json({ message: '任务列表暂不可用' }, 503) : json({ jobs: f.jobs, types: { 'images-check': { label: '镜像更新检查', description: '只读检查纳管项目的镜像更新' }, 'db-backup': { label: '数据库自动备份', description: '备份纳管项目中的数据库' } } });
      }
      if (path === '/api/v1/cron/history') {
        f.historyReads++;
        return f.historyFailure ? json({ message: '执行历史暂不可用' }, 503) : json({ history: f.history });
      }
      if (/\/api\/v1\/cron\/[^/]+$/.test(path) && method === 'PUT') {
        const id = path.split('/').pop();
        const body = JSON.parse(init.body);
        f.writes.push({ id, method, body });
        if (f.blockedWrite) await new Promise(resolve => { f.releaseWrite = resolve; });
        if (f.writeFailure) return json({ message: '保存暂不可用' }, 503);
        const job = f.jobs.find(item => item.id === id);
        Object.assign(job, body);
        if (!job.enabled) job.nextRunAt = null;
        if (f.failAfterWrite) f.listFailure = true;
        return json({ ...job, warnings: f.warnings });
      }
      if (/\/api\/v1\/cron\/[^/]+$/.test(path) && method === 'DELETE') {
        const id = path.split('/').pop();
        f.writes.push({ id, method });
        if (f.blockedDelete) await new Promise(resolve => { f.releaseDelete = resolve; });
        if (f.deleteFailure) return json({ message: '删除暂不可用，请重试' }, 503);
        f.jobs = f.jobs.filter(item => item.id !== id);
        if (f.failAfterWrite) f.listFailure = true;
        return json({ ok: true, warnings: f.warnings });
      }
      if (/\/api\/v1\/cron\/[^/]+\/reconcile$/.test(path) && method === 'POST') {
        const id = path.split('/').at(-2), body = JSON.parse(init.body);
        f.writes.push({ id, method, review: true, body });
        if (f.blockedReview) await new Promise(resolve => { f.releaseReview = resolve; });
        if (f.reviewFailure) return json({ message: '核对记录暂不可写，请重试' }, 503);
        const job = f.jobs.find(item => item.id === id);
        f.history.unshift({ id: body.runId, jobId: id, jobName: job.name, at: job.pendingRun.startedAt, status: 'outcome_unknown', error: '执行结果未完整保存', review: { at: Date.now(), actor: 'admin', note: body.note } });
        Object.assign(job, { pendingRun: null, enabled: false, nextRunAt: null });
        if (f.failAfterWrite) f.listFailure = true;
        return json(job);
      }
      if (/\/api\/v1\/cron\/[^/]+\/run$/.test(path) && method === 'POST') {
        f.writes.push({ method, run: true });
        if (f.blockedRun) await new Promise(resolve => { f.releaseRun = resolve; });
        if (f.runSuccess) {
          f.history.unshift({ id: 'manual-success', jobId: 'nightly', jobName: '夜间镜像检查', at: Date.now(), status: 'success', summary: '已完成镜像检查', warnings: f.warnings });
          return json({ ok: true, summary: '已完成镜像检查', warnings: f.warnings });
        }
        f.history.unshift({ id: 'manual', jobId: 'nightly', jobName: '夜间镜像检查', at: Date.now(), status: 'failed', error: '本次执行连接超时', durationMs: 2333 });
        return json({ message: '本次执行连接超时' }, 502);
      }
      return original(input, init);
    };
  }, { historyFailure });
  await page.goto('./#/cron');
  await expect(page.locator('[data-job-id]')).toHaveCount(2);
}

test('成功历史可用键盘展开备份记录警告', async ({ page }) => {
  await installCronFixture(page);
  const summary = page.locator('tbody summary').filter({ hasText: '查看执行结果' });
  await summary.focus(); await page.keyboard.press('Enter');
  await expect(page.getByText('数据卷备份完成,共 1 个卷；事件中心记录未确认，无需重复执行。', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('已完成执行保留记录警告，成功删除后不要求重复确认', async ({ page }) => {
  await installCronFixture(page);
  await page.evaluate(() => { window.cronFixture.runSuccess = true; window.cronFixture.warnings = [{ code: 'event_not_recorded', message: '事件中心记录未确认，请检查平台数据库与日志。' }]; });
  await page.locator('[data-job-id="nightly"]').getByRole('button', { name: '立即执行', exact: true }).click();
  await expect(page.locator('.cron-feedback')).toContainText('已完成镜像检查');
  await expect(page.locator('.cron-recording-warnings')).toContainText('事件中心记录未确认');
  await expect(page.locator('tbody')).toContainText('事件中心记录未确认');
  await page.getByRole('button', { name: '删除定时任务 夜间镜像检查', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '删除定时任务', exact: true });
  await dialog.getByRole('button', { name: '删除任务', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('[data-job-id="nightly"]')).toHaveCount(0);
  await expect(page.locator('.cron-recording-warnings')).toContainText('已完成项无需重复执行');
  expect(await page.evaluate(() => window.cronFixture.writes.length)).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('任务清单和历史独立恢复，手动刷新显示真实错误', async ({ page }) => {
  await installCronFixture(page, { historyFailure: true });
  await expect(page.getByRole('alert')).toContainText('执行历史暂不可用');
  const reads = await page.evaluate(() => window.cronFixture.listReads);
  await page.evaluate(() => { window.cronFixture.historyFailure = false; });
  await page.getByRole('button', { name: '重试历史', exact: true }).click();
  await expect(page.locator('.cron-history tbody tr')).toHaveCount(2);
  expect(await page.evaluate(() => window.cronFixture.listReads)).toBe(reads);
  await page.evaluate(() => { window.cronFixture.listFailure = true; });
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('任务列表暂不可用');
  await expect(page.locator('[data-job-id]')).toHaveCount(2);
  await page.evaluate(() => { window.cronFixture.listFailure = false; });
  await page.getByRole('button', { name: '重试加载', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('开关等待确认、失败恢复，成功后刷新失败仍保留确认状态', async ({ page }) => {
  await installCronFixture(page);
  const row = page.locator('[data-job-id=nightly]');
  const toggle = row.getByRole('checkbox');
  await page.evaluate(() => { window.cronFixture.blockedWrite = true; window.cronFixture.writeFailure = true; });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeDisabled();
  await expect(row.getByRole('button', { name: '编辑定时任务 夜间镜像检查' })).toBeDisabled();
  await page.evaluate(() => window.cronFixture.releaseWrite());
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  await page.evaluate(() => { window.cronFixture.blockedWrite = false; window.cronFixture.writeFailure = false; window.cronFixture.failAfterWrite = true; });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByRole('alert')).toContainText('任务列表暂不可用');
  await expect(row).toContainText('已停用');
  expect(await page.evaluate(() => window.cronFixture.writes)).toHaveLength(2);
});

test('删除确认忙碌与错误留在原位，成功后历史可回看且焦点可用', async ({ page }) => {
  await installCronFixture(page);
  await page.evaluate(() => { window.cronFixture.blockedDelete = true; window.cronFixture.deleteFailure = true; });
  await page.locator('[data-job-id=nightly]').getByRole('button', { name: '删除定时任务 夜间镜像检查' }).click();
  const dialog = page.getByRole('dialog', { name: '删除定时任务' });
  await dialog.getByRole('button', { name: '删除任务', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '删除任务', exact: true })).toBeDisabled();
  await page.evaluate(() => { window.cronFixture.blockedDelete = false; window.cronFixture.releaseDelete(); });
  await expect(dialog.getByRole('alert')).toContainText('删除暂不可用');
  await page.evaluate(() => { window.cronFixture.deleteFailure = false; window.cronFixture.failAfterWrite = true; });
  await dialog.getByRole('button', { name: '删除任务', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('[data-job-id=nightly]')).toHaveCount(0);
  await expect(page.locator('.cron-feedback')).toBeFocused();
  await expect(page.locator('.cron-feedback')).toBeInViewport();
  await expect(page.locator('.cron-history tbody tr')).toHaveCount(2);
});

test('编辑自定义周期、取消和保存连贯，刷新失败不丢确认的改名', async ({ page }) => {
  await installCronFixture(page);
  const row = page.locator('[data-job-id=nightly]');
  await row.getByRole('button', { name: '编辑定时任务 夜间镜像检查' }).click();
  const dialog = page.getByRole('dialog', { name: '编辑定时任务' });
  await expect(dialog.getByLabel('Cron 表达式', { exact: true })).toHaveValue('*/15 * * * *');
  await dialog.getByLabel('任务名称', { exact: true }).fill('取消的改名');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(row).toContainText('夜间镜像检查');
  await row.getByRole('button', { name: '编辑定时任务 夜间镜像检查' }).click();
  await expect(dialog.getByLabel('任务名称', { exact: true })).toHaveValue('夜间镜像检查');
  await dialog.getByLabel('任务名称', { exact: true }).fill('新的检查计划');
  await expect(dialog.locator('.cron-preview time')).toHaveCount(3);
  await page.evaluate(() => { window.cronFixture.blockedWrite = true; window.cronFixture.failAfterWrite = true; });
  await dialog.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
  await page.evaluate(() => window.cronFixture.releaseWrite());
  await expect(dialog).not.toBeVisible();
  await expect(row).toContainText('新的检查计划');
  await expect(page.getByRole('alert')).toContainText('任务列表暂不可用');
  expect(await page.evaluate(() => window.cronFixture.writes)).toHaveLength(1);
});

test('手动执行失败后即时出现失败记录，可排序且恢复操作', async ({ page }) => {
  await installCronFixture(page);
  const row = page.locator('[data-job-id=nightly]');
  await page.evaluate(() => { window.cronFixture.blockedRun = true; });
  await row.getByRole('button', { name: '立即执行', exact: true }).click();
  await expect(row.getByRole('button', { name: '执行中', exact: true })).toBeDisabled();
  await expect(row.getByRole('checkbox')).toBeDisabled();
  await page.evaluate(() => window.cronFixture.releaseRun());
  await expect(page.locator('.cron-history tbody tr')).toHaveCount(3);
  await expect(page.locator('.cron-history tbody tr').first()).toContainText('夜间镜像检查');
  await expect(page.getByRole('alert')).toContainText('本次执行连接超时');
  await expect(row.getByRole('button', { name: '立即执行', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '定时执行历史：降序，点击升序', exact: true }).click();
  await expect(page.locator('.cron-history tbody tr').first()).toContainText('旧执行记录');
});

test('窄屏任务与历史可读，失败详情键盘展开，素材按需加载', async ({ page, isMobile }, testInfo) => {
  const images = [];
  page.on('request', request => { if (/schedule-\d+.*\.webp/.test(request.url())) images.push(request.url()); });
  await installCronFixture(page);
  if (isMobile) { await expect(page.locator('.cron-scene')).toBeHidden(); expect(images).toEqual([]); }
  else await expect(page.locator('.cron-scene img')).toHaveClass('is-loaded');
  const summary = page.locator('.cron-last-error summary');
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.cron-last-error')).toHaveAttribute('open', '');
  await page.keyboard.press('Enter');
  await page.screenshot({ path: testInfo.outputPath('cron-workspace.png'), fullPage: true });
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const row = page.locator('.cron-history tbody tr').first();
  await row.scrollIntoViewIfNeeded();
  const bounds = await row.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(321);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await summary.locator('svg').evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThanOrEqual(.001);
});

async function showInterruptedJob(page) {
  await installCronFixture(page);
  await page.evaluate(() => Object.assign(window.cronFixture.jobs[0], { enabled: false, nextRunAt: null, lastStatus: 'outcome_unknown', lastError: '执行结果未完整保存', pendingRun: { id: 'f'.repeat(24), status: 'outcome_unknown', startedAt: Date.now() } }));
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.locator('.cron-review-notice')).toBeVisible();
}
test('待核对任务阻止重做，核对失败保留说明，成功仍停用且未知记录可追溯', async ({ page }) => {
  await showInterruptedJob(page);
  const row = page.locator('[data-job-id=nightly]');
  for (const name of ['编辑定时任务 夜间镜像检查', '立即执行', '删除定时任务 夜间镜像检查']) await expect(row.getByRole('button', { name, exact: true })).toBeDisabled();
  await expect(row.getByRole('checkbox')).toBeDisabled();
  await row.getByRole('button', { name: '核对执行结果', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '核对执行结果', exact: true });
  const save = dialog.getByRole('button', { name: '保存核对说明' });
  await expect(save).toBeDisabled();
  await dialog.getByLabel('核对说明', { exact: true }).fill('已检查备份文件和节点日志，保留证据继续排查');
  await expect(save).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await page.evaluate(() => { window.cronFixture.reviewFailure = true; window.cronFixture.blockedReview = true; });
  await save.click(); await expect(save).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
  await page.evaluate(() => window.cronFixture.releaseReview());
  await expect(dialog.getByRole('alert')).toContainText('核对记录暂不可写');
  await expect(dialog.getByLabel('核对说明', { exact: true })).toHaveValue('已检查备份文件和节点日志，保留证据继续排查');
  await page.evaluate(() => { window.cronFixture.reviewFailure = false; window.cronFixture.blockedReview = false; window.cronFixture.failAfterWrite = true; });
  await save.click(); await expect(dialog).not.toBeVisible();
  await expect(page.locator('.cron-feedback')).toContainText('已核对，计划仍停用');
  await expect(row.getByRole('checkbox')).not.toBeChecked();
  await expect(page.locator('tbody')).toContainText('结果未确认');
  await page.getByText('已人工核对 · 查看说明', { exact: true }).click();
  await expect(page.getByText('已检查备份文件和节点日志，保留证据继续排查', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.cronFixture.writes.every(write => write.review))).toBe(true);
  expect(await page.evaluate(() => window.cronFixture.writes.length)).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('核对弹窗可取消且恢复焦点，手机布局无横向溢出', async ({ page }, testInfo) => {
  await showInterruptedJob(page);
  const open = page.getByRole('button', { name: '核对执行结果', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog', { name: '核对执行结果', exact: true });
  await dialog.getByLabel('核对说明', { exact: true }).fill('这是尚未提交的核对草稿');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(dialog).toHaveCSS('opacity', '1');
  await expect(page.locator('.modal-backdrop')).toHaveCSS('opacity', '1');
  await expect(dialog.getByRole('button', { name: '保存核对说明' })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('cron-review.png') });
  await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible(); await expect(open).toBeFocused();
  expect(await page.evaluate(() => window.cronFixture.writes.length)).toBe(0);
});

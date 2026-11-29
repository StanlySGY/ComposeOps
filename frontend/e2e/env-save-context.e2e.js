import { test, expect } from '@playwright/test';

async function openDelayedSave(page) {
  await page.goto('./#/dashboard'); await expect(page.locator('.app-header')).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    const f = window.envSaveFixture = { saves: [], applies: [], reads: 0 };
    const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    window.fetch = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/projects/cache/env') {
        if (init.method === 'PUT') {
          f.saves.push(JSON.parse(init.body));
          return new Promise(resolve => { f.finishSave = () => resolve(json({ ok: true, version: 'b'.repeat(64) })); });
        }
        f.reads++;
        return json({ raw: 'MODE=original\n', file: '.env', exists: true, version: (f.reads > 1 ? 'b' : 'a').repeat(64) });
      }
      if (path === '/api/v1/projects/cache/env/apply') {
        f.applies.push(JSON.parse(init.body));
        return new Response('data: {"type":"exit","data":{"code":0}}\n\n', { headers: { 'content-type': 'text/event-stream' } });
      }
      return original(input, init);
    };
  });
  await page.goto('./#/services?env=cache');
  const modal = page.getByRole('dialog', { name: 'cache', exact: true });
  await modal.getByLabel('MODE 变量值', { exact: true }).fill('retained-draft');
  await modal.getByRole('button', { name: '保存并应用', exact: true }).click();
  await page.getByRole('button', { name: '确认保存并重建', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.envSaveFixture.saves.length)).toBe(1);
  return modal;
}

test('离开保存中的环境变量弹窗，返回后保留草稿但不会自动重建', async ({ page }) => {
  const modal = await openDelayedSave(page);
  await page.goto('./#/dashboard'); await expect(modal).toHaveCount(0);
  await page.goto('./#/services'); await expect(modal).toBeVisible();
  await page.evaluate(() => window.envSaveFixture.finishSave());
  await expect(modal).toContainText('尚未确认上次保存或恢复结果');
  await expect(modal.getByLabel('MODE 变量值', { exact: true })).toHaveValue('retained-draft');
  await expect(modal.getByRole('button', { name: '仅保存文件', exact: true })).toBeDisabled();
  await expect(modal.getByRole('button', { name: '复制当前草稿', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: /操作输出/ })).toHaveCount(0);
  expect(await page.evaluate(() => window.envSaveFixture.applies.length)).toBe(0);
  // Deliberately discarding the retained draft and reading disk is the recovery path.
  await modal.getByRole('button', { name: '重新读取磁盘内容', exact: true }).click();
  await page.getByRole('dialog', { name: '未保存的修改', exact: true }).getByRole('button', { name: '继续', exact: true }).click();
  await expect(modal.getByLabel('MODE 变量值', { exact: true })).toHaveValue('original');
  await expect(modal.getByRole('button', { name: '仅保存文件', exact: true })).toBeEnabled();
  await modal.getByRole('button', { name: '仅保存文件', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.envSaveFixture.saves.length)).toBe(2);
  expect(await page.evaluate(() => window.envSaveFixture.saves[1].expectedVersion)).toBe('b'.repeat(64));
  await page.evaluate(() => window.envSaveFixture.finishSave());
  await expect(modal).toContainText('已与读取版本同步');
  expect(await page.evaluate(() => window.envSaveFixture.applies.length)).toBe(0);
});

test('切换节点时环境变量草稿可复制，迟到保存不会向新节点继续应用', async ({ page }) => {
  const modal = await openDelayedSave(page);
  await page.evaluate(() => { window.dispatchEvent(new Event('composeops:host-changed')); window.envSaveFixture.finishSave(); });
  await expect(modal).toContainText('节点已切换，这份草稿仍属于原项目');
  await expect(modal.getByLabel('MODE 变量值', { exact: true })).toHaveValue('retained-draft');
  await expect(modal.getByRole('button', { name: '复制当前草稿', exact: true })).toBeVisible();
  await expect(modal.getByRole('button', { name: '保存并应用', exact: true })).toBeDisabled();
  await expect(page.getByRole('dialog', { name: /操作输出/ })).toHaveCount(0);
  expect(await page.evaluate(() => window.envSaveFixture.applies.length)).toBe(0);
  await page.screenshot({ path: test.info().outputPath('retained-env-draft.png'), fullPage: true });
});

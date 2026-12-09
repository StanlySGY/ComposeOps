import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../src/api/client.js';

afterEach(() => vi.unstubAllGlobals());
it('巡检摘要的页面取消信号到达网络请求，取消不触发自动重试', async () => {
  const controller = new AbortController();
  const fetch = vi.fn((_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new DOMException('取消读取', 'AbortError')), { once: true });
  }));
  vi.stubGlobal('fetch', fetch);
  const pending = api.getInspectionOverview(1, { signal: controller.signal });
  expect(fetch).toHaveBeenCalledWith('/api/v1/ops/inspection/overview?limit=1', expect.objectContaining({ signal: controller.signal }));
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

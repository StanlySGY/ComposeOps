import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { navigationRecovery } from '../src/lib/navigation-recovery.js';
import WorkspaceNavigation from '../src/components/WorkspaceNavigation.vue';

let wrapper;
afterEach(() => { wrapper?.unmount(); vi.restoreAllMocks(); });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
async function setup(loader) {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/dashboard', name: 'dashboard', component: { template: '<p>总览</p>' } },
    { path: '/cron', name: 'cron', component: loader },
    { path: '/settings', name: 'settings', component: { template: '<p>设置</p>' } },
  ] });
  await router.push('/dashboard');
  wrapper = mount(WorkspaceNavigation, { global: { plugins: [router], stubs: { ReturnLink: true } } });
  return router;
}
const button = name => wrapper.findAll('button').find(item => item.text().includes(name));

describe('路由加载失败的恢复入口', () => {
  it('身份检查期间已发生的首次加载失败，在工作台挂载后仍可恢复', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/dashboard', name: 'dashboard', component: { template: '<p>总览</p>' } },
      { path: '/cron', name: 'cron', component: () => Promise.reject(new Error('early chunk failure')) },
    ] });
    navigationRecovery(router);
    router.options.history.replace('/cron?filter=enabled');
    await router.push('/cron?filter=enabled').catch(() => {});
    wrapper = mount(WorkspaceNavigation, { global: { plugins: [router], stubs: { ReturnLink: true } } });
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('未能打开「定时任务」');
    expect(wrapper.get('.navigation-error a').attributes('href')).toBe('/cron?filter=enabled');
  });
  it('工作台离开后清除错误，旧跳转迟到失败不会带入下一次挂载', async () => {
    const pending = deferred();
    const router = await setup(() => pending.promise);
    const recovery = navigationRecovery(router);
    const navigating = router.push('/cron').catch(() => {}); await flushPromises();
    wrapper.unmount();
    pending.reject(new Error('late after logout')); await navigating;
    expect(recovery.error.value).toBeNull();
  });
  it('失败明确指出未打开的目标，保留当前页且不展示内部错误', async () => {
    const router = await setup(() => Promise.reject(new Error('Failed to fetch /private-secret.js')));
    await router.push('/cron?filter=enabled').catch(() => {});
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('未能打开「定时任务」');
    expect(wrapper.get('.navigation-error a').attributes('href')).toBe('/cron?filter=enabled');
    expect(wrapper.get('.navigation-error a').attributes('rel')).toContain('noopener');
    expect(wrapper.get('.navigation-error a').attributes('target')).toBe('_blank');
    expect(wrapper.text()).toContain('未保存');
    expect(wrapper.text()).not.toContain('private-secret');
    expect(router.currentRoute.value.name).toBe('dashboard');
    expect(wrapper.get('nav').attributes('aria-busy')).toBe('false');
  });
  it('用户重试保留目标查询，等待期间锁定，成功清理错误', async () => {
    const next = deferred();
    const loader = vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(() => next.promise);
    const router = await setup(loader);
    await router.push('/cron?filter=enabled').catch(() => {}); await flushPromises();
    await button('重试打开').trigger('click');
    expect(button('正在重试').attributes('disabled')).toBeDefined();
    next.resolve({ template: '<p>任务</p>' }); await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/cron?filter=enabled');
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(loader).toHaveBeenCalledTimes(2);
  });
  it('重复失败保留恢复入口，不产生未处理拒绝', async () => {
    const router = await setup(() => Promise.reject(new Error('offline')));
    await router.push('/cron').catch(() => {}); await flushPromises();
    await button('重试打开').trigger('click'); await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('定时任务');
    expect(button('重试打开').attributes('disabled')).toBeUndefined();
  });
  it('取消导航不伪装加载错误，成功前往另一页面后清理旧提示', async () => {
    const router = await setup(() => Promise.reject(new Error('offline')));
    await router.push('/cron').catch(() => {}); await flushPromises();
    const remove = router.beforeEach(to => to.name === 'settings' ? false : undefined);
    await router.push('/settings'); await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('定时任务');
    remove(); await router.push('/settings'); await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
  it('迟到失败不能覆盖已成功打开的新页面', async () => {
    const pending = deferred();
    const router = await setup(() => pending.promise);
    const failedNavigation = router.push('/cron').catch(() => {});
    await flushPromises();
    await router.push('/settings');
    pending.reject(new Error('late error'));
    await failedNavigation; await flushPromises();
    expect(router.currentRoute.value.name).toBe('settings');
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
  it('同一路径的较早失败不能覆盖后来已经成功的跳转', async () => {
    const pending = deferred();
    const loader = vi.fn().mockImplementationOnce(() => pending.promise).mockResolvedValueOnce({ template: '<p>任务</p>' });
    const router = await setup(loader);
    const first = router.push('/cron').catch(() => {}); await flushPromises();
    await router.push('/cron');
    pending.reject(new Error('earlier same route')); await first; await flushPromises();
    expect(router.currentRoute.value.name).toBe('cron');
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
  it('关闭提示只清除提示，不发出新的导航', async () => {
    const router = await setup(() => Promise.reject(new Error('offline')));
    await router.push('/cron').catch(() => {}); await flushPromises();
    await button('关闭提示').trigger('click');
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(router.currentRoute.value.name).toBe('dashboard');
  });
});

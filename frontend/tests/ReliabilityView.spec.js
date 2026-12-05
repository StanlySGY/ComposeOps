import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, ref, nextTick } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
const api = vi.hoisted(() => ({ getSreProfiles: vi.fn(), getSreTargets: vi.fn(), saveSreProfile: vi.fn(), pauseSreProfile: vi.fn(), saveSreAutonomy: vi.fn() }));
vi.mock('../src/api/client.js', () => ({ api }));
const { default: ReliabilityPage } = await import('../src/views/ReliabilityView.vue');
let wrapper, router, profile;
const cachedHost = shown => defineComponent({ components: { ReliabilityPage }, setup: () => ({ shown }), template: '<KeepAlive><ReliabilityPage v-if="shown" /></KeepAlive>' });
const button = text => [...document.body.querySelectorAll('button')].find(item => item.textContent.trim() === text);
beforeEach(async () => {
  vi.useFakeTimers(); vi.resetAllMocks();
  profile = { id: 'p1', projectId: 'app-1', projectName: 'wiki', serviceName: 'web', hostId: 'node-a', version: 1, enabled: true,
    config: { url: 'http://localhost/health', expectedStatus: 200, timeoutMs: 3000, maxLatencyMs: 1000, failureThreshold: 3, targetPercent: 99.9, windowDays: 7 },
    statistics: { observedAvailabilityPercent: 100, coveragePercent: 25, unknownMs: 90000, samples: 1, budgetRemainingMs: -89000 }, policy: null,
    latest: { at: Date.now(), outcome: 'good' } };
  api.getSreProfiles.mockImplementation(async () => ({ profiles: [JSON.parse(JSON.stringify(profile))], insights: {} }));
  api.getSreTargets.mockResolvedValue({ targets: [{ projectId: 'app-1', projectName: 'wiki', hostId: 'node-a', services: ['web'] }] });
  api.saveSreProfile.mockResolvedValue({ profile }); api.saveSreAutonomy.mockResolvedValue({ policy: { id: 'policy', enabled: true, profileVersion: 1 } }); api.pauseSreProfile.mockResolvedValue({ profile: { ...profile, enabled: false } });
  router = createRouter({ history: createMemoryHistory(), routes: ['/reliability', '/oncall'].map(path => ({ path, component: { template: '<div />' } })) });
  await router.push('/reliability'); await router.isReady();
});
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.useRealTimers(); document.body.innerHTML = ''; });
async function render(component = ReliabilityPage) { wrapper = mount(component, { global: { plugins: [router] }, attachTo: document.body }); await flushPromises(); }
it('覆盖不足单独展示，暂停或过期探针不能标记达标', async () => {
  await render(); expect(wrapper.text()).toContain('100.00%'); expect(wrapper.text()).toContain('25.00%'); expect(wrapper.text()).toContain('覆盖率不足');
  profile.latest.at = Date.now() - 90000;
  await vi.advanceTimersByTimeAsync(15000); await flushPromises();
  expect(wrapper.text()).toContain('观测不足'); expect(wrapper.text()).not.toContain('探针达标');
});
it('范围标题使用当前节点的应用名称，其他节点不能借用同项目标识的名称', async () => {
  await router.push('/reliability?tab=targets&hostId=node-a&projectId=app-1');
  await render(); expect(wrapper.text()).toContain('当前应用范围：wiki · node-a');
  await router.push('/reliability?tab=targets&hostId=node-b&projectId=app-1'); await flushPromises();
  expect(wrapper.text()).toContain('当前应用范围：app-1 · node-b'); expect(wrapper.text()).not.toContain('当前应用范围：wiki · node-b');
});
it('自动授权必须二次确认，确认固定应用和预算，等待期间防重复', async () => {
  await render(); button('审阅自动授权').click(); await flushPromises();
  document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flushPromises();
  expect(api.saveSreAutonomy).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('wiki / web · node-a');
  let finish; api.saveSreAutonomy.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  button('确认授权').click(); await nextTick();
  expect(api.saveSreAutonomy).toHaveBeenCalledWith('p1', expect.objectContaining({ confirm: 'ENABLE_AUTONOMY', maxDaily: 1, cooldownMs: 3600000, enabled: true, version: 0, profileVersion: 1 }));
  expect(button('确认授权').disabled).toBe(true);
  finish({ policy: { id: 'policy', enabled: true, profileVersion: 1 } }); await flushPromises(); expect(document.body.textContent).toContain('应用自动处置授权已保存');
});
it('目标保存失败保留输入与错误，成功后关闭编辑器', async () => {
  await render(); button('编辑目标').click(); await flushPromises();
  expect(document.body.textContent).toContain('已有自动授权会停用');
  api.saveSreProfile.mockRejectedValueOnce(Object.assign(new Error('地址格式错误'), { status: 400 }));
  document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flushPromises();
  expect(document.body.textContent).toContain('地址格式错误'); expect(document.querySelector('input[type=url]').value).toBe('http://localhost/health');
  document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flushPromises();
  expect(api.saveSreProfile).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'p1', version: 1, hostId: 'node-a' }));
});
it('暂停即时请求后端并保留操作反馈，轮询失败不显示空白健康态', async () => {
  await render(); button('暂停探针与授权').click(); await flushPromises();
  expect(api.pauseSreProfile).toHaveBeenCalledWith('p1');
  api.getSreProfiles.mockRejectedValueOnce(new Error('offline'));
  await vi.advanceTimersByTimeAsync(15000); await flushPromises();
  expect(wrapper.text()).toContain('offline'); expect(wrapper.text()).toContain('wiki / web');
});
it('失活释放请求与定时器，恢复时只启动一个轮询', async () => {
  const shown = ref(true);
  const Host = cachedHost(shown);
  await render(Host); const signal = api.getSreProfiles.mock.calls[0][0];
  shown.value = false; await nextTick(); expect(signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(45000); expect(api.getSreProfiles).toHaveBeenCalledTimes(1);
  shown.value = true; await nextTick(); await flushPromises(); expect(api.getSreProfiles).toHaveBeenCalledTimes(2);
  wrapper.unmount(); wrapper = null; await vi.advanceTimersByTimeAsync(45000); expect(api.getSreProfiles).toHaveBeenCalledTimes(2);
});
const submit = async () => { document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flushPromises(); };
it('目标目录读取失败保留旧展示但禁用写操作', async () => {
  await render(); api.getSreProfiles.mockRejectedValue(Error('节点离线')); await vi.advanceTimersByTimeAsync(15000);
  expect(wrapper.text()).toContain('wiki / web'); expect(button('编辑目标').disabled).toBe(true); expect(button('审阅自动授权').disabled).toBe(true);
});
it('未知保存结果阻止重发，先关闭编辑器核对', async () => {
  await render(); button('编辑目标').click(); await flushPromises(); api.saveSreProfile.mockRejectedValue(Error('响应丢失'));
  await submit(); expect(document.body.textContent).toContain('结果未确认');
  await submit(); expect(api.saveSreProfile).toHaveBeenCalledTimes(1); expect(button('关闭并核对目标')).toBeDefined();
});
it('账号变化清除正在审阅的授权和旧目标信息', async () => {
  await render(); button('审阅自动授权').click(); await flushPromises(); await submit();
  api.getSreProfiles.mockResolvedValue({ profiles: [], insights: {} }); advanceAuthEpoch(); await flushPromises();
  expect(document.querySelector('[role=dialog]')).toBeNull(); expect(wrapper.text()).not.toContain('wiki / web');
});
it('轮询发现目标版本变化后废弃旧授权确认', async () => {
  await render(); button('审阅自动授权').click(); await flushPromises(); await submit();
  profile.version++; await vi.advanceTimersByTimeAsync(15000); await flushPromises();
  expect(button('确认授权')).toBeUndefined(); expect(wrapper.text()).toContain('重新审阅'); expect(api.saveSreAutonomy).not.toHaveBeenCalled();
});
it('缓存失活清空草稿，重新激活不显示迟到写入成功', async () => {
  let finish; api.pauseSreProfile.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const shown = ref(true), Host = cachedHost(shown);
  await render(Host); button('暂停探针与授权').click(); await nextTick();
  shown.value = false; await nextTick(); shown.value = true; await nextTick(); await flushPromises();
  expect(button('添加应用目标').disabled).toBe(true); finish({}); await flushPromises();
  expect(wrapper.text()).not.toContain('已暂停探针并撤销自动处置授权'); expect(button('添加应用目标').disabled).toBe(false);
  button('编辑目标').click(); await flushPromises(); shown.value = false; await nextTick(); shown.value = true; await nextTick(); await flushPromises();
  expect(document.querySelector('form')).toBeNull();
});
it('新建目标重新读取项目失败时不显示上次项目选项', async () => {
  await render(); button('添加应用目标').click(); await flushPromises();
  button('取消').click(); await flushPromises(); api.getSreTargets.mockRejectedValue(Error('项目列表失败'));
  button('添加应用目标').click(); await flushPromises();
  expect(document.querySelectorAll('select option').length).toBe(1); expect(button('保存目标').disabled || button('保存目标').closest('fieldset')?.disabled).toBe(true);
});
it('授权结果未知关闭确认，轮询不能自动解锁重复授权', async () => {
  await render(); button('审阅自动授权').click(); await flushPromises(); await submit();
  api.saveSreAutonomy.mockRejectedValue(Error('授权响应丢失')); button('确认授权').click(); await flushPromises();
  expect(document.querySelector('[role=dialog]')).toBeNull(); expect(wrapper.text()).toContain('结果未确认');
  const reads = api.getSreProfiles.mock.calls.length; await vi.advanceTimersByTimeAsync(30000);
  expect(api.getSreProfiles).toHaveBeenCalledTimes(reads); expect(button('审阅自动授权').disabled).toBe(true);
  button('刷新数据').click(); await flushPromises(); expect(button('审阅自动授权').disabled).toBe(false); expect(api.saveSreAutonomy).toHaveBeenCalledTimes(1);
});
it('不完整写入响应不能显示成功', async () => {
  await render(); api.pauseSreProfile.mockResolvedValue({}); button('暂停探针与授权').click(); await flushPromises();
  expect(wrapper.text()).toContain('操作响应不完整'); expect(wrapper.text()).not.toContain('已暂停探针并撤销自动处置授权');
});
it('授权确认期间读取失败时关闭旧确认', async () => {
  await render(); button('审阅自动授权').click(); await flushPromises(); await submit();
  api.getSreProfiles.mockRejectedValue(Error('无法复核目标')); await vi.advanceTimersByTimeAsync(15000);
  expect(button('确认授权')).toBeUndefined(); expect(wrapper.text()).toContain('无法复核目标');
});

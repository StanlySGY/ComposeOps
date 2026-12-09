import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { useServicesStore } from '../src/stores/services.js';
import { useHostsStore } from '../src/stores/hosts.js';
import { useProjectGroupsStore } from '../src/stores/project-groups.js';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
import { api } from '../src/api/client.js';

vi.mock('../src/api/client.js', async importOriginal => {
  const original = await importOriginal();
  return { ...original, api: { ...original.api, getInspectionOverview: vi.fn(), getUpdateSettings: vi.fn() } };
});
vi.mock('../src/composables/useAgentConsole.js', () => ({ useAgentConsole: () => ({ openAgent: vi.fn(), updateAgentContext: vi.fn() }) }));
vi.mock('../src/composables/useAgentPageContext.js', () => ({ useAgentPageContext: vi.fn() }));
vi.mock('../src/composables/useWebSocket.js', () => ({ useWebSocket: () => ({ connect: vi.fn(), disconnect: vi.fn() }) }));
vi.mock('../src/composables/useKeyboardNavigation.js', () => ({ useKeyboardNavigation: vi.fn() }));
vi.mock('../src/composables/usePullRefresh.js', () => ({ usePullRefresh: vi.fn() }));
import ServicesView from '../src/views/ServicesView.vue';

const report = summary => ({ latest: { id: summary, summary, score: 90, grade: 'healthy', hostName: '历史节点', findings: [] }, reports: [] });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
let wrapper, shown, pinia, store;
async function start() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/services', name: 'services', component: {} }] });
  await router.push('/services'); await router.isReady();
  shown = ref(true);
  wrapper = mount(defineComponent({ components: { ServicesView }, setup: () => ({ shown }), template: '<KeepAlive><ServicesView v-if="shown" /></KeepAlive>' }), {
    shallow: true, global: { plugins: [pinia, router], stubs: { ServicesView: false, KeepAlive: false } },
  });
  await flushPromises();
}
async function show(value) { shown.value = value; await nextTick(); await flushPromises(); }
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); localStorage.setItem('services.inspectionCollapsed', '0');
  pinia = createPinia(); setActivePinia(pinia); store = useServicesStore();
  store.projects = [{ id: 'p1', projectName: 'fixture', managed: true, containers: [], services: [] }];
  vi.spyOn(store, 'refresh').mockResolvedValue();
  vi.spyOn(store, 'startWebSocket').mockImplementation(() => {});
  vi.spyOn(store, 'stopWebSocket').mockImplementation(() => {});
  vi.spyOn(store, 'stopAutoRefresh').mockImplementation(() => {});
  vi.spyOn(useProjectGroupsStore(), 'load').mockResolvedValue();
  api.getUpdateSettings.mockReset().mockResolvedValue({ lastResults: [] });
  api.getInspectionOverview.mockReset().mockResolvedValue(report('初始报告'));
});
afterEach(() => { wrapper?.unmount(); wrapper = null; disposePinia(pinia); vi.restoreAllMocks(); });

describe('服务页巡检读取的页面和会话归属', () => {
  it('首次只读一次，缓存页面返回时刷新最近报告', async () => {
    await start(); expect(api.getInspectionOverview).toHaveBeenCalledTimes(1); expect(wrapper.text()).toContain('初始报告');
    await show(false); api.getInspectionOverview.mockResolvedValue(report('返回后的新报告')); await show(true);
    expect(api.getInspectionOverview).toHaveBeenCalledTimes(2); expect(wrapper.text()).toContain('返回后的新报告');
  });
  it('离开页面取消读取，旧成功不能覆盖重新激活后的报告', async () => {
    const old = deferred(); api.getInspectionOverview.mockReturnValueOnce(old.promise); await start();
    const signal = api.getInspectionOverview.mock.calls[0][1]?.signal;
    await show(false); expect(signal?.aborted).toBe(true);
    api.getInspectionOverview.mockResolvedValue(report('当前报告')); await show(true);
    old.resolve(report('迟到旧报告')); await flushPromises();
    expect(wrapper.text()).toContain('当前报告'); expect(wrapper.text()).not.toContain('迟到旧报告');
  });
  it('旧失败和 finally 不能清空新报告或提前解除新请求的加载状态', async () => {
    const old = deferred(), current = deferred(); api.getInspectionOverview.mockReturnValueOnce(old.promise); await start();
    await show(false); api.getInspectionOverview.mockReturnValueOnce(current.promise); await show(true);
    old.reject(new Error('旧读取失败')); await flushPromises();
    await wrapper.find('.service-refresh-toolbar button').trigger('click'); await flushPromises();
    expect(api.getInspectionOverview).toHaveBeenCalledTimes(2);
    current.resolve(report('新报告')); await flushPromises(); expect(wrapper.text()).toContain('新报告');
  });
  it('切换节点立即清空并刷新，历史报告仍保留其真实节点标签', async () => {
    await start(); const pending = deferred(); api.getInspectionOverview.mockReturnValueOnce(pending.promise);
    useHostsStore().activeHostId = 'remote'; await nextTick();
    expect(wrapper.text()).not.toContain('初始报告'); expect(api.getInspectionOverview).toHaveBeenCalledTimes(2);
    pending.resolve(report('最新全局报告')); await flushPromises();
    expect(wrapper.text()).toContain('最近一次巡检 · 历史节点'); expect(wrapper.text()).toContain('最新全局报告');
  });
  it('账号变化清空已显示报告并丢弃旧账号迟到读取', async () => {
    await start(); const pending = deferred(); api.getInspectionOverview.mockReturnValueOnce(pending.promise);
    await wrapper.find('.service-refresh-toolbar button').trigger('click'); await flushPromises();
    expect(api.getInspectionOverview).toHaveBeenCalledTimes(2);
    advanceAuthEpoch(); await nextTick(); expect(wrapper.text()).not.toContain('初始报告');
    pending.resolve(report('旧账号报告')); await flushPromises(); expect(wrapper.text()).not.toContain('旧账号报告');
    expect(api.getInspectionOverview).toHaveBeenCalledTimes(2);
  });
  it('隐藏期间节点变化不读取，返回后才读；卸载取消当前读取', async () => {
    await start(); await show(false); useHostsStore().activeHostId = 'remote'; await flushPromises();
    expect(api.getInspectionOverview).toHaveBeenCalledTimes(1);
    const pending = deferred(); api.getInspectionOverview.mockReturnValueOnce(pending.promise); await show(true);
    const signal = api.getInspectionOverview.mock.calls[1][1]?.signal;
    wrapper.unmount(); wrapper = null; expect(signal?.aborted).toBe(true);
    pending.resolve(report('卸载后')); await flushPromises();
  });
  it('手动刷新同时更新巡检摘要', async () => {
    await start(); api.getInspectionOverview.mockResolvedValue(report('刷新后的报告'));
    await wrapper.find('.service-refresh-toolbar button').trigger('click'); await flushPromises();
    expect(wrapper.text()).toContain('刷新后的报告'); expect(store.refresh).toHaveBeenLastCalledWith(true);
  });
  it('同一账号刷新凭据后重新读取，旧请求不能恢复已清空的摘要', async () => {
    const old = deferred(); api.getInspectionOverview.mockReturnValueOnce(old.promise); await start();
    const signal = api.getInspectionOverview.mock.calls[0][1].signal;
    api.getInspectionOverview.mockResolvedValue(report('凭据更新后的报告'));
    advanceAuthEpoch({ identityChanged: false }); await flushPromises();
    expect(signal.aborted).toBe(true); expect(api.getInspectionOverview).toHaveBeenCalledTimes(2);
    old.reject(new Error('旧凭据失败')); await flushPromises(); expect(wrapper.text()).toContain('凭据更新后的报告');
  });
  it('项目初始化较慢时仍可读取巡检，失活后的初始化不能重新开启读取', async () => {
    const pending = deferred(); store.refresh.mockReturnValueOnce(pending.promise);
    await start(); expect(wrapper.text()).toContain('初始报告');
    await show(false); pending.resolve(); await flushPromises();
    expect(api.getInspectionOverview).toHaveBeenCalledTimes(1); expect(store.startWebSocket).not.toHaveBeenCalled();
    api.getInspectionOverview.mockResolvedValue(report('重新进入报告')); await show(true);
    expect(wrapper.text()).toContain('重新进入报告'); expect(store.startWebSocket).toHaveBeenCalledTimes(1);
  });
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, ref, nextTick } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
const api = vi.hoisted(() => ({ getSreTargets: vi.fn(), getSreProfiles: vi.fn(), getSreResource: vi.fn() }));
vi.mock('../src/api/client.js', () => ({ api }));
import Journey from '../src/components/ApplicationJourney.vue';
let wrapper, router;
const a = { hostId: 'a', projectId: 'app', projectName: 'A' }, b = { hostId: 'b', projectId: 'app', projectName: 'B' };
const context = scope => ({ ...scope, profiles: [], recoveryPlans: [], notifications: { ready: false } });
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetAllMocks(); api.getSreProfiles.mockResolvedValue({ profiles: [] }); api.getSreTargets.mockResolvedValue({ targets: [a, b] });
  api.getSreResource.mockImplementation(async path => path.startsWith('onboarding/context') ? context(path.includes('hostId=b') ? b : a) : path.startsWith('releases') ? { releases: [] } : { backups: [], runs: [] });
  router = createRouter({ history: createMemoryHistory(), routes: ['/reliability', '/settings'].map(path => ({ path, component: { template: '<div />' } })) });
  await router.push('/reliability?tab=journey');
});
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function render() { wrapper = mount(Journey, { props: { scope: a }, global: { plugins: [router] } }); await flushPromises(); }
it('进度入口保留应用范围和通知设置返回地址，不执行写操作', async () => {
  await render(); const links = wrapper.findAll('a');
  expect(links.find(row => row.text() === '前往通知设置').attributes('href')).toContain('returnTo=');
  expect(links.filter(row => row.text() === '查看与继续').every(row => row.attributes('href').includes('hostId=a&projectId=app'))).toBe(true);
  expect(wrapper.text()).toContain('外部通知待配置');
});
it('部分记录读取失败显示缺口，不报告尚无记录或整体完成', async () => {
  api.getSreResource.mockImplementation(async path => { if (path === 'business-recovery') throw Error('offline'); return path.startsWith('releases') ? { releases: [] } : context(a); });
  await render(); expect(wrapper.text()).toContain('业务恢复记录读取失败'); expect(wrapper.text()).toContain('记录读取失败'); expect(wrapper.text()).not.toContain('未读到当前版本演练');
});
it('切换节点丢弃慢响应，账号变化清空旧内容，销毁取消读取', async () => {
  let finish;
  api.getSreResource.mockImplementation(path => path.includes('hostId=a') ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(path.startsWith('onboarding/context') ? context(b) : path.startsWith('releases') ? { releases: [] } : { backups: [], runs: [] }));
  await render(); const signal = api.getSreTargets.mock.calls[0][0];
  await wrapper.setProps({ scope: b }); await flushPromises(); expect(signal.aborted).toBe(true);
  finish(context(a)); await flushPromises(); expect(wrapper.find('p.font-semibold').text()).toBe('B · b');
  api.getSreTargets.mockReturnValue(new Promise(() => {})); advanceAuthEpoch(); await flushPromises(); expect(wrapper.text()).not.toContain('B · b');
  const last = api.getSreTargets.mock.calls.at(-1)[0]; wrapper.unmount(); wrapper = null; expect(last.aborted).toBe(true);
});
it('后端返回另一节点的上下文时阻止拼接证据', async () => {
  api.getSreResource.mockResolvedValue(context(b)); await render();
  expect(wrapper.text()).toContain('应用范围响应不完整'); expect(wrapper.findAll('article')).toHaveLength(0);
});
it('慢刷新期间探针自动过期并保留最近读取时间，不冻结为当前达标', async () => {
  const profile = { ...a, id: 'health', version: 1, enabled: true, latest: { at: Date.now(), outcome: 'good' } };
  api.getSreProfiles.mockResolvedValue({ profiles: [profile] });
  api.getSreResource.mockImplementation(async path => path.startsWith('onboarding/context') ? { ...context(a), profiles: [profile] } : path.startsWith('releases') ? { releases: [] } : { backups: [], runs: [] });
  await render(); expect(wrapper.text()).toContain('当前探针达标');
  const observed = wrapper.find('time').attributes('datetime');
  api.getSreTargets.mockReturnValue(new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(61000); await flushPromises();
  expect(wrapper.text()).not.toContain('当前探针达标'); expect(wrapper.text()).toContain('需要核对观测');
  expect(wrapper.text()).toContain('超过 60 秒未取得新数据'); expect(wrapper.find('time').attributes('datetime')).toBe(observed);
});
it('逐计划展开后能定位失败记录，成功计划不会遮住另一计划的缺口', async () => {
  const plans = ['db', 'orders'].map((dbService, index) => ({ ...a, id: 'p' + index, version: 2, enabled: true, config: { dbService, database: dbService, rpoMinutes: 60 } }));
  const runs = plans.map((plan, index) => ({ id: 'r' + index, planId: plan.id, version: 2, snapshot: { plan }, status: index ? 'failed' : 'passed', createdAt: Date.now(), result: { businessRecoveryVerified: true, cleanupComplete: true } }));
  api.getSreResource.mockImplementation(async path => path.startsWith('onboarding/context') ? { ...context(a), recoveryPlans: plans } : path.startsWith('releases') ? { releases: [] } : { backups: [], runs });
  await render(); const recovery = wrapper.find('article[aria-label="业务恢复"]');
  expect(recovery.text()).toContain('1 / 2 个启用计划证据达标'); expect(recovery.text()).toContain('最近恢复需核对');
  expect(wrapper.find('aside a').attributes('href')).toContain('operationId=r1');
  const links = recovery.findAll('a').filter(link => link.text() === '核对原记录');
  expect(links.map(link => link.attributes('href'))).toEqual(expect.arrayContaining([expect.stringContaining('operationId=r0'), expect.stringContaining('operationId=r1')]));
});
it('页面隐藏和缓存失活释放时钟及轮询，回到前台立即核对', async () => {
  const shown = ref(true), Host = defineComponent({ components: { Journey }, setup: () => ({ shown, a }), template: '<KeepAlive><Journey v-if="shown" :scope="a" /></KeepAlive>' });
  wrapper = mount(Host, { global: { plugins: [router] } }); await flushPromises();
  const visibleTimers = vi.getTimerCount(); expect(visibleTimers).toBeGreaterThan(0);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange')); await nextTick(); expect(vi.getTimerCount()).toBe(0);
  const reads = api.getSreTargets.mock.calls.length; await vi.advanceTimersByTimeAsync(90000); expect(api.getSreTargets).toHaveBeenCalledTimes(reads);
  hidden.mockReturnValue(false); document.dispatchEvent(new Event('visibilitychange')); await flushPromises(); expect(api.getSreTargets).toHaveBeenCalledTimes(reads + 1);
  shown.value = false; await nextTick(); expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(90000); expect(api.getSreTargets).toHaveBeenCalledTimes(reads + 1);
  shown.value = true; await nextTick(); await flushPromises(); expect(vi.getTimerCount()).toBe(visibleTimers);
  wrapper.unmount(); wrapper = null; expect(vi.getTimerCount()).toBe(0);
});

function downloads() {
  const create = vi.fn(() => 'blob:handoff-fixture'), revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  return { create, revoke, click };
}
const exportButton = () => wrapper.findAll('button').find(button => button.text() === '下载运维交接摘要');
it('下载交接使用本地 JSON，不重发操作，释放临时链接并反馈发起状态', async () => {
  const { create, revoke, click } = downloads();
  await render(); const requests = api.getSreResource.mock.calls.length;
  expect(api.getSreResource.mock.calls.some(([path]) => path === 'releases?hostId=a&projectId=app')).toBe(true);
  await exportButton().trigger('click');
  expect(create).toHaveBeenCalledTimes(1); expect(create.mock.calls[0][0].type).toBe('application/json;charset=utf-8');
  expect(click).toHaveBeenCalledTimes(1); expect(click.mock.instances[0].download).toBe('composeops-application-handoff.json');
  expect(document.querySelector('a[download]')).toBeNull(); expect(api.getSreResource).toHaveBeenCalledTimes(requests);
  expect(wrapper.text()).toContain('已发起摘要下载'); expect(revoke).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000); expect(revoke).toHaveBeenCalledWith('blob:handoff-fixture');
});
it('发布列表截断提示与本应用上下文同时保留', async () => {
  api.getSreResource.mockImplementation(async path => path.startsWith('onboarding/context') ? context(a) : path.startsWith('releases') ? { releases: [], listing: { limit: 100, truncated: true } } : { backups: [], runs: [] });
  await render(); expect(wrapper.text()).toContain('发布记录列表已截断'); expect(exportButton().exists()).toBe(true);
});
it('下载失败保留页面和可重试入口，不误报已导出；节点变化清除下载反馈', async () => {
  const { create } = downloads(); create.mockImplementationOnce(() => { throw Error('unavailable'); });
  await render(); await exportButton().trigger('click'); expect(wrapper.find('[role="alert"]').text()).toContain('摘要下载失败');
  expect(wrapper.text()).not.toContain('已发起摘要下载'); expect(exportButton().attributes('disabled')).toBeUndefined();
  await exportButton().trigger('click'); expect(wrapper.text()).toContain('已发起摘要下载');
  await wrapper.setProps({ scope: b }); await flushPromises(); expect(wrapper.text()).not.toContain('已发起摘要下载');
});
it('刷新中禁用导出，失活与账号切换不能导出旧范围，并清理待释放链接', async () => {
  const { create, revoke } = downloads();
  await render(); await exportButton().trigger('click');
  advanceAuthEpoch(); await flushPromises(); expect(revoke).toHaveBeenCalledWith('blob:handoff-fixture');
  api.getSreTargets.mockReturnValue(new Promise(() => {}));
  await wrapper.findAll('button').find(button => button.text() === '刷新数据').trigger('click');
  expect(exportButton().attributes('disabled')).toBeDefined();
  await exportButton().trigger('click'); expect(create).toHaveBeenCalledTimes(1);
});
it('慢请求完成不重置采样年龄为零，保留请求开始时的观察时间', async () => {
  let finish;
  const started = Date.now();
  api.getSreResource.mockImplementation(path => path.startsWith('releases') ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(path.startsWith('onboarding/context') ? context(a) : { backups: [], runs: [] }));
  await render(); await vi.advanceTimersByTimeAsync(61000);
  finish({ releases: [] }); await flushPromises();
  expect(wrapper.find('time').attributes('datetime')).toBe(new Date(started).toISOString());
  expect(wrapper.text()).toContain('超过 60 秒未取得新数据');
});

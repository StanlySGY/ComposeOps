import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
const api = vi.hoisted(() => ({ getSreTargets: vi.fn(), getSreProfiles: vi.fn(), getSreResource: vi.fn() }));
vi.mock('../src/api/client.js', () => ({ api }));
import Journey from '../src/components/ApplicationJourney.vue';
let wrapper, router;
const a = { hostId: 'a', projectId: 'app', projectName: 'A' }, b = { hostId: 'b', projectId: 'app', projectName: 'B' };
const context = scope => ({ ...scope, profiles: [], recoveryPlans: [], notifications: { ready: false } });
beforeEach(async () => {
  vi.resetAllMocks(); api.getSreProfiles.mockResolvedValue({ profiles: [] }); api.getSreTargets.mockResolvedValue({ targets: [a, b] });
  api.getSreResource.mockImplementation(async path => path.startsWith('onboarding/context') ? context(path.includes('hostId=b') ? b : a) : path === 'releases' ? { releases: [] } : { backups: [], runs: [] });
  router = createRouter({ history: createMemoryHistory(), routes: ['/reliability', '/settings'].map(path => ({ path, component: { template: '<div />' } })) });
  await router.push('/reliability?tab=journey');
});
afterEach(() => { wrapper?.unmount(); wrapper = null; });
async function render() { wrapper = mount(Journey, { props: { scope: a }, global: { plugins: [router] } }); await flushPromises(); }
it('进度入口保留应用范围和通知设置返回地址，不执行写操作', async () => {
  await render(); const links = wrapper.findAll('a');
  expect(links.find(row => row.text() === '前往通知设置').attributes('href')).toContain('returnTo=');
  expect(links.filter(row => row.text() === '查看与继续').every(row => row.attributes('href').includes('hostId=a&projectId=app'))).toBe(true);
  expect(wrapper.text()).toContain('外部通知待配置');
});
it('部分记录读取失败显示缺口，不报告尚无记录或整体完成', async () => {
  api.getSreResource.mockImplementation(async path => { if (path === 'business-recovery') throw Error('offline'); return path === 'releases' ? { releases: [] } : context(a); });
  await render(); expect(wrapper.text()).toContain('业务恢复记录读取失败'); expect(wrapper.text()).toContain('记录读取失败'); expect(wrapper.text()).not.toContain('未读到当前版本演练');
});
it('切换节点丢弃慢响应，账号变化清空旧内容，销毁取消读取', async () => {
  let finish;
  api.getSreResource.mockImplementation(path => path.includes('hostId=a') ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(path.startsWith('onboarding/context') ? context(b) : path === 'releases' ? { releases: [] } : { backups: [], runs: [] }));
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

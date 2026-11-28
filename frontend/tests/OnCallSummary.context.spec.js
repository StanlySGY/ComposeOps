import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, ref, nextTick } from 'vue';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
const api = vi.hoisted(() => ({ getIncidents: vi.fn() }));
vi.mock('../src/api/client.js', () => ({ api }));
import Summary from '../src/components/OnCallSummary.vue';
let wrapper;
const value = () => ({ incidents: [{ id: 'synthetic', title: '敏感故障详情', projectName: '合成项目', status: 'awaiting_approval' }], observer: { running: true, last: { checkedAt: new Date().toISOString() } } });
const global = { stubs: { RouterLink: { template: '<a><slot /></a>' } } };
beforeEach(() => { vi.useFakeTimers(); vi.resetAllMocks(); api.getIncidents.mockResolvedValue(value()); });
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.useRealTimers(); });
it('人工关闭事件不再计入待处理和摘要入口', async () => {
  const data = value(); data.incidents[0].closedAt = new Date().toISOString(); api.getIncidents.mockResolvedValue(data);
  wrapper = mount(Summary, { global }); await flushPromises(); expect(wrapper.text()).toContain('0 个待处理故障'); expect(wrapper.text()).not.toContain('敏感故障详情');
});
it('过期或失败的观察器不能显示正常运行摘要', async () => {
  const data = value(); data.observer.last.checkedAt = new Date(Date.now() - 120000).toISOString(); api.getIncidents.mockResolvedValue(data);
  wrapper = mount(Summary, { global }); await flushPromises(); expect(wrapper.text()).toContain('观测已过期或不完整');
});
it('会话切换清除旧故障且不接受迟到响应', async () => {
  wrapper = mount(Summary, { global }); await flushPromises(); expect(wrapper.text()).toContain('敏感故障详情');
  let resolve; api.getIncidents.mockReturnValue(new Promise(done => { resolve = done; }));
  advanceAuthEpoch(); await nextTick(); expect(wrapper.text()).not.toContain('敏感故障详情');
  const signal = api.getIncidents.mock.calls.at(-1)[1]; advanceAuthEpoch(); await nextTick(); expect(signal.aborted).toBe(true);
  resolve(value()); wrapper.unmount(); wrapper = null; await flushPromises();
});
it('缓存返回等待新数据，不短暂显示旧身份的故障入口', async () => {
  const shown = ref(true), Host = defineComponent({ components: { OnCallSummary: Summary }, setup: () => ({ shown }), template: '<KeepAlive><OnCallSummary v-if="shown" /></KeepAlive>' });
  wrapper = mount(Host, { global }); await flushPromises(); shown.value = false; await nextTick();
  api.getIncidents.mockReturnValue(new Promise(() => {})); shown.value = true; await nextTick();
  expect(wrapper.text()).not.toContain('敏感故障详情'); expect(wrapper.text()).toContain('正在读取值守状态');
});
it('畸形列表不伪报零故障且不会崩溃', async () => {
  api.getIncidents.mockResolvedValue({ incidents: [null], observer: { running: true } }); wrapper = mount(Summary, { global }); await flushPromises();
  expect(wrapper.text()).toContain('值守数据暂不可用');
});
it('慢请求期间不重复派发列表读取，过期观测立即降级', async () => {
  wrapper = mount(Summary, { global }); await flushPromises();
  let resolve; api.getIncidents.mockReturnValue(new Promise(done => { resolve = done; }));
  await vi.advanceTimersByTimeAsync(75000); expect(api.getIncidents).toHaveBeenCalledTimes(2);
  expect(wrapper.text()).toContain('观测已过期或不完整'); resolve(value()); await flushPromises();
  expect(wrapper.text()).toContain('1 个待处理故障');
});

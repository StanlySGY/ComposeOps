import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, h, KeepAlive, ref } from 'vue';
import DataLifecyclePanel from '../src/components/settings/DataLifecyclePanel.vue';
import AiRetentionPanel from '../src/components/settings/AiRetentionPanel.vue';
import DataMaintenancePanel from '../src/components/settings/DataMaintenancePanel.vue';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
const api = vi.hoisted(() => Object.fromEntries(['getDataLifecycle', 'saveDataLifecycle', 'archiveRunEvents', 'getAiRetention', 'saveAiRetention', 'pruneAiRetention', 'previewRetentionPolicy'].map(name => [name, vi.fn()])));
const metricsApi = vi.hoisted(() => ({ evaluateAlerts: vi.fn(), applyRetentionPolicy: vi.fn() }));
const services = vi.hoisted(() => ({ projects: [], refresh: vi.fn().mockResolvedValue() }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('../src/api/client.js', () => ({ api, metricsApi }));
vi.mock('../src/stores/services.js', () => ({ useServicesStore: () => services }));
vi.mock('../src/stores/toast.js', () => ({ useToastStore: () => toast }));
const lifecycle = () => ({ databaseBytes: 2048, walBytes: 100, reusableBytes: 1024, freeBytes: 1000000, warnings: [], note: '合成容量记录', archiveConfigured: true, archiveEnabled: true, archiveStorage: { ready: true, files: 3, bytes: 3000, freeBytes: 4000, sampledAt: Date.now() } });
const retention = () => ({ days: 90, cutoff: '2026-08-12T00:00:00Z', counts: { history: 2, usage: 1, plans: 0, executions: 0 }, lastResult: null });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const Confirm = { name: 'ConfirmDialog', props: ['show'], emits: ['confirm', 'cancel'], template: '<button v-if="show" data-confirm @click="$emit(\'confirm\')">确认</button>' };
const options = { global: { stubs: { ConfirmDialog: Confirm, AiRetentionPanel: true, DataLifecyclePanel: true } } };
let wrapper;
const button = text => wrapper.findAll('button').find(node => node.text() === text);
beforeEach(() => {
  vi.resetAllMocks(); api.getDataLifecycle.mockResolvedValue(lifecycle()); api.getAiRetention.mockResolvedValue(retention());
  api.previewRetentionPolicy.mockResolvedValue({ preview: { deleted30d: 12, compactedRows: 24 } });
  services.projects = [{ managed: true, projectName: '项目', containers: [{ id: 'a', name: '容器 A' }, { id: 'b', name: '容器 B' }] }];
});
afterEach(() => wrapper?.unmount());

it('capacity refresh failure retains prior information but disables archive changes', async () => {
  wrapper = mount(DataLifecyclePanel, options); await flushPromises();
  api.getDataLifecycle.mockRejectedValueOnce(Error('容量读取失败'));
  await button('刷新容量').trigger('click'); await flushPromises();
  expect(wrapper.text()).toContain('合成容量记录'); expect(button('暂停自动归档').element.disabled).toBe(true);
  expect(button('归档一批已过期事件').element.disabled).toBe(true);
});
it('capacity result from a previous account cannot overwrite the current account', async () => {
  const old = deferred(); api.getDataLifecycle.mockReturnValueOnce(old.promise).mockResolvedValue({ ...lifecycle(), note: '新账号容量' });
  wrapper = mount(DataLifecyclePanel, options); advanceAuthEpoch(); await flushPromises();
  old.resolve({ ...lifecycle(), note: '旧账号容量' }); await flushPromises();
  expect(wrapper.text()).toContain('新账号容量'); expect(wrapper.text()).not.toContain('旧账号容量');
});
it('unknown archive result blocks another batch until a fresh read', async () => {
  wrapper = mount(DataLifecyclePanel, options); await flushPromises();
  api.archiveRunEvents.mockRejectedValueOnce(Error('连接中断'));
  await button('归档一批已过期事件').trigger('click'); await flushPromises();
  expect(wrapper.get('[role=alert]').text()).toContain('结果未确认');
  expect(button('归档一批已过期事件').element.disabled).toBe(true);
  await button('刷新容量').trigger('click'); await flushPromises(); expect(button('归档一批已过期事件').element.disabled).toBe(false);
});
it('AI history refresh failure does not leave old settings writable', async () => {
  wrapper = mount(AiRetentionPanel, options); await flushPromises();
  api.getAiRetention.mockRejectedValueOnce(Error('保留策略读取失败'));
  await button('预览 AI 清理').trigger('click'); await flushPromises();
  expect(button('保存期限').element.disabled).toBe(true); expect(wrapper.get('input').element.disabled).toBe(true);
});
it('AI cleanup confirmation cannot submit the same request twice', async () => {
  const pending = deferred(); api.pruneAiRetention.mockReturnValue(pending.promise);
  wrapper = mount(AiRetentionPanel, options); await flushPromises();
  await button('预览 AI 清理').trigger('click'); await flushPromises(); await button('清理过期 AI 历史').trigger('click');
  const confirm = wrapper.findComponent(Confirm); confirm.vm.$emit('confirm'); confirm.vm.$emit('confirm');
  expect(api.pruneAiRetention).toHaveBeenCalledTimes(1);
  pending.resolve(retention()); await flushPromises();
});
it('AI cleanup uncertainty invalidates the old preview before any retry', async () => {
  wrapper = mount(AiRetentionPanel, options); await flushPromises();
  await button('预览 AI 清理').trigger('click'); await flushPromises(); await button('清理过期 AI 历史').trigger('click');
  api.pruneAiRetention.mockRejectedValueOnce(Error('网络中断'));
  await wrapper.get('[data-confirm]').trigger('click'); await flushPromises();
  expect(wrapper.get('[role=alert]').text()).toContain('结果未确认'); expect(button('清理过期 AI 历史')).toBeUndefined();
});
it('AI history deactivation clears confirmations and ignores late reads before reactivation', async () => {
  const visible = ref(true), old = deferred(); api.getAiRetention.mockReturnValueOnce(old.promise).mockResolvedValue({ ...retention(), days: 180 });
  // eslint-disable-next-line vue/one-component-per-file -- This component is a KeepAlive test harness.
  wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, () => visible.value ? h(AiRetentionPanel) : h('div', '其他页面')) }), { global: { stubs: { DataLifecyclePanel: true, ConfirmDialog: Confirm } } });
  visible.value = false; await flushPromises(); old.resolve(retention()); await flushPromises();
  visible.value = true; await flushPromises(); expect(wrapper.get('input').element.value).toBe('180'); expect(api.getAiRetention).toHaveBeenCalledTimes(2);
});
it('metric preview failure invalidates the previous cleanup confirmation', async () => {
  wrapper = mount(DataMaintenancePanel, options); await button('预览清理影响').trigger('click'); await flushPromises();
  api.previewRetentionPolicy.mockRejectedValueOnce(Error('预览读取失败'));
  await button('预览清理影响').trigger('click'); await flushPromises(); expect(button('执行保留策略')).toBeUndefined();
  expect(wrapper.get('[role=alert]').text()).toContain('预览读取失败');
});
it('metric alert result is discarded after switching its target', async () => {
  const pending = deferred(); metricsApi.evaluateAlerts.mockReturnValue(pending.promise);
  wrapper = mount(DataMaintenancePanel, options); await wrapper.get('select').setValue('a'); await button('只读评估告警').trigger('click');
  await wrapper.get('select').setValue('b'); pending.resolve({ count: 1, alerts: [{ message: '容器 A 的旧结果' }] }); await flushPromises();
  expect(wrapper.text()).not.toContain('容器 A 的旧结果');
});
it('metric cleanup does not emit a success toast after leaving the panel', async () => {
  const pending = deferred(); metricsApi.applyRetentionPolicy.mockReturnValue(pending.promise);
  wrapper = mount(DataMaintenancePanel, options); await button('预览清理影响').trigger('click'); await flushPromises();
  await button('执行保留策略').trigger('click'); await wrapper.get('[data-confirm]').trigger('click'); wrapper.unmount(); wrapper = null;
  pending.resolve({ result: { deleted30d: 12 } }); await flushPromises(); expect(toast.success).not.toHaveBeenCalled();
});
it('a stale capacity write keeps its lock through reactivation and then reloads confirmed state', async () => {
  const visible = ref(true), pending = deferred(); api.saveDataLifecycle.mockReturnValue(pending.promise);
  // eslint-disable-next-line vue/one-component-per-file -- This component is a KeepAlive test harness.
  wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, () => visible.value ? h(DataLifecyclePanel) : h('div', '其他页面')) }));
  await flushPromises(); await button('暂停自动归档').trigger('click');
  visible.value = false; await flushPromises(); visible.value = true; await flushPromises();
  expect(api.getDataLifecycle).toHaveBeenCalledTimes(1); expect(wrapper.text()).not.toContain('暂停自动归档');
  pending.resolve({ ...lifecycle(), archiveEnabled: false }); await flushPromises();
  expect(api.getDataLifecycle).toHaveBeenCalledTimes(2); expect(wrapper.text()).not.toContain('自动归档已暂停，已有文件保留。');
});
it('AI confirmations close immediately when the authenticated identity changes', async () => {
  wrapper = mount(AiRetentionPanel, options); await flushPromises(); await button('预览 AI 清理').trigger('click'); await flushPromises();
  await button('清理过期 AI 历史').trigger('click'); expect(wrapper.find('[data-confirm]').exists()).toBe(true);
  advanceAuthEpoch(); await flushPromises(); expect(wrapper.find('[data-confirm]').exists()).toBe(false); expect(button('清理过期 AI 历史')).toBeUndefined();
  expect(api.pruneAiRetention).not.toHaveBeenCalled();
});
it('an incomplete capacity snapshot cannot open write controls', async () => {
  api.getDataLifecycle.mockResolvedValue({}); wrapper = mount(DataLifecyclePanel, options); await flushPromises();
  expect(wrapper.get('[role=alert]').text()).toContain('响应不完整'); expect(button('暂停自动归档')).toBeUndefined();
});
it('a host switch invalidates an in-flight alert read and clears its target', async () => {
  const pending = deferred(); metricsApi.evaluateAlerts.mockReturnValue(pending.promise);
  wrapper = mount(DataMaintenancePanel, options); await wrapper.get('select').setValue('a'); await button('只读评估告警').trigger('click');
  const signal = metricsApi.evaluateAlerts.mock.calls[0][1]; window.dispatchEvent(new Event('composeops:host-changed')); await flushPromises();
  expect(signal.aborted).toBe(true); expect(wrapper.get('select').element.value).toBe('');
  pending.resolve({ count: 0, alerts: [] }); await flushPromises(); expect(wrapper.text()).not.toContain('当前没有触发告警');
});
it('an incomplete archive outcome cannot claim an empty successful batch', async () => {
  wrapper = mount(DataLifecyclePanel, options); await flushPromises(); api.archiveRunEvents.mockResolvedValue(lifecycle());
  await button('归档一批已过期事件').trigger('click'); await flushPromises();
  expect(wrapper.get('[role=alert]').text()).toContain('结果未确认'); expect(wrapper.text()).not.toContain('本批没有符合条件');
  expect(button('归档一批已过期事件').element.disabled).toBe(true);
});

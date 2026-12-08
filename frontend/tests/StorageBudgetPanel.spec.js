import { afterEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { h, KeepAlive, ref } from 'vue';
const { reconcile } = vi.hoisted(() => ({ reconcile: vi.fn() }));
vi.mock('../src/api/client.js', () => ({ api: { reconcileStorageReservation: reconcile } }));
import Panel from '../src/components/resources/StorageBudgetPanel.vue';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
let wrapper;
afterEach(() => { wrapper?.unmount(); vi.resetAllMocks(); });
const report = () => ({ partial: true, reservations: [{ id: 'reservation', hostId: 'local', taskId: 'task', operation: 'volume.backup', state: 'unknown',
  createdAt: Date.now(), evidence: {}, entries: [{ purpose: '归档目录', bytes: 1024, filesystem: 'a'.repeat(64), sample: { path: '/backup', availableBytes: 2048, collectedAt: Date.now() } }] }] });
const openReview = async () => {
  await wrapper.findAll('button').find(b => b.text() === '人工核对预留').trigger('click');
  await wrapper.get('textarea').setValue('已检查原节点全部写入停止及残留归档');
  await wrapper.get('input[type=checkbox]').setValue(true);
};
it('separates estimates and sampled space, keeps partial coverage and unknown reservations visible', () => {
  wrapper = mount(Panel, { global: { stubs: { teleport: true } }, props: { hostId: 'local', report: report() } });
  expect(wrapper.text()).toContain('预计需求 1 KiB'); expect(wrapper.text()).toContain('申请时实测可用 2 KiB');
  expect(wrapper.text()).toContain('不会自动过期或重试'); expect(wrapper.text()).toContain('预算计算仍包含全部');
  expect(wrapper.text()).toContain('不代表文件删除或空间已释放');
});
it('sends the fixed record and confirmation once, then refreshes without claiming success for the original task', async () => {
  reconcile.mockResolvedValue({ state: 'reconciled' });
  wrapper = mount(Panel, { global: { stubs: { teleport: true } }, props: { hostId: 'local', report: report() } });
  await openReview(); await wrapper.get('form').trigger('submit'); await flushPromises();
  expect(reconcile).toHaveBeenCalledWith(expect.objectContaining({ id: 'reservation', hostId: 'local', confirmation: 'WRITERS_STOPPED_NO_REPLAY' }));
  expect(wrapper.emitted('refresh')).toHaveLength(1);
});
it('host and account changes discard late review errors and close the original form', async () => {
  let reject; reconcile.mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
  wrapper = mount(Panel, { global: { stubs: { teleport: true } }, props: { hostId: 'local', report: report() } });
  await openReview(); await wrapper.get('form').trigger('submit');
  await wrapper.setProps({ hostId: 'other' }); advanceAuthEpoch();
  reject(new Error('late old error')); await flushPromises();
  expect(wrapper.text()).not.toContain('late old error'); expect(wrapper.emitted('refresh')).toBeUndefined();
  expect(wrapper.find('form').exists()).toBe(false);
});
it('KeepAlive deactivation discards late completion without cancelling or replaying the submitted operation', async () => {
  let resolve; reconcile.mockImplementation(() => new Promise(done => { resolve = done; }));
  const shown = ref(true);
  wrapper = mount({ setup: () => () => h(KeepAlive, null, () => shown.value ? h(Panel, { hostId: 'local', report: report() }) : null) }, { global: { stubs: { teleport: true } } });
  await openReview(); await wrapper.get('form').trigger('submit');
  shown.value = false; await flushPromises(); resolve({ state: 'reconciled' }); await flushPromises();
  shown.value = true; await flushPromises();
  expect(reconcile).toHaveBeenCalledTimes(1); expect(wrapper.find('form').exists()).toBe(false);
});

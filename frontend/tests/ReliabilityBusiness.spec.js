import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, ref, nextTick } from 'vue';
const api = vi.hoisted(() => ({ getSreResource: vi.fn(), getSreTargets: vi.fn(), sreOperation: vi.fn() }));
vi.mock('../src/api/client.js', () => ({ api }));
const { default: Business } = await import('../src/components/ReliabilityBusiness.vue');
let wrapper;
const plan = { id: 'p', hostId: 'local', projectId: 'app', projectName: '应用', version: 1, enabled: true, config: { engine: 'postgres', dbService: 'db', appService: 'web', database: 'biz', assertions: [{ table: 'items' }], rpoMinutes: 60, rtoMinutes: 10 } };
const state = () => ({ plans: [structuredClone(plan)], backups: [{ id: 'backup-fixed', planId: 'p', version: 1, status: 'verified', createdAt: Date.now(), snapshot: { plan }, result: { sha256: 'sha', bytes: 100, snapshotAt: Date.now() } }], runs: [{ id: 'r', planId: 'p', status: 'failed', snapshot: { plan }, result: { businessRecoveryVerified: false, assertions: [{ passed: true }], httpChecks: [{ passed: false }], cleanupComplete: true }, error: '业务 HTTP 未通过' }] });
const options = { global: { stubs: { BaseModal: { props: ['show'], template: '<div v-if="show"><slot /></div>' } } } };
beforeEach(() => { vi.resetAllMocks(); api.getSreResource.mockResolvedValue(state()); api.getSreTargets.mockResolvedValue({ targets: [] }); api.sreOperation.mockResolvedValue({}); });
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.useRealTimers(); });
it('恢复依赖指定备份确认，SQL 通过但 HTTP 失败不显示成功', async () => {
  wrapper = mount(Business, options); await flushPromises(); expect(wrapper.text()).toContain('业务 HTTP 未通过'); expect(wrapper.text()).not.toContain('业务恢复通过');
  await wrapper.findAll('button').find(row => row.text() === '选择备份并演练').trigger('click'); await wrapper.find('form').trigger('submit'); await flushPromises();
  expect(api.sreOperation).toHaveBeenCalledWith('business-recovery/plans/p/run', { confirm: 'ISOLATED_BUSINESS_RECOVERY', backupId: 'backup-fixed' });
});
it('缓存页失活后停止轮询并中止请求，激活只恢复一次', async () => {
  vi.useFakeTimers(); const visible = ref(true), Host = defineComponent({ components: { Business }, setup: () => ({ visible }), template: '<KeepAlive><Business v-if="visible" /></KeepAlive>' });
  wrapper = mount(Host, options); await flushPromises(); const count = api.getSreResource.mock.calls.length, signal = api.getSreResource.mock.calls.at(-1)[1]; visible.value = false; await nextTick(); expect(signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(20000); expect(api.getSreResource).toHaveBeenCalledTimes(count); visible.value = true; await nextTick(); await flushPromises(); expect(api.getSreResource).toHaveBeenCalledTimes(count + 1);
});
it('缺少密钥时暂停新备份，历史明文备份仍能选择演练', async () => {
  wrapper = mount(Business, options); await flushPromises();
  expect(wrapper.text()).toContain('请配置独立的外置备份密钥'); expect(wrapper.text()).toContain('历史明文备份');
  expect(wrapper.findAll('button').find(row => row.text() === '创建业务备份').attributes('disabled')).toBeDefined();
  expect(wrapper.findAll('button').find(row => row.text() === '选择备份并演练').attributes('disabled')).toBeUndefined();
});

it('应用范围同时过滤计划、备份与演练，其他节点的记录不能被定位', async () => {
  const data = state(), other = { ...plan, id: 'other', hostId: 'remote', projectName: '其他节点应用' };
  data.plans.push(other); data.backups.push({ ...data.backups[0], id: 'other-backup', snapshot: { plan: other } });
  data.runs.push({ ...data.runs[0], id: 'other-run', snapshot: { plan: other } });
  api.getSreResource.mockResolvedValue(data);
  wrapper = mount(Business, { ...options, props: { scope: { hostId: 'local', projectId: 'app' }, operationId: 'other-run' } }); await flushPromises();
  expect(wrapper.text()).not.toContain('其他节点应用'); expect(wrapper.text()).toContain('未在当前应用范围内读到该记录');
  expect(wrapper.find('[data-operation-id="other-run"]').exists()).toBe(false);
});

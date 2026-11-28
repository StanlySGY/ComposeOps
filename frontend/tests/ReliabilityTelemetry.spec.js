import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, ref, nextTick } from 'vue';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
const api = vi.hoisted(() => ({ getSreResource: vi.fn(), getSreTargets: vi.fn(), sreOperation: vi.fn() }));
vi.mock('../src/api/client.js', () => ({ api }));
const { default: Telemetry } = await import('../src/components/ReliabilityTelemetry.vue');
const Modal = { props: ['show'], template: '<div v-if="show"><slot /></div>' };
let wrapper;
const host = visible => defineComponent({ components: { Telemetry }, setup: () => ({ visible }), template: '<KeepAlive><Telemetry v-if="visible" /></KeepAlive>' });
beforeEach(() => { vi.resetAllMocks(); api.getSreResource.mockResolvedValue({ credentials: [] }); api.getSreTargets.mockResolvedValue({ targets: [
  { hostId: 'a', projectId: 'x', projectName: '应用甲', services: ['web', 'db'] }, { hostId: 'b', projectId: 'y', projectName: '应用乙', services: ['api'] },
] }); api.sreOperation.mockResolvedValue({ token: 'only-once-value' }); });
afterEach(() => { wrapper?.unmount(); wrapper = null; });
const mountOptions = { global: { stubs: { BaseModal: Modal } } };
it('凭据只能使用已选应用的服务，切换范围清空选择，创建后一次显示', async () => {
  wrapper = mount(Telemetry, mountOptions); await flushPromises(); await wrapper.find('button').trigger('click');
  await wrapper.find('input').setValue('测试'); await wrapper.find('select').setValue('a:x'); await wrapper.find('input[type=checkbox]').setValue(true);
  await wrapper.find('select').setValue('b:y'); expect(wrapper.find('form button').attributes('disabled')).toBeDefined();
  await wrapper.find('input[type=checkbox]').setValue(true); await wrapper.find('form').trigger('submit'); await flushPromises();
  expect(api.sreOperation).toHaveBeenCalledWith('telemetry/credentials', { name: '测试', hostId: 'b', projectId: 'y', services: ['api'] });
  expect(wrapper.find('textarea').element.value).toBe('only-once-value');
});
it('切出缓存清除密钥并取消读取，返回只加载一次', async () => {
  const visible = ref(true), Host = host(visible);
  wrapper = mount(Host, mountOptions); await flushPromises(); await wrapper.find('button').trigger('click');
  await wrapper.find('select').setValue('a:x'); await wrapper.find('input[type=checkbox]').setValue(true); await wrapper.find('form').trigger('submit'); await flushPromises();
  const count = api.getSreResource.mock.calls.length, signal = api.getSreResource.mock.calls.at(-1)[1];
  visible.value = false; await nextTick(); expect(signal.aborted).toBe(true); visible.value = true; await nextTick(); await flushPromises();
  expect(api.getSreResource).toHaveBeenCalledTimes(count + 1); expect(wrapper.find('textarea').exists()).toBe(false);
});
it('创建期间离开页面不会重新展示迟到密钥', async () => {
  let resolve; api.sreOperation.mockReturnValue(new Promise(done => { resolve = done; }));
  const visible = ref(true), Host = host(visible);
  wrapper = mount(Host, mountOptions); await flushPromises(); await wrapper.find('button').trigger('click'); await wrapper.find('select').setValue('a:x'); await wrapper.find('input[type=checkbox]').setValue(true); await wrapper.find('form').trigger('submit');
  visible.value = false; await nextTick(); resolve({ token: 'late-secret' }); await flushPromises(); visible.value = true; await nextTick(); await flushPromises();
  expect(wrapper.html()).not.toContain('late-secret'); expect(wrapper.find('textarea').exists()).toBe(false);
});
const button = text => wrapper.findAll('button').find(node => node.text() === text);
async function prepare() {
  wrapper = mount(Telemetry, mountOptions); await flushPromises(); await button('创建接入凭据').trigger('click');
  await wrapper.find('input').setValue('合成凭据'); await wrapper.find('select').setValue('a:x'); await wrapper.find('input[type=checkbox]').setValue(true);
}
it('换账号立即清除一次性凭据和表单草稿', async () => {
  await prepare(); await wrapper.find('form').trigger('submit'); await flushPromises();
  expect(wrapper.find('textarea').exists()).toBe(true); advanceAuthEpoch(); await flushPromises();
  expect(wrapper.find('textarea').exists()).toBe(false); expect(wrapper.find('form').exists()).toBe(false);
});
it('读取失败不能把旧项目目录继续用于创建凭据', async () => {
  await prepare(); api.sreOperation.mockResolvedValue({ token: 'only-once-value' });
  api.getSreTargets.mockRejectedValue(Error('目录已失联'));
  await wrapper.find('form').trigger('submit'); await flushPromises();
  expect(button('创建接入凭据').element.disabled).toBe(true);
});
it('创建结果未知时不能再次提交，提供核对现有凭据入口', async () => {
  await prepare(); api.sreOperation.mockRejectedValue(Error('连接中断'));
  await wrapper.find('form').trigger('submit'); await flushPromises();
  expect(wrapper.find('form').text()).toContain('结果未确认');
  await wrapper.find('form').trigger('submit'); await flushPromises(); expect(api.sreOperation).toHaveBeenCalledTimes(1);
  expect(button('关闭并核对凭据')).toBeDefined();
});
it('刷新失败保留目录快照但不再把它当作可操作状态', async () => {
  api.getSreResource.mockResolvedValue({ credentials: [{ id: 'c', name: '旧凭据', enabled: true, services: ['web'], hostId: 'a', projectId: 'x' }] });
  wrapper = mount(Telemetry, mountOptions); await flushPromises();
  api.sreOperation.mockRejectedValue(Error('停用响应丢失')); await button('停用该凭据').trigger('click'); await flushPromises();
  expect(button('停用该凭据').element.disabled).toBe(true); expect(wrapper.text()).toContain('结果未确认');
});
it('创建成功后的列表读取失败保持成功结果并展示读取问题', async () => {
  await prepare(); api.getSreResource.mockRejectedValue(Error('列表读取失败'));
  await wrapper.find('form').trigger('submit'); await flushPromises();
  expect(wrapper.text()).toContain('接入凭据已创建'); expect(wrapper.text()).toContain('列表读取失败'); expect(wrapper.find('textarea').element.value).toBe('only-once-value');
  expect(button('创建接入凭据').element.disabled).toBe(true);
});
it('凭据创建表单在缓存失活后清空，返回重新选择范围', async () => {
  const visible = ref(true); wrapper = mount(host(visible), mountOptions); await flushPromises(); await button('创建接入凭据').trigger('click');
  await wrapper.find('input').setValue('旧草稿'); await wrapper.find('select').setValue('a:x'); await wrapper.find('input[type=checkbox]').setValue(true);
  visible.value = false; await nextTick(); visible.value = true; await nextTick(); await flushPromises();
  expect(wrapper.find('form').exists()).toBe(false);
});
it('重新激活仍等待旧创建请求结束，再刷新目录且不显示迟到密钥', async () => {
  let resolve; api.sreOperation.mockReturnValue(new Promise(done => { resolve = done; }));
  const visible = ref(true); wrapper = mount(host(visible), mountOptions); await flushPromises();
  await button('创建接入凭据').trigger('click'); await wrapper.find('select').setValue('a:x'); await wrapper.find('input[type=checkbox]').setValue(true); await wrapper.find('form').trigger('submit');
  const reads = api.getSreResource.mock.calls.length;
  visible.value = false; await nextTick(); visible.value = true; await nextTick(); await flushPromises();
  expect(button('创建接入凭据').element.disabled).toBe(true); expect(api.getSreResource).toHaveBeenCalledTimes(reads);
  resolve({ token: 'late-secret' }); await flushPromises();
  expect(api.getSreResource).toHaveBeenCalledTimes(reads + 1); expect(wrapper.find('textarea').exists()).toBe(false); expect(button('创建接入凭据').element.disabled).toBe(false);
});

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { reactive } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
const { api, state } = vi.hoisted(() => ({
  api: { discover: vi.fn(), detail: vi.fn(), register: vi.fn(), operations: vi.fn(), logs: vi.fn(), preferences: vi.fn() },
  state: { hosts: null },
}));
vi.mock('../src/api/service-platform.js', () => ({ servicePlatformApi: api }));
vi.mock('../src/stores/hosts.js', () => ({ useHostsStore: () => state.hosts }));
vi.mock('../src/composables/useAgentConsole.js', () => ({ useAgentConsole: () => ({ openAgent: vi.fn() }) }));
import ServicePlatformView from '../src/views/ServicePlatformView.vue';
import ServiceDetail from '../src/components/service-platform/ServiceDetail.vue';
import ServiceConfiguration from '../src/components/service-platform/ServiceConfiguration.vue';
import { parseServiceDefinition } from '../src/lib/service-configuration.js';
const sample = (runtime = 'systemd') => ({
  id: runtime + ':test',
  name: '测试服务',
  displayName: '测试服务',
  runtime,
  runtimeId: 'app.service',
  hostId: 'local',
  category: 'service',
  status: 'running',
  capabilities: {},
  metadata: { scope: 'user', unitFile: '/home/example/app.service' },
  resources: {},
  ports: [],
  dependencies: [],
  health: {},
});
let wrapper, router;
beforeEach(async () => {
  vi.clearAllMocks();
  state.hosts = reactive({ activeHostId: 'local' });
  api.discover.mockResolvedValue({ services: [sample()], runtimes: [], summary: {} });
  api.detail.mockResolvedValue(sample());
  api.operations.mockResolvedValue({ operations: [] });
  api.logs.mockResolvedValue({ text: '日志' });
  api.register.mockResolvedValue({ message: '已保存' });
  router = createRouter({
    history: createMemoryHistory(),
    routes: ['/service-platform', '/configuration', '/compose'].map((path) => ({
      path,
      component: { template: '<div />' },
    })),
  });
  await router.push('/service-platform');
  await router.isReady();
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});
async function openForm() {
  wrapper = mount(ServicePlatformView, { global: { plugins: [router], stubs: { Teleport: true } } });
  await flushPromises();
  await wrapper
    .findAll('button')
    .find((b) => b.text() === '登记服务')
    .trigger('click');
}
async function validForm() {
  await wrapper.get('input[placeholder="例如：内部 API 服务"]').setValue('测试应用');
  await wrapper.get('input[placeholder="/opt/app"]').setValue('/opt/app');
}
describe('service registration and configuration experience', () => {
  it('blocks duplicate favorites and ignores failures after leaving and returning to a node', async () => {
    let reject;
    api.preferences.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    wrapper = mount(ServicePlatformView, { global: { plugins: [router] } });
    await flushPromises();
    const button = () => wrapper.get('.favorite-toggle');
    await button().trigger('click');
    expect(button().element.disabled).toBe(true);
    await button().trigger('click');
    expect(api.preferences).toHaveBeenCalledTimes(1);
    state.hosts.activeHostId = 'other';
    await flushPromises();
    state.hosts.activeHostId = 'local';
    await flushPromises();
    reject(Error('迟到的收藏错误'));
    await flushPromises();
    expect(button().element.disabled).toBe(false);
    expect(wrapper.text()).not.toContain('迟到的收藏错误');
  });
  it('rejects malformed arguments and environment values before any request, using Chinese feedback', async () => {
    await openForm();
    await validForm();
    await wrapper.get('textarea').setValue('node server.js');
    await wrapper.get('form').trigger('submit');
    expect(api.register).not.toHaveBeenCalled();
    expect(wrapper.get('[role="alert"]').text()).toContain('JSON 字符串数组');
    await wrapper.get('textarea').setValue('["/usr/bin/node", "/opt/app/server.js"]');
    await wrapper.get('input[type="password"]').setValue('[]');
    await wrapper.get('form').trigger('submit');
    expect(api.register).not.toHaveBeenCalled();
    expect(wrapper.get('[role="alert"]').text()).toContain('JSON 对象');
    expect(wrapper.text()).not.toContain('SERVICE OPERATIONS PLATFORM');
  });
  it('prevents duplicate submission and closes only after save; reopening resets template and sensitive values', async () => {
    let resolve;
    api.register.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      })
    );
    await openForm();
    await validForm();
    await wrapper.get('form select').setValue('python');
    await wrapper.get('input[type="password"]').setValue('{"APP_ENV":"test"}');
    await wrapper.get('form').trigger('submit');
    await wrapper.get('form').trigger('submit');
    expect(api.register).toHaveBeenCalledTimes(1);
    expect(wrapper.get('[aria-label="关闭"]').attributes('disabled')).toBeDefined();
    resolve({ message: '已保存' });
    await flushPromises();
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '登记服务')
      .trigger('click');
    expect(wrapper.get('form select').element.value).toBe('custom');
    expect(wrapper.get('input[type="password"]').element.value).toBe('{}');
  });
  it('late registration results cannot close or replace a new node context', async () => {
    let resolve;
    api.register.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      })
    );
    await openForm();
    await validForm();
    await wrapper.get('form').trigger('submit');
    state.hosts.activeHostId = 'remote';
    await flushPromises();
    resolve({ message: '旧节点成功提示' });
    await flushPromises();
    expect(wrapper.find('form').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('旧节点成功提示');
  });
  it('configuration directory supports systemd and route changes close stale detail', async () => {
    wrapper = mount(ServicePlatformView, { props: { configurationMode: true }, global: { plugins: [router] } });
    await flushPromises();
    expect(wrapper.text()).toContain('配置中心');
    expect(wrapper.text()).toContain('systemd 单元文件');
    expect(wrapper.find('.platform-summary').exists()).toBe(false);
    await wrapper.get('.service-title').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe('配置');
    expect(wrapper.text()).toContain('单元文件');
    expect(wrapper.text()).toContain('用户级');
    await router.replace({ query: {} });
    await flushPromises();
    expect(wrapper.find('.service-detail').exists()).toBe(false);
  });
  it('configuration mode resets a previously selected ports view', async () => {
    wrapper = mount(ServicePlatformView, { global: { plugins: [router] } });
    await flushPromises();
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '端口与网络')
      .trigger('click');
    await wrapper.setProps({ configurationMode: true });
    expect(wrapper.find('.service-directory').exists()).toBe(true);
  });
  it('uses the native Compose editor and renders only approved definition fields', async () => {
    const s = sample('docker');
    s.projectId = 'project-1';
    s.capabilities.configure = true;
    s.metadata.definition = {
      name: 'app',
      executable: '/usr/bin/node',
      environment: { PASSWORD: 'never-render' },
      environmentKeys: ['PASSWORD'],
    };
    wrapper = mount(ServiceConfiguration, { props: { service: s }, global: { plugins: [router] } });
    expect(wrapper.get('a').attributes('href')).toContain('/compose?projectId=project-1&hostId=local');
    expect(wrapper.text()).toContain('环境变量名称');
    expect(wrapper.text()).not.toContain('never-render');
  });
  it('logs pause when hidden, resume when visible, and stop after unmount', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    wrapper = mount(ServiceDetail, {
      props: { service: { ...sample(), capabilities: { logs: true } } },
      global: { plugins: [router] },
    });
    await wrapper
      .findAll('[role="tab"]')
      .find((b) => b.text() === '日志')
      .trigger('click');
    await flushPromises();
    expect(api.logs).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(15000);
    expect(api.logs).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(api.logs).toHaveBeenCalledTimes(2);
    wrapper.unmount();
    wrapper = null;
    await vi.advanceTimersByTimeAsync(15000);
    expect(api.logs).toHaveBeenCalledTimes(2);
  });
  it('registration parser accepts explicit arguments without treating them as a shell command', () => {
    const payload = parseServiceDefinition({
      name: ' app ',
      cwd: ' /opt/app ',
      argv: '["/usr/bin/node", "file with spaces.js"]',
      environment: '{"APP_ENV":"test"}',
    });
    expect(payload.argv[1]).toBe('file with spaces.js');
    expect(payload.name).toBe('app');
    expect(() => parseServiceDefinition({ ...payload, argv: '["node"]' })).toThrow('绝对路径');
  });
});

it('Compose service link resolves the discovered native ID and closing clears the link target', async () => {
  const s = {...sample('docker'),projectId:'p',metadata:{service:'api',containerIds:['new']}};
  api.discover.mockResolvedValue({hostId:'local',services:[s],runtimes:[],summary:{}});api.detail.mockResolvedValue(s);
  await router.push('/service-platform?hostId=local&projectId=p&composeService=api&containerId=old');
  wrapper=mount(ServicePlatformView,{global:{plugins:[router],stubs:{ServiceDetail:{props:['service'],emits:['close'],template:'<button class="close-detail" @click="$emit(\'close\')">close</button>'}}}});
  await flushPromises();expect(api.detail).toHaveBeenCalledWith(s.id,'local',expect.anything());expect(router.currentRoute.value.query.service).toBe(s.id);
  await wrapper.get('.close-detail').trigger('click');await flushPromises();
  expect(router.currentRoute.value.query.composeService).toBeUndefined();expect(router.currentRoute.value.query.projectId).toBeUndefined();
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';

const { api } = vi.hoisted(() => ({
  api: {
    getHosts: vi.fn(),
    setActiveHost: vi.fn(),
    pingHost: vi.fn(),
    saveHost: vi.fn(),
    deleteHost: vi.fn(),
    getProjects: vi.fn(),
    getBlueprints: vi.fn(),
  },
}));
vi.mock('../src/api/client.js', () => ({ api, bumpHostEpoch: vi.fn() }));

import AppHeader from '../src/components/AppHeader.vue';
import HostSwitcher from '../src/components/HostSwitcher.vue';

function routerInstance() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'dashboard', component: { template: '<main><h1>运维总览</h1></main>' } },
      { path: '/dashboard', component: { template: '<main>资源大屏</main>' } },
      { path: '/services', name: 'services', component: { template: '<main><h1>服务总览</h1></main>' } },
      { path: '/settings', name: 'settings', component: { template: '<main><h1>设置</h1></main>' } },
    ],
  });
}

const hostFixtures = () => [
  { id: 'local', name: '本机', type: 'local', status: 'online', active: true, host: '', port: 0 },
  { id: 'remote', name: '测试节点', type: 'ssh', status: 'online', active: false, host: '192.0.2.10', port: 22 },
];

let wrapper;
let router;
let pinia;

beforeEach(() => {
  vi.clearAllMocks();
  api.getHosts.mockImplementation(async () => ({ hosts: hostFixtures() }));
  api.getProjects.mockResolvedValue({ projects: [{ id: 'project-1', projectName: '示例项目', owner: 'test', workingDir: '/workspace/demo', containers: [], managed: false }] });
  api.getBlueprints.mockResolvedValue({ blueprints: [] });
  api.setActiveHost.mockResolvedValue({ activeHostId: 'remote' });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
  localStorage.clear();
  document.body.innerHTML = '';
  pinia = createPinia();
  router = routerInstance();
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  localStorage.clear();
});

async function start(component, stubs = {}) {
  await router.push('/');
  await router.isReady();
  wrapper = mount(component, {
    attachTo: document.body,
    global: {
      plugins: [router, pinia],
      stubs: { HostSwitcher: true, EventCenter: true, CommandPalette: true, ConfirmDialog: true, ...stubs },
    },
  });
  await flushPromises();
}

describe('顶部下拉控件的可访问性与焦点恢复', () => {
  it('顶部切节点同步驾驶舱地址并保留时间范围，清除旧节点资源', async () => {
    await start(HostSwitcher);
    await router.replace('/dashboard?hostId=local&hours=24&resource=service:old:db');
    await wrapper.get('.host-switch').trigger('click');
    await wrapper.findAll('.host-item').find(item => item.text().includes('测试节点')).trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toMatchObject({ hostId: 'remote', hours: '24', resource: 'host' });
  });
  it('连接检查完成前保持未知状态，控制台连通不代表业务服务健康', async () => {
    let respond;
    fetch.mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
    await start(AppHeader);
    expect(wrapper.get('.header-connection').text()).toBe('连接中');
    respond({ ok: true }); await flushPromises();
    expect(wrapper.get('.header-connection').text()).toBe('控制台已连接');
    expect(wrapper.text()).not.toContain('服务正常');
  });

  it('未知节点状态不冒充在线，短名称仍能读取完整节点说明', async () => {
    api.getHosts.mockResolvedValue({ hosts: [{ ...hostFixtures()[0], status: 'unknown' }] });
    await start(HostSwitcher);
    expect(wrapper.get('#active-host-status').text()).toContain('状态待确认');
    expect(wrapper.get('.header-status-dot').attributes('data-state')).toBe('unknown');
    expect(wrapper.get('.host-switch').attributes('aria-describedby')).toBe('active-host-status');
  });

  it('只记住成功打开的静态页面，取消导航不会污染最近记录', async () => {
    await start(AppHeader);
    const palette = wrapper.findComponent({ name: 'CommandPalette' });
    palette.vm.$emit('execute', palette.props('commands').find(item => item.id === '/settings'));
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/settings');
    expect(palette.props('recentIds')).toEqual(['/settings']);
    router.beforeEach(() => false);
    palette.vm.$emit('execute', palette.props('commands').find(item => item.id === '/services'));
    await flushPromises();
    expect(palette.props('recentIds')).toEqual(['/settings']);
    palette.vm.$emit('clear-recent'); await flushPromises();
    expect(palette.props('recentIds')).toEqual([]);
    expect(localStorage.getItem('composeops:recent-pages')).toBeNull();
  });
  it('项目深链和执行操作不进入持久化的最近页面', async () => {
    await start(AppHeader);
    const palette = wrapper.findComponent({ name: 'CommandPalette' });
    palette.vm.$emit('execute', { id: 'logs-private-project', to: '/services?focus=private-project' });
    await flushPromises();
    const run = vi.fn(); palette.vm.$emit('execute', { id: 'run-project-up', run });
    await flushPromises();
    expect(run).toHaveBeenCalledOnce();
    expect(palette.props('recentIds')).toEqual([]);
    expect(localStorage.getItem('composeops:recent-pages')).toBeNull();
  });
  it('Docker 节点切换器公开展开状态和命名组，并在 Escape 后恢复焦点', async () => {
    await start(HostSwitcher);
    const trigger = document.querySelector('button[aria-label^="切换 Docker 节点"]');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    trigger.focus();
    trigger.click();
    await flushPromises();

    const panel = document.querySelector('#docker-host-switcher-panel');
    expect(panel.getAttribute('role')).toBe('group');
    expect(panel.getAttribute('aria-labelledby')).toBe('docker-host-switcher-title');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe('docker-host-switcher-panel');
    expect(panel.querySelector('button[aria-label="刷新节点状态"]')).not.toBeNull();
    const hostItems = [...panel.querySelectorAll('button.host-item')];
    expect(hostItems[0].getAttribute('aria-current')).toBe('true');
    expect(hostItems[1].hasAttribute('aria-current')).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flushPromises();
    expect(document.querySelector('#docker-host-switcher-panel')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('视图密度控件以稳定名称公布紧凑布局的当前状态', async () => {
    localStorage.setItem('composeops:density', 'comfortable');
    await start(AppHeader);
    const toggle = document.querySelector('button.header-density');
    expect(toggle.getAttribute('aria-label')).toBe('紧凑布局');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    toggle.click();
    await flushPromises();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem('composeops:density')).toBe('compact');

    toggle.click();
    await flushPromises();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(localStorage.getItem('composeops:density')).toBe('comfortable');
  });

  it('项目切换器打开后聚焦到有名称的搜索框，Escape 后焦点返回入口', async () => {
    await start(AppHeader);
    const trigger = document.querySelector('button[aria-label="快速切换项目"]');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    trigger.focus();
    trigger.click();
    await flushPromises();

    const panel = document.querySelector('#project-switcher-panel');
    const search = panel.querySelector('input[aria-label="搜索项目"]');
    expect(panel.getAttribute('role')).toBe('dialog');
    expect(panel.getAttribute('aria-modal')).toBe('true');
    expect(panel.getAttribute('aria-labelledby')).toBe('project-switcher-title');
    expect(search).not.toBeNull();
    expect(document.activeElement).toBe(search);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const focusable = [...panel.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')];
    expect(focusable.length).toBeGreaterThan(1);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    last.focus();
    last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(first);
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(last);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flushPromises();
    expect(document.querySelector('#project-switcher-panel')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });
});

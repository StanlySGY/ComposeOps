/* eslint-disable vue/one-component-per-file -- isolated lifecycle fixtures */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { reactive, defineComponent, ref, nextTick } from 'vue';
const { api, state } = vi.hoisted(() => ({
  api: {
    discover: vi.fn(),
    detail: vi.fn(),
    operations: vi.fn(),
    operate: vi.fn(),
    logs: vi.fn(),
    preferences: vi.fn(),
  },
  state: { hosts: null },
}));
vi.mock('../src/api/service-platform.js', () => ({ servicePlatformApi: api }));
vi.mock('../src/stores/hosts.js', () => ({ useHostsStore: () => state.hosts }));
vi.mock('../src/composables/useAgentConsole.js', () => ({ useAgentConsole: () => ({ openAgent: vi.fn() }) }));
import { useServicePlatform } from '../src/composables/useServicePlatform.js';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
import ServiceDetail from '../src/components/service-platform/ServiceDetail.vue';
import ResourceHierarchy from '../src/components/dashboard/ResourceHierarchy.vue';
const service = () => ({
  id: 'systemd:YWJj',
  runtime: 'systemd',
  hostId: 'local',
  name: 'app',
  displayName: 'My app',
  status: 'running',
  fingerprint: 'before',
  capabilities: { restart: true },
  ports: [],
  resources: {},
  metadata: { protected: true },
  dependencies: [],
  health: { status: 'unknown' },
  group: '',
});
let wrapper;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  sessionStorage.clear();
  state.hosts = reactive({ activeHostId: 'local' });
  api.discover.mockImplementation((host) => Promise.resolve({ hostId: host, services: [] }));
  api.operations.mockResolvedValue({ operations: [] });
  api.operate.mockResolvedValue({ status: 'succeeded', verified: true });
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.useRealTimers();
});
describe('unified workbench ownership', () => {
  it('unified navigation can initialize the application', async () => {
    const { primaryItems, pageCommands } = await import('../src/lib/page-navigation.js');
    expect(primaryItems.some((p) => p.to === '/service-platform')).toBe(true);
    expect(pageCommands.some((p) => p.to === '/service-platform')).toBe(true);
  });
  it('inactive pages cannot resume polling on host changes, activation fetches new host', async () => {
    const visible = ref(true),
      Panel = defineComponent({ setup: useServicePlatform, template: '<div>{{data?.hostId}}</div>' });
    wrapper = mount(
      defineComponent({
        components: { Panel },
        setup: () => ({ visible }),
        template: '<KeepAlive><Panel v-if="visible" /></KeepAlive>',
      })
    );
    await flushPromises();
    expect(api.discover).toHaveBeenCalledTimes(1);
    visible.value = false;
    await nextTick();
    state.hosts.activeHostId = 'remote';
    await vi.advanceTimersByTimeAsync(30000);
    expect(api.discover).toHaveBeenCalledTimes(1);
    visible.value = true;
    await nextTick();
    await flushPromises();
    expect(wrapper.text()).toBe('remote');
    expect(api.discover).toHaveBeenCalledTimes(2);
  });
  it('late responses cannot cross host or account boundaries', async () => {
    let finish;
    api.discover.mockReturnValueOnce(new Promise((r) => (finish = r)));
    wrapper = mount(defineComponent({ setup: useServicePlatform, template: '<div>{{data?.hostId}}</div>' }));
    state.hosts.activeHostId = 'remote';
    await flushPromises();
    finish({ hostId: 'old' });
    await flushPromises();
    expect(wrapper.text()).toBe('remote');
    advanceAuthEpoch();
    await flushPromises();
    expect(wrapper.text()).toBe('');
  });
  it('confirmation freezes the reviewed fingerprint instead of using a later poll', async () => {
    const s = service();
    wrapper = mount(ServiceDetail, {
      props: { service: s },
      global: {
        stubs: {
          ConfirmDialog: {
            props: ['show'],
            emits: ['confirm'],
            template: '<button v-if="show" class="confirm" @click="$emit(\'confirm\')">Confirm</button>',
          },
          SparklineChart: true,
          RouterLink: true,
        },
      },
    });
    await flushPromises();
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '重启')
      .trigger('click');
    await wrapper.setProps({ service: { ...s, fingerprint: 'after' } });
    await wrapper.get('.confirm').trigger('click');
    await flushPromises();
    expect(api.operate.mock.calls[0][0].expectedFingerprint).toBe('before');
  });
  it('lost write responses retain receipt and disable new writes', async () => {
    api.operate.mockRejectedValue(Error('connection lost'));
    wrapper = mount(ServiceDetail, {
      props: { service: service() },
      global: {
        stubs: {
          ConfirmDialog: {
            props: ['show'],
            emits: ['confirm'],
            template: '<button v-if="show" class="confirm" @click="$emit(\'confirm\')">Confirm</button>',
          },
          SparklineChart: true,
          RouterLink: true,
        },
      },
    });
    await flushPromises();
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '重启')
      .trigger('click');
    await wrapper.get('.confirm').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('已锁定重复提交');
    expect(sessionStorage.length).toBe(1);
    expect(
      wrapper
        .findAll('button')
        .find((b) => b.text() === '重启')
        .attributes('disabled')
    ).toBeDefined();
  });
  it('standalone container is rendered without a nested synthetic project', () => {
    const c = { id: 'c', name: 'redis', state: 'running' },
      s = { key: 'c', name: 'redis', running: 1, total: 1, containers: [c] },
      p = { id: 'standalone', name: '独立容器', services: [s] };
    wrapper = mount(ResourceHierarchy, {
      props: {
        projects: [p],
        expanded: new Set(),
        collapsedGroups: new Set(),
        focusLink: () => '/services',
        logLink: () => '/logs',
      },
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' }, ResourceMetricCells: true } },
    });
    expect(wrapper.findAll('.resource-project-row')).toHaveLength(0);
    expect(wrapper.findAll('.resource-standalone-row')).toHaveLength(1);
    expect(wrapper.text().match(/独立容器/g)).toHaveLength(1);
  });
});

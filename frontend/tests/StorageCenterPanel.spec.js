import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { reactive } from 'vue';
const { api, state } = vi.hoisted(() => ({
  api: {
    getStorageOverview: vi.fn(),
    getStorageAnalysis: vi.fn(),
    getStorageCleanupHistory: vi.fn(),
    previewStorageCleanup: vi.fn(),
    executeStorageCleanup: vi.fn(),
    reconcileStorageCleanup: vi.fn(),
  },
  state: {},
}));
vi.mock('../src/api/client.js', () => ({ api }));
vi.mock('../src/stores/hosts.js', () => ({ useHostsStore: () => state.hosts }));
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }));
vi.mock('../src/composables/useAgentConsole.js', () => ({ useAgentConsole: () => ({ openAgent: vi.fn() }) }));
import Panel from '../src/components/resources/StorageCenterPanel.vue';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
let wrapper;
const snapshot = (hostId) => ({
  hostId,
  revision: 'r',
  scanVersion: 'scan',
  scannedAt: 1234,
  disks: { disks: [] },
  native: { status: 'unavailable' },
  images: [],
  containers: [],
  backups: [],
  backupBytes: 0,
  paths: [
    { path: '/mine', type: 'bind', associations: [{ containerId: 'mine' }] },
    { path: '/other', type: 'bind', associations: [{ containerId: 'other' }] },
  ],
  recommendations: [
    { kind: 'image', id: 'image', identity: 'hash', name: 'old-image', risk: { level: 'confirm', reason: '需要确认' } },
  ],
});
beforeEach(() => {
  vi.clearAllMocks();
  state.hosts = reactive({ activeHostId: 'local' });
  api.getStorageOverview.mockImplementation(async (host) => snapshot(host));
  api.getStorageAnalysis.mockImplementation(async host=>({...snapshot(host),containers:[],usage:{status:'ready'}}));
  api.getStorageCleanupHistory.mockResolvedValue({ operations: [] });
  api.previewStorageCleanup.mockResolvedValue({ id: 'plan', fingerprint: 'hash', hostId: 'local', targets: [] });
});
afterEach(() => wrapper?.unmount());
const mountPanel = (props) =>
  mount(Panel, {
    props,
    global: {
      stubs: {
        RouterLink: true,
        ConfirmDialog: {
          props: ['show'],
          emits: ['confirm'],
          template: '<button v-if="show" class="confirm" @click="$emit(\'confirm\')">confirm</button>',
        },
      },
    },
  });
it('filesystem capacity bar uses the filesystem usage percentage and explains reserved blocks', async () => {
  const data = snapshot('local');
  data.native = { status: 'ready', disks: [{ mountpoint: '/', fsType: 'ext4', total: 467.3 * 1024 ** 3, used: 409.1 * 1024 ** 3, free: 34.5 * 1024 ** 3, percent: 93 }] };
  api.getStorageOverview.mockResolvedValue(data);
  api.getStorageAnalysis.mockResolvedValue({ ...data, usage: { status: 'ready' } });
  wrapper = mountPanel();
  await flushPromises();
  expect(wrapper.text()).toContain('系统保留');
  expect(wrapper.text()).toContain('23.7 GiB');
  expect(wrapper.find('.capacity-track span').attributes('style')).toContain('93%');
});

it('service storage shows only owned mounts and exposes no cleanup selection', async () => {
  wrapper = mountPanel({ serviceId: 's', containerIds: ['mine'] });
  await flushPromises();
  expect(wrapper.text()).toContain('/mine');
  expect(wrapper.text()).not.toContain('/other');
  expect(wrapper.text()).not.toContain('old-image');
  expect(wrapper.findAll('input[type=checkbox]')).toHaveLength(0);
});
it('native service without proven Docker ownership cannot inherit all host mounts', async () => {
  wrapper = mountPanel({ serviceId: 'native', containerIds: [] });
  await flushPromises();
  expect(wrapper.text()).not.toContain('/other');
  expect(wrapper.text()).not.toContain('/mine');
});
it('late host and authentication responses cannot repopulate another scope', async () => {
  let resolve;
  api.getStorageOverview.mockReturnValueOnce(new Promise((r) => (resolve = r)));
  wrapper = mountPanel();
  state.hosts.activeHostId = 'new';
  await flushPromises();
  resolve(snapshot('old'));
  await flushPromises();
  expect(wrapper.attributes('data-host-id')).toBe('new');
  advanceAuthEpoch();
  await flushPromises();
  expect(wrapper.text()).not.toContain('old-image');
});
it('lost cleanup responses preserve uncertainty after refreshing history', async () => {
  wrapper = mountPanel();
  await flushPromises();
  await wrapper.get('input[type=checkbox]').setValue(true);
  await wrapper
    .findAll('button')
    .find((x) => x.text().includes('预览清理'))
    .trigger('click');
  await flushPromises();
  api.executeStorageCleanup.mockRejectedValueOnce(Error('connection lost'));
  await wrapper.get('.confirm').trigger('click');
  await flushPromises();
  expect(wrapper.get('[role=alert]').text()).toContain('请求结果未确认');
  expect(api.executeStorageCleanup).toHaveBeenCalledTimes(1);
  expect(wrapper.get('button.btn-primary').attributes('disabled')).toBeUndefined();
});

it('project context includes only its own mounts and fills volume usage from detailed analysis', async () => {
  const data = snapshot('local'); data.paths = [
    {type:'volume',name:'project-volume',path:'/mine',bytes:null,associations:[{containerId:'mine',projectName:'app'}]},
    {type:'bind',path:'/other',associations:[{containerId:'other',projectName:'other'}]},
  ];
  api.getStorageOverview.mockResolvedValue(data);
  api.getStorageAnalysis.mockResolvedValue({...data,volumes:[{name:'project-volume',bytes:1048576}]});
  wrapper = mountPanel({projectName:'app'}); await flushPromises();
  expect(wrapper.text()).toContain('project-volume');
  expect(wrapper.text()).toContain('1 MiB');
  expect(wrapper.text()).not.toContain('/other');
  expect(wrapper.findAll('input[type=checkbox]')).toHaveLength(0);
});

it('cleanup preview carries scan identity and freshness and history remains read-only', async () => {
  wrapper=mountPanel();await flushPromises();
  await wrapper.get('input[type=checkbox]').setValue(true);
  await wrapper.findAll('button').find(x=>x.text().includes('预览清理')).trigger('click');await flushPromises();
  expect(api.previewStorageCleanup).toHaveBeenCalledWith(expect.objectContaining({hostId:'local',revision:'r',scanVersion:'scan',scannedAt:1234}));
  expect(api.executeStorageCleanup).not.toHaveBeenCalled();
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { reactive, h, KeepAlive, nextTick } from 'vue';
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
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => state.router }));
vi.mock('../src/composables/useAgentConsole.js', () => ({ useAgentConsole: () => ({ openAgent: vi.fn() }) }));
import Panel from '../src/components/resources/StorageCenterPanel.vue';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
let wrapper;
const snapshot = (hostId) => ({
  hostId,
  engineId: 'engine-' + hostId,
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
const loggingAnalysis = hostId => ({ ...snapshot(hostId),
  logPolicies: { status: 'ready', complete: true, engineId: 'engine-' + hostId, listedCount: 1, inspectedCount: 1, omittedCount: 0,
    rows: [{ containerId: hostId, name: 'logs-' + hostId, driver: 'json-file', state: 'unbounded', reason: 'rotation_missing' }] },
  sources: [{ kind: 'container-logging', complete: true, status: 'ready' }],
});
it('log policy deep link displays only matching engine evidence', async () => {
  state.route.query = { view: 'logging' };
  api.getStorageAnalysis.mockResolvedValue(loggingAnalysis('local'));
  wrapper = mountPanel(); await flushPromises();
  expect(wrapper.get('.policy-row').text()).toContain('logs-local');
  expect(wrapper.findAll('button').find(button => button.text() === '日志增长风险').classes()).toContain('active');
  const mismatch = loggingAnalysis('local'); mismatch.logPolicies.engineId = 'other';
  api.getStorageAnalysis.mockResolvedValue(mismatch);
  await wrapper.get('button.btn-primary').trigger('click'); await flushPromises();
  expect(wrapper.text()).toContain('日志配置与当前 Docker Engine 身份不一致');
  expect(wrapper.find('.policy-row').exists()).toBe(false);
  expect(wrapper.findAll('.storage-source-row').find(row => row.text().includes('容器日志策略')).text()).toContain('部分或不可用');
});
it('log policy collection failures retain their actual cause', async () => {
  state.route.query = { view: 'logging' };
  api.getStorageAnalysis.mockResolvedValue({ ...loggingAnalysis('local'), logPolicies: { status: 'failed', complete: false, reason: 'inventory_unavailable', rows: [] } });
  wrapper = mountPanel(); await flushPromises();
  expect(wrapper.text()).toContain('容器清单或引擎信息读取失败');
  expect(wrapper.text()).not.toContain('身份不一致');
});
it('late log analysis after a host or account change cannot repopulate old evidence', async () => {
  state.route.query = { view: 'logging' };
  let resolveOld;
  api.getStorageAnalysis.mockImplementation(host => host === 'local' ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve(loggingAnalysis(host)));
  wrapper = mountPanel(); await flushPromises();
  state.hosts.activeHostId = 'new'; await flushPromises();
  resolveOld(loggingAnalysis('local')); await flushPromises();
  expect(wrapper.text()).toContain('logs-new'); expect(wrapper.text()).not.toContain('logs-local');
  let resolveNew;
  api.getStorageAnalysis.mockReturnValueOnce(new Promise(resolve => { resolveNew = resolve; }));
  await wrapper.get('button.btn-primary').trigger('click'); await flushPromises();
  advanceAuthEpoch(); resolveNew(loggingAnalysis('new')); await flushPromises();
  expect(wrapper.find('.log-policies').exists()).toBe(false);
});
it('KeepAlive deactivation discards pending log inspection and activation collects again', async () => {
  state.route.query = { view: 'logging' };
  const visible = reactive({ value: true }); let finish;
  api.getStorageAnalysis.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  wrapper = mount({ render: () => h(KeepAlive, null, { default: () => visible.value ? h(Panel) : null }) }, { global: { stubs: { RouterLink: true, ConfirmDialog: true } } });
  await flushPromises();
  const signal = api.getStorageAnalysis.mock.calls[0][1];
  visible.value = false; await nextTick();
  expect(signal.aborted).toBe(true);
  finish(loggingAnalysis('old')); await flushPromises();
  api.getStorageAnalysis.mockResolvedValue(loggingAnalysis('local'));
  visible.value = true; await flushPromises();
  expect(wrapper.text()).toContain('logs-local'); expect(wrapper.text()).not.toContain('logs-old');
  expect(api.getStorageAnalysis).toHaveBeenCalledTimes(2);
});
beforeEach(() => {
  vi.clearAllMocks();
  state.hosts = reactive({ activeHostId: 'local' });
  state.route = reactive({ name: 'resources', query: {} });
  state.router = { push: vi.fn() };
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
          props: ['show', 'busy', 'confirmDisabled'],
          emits: ['confirm'],
          template: '<div v-if="show"><slot /><button class="confirm" :disabled="busy || confirmDisabled" @click="$emit(\'confirm\')">confirm</button></div>',
        },
      },
    },
  });
it('manual host cleanup guidance is attached only to unscoped local storage', async () => {
  wrapper = mountPanel(); await flushPromises();
  expect(wrapper.text()).toContain('宿主缓存与系统清理');
  await wrapper.setProps({ projectName: 'private-project' }); await flushPromises();
  expect(wrapper.text()).not.toContain('宿主缓存与系统清理');
  await wrapper.setProps({ projectName: undefined });
  state.hosts.activeHostId = 'remote'; await flushPromises();
  expect(wrapper.text()).not.toContain('宿主缓存与系统清理');
});
it('verified removal preserves negative or missing filesystem observations in history', async () => {
  state.route.query = { view: 'history' };
  api.getStorageCleanupHistory.mockResolvedValue({ operations: [
    { hostId: 'local', requestId: 'negative', status: 'succeeded', results: [], targets: [], startedAt: Date.now(), observedFreedBytes: -4096 },
    { hostId: 'local', requestId: 'missing', status: 'succeeded', results: [], targets: [], startedAt: Date.now(), observedFreedBytes: null },
  ] });
  wrapper = mountPanel(); await flushPromises();
  expect(wrapper.text()).toContain('目标移除已验证');
  expect(wrapper.text()).toContain('减少 4 KiB');
  expect(wrapper.text()).toContain('未测量');
});
it('follows storage deep links on an existing page and saves the chosen view in navigation', async () => {
  wrapper = mountPanel();
  await flushPromises();
  state.route.query = { hostId: 'local', view: 'directories' };
  await flushPromises();
  expect(wrapper.findAll('button').find(button => button.text() === '目录与大文件').classes()).toContain('active');
  await wrapper.findAll('button').find(button => button.text() === '清理历史').trigger('click');
  expect(state.router.push).toHaveBeenLastCalledWith({ query: { hostId: 'local', view: 'history' } });
  state.route.query = { view: 'invalid' };
  await flushPromises();
  expect(wrapper.findAll('button').find(button => button.text() === '清理建议').classes()).toContain('active');
});

it('partial verification remains pending in history with an explicit no-replay explanation', async () => {
  state.route.query = { view: 'history' };
  api.getStorageCleanupHistory.mockResolvedValue({ operations: [{
    hostId: 'local', requestId: 'partial', status: 'unverified', results: [{ removed: true }], targets: [{}], startedAt: Date.now(),
    verificationNote: '清理后的 Docker 资源清单不完整，尚不能验证目标移除；请核对原记录，不会自动重放删除。',
  }] });
  wrapper = mountPanel(); await flushPromises();
  expect(wrapper.text()).toContain('待验证'); expect(wrapper.text()).toContain('清单不完整');
  expect(wrapper.text()).toContain('不会自动重放删除'); expect(wrapper.text()).not.toContain('目标移除已验证');
  expect(api.executeStorageCleanup).not.toHaveBeenCalled();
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

it('preserves the root capacity sample after a partial analysis and leaves missing measurements unknown', async () => {
  const data = snapshot('local');
  data.native.disks = [
    { mountpoint: '/other', total: 100, used: null, free: null },
    { mountpoint: '/', total: 100, used: 40, free: 40 },
    { mountpoint: '/empty', total: 100, used: 0, free: 100 },
  ];
  api.getStorageOverview.mockResolvedValue(data);
  api.getStorageAnalysis.mockResolvedValue({ ...snapshot('local'), native: { status: 'failed' } });
  wrapper = mountPanel();
  await flushPromises();
  expect(wrapper.get('.capacity-row strong').text()).toBe('/');
  expect(wrapper.get('.capacity-track span').element.style.width).toBe('50%');
  await wrapper.findAll('button').find(button => button.text().includes('查看全部')).trigger('click');
  const rows = wrapper.findAll('.capacity-row');
  expect(rows[1].find('.capacity-track').exists()).toBe(false);
  expect(rows[1].text()).toContain('未知');
  expect(rows[2].get('.capacity-track span').element.style.width).toBe('0%');
});

it('keeps mismatched analysis out of the current host and reports the incomplete scan', async () => {
  api.getStorageAnalysis.mockResolvedValue(snapshot('other'));
  wrapper = mountPanel();
  await flushPromises();
  expect(wrapper.text()).toContain('详细存储分析未完成');
  expect(api.getStorageCleanupHistory).toHaveBeenCalledWith(expect.any(AbortSignal), 'local');
});

it('requires fresh review notes for each receipt and submits a pending review once', async () => {
  const operations = ['first', 'second'].map(requestId => ({
    hostId: 'local', requestId, status: 'outcome_unknown', results: [], targets: [],
  }));
  api.getStorageCleanupHistory.mockResolvedValue({ operations });
  let finish;
  api.reconcileStorageCleanup.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  wrapper = mountPanel();
  await flushPromises();
  await wrapper.findAll('button').find(button => button.text() === '清理历史').trigger('click');
  const reviews = () => wrapper.findAll('button').filter(button => button.text() === '人工核对');
  await reviews()[0].trigger('click');
  expect(wrapper.get('.confirm').element.disabled).toBe(true);
  await wrapper.get('input.input').setValue('已人工对照原引擎记录');
  await wrapper.get('.confirm').trigger('click');
  expect(wrapper.get('.confirm').element.disabled).toBe(true);
  expect(api.reconcileStorageCleanup).toHaveBeenCalledTimes(1);
  finish({});
  await flushPromises();
  await reviews()[1].trigger('click');
  expect(wrapper.get('input.input').element.value).toBe('');
  expect(wrapper.get('.confirm').element.disabled).toBe(true);
});

it('directory analysis shows top-level storage attribution and labels partial scans', async () => {
  const data = snapshot('local');
  data.native = {
    status: 'ready',
    disks: [],
    directories: [{
      path: '/home/operator/.local/state/composeops',
      status: 'ready',
      bytes: 1536,
      entries: 5,
      truncated: true,
      topDirectories: [
        { name: 'agent-event-archive', path: '/home/operator/.local/state/composeops/agent-event-archive', bytes: 1024, files: 2 },
        { name: '.', path: '/home/operator/.local/state/composeops', bytes: 512, files: 1 },
      ],
      largest: [],
    }],
  };
  api.getStorageOverview.mockResolvedValue(data);
  api.getStorageAnalysis.mockResolvedValue({ ...data, native: data.native, usage: { status: 'ready' }, containers: [] });
  wrapper = mountPanel();
  await flushPromises();
  await wrapper.findAll('button').find(button => button.text() === '目录与大文件').trigger('click');
  expect(wrapper.text()).toContain('一级目录占用');
  expect(wrapper.text()).toContain('agent-event-archive');
  expect(wrapper.text()).toContain('目录统计为部分结果');
  expect(wrapper.text()).toContain('根目录文件');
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

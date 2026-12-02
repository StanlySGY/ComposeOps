import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import SettingsView from '../src/views/SettingsView.vue';

const mocks = vi.hoisted(() => {
  const api = {};
  for (const name of [
    'saveProjectManagement', 'getProjectGroups', 'getPreferences', 'getNotifications', 'getUpdateSettings', 'getCapabilities', 'getMountPlan',
    'getStorageDf', 'getNotificationEvents', 'savePreferences', 'changePassword', 'saveNotifications',
    'saveNotificationEvents', 'testNotifications', 'saveUpdateSettings', 'checkUpdates', 'getAiConfig',
    'pingHost', 'saveMcpConfig', 'getMcpConfig', 'getProjects', 'getProjectManagement', 'revealMcpToken',
  ]) api[name] = vi.fn(async () => ({}));
  const aiStore = {
    config: { channels: [], failoverEnabled: true, systemPrompt: '', searchProvider: 'builtin', searchProviders: ['builtin'], searchApiKey: '' },
    loadConfig: vi.fn(async () => {}),
    saveConfig: vi.fn(async () => {}),
  };
  const hostsStore = { hosts: [], activeHostId: 'local', pinging: null, load: vi.fn(async () => {}), ping: vi.fn(async () => {}), switchHost: vi.fn(async () => {}), remove: vi.fn(async () => {}) };
  return { api, aiStore, hostsStore, route: { name: 'settings', query: { tab: 'personal' } } };
});

vi.mock('../src/api/client.js', () => ({ api: mocks.api }));
vi.mock('../src/stores/ai.js', () => ({ useAiStore: () => mocks.aiStore }));
vi.mock('../src/stores/hosts.js', () => ({ useHostsStore: () => reactive(mocks.hostsStore) }));
vi.mock('../src/composables/usePullRefresh.js', () => ({ usePullRefresh: vi.fn() }));
vi.mock('vue-router', () => ({ useRoute: () => mocks.route, useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

let wrapper;
beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.hostsStore.activeHostId = 'local';
  mocks.route.query = { tab: 'personal' };
  mocks.api.getProjectGroups.mockResolvedValue({ groups: [] });
  Object.assign(mocks.aiStore.config, { channels: [], failoverEnabled: true, systemPrompt: '', searchProvider: 'builtin', searchProviders: ['builtin'], searchApiKey: '' });
  mocks.api.getPreferences.mockResolvedValue({ refreshInterval: 5, logTail: 200 });
  mocks.api.getNotifications.mockResolvedValue({ enabled: true, intervalSeconds: 30, memoryThreshold: 90, dockerStorageThresholdGb: 1, channels: [] });
  mocks.api.getUpdateSettings.mockResolvedValue({ autoEnabled: false, intervalHours: 24, lastResults: [] });
  mocks.api.getCapabilities.mockResolvedValue({});
  mocks.api.getMountPlan.mockResolvedValue({ projects: [], unsupportedProjects: [], summary: {} });
  mocks.api.getStorageDf.mockResolvedValue(null);
  mocks.api.getNotificationEvents.mockResolvedValue({ events: ['exit', 'oom', 'unhealthy'] });
  mocks.api.saveNotifications.mockImplementation(async (value) => value);
  mocks.api.saveNotificationEvents.mockResolvedValue({ ok: true });
  mocks.api.testNotifications.mockResolvedValue({ ok: true, results: [] });
  mocks.api.savePreferences.mockImplementation(async (value) => value);
  mocks.aiStore.loadConfig.mockResolvedValue();
  mocks.api.getMcpConfig.mockResolvedValue({ enabled: true, mode: 'all', toolsExported: 12 });
  mocks.api.saveMcpConfig.mockImplementation(async value => value);
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function mountSettings() {
  wrapper = mount(SettingsView, {
    global: {
      stubs: {
        DataMaintenancePanel: true,
        AiChannelsPanel: true,
        MetricTile: true,
        EmptyState: true,
        StoragePruneModal: true,
        ConfirmDialog: true,
        BaseModal: { template: '<div><slot name="header-actions"/><slot/><slot name="footer"/></div>' },
      },
    },
  });
  await flushPromises();
}

describe('通知测试结果', () => {
  const channels = [{ type: 'webhook', enabled: true, endpoint: 'http://fixture.test' }, { type: 'telegram', enabled: true, token: 'configured', chatId: 'fixture' }];
  async function render(enabledChannels = channels) {
    mocks.route.query = { tab: 'notifications' };
    mocks.api.getNotifications.mockResolvedValue({ enabled: true, channels: enabledChannels });
    await mountSettings();
  }
  const send = async () => { await wrapper.findAll('button').find(button => button.text().trim() === '发送测试').trigger('click'); await flushPromises(); };
  it('部分成功按渠道显示，结果未知不会宣称全部发送成功', async () => {
    mocks.api.testNotifications.mockResolvedValue({ ok: true, results: [{ type: 'webhook', ok: true }, { type: 'telegram', ok: false, outcomeUnknown: true, error: '未收到回执' }] });
    await render(); await send();
    const result = wrapper.get('[data-notification-test]');
    expect(result.attributes('role')).toBe('alert');
    expect(result.text()).toContain('1 / 2');
    expect(result.text()).toContain('Webhook：已确认');
    expect(result.text()).toContain('Telegram：结果未知');
    expect(result.text()).toContain('核对接收端');
    expect(wrapper.text()).not.toContain('测试通知已发送');
    expect(mocks.api.testNotifications).toHaveBeenCalledTimes(1);
  });
  it('缺少已启用渠道的回执不算全部成功', async () => {
    mocks.api.testNotifications.mockResolvedValue({ ok: true, results: [{ type: 'webhook', ok: true }] });
    await render(); await send();
    expect(wrapper.get('[data-notification-test]').text()).toContain('Telegram：结果未知');
  });
  it('邮件部分接收不能当作全部失败或全部确认，提示不会自动重发', async () => {
    mocks.api.testNotifications.mockResolvedValue({ ok: true, results: [{ type: 'email', ok: false, partial: true, acceptedCount: 1, rejectedCount: 1, error: '邮件服务器接受 1 个收件人，拒绝 1 个；不会自动重发' }] });
    await render([{ type: 'email', enabled: true }]); await send();
    const result = wrapper.get('[data-notification-test]'); expect(result.attributes('role')).toBe('alert');
    expect(result.text()).toContain('部分接收'); expect(result.text()).toContain('不会自动重发');
    expect(result.text()).not.toContain('发送失败'); expect(result.text()).toContain('0 / 1');
  });
  it('邮件全体接收说明是服务器确认，不声称最终送达收件箱', async () => {
    mocks.api.testNotifications.mockResolvedValue({ ok: true, results: [{ type: 'email', ok: true, acknowledgement: 'smtp', acceptedCount: 2 }] });
    await render([{ type: 'email', enabled: true }]); await send();
    expect(wrapper.get('[data-notification-test]').text()).toContain('邮件服务器已接收，最终投递请核对收件箱');
  });
  it('全部确认显示成功，编辑配置清除旧测试结果且不自动重发', async () => {
    mocks.api.testNotifications.mockResolvedValue({ ok: true, results: channels.map(channel => ({ type: channel.type, ok: true })) });
    await render(); await send();
    expect(wrapper.get('[data-notification-test]').attributes('role')).toBe('status');
    expect(wrapper.get('[data-notification-test]').text()).toContain('2 / 2');
    await wrapper.get('input[aria-label="Telegram Chat ID"]').setValue('other-recipient');
    expect(wrapper.find('[data-notification-test]').exists()).toBe(false);
    expect(mocks.api.testNotifications).toHaveBeenCalledTimes(1);
  });
});

describe('设置草稿与刷新保护', () => {
  const unloadPrevented = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
  const click = async label => { await wrapper.findAll('button').find(button => button.text().trim() === label).trigger('click'); await flushPromises(); };
  it('偏好编辑、切换分类、撤销和保存的状态一致', async () => {
    await mountSettings();
    expect(unloadPrevented()).toBe(false);
    await wrapper.get('input[aria-label="自动刷新间隔（秒）"]').setValue(17);
    expect(wrapper.text()).toContain('有未保存修改：');
    expect(unloadPrevented()).toBe(true);
    await click('通知'); await click('偏好');
    expect(wrapper.get('input[aria-label="自动刷新间隔（秒）"]').element.value).toBe('17');
    await click('撤销修改');
    expect(wrapper.get('input[aria-label="自动刷新间隔（秒）"]').element.value).toBe('5');
    expect(unloadPrevented()).toBe(false);
    await wrapper.get('input[aria-label="自动刷新间隔（秒）"]').setValue(19);
    await click('保存偏好');
    expect(unloadPrevented()).toBe(false);
  });
  it('保存失败保留草稿，通用 AI 保存不清除渠道草稿，卸载清理监听', async () => {
    mocks.api.savePreferences.mockRejectedValueOnce(new Error('网络中断'));
    await mountSettings();
    await wrapper.get('input[aria-label="自动刷新间隔（秒）"]').setValue(17);
    await click('保存偏好');
    expect(unloadPrevented()).toBe(true);
    await click('撤销修改'); await click('AI');
    wrapper.findComponent({ name: 'AiChannelsPanel' }).vm.$emit('update:channels', [{ id: 'draft', saved: false, dirty: true, apiKey: 'secret-test-value' }]);
    await flushPromises();
    await wrapper.get('#ai-system-prompt').setValue('draft prompt');
    await click('保存通用设置');
    expect(wrapper.text()).toContain('AI 渠道');
    expect(unloadPrevented()).toBe(true);
    expect(JSON.stringify(localStorage)).not.toContain('secret-test-value');
    wrapper.unmount(); wrapper = null;
    expect(unloadPrevented()).toBe(false);
  });
});

describe('设置页面表单可访问性', () => {
  it('关于页只读取系统信息，显示实际构建提交及旧接口的缺失状态', async () => {
    mocks.route.query = { tab: 'about' };
    const revision = 'a'.repeat(40);
    mocks.api.getCapabilities.mockResolvedValue({ version: '2.0.0', buildRevision: revision });
    await mountSettings();
    expect(wrapper.get('a[title="' + revision + '"]').text()).toBe(revision.slice(0, 7));
    expect(mocks.aiStore.loadConfig).not.toHaveBeenCalled();
    expect(mocks.api.getMountPlan).not.toHaveBeenCalled();
    wrapper.unmount();
    mocks.api.getCapabilities.mockResolvedValue({ version: '2.0.0' });
    await mountSettings();
    expect(wrapper.text()).toContain('此构建未记录提交号');
  });

  it('偏好读取完成前不能保存默认值，其他面板慢加载不阻塞偏好', async () => {
    let finishPreferences;
    mocks.api.getPreferences.mockImplementationOnce(() => new Promise(resolve => { finishPreferences = resolve; }));
    await mountSettings();
    const save = () => wrapper.findAll('button').find(button => button.text().trim() === '保存偏好');
    expect(save().element.disabled).toBe(true);
    await save().trigger('click');
    expect(mocks.api.savePreferences).not.toHaveBeenCalled();
    finishPreferences({ refreshInterval: 10, logTail: 300 });
    await flushPromises();
    expect(save().element.disabled).toBe(false);
    await wrapper.get('input[aria-label="日志默认行数"]').setValue(150);
    await save().trigger('click');
    await flushPromises();
    expect(mocks.api.savePreferences).toHaveBeenCalledWith({ refreshInterval: 10, logTail: 150 });
    expect(mocks.api.getMountPlan).not.toHaveBeenCalled();
    await flushPromises();
    expect(wrapper.get('input[aria-label="日志默认行数"]').element.value).toBe('150');
  });

  it('偏好读取失败后保留禁用状态，重试成功恢复编辑', async () => {
    mocks.api.getPreferences.mockRejectedValueOnce(new Error('连接失败'));
    await mountSettings();
    expect(wrapper.text()).toContain('读取偏好失败：连接失败');
    expect(wrapper.findAll('button').find(button => button.text().trim() === '保存偏好').element.disabled).toBe(true);
    await wrapper.findAll('button').find(button => button.text().trim() === '重试').trigger('click');
    await flushPromises();
    expect(wrapper.text()).not.toContain('读取偏好失败');
    expect(wrapper.findAll('button').find(button => button.text().trim() === '保存偏好').element.disabled).toBe(false);
  });

  it('AI 配置失败不阻塞通知、项目纳管和更新策略', async () => {
    mocks.aiStore.loadConfig.mockRejectedValueOnce(new Error('模型配置不可达'));
    await mountSettings();
    expect(mocks.api.getNotifications).not.toHaveBeenCalled();
    expect(mocks.api.getUpdateSettings).not.toHaveBeenCalled();
    expect(mocks.api.getMountPlan).not.toHaveBeenCalled();
    await wrapper.findAll('button').find(button => button.text().trim() === '通知').trigger('click');
    await flushPromises();
    expect(wrapper.get('input[aria-label="通知轮询间隔（秒）"]').element.value).toBe('30');
    await wrapper.findAll('button').find(button => button.text().trim() === 'AI').trigger('click');
    await flushPromises();
    expect(wrapper.find('ai-channels-panel-stub').exists()).toBe(false);
    await wrapper.get('[data-settings-load="ai"] button').trigger('click');
    await flushPromises();
    expect(wrapper.find('ai-channels-panel-stub').exists()).toBe(true);
  });

  it('更新策略读取前禁用默认值，失败后可单独重试', async () => {
    let rejectUpdates;
    mocks.api.getUpdateSettings.mockImplementationOnce(() => new Promise((_, reject) => { rejectUpdates = reject; }));
    await mountSettings();
    await wrapper.findAll('button').find(button => button.text().trim() === '维护').trigger('click');
    await flushPromises();
    const save = () => wrapper.findAll('button').find(button => button.text().trim() === '保存更新策略');
    expect(save().element.matches(':disabled')).toBe(true);
    rejectUpdates(new Error('读取超时'));
    await flushPromises();
    expect(save().element.matches(':disabled')).toBe(true);
    await wrapper.get('[data-settings-load="updates"] button').trigger('click');
    await flushPromises();
    expect(save().element.matches(':disabled')).toBe(false);
    expect(mocks.api.saveUpdateSettings).not.toHaveBeenCalled();
  });

  it('MCP 配置读取失败不能用默认关闭状态覆盖真实设置', async () => {
    mocks.api.getMcpConfig.mockRejectedValueOnce(new Error('读取超时'));
    await mountSettings();
    await wrapper.findAll('button').find(button => button.text().trim() === 'MCP').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-settings-load="mcp"]').text()).toContain('读取超时');
    expect(wrapper.get('input[aria-label="启用 MCP 服务"]').element.matches(':disabled')).toBe(true);
    await wrapper.get('[data-settings-load="mcp"] button').trigger('click');
    await flushPromises();
    expect(wrapper.get('input[aria-label="启用 MCP 服务"]').element.checked).toBe(true);
    expect(wrapper.get('select[aria-label="MCP 工具模式"]').element.value).toBe('all');
  });

  it('复制 MCP Token 被浏览器拒绝时不会显示成功', async () => {
    mocks.api.revealMcpToken.mockResolvedValue({ token: 'fixture-token-not-a-real-secret' });
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('剪贴板权限未开放')) } });
    await mountSettings();
    await wrapper.findAll('button').find(button => button.text().trim() === 'MCP').trigger('click');
    await flushPromises();
    await wrapper.findAll('button').find(button => button.text().trim() === '复制 Token').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('剪贴板权限未开放');
    expect(wrapper.text()).not.toContain('Token 已复制');
  });

  it('MCP 深链直接读取，保存失败恢复服务器状态且等待中阻止重复提交', async () => {
    mocks.route.query = { tab: 'mcp' };
    let rejectSave;
    mocks.api.saveMcpConfig.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }));
    await mountSettings();
    expect(mocks.api.getMcpConfig).toHaveBeenCalledTimes(1);
    const enabled = wrapper.get('input[aria-label="启用 MCP 服务"]');
    expect(enabled.element.checked).toBe(true);
    await enabled.setValue(false);
    expect(enabled.element.matches(':disabled')).toBe(true);
    expect(mocks.api.saveMcpConfig).toHaveBeenCalledExactlyOnceWith({ enabled: false, mode: 'all' });
    rejectSave(new Error('保存未完成'));
    await flushPromises();
    expect(enabled.element.checked).toBe(true);
    expect(enabled.element.matches(':disabled')).toBe(false);
    expect(wrapper.get('select[aria-label="MCP 工具模式"]').element.value).toBe('all');
    expect(wrapper.get('[role="alert"]').text()).toContain('保存未完成');
  });

  it('通知事件读取失败时禁止默认事件覆盖，重试保留服务器的空选集', async () => {
    mocks.route.query = { tab: 'notifications' };
    mocks.api.getNotificationEvents.mockRejectedValueOnce(new Error('告警事件暂不可用'));
    await mountSettings();
    const save = () => wrapper.findAll('button').find(button => button.text().trim() === '保存通知设置');
    expect(save().element.matches(':disabled')).toBe(true);
    expect(mocks.api.saveNotifications).not.toHaveBeenCalled();
    mocks.api.getNotificationEvents.mockResolvedValueOnce({ events: [] });
    await wrapper.get('[data-settings-load="notifications"] button').trigger('click');
    await flushPromises();
    expect(save().element.matches(':disabled')).toBe(false);
    for (const label of ['容器崩溃退出', 'OOM 内存溢出', '容器不健康']) {
      expect(wrapper.get(`input[aria-label="${label}"]`).element.checked).toBe(false);
    }
  });

  it('为偏好、密码和联网检索控件提供稳定的可访问名称', async () => {
    await mountSettings();
    expect(wrapper.get('input[aria-label="自动刷新间隔（秒）"]').exists()).toBe(true);
    expect(wrapper.get('input[aria-label="日志默认行数"]').exists()).toBe(true);
    expect(wrapper.get('input[aria-label="当前密码"]').attributes('autocomplete')).toBe('current-password');
    expect(wrapper.get('input[aria-label="新密码"]').attributes('autocomplete')).toBe('new-password');

    await wrapper.findAll('button').find(button => button.text().trim() === 'AI').trigger('click');
    await flushPromises();
    expect(wrapper.get('select[aria-label="检索后端"]').exists()).toBe(true);
    await wrapper.get('select[aria-label="检索后端"]').setValue('tavily');
    await flushPromises();
    expect(wrapper.get('input[aria-label="检索 API Key"]').exists()).toBe(true);
  });

  it('通知与维护表单的数字输入均可被准确命名', async () => {
    await mountSettings();
    await wrapper.findAll('button').find(button => button.text().trim() === '通知').trigger('click');
    await flushPromises();
    expect(wrapper.get('input[aria-label="通知轮询间隔（秒）"]').exists()).toBe(true);
    expect(wrapper.get('input[aria-label="内存告警阈值（%）"]').exists()).toBe(true);
    expect(wrapper.get('input[aria-label="Docker 空间告警阈值（GB）"]').exists()).toBe(true);

    await wrapper.findAll('button').find(button => button.text().trim() === '维护').trigger('click');
    await flushPromises();
    expect(wrapper.get('input[aria-label="镜像更新检查间隔（小时）"]').exists()).toBe(true);
  });

  it('远程节点探测失败显示诊断且绝不提示连接成功', async () => {
    mocks.route.query = { tab: 'hosts' };
    const diagnostic = 'SSH 私钥字段需要完整私钥内容；当前输入看起来像文件路径，请粘贴私钥文本，而不是路径。';
    mocks.hostsStore.hosts = [{ id: 'h1', name: '远程节点', type: 'ssh', host: '10.0.0.8', port: 22, status: 'offline', error: diagnostic }];
    mocks.hostsStore.ping.mockResolvedValue({ ok: false, message: diagnostic, host: { status: 'offline', error: diagnostic } });
    await mountSettings();
    expect(wrapper.text()).toContain(`连接诊断：${diagnostic}`);
    await wrapper.findAll('button').find(button => button.text().includes('测试连接')).trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain(diagnostic);
    expect(wrapper.get('[role="alert"]').attributes('aria-live')).toBe('assertive');
    expect(wrapper.get('[role="alert"]').attributes('aria-atomic')).toBe('true');
    expect(wrapper.text()).not.toContain('节点 远程节点 连接正常');
    mocks.hostsStore.hosts = [];
  });

  it('操作成功和失败都以辅助技术可识别的状态语义呈现', async () => {
    await mountSettings();
    await wrapper.get('button.btn-primary').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="status"][aria-live="polite"]').text()).toContain('个人偏好已保存');

    await wrapper.get('button.btn-secondary').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('请填写当前密码');
  });
});


it('保存纳管期间切换节点，迟到结果不覆盖新节点草稿或结束新节点加载', async () => {
  mocks.route.query = { tab: 'mounts' };
  mocks.api.getProjectGroups.mockResolvedValue({ groups: [{ id: 'mine', name: '我的业务' }] });
  const plan = name => ({ projects: [{ id: name, projectName: name, managed: true, mountEnabled: false }], unsupportedProjects: [], summary: {} });
  mocks.api.getMountPlan.mockResolvedValueOnce(plan('local-project'));
  let finishSave, finishRemote;
  mocks.api.saveProjectManagement.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
  await mountSettings();
  await wrapper.get('select[aria-label="项目 local-project 的分组"]').setValue('mine');
  await wrapper.findAll('button').find(b => b.text().includes('应用选择')).trigger('click');
  expect(mocks.api.saveProjectManagement).toHaveBeenCalledWith(['local-project'], [], { expectedHostId: 'local', assignments: [{ projectId: 'local-project', groupId: 'mine' }] });
  mocks.api.getMountPlan.mockImplementationOnce(() => new Promise(resolve => { finishRemote = resolve; }));
  reactive(mocks.hostsStore).activeHostId = 'remote';
  await flushPromises();
  finishSave({ ok: true }); await flushPromises();
  expect(mocks.api.getMountPlan).toHaveBeenCalledTimes(2);
  expect(wrapper.text()).not.toContain('纳管、分组与 Compose 目录选择已更新');
  finishRemote(plan('remote-project')); await flushPromises();
  expect(wrapper.text()).toContain('remote-project');
  expect(wrapper.text()).not.toContain('local-project');
});

import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, h, KeepAlive, ref } from 'vue';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
const { api, auth } = vi.hoisted(() => ({ api: Object.fromEntries(['getTeamProjects', 'getTeamLogs', 'teamContainerAction', 'changePassword'].map(key => [key, vi.fn()])), auth: { principal: { id: 'a', role: 'operator', displayName: '测试成员' }, logout: vi.fn() } }));
vi.mock('../src/api/client.js', () => ({ api })); vi.mock('../src/stores/auth.js', () => ({ useAuthStore: () => auth }));
import TeamWorkspace from '../src/views/TeamWorkspace.vue';
let wrapper;
const project = { id: 'p', hostId: 'h', hostName: '节点', projectName: '应用', containers: [{ id: 'c', service: 'web', state: 'running', status: 'Up' }] };
const modal = { props: ['show'], template: '<div v-if="show"><button @click="$emit(\'close\')">关闭日志</button><slot/></div>' };
const options = { global: { stubs: { MemberAgentPanel: true, BaseModal: modal, ConfirmDialog: { props: ['show', 'busy'], template: '<button v-if="show" @click="$emit(\'confirm\')">确认执行</button>' } } } };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
beforeEach(() => { vi.useFakeTimers(); vi.resetAllMocks(); api.getTeamProjects.mockResolvedValue({ projects: [project], unavailable: [] }); api.getTeamLogs.mockResolvedValue({ logs: '合成日志', truncated: false }); });
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.useRealTimers(); });
async function render() { wrapper = mount(TeamWorkspace, options); await flushPromises(); }
async function click(label) { await wrapper.findAll('button').find(b => b.text().trim() === label).trigger('click'); await flushPromises(); }
it('读取失败不显示无授权，重试恢复', async () => {
  api.getTeamProjects.mockRejectedValueOnce(new Error('暂时读不到项目')); await render();
  expect(wrapper.text()).not.toContain('暂无可访问的纳管项目'); expect(wrapper.get('[role="alert"]').text()).toContain('暂时读不到项目');
  await click('刷新状态'); expect(wrapper.text()).toContain('应用');
});
it('全部节点不可达不显示未分配权限', async () => {
  api.getTeamProjects.mockResolvedValue({ projects: [], unavailable: [{ hostId: 'offline', message: '节点离线' }] }); await render();
  expect(wrapper.text()).toContain('节点离线'); expect(wrapper.text()).not.toContain('请联系管理员分配');
});
it('明确验收未通过不能显示绿色成功，轮询不吞掉操作失败', async () => {
  api.teamContainerAction.mockResolvedValue({ ok: false, verification: '容器运行状态未达预期' }); await render(); await click('重启'); await click('确认执行');
  expect(wrapper.find('.alert-success').exists()).toBe(false); expect(wrapper.get('[role="alert"]').text()).toContain('未达预期');
  await vi.advanceTimersByTimeAsync(15000); await flushPromises(); expect(wrapper.get('[role="alert"]').text()).toContain('未达预期');
});
it('确认目标在刷新后消失时不能继续执行', async () => {
  await render(); await click('重启'); api.getTeamProjects.mockResolvedValue({ projects: [], unavailable: [] }); await click('刷新状态');
  const confirm = wrapper.findAll('button').find(b => b.text() === '确认执行'); if (confirm) await confirm.trigger('click'); await flushPromises();
  expect(api.teamContainerAction).not.toHaveBeenCalled();
});
it('日志失败有独立错误和重试，截断提示不与日志正文混淆', async () => {
  api.getTeamLogs.mockRejectedValueOnce(new Error('日志传输失败')); await render(); await click('日志');
  expect(wrapper.get('[role="alert"]').text()).toContain('日志传输失败');
  api.getTeamLogs.mockResolvedValueOnce({ logs: '最新日志', truncated: true }); await click('重新读取日志');
  expect(wrapper.get('pre').text()).toBe('最新日志'); expect(wrapper.text()).toContain('已截断');
});
it('关日志后迟到读取不得污染下一目标', async () => {
  const old = deferred(); api.getTeamLogs.mockReturnValueOnce(old.promise); await render(); await click('日志');
  const signal = api.getTeamLogs.mock.calls[0][3]; await click('关闭日志'); await click('日志');
  old.resolve({ logs: '旧日志' }); await flushPromises(); expect(signal.aborted).toBe(true); expect(wrapper.get('pre').text()).toBe('合成日志');
});
it('新旧列表交错返回只显示最新一份', async () => {
  await render(); const old = deferred(), current = deferred(); api.getTeamProjects.mockReturnValueOnce(old.promise); await click('刷新状态');
  api.getTeamProjects.mockReturnValueOnce(current.promise); advanceAuthEpoch(); await flushPromises();
  current.resolve({ projects: [{ ...project, projectName: '当前项目' }], unavailable: [] }); await flushPromises();
  old.resolve({ projects: [{ ...project, projectName: '过期项目' }], unavailable: [] }); await flushPromises();
  expect(wrapper.text()).toContain('当前项目'); expect(wrapper.text()).not.toContain('过期项目');
});
it('密码保存防重复且同身份凭据更新后正确显示成功', async () => {
  const save = deferred(); api.changePassword.mockReturnValueOnce(save.promise); await render(); await click('修改密码');
  await wrapper.get('input[aria-label="当前密码"]').setValue('synthetic-old-password'); await wrapper.get('input[aria-label="新密码"]').setValue('synthetic-new-password');
  await wrapper.get('form').trigger('submit'); await wrapper.get('form').trigger('submit'); expect(api.changePassword).toHaveBeenCalledTimes(1);
  advanceAuthEpoch({ identityChanged: false }); save.resolve({ ok: true }); await flushPromises();
  expect(wrapper.text()).toContain('密码已更新'); expect(wrapper.find('input[type="password"]').exists()).toBe(false);
});
it('身份切换清空日志与确认，旧写入完成后不向新身份显示成功', async () => {
  const old = deferred(); api.teamContainerAction.mockReturnValueOnce(old.promise); await render(); await click('日志'); await click('重启'); await click('确认执行');
  api.getTeamProjects.mockResolvedValue({ projects: [], unavailable: [] }); advanceAuthEpoch(); await flushPromises();
  old.resolve({ ok: true, verification: '旧身份操作成功' }); await flushPromises();
  expect(wrapper.text()).not.toContain('合成日志'); expect(wrapper.text()).not.toContain('旧身份操作成功');
});
it('缓存失活停止轮询并关闭日志，返回仅恢复一条轮询', async () => {
  const visible = ref(true), Other = defineComponent({ render: () => h('p', 'other') });
  wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, { default: () => visible.value ? h(TeamWorkspace) : h(Other) }) }), options); await flushPromises();
  await click('日志'); visible.value = false; await flushPromises(); const count = api.getTeamProjects.mock.calls.length;
  await vi.advanceTimersByTimeAsync(30000); expect(api.getTeamProjects).toHaveBeenCalledTimes(count);
  visible.value = true; await flushPromises(); expect(api.getTeamProjects).toHaveBeenCalledTimes(count + 1); expect(wrapper.text()).not.toContain('合成日志');
  await vi.advanceTimersByTimeAsync(15000); await flushPromises(); expect(api.getTeamProjects).toHaveBeenCalledTimes(count + 2);
});
it('列表刷新失败保留旧快照但禁用操作，错误恢复后重新启用', async () => {
  await render(); api.getTeamProjects.mockRejectedValueOnce(new Error('刷新暂时失败')); await click('刷新状态');
  expect(wrapper.text()).toContain('应用'); expect(wrapper.findAll('button').find(b => b.text() === '重启').element.disabled).toBe(true);
  await click('刷新状态'); expect(wrapper.findAll('button').find(b => b.text() === '重启').element.disabled).toBe(false);
});

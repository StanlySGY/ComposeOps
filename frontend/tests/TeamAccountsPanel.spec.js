import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, KeepAlive, ref } from 'vue';
import TeamAccountsPanel from '../src/components/settings/TeamAccountsPanel.vue';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
const { api } = vi.hoisted(() => ({ api: { getTeamAccounts: vi.fn(), getTeamCatalog: vi.fn(), saveTeamAccount: vi.fn() } }));
vi.mock('../src/api/client.js', () => ({ api }));
const member = { id: 'member-a', revision: 1, username: 'alice', displayName: '成员甲', role: 'viewer', enabled: true, grants: [{ hostId: 'offline', projectId: 'old' }] };
const project = (name = '项目甲') => ({ id: 'project-a', hostId: 'local', hostName: '本机', projectName: name, managed: true });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const modal = { props: ['show', 'closeDisabled'], template: '<div v-if="show"><slot/></div>' };
let wrapper;
beforeEach(() => {
  vi.resetAllMocks(); api.getTeamAccounts.mockResolvedValue({ accounts: [structuredClone(member)] });
  api.getTeamCatalog.mockResolvedValue({ complete: true, projects: [project()] });
  api.saveTeamAccount.mockResolvedValue({ account: { ...member, revision: 2 } });
});
afterEach(() => { wrapper?.unmount(); wrapper = null; });
async function render() { wrapper = mount(TeamAccountsPanel, { global: { stubs: { BaseModal: modal } } }); await flushPromises(); }
async function click(label) { await wrapper.findAll('button').find(button => button.text().trim() === label).trigger('click'); await flushPromises(); }
async function submit() { await wrapper.get('form').trigger('submit'); await flushPromises(); }
it('读取失败不冒充空列表，可重试恢复成员', async () => {
  api.getTeamAccounts.mockRejectedValueOnce(new Error('成员列表暂不可读')); await render();
  expect(wrapper.text()).toContain('成员列表暂不可读'); expect(wrapper.text()).not.toContain('还没有成员');
  await click('重新读取成员'); expect(wrapper.text()).toContain('成员甲'); expect(wrapper.text()).not.toContain('成员列表暂不可读');
});
it('旧弹窗的迟到目录不能替换当前目录，关闭后不污染下一次编辑', async () => {
  const old = deferred(); api.getTeamCatalog.mockReturnValueOnce(old.promise); await render(); await click('编辑权限');
  await click('取消'); await click('添加成员');
  old.resolve({ complete: true, projects: [project('过期项目')] }); await flushPromises();
  expect(wrapper.text()).toContain('项目甲'); expect(wrapper.text()).not.toContain('过期项目');
});
it('目录失败可以重试，离线已有授权始终保留且不混入旧目录', async () => {
  api.getTeamCatalog.mockRejectedValueOnce(new Error('目录读取失败')); await render(); await click('编辑权限');
  expect(wrapper.text()).toContain('offline / old'); expect(wrapper.text()).toContain('目录读取失败');
  await click('重试项目目录'); expect(wrapper.text()).toContain('项目甲'); expect(wrapper.text()).not.toContain('目录读取失败');
  await submit(); expect(api.saveTeamAccount.mock.calls[0][0].grants).toEqual(member.grants);
});
it('保存期间锁住完整表单且重复 submit 只发送一次', async () => {
  const save = deferred(); api.saveTeamAccount.mockReturnValueOnce(save.promise); await render(); await click('编辑权限');
  await submit(); await submit(); expect(api.saveTeamAccount).toHaveBeenCalledTimes(1);
  expect(wrapper.find('form fieldset[disabled]').exists()).toBe(true);
  expect(wrapper.findComponent(modal).props('closeDisabled')).toBe(true);
  save.resolve({ account: { ...member, revision: 2 } }); await flushPromises(); expect(wrapper.find('form').exists()).toBe(false);
});
it('成功写入后的列表读取失败仍说明已保存，重试只读不重复写入', async () => {
  await render(); await click('编辑权限'); api.getTeamAccounts.mockRejectedValueOnce(new Error('刷新读取失败'));
  await submit(); expect(wrapper.text()).toContain('成员权限已保存'); expect(wrapper.text()).toContain('刷新读取失败'); expect(wrapper.find('form').exists()).toBe(false);
  await click('重新读取成员'); expect(api.saveTeamAccount).toHaveBeenCalledTimes(1);
});
it('未知写入结果阻止重复保存，核对操作只重新读取成员', async () => {
  await render(); await click('编辑权限'); api.saveTeamAccount.mockRejectedValueOnce(new TypeError('fetch failed'));
  await submit(); expect(wrapper.text()).toContain('保存结果未确认'); await submit(); expect(api.saveTeamAccount).toHaveBeenCalledTimes(1);
  await click('关闭并核对成员'); expect(api.getTeamAccounts).toHaveBeenCalledTimes(2); expect(wrapper.find('form').exists()).toBe(false);
});
it('身份变化清除草稿、密码和旧响应，不出现旧会话反馈', async () => {
  const old = deferred(); await render(); await click('编辑权限'); await wrapper.get('input[type="password"]').setValue('synthetic-password');
  api.saveTeamAccount.mockReturnValueOnce(old.promise); await submit();
  api.getTeamAccounts.mockResolvedValue({ accounts: [] }); advanceAuthEpoch(); await flushPromises();
  expect(wrapper.find('form').exists()).toBe(false); expect(wrapper.text()).not.toContain('成员甲');
  old.resolve({ account: member }); await flushPromises(); expect(wrapper.text()).not.toContain('成员权限已保存');
});
it('缓存失活关闭敏感草稿并丢弃迟到列表，返回重新读取', async () => {
  const visible = ref(true), old = deferred(); api.getTeamAccounts.mockReturnValueOnce(old.promise);
  const Other = defineComponent({ render: () => h('p', 'other') });
  wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, { default: () => visible.value ? h(TeamAccountsPanel) : h(Other) }) }), { global: { stubs: { BaseModal: modal } } });
  await flushPromises(); visible.value = false; await flushPromises(); old.resolve({ accounts: [{ ...member, displayName: '过期成员' }] }); await flushPromises();
  visible.value = true; await flushPromises(); expect(api.getTeamAccounts).toHaveBeenCalledTimes(2); expect(wrapper.text()).toContain('成员甲'); expect(wrapper.text()).not.toContain('过期成员');
});
it('目录重读不丢失用户勾选，部分节点失败仍保留离线授权', async () => {
  api.getTeamCatalog.mockResolvedValueOnce({ complete: false, projects: [project()] }); await render(); await click('编辑权限');
  await wrapper.findAll('input[type="checkbox"]').find(input => input.element.value === JSON.stringify(['local', 'project-a'])).setValue(true);
  await click('重试项目目录'); await submit();
  expect(api.saveTeamAccount.mock.calls[0][0].grants).toEqual([...member.grants, { hostId: 'local', projectId: 'project-a' }]);
});
it('可明确拒绝的表单错误保留草稿并允许修正，版本冲突需重新核对', async () => {
  api.saveTeamAccount.mockRejectedValueOnce(Object.assign(new Error('密码格式错误'), { status: 400 })); await render(); await click('编辑权限'); await submit();
  expect(wrapper.get('form').text()).toContain('密码格式错误'); expect(wrapper.get('input').element.value).toBe('alice');
  api.saveTeamAccount.mockRejectedValueOnce(Object.assign(new Error('成员已被更新'), { status: 409 })); await submit(); await submit();
  expect(api.saveTeamAccount).toHaveBeenCalledTimes(2); expect(wrapper.text()).toContain('关闭并核对成员');
});
it('反复刷新列表只接收最新响应，畸形响应不显示为空', async () => {
  await render(); const first = deferred(); api.getTeamAccounts.mockReturnValueOnce(first.promise); await click('重新读取成员');
  const oldSignal = api.getTeamAccounts.mock.calls.at(-1)[0];
  api.getTeamAccounts.mockResolvedValue({ accounts: [{ ...member, displayName: '当前成员' }] }); advanceAuthEpoch(); await flushPromises();
  expect(oldSignal.aborted).toBe(true); first.resolve({ accounts: [{ ...member, displayName: '过期成员' }] }); await flushPromises();
  expect(wrapper.text()).toContain('当前成员'); expect(wrapper.text()).not.toContain('过期成员');
  api.getTeamAccounts.mockResolvedValue({}); await click('重新读取成员'); expect(wrapper.text()).toContain('成员列表响应不完整'); expect(wrapper.text()).not.toContain('还没有成员');
});
it('重试目录后新勾选但暂不可达的项目仍显示并可取消', async () => {
  api.getTeamCatalog.mockResolvedValueOnce({ complete: false, projects: [project()] }); await render(); await click('编辑权限');
  const value = JSON.stringify(['local', 'project-a']);
  await wrapper.findAll('input[type="checkbox"]').find(input => input.element.value === value).setValue(true);
  api.getTeamCatalog.mockResolvedValueOnce({ complete: false, projects: [] }); await click('重试项目目录');
  const selection = wrapper.findAll('input[type="checkbox"]').find(input => input.element.value === value);
  expect(selection).toBeDefined(); expect(selection.element.checked).toBe(true);
  await selection.setValue(false); await submit(); expect(api.saveTeamAccount.mock.calls[0][0].grants).toEqual(member.grants);
});

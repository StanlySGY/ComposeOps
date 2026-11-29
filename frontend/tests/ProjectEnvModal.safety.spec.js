import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, KeepAlive, ref } from 'vue';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
import ProjectEnvModal from '../src/components/services/ProjectEnvModal.vue';
const { api } = vi.hoisted(() => ({ api: Object.fromEntries(['getProjectEnv', 'getProjectEnvFiles', 'getProjectEnvBackups', 'saveProjectEnv', 'restoreProjectEnvBackup'].map(k => [k, vi.fn()])) }));
vi.mock('../src/api/client.js', () => ({ api }));
vi.mock('../src/stores/toast.js', () => ({ useToastStore: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }) }));
const payload = (raw = 'MODE=original\n', file = '.env') => ({ raw, file, exists: true, version: 'a'.repeat(64) });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
let wrapper;
const button = label => wrapper.findAll('button').find(b => b.text() === label);
async function start() {
  wrapper = mount(ProjectEnvModal, { props: { project: { id: 'p', projectName: '项目' } }, global: { stubs: {
    BaseModal: { props: ['show'], template: '<div v-if="show"><slot name="header-actions"/><slot/></div>' },
    ConfirmDialog: true,
  } } });
  await flushPromises();
}
beforeEach(() => {
  vi.resetAllMocks();
  api.getProjectEnv.mockImplementation(async (_id, file) => payload('MODE=original\n', file));
  api.getProjectEnvFiles.mockResolvedValue({ files: [{ name: '.env', exists: true }, { name: '.env.production', exists: true }] });
  api.getProjectEnvBackups.mockResolvedValue({ backups: [] });
  api.saveProjectEnv.mockResolvedValue({ ok: true, version: 'b'.repeat(64) });
});
afterEach(() => { wrapper?.unmount(); });

describe('环境变量草稿与版本保护', () => {
  it('表格编辑切原文再回表格不会丢失；未编辑的格式、注释和尾部换行保留', async () => {
    const original = '# leading comment\n\nMODE=original\n\n';
    api.getProjectEnv.mockResolvedValue(payload(original));
    await start();
    await button('原始文本').trigger('click');
    expect(wrapper.get('textarea').element.value).toBe(original);
    await button('键值表格').trigger('click');
    await wrapper.get('[aria-label="MODE 变量值"]').setValue('table-edit');
    await button('原始文本').trigger('click');
    expect(wrapper.get('textarea').element.value).toContain('MODE=table-edit');
    await wrapper.get('textarea').setValue('MODE=raw-edit\n\n');
    await button('键值表格').trigger('click');
    expect(wrapper.get('[aria-label="MODE 变量值"]').element.value).toBe('raw-edit');
    await button('原始文本').trigger('click');
    expect(wrapper.get('textarea').element.value).toBe('MODE=raw-edit\n\n');
    await button('仅保存文件').trigger('click'); await flushPromises();
    expect(api.saveProjectEnv).toHaveBeenCalledWith('p', { file: '.env', raw: 'MODE=raw-edit\n\n', expectedVersion: 'a'.repeat(64) });
    expect(wrapper.text()).not.toContain('有未保存修改');
  });
  it('首次读取失败禁用保存，显式重试成功才允许编辑', async () => {
    api.getProjectEnv.mockRejectedValueOnce(new Error('断线'));
    await start();
    expect(wrapper.get('[role="alert"]').text()).toContain('断线');
    expect(button('仅保存文件').attributes('disabled')).toBeDefined();
    await button('仅保存文件').trigger('click'); expect(api.saveProjectEnv).not.toHaveBeenCalled();
    await button('重试读取').trigger('click'); await flushPromises();
    expect(button('仅保存文件').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
  it('快速切文件后迟到内容和备份不能覆盖新文件', async () => {
    const old = deferred(); api.getProjectEnv.mockReturnValueOnce(old.promise);
    await start();
    await wrapper.get('select').setValue('.env.production'); await flushPromises();
    expect(wrapper.get('select').element.value).toBe('.env.production');
    old.resolve(payload('MODE=stale\n')); await flushPromises();
    expect(wrapper.get('[aria-label="MODE 变量值"]').element.value).toBe('original');
    await button('仅保存文件').trigger('click'); await flushPromises();
    expect(api.saveProjectEnv.mock.calls[0][1].file).toBe('.env.production');
  });
  it('版本冲突保留草稿，不触发应用或误报保存成功', async () => {
    api.saveProjectEnv.mockRejectedValue(Object.assign(new Error('文件已被修改'), { code: 'ENV_VERSION_CONFLICT' }));
    await start(); await wrapper.get('[aria-label="MODE 变量值"]').setValue('mine');
    await button('仅保存文件').trigger('click'); await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('文件已被修改');
    expect(button('复制当前草稿')).toBeDefined();
    expect(wrapper.get('[aria-label="MODE 变量值"]').element.value).toBe('mine');
    expect(wrapper.text()).toContain('有未保存修改');
    expect(wrapper.emitted('apply')).toBeUndefined();
    expect(wrapper.emitted('refresh')).toBeUndefined();
  });
  it('保存期间防重复提交并锁住编辑，成功后使用新版本继续保存', async () => {
    const save = deferred(); api.saveProjectEnv.mockReturnValueOnce(save.promise);
    await start(); await button('仅保存文件').trigger('click');
    expect(wrapper.get('fieldset').attributes('disabled')).toBeDefined();
    await button('仅保存文件').trigger('click'); expect(api.saveProjectEnv).toHaveBeenCalledTimes(1);
    save.resolve({ ok: true, version: 'b'.repeat(64) }); await flushPromises();
    await button('仅保存文件').trigger('click'); await flushPromises();
    expect(api.saveProjectEnv.mock.calls.at(-1)[1].expectedVersion).toBe('b'.repeat(64));
  });
  it('更换项目后旧保存完成不能重置新草稿或应用新项目', async () => {
    const save = deferred(); api.saveProjectEnv.mockReturnValueOnce(save.promise);
    await start(); await button('仅保存文件').trigger('click');
    await wrapper.setProps({ project: { id: 'new', projectName: '新项目' } }); await flushPromises();
    await wrapper.get('[aria-label="MODE 变量值"]').setValue('new-draft');
    save.resolve({ version: 'old' }); await flushPromises();
    expect(wrapper.get('[aria-label="MODE 变量值"]').element.value).toBe('new-draft');
    expect(wrapper.emitted('refresh')).toBeUndefined();
  });
  it('文件列表失败明确呈现，草稿阻止页面卸载且卸载后释放监听', async () => {
    api.getProjectEnvFiles.mockRejectedValue(new Error('列表断线'));
    await start(); expect(wrapper.text()).toContain('列表断线');
    await wrapper.get('[aria-label="MODE 变量值"]').setValue('mine');
    const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
    wrapper.unmount(); wrapper = null;
    const after = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(after); expect(after.defaultPrevented).toBe(false);
  });
  it('修改单个变量不重写其它变量的单引号与注释', async () => {
    const raw = "# preserved\nSECRET='literal$VALUE' # fixed\nMODE=before\n\n";
    api.getProjectEnv.mockResolvedValue(payload(raw));
    await start(); await wrapper.get('[aria-label="MODE 变量值"]').setValue('after');
    await button('仅保存文件').trigger('click'); await flushPromises();
    expect(api.saveProjectEnv.mock.calls[0][1].raw).toBe(raw.replace('MODE=before', 'MODE=after'));
  });
  it('多行值自动使用原始文本，切换表格不会丢行，保存仍可用', async () => {
    const raw = "SECRET='first\nsecond'\nMODE=before\n";
    api.getProjectEnv.mockResolvedValue(payload(raw));
    await start();
    expect(wrapper.get('textarea').element.value).toBe(raw);
    await button('键值表格').trigger('click');
    expect(wrapper.get('textarea').element.value).toBe(raw);
    expect(wrapper.text()).toContain('多行值');
    await button('仅保存文件').trigger('click'); await flushPromises();
    expect(api.saveProjectEnv.mock.calls[0][1].raw).toBe(raw);
  });
  it('非法原文阻止提交，只显示行号提示', async () => {
    await start(); await button('原始文本').trigger('click');
    await wrapper.get('textarea').setValue("SECRET='private-sentinel");
    await button('仅保存文件').trigger('click'); await flushPromises();
    expect(api.saveProjectEnv).not.toHaveBeenCalled();
    expect(wrapper.get('[role="alert"]').text()).toContain('引号未闭合');
    expect(wrapper.get('[role="alert"]').text()).not.toContain('private-sentinel');
  });

  for (const context of ['host', 'auth']) it(`${context} 切换后旧保存回执不能继续重建项目`, async () => {
    const save = deferred(); api.saveProjectEnv.mockReturnValueOnce(save.promise);
    await start();
    await button('保存并应用').trigger('click');
    await button('确认保存并重建').trigger('click');
    expect(api.saveProjectEnv).toHaveBeenCalledTimes(1);
    if (context === 'host') window.dispatchEvent(new Event('composeops:host-changed'));
    else advanceAuthEpoch();
    save.resolve({ version: 'old-result' }); await flushPromises();
    expect(wrapper.emitted('apply')).toBeUndefined();
    expect(wrapper.emitted('refresh')).toBeUndefined();
    expect(api.getProjectEnvBackups).toHaveBeenCalledTimes(1);
  });

  it('节点切换后保留可复制草稿并禁止向原项目继续保存', async () => {
    await start(); await wrapper.get('[aria-label="MODE 变量值"]').setValue('retained-draft');
    window.dispatchEvent(new Event('composeops:host-changed')); await flushPromises();
    expect(wrapper.get('[aria-label="MODE 变量值"]').element.value).toBe('retained-draft');
    expect(wrapper.text()).toContain('节点已切换');
    expect(button('复制当前草稿')).toBeDefined();
    expect(button('仅保存文件').attributes('disabled')).toBeDefined();
    await button('仅保存文件').trigger('click'); expect(api.saveProjectEnv).not.toHaveBeenCalled();
  });

  it('节点切换后迟到读取不能重新启用编辑，身份变化会清空草稿', async () => {
    const read = deferred(); api.getProjectEnv.mockReturnValueOnce(read.promise);
    await start(); window.dispatchEvent(new Event('composeops:host-changed'));
    read.resolve(payload('PRIVATE_TOKEN=synthetic-private-value\n')); await flushPromises();
    expect(wrapper.find('[aria-label="PRIVATE_TOKEN 变量值"]').exists()).toBe(false);
    expect(button('仅保存文件').attributes('disabled')).toBeDefined();
    expect(api.getProjectEnvBackups).not.toHaveBeenCalled();
    wrapper.unmount(); wrapper = null;
    await start(); await wrapper.get('[aria-label="MODE 变量值"]').setValue('private-draft');
    advanceAuthEpoch(); await flushPromises();
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(wrapper.find('[aria-label="MODE 变量值"]').exists()).toBe(false);
  });

  it('保存期间离开再返回仍保留草稿，迟到回执不触发应用，重新读取前禁止重试', async () => {
    const save = deferred(); api.saveProjectEnv.mockReturnValueOnce(save.promise);
    const shown = ref(true), applied = vi.fn();
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, () => shown.value
      ? h(ProjectEnvModal, { project: { id: 'p', projectName: '项目' }, onApply: applied }) : h('div')) }), {
      global: { stubs: { BaseModal: { props: ['show'], template: '<div v-if="show"><slot name="header-actions"/><slot/></div>' }, ConfirmDialog: true } },
    });
    await flushPromises(); await wrapper.get('[aria-label="MODE 变量值"]').setValue('retained-draft');
    await button('保存并应用').trigger('click'); await button('确认保存并重建').trigger('click');
    shown.value = false; await flushPromises(); shown.value = true; await flushPromises();
    save.resolve({ version: 'late-result' }); await flushPromises();
    expect(applied).not.toHaveBeenCalled();
    expect(wrapper.get('[aria-label="MODE 变量值"]').element.value).toBe('retained-draft');
    expect(wrapper.text()).toContain('尚未确认');
    expect(button('仅保存文件').attributes('disabled')).toBeDefined();
    expect(button('复制当前草稿')).toBeDefined();
  });

});

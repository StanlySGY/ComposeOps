import { afterEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import Panel from '../src/components/resources/HostHousekeepingPanel.vue';
import { setLocale } from '../src/i18n/index.js';
import { collectHousekeeping } from '../../scripts/service-host/housekeeping.mjs';
let wrapper;
afterEach(async () => { wrapper?.unmount(); vi.unstubAllGlobals(); await setLocale('zh-CN'); });
const report = () => ({
  collectedAt: Date.now(),
  snap: { status: 'ready', count: 1, bytes: 4096, rows: [{ name: 'code', revision: '281', allocatedBytes: 4096 }] },
  snapCache: { status: 'permission_denied', count: null, bytes: null },
  apt: { status: 'permission_denied', count: null, bytes: null },
  journal: { status: 'partial', knownBytes: 8192, bytes: null },
  deletedLoops: { complete: false, rows: [{ device: '/dev/loop9', backingFile: '/var/lib/snapd/snaps/core26_750.snap' }] },
  commands: [{ id: 'snap-disabled', title: '清理已核对的旧 Snap 修订', consequence: '保留当前版本，旧修订不可直接回退。', script: 'sudo snap remove code --revision=281' }],
  measurementNote: '文件块占用不是可释放承诺', protectedNote: '数据库和业务卷保留',
});
it('shows unknown permissions, partial coverage, retained loops and manual consequences without promising reclaimed bytes', async () => {
  wrapper = mount(Panel, { props: { report: report() } });
  expect(wrapper.text()).toContain('权限不足'); expect(wrapper.text()).toContain('Snap 共享缓存'); expect(wrapper.text()).toContain('不提供删除命令'); expect(wrapper.text()).toContain('部分统计');
  expect(wrapper.text()).toContain('文件已删除，设备仍在引用'); expect(wrapper.text()).toContain('/dev/loop9');
  expect(wrapper.text()).toContain('仅完成部分检查'); expect(wrapper.text()).toContain('其他进程打开的已删除文件');
  expect(wrapper.text()).toContain('需要管理员权限'); expect(wrapper.text()).toContain('保留当前版本');
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['复制命令']);
});
it('copies an exact reviewed command and never executes it', async () => {
  const writeText = vi.fn().mockResolvedValue(); vi.stubGlobal('navigator', { clipboard: { writeText } });
  wrapper = mount(Panel, { props: { report: report() } });
  await wrapper.get('button').trigger('click'); await flushPromises();
  expect(writeText).toHaveBeenCalledExactlyOnceWith('sudo snap remove code --revision=281');
  expect(wrapper.get('button').text()).toBe('已复制');
});
it('a replaced scan discards late clipboard state and unavailable clipboard gives a manual fallback', async () => {
  let resolve;
  const writeText = vi.fn(() => new Promise(done => { resolve = done; }));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const initial = report(); initial.commands.push({ ...initial.commands[0], id: 'second-command' });
  wrapper = mount(Panel, { props: { report: initial } });
  await wrapper.get('button').trigger('click');
  expect(wrapper.findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true);
  await wrapper.setProps({ report: report() }); resolve(); await flushPromises();
  expect(wrapper.get('button').text()).toBe('复制命令');
  vi.stubGlobal('navigator', {});
  await wrapper.get('button').trigger('click'); await flushPromises();
  expect(wrapper.get('[role="alert"]').text()).toContain('手动复制');
});

it('loading and shared cache evidence do not imply an empty host or a reclaimable cache', async () => {
  wrapper = mount(Panel, { props: { loading: true } });
  expect(wrapper.text()).toContain('正在读取宿主缓存'); expect(wrapper.text()).not.toContain('尚未接入');
  await wrapper.setProps({ loading: false, report: { ...report(), snapCache: { status: 'ready', bytes: 8192, count: 2, hardlinkedBytes: 4096 } } });
  expect(wrapper.text()).toContain('不能直接计作可释放量');
  expect(wrapper.text()).toContain('不提供删除命令');
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['复制命令']);
});
it('unavailable connector and an empty verified inventory stay distinct', async () => {
  wrapper = mount(Panel);
  expect(wrapper.text()).toContain('尚未接入或暂不可用'); expect(wrapper.findAll('button')).toHaveLength(0);
  await wrapper.setProps({ report: { ...report(), snap: { status: 'ready', count: 0, bytes: 0, rows: [] }, commands: [] } });
  expect(wrapper.text()).not.toContain('尚未接入或暂不可用');
  expect(wrapper.find('.housekeeping-metrics article').text()).toContain('0 B');
});

it('English mode translates real host command explanations while preserving executable scripts', async () => {
  const realReport = await collectHousekeeping({
    scanDirectory: async () => ({ complete: false, bytes: 8192 }),
    snap: async () => ({ status: 'ready', count: 1, bytes: 4096, inventoryComplete: true, rows: [{ name: 'fixture', revision: '1', disabled: true, allocatedBytes: 4096 }] }),
    snapCache: async () => ({ status: 'permission_denied', complete: false, bytes: null }),
    apt: async () => ({ status: 'ready', count: 1, bytes: 4096, complete: true }),
    loops: async () => ({ complete: false, rows: [{ device: '/dev/loop1', backingFile: '/fixture.snap' }] }),
  });
  await setLocale('en');
  wrapper = mount(Panel, { props: { report: realReport } });
  for (const node of wrapper.findAll('h3,p,strong,span,small,summary,button')) expect(node.text()).not.toMatch(/[\u3400-\u9fff]/);
  expect(wrapper.findAll('code').map(node => node.text())).toEqual(realReport.commands.map(command => command.script));
});

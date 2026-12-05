import { afterEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import Panel from '../src/components/resources/HostHousekeepingPanel.vue';
let wrapper;
afterEach(() => { wrapper?.unmount(); vi.unstubAllGlobals(); });
const report = () => ({
  collectedAt: Date.now(),
  snap: { status: 'ready', count: 1, bytes: 4096, rows: [{ name: 'code', revision: '281', allocatedBytes: 4096 }] },
  apt: { status: 'permission_denied', count: null, bytes: null },
  journal: { status: 'partial', knownBytes: 8192, bytes: null },
  deletedLoops: { complete: false, rows: [{ device: '/dev/loop9', backingFile: '/var/lib/snapd/snaps/core26_750.snap' }] },
  commands: [{ id: 'snap-disabled', title: '清理已核对的旧 Snap 修订', consequence: '保留当前版本，旧修订不可直接回退。', script: 'sudo snap remove code --revision=281' }],
  measurementNote: '文件块占用不是可释放承诺', protectedNote: '数据库和业务卷保留',
});
it('shows unknown permissions, partial coverage, retained loops and manual consequences without promising reclaimed bytes', async () => {
  wrapper = mount(Panel, { props: { report: report() } });
  expect(wrapper.text()).toContain('权限不足'); expect(wrapper.text()).toContain('部分统计');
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
  wrapper = mount(Panel, { props: { report: report() } });
  await wrapper.get('button').trigger('click');
  await wrapper.setProps({ report: report() }); resolve(); await flushPromises();
  expect(wrapper.get('button').text()).toBe('复制命令');
  vi.stubGlobal('navigator', {});
  await wrapper.get('button').trigger('click'); await flushPromises();
  expect(wrapper.get('[role="alert"]').text()).toContain('手动复制');
});
it('unavailable connector and an empty verified inventory stay distinct', async () => {
  wrapper = mount(Panel);
  expect(wrapper.text()).toContain('尚未接入或暂不可用'); expect(wrapper.findAll('button')).toHaveLength(0);
  await wrapper.setProps({ report: { ...report(), snap: { status: 'ready', count: 0, bytes: 0, rows: [] }, commands: [] } });
  expect(wrapper.text()).not.toContain('尚未接入或暂不可用');
  expect(wrapper.find('.housekeeping-metrics article').text()).toContain('0 B');
});

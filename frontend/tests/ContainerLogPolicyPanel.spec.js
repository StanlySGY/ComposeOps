import { afterEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { parse } from 'yaml';
const { copyText } = vi.hoisted(() => ({ copyText: vi.fn() }));
vi.mock('../src/lib/clipboard.js', () => ({ copyText }));
import Panel from '../src/components/resources/ContainerLogPolicyPanel.vue';
import { setLocale } from '../src/i18n/index.js';
let wrapper;
afterEach(async () => { wrapper?.unmount(); vi.resetAllMocks(); await setLocale('zh-CN', { persist: false }); });
const report = () => ({
  status: 'partial', complete: false, engineId: 'engine', collectedAt: Date.now(), inspectedCount: 4, listedCount: 8, omittedCount: 3,
  rows: [
    { containerId: 'a', name: 'growing', driver: 'json-file', state: 'unbounded', reason: 'rotation_missing', containerState: 'exited' },
    { containerId: 'b', name: 'bounded', driver: 'local', state: 'rotating', maxSize: '20m', maxFiles: 5, sizeDefault: true, filesDefault: true },
    { containerId: 'c', name: 'outside', driver: 'journald', state: 'external', reason: 'separate_retention' },
    { containerId: 'd', name: 'silent', driver: 'none', state: 'disabled', reason: 'logging_disabled' },
    { containerId: 'e', name: 'unknown', driver: 'unknown', state: 'unknown', reason: 'inspect_failed' },
  ],
});
it('shows all states, stopped containers and partial coverage without claiming a disk quota', async () => {
  wrapper = mount(Panel, { props: { report: report() } });
  expect(wrapper.findAll('.policy-row')).toHaveLength(5);
  expect(wrapper.text()).toContain('已读取配置 4 / 8 个容器；未纳入 3 个');
  expect(wrapper.text()).toContain('本次检查不完整');
  expect(wrapper.text()).toContain('exited');
  expect(wrapper.text()).toContain('轮转阈值 20m · 保留 5 个文件');
  expect(wrapper.text()).toContain('含驱动默认值');
  expect(wrapper.text()).toContain('保留策略由日志驱动、接收端及本地缓存决定，尚未验证');
  expect(wrapper.text()).toContain('配置不代表实际占用或可释放空间');
  await wrapper.get('select').setValue('unbounded');
  expect(wrapper.findAll('.policy-row')).toHaveLength(1);
  expect(wrapper.get('.policy-row').text()).toContain('growing');
  await wrapper.get('select').setValue('unknown');
  expect(wrapper.get('.policy-row').text()).toContain('容器配置读取失败');
});
it('failed reports never render leftover rows or a successful zero count', () => {
  wrapper = mount(Panel, { props: { report: { ...report(), status: 'failed', reason: 'engine_changed' } } });
  expect(wrapper.text()).toContain('扫描期间 Docker Engine 已变化');
  expect(wrapper.findAll('.policy-row')).toHaveLength(0);
  expect(wrapper.find('.policy-counts').exists()).toBe(false);
  expect(wrapper.text()).not.toContain('本次清单没有容器');
});
it('loading, unavailable and verified empty inventory are distinct', async () => {
  wrapper = mount(Panel, { props: { loading: true } });
  expect(wrapper.text()).toContain('正在检查容器日志配置');
  await wrapper.setProps({ loading: false });
  expect(wrapper.text()).toContain('日志配置检查暂不可用');
  await wrapper.setProps({ report: { ...report(), status: 'ready', complete: true, rows: [], listedCount: 0, inspectedCount: 0, omittedCount: 0 } });
  expect(wrapper.text()).toContain('本次清单没有容器');
  expect(wrapper.text()).not.toContain('本次检查不完整');
});
it('copy provides a mergeable YAML fragment and preserves recreation and retention instructions', async () => {
  wrapper = mount(Panel, { props: { report: report() } });
  await wrapper.get('button').trigger('click'); await flushPromises();
  const fragment = parse(copyText.mock.calls[0][0]);
  expect(fragment).toEqual({ logging: { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } } });
  expect(wrapper.get('button').text()).toBe('已复制');
  expect(wrapper.text()).toContain('合并到目标 Compose 服务');
  expect(wrapper.text()).toContain('重建对应容器');
  expect(wrapper.text()).toContain('不要直接删除或截断 Docker 管理的日志文件');
});
it('late clipboard completion cannot overwrite feedback in a new report', async () => {
  let finish;
  copyText.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  wrapper = mount(Panel, { props: { report: report() } });
  await wrapper.get('select').setValue('unknown');
  await wrapper.get('button').trigger('click');
  await wrapper.setProps({ report: report() });
  finish(); await flushPromises();
  expect(wrapper.get('select').element.value).toBe('all');
  expect(wrapper.get('button').text()).toBe('复制配置示例');
  copyText.mockRejectedValueOnce(Error('denied'));
  await wrapper.get('button').trigger('click'); await flushPromises();
  expect(wrapper.get('[role=alert]').text()).toContain('复制失败');
});
it('localizes the new view in English', async () => {
  await setLocale('en', { persist: false });
  wrapper = mount(Panel, { props: { report: report() } });
  expect(wrapper.text()).toContain('Container log growth risk');
  expect(wrapper.text()).not.toMatch(/[\u3400-\u9fff]/);
});

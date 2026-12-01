import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';

const { api } = vi.hoisted(() => ({ api: Object.fromEntries(['getEvents', 'getEventStats', 'updateEvent', 'pruneEvents'].map(name => [name, vi.fn()])) }));
vi.mock('../src/api/client.js', () => ({ api }));
vi.mock('../src/stores/toast.js', () => ({ useToastStore: () => ({ success: vi.fn(), error: vi.fn() }) }));
import EventCenterView from '../src/views/EventCenterView.vue';
import ConfirmDialog from '../src/components/common/ConfirmDialog.vue';
let wrapper;
let router;
beforeEach(() => {
  vi.clearAllMocks();
  api.getEvents.mockResolvedValue({ events: [{ id: 1, title: '缓存连接失败', status: 'open', eventType: 'alert', severity: 'warning', source: 'monitor', detail: '错误详情。'.repeat(80), createdAt: '2026-11-08T12:00:00Z' }] });
  api.getEventStats.mockResolvedValue({ stats: { total: 1, open: 1 } });
});
afterEach(() => wrapper?.unmount());
async function start(query = {}) {
  router = createRouter({ history: createMemoryHistory(), routes: [{ name: 'events', path: '/events', component: EventCenterView }, { path: '/:pathMatch(.*)*', component: { template: '<main />' } }] });
  await router.push({ path: '/events', query });
  wrapper = mount(EventCenterView, { global: { renderStubDefaultSlot: true, plugins: [router, createPinia()], stubs: { ConfirmDialog: true, EventTimeline: true, StateHistoryPanel: true, OperationsView: true, SceneIllustration: true } } });
  await flushPromises();
}

it('归档确认在请求期间保持忙碌，失败后原地重试而不关闭', async () => {
  let rejectPrune;
  api.pruneEvents.mockReturnValueOnce(new Promise((resolve, reject) => { rejectPrune = reject; }));
  await start();
  await wrapper.findAll('button').find(button => button.text() === '归档历史').trigger('click');
  const dialog = wrapper.findComponent(ConfirmDialog);
  dialog.vm.$emit('confirm');
  dialog.vm.$emit('confirm');
  await flushPromises();
  expect(api.pruneEvents).toHaveBeenCalledTimes(1);
  expect(dialog.props('show')).toBe(true);
  expect(dialog.props('busy')).toBe(true);
  rejectPrune(new Error('归档失败，请重试'));
  await flushPromises();
  expect(dialog.props('show')).toBe(true);
  expect(dialog.props('busy')).toBe(false);
  expect(wrapper.text()).toContain('归档失败，请重试');
});

it('全库搜索支持深链、去抖请求和清除，不局限于当前页', async () => {
  const event={id:1,title:'缓存连接失败',status:'open',eventType:'alert',source:'monitor'};
  api.getEvents.mockImplementation(async params=>({events:params.query==='不匹配'?[]:[event],total:params.query==='不匹配'?0:1}));
  await start({q:'不匹配'});
  expect(wrapper.findAll('.event-row')).toHaveLength(0);
  expect(api.getEvents).toHaveBeenLastCalledWith(expect.objectContaining({query:'不匹配',limit:50,view:'active'}),true);
  const count=api.getEvents.mock.calls.length;
  await wrapper.get('input[aria-label="搜索当前事件记录"]').setValue('缓存');await flushPromises();
  expect(router.currentRoute.value.query.q).toBe('缓存');
  expect(api.getEvents).toHaveBeenCalledTimes(count);
  await new Promise(resolve=>setTimeout(resolve,300));await flushPromises();
  expect(wrapper.findAll('.event-row')).toHaveLength(1);
  expect(api.getEvents).toHaveBeenCalledTimes(count+1);
});

it('长详情有显式展开与收起，不把全部日志直接铺满列表', async () => {
  await start();
  const toggle = wrapper.get('button[aria-controls="event-detail-1"]');
  expect(toggle.attributes('aria-expanded')).toBe('false');
  await toggle.trigger('click');
  expect(toggle.attributes('aria-expanded')).toBe('true');
  expect(toggle.text()).toContain('收起');
});

it('故障类型显示本地化标签，恢复时间和原始标题可追溯', async () => {
  api.getEvents.mockResolvedValue({ events: [{ id: 2, title: 'customer incident label', status: 'resolved', eventType: 'incident', source: 'sre', resolution: 'verified_incident_recovery', resolvedAt: '2026-12-01T12:00:00Z' }], total: 1 });
  await start({ scope: 'history' });
  const row = wrapper.get('.event-row');
  expect(row.get('.count-badge').text()).toBe('故障事件');
  expect(row.get('.event-title').text()).toBe('customer incident label');
  expect(row.text()).toContain('已观察到恢复');
  expect(row.text()).not.toContain('人工标记解决');
});

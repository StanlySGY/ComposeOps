import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, ref, nextTick } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';

const api = vi.hoisted(() => ({ getIncidents: vi.fn(), getIncident: vi.fn(), diagnoseIncident: vi.fn(), proposeIncidentRestart: vi.fn(), approveOpsEffect: vi.fn(), cancelOpsEffect: vi.fn(), closeIncident: vi.fn() }));
vi.mock('../src/api/client.js', () => ({ api }));
const { default: View } = await import('../src/views/OnCallView.vue');
const { default: Summary } = await import('../src/components/OnCallSummary.vue');
let wrapper, router, incident, detail;
beforeEach(async () => {
  vi.useFakeTimers(); vi.resetAllMocks();
  incident = { id: 'incident-1', ticketId: 'incident-1', projectId: 'p-1', hostId: 'remote-a', projectName: 'web', serviceName: 'web', resourceId: 'a'.repeat(64),
    title: 'web 健康检查失败', status: 'awaiting_approval', openedAt: new Date().toISOString(), observedAt: new Date().toISOString(),
    latest: { state: 'running', health: 'unhealthy', fault: '健康检查失败' }, healthyCount: 0, verification: { scope: 'container_healthcheck' }, effectId: 'effect-1' };
  detail = { incident, effects: [{ id: 'effect-1', ticketId: incident.id, status: 'awaiting_approval' }], evidence: [{ id: 1, summary: '首次观测', observedAt: incident.openedAt, data: { state: 'unhealthy' } }] };
  api.getIncidents.mockImplementation(async () => ({ incidents: [incident], observer: { running: true, last: { checkedAt: new Date().toISOString() }, aiConfigured: true }, worker: { enabled: true } }));
  api.getIncident.mockImplementation(async () => structuredClone(detail));
  api.approveOpsEffect.mockResolvedValue({ effect: { id: 'effect-1', ticketId: incident.id, status: 'queued' } }); api.cancelOpsEffect.mockResolvedValue({ effect: { id: 'effect-1', ticketId: incident.id, status: 'cancelled' } });
  router = createRouter({ history: createMemoryHistory(), routes: ['/oncall', '/tickets', '/logs', '/agent', '/settings'].map(path => ({ path, component: { template: '<div />' } })) });
  await router.push('/oncall?incident=incident-1'); await router.isReady();
});
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.useRealTimers(); document.body.innerHTML = ''; });
async function render(component = View) { wrapper = mount(component, { global: { plugins: [router] }, attachTo: document.body }); await flushPromises(); }
const button = text => wrapper.findAll('button').find(item => item.text().includes(text));
const cachedHost = shown => defineComponent({ components: { OnCallPage: View }, setup: () => ({ shown }), template: '<KeepAlive><OnCallPage v-if="shown" /></KeepAlive>' });

it('展示证据与验证范围，目标链接保留节点与容器', async () => {
  await render();
  expect(wrapper.text()).toContain('待审批'); expect(wrapper.text()).toContain('首次观测');
  expect(wrapper.text()).toContain('Docker HEALTHCHECK');
  const links = wrapper.findAll('a').map(item => item.attributes('href'));
  expect(links.some(link => link.includes('hostId=remote-a') && link.includes('containerId='))).toBe(true);
  expect(links.some(link => link.includes('ticket=incident-1'))).toBe(true);
});

it('批准前显示固定目标，只有确认才提交，等待期间禁止重复提交', async () => {
  await render(); await button('审阅并批准').trigger('click'); await flushPromises();
  expect(api.approveOpsEffect).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('仅重启此容器一次');
  let finish;
  api.approveOpsEffect.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const confirm = [...document.body.querySelectorAll('button')].find(item => item.textContent.includes('批准并入队'));
  confirm.click(); await nextTick();
  expect(api.approveOpsEffect).toHaveBeenCalledWith('incident-1', 'effect-1');
  expect(confirm.disabled).toBe(true);
  finish({ effect: { id: 'effect-1', ticketId: incident.id, status: 'queued' } }); await flushPromises();
  expect(wrapper.text()).toContain('等待执行和独立验收');
});

it('执行成功仍展示验证中，未知结果提供人工核对', async () => {
  incident.status = 'verifying'; detail.effects[0].status = 'succeeded';
  await render();
  expect(wrapper.text()).toContain('处置完成，等待健康验收');
  expect(wrapper.text()).toContain('0 / 3 次连续健康观测');
  detail.effects[0].status = 'outcome_unknown'; incident.status = 'needs_attention';
  await button('刷新').trigger('click'); await flushPromises();
  expect(wrapper.text()).toContain('执行结果未知，需要核对');
  expect(wrapper.text()).toContain('查看原因与核对结果');
  detail.effects[0].status = 'succeeded'; incident.status = 'resolved'; incident.resolvedAt = new Date().toISOString();
  await button('刷新').trigger('click'); await flushPromises();
  expect(wrapper.text()).toContain('处置完成，健康验收已通过');
  expect(wrapper.text()).not.toContain('处置完成，等待健康验收');
});

it('列表失败保留证据并显示重试，切换事件不显示旧详情', async () => {
  await render(); api.getIncidents.mockRejectedValueOnce(new Error('network offline'));
  await button('刷新').trigger('click'); await flushPromises();
  expect(wrapper.text()).toContain('network offline'); expect(wrapper.text()).toContain('首次观测');
  api.getIncident.mockImplementationOnce(() => new Promise(() => {}));
  await router.push('/oncall?incident=incident-2'); await flushPromises();
  expect(wrapper.text()).not.toContain('首次观测');
});

it('失活释放轮询和请求，重新激活仅恢复一份轮询', async () => {
  const shown = ref(true);
  const Host = cachedHost(shown);
  await render(Host);
  expect(api.getIncidents).toHaveBeenCalledTimes(1);
  const signal = api.getIncidents.mock.calls[0][1];
  shown.value = false; await nextTick();
  expect(signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(45000); expect(api.getIncidents).toHaveBeenCalledTimes(1);
  shown.value = true; await nextTick(); await flushPromises(); expect(api.getIncidents).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(15000); await flushPromises(); expect(api.getIncidents).toHaveBeenCalledTimes(3);
  wrapper.unmount(); wrapper = null;
  await vi.advanceTimersByTimeAsync(30000); expect(api.getIncidents).toHaveBeenCalledTimes(3);
});

it('总览提供待审批故障入口，读取失败不显示环境健康', async () => {
  await render(Summary); expect(wrapper.text()).toContain('1 项等待审批');
  api.getIncidents.mockRejectedValueOnce(new Error('offline'));
  await vi.advanceTimersByTimeAsync(15000); await flushPromises();
  expect(wrapper.text()).toContain('值守数据暂不可用');
});
it('断网后的旧观测过期，不再显示值守运行中；缺容器事件链接使用应用上下文', async () => {
  incident.resourceId = 'application:profile-1'; detail.effects = []; incident.effectId = null;
  await render(); expect(wrapper.text()).toContain('只读值守运行中');
  const links = wrapper.findAll('a').map(item => item.attributes('href'));
  expect(links.filter(link => link.startsWith('/logs') || link.startsWith('/agent')).every(link => !link.includes('containerId='))).toBe(true);
  api.getIncidents.mockRejectedValue(new Error('offline'));
  await vi.advanceTimersByTimeAsync(75000); await flushPromises();
  expect(wrapper.text()).toContain('值守状态待确认'); expect(wrapper.text()).not.toContain('只读值守运行中');
});

it('刷新失败保留快照但禁止按旧证据审批，显式重读成功后恢复', async () => {
  await render(); api.getIncident.mockRejectedValueOnce(new Error('详情不可用'));
  await button('刷新').trigger('click'); await flushPromises();
  expect(wrapper.text()).toContain('上次读取快照'); expect(button('审阅并批准').attributes('disabled')).toBeDefined();
  await button('刷新').trigger('click'); await flushPromises(); expect(button('审阅并批准').attributes('disabled')).toBeUndefined();
});
it('响应丢失后禁止重提，轮询不能解除待核对状态', async () => {
  await render(); api.cancelOpsEffect.mockRejectedValueOnce(new Error('响应中断'));
  await button('取消处置').trigger('click'); await flushPromises();
  expect(wrapper.text()).toContain('操作结果未确认'); expect(button('取消处置').attributes('disabled')).toBeDefined();
  await vi.advanceTimersByTimeAsync(15000); await flushPromises(); expect(button('取消处置').attributes('disabled')).toBeDefined();
  await button('核对最新状态').trigger('click'); await flushPromises(); expect(button('取消处置').attributes('disabled')).toBeUndefined();
  expect(api.cancelOpsEffect).toHaveBeenCalledTimes(1);
});
it('成功回执后刷新失败不能误报写入失败，旧状态保持禁用', async () => {
  await render(); api.getIncident.mockRejectedValueOnce(new Error('刷新不可用'));
  await button('取消处置').trigger('click'); await flushPromises();
  expect(wrapper.text()).toContain('处置已取消'); expect(wrapper.text()).not.toContain('操作结果未确认'); expect(button('取消处置').attributes('disabled')).toBeDefined();
});
it('畸形写入回执不能显示成功并阻止重复提交', async () => {
  await render(); api.cancelOpsEffect.mockResolvedValueOnce({}); await button('取消处置').trigger('click'); await flushPromises();
  expect(wrapper.text()).toContain('操作结果未确认'); expect(wrapper.text()).not.toContain('处置已取消。'); expect(button('取消处置').attributes('disabled')).toBeDefined();
});
it('轮询检测处置目标变化后关闭旧审批，必须重新审阅', async () => {
  await render(); await button('审阅并批准').trigger('click'); await flushPromises();
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  detail.effects[0].target = { resourceId: 'different' }; await vi.advanceTimersByTimeAsync(15000); await flushPromises();
  expect(document.body.querySelector('[role="dialog"]')).toBeNull(); expect(wrapper.text()).toContain('重新审阅'); expect(api.approveOpsEffect).not.toHaveBeenCalled();
});
it('会话切换立即清除详情和审批，旧会话成功不得显示', async () => {
  await render(); let finish; api.cancelOpsEffect.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await button('取消处置').trigger('click');
  api.getIncident.mockReturnValue(new Promise(() => {})); api.getIncidents.mockReturnValue(new Promise(() => {}));
  advanceAuthEpoch(); await nextTick(); expect(wrapper.text()).not.toContain('首次观测');
  finish({ effect: { id: 'effect-1', ticketId: incident.id, status: 'cancelled' } }); await flushPromises(); expect(wrapper.text()).not.toContain('处置已取消。');
});
it('缓存页面失活清除草稿，未完成写入在重新激活后仍禁止重提', async () => {
  const shown = ref(true), Host = cachedHost(shown);
  await render(Host); let finish; api.cancelOpsEffect.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await button('取消处置').trigger('click'); shown.value = false; await nextTick(); shown.value = true; await nextTick(); await flushPromises();
  expect(button('取消处置').attributes('disabled')).toBeDefined(); finish({ effect: { id: 'effect-1', ticketId: incident.id, status: 'cancelled' } }); await flushPromises();
  expect(wrapper.text()).not.toContain('处置已取消。');
});
it('错误事件详情不会覆盖选中事件，页面保留缺口', async () => {
  await render(); api.getIncident.mockResolvedValueOnce({ ...detail, incident: { ...incident, id: 'other' } });
  await button('刷新').trigger('click'); await flushPromises(); expect(wrapper.text()).toContain('故障详情不完整或目标不一致'); expect(button('审阅并批准').attributes('disabled')).toBeDefined();
});
it('写入期间通过路由切换事件，迟到回执不会归到新事件', async () => {
  await render(); let finish; api.cancelOpsEffect.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await button('取消处置').trigger('click'); api.getIncident.mockReturnValue(new Promise(() => {}));
  await router.push('/oncall?incident=incident-2'); await flushPromises(); expect(wrapper.text()).not.toContain('首次观测');
  finish({ effect: { id: 'effect-1', ticketId: incident.id, status: 'cancelled' } }); await flushPromises(); expect(wrapper.text()).not.toContain('处置已取消。');
});
it('本轮存在观测失败时不能宣称值守状态正常', async () => {
  api.getIncidents.mockResolvedValue({ incidents: [incident], observer: { running: true, last: { checkedAt: new Date().toISOString(), failures: 1 } } });
  await render(); expect(wrapper.text()).toContain('值守状态待确认'); expect(wrapper.text()).not.toContain('只读值守运行中');
});

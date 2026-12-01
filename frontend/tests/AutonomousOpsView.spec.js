import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';

const api = vi.hoisted(() => ({
  getAgentTasks: vi.fn(),
  getWorkflowInstances: vi.fn(),
  getEvents: vi.fn(),
  getEventStats: vi.fn(),
  getTaskReviews: vi.fn(),
  getTaskReviewContext: vi.fn(),
  reviewUnknownTask: vi.fn(),
  getOperations: vi.fn(),
  listJobs: vi.fn(),
  getAgentExecutions: vi.fn(),
  getAgentAuditEvents: vi.fn(),
  getWorkflowInstance: vi.fn(),
  getAgentTask: vi.fn(),
  getJob: vi.fn(),
  updateEvent: vi.fn(),
  approveWorkflowInstance: vi.fn(),
  cancelWorkflowInstance: vi.fn(),
  stopAgentTask: vi.fn(),
}));
vi.mock('../src/api/client.js', () => ({ api }));

const { default: AutonomousOpsView } = await import('../src/views/AutonomousOpsView.vue');
const { default: ConfirmDialog } = await import('../src/components/common/ConfirmDialog.vue');

let wrapper;
let router;
const workflow = {
  id: 'wfi-1',
  name: '生产发布审批',
  status: 'waiting_approval',
  currentNode: 'approval',
  createdAt: '2026-11-04 10:00:00',
  context: { pendingApprovalIntent: { actionIntent: { action: 'restart', projectId: 'cf-1' } } },
  steps: [{ id: 1, nodeId: 'approval', nodeType: 'approval', status: 'waiting_approval', startedAt: '2026-11-04 10:00:00' }],
};

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-04T12:00:00Z'));
  api.getTaskReviews.mockResolvedValue({reviews:[]});
  api.getEventStats.mockResolvedValue({ stats: { active: 1 } });
  api.getAgentTasks.mockResolvedValue({ tasks: [{ id: 'task-1', label: '日志收集', taskType: 'logs', status: 'running', projectId: 'cf-1', startedAt: '2026-11-04T10:05:00Z', sessionId: 7 }] });
  api.getWorkflowInstances.mockResolvedValue({ instances: [workflow] });
  api.getEvents.mockResolvedValue({ events: [{ id: 1, eventType: 'workflow', source: 'workflow', title: '发布检查等待审批', detail: '实例 wfi-1', severity: 'warning', status: 'open', payload: { instanceId: 'wfi-1' }, createdAt: '2026-11-04 10:01:00' }] });
  api.getOperations.mockResolvedValue({ operations: [{ id: 9, projectId: 'cf-1', projectName: 'content-factory', action: 'compose.restart', status: 'success', detail: '健康检查通过', createdAt: '2026-11-04 10:02:00' }] });
  api.listJobs.mockResolvedValue({ jobs: [{ id: 'job-1', action: 'pull', status: 'success', total: 1, completed: 1, createdAt: '2026-11-04 09:00:00', finishedAt: '2026-11-04 09:01:00' }] });
  api.getAgentExecutions.mockResolvedValue({ plans: [
    { id: 'plan-1', session_id: 7, user_message: '检查 content-factory 服务', plan_json: '{"role":"validator"}', status: 'success', created_at: '2026-11-04 10:03:00', executed_at: '2026-11-04T10:04:00Z' },
  ], executions: [] });
  api.getAgentAuditEvents.mockResolvedValue({ events: [
    { id: 'audit-1', planId: 'plan-1', executionId: 'exec-1', eventType: 'approval_requested', toolName: 'compose.restart', decision: 'requested', createdAt: '2026-11-04 10:03:30' },
  ] });
  api.getWorkflowInstance.mockResolvedValue({ instance: workflow });
  api.getAgentTask.mockResolvedValue({ task: { id: 'task-1', status: 'running', output: 'collecting logs', outputBytes: 14 } });
  api.getJob.mockResolvedValue({ id: 'job-1', status: 'success', items: [{ id: 1, projectName: 'content-factory', status: 'success', output: 'pull completed' }] });
  api.updateEvent.mockResolvedValue({ event: { id: 1, status: 'resolved' } });
  api.approveWorkflowInstance.mockResolvedValue({ instance: { ...workflow, status: 'running' } });
  api.cancelWorkflowInstance.mockResolvedValue({ instance: { ...workflow, status: 'cancelled' } });
  api.stopAgentTask.mockResolvedValue({ stopped: true, killed: true });

  router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/', component: { template: '<main />' } },
    { path: '/agent', component: { template: '<main />' } },
    { path: '/agent/history', component: { template: '<main />' } },
  ] });
  await router.push('/');
  await router.isReady();
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.useRealTimers();
});

async function mountView() {
  wrapper = mount(AutonomousOpsView, { global: { plugins: [router] } });
  await flushPromises();
  return wrapper;
}

describe('AutonomousOpsView command center', () => {
  it('汇聚 Agent、后台任务、工作流和批量任务，并默认聚焦待审批记录', async () => {
    await mountView();
    expect(wrapper.text()).toContain('任务中心');
    expect(wrapper.text()).toContain('日志收集');
    expect(wrapper.text()).toContain('生产发布审批');
    expect(wrapper.text()).toContain('检查 content-factory 服务');
    expect(wrapper.text()).toContain('批量拉取镜像');
    expect(wrapper.text()).toContain('工作流审批意图');
    expect(api.getAgentExecutions).toHaveBeenCalledWith('', 250);
  });

  it('支持关键词搜索及结果待核对快捷入口', async () => {
    await mountView();
    const search = wrapper.get('input[aria-label="搜索任务"]');
    await search.setValue('content-factory');
    await flushPromises();
    expect(wrapper.text()).toContain('检查 content-factory 服务');
    expect(wrapper.text()).not.toContain('日志收集');
    const clear = wrapper.findAll('button').find((button) => button.text().includes('清除筛选'));
    expect(clear).toBeTruthy();
    await clear.trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.ops-record')).toHaveLength(4);

    await wrapper.get('button[role="tab"]').trigger('click');
    const reviewTab = wrapper.findAll('button[role="tab"]').find((button) => button.text().includes('结果待核对'));
    await reviewTab.trigger('click');
    expect(wrapper.text()).toContain('没有结果未知的任务');
  });

  it('运维视图标签支持方向键、Home 和 End，并同步选中状态与面板关系', async () => {
    await mountView();
    document.body.appendChild(wrapper.element);
    const taskTab = wrapper.get('button[data-tab="tasks"]');
    const tabs = wrapper.findAll('button[role="tab"]');
    expect(taskTab.attributes('aria-selected')).toBe('true');
    expect(taskTab.attributes('aria-controls')).toBe('ops-panel-tasks');

    taskTab.element.focus();
    await taskTab.trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    const approvalTab = wrapper.get('button[data-tab="approvals"]');
    expect(document.activeElement).toBe(approvalTab.element);
    expect(approvalTab.attributes('aria-selected')).toBe('true');
    expect(approvalTab.attributes('tabindex')).toBe('0');
    expect(wrapper.get('#ops-panel-approvals').attributes('aria-labelledby')).toBe('ops-tab-approvals');

    await approvalTab.trigger('keydown', { key: 'End' });
    await flushPromises();
    const timelineTab = wrapper.get('button[data-tab="timeline"]');
    expect(document.activeElement).toBe(timelineTab.element);
    expect(timelineTab.attributes('aria-selected')).toBe('true');

    await timelineTab.trigger('keydown', { key: 'Home' });
    await flushPromises();
    expect(document.activeElement).toBe(taskTab.element);
    expect(taskTab.attributes('aria-selected')).toBe('true');
    expect(tabs).toHaveLength(5);
  });

  it('快速切换任务详情时，较早返回的请求不能覆盖当前选中项', async () => {
    const workflowResolvers = [];
    api.getWorkflowInstance.mockImplementation(() => new Promise((resolve) => workflowResolvers.push(resolve)));
    await mountView();
    const workflowRow = wrapper.findAll('.ops-record').find((button) => button.text().includes('生产发布审批'));
    const agentRow = wrapper.findAll('.ops-record').find((button) => button.text().includes('日志收集'));
    await workflowRow.trigger('click');
    await agentRow.trigger('click');
    await flushPromises();
    expect(api.getAgentTask).toHaveBeenCalledWith('task-1');
    expect(wrapper.text()).toContain('collecting logs');

    workflowResolvers.forEach((resolve) => resolve({ instance: { ...workflow, name: '过期工作流详情' } }));
    await flushPromises();
    expect(wrapper.text()).not.toContain('过期工作流详情');
    expect(wrapper.text()).toContain('collecting logs');
  });

  it('在待审批列表中保留 Agent 审批来源并可定位回原会话', async () => {
    await mountView();
    const approvalTab = wrapper.findAll('button[role="tab"]').find((button) => button.text().includes('待你审批'));
    await approvalTab.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Agent 会话确认');
    const agentApproval = wrapper.findAll('.ops-record').find((button) => button.text().includes('compose.restart'));
    await agentApproval.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Agent 执行历史');
    const openSession = wrapper.findAll('button').find((button) => button.text().includes('打开原会话'));
    expect(openSession).toBeTruthy();
    const push = vi.spyOn(router, 'push');
    await openSession.trigger('click');
    expect(push).toHaveBeenCalledWith({ path: '/agent', query: { sessionId: '7' } });
  });

  it('工作流审批必须经过二次确认 UI，并使用原有审批 API', async () => {
    await mountView();
    const approve = wrapper.findAll('button').find((button) => button.text().includes('审批通过'));
    expect(approve).toBeTruthy();
    await approve.trigger('click');
    await flushPromises();
    const dialog = wrapper.findComponent(ConfirmDialog);
    expect(dialog.props('show')).toBe(true);
    expect(dialog.props('title')).toBe('确认通过工作流审批');
    dialog.vm.$emit('confirm');
    await flushPromises();
    expect(api.approveWorkflowInstance).toHaveBeenCalledWith('wfi-1', { approved: true });
  });

  it('事件处理仅更新事件状态，不会调用执行或部署端点', async () => {
    await mountView();
    const eventsTab = wrapper.findAll('button[role="tab"]').find((button) => button.text().includes('事件观察'));
    await eventsTab.trigger('click');
    await flushPromises();
    const eventRow = wrapper.findAll('.ops-record').find((button) => button.text().includes('发布检查等待审批'));
    await eventRow.trigger('click');
    await flushPromises();
    const resolved = wrapper.findAll('button').find((button) => button.text().includes('标记解决'));
    await resolved.trigger('click');
    await flushPromises();
    expect(api.updateEvent).toHaveBeenCalledWith(1, { status: 'resolved' });
    expect(api.approveWorkflowInstance).not.toHaveBeenCalled();
    expect(api.cancelWorkflowInstance).not.toHaveBeenCalled();
    expect(api.stopAgentTask).not.toHaveBeenCalled();
  });
});

it('manual review requires evidence, preserves unknown state and releases busy after refresh', async () => {
  api.getAgentTasks.mockResolvedValue({tasks:[{id:'unknown',label:'需要人工核查',status:'outcome_unknown'}]});
  api.getTaskReviewContext.mockResolvedValue({status:'outcome_unknown',fingerprint:'a'.repeat(64)});
  api.reviewUnknownTask.mockResolvedValue({review:{reason:'已核对隔离服务实际状态',actor:'test',reviewedAt:'2026-11-04'}});
  await mountView();
  await wrapper.findAll('.ops-record').find(x=>x.text().includes('需要人工核查')).trigger('click');await flushPromises();
  await wrapper.findAll('button').find(x=>x.text()==='登记人工核对依据').trigger('click');await flushPromises();
  const dialog=wrapper.findAllComponents(ConfirmDialog).find(x=>x.props('title')==='登记人工核对依据');
  dialog.vm.$emit('confirm');await flushPromises();expect(api.reviewUnknownTask).not.toHaveBeenCalled();
  wrapper.vm.reviewReason='已核对隔离服务实际状态';
  api.getTaskReviews.mockResolvedValue({reviews:[{taskKey:'agent-task:unknown',reason:'已核对隔离服务实际状态'}]});
  dialog.vm.$emit('confirm');await flushPromises();
  expect(api.reviewUnknownTask).toHaveBeenCalledWith('agent-task','unknown',expect.objectContaining({confirmation:'REVIEWED_NO_REPLAY',fingerprint:'a'.repeat(64)}));
  expect(wrapper.vm.reviewBusy).toBe(false);expect(wrapper.text()).toContain('已人工核对；保留原始未知结果');
  expect(api.stopAgentTask).not.toHaveBeenCalled();
});
it('late manual review lookup cannot reopen a dialog after account change', async () => {
  api.getAgentTasks.mockResolvedValue({tasks:[{id:'unknown',label:'需要人工核查',status:'outcome_unknown'}]});
  let resolve;api.getTaskReviewContext.mockReturnValue(new Promise(r=>{resolve=r;}));
  await mountView();await wrapper.findAll('.ops-record').find(x=>x.text().includes('需要人工核查')).trigger('click');await flushPromises();
  await wrapper.findAll('button').find(x=>x.text()==='登记人工核对依据').trigger('click');
  const {advanceAuthEpoch}=await import('../src/lib/auth-context.js');advanceAuthEpoch();resolve({fingerprint:'a'.repeat(64)});await flushPromises();
  expect(wrapper.vm.reviewTarget).toBeNull();expect(wrapper.vm.reviewBusy).toBe(false);
});

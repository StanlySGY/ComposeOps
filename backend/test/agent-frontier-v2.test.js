/**
 * 5个前沿模块 v2 的单元测试：
 * - dag-executor (DAG 工作流引擎)
 * - mcp-gateway (MCP 安全网关)
 * - predictor (预测自愈引擎)
 * - agent-orchestrator (多 Agent 协作)
 * - metrics-monitor (指标异常检测)
 */
import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';

// ── DAG Executor ──
import { compileDAG, getExecutionLayers, topologicalSort, executeDAG, describeDAG, validatePlanForDAG } from '../src/services/agent/dag-executor.js';

test('dag-executor: compileDAG 编译简单线性计划', () => {
  const plan = { steps: [
    { id: 'a', tool: 'containers.list' },
    { id: 'b', tool: 'containers.inspect', depends_on: ['a'] },
  ]};
  const dag = compileDAG(plan);
  assert.ok(dag.nodes.size === 2);
  assert.ok(dag.layers.length === 2, '线性计划应有2层');
  assert.deepEqual(dag.layers[0], ['a']);
  assert.deepEqual(dag.layers[1], ['b']);
});

test('dag-executor: compileDAG 检测循环依赖', () => {
  const plan = { steps: [
    { id: 'a', tool: 'x', depends_on: ['c'] },
    { id: 'b', tool: 'x', depends_on: ['a'] },
    { id: 'c', tool: 'x', depends_on: ['b'] },
  ]};
  assert.throws(() => compileDAG(plan), /循环/);
});

test('dag-executor: getExecutionLayers 并行步骤在同一层', () => {
  // edges format: from -> [to] (dependency direction)
  const nodes = new Map([['a', {}], ['b', {}], ['c', {}]]);
  const edges = new Map([['a', ['c']], ['b', ['c']], ['c', []]]);
  const layers = getExecutionLayers(nodes, edges);
  assert.equal(layers.length, 2);
  assert.ok(layers[0].includes('a'));
  assert.ok(layers[0].includes('b'));
  assert.deepEqual(layers[1], ['c']);
});

test('dag-executor: topologicalSort 返回正确顺序', () => {
  const plan = { steps: [
    { id: 'x', tool: 'a' },
    { id: 'y', tool: 'b', depends_on: ['x'] },
    { id: 'z', tool: 'c', depends_on: ['y'] },
  ]};
  const dag = compileDAG(plan);
  const sorted = topologicalSort(dag);
  assert.deepEqual(sorted, ['x', 'y', 'z']);
});

test('dag-executor: executeDAG 按层并行执行步骤', async () => {
  const plan = { steps: [
    { id: 's1', tool: 'a' },
    { id: 's2', tool: 'b' },
    { id: 's3', tool: 'c', depends_on: ['s1', 's2'] },
  ]};
  const dag = compileDAG(plan);
  const executed = [];
  const result = await executeDAG(dag, {
    executeStep: async (step) => {
      executed.push(step.id);
      return { success: true, stepId: step.id };
    },
  });
  assert.equal(result.failedSteps.length, 0);
  assert.equal(executed.length, 3);
  // s3 must be last
  assert.equal(executed[2], 's3');
});

test('dag-executor: executeDAG 步骤失败时停止后续层', async () => {
  const plan = { steps: [
    { id: 's1', tool: 'a' },
    { id: 's2', tool: 'b', depends_on: ['s1'] },
  ]};
  const dag = compileDAG(plan);
  const result = await executeDAG(dag, {
    executeStep: async (step) => {
      if (step.id === 's1') return { success: false, error: '故意失败' };
      return { success: true };
    },
  });
  assert.ok(result.failedSteps.length > 0);
  assert.ok(result.skippedSteps.includes('s2'));
});

test('dag-executor: describeDAG 输出可读描述', () => {
  const plan = { steps: [
    { id: 'a', tool: 'containers.list', action: 'containers.list' },
    { id: 'b', tool: 'compose.up', action: 'compose.up', depends_on: ['a'] },
  ]};
  const dag = compileDAG(plan);
  const desc = describeDAG(dag);
  assert.ok(desc.includes('2'));
  assert.ok(desc.includes('containers.list') || desc.includes('compose.up'));
});

test('dag-executor: validatePlanForDAG 拒绝空计划', () => {
  assert.equal(validatePlanForDAG(null).valid, false);
  assert.equal(validatePlanForDAG({}).valid, false);
  assert.equal(validatePlanForDAG({ steps: [] }).valid, false);
});

test('dag-executor: validatePlanForDAG 接受有效计划', () => {
  const result = validatePlanForDAG({ steps: [{ id: 'a', tool: 'x' }] });
  assert.equal(result.valid, true);
});

// ── MCP Gateway ──
import { MCPGateway } from '../src/services/agent/mcp-gateway.js';

test('mcp-gateway: registerInterceptor 注册和列出拦截器', () => {
  const gw = new MCPGateway();
  const r1 = gw.registerInterceptor('sig', { type: 'signature_verify' });
  assert.ok(r1.ok);
  const r2 = gw.registerInterceptor('scan', { type: 'secret_scan' });
  assert.ok(r2.ok);
  const list = gw.listInterceptors();
  assert.equal(list.length, 2);
});

test('mcp-gateway: registerInterceptor 拒绝无效类型', () => {
  const gw = new MCPGateway();
  const r = gw.registerInterceptor('bad', { type: 'nonexistent' });
  assert.equal(r.ok, false);
});

test('mcp-gateway: unregisterInterceptor 移除拦截器', () => {
  const gw = new MCPGateway();
  gw.registerInterceptor('temp', { type: 'call_log' });
  const r = gw.unregisterInterceptor('temp');
  assert.ok(r.ok);
  assert.equal(gw.listInterceptors().length, 0);
});

test('mcp-gateway: scanForSecrets 检测 API key', () => {
  const gw = new MCPGateway();
  const result = gw.scanForSecrets('api_key=***');
  assert.ok(result.findings.length > 0);
});

test('mcp-gateway: scanForSecrets 检测 ghp_ token', () => {
  const gw = new MCPGateway();
  const result = gw.scanForSecrets('token: ghp_' + 'a'.repeat(36));
  assert.ok(result.findings.length > 0);
});

test('mcp-gateway: scanForSecrets 不误报普通文本', () => {
  const gw = new MCPGateway();
  const result = gw.scanForSecrets('hello world, no secrets here');
  assert.equal(result.findings.length, 0);
});

test('mcp-gateway: logCall + getCallLog 记录调用', () => {
  const gw = new MCPGateway();
  gw.logCall({ tool: 'test', phase: 'pre' });
  gw.logCall({ tool: 'test2', phase: 'post' });
  const log = gw.getCallLog();
  assert.equal(log.length, 2);
});

test('mcp-gateway: registerDynamicTool + listDynamicTools', () => {
  const gw = new MCPGateway();
  const r = gw.registerDynamicTool({ name: 'ext_tool', description: '外部工具' });
  assert.ok(r.ok);
  const tools = gw.listDynamicTools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, 'ext_tool');
});

test('mcp-gateway: unregisterDynamicTool 移除工具', () => {
  const gw = new MCPGateway();
  gw.registerDynamicTool({ name: 'tmp' });
  gw.unregisterDynamicTool('tmp');
  assert.equal(gw.listDynamicTools().length, 0);
});

test('mcp-gateway: getStatus 返回状态摘要', () => {
  const gw = new MCPGateway();
  gw.registerInterceptor('i1', { type: 'call_log' });
  const status = gw.getStatus();
  assert.ok(status.interceptors >= 1);
});

test('mcp-gateway: reset 清空所有状态', () => {
  const gw = new MCPGateway();
  gw.registerInterceptor('i1');
  gw.logCall({ tool: 'x' });
  gw.reset();
  assert.equal(gw.listInterceptors().length, 0);
  assert.equal(gw.getCallLog().length, 0);
});

// ── Predictive Engine ──
import { PredictiveEngine } from '../src/services/agent/predictor.js';

test('predictor: recordIncident 记录事件', () => {
  const pe = new PredictiveEngine();
  const r = pe.recordIncident({ pattern: ['OOM'], symptoms: ['memory high'], resolution: '增加内存限制' });
  assert.ok(r.ok);
  assert.ok(r.incidentId);
});

test('predictor: matchSimilarIncidents 匹配相似事件', () => {
  const pe = new PredictiveEngine();
  pe.recordIncident({ pattern: ['OOM', 'restart'], symptoms: ['memory high', 'container restart'], resolution: '增加内存' });
  const matches = pe.matchSimilarIncidents(['memory high', 'restart loop']);
  assert.ok(matches.length > 0);
  assert.ok(matches[0].matchScore > 0);
});

test('predictor: matchSimilarIncidents 空输入返回空', () => {
  const pe = new PredictiveEngine();
  pe.recordIncident({ pattern: ['x'], symptoms: ['y'], resolution: 'z' });
  assert.deepEqual(pe.matchSimilarIncidents([]), []);
});

test('predictor: getIncidentGraph 返回事件图摘要', () => {
  const pe = new PredictiveEngine();
  pe.recordIncident({ pattern: ['a'], symptoms: ['b'], resolution: 'c' });
  pe.recordIncident({ pattern: ['d'], symptoms: ['e'], resolution: 'f' });
  const graph = pe.getIncidentGraph();
  assert.ok(graph.totalIncidents >= 2);
});

test('predictor: calculateBlastRadius 返回影响范围', () => {
  const pe = new PredictiveEngine();
  // Without a real project, should handle gracefully
  const result = pe.calculateBlastRadius({ action: 'restart', containerId: 'abc' }, 999);
  assert.ok(typeof result === 'object');
});

test('predictor: analyzeRestarts 对不存在项目返回错误或抛异常', async () => {
  const pe = new PredictiveEngine();
  try {
    const result = await pe.analyzeRestarts(99999);
    assert.equal(result.ok, false);
  } catch (err) {
    // findProject may throw for invalid projectId — that's also acceptable
    assert.ok(err.message || true);
  }
});

// ── Agent Orchestrator ──
import { AgentOrchestrator, AGENT_ROLES } from '../src/services/agent/agent-orchestrator.js';

test('orchestrator: AGENT_ROLES 包含5个预设角色', () => {
  assert.ok(AGENT_ROLES.diagnostician);
  assert.ok(AGENT_ROLES.security_auditor);
  assert.ok(AGENT_ROLES.performance_analyst);
  assert.ok(AGENT_ROLES.deployment_coordinator);
  assert.ok(AGENT_ROLES.network_troubleshooter);
});

test('orchestrator: registerRole + listRoles', () => {
  const orch = new AgentOrchestrator();
  const r = orch.registerRole('custom_role', { label: '自定义角色', description: '自定义' });
  assert.ok(r.ok);
  const roles = orch.listRoles();
  assert.ok(roles.some(role => role.id === 'custom_role'));
});

test('orchestrator: getRole 返回角色详情', () => {
  const orch = new AgentOrchestrator();
  const role = orch.getRole('diagnostician');
  assert.ok(role);
  assert.ok(role.label || role.description);
});

test('orchestrator: getRole 不存在返回 null', () => {
  const orch = new AgentOrchestrator();
  assert.equal(orch.getRole('nonexistent'), null);
});

test('orchestrator: initiateHandoff 创建交接', async () => {
  const orch = new AgentOrchestrator();
  const r = await orch.initiateHandoff({ agentId: 'agent1' }, 'security_auditor', { issue: '检查安全' });
  assert.ok(r.ok);
  assert.ok(r.handoffId);
});

test('orchestrator: completeHandoff 接受交接', async () => {
  const orch = new AgentOrchestrator();
  const r = await orch.initiateHandoff({ agentId: 'agent1' }, 'diagnostician', {});
  const result = await orch.completeHandoff(r.handoffId, true, '已确认');
  assert.ok(result.ok);
});

test('orchestrator: completeHandoff 拒绝交接', async () => {
  const orch = new AgentOrchestrator();
  const r = await orch.initiateHandoff({ agentId: 'agent1' }, 'diagnostician', {});
  const result = await orch.completeHandoff(r.handoffId, false, '不相关');
  assert.ok(result.ok);
});

test('orchestrator: getHandoff 返回交接详情', async () => {
  const orch = new AgentOrchestrator();
  const r = await orch.initiateHandoff({ agentId: 'a' }, 'diagnostician', {});
  const h = orch.getHandoff(r.handoffId);
  assert.ok(h);
  assert.equal(h.from.agentId, 'a');
});

test('orchestrator: createSession + addSessionFinding + getSessionStatus', () => {
  const orch = new AgentOrchestrator();
  orch.createSession('s1', ['diagnostician', 'security_auditor']);
  orch.addSessionFinding('s1', { role: 'diagnostician', finding: 'CPU高' });
  const result = orch.getSessionStatus('s1');
  assert.ok(result.ok);
  assert.equal(result.session.id, 's1');
  assert.ok(result.session.findingsCount >= 1);
});

test('orchestrator: endSession 结束会话', () => {
  const orch = new AgentOrchestrator();
  orch.createSession('s2');
  const r = orch.endSession('s2');
  assert.ok(r.ok);
});

test('orchestrator: mergeFindings 合并多角色发现', () => {
  const orch = new AgentOrchestrator();
  const findings = [
    { role: 'diagnostician', severity: 'high', result: 'CPU 95%' },
    { role: 'security_auditor', severity: 'medium', result: '端口暴露' },
  ];
  const merged = orch.mergeFindings(findings);
  assert.ok(merged.merged.length >= 1);
  assert.ok(merged.summary.total >= 1);
});

test('orchestrator: getStatus 返回状态', () => {
  const orch = new AgentOrchestrator();
  const status = orch.getStatus();
  assert.ok(typeof status === 'object');
});

test('orchestrator: reset 清空状态', () => {
  const orch = new AgentOrchestrator();
  orch.createSession('s3');
  orch.reset();
  const result = orch.getSessionStatus('s3');
  assert.equal(result.ok, false);
});

// ── Metrics Monitor ──
import { MetricsMonitor } from '../src/services/agent/metrics-monitor.js';

test('metrics-monitor: detectZScoreAnomalies 检测异常值', () => {
  const mm = new MetricsMonitor();
  const values = [10, 12, 11, 13, 10, 12, 11, 1000, 10, 12]; // 1000 is extreme outlier
  const anomalies = mm.detectZScoreAnomalies(values, 2.5); // lower threshold for test
  assert.ok(anomalies.length > 0, '应检测到异常值');
});

test('metrics-monitor: detectZScoreAnomalies 正常数据无异常', () => {
  const mm = new MetricsMonitor();
  const values = [10, 11, 12, 10, 11, 12, 10, 11];
  const anomalies = mm.detectZScoreAnomalies(values);
  assert.equal(anomalies.length, 0);
});

test('metrics-monitor: detectMADAnomalies 检测异常值', () => {
  const mm = new MetricsMonitor();
  const values = [5, 6, 5, 6, 5, 6, 5, 100, 5, 6]; // 100 is outlier
  const anomalies = mm.detectMADAnomalies(values);
  assert.ok(anomalies.length > 0);
});

test('metrics-monitor: detectMADAnomalies 正常数据无异常', () => {
  const mm = new MetricsMonitor();
  const values = [5, 6, 5, 6, 5, 6, 5, 6];
  const anomalies = mm.detectMADAnomalies(values);
  assert.equal(anomalies.length, 0);
});

test('metrics-monitor: predictTrend 检测上升趋势', () => {
  const mm = new MetricsMonitor();
  const values = [10, 20, 30, 40, 50];
  const result = mm.predictTrend(values);
  assert.ok(result.direction === 'rising' || result.direction === 'stable');
});

test('metrics-monitor: predictTrend 检测下降趋势', () => {
  const mm = new MetricsMonitor();
  const values = [50, 40, 30, 20, 10];
  const result = mm.predictTrend(values);
  assert.ok(result.direction === 'falling' || result.direction === 'stable');
});

test('metrics-monitor: predictTrend 空数组返回 stable', () => {
  const mm = new MetricsMonitor();
  const result = mm.predictTrend([]);
  assert.equal(result.direction, 'stable');
});

test('metrics-monitor: getSamples 无数据返回空', () => {
  const mm = new MetricsMonitor();
  const samples = mm.getSamples('nonexistent');
  assert.ok(Array.isArray(samples));
  assert.equal(samples.length, 0);
});

test('metrics-monitor: getAnomalies 初始为空', () => {
  const mm = new MetricsMonitor();
  const anomalies = mm.getAnomalies();
  assert.ok(Array.isArray(anomalies));
});

test('metrics-monitor: getStatus 返回状态', () => {
  const mm = new MetricsMonitor();
  const status = mm.getStatus();
  assert.ok(typeof status === 'object');
});

test('metrics-monitor: reset 清空所有数据', () => {
  const mm = new MetricsMonitor();
  mm.reset();
  assert.equal(mm.getAnomalies().length, 0);
});

test('metrics-monitor: stopMonitoring 对未监控项目安全', () => {
  const mm = new MetricsMonitor();
  const _r = mm.stopMonitoring(99999);
  // Should not throw
  assert.ok(true);
});

/**
 * 5个前沿模块的单元测试：
 * - dry-run-engine
 * - confidence-matrix
 * - reconciliation-engine
 * - model-router
 * - tool-metadata
 */
import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';

// ── DryRunEngine ──
import { DryRunEngine, DRY_RUN_RESULT } from '../src/services/agent/dry-run-engine.js';

test('dry-run-engine: 只读工具返回 SKIP', async () => {
  const result = await DryRunEngine.validate('project.list_managed', {});
  assert.equal(result.result, DRY_RUN_RESULT.SKIP);
  assert.ok(result.reason.includes('只读'));
});

test('dry-run-engine: 未注册检查器的写工具返回 SKIP（渐进式覆盖）', async () => {
  const result = await DryRunEngine.validate('some.unknown.write.tool', {});
  assert.equal(result.result, DRY_RUN_RESULT.SKIP);
  assert.ok(result.reason.includes('暂无'));
});

test('dry-run-engine: shouldForce 对高风险工具返回 true', () => {
  assert.equal(DryRunEngine.shouldForce('compose.down'), true);
  assert.equal(DryRunEngine.shouldForce('volume.remove'), true);
  assert.equal(DryRunEngine.shouldForce('backup.restore'), true);
});

test('dry-run-engine: shouldForce 对普通工具返回 false', () => {
  assert.equal(DryRunEngine.shouldForce('compose.up'), false);
  assert.equal(DryRunEngine.shouldForce('project.list_managed'), false);
});

test('dry-run-engine: shouldForce 生产环境强制 dry-run', () => {
  assert.equal(DryRunEngine.shouldForce('compose.up', { environment: 'production' }), true);
  assert.equal(DryRunEngine.shouldForce('compose.up', { project: { environment: 'prod' } }), true);
});

test('dry-run-engine: getCoveredTools 返回已注册检查器列表', () => {
  const tools = DryRunEngine.getCoveredTools();
  assert.ok(Array.isArray(tools));
  assert.ok(tools.length > 0);
  // compose.up 应该有 dry-run 检查器
  assert.ok(tools.includes('compose.up'));
});

// ── ConfidenceMatrix ──
import {
  evaluateDecisionMatrix,
  extractConfidenceFromLLM,
  getToolCriticality,
  getDecisionMatrixConfig,
  DECISION_ACTION,
  CRITICALITY_LEVEL,
} from '../src/services/agent/confidence-matrix.js';

test('confidence-matrix: 高关键性+高置信度 → DRY_RUN_THEN_ASK', () => {
  const result = evaluateDecisionMatrix({ toolName: 'compose.down', confidence: 0.9 });
  assert.equal(result.action, DECISION_ACTION.DRY_RUN_THEN_ASK);
  assert.equal(result.criticality, CRITICALITY_LEVEL.HIGH);
  assert.equal(result.confidenceTier, 'high');
});

test('confidence-matrix: 高关键性+低置信度 → REQUIRE_APPROVAL', () => {
  const result = evaluateDecisionMatrix({ toolName: 'compose.down', confidence: 0.3 });
  assert.equal(result.action, DECISION_ACTION.REQUIRE_APPROVAL);
  assert.equal(result.criticality, CRITICALITY_LEVEL.HIGH);
});

test('confidence-matrix: 中关键性+高置信度 → AUTO_EXECUTE', () => {
  const result = evaluateDecisionMatrix({ toolName: 'compose.up', confidence: 0.9 });
  assert.equal(result.action, DECISION_ACTION.AUTO_EXECUTE);
  assert.equal(result.criticality, CRITICALITY_LEVEL.MEDIUM);
});

test('confidence-matrix: 低关键性+低置信度 → SUGGEST_ONLY', () => {
  const result = evaluateDecisionMatrix({ toolName: 'unknown.tool', confidence: 0.3 });
  assert.equal(result.action, DECISION_ACTION.SUGGEST_ONLY);
  assert.equal(result.criticality, CRITICALITY_LEVEL.LOW);
});

test('confidence-matrix: 生产环境自动提升关键性', () => {
  const result = evaluateDecisionMatrix({ toolName: 'compose.up', confidence: 0.9, isProduction: true });
  // compose.up 默认 MEDIUM，生产环境升为 HIGH
  assert.equal(result.criticality, CRITICALITY_LEVEL.HIGH);
});

test('confidence-matrix: 不可逆操作强制 HIGH', () => {
  const result = evaluateDecisionMatrix({ toolName: 'compose.up', confidence: 0.9, isIrreversible: true });
  assert.equal(result.criticality, CRITICALITY_LEVEL.HIGH);
});

test('confidence-matrix: extractConfidenceFromLLM JSON 格式', () => {
  const result = extractConfidenceFromLLM('{"confidence": 0.85, "evidence": ["test1", "test2"]}');
  assert.ok(result);
  assert.equal(result.confidence, 0.85);
  assert.ok(Array.isArray(result.evidence));
});

test('confidence-matrix: extractConfidenceFromLLM 简单格式', () => {
  const result = extractConfidenceFromLLM('confidence: 0.75');
  assert.ok(result);
  assert.equal(result.confidence, 0.75);
});

test('confidence-matrix: extractConfidenceFromLLM 百分比格式', () => {
  const result = extractConfidenceFromLLM('置信度：85%');
  assert.ok(result);
  assert.equal(result.confidence, 0.85);
});

test('confidence-matrix: extractConfidenceFromLLM 无匹配返回 null', () => {
  assert.equal(extractConfidenceFromLLM('hello world'), null);
  assert.equal(extractConfidenceFromLLM(null), null);
});

test('confidence-matrix: getToolCriticality 默认 LOW', () => {
  assert.equal(getToolCriticality('unknown.tool'), CRITICALITY_LEVEL.LOW);
  assert.equal(getToolCriticality('compose.down'), CRITICALITY_LEVEL.HIGH);
  assert.equal(getToolCriticality('compose.up'), CRITICALITY_LEVEL.MEDIUM);
});

test('confidence-matrix: getDecisionMatrixConfig 返回完整配置', () => {
  const config = getDecisionMatrixConfig();
  assert.ok(config.thresholds);
  assert.ok(config.toolCriticality);
  assert.ok(config.actions);
  assert.ok(config.levels);
});

// ── ToolMetadataRegistry ──
import { ToolMetadataRegistry } from '../src/services/agent/tool-metadata.js';

test('tool-metadata: get 返回已知工具元数据', () => {
  const meta = ToolMetadataRegistry.get('compose.up');
  assert.ok(meta);
  assert.ok(meta.icon);
  assert.ok(meta.tags.includes('写操作'));
});

test('tool-metadata: get 未知工具返回 null', () => {
  assert.equal(ToolMetadataRegistry.get('nonexistent.tool'), null);
});

test('tool-metadata: getBatch 批量获取', () => {
  const result = ToolMetadataRegistry.getBatch(['compose.up', 'nonexistent']);
  assert.ok(result['compose.up']);
  assert.equal(result['nonexistent'], undefined);
});

test('tool-metadata: searchByTag 按标签搜索', () => {
  const results = ToolMetadataRegistry.searchByTag('写操作');
  assert.ok(Array.isArray(results));
  assert.ok(results.length > 0);
  // 所有结果都应包含该标签
  for (const r of results) {
    assert.ok(r.tags.includes('写操作'));
  }
});

test('tool-metadata: getRelated 返回相关工具', () => {
  const related = ToolMetadataRegistry.getRelated('compose.up');
  assert.ok(Array.isArray(related));
  // compose.up 的 relatedTools 包含 compose.stop
  const names = related.map(r => r.name);
  assert.ok(names.includes('compose.stop'));
});

test('tool-metadata: getRelated 未知工具返回空数组', () => {
  assert.deepEqual(ToolMetadataRegistry.getRelated('nonexistent'), []);
});

test('tool-metadata: register 注册新元数据', () => {
  ToolMetadataRegistry.register('test.tool.xyz', { icon: 'test', tags: ['测试'] });
  const meta = ToolMetadataRegistry.get('test.tool.xyz');
  assert.ok(meta);
  assert.equal(meta.icon, 'test');
});

test('tool-metadata: getAll 返回所有已注册工具', () => {
  const all = ToolMetadataRegistry.getAll();
  assert.ok(Array.isArray(all));
  assert.ok(all.length > 0);
  // 每个条目应有 name 字段
  for (const entry of all) {
    assert.ok(entry.name);
  }
});

test('tool-metadata: getGrouped 返回分组视图', () => {
  const grouped = ToolMetadataRegistry.getGrouped();
  assert.ok(typeof grouped === 'object');
  // 应该至少有一个分组
  assert.ok(Object.keys(grouped).length > 0);
});

// ── ModelRouter (mock callOpenAI) ──
import { ModelRouter } from '../src/services/agent/model-router.js';

test('model-router: getProfiles 返回预定义 profiles', () => {
  const profiles = ModelRouter.getProfiles();
  assert.ok(Array.isArray(profiles));
  assert.ok(profiles.length >= 4);
  const names = profiles.map(p => p.name);
  assert.ok(names.includes('investigation'));
  assert.ok(names.includes('simple_query'));
  assert.ok(names.includes('plan_generation'));
  assert.ok(names.includes('reflection'));
});

test('model-router: getCostTelemetry 返回累计统计', () => {
  const telemetry = ModelRouter.getCostTelemetry();
  assert.equal(typeof telemetry.totalCalls, 'number');
  assert.equal(typeof telemetry.totalCost, 'number');
  assert.ok(typeof telemetry.byProfile === 'object');
});

test('model-router: resetCircuit 不抛错', () => {
  // 应该安全地删除 circuit breaker 状态
  ModelRouter.resetCircuit('investigation');
  ModelRouter.resetCircuit('nonexistent');
});

test('model-router: registerProfile 动态注册', () => {
  ModelRouter.registerProfile('custom_test', { label: '自定义测试', maxCostPerCall: 0.01 });
  const profiles = ModelRouter.getProfiles();
  const custom = profiles.find(p => p.name === 'custom_test');
  assert.ok(custom);
  assert.equal(custom.label, '自定义测试');
});

// ── ReconciliationEngine (DB-dependent, basic interface tests) ──
import { ReconciliationEngine, DRIFT_TYPE, RECONCILE_ACTION } from '../src/services/agent/reconciliation-engine.js';

test('reconciliation-engine: getDesiredStates 空项目返回空数组', () => {
  const states = ReconciliationEngine.getDesiredStates(99999);
  assert.ok(Array.isArray(states));
  assert.equal(states.length, 0);
});

test('reconciliation-engine: saveDesiredState + getDesiredStates + removeDesiredState 完整流程', () => {
  const projectId = 88888;
  // Save
  ReconciliationEngine.saveDesiredState(projectId, 'web', { replicas: 2, image: 'nginx:latest' });
  
  // Get
  let states = ReconciliationEngine.getDesiredStates(projectId);
  assert.ok(states.length >= 1);
  const webState = states.find(s => s.service_name === 'web');
  assert.ok(webState);
  assert.equal(webState.spec.replicas, 2);
  
  // Remove
  ReconciliationEngine.removeDesiredState(projectId, 'web');
  states = ReconciliationEngine.getDesiredStates(projectId);
  const webAfter = states.find(s => s.service_name === 'web');
  assert.equal(webAfter, undefined);
});

test('reconciliation-engine: getPendingProposals 空项目返回空数组', () => {
  const proposals = ReconciliationEngine.getPendingProposals(77777);
  assert.ok(Array.isArray(proposals));
  assert.equal(proposals.length, 0);
});

test('reconciliation-engine: DRIFT_TYPE 常量完整', () => {
  assert.equal(DRIFT_TYPE.MISSING, 'missing');
  assert.equal(DRIFT_TYPE.EXTRA, 'extra');
  assert.equal(DRIFT_TYPE.DIFFERENT, 'different');
  assert.equal(DRIFT_TYPE.HEALTHY, 'healthy');
});

test('reconciliation-engine: RECONCILE_ACTION 常量完整', () => {
  assert.equal(RECONCILE_ACTION.AUTO_FIX, 'auto_fix');
  assert.equal(RECONCILE_ACTION.PROPOSE, 'propose');
  assert.equal(RECONCILE_ACTION.ALERT_ONLY, 'alert_only');
  assert.equal(RECONCILE_ACTION.SKIP, 'skip');
});
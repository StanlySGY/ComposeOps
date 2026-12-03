import assert from 'node:assert/strict';
import test from 'node:test';
import { ApprovalGate, persistentPolicyMaySkipConfirmation } from '../src/services/agent/approval-gate.js';

test('approval gate: persistent allow can only bypass low/medium standalone tools', () => {
  assert.equal(persistentPolicyMaySkipConfirmation('allow', 'low'), true);
  assert.equal(persistentPolicyMaySkipConfirmation('allow', 'medium'), true);
  assert.equal(persistentPolicyMaySkipConfirmation('allow', 'high'), false);
  assert.equal(persistentPolicyMaySkipConfirmation('allow', 'critical'), false);
  assert.equal(persistentPolicyMaySkipConfirmation('deny', 'low'), false);
  assert.equal(persistentPolicyMaySkipConfirmation('no_match', 'low'), false);
  assert.equal(persistentPolicyMaySkipConfirmation('allow', 'low', true), false, '宏整体不能因为 allow 规则跳过确认');
  assert.equal(persistentPolicyMaySkipConfirmation('allow', 'low', false, true), false, '工具元数据明确要求确认时，持久 allow 也不能跳过');
});

test('approval gate: critical confirmation cannot be bypassed by session remember or full mode', () => {
  const gate = new ApprovalGate();
  assert.equal(gate.setMode('session-a', 'full'), true);
  assert.equal(gate.allowForSession('session-a', 'compose.stop', { projectId: 'p1' }, 'tool', 'low'), true);
  assert.equal(gate.needsConfirmation('session-a', 'compose.stop', { projectId: 'p1' }, 'critical', false), true);
  assert.equal(gate.allowForSession('session-a', 'compose.stop', { projectId: 'p1' }, 'tool', 'critical'), false);
});

test('approval gate: 字符串中的分隔符不能把另一组参数变成已批准调用', () => {
  const gate = new ApprovalGate();
  const approved = { annotation: 'one', command: 'echo first|command=echo second', containerId: 'c1', projectId: 'p1' };
  const changed = { annotation: 'one|command=echo first', command: 'echo second', containerId: 'c1', projectId: 'p1' };
  gate.allowForSession('s', 'compose.exec', approved, 'call', 'high');
  assert.equal(gate.needsConfirmation('s', 'compose.exec', approved, 'high', true), false);
  assert.equal(gate.needsConfirmation('s', 'compose.exec', changed, 'high', true), true);
});

test('approval gate: 精确参数保留类型、空值与对象结构', () => {
  for (const [approved, changed] of [
    [{ value: 1 }, { value: '1' }],
    [{ value: false }, { value: 'false' }],
    [{ value: null }, {}],
    [{ value: { enabled: true } }, { value: '{"enabled":true}' }],
    [{ value: ['a', 'b'] }, { value: '["a","b"]' }],
    [{ password: 'synthetic-first-secret' }, { password: 'synthetic-second-secret' }],
  ]) {
    const gate = new ApprovalGate();
    gate.allowForSession('s', 'fixture.write', approved, 'call', 'medium');
    assert.equal(gate.needsConfirmation('s', 'fixture.write', changed, 'medium', true), true, JSON.stringify([approved, changed]));
  }
});

test('approval gate: 嵌套对象键序不影响相同参数，但数组顺序参与授权', () => {
  const gate = new ApprovalGate();
  gate.allowForSession('s', 'fixture.write', { config: { a: 1, b: { x: 2, y: 3 } }, services: ['a', 'b'] }, 'call', 'medium');
  assert.equal(gate.needsConfirmation('s', 'fixture.write', { services: ['a', 'b'], config: { b: { y: 3, x: 2 }, a: 1 } }, 'medium', true), false);
  assert.equal(gate.needsConfirmation('s', 'fixture.write', { config: { a: 1, b: { x: 2, y: 3 } }, services: ['b', 'a'] }, 'medium', true), true);
});

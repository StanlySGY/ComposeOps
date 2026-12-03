import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { extractCompactFacts, assembleFallback, buildCompactSummary, compactSummaryPrompt, compactSessionHistory } from '../src/services/agent/compaction.js';
import db, { createAiSession, addAiMessage, getAiHistory, clearAiSession, truncateAiHistoryFrom, getAiSessionCompaction, getAiSessionSummary, setAiSessionSummary } from '../src/lib/db.js';

function buildMessages() {
  return [
    { id: 1, role: 'user', content: '帮我把 shop 项目重启一下,顺便看看为什么一直报 502' },
    { id: 2, role: 'assistant', content: '好的,我先查看项目状态。' },
    { id: 3, role: 'tool', content: JSON.stringify({ success: true, result: { exitCode: 0, output: 'restarted' } }) },
    { id: 4, role: 'tool', content: JSON.stringify({ success: false, error: 'upstream connect error (110: Connection timed out)' }) },
    { id: 5, role: 'assistant', content: '日志显示上游连接超时,建议检查 nginx 容器。\nError: upstream timed out while reading response header' },
  ];
}

test('compaction: extractCompactFacts 确定性提取目标/错误/项目', () => {
  const facts = extractCompactFacts(buildMessages());
  assert.equal(facts.userGoal, '帮我把 shop 项目重启一下,顺便看看为什么一直报 502');
  assert.ok(facts.projects.includes('shop'), '应提取项目名');
  assert.ok(facts.errorLines.some((line) => /timed out|connect error|Connection timed out/i.test(line)), '应收集错误行');
  assert.ok(facts.totalActive === 5);
});

test('compaction: assembleFallback 覆盖全部固定节且无模型也可用', () => {
  const facts = extractCompactFacts(buildMessages());
  const text = assembleFallback(facts);
  for (const section of ['## 目标', '## 用户近期诉求', '## 涉及资源', '## 错误与未解决问题', '## 下一步']) {
    assert.ok(text.includes(section), `缺节:${section}`);
  }
  assert.ok(text.includes('shop'));
});

test('compaction: buildCompactSummary 无 callModel 时回退确定性摘要', async () => {
  const { summary, fallback } = await buildCompactSummary(buildMessages());
  assert.equal(fallback, true);
  assert.ok(summary.includes('## 目标'));
});

test('compaction: callModel 正常产出被采纳;空产出/抛错回退', async () => {
  const good = await buildCompactSummary(buildMessages(), { callModel: async () => '## 目标\n重启 shop 项目并排查 502。\n## 下一步\n检查 nginx 上游。' });
  assert.equal(good.fallback, false);
  assert.ok(good.summary.startsWith('## 目标'));
  const empty = await buildCompactSummary(buildMessages(), { callModel: async () => '   ' });
  assert.equal(empty.fallback, true, '空产出回退');
  const thrown = await buildCompactSummary(buildMessages(), { callModel: async () => { throw new Error('api down'); } });
  assert.equal(thrown.fallback, true, '模型异常回退');
  assert.ok(thrown.summary.includes('## 目标'));
});

test('compaction: compactSummaryPrompt 声明不可信护栏', () => {
  const prompt = compactSummaryPrompt({ userGoal: 'x' });
  assert.ok(prompt.includes('不可信'), '摘要提示词须声明对话原文不可信');
});

function seedSession() {
  const sessionId = createAiSession();
  for (let i = 0; i < 12; i++) addAiMessage(i % 2 ? 'assistant' : 'user', '合成压缩历史 ' + i, null, sessionId);
  return sessionId;
}

test('compaction: 摘要保存失败必须同时回滚历史分界', async t => {
  const sessionId = seedSession();
  setAiSessionSummary(sessionId, '原摘要必须保持');
  db.exec(`CREATE TRIGGER fail_compaction_summary BEFORE UPDATE OF compact_summary ON ai_sessions
    WHEN NEW.session_id = ${sessionId} BEGIN SELECT RAISE(ABORT, 'synthetic summary save failure'); END`);
  t.after(() => db.exec('DROP TRIGGER IF EXISTS fail_compaction_summary'));
  await assert.rejects(compactSessionHistory(sessionId), /synthetic summary save failure/);
  assert.equal(getAiSessionCompaction(sessionId), 0);
  assert.equal(getAiSessionSummary(sessionId), '原摘要必须保持');
});

test('compaction: 迟到的旧摘要不能覆盖已经完成的较新压缩', async () => {
  const sessionId = seedSession();
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const model = new Promise(resolve => { release = resolve; });
  const old = compactSessionHistory(sessionId, { callModel: async () => { started(); return model; } });
  await waiting;
  for (let i = 0; i < 8; i++) addAiMessage(i % 2 ? 'assistant' : 'user', '较新历史 ' + i, null, sessionId);
  const latest = await compactSessionHistory(sessionId);
  release('## 目标\n这是晚到的旧摘要，不得覆盖较新历史的摘要与分界。');
  await assert.rejects(old, /会话历史已变化/);
  assert.equal(getAiSessionCompaction(sessionId), latest.boundary);
  assert.equal(getAiSessionSummary(sessionId), latest.summary);
});

for (const change of ['clear', 'truncate']) {
  test(`compaction: 模型生成摘要期间 ${change} 历史后拒绝保存旧内容`, async () => {
    const sessionId = seedSession();
    let release, started;
    const waiting = new Promise(resolve => { started = resolve; });
    const model = new Promise(resolve => { release = resolve; });
    const pending = compactSessionHistory(sessionId, { callModel: async () => { started(); return model; } });
    await waiting;
    if (change === 'clear') clearAiSession(sessionId);
    else truncateAiHistoryFrom(sessionId, getAiHistory(20, sessionId)[2].id);
    release('## 目标\n这份模型摘要基于用户已经删除或编辑的旧历史，不能再保存。');
    await assert.rejects(pending, /会话历史已变化/);
    assert.equal(getAiSessionCompaction(sessionId), 0);
    assert.equal(getAiSessionSummary(sessionId), '');
  });
}

test('compaction: 再次压缩仍保留最初目标，并吸收后续事实', async () => {
  const sessionId = createAiSession();
  addAiMessage('user', '最初目标：核对 orchard 项目的备份，只读检查', null, sessionId);
  for (let i = 0; i < 11; i++) addAiMessage(i % 2 ? 'assistant' : 'user', '第一批进展 ' + i, null, sessionId);
  await compactSessionHistory(sessionId);
  for (let i = 0; i < 12; i++) addAiMessage(i % 2 ? 'assistant' : 'user', '新增事实：备份校验已完成 ' + i, null, sessionId);
  const latest = await compactSessionHistory(sessionId);
  assert.match(latest.summary, /最初目标：核对 orchard 项目的备份，只读检查/);
  assert.match(latest.summary, /新增事实：备份校验已完成/);
  assert.equal(latest.facts.userGoal, '最初目标：核对 orchard 项目的备份，只读检查');
});

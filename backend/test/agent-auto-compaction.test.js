import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { OperationsAgent } from '../src/services/agent/engine.js';
import { createAiSession, addAiMessage, getAiSessionCompaction, getAiHistory, setSetting } from '../src/lib/db.js';
import { getDockerForHost } from '../src/services/docker-hosts.js';
import { invalidateScanCache } from '../src/services/scanner.js';

for (const [threshold, shouldCompact] of [['0', false], ['100', false], ['8', true], ['invalid', true], ['Infinity', true]]) {
  test(`自动压缩阈值 ${threshold} 遵守关闭、启用和无效值回退约定`, async t => {
    const agent = new OperationsAgent();
    agent.tools.clear();
    agent.listTools = () => [];
    setSetting('ai.api_key', 'isolated-compaction-key');
    setSetting('ai.base_url', 'http://compaction-model.test/v1');
    setSetting('agent.auto_compact_messages', threshold);
    t.after(() => { setSetting('agent.auto_compact_messages', '60'); invalidateScanCache(); });
    invalidateScanCache();
    t.mock.method(getDockerForHost('local'), 'listContainers', async () => []);
    t.mock.method(globalThis, 'fetch', async url => {
      assert.ok(String(url).startsWith('http://compaction-model.test/'));
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '完成' }, finish_reason: 'stop' }], usage: { total_tokens: 10 } }) + '\n\ndata: [DONE]\n\n');
    });
    const sessionId = createAiSession();
    for (let i = 0; i < 64; i++) addAiMessage(i % 2 ? 'assistant' : 'user', '合成历史 ' + i, null, sessionId);
    const events = [];
    const result = await agent.executeWithLoop('继续核对', { sessionId, role: 'executor', enablePlanReview: false }, event => events.push(event));
    assert.equal(result.success, true);
    assert.equal(getAiSessionCompaction(sessionId) > 0, shouldCompact);
    assert.equal(events.some(event => event.type === 'compaction'), shouldCompact);
    assert.ok(getAiHistory(100, sessionId).length >= 64, '渲染历史始终保留');
  });
}

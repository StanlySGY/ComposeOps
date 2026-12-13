/**
 * Knowledge Feedback — 知识质量反馈回路
 * 
 * 第一性原理：学习系统的本质是"反馈优化"。没有反馈，知识就是静态档案；
 * 有了反馈，知识才能随时间进化。
 */

import db from '../../lib/db.js';

/**
 * 记录知识在会话中的使用情况
 * @param {number|string} sessionId 
 * @param {Array<{knowledgeId: number, toolName: string, success: boolean}>} usages
 */
export function recordKnowledgeUsage(sessionId, usages) {
  try {
    const stmt = db.prepare(`
      INSERT INTO knowledge_usage_log (session_id, knowledge_id, tool_name, success, used_at)
      VALUES (?, ?, ?, ?, datetime('now'))
    `);

    for (const u of usages) {
      stmt.run(sessionId, u.knowledgeId, u.toolName, u.success ? 1 : 0);
    }
  } catch (err) {
    console.error('[knowledge-feedback] recordKnowledgeUsage error:', err.message);
  }
}

/**
 * 获取会话中使用的知识条目
 * @param {number|string} sessionId 
 * @returns {Array<{id: number, wasSuccessful: number}>}
 */
export function getUsedKnowledgeInSession(sessionId) {
  try {
    return db.prepare(`
      SELECT DISTINCT knowledge_id as id, 
             MAX(success) as wasSuccessful
      FROM knowledge_usage_log
      WHERE session_id = ?
      GROUP BY knowledge_id
    `).all(sessionId);
  } catch (err) {
    console.error('[knowledge-feedback] getUsedKnowledgeInSession error:', err.message);
    return [];
  }
}

/**
 * 计算知识质量分数（用于衰减和清理）
 * @param {number} knowledgeId 
 * @returns {number} 0-1
 */
export function computeKnowledgeQuality(knowledgeId) {
  try {
    const row = db.prepare(`
      SELECT 
        COUNT(*) as total_uses,
        SUM(success) as successful_uses
      FROM knowledge_usage_log
      WHERE knowledge_id = ?
        AND used_at > datetime('now', '-30 days')
    `).get(knowledgeId);

    if (!row || row.total_uses === 0) return 0.5; // 默认中性分数

    const successRate = (row.successful_uses || 0) / row.total_uses;
    const usageFrequency = Math.min(row.total_uses / 10, 1); // 10 次以上视为高频

    // 质量分数 = 成功率 * 0.7 + 使用频率 * 0.3
    return successRate * 0.7 + usageFrequency * 0.3;
  } catch (err) {
    console.error('[knowledge-feedback] computeKnowledgeQuality error:', err.message);
    return 0.5;
  }
}

/**
 * 清理低质量知识（定期调用）
 * 删除 30 天内使用次数 < 3 且成功率 < 30% 的知识
 */
export function pruneLowQualityKnowledge() {
  try {
    const result = db.prepare(`
      DELETE FROM operational_knowledge
      WHERE id IN (
        SELECT ok.id
        FROM operational_knowledge ok
        LEFT JOIN knowledge_usage_log kul ON ok.id = kul.knowledge_id
          AND kul.used_at > datetime('now', '-30 days')
        GROUP BY ok.id
        HAVING COUNT(kul.id) < 3 
           AND SUM(CASE WHEN kul.success = 1 THEN 1 ELSE 0 END) * 1.0 / NULLIF(COUNT(kul.id), 0) < 0.3
      )
    `).run();

    if (result.changes > 0) {
      console.log(`[knowledge-feedback] Pruned ${result.changes} low-quality knowledge entries`);
    }

    return result.changes;
  } catch (err) {
    console.error('[knowledge-feedback] pruneLowQualityKnowledge error:', err.message);
    return 0;
  }
}

/**
 * 清理过期的使用日志（保留最近 90 天）
 */
export function pruneOldUsageLogs() {
  try {
    const result = db.prepare(`
      DELETE FROM knowledge_usage_log
      WHERE used_at < datetime('now', '-90 days')
    `).run();

    if (result.changes > 0) {
      console.log(`[knowledge-feedback] Cleaned ${result.changes} old usage log entries`);
    }

    return result.changes;
  } catch (err) {
    console.error('[knowledge-feedback] pruneOldUsageLogs error:', err.message);
    return 0;
  }
}
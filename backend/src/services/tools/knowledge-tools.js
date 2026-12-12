/** Agent 工具：程序性记忆 — 运维知识搜索/记录/反馈。 */
import { matchKnowledge, createKnowledge, recordFeedback } from '../agent/procedural-memory.js';

export function registerKnowledgeTools(agent) {
  agent
    .registerTool('knowledge.search', {
      description: '搜索运维知识库：按关键词或问题类型查找历史经验。返回匹配的知识条目及其成功率。',
      category: 'context',
      requiredPermission: 'readonly',
      confirmationRequired: false,
      riskLevel: 'low',
      execute: async (params) => {
        const { query = '', projectId = '' } = params;
        const keywords = typeof query === 'string' ? query.split(/\s+/) : [];
        const results = matchKnowledge(keywords, projectId);
        return { success: true, result: JSON.stringify(results.map(k => ({
          id: k.id, problem_type: k.problem_type, pattern_key: k.pattern_key,
          success_count: k.success_count, failure_count: k.failure_count,
          fix_actions: JSON.parse(k.fix_actions || '[]').slice(-3),
          verification_method: k.verification_method,
        })), null, 2) };
      },
    })
    .registerTool('knowledge.record', {
      description: '手动记录一条运维经验。提供问题类型、症状关键词、诊断步骤和修复动作。',
      category: 'mutation',
      requiredPermission: 'admin',
      confirmationRequired: true,
      riskLevel: 'medium',
      execute: async (params) => {
        const { patternKey, problemType, symptomKeywords = [], diagnosisSteps = [], fixActions = [], verificationMethod = '' } = params;
        if (!patternKey || !problemType) return { success: false, error: '缺少 patternKey 或 problemType' };
        const ok = createKnowledge({ patternKey, problemType, symptomKeywords, diagnosisSteps, fixActions, verificationMethod });
        return { success: ok, result: ok ? `知识条目 ${patternKey} 已记录` : '记录失败' };
      },
    })
    .registerTool('knowledge.feedback', {
      description: '对已有运维知识反馈有效或无效。传入知识 ID 和是否有效。',
      category: 'mutation',
      requiredPermission: 'admin',
      confirmationRequired: false,
      riskLevel: 'low',
      execute: async (params) => {
        const { knowledgeId, accepted } = params;
        recordFeedback(Number(knowledgeId), Boolean(accepted));
        return { success: true, result: `知识 ${knowledgeId} 反馈已记录: ${accepted ? '有效' : '无效'}` };
      },
    });
  return agent;
}

/** Agent 工具：连续守护模式 — 状态查看/配置/基线查询。 */
import { getGuardianStatus, listBaselines } from '../guardian-baseline.js';

export function registerGuardianTools(agent) {
  agent
    .registerTool('guardian.status', {
      description: '查看当前守护状态：是否活跃、模式、观察计数、最近动作列表。',
      category: 'context',
      requiredPermission: 'readonly',
      confirmationRequired: false,
      riskLevel: 'low',
      execute: async () => {
        const status = getGuardianStatus();
        return { success: true, result: JSON.stringify(status, null, 2) };
      },
    })
    .registerTool('guardian.baseline', {
      description: '查看服务基线数据：均值、标准差、样本数。可按项目过滤。',
      category: 'context',
      requiredPermission: 'readonly',
      confirmationRequired: false,
      riskLevel: 'low',
      execute: async (params) => {
        const { projectId = '' } = params;
        const baselines = listBaselines(projectId);
        return { success: true, result: JSON.stringify(baselines.map(b => ({
          project: b.project_id, service: b.service_name, metric: b.metric,
          mean: b.mean_value?.toFixed(2), std: b.std_value?.toFixed(2), samples: b.sample_count,
        })), null, 2) };
      },
    });
  return agent;
}

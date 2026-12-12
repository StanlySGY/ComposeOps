/** Agent 工具：业务语义层 — 服务上下文查询。 */
import { listServiceMetadata, getDependencyGraph, getImpactAnalysis } from '../service-metadata.js';

export function registerServiceMetadataTools(agent) {
  agent
    .registerTool('service.context', {
      description: '查询项目的服务元数据：重要性、业务描述、依赖关系和影响分析。在决策前主动调用了解业务背景。',
      category: 'context',
      requiredPermission: 'readonly',
      confirmationRequired: false,
      requiresProject: true,
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: '项目 ID' },
          serviceName: { type: 'string', description: '可选：指定服务名以获取影响分析' },
        },
        required: ['projectId'],
      },
      execute: async (params) => {
        const projectId = params.projectId;
        if (!projectId) return { error: '需要 projectId' };

        const metas = listServiceMetadata(projectId);
        const graph = getDependencyGraph(projectId);

        const result = {
          services: metas.map(m => ({
            name: m.service_name,
            importance: m.importance,
            businessDesc: m.business_desc,
            owner: m.owner,
            tags: safeParseJson(m.tags),
            dependencies: (graph.nodes.find(n => n.id === m.service_name)?.deps) || [],
            dependents: graph.edges.filter(e => e.to === m.service_name).map(e => e.from),
          })),
          dependencyGraph: { nodes: graph.nodes.length, edges: graph.edges.length },
        };

        // If specific service requested, add impact analysis
        if (params.serviceName) {
          const impact = getImpactAnalysis(params.serviceName, projectId);
          result.impactAnalysis = impact;
        }

        return result;
      },
    });
  return agent;
}

function safeParseJson(str) {
  try { return JSON.parse(str || '[]'); } catch { return []; }
}

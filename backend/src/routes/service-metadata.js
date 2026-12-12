/**
 * 业务语义层 API：服务元数据 CRUD + 依赖图 + 影响分析。
 */
import {
  listServiceMetadata,
  getServiceMetadata,
  upsertServiceMetadata,
  getDependencyGraph,
  getImpactAnalysis,
} from '../services/service-metadata.js';

export default async function serviceMetadataRoutes(fastify) {
  // GET /projects/:id/services/metadata — 列出项目所有服务元数据
  fastify.get('/projects/:id/services/metadata', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 300 } } } },
  }, async (request) => {
    const metas = listServiceMetadata(request.params.id);
    return metas.map(m => ({
      ...m,
      tags: safeParseJson(m.tags),
      autoDiscoveredDeps: safeParseJson(m.auto_discovered_deps),
    }));
  });

  // GET /projects/:id/services/:name/metadata — 获取单个服务元数据
  fastify.get('/projects/:id/services/:name/metadata', {
    schema: { params: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } } },
  }, async (request, reply) => {
    const meta = getServiceMetadata(request.params.id, request.params.name);
    if (!meta) return reply.code(404).send({ error: 'Service metadata not found' });
    return { ...meta, tags: safeParseJson(meta.tags), autoDiscoveredDeps: safeParseJson(meta.auto_discovered_deps) };
  });

  // PUT /projects/:id/services/:name/metadata — 更新 importance/desc/tags
  fastify.put('/projects/:id/services/:name/metadata', {
    schema: {
      params: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } },
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          importance: { type: 'string', enum: ['critical', 'high', 'normal', 'low'] },
          businessDesc: { type: 'string', maxLength: 2000 },
          owner: { type: 'string', maxLength: 200 },
          tags: { type: 'array', items: { type: 'string' }, maxItems: 50 },
        },
      },
    },
  }, async (request, reply) => {
    try {
      const result = upsertServiceMetadata({
        projectId: request.params.id,
        serviceName: request.params.name,
        importance: request.body.importance || 'normal',
        businessDesc: request.body.businessDesc || '',
        owner: request.body.owner || '',
        tags: request.body.tags || [],
      });
      return { ...result, tags: safeParseJson(result.tags), autoDiscoveredDeps: safeParseJson(result.auto_discovered_deps) };
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
  });

  // GET /projects/:id/dependency-graph — 依赖图数据
  fastify.get('/projects/:id/dependency-graph', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
  }, async (request) => {
    return getDependencyGraph(request.params.id);
  });

  // GET /projects/:id/impact/:serviceName — 影响分析
  fastify.get('/projects/:id/impact/:serviceName', {
    schema: { params: { type: 'object', required: ['id', 'serviceName'], properties: { id: { type: 'string' }, serviceName: { type: 'string' } } } },
  }, async (request) => {
    return getImpactAnalysis(request.params.serviceName, request.params.id);
  });
}

function safeParseJson(str) {
  try { return JSON.parse(str || '[]'); } catch { return []; }
}

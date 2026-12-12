/** 程序性记忆 API：运维知识 CRUD。 */
import { listKnowledge, createKnowledge, recordFeedback, deleteKnowledge } from '../services/agent/procedural-memory.js';

export default async function knowledgeRoutes(fastify) {
  fastify.get('/api/v1/knowledge', async (req, _reply) => {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const items = listKnowledge(limit);
    return { items };
  });

  fastify.post('/api/v1/knowledge', async (req, reply) => {
    const body = req.body;
    if (!body?.patternKey || !body?.problemType) {
      reply.code(400);
      return { error: '缺少 patternKey 或 problemType' };
    }
    const ok = createKnowledge(body);
    return { ok };
  });

  fastify.post('/api/v1/knowledge/:id/feedback', async (req, _reply) => {
    const id = Number(req.params.id);
    const { accepted } = req.body || {};
    recordFeedback(id, Boolean(accepted));
    return { ok: true };
  });

  fastify.delete('/api/v1/knowledge/:id', async (req, _reply) => {
    const id = Number(req.params.id);
    const ok = deleteKnowledge(id);
    return { ok };
  });
}

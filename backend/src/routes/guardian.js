/** 连续守护模式 API。 */
import { getGuardianStatus, startSession, endSession, listActions, feedbackAction, listBaselines } from '../services/guardian-baseline.js';

export default async function guardianRoutes(fastify) {
  fastify.get('/api/v1/guardian/status', async (req, reply) => {
    return getGuardianStatus();
  });

  fastify.post('/api/v1/guardian/start', async (req, reply) => {
    const { mode = 'observe' } = req.body || {};
    const sessionId = startSession(mode);
    return { ok: !!sessionId, sessionId };
  });

  fastify.post('/api/v1/guardian/stop', async (req, reply) => {
    const ok = endSession();
    return { ok };
  });

  fastify.get('/api/v1/guardian/actions', async (req, reply) => {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const items = listActions(limit);
    return { items };
  });

  fastify.post('/api/v1/guardian/actions/:id/feedback', async (req, reply) => {
    const id = Number(req.params.id);
    const { feedback } = req.body || {};
    const ok = feedbackAction(id, feedback);
    return { ok };
  });

  fastify.get('/api/v1/guardian/baselines', async (req, reply) => {
    const projectId = req.query.projectId || '';
    const items = listBaselines(projectId);
    return { items };
  });
}

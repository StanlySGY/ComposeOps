import { authenticatePlatformMonitor, recordExternalCheck, externalMonitorSnapshot } from '../services/sre-platform.js';

/** Dedicated read/check-in credential. It cannot access operational APIs. No cookies are accepted. */
export default async function platformMonitorRoutes(fastify) {
  fastify.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!authenticatePlatformMonitor(request.headers.authorization)) return reply.code(401).send({ error: 'unauthorized' });
  });
  fastify.post('/', { bodyLimit: 1024, schema: { body: { type: 'object', additionalProperties: false, required: ['location'], properties: { location: { enum: ['same-host', 'separate-host'] } } } } }, async (request, reply) => {
    recordExternalCheck(request.body.location);
    const result = externalMonitorSnapshot();
    const degraded = result.stale || result.alerts.some(row => !row.suppressed);
    reply.code(degraded ? 503 : 200);
    return { status: degraded ? 'degraded' : 'ok', at: Date.now(), sampleAt: result.sampleAt,
      stale: result.stale, alerts: result.alerts, alertsTruncated: result.alertsTruncated };
  });
}

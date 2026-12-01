import {listTaskReviews,taskReviewContext,reviewUnknownTask} from '../services/task-reviews.js';
import {
  queryEventPage,
  updateEvent,
  pruneEvents,
  eventStats,
} from '../services/event-center.js';

/**
 * 统一事件中心路由:
 * - GET /events 事件列表(按类型/级别/状态过滤)
 * - GET /events/stats 事件统计
 * - PATCH /events/:id 状态流转(open/acknowledged/resolved/closed, read)
 * - POST /events/prune 清理过期事件
 */

const eventQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    eventType: { type: 'string', maxLength: 32 },
    severity: { type: 'string', maxLength: 16 },
    status: { type: 'string', maxLength: 16 },
    view: { type: 'string', enum: ['all', 'active', 'history', 'archived'] },
    source: { type: 'string', maxLength: 80 },
    correlation: { type: 'string', maxLength: 300 },
    query: { type: 'string', maxLength: 200 },
    since: { type: 'string', format: 'date-time' },
    until: { type: 'string', format: 'date-time' },
    offset: { type: 'integer', minimum: 0, maximum: 1000000 },
    limit: { type: 'integer', minimum: 1, maximum: 500 },
  },
};

export default async function eventCenterRoutes(fastify) {
  const params = { type:'object', required:['source','id'], properties:{source:{type:'string',enum:['agent-plan','agent-task','batch-job','workflow']},id:{type:'string',minLength:1,maxLength:128}} };
  fastify.get('/task-reviews',async()=>({reviews:listTaskReviews()}));
  fastify.get('/task-reviews/:source/:id',{schema:{params}},async request=>taskReviewContext(request.params.source,request.params.id));
  fastify.post('/task-reviews/:source/:id',{schema:{params,body:{type:'object',additionalProperties:false,required:['confirmation','reason','fingerprint'],properties:{confirmation:{type:'string',const:'REVIEWED_NO_REPLAY'},reason:{type:'string',minLength:8,maxLength:2000},fingerprint:{type:'string',pattern:'^[a-f0-9]{64}$'}}}}},async request=>reviewUnknownTask(request.params.source,request.params.id,request.body,request.principal?.username || request.principal?.id || 'administrator'));

  fastify.get('/events', { schema: { querystring: eventQuery } }, async (request) => {
    return queryEventPage(request.query || {});
  });

  fastify.get('/events/stats', async () => ({ stats: eventStats() }));

  fastify.patch('/events/:id', {
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 32 } } },
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['open', 'acknowledged', 'resolved', 'closed', 'recorded'] },
          read: { type: 'boolean' },
        },
      },
    },
  }, async (request, reply) => {
    const rawId = String(request.params.id || '');
    const id = Number(rawId);
    const validLegacy = /^legacy-alert-\d+$/.test(rawId);
    if ((!Number.isInteger(id) || id <= 0) && !validLegacy) return reply.code(400).send({ error: 'invalid_event_id', message: '无效的事件 ID' });
    const { status, read } = request.body || {};
    const event = updateEvent(validLegacy ? rawId : id, { status, read }, request.principal?.username || request.principal?.id || 'administrator');
    if (!event) return reply.code(404).send({ error: 'event_not_found', message: '事件不存在' });
    return { event };
  });

  fastify.post('/events/prune', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: { days: { type: 'number' } },
      },
    },
  }, async (request) => {
    const days = Math.max(1, Math.min(Number(request.body?.days) || 30, 365));
    const result = pruneEvents(days, request.principal?.username || request.principal?.id || 'administrator');
    return { ok: true, removed: 0, archived: result.changes, evidenceRetained: true };
  });
}

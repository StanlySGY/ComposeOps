import {
  listJobs,
  createJob,
  updateJob,
  deleteJob,
  runJobNow,
  reconcileJob,
  listHistory,
  JOB_TYPES,
} from '../services/cron-scheduler.js';
import { previewSchedule } from '../lib/cron-expression.js';
import { recordCronOperation, withCronFailureWarnings } from '../services/cron-outcomes.js';
import { captureScheduledHost, listScheduledHosts } from '../services/scheduled-host-scope.js';

/**
 * 字段约束与 cron-scheduler.js 的校验保持一致:
 * 名称超长由服务端 slice(0, 60) 截断而非拒绝,故这里只设宽松上限兜底,不改变既有语义。
 */
const jobFields = {
  name: { type: 'string', minLength: 1, maxLength: 200 },
  cron: { type: 'string', minLength: 1, maxLength: 120 },
  type: { type: 'string', enum: Object.keys(JOB_TYPES) },
  enabled: { type: 'boolean' },
  timezone: { type: 'string', minLength: 1, maxLength: 100 },
  graceMinutes: { type: 'integer', minimum: 0, maximum: 1440 },
  maxRuntimeMinutes: { type: 'integer', minimum: 1, maximum: 10080 },
  scope: { type: 'string', enum: ['all', 'host', 'project'] },
  projectId: { type: 'string', minLength: 1, maxLength: 300 },
  hostId: { type: 'string', minLength: 1, maxLength: 100 },
  connectionRevision: { type: 'string', minLength: 1, maxLength: 100 },
};

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
};

export default async function cronRoutes(fastify) {
  fastify.get('/preview', {
    schema: { querystring: { type: 'object', required: ['cron'], properties: { cron: { type: 'string', minLength: 1, maxLength: 120 }, timezone: jobFields.timezone } } },
  }, async (request, reply) => {
    try { return previewSchedule(request.query.cron, new Date(), request.query.timezone); }
    catch (error) { return reply.code(400).send({ error: 'invalid_cron', message: error.message }); }
  });

  fastify.get('/', async () => ({ jobs: await listJobs(), types: JOB_TYPES, targets: listScheduledHosts(), currentTarget: captureScheduledHost(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }));

  fastify.post('/', {
    schema: {
      body: {
        type: 'object',
        required: ['name', 'cron', 'type'],
        additionalProperties: false,
        properties: jobFields,
      },
    },
  }, async (request, reply) => {
    try {
      const job = await createJob(request.body || {});
      return recordCronOperation(job, { action: 'cron.create', status: 'success', projectId: job.target?.projectId, projectName: job.target?.projectName, detail: `${job.name} (${job.cron}) · ${job.scope === 'project' ? `仅 ${job.target.hostName}/${job.target.projectName}` : job.scope === 'host' ? job.target.hostName : '全部节点的纳管项目'}` });
    } catch (error) {
      return reply.code(error.statusCode || 400).send({ error: 'cron_create_failed', message: error.message });
    }
  });

  // PUT 是补丁语义:前端存在只发 { enabled } 的开关调用,故所有字段可选、不设 required。
  fastify.put('/:id', {
    schema: {
      params: idParams,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: jobFields,
      },
    },
  }, async (request, reply) => {
    try {
      const job = await updateJob(request.params.id, request.body || {});
      return recordCronOperation(job, { action: 'cron.update', status: 'success', projectId: job.target?.projectId, projectName: job.target?.projectName, detail: `${job.name} · ${job.scope === 'project' ? `仅 ${job.target.hostName}/${job.target.projectName}` : job.scope === 'host' ? job.target?.hostName || '待确认节点' : '全部节点的纳管项目'}` });
    } catch (error) {
      return reply.code(error.statusCode || 400).send({ error: 'cron_update_failed', message: error.message });
    }
  });

  fastify.delete('/:id', { schema: { params: idParams } }, async (request, reply) => {
    try {
      const result = await deleteJob(request.params.id);
      return recordCronOperation(result, { action: 'cron.delete', status: 'success', detail: request.params.id });
    } catch (error) {
      return reply.code(error.statusCode || 404).send({ error: 'cron_delete_failed', message: error.message });
    }
  });

  fastify.post('/:id/reconcile', { schema: { params: idParams, body: {
    type: 'object', additionalProperties: false, required: ['runId', 'confirm', 'note'],
    properties: { runId: { type: 'string', minLength: 1, maxLength: 64 }, confirm: { const: 'ACKNOWLEDGE_CRON_RUN' }, note: { type: 'string', minLength: 5, maxLength: 2000 } },
  } } }, async (request, reply) => {
    try {
      const job = await reconcileJob(request.params.id, request.body, request.principal?.username || request.principal?.id || 'admin');
      return recordCronOperation(job, { action: 'cron.reconcile', status: 'success', projectId: job.target?.projectId, projectName: job.target?.projectName, detail: `${job.name} · 已核对运行 ${request.body.runId}，计划保持停用` });
    } catch (error) {
      return reply.code(error.statusCode || 503).send({ error: 'cron_reconcile_failed', message: error.statusCode ? error.message : '核对记录未能保存，计划仍暂停，请检查平台数据库后重试' });
    }
  });

  fastify.post('/:id/run', { schema: { params: idParams } }, async (request, reply) => {
    try {
      const result = await runJobNow(request.params.id);
      return recordCronOperation(result, { action: 'cron.run', status: 'success', detail: result.summary || '' });
    } catch (error) {
      const recorded = recordCronOperation({}, { action: 'cron.run', status: 'failed', detail: error.message });
      withCronFailureWarnings(error, recorded.warnings || []);
      return reply.code(error.statusCode || 502).send({ error: 'cron_run_failed', message: error.message });
    }
  });

  fastify.get('/history', {
    schema: {
      querystring: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } },
      },
    },
  }, async (request) => ({ history: await listHistory(request.query.limit) }));
}

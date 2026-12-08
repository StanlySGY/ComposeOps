import { getActiveHostId } from '../services/docker-hosts.js';
import { storageOverview, storageAnalysis, storageManager, storageHistory } from '../services/storage-center.js';
import { storageBudget } from '../services/storage-budget.js';
import { reconcileStorageReservation } from '../services/storage-budget-review.js';
import { getSystemStorageDf, pruneStorage } from '../services/docker-storage.js';
import { listDockerResources, removeDockerResource } from '../services/docker-resources.js';
import { listBlueprints, deployBlueprint } from '../services/app-blueprints.js';
import { checkAllUpdates } from '../services/image-updater.js';
import { getNotificationConfig, saveNotificationConfig, sendNotification } from '../services/notifications.js';
import { getAlertEventConfig } from '../services/health-alerter.js';
import {
  listProjectVolumes, createVolumeBackup, restoreVolumeBackup, deleteVolumeBackup,
  listBackups, streamBackupToReply, verifyVolumeBackup,
} from '../services/volume-backup.js';
import { findProject } from '../services/scanner.js';
import { previewDeploy } from '../services/deploy-preview.js';
import { addOperation } from '../lib/db.js';
import { listAlertEvents, updateAlertEvent, pruneAlertEvents } from '../services/events.js';
import { isGuardianEnabled, setGuardianEnabled, diagnoseAlertEvent } from '../services/guardian.js';
import { getAiConfig } from '../services/ai.js';
import { notificationConfigBody } from '../lib/schemas.js';
import { createBoundedSseWriter } from '../lib/bounded-sse-writer.js';

/**
 * 本文件的 schema 一律不收紧服务端已有的归一化语义:
 * 1. mode 严格限定已展示范围，confirm 由处理函数校验并返回
 *    confirmation_required 机器码,schema 抢先拦下会改变语义或降级错误码;
 * 2. days/limit 只挡非数值,越界由 db.js 的 clamp 兜住;
 * 3. blueprints/deploy 的 values 是蓝图自带的模板变量表(键由蓝图定义,无法枚举),
 *    故整个 body 保持开放 —— 声明 additionalProperties: false 会被 removeAdditional
 *    静默剥掉所有变量,部署出一份缺变量的 compose。
 */
const alertEventBody = {
  type: 'object',
  additionalProperties: false,
  properties: { read: { type: 'boolean' }, muted: { type: 'boolean' } },
};

export default async function opsRoutes(fastify, { blueprintDeployer = deployBlueprint } = {}) {
  // ---- 镜像更新雷达:全局检测 ----
  fastify.post('/updates/check-all', async (request, reply) => {
    const controller = new AbortController();
    const disconnect = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.once('close', disconnect);
    if (reply.raw.destroyed) controller.abort();
    try {
      const result = await checkAllUpdates({ signal: controller.signal });
      addOperation({ action: 'images.radar', status: result.complete ? 'success' : 'failed',
        detail: result.complete ? `${result.projects.length} 个项目已检查` : `检查不完整：${result.projects.length} 个项目返回结果，${result.nodeErrors.length} 个节点未读取，部分项目或服务仍待确认` });
      return result;
    } catch (error) {
      if (controller.signal.aborted) return;
      return reply.code(502).send({ error: 'updates_radar_failed', message: error.message });
    } finally { reply.raw.off('close', disconnect); }
  });

  const storageHost = { type: 'string', minLength: 1, maxLength: 128 };
  fastify.get('/storage/reservations', { schema: { querystring: { type: 'object', required: ['hostId'], properties: { hostId: storageHost } } } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return storageBudget.list(request.query.hostId);
  });
  fastify.post('/storage/reservations/reconcile', { schema: { body: { type: 'object', additionalProperties: false,
    required: ['id', 'hostId', 'confirmation', 'reason'], properties: { id: { type: 'string', minLength: 1, maxLength: 256 }, hostId: storageHost,
      confirmation: { const: 'WRITERS_STOPPED_NO_REPLAY' }, reason: { type: 'string', minLength: 8, maxLength: 500 } } } } }, async request => {
    if (request.principal?.role !== 'admin') throw Object.assign(new Error('仅管理员可核对容量预留'), { statusCode: 403 });
    return reconcileStorageReservation(request.body, request.principal.id);
  });
  const target = { type: 'object', additionalProperties: false, required: ['kind', 'id', 'identity'], properties: { kind: { enum: ['image', 'volume', 'network'] }, id: { type: 'string', minLength: 1, maxLength: 256 }, identity: { type: 'string', pattern: '^[a-f0-9]{64}$' } } };
  fastify.get('/storage/overview', { schema: { querystring: { type: 'object', required: ['hostId'], properties: { hostId: storageHost } } } }, async request => storageOverview(request.query.hostId));
  fastify.get('/storage/analysis', { schema: { querystring: { type: 'object', required: ['hostId'], properties: { hostId: storageHost } } } }, async request => storageAnalysis(request.query.hostId));
  fastify.post('/storage/cleanup/reconcile', { schema: { body: { type: 'object', additionalProperties: false, required: ['requestId', 'confirmation', 'reason'], properties: { requestId: { type: 'string', format: 'uuid' }, confirmation: { const: 'REVIEWED_NO_REPLAY' }, reason: { type: 'string', minLength: 8, maxLength: 500 } } } } }, async request => storageManager.reconcile(request.body, request.principal?.id || 'admin'));
  fastify.get('/storage/cleanup/history', {
    schema: { querystring: { type: 'object', properties: { hostId: storageHost } } },
  }, async request => ({ operations: storageHistory(request.query.hostId) }));
  fastify.post('/storage/cleanup/preview', { schema: { body: { type: 'object', additionalProperties: false, required: ['hostId', 'revision', 'scanVersion', 'scannedAt', 'targets'], properties: { hostId: storageHost, revision: { type: 'string', maxLength: 128 }, scanVersion: { type:'string', pattern:'^[a-f0-9]{64}$' }, scannedAt:{type:'number'}, targets: { type: 'array', minItems: 1, maxItems: 100, items: target } } } } }, async request => storageManager.preview(request.body));
  fastify.post('/storage/cleanup/execute', { schema: { body: { type: 'object', additionalProperties: false, required: ['planId', 'fingerprint', 'requestId', 'confirm'], properties: { planId: { type: 'string', format: 'uuid' }, fingerprint: { type: 'string', pattern: '^[a-f0-9]{64}$' }, requestId: { type: 'string', format: 'uuid' }, confirm: { const: 'CLEAN_SELECTED_RESOURCES' }, volumeConfirmation: { type: 'string', maxLength: 20000 } } } } }, async request => storageManager.execute(request.body, request.principal?.id || 'admin'));

  // ---- Docker 磁盘空间可视化与安全清理 ----
  fastify.get('/storage/df', async (request, reply) => {
    try {
      return await getSystemStorageDf();
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: 'storage_df_failed', message: error.message });
    }
  });

  fastify.post('/storage/prune', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          mode: { type: 'string', enum: ['safe', 'volumes', 'builder', 'all'] },
          expectedHostId: { type: 'string', minLength: 1, maxLength: 128 },
          hostRevision: { type: 'string', minLength: 1, maxLength: 128 },
          confirm: { type: 'string', maxLength: 32 },
        },
      },
    },
  }, async (request, reply) => {
    const { mode = 'safe', expectedHostId, hostRevision, confirm } = request.body || {};
    if (!expectedHostId || !hostRevision) return reply.code(409).send({ error: 'storage_review_required', message: '请先读取目标节点空间统计，再确认清理' });
    if (confirm !== 'PRUNE') return reply.code(400).send({ error: 'confirmation_required', message: '请确认目标节点和清理范围' });
    try {
      const result = await pruneStorage(mode, { expectedHostId, hostRevision });
      addOperation({ action: `storage.prune.${mode}`, status: 'success', detail: `${result.hostId}: ${result.reclaimedMB} MB` });
      return { ok: true, ...result };
    } catch (error) {
      addOperation({ action: `storage.prune.${mode}`, status: 'failed', detail: `${expectedHostId}: ${error.message}` });
      return reply.code(error.statusCode || 502).send({ error: error.code || 'storage_prune_failed', message: error.message,
        partialReclaimed: error.partialReclaimed, outcome: error.partialReclaimed ? '需核对已执行的部分清理，失败不代表自动撤销' : undefined });
    }
  });

  // ---- 细粒度资源清单与逐项删除(镜像 / 卷 / 网络) ----
  fastify.get('/storage/resources', async (request, reply) => {
    try {
      return await listDockerResources();
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: 'resources_list_failed', message: error.message });
    }
  });

  // kind 不设 enum:处理函数自己归一 image|volume|network 并返回 400。
  // 资源可能在前端确认后被新容器引用;服务层一律非强制删除以保护运行中资源与持久数据。
  fastify.delete('/storage/resources/:kind/:id', {
    schema: {
      querystring: { type: 'object', properties: { imageTag: { type: 'string', minLength: 1, maxLength: 512 }, expectedHostId: { type: 'string', minLength: 1, maxLength: 128 } } },
      params: {
        type: 'object',
        required: ['kind', 'id'],
        properties: { kind: { type: 'string', maxLength: 16 }, id: { type: 'string', minLength: 1, maxLength: 200 } },
      },
    },
  }, async (request, reply) => {
    const { kind, id } = request.params;
    if (request.query.expectedHostId && request.query.expectedHostId !== getActiveHostId()) return reply.code(409).send({ error: 'resource_host_changed', message: 'Docker 节点已切换，请刷新资源清单后重新确认' });
    if (kind === 'volume') return reply.code(409).send({error:'storage_review_required',message:'数据卷删除必须先预览并逐项确认名称，请使用存储中心清理流程。'});
    if (!['image', 'volume', 'network'].includes(kind)) {
      return reply.code(400).send({ error: 'unknown_resource_kind', message: `未知资源类型:${kind}` });
    }
    try {
      const result = await removeDockerResource(kind, id, false, request.query.expectedHostId, request.query.imageTag);
      addOperation({ action: `resource.remove.${kind}`, status: 'success', detail: result.untagged || id });
      return { ok: true, ...result };
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: error.code === 'resource_host_changed' ? error.code : 'resource_remove_failed', message: error.message });
    }
  });

  // ---- 数据卷备份:helper 容器 tar 方案,仅命名卷 ----
  fastify.get('/storage/volume-volumes', {
    schema: { querystring: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string', maxLength: 128 } } } },
  }, async (request, reply) => {
    try {
      const project = await findProject(request.query.projectId);
      if (!project) return reply.code(404).send({ error: 'project_not_found', message: '项目不存在或当前不可见' });
      if (!project.managed) return reply.code(403).send({ error: 'project_not_managed', message: '项目尚未加入管理' });
      return { volumes: await listProjectVolumes(project) };
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: 'volume_list_failed', message: error.message });
    }
  });

  fastify.get('/storage/volume-backups', {
    schema: { querystring: { type: 'object', properties: { projectId: { type: 'string', maxLength: 128 } } } },
  }, async (request) => ({ backups: await listBackups(request.query.projectId || '') }));

  // volume 名不设 enum:由服务端校验字符集与 compose 归属。
  fastify.post('/storage/volume-backups', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['projectId', 'volume'],
        properties: { projectId: { type: 'string', maxLength: 128 }, volume: { type: 'string', maxLength: 128 } },
      },
    },
  }, async (request, reply) => {
    try {
      const { projectId, volume } = request.body || {};
      const project = await findProject(projectId);
      if (!project) return reply.code(404).send({ error: 'project_not_found', message: '项目不存在或当前不可见' });
      if (!project.managed) return reply.code(403).send({ error: 'project_not_managed', message: '项目尚未加入管理' });
      const volumes = await listProjectVolumes(project);
      const match = volumes.find((item) => item.name === volume);
      if (!match) return reply.code(404).send({ error: 'volume_not_found', message: 'compose 中未引用该卷' });
      if (match.skip) return reply.code(400).send({ error: 'volume_not_supported', message: match.skip });
      if (match.exists === false) return reply.code(404).send({ error: 'volume_missing', message: '该卷尚未在当前宿主上创建' });
      return await createVolumeBackup(project, volume);
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: 'volume_backup_failed', message: error.message });
    }
  });

  fastify.post('/storage/volume-backups/:id/restore', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } },
  }, async (request, reply) => {
    try {
      return await restoreVolumeBackup(request.params.id);
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: 'volume_restore_failed', message: error.message });
    }
  });

  // 还原演练：不动原卷，把备份解包到一次性临时卷验证可用性（只读安全，无需确认门）
  fastify.post('/storage/volume-backups/:id/verify', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } },
  }, async (request, reply) => {
    try {
      return await verifyVolumeBackup(request.params.id);
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: 'volume_verify_failed', message: error.message });
    }
  });

  fastify.delete('/storage/volume-backups/:id', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } },
  }, async (request, reply) => {
    try {
      return await deleteVolumeBackup(request.params.id);
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: 'volume_backup_delete_failed', message: error.message });
    }
  });

  fastify.get('/storage/volume-backups/:id/download', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } },
  }, async (request, reply) => {
    try {
      return await streamBackupToReply(request.params.id, reply);
    } catch (error) {
      if (reply.raw.headersSent) {
        reply.raw.destroy();
        return reply;
      }
      return reply.code(error.statusCode || 502).send({ error: 'volume_backup_download_failed', message: error.message });
    }
  });

  // ---- 应用模板市场 ----
  fastify.get('/blueprints', async () => ({ blueprints: await listBlueprints() }));

  // ---- 部署预言:up 前静态推演会发生什么(只读,无需确认门) ----
  fastify.post('/deploy-preview', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['projectId'],
        properties: {
          projectId: { type: 'string', maxLength: 128 },
          ai: { type: 'boolean' },
        },
      },
    },
  }, async (request, reply) => {
    try {
      const project = await findProject(request.body?.projectId);
      if (!project) return reply.code(404).send({ error: 'project_not_found', message: '项目不存在或当前不可见' });
      return await previewDeploy(project, { ai: request.body?.ai === true });
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: 'deploy_preview_failed', message: error.message });
    }
  });

  // values 刻意不声明子属性:蓝图变量名由蓝图自己定义,一旦收紧就会被剥空。
  // blueprintId 缺失仍由处理函数返回 missing_blueprint_id,故这里不设 required。
  fastify.post('/blueprints/deploy', {
    schema: {
      body: {
        type: 'object',
        properties: {
          blueprintId: { type: 'string', maxLength: 200 },
          values: { type: 'object' },
          expectedHostId: { type: 'string', minLength: 1, maxLength: 128 },
        },
      },
    },
  }, async (request, reply) => {
    const { blueprintId, values, expectedHostId } = request.body || {};
    if (!blueprintId) return reply.code(400).send({ error: 'missing_blueprint_id', message: '缺少 blueprintId 参数' });
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const controller = new AbortController();
    let output = '';
    let outputTruncated = false;
    let finished = false;
    let child;
    let disconnected = false;
    const stopChild = (candidate) => {
      if (!candidate || finished || typeof candidate.kill !== 'function') return;
      const running = candidate.exitCode === undefined
        ? candidate.killed !== true
        : candidate.exitCode === null && candidate.killed !== true;
      if (running) candidate.kill('SIGTERM');
    };
    const disconnect = () => {
      if (finished || disconnected) return;
      disconnected = true;
      controller.abort();
      stopChild(child);
    };
    const writer = createBoundedSseWriter(reply.raw, { onOverflow: disconnect });
    const send = (type, data) => writer.send({ type, data });
    const appendOutput = (type, value) => {
      const text = String(value);
      outputTruncated ||= output.length + text.length > 65536;
      output = (output + text).slice(-65536);
      for (let offset = 0; offset < text.length && !disconnected; offset += 8192) send(type, text.slice(offset, offset + 8192));
    };
    const finish = async (payload) => {
      if (finished) return;
      send('result', { ...payload, output, outputTruncated });
      finished = true;
      await writer.end();
    };
    reply.raw.once('close', disconnect);
    try {
      const result = await blueprintDeployer(blueprintId, values || {}, {
        expectedHostId, signal: controller.signal,
        onOutput: appendOutput,
        onPhase: phase => send('phase', phase),
        onChild: handle => { child = handle; if (disconnected) stopChild(handle); },
      });
      send('exit', { code: result.code });
      await finish({ ...result, ok: result.code === 0 && result.ok !== false });
    } catch (error) {
      appendOutput('stderr', `${error.message}\n`);
      await finish({ ok: false, message: error.message, error: error.code || 'blueprint_deploy_failed' });
    } finally {
      reply.raw.off('close', disconnect);
    }
  });

  // ---- 健康告警事件配置(与通知配置合并存储) ----
  fastify.get('/notifications/events', async () => {
    const config = getNotificationConfig(false);
    return { events: config.events || getAlertEventConfig().events };
  });

  fastify.put('/notifications/events', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: { events: notificationConfigBody.properties.events },
      },
    },
  }, async (request) => {
    const config = saveNotificationConfig({ events: request.body?.events });
    return { events: config.events || [] };
  });

  // The compatibility endpoint tests a draft just like /personal/notifications/test.
  // Persisting settings requires the dedicated save operation.
  fastify.post('/notifications/test', { schema: { body: notificationConfigBody } }, async (request, reply) => {
    try {
      const result = await sendNotification('ComposeOps 测试通知', '多渠道告警测试。', request.body || {});
      const config = getNotificationConfig(true);
      if (result.skipped) return { ok: false, skipped: true, config, message: '通知未发送：通知功能或所有通知渠道均未启用。' };
      return { ok: true, skipped: false, config, results: result.results || [] };
    } catch (error) {
      return reply.code(502).send({ error: 'notification_failed', message: error.message });
    }
  });

  // ---- 告警事件(EventCenter 数据源) ----
  fastify.get('/alert-events', {
    schema: {
      querystring: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } },
      },
    },
  }, async (request) => {
    return { events: listAlertEvents(request.query?.limit) };
  });

  // id 不声明为 integer:处理函数自己 Number.isInteger 校验并返回 invalid_event_id。
  fastify.patch('/alert-events/:id', {
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 32 } } },
      body: alertEventBody,
    },
  }, async (request, reply) => {
    const id = Number(request.params?.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'invalid_event_id', message: '无效的事件 ID' });
    const { read, muted } = request.body || {};
    const event = updateAlertEvent(id, { read, muted });
    if (!event) return reply.code(404).send({ error: 'event_not_found', message: '事件不存在' });
    return { event };
  });

  // days 越界由处理函数 clamp 到 1..90,schema 只挡非数值类型。
  fastify.post('/alert-events/prune', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: { days: { type: 'number' } },
      },
    },
  }, async (request) => {
    const days = Math.max(1, Math.min(Number(request.body?.days) || 7, 90));
    const result = pruneAlertEvents(days);
    return { ok: true, removed: 0, archived: result.changes, evidenceRetained: true };
  });

  // ---- 守护模式:告警事件的 AI 自动诊断 ----
  fastify.get('/guardian', async () => ({
    enabled: isGuardianEnabled(),
    aiConfigured: !!getAiConfig().apiKey,
  }));

  fastify.put('/guardian', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['enabled'],
        properties: { enabled: { type: 'boolean' } },
      },
    },
  }, async (request) => ({ ok: true, enabled: setGuardianEnabled(request.body?.enabled === true) }));

  // 手动触发单条事件的 AI 诊断(自动触发同样走这里的服务函数,带脱敏与落库)
  fastify.post('/alert-events/:id/diagnose', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 32 } } } },
  }, async (request, reply) => {
    const id = Number(request.params?.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'invalid_event_id', message: '无效的事件 ID' });
    const event = listAlertEvents(200).find((item) => Number(item.id) === id);
    if (!event) return reply.code(404).send({ error: 'event_not_found', message: '事件不存在或已清理' });
    try {
      return await diagnoseAlertEvent(event);
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: 'guardian_diagnosis_failed', message: error.message });
    }
  });
}

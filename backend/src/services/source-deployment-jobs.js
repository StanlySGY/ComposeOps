import { createHash, randomUUID } from 'node:crypto';
import { createBackgroundJob } from '../lib/db.js';
import { createDeploymentJob } from './deployment-jobs.js';
import { getObservedBackgroundJob } from './job-observations.js';
import { emitJobUpdate } from './job-events.js';
import { findProject } from './scanner.js';
import { getActiveHostId, getHost, hostConnectionRevision } from './docker-hosts.js';
import { runRecordedSourceDeployment } from './source-deploy.js';

function identify(projectId, { requestId, expectedHostId, confirmed } = {}) {
  if (confirmed !== true || typeof projectId !== 'string' || !projectId || projectId.length > 200
    || typeof expectedHostId !== 'string' || !expectedHostId || expectedHostId.length > 128
    || (requestId !== undefined && (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)))) {
    throw Object.assign(new Error('源码部署需要有效的请求、项目、节点标识与明确确认'), { statusCode: 400, code: 'SOURCE_REQUEST_INVALID' });
  }
  const id = requestId === undefined ? randomUUID() : `source-${requestId.toLowerCase()}`;
  const fingerprint = requestId === undefined ? null : createHash('sha256').update(JSON.stringify(['source.deploy', projectId, expectedHostId])).digest('hex');
  const previous = () => {
    if (!fingerprint) return null;
    const job = getObservedBackgroundJob(id);
    if (job && (job.type !== 'project.deploy' || job.action !== 'source.deploy' || job.context?.requestFingerprint !== fingerprint)) {
      throw Object.assign(new Error('请求标识已用于不同的源码部署，请核对原任务。'), { statusCode: 422, code: 'SOURCE_REQUEST_REUSED' });
    }
    return job;
  };
  const context = fingerprint ? { requestId: requestId.toLowerCase(), requestFingerprint: fingerprint } : {};
  return { id, context, previous };
}

export function closeUnreceivedSourceDeployment(projectId, input) {
  if (!input?.requestId) throw Object.assign(new Error('关闭请求需要原请求标识'), { statusCode: 400, code: 'SOURCE_REQUEST_INVALID' });
  const request = identify(projectId, input);
  const previous = request.previous();
  if (previous) return previous;
  const job = createBackgroundJob({ id: request.id, type: 'project.deploy', action: 'source.deploy',
    projects: [{ id: projectId, projectName: projectId }],
    context: { ...request.context, hostId: input.expectedHostId, projectId }, unreceived: true });
  emitJobUpdate(job.id, { event: 'done' });
  return job;
}

export async function createSourceDeploymentJob(projectId, input, dependencies = {}) {
  const request = identify(projectId, input);
  const previous = request.previous();
  if (previous) return previous;
  const activeHost = dependencies.getActiveHostId || getActiveHostId;
  const readHost = dependencies.getHost || getHost;
  const revision = dependencies.hostConnectionRevision || hostConnectionRevision;
  const lookup = dependencies.findProject || findProject;
  const deploy = dependencies.runRecordedSourceDeployment || runRecordedSourceDeployment;
  const hostId = input.expectedHostId;
  const changed = () => Object.assign(new Error('源码部署所属节点或连接配置已变化，请核对节点后再操作。'),
    { statusCode: 409, code: 'SOURCE_HOST_CHANGED', executionStarted: false, outcomeUnknown: false });
  if (hostId !== activeHost() || !readHost(hostId)) throw changed();
  const host = readHost(hostId), hostRevision = revision(hostId);
  const assertCurrent = () => {
    if (hostId !== activeHost() || !readHost(hostId) || revision(hostId) !== hostRevision) throw changed();
  };
  const found = await lookup(projectId);
  // A closing request or concurrent creator can win while discovery waits.
  const concurrent = request.previous();
  if (concurrent) return concurrent;
  assertCurrent();
  if (!found || (found.hostId && found.hostId !== hostId)) throw Object.assign(new Error('当前节点未发现该项目'), { statusCode: 404, code: 'SOURCE_PROJECT_NOT_FOUND' });
  if (host.type === 'tcp') throw Object.assign(new Error('TCP 节点不能执行源码部署，请使用本地或 SSH 节点'), { statusCode: 409, code: 'SOURCE_DEPLOY_UNSUPPORTED' });
  if (!found.managed || !found.mountEnabled) throw Object.assign(new Error('项目未纳管或未启用 Compose 目录能力'), { statusCode: 403, code: 'SOURCE_DEPLOY_FORBIDDEN' });
  if (!found.editable) throw Object.assign(new Error('Compose 项目路径不可用，请先检查目录'), { statusCode: 409, code: 'SOURCE_PATH_UNAVAILABLE' });
  const project = { ...found, host };
  return createDeploymentJob({ id: request.id, action: 'source.deploy', project, hostId, hostName: host.name,
    context: { ...request.context, hostRevision },
    execute: options => { assertCurrent(); return deploy(project, { ...options, taskId: request.id, beforeCommand: assertCurrent }); },
  });
}

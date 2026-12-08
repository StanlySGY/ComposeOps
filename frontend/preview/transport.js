import { timingOptions } from '../../backend/src/lib/cron-timing.js';
import { previewLogPolicies } from './storage-log-policies.js';
import { previewSchedule, validateCron, nextRunTime } from '../../backend/src/lib/cron-expression.js';
import product from '../package.json' with { type: 'json' };
import { parseDocument } from 'yaml';
import { at, projects, projectGroups, metrics, inspection, operations, alerts, storage, costReport, resources, marketplaceTemplates, channels, preferences, backups, logs, compose } from './fixtures.js';

import { previewIncidentFetch } from './incidents.js';
import { previewSreFetch } from './sre.js';
import { previewInfrastructure } from './infrastructure.js';
import { parseDotenv } from '../src/lib/dotenv.js';
const clone = (value) => JSON.parse(JSON.stringify(value));
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const unsupported = () => json({ message: '此操作未在离线预览中模拟，请在自己的部署中使用。没有执行任何真实操作。' }, 501);
const aiConfig = () => ({ channels, failoverEnabled: true, apiKey: '••••demo', model: channels[0]?.model || '', baseUrl: channels[0]?.baseUrl || '', systemPrompt: '离线示例：按实际应用的审批流程演示排障。' });
const eventRecords = [{ id: 1, eventType: 'alert', source: 'alert-monitor', title: alerts[0].title, detail: alerts[0].detail, severity: 'warning', status: 'open', assetName: 'knowledge-base', createdAt: at, payload: { projectId: 'knowledge-base', to: '/logs?projectId=knowledge-base&containerId=demo-wiki-api&from=events' } }];
const cronJobs = [];
const cronTarget = { hostId: 'local', hostName: '本机 · 示例', connectionRevision: 'preview-local', engineId: 'preview-engine' };
const cronTypes = {
  'db-backup': { scope: 'all', label: '数据库自动备份', description: '对纳管项目中的数据库执行备份' },
  'prune-safe': { scope: 'host', label: 'Docker 安全清理', description: '清理悬空镜像与未使用构建缓存，保留全部容器和数据卷' },
  'prune-all': { scope: 'host', label: 'Docker 自动深度清理', description: '清理悬空镜像与全部未使用构建缓存，保留全部容器和数据卷' },
  'images-check': { scope: 'all', label: '镜像更新检查', description: '只读检查镜像更新，不拉取或重建容器' },
  'pull-images': { scope: 'all', label: '定时拉取镜像', description: '对可编辑项目拉取镜像' },
  'volume-backup': { scope: 'all', label: '数据卷备份', description: '备份纳管项目的命名卷' },
  inspection: { scope: 'host', label: 'AI 巡检', description: '只读巡检并保存报告' },
};
const enrichCronJob = job => ({ ...job, ...timingOptions({}, job), nextRunAt: job.enabled ? nextRunTime(job.cron, new Date(), job.timezone)?.getTime() : null, typeLabel: cronTypes[job.type]?.label });
const sessions = [];
const histories = new Map();
const jobs = new Map();
const envFiles = new Map();
function previewEnv(projectId, file) {
  const key = `${projectId}:${file}`;
  if (!envFiles.has(key)) envFiles.set(key, { raw: file === '.env.production' ? 'APP_MODE=production\n' : '# 示例环境变量\nTZ=Asia/Shanghai\nAPP_MODE=development\n', version: '1'.padStart(64, '0') });
  return envFiles.get(key);
}
const pending = new Map();
const agentRuns = new Map();
const deploymentReviews = new Map();
let aiRetentionDays = 90;
let lastAiRetention = null;
const aiRetention = () => ({ days: aiRetentionDays, cutoff: new Date(Date.now() - aiRetentionDays * 86400000).toISOString(), counts: { history: 0, usage: 0, plans: 0, executions: 0 }, lastResult: lastAiRetention });
let serial = 1;
const previewHost = { id: 'local', name: '本机 · 示例', type: 'local', active: true, status: 'online', host: 'homelab-demo', port: 2375, group: 'production' };
const sockets = new Set();
function repair() {
  const project = projects[0];
  project.containers[0].state = 'running'; project.containers[0].health = 'healthy'; project.containers[0].status = 'Up (healthy)'; project.status = 'running';
  compose.set(project.id, compose.get(project.id).replace('DB_HOST: db-old', 'DB_HOST: postgres'));
  broadcast();
}
function broadcast() { for (const socket of sockets) if (socket.url.includes('/ws/containers')) socket.message({ type: 'snapshot', projects }); }
function eventStream(frames) { return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''), { headers: { 'Content-Type': 'text/event-stream' } }); }
function agentStream(body, signal, existingRun = null) {
  const executionId = existingRun?.id || 'preview-' + serial++;
  const run = existingRun || { id: executionId, sessionId: body.sessionId, goal: body.message, revision: 0, context: { hostId: 'local', role: body.role || 'auto' } };
  Object.assign(run, { status: 'waiting_approval', revision: run.revision + 1, result: null, checkpoint: { content: '离线模拟任务，等待确认；刷新预览会重置。' } });
  agentRuns.set(executionId, run);
  const history = histories.get(body.sessionId) || [];
  const user = { id: serial++, role: 'user', content: body.message, created_at: at };
  if (!existingRun) history.push(user);
  histories.set(body.sessionId, history);
  let close, abort;
  const stream = new ReadableStream({
    start(controller) {
      let finished = false;
      const emit = frame => { if (!finished) controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n')); };
      close = () => { if (!finished) { finished = true; pending.delete(executionId); signal?.removeEventListener('abort', abort); controller.close(); } };
      const intro = '这是离线预设排障演示，不会调用模型或连接服务器。\n\n示例日志显示 `getaddrinfo ENOTFOUND db-old`。Compose 中数据库服务名为 `postgres`，建议将 `DB_HOST` 修正为 `postgres` 并重建 wiki-api。请确认下面的模拟操作。';
      emit({ type: 'durable_run', runId: run.id, status: run.status });
      emit({ type: 'session_meta', userMessageId: user.id });
      emit({ type: 'tool_executing', tool: 'container.logs', paramsText: '{"containerId":"demo-wiki-api"}' });
      emit({ type: 'tool_result', tool: 'container.logs', success: true, summary: '示例日志：ENOTFOUND db-old', durationMs: 12 });
      emit({ type: 'token', content: intro });
      run.approval = { type: 'confirmation_required', executionId, toolCallId: 'demo-repair', tool: 'compose.up', risk: 'critical', description: '模拟修正 knowledge-base 的 DB_HOST 并重建 wiki-api。仅更新演示数据。', params: { projectId: 'knowledge-base', services: ['wiki-api'] } };
      emit(run.approval);
      const finish = (status, ending) => {
        if (finished) return;
        run.status = status; run.revision++; run.approval = null; run.result = { finalContent: intro + ending };
        emit({ type: 'token', content: ending });
        emit({ type: 'done', status });
        history.push({ id: serial++, role: 'assistant', content: intro + ending, created_at: at });
        close();
      };
      const approve = approved => {
        if (approved) { repair(); emit({ type: 'action_completed', kind: 'mutation', tool: 'compose.up', projectId: projects[0].id, hostId: 'local' }); }
        const ending = approved ? '\n\n模拟修复完成：wiki-api 已恢复运行，数据库连接检查通过。' : '\n\n已拒绝模拟操作，配置与服务状态保持原样。';
        finish(approved ? 'completed' : 'interrupted', ending);
      };
      abort = () => finish('interrupted', '\n\n离线模拟任务已停止，没有执行真实操作。');
      pending.set(executionId, { approve, stop: abort });
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    },
    cancel() { run.status = 'interrupted'; run.approval = null; pending.delete(executionId); signal?.removeEventListener('abort', abort); },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

const servicePreferences = new Map();
function previewServices(path, method, url, body) {
  const hostId = url.searchParams.get('hostId') || body.hostId || 'local';
  if (hostId !== 'local') return json({ message: '示例节点不存在' }, 404);
  const services = projects.flatMap(project => project.containers.map(container => {
    const id = 'docker:' + container.id;
    return {
      id, hostId, runtime: 'docker', runtimeId: container.id, category: 'compose',
      name: container.name, displayName: container.name, projectId: project.id, projectName: project.projectName,
      status: container.state === 'running' ? 'running' : 'stopped', managed: project.managed,
      resources: { cpuPercent: null, memoryBytes: 180 * 1024 ** 2 }, ports: container.ports,
      capabilities: { inspect: true, logs: true, configure: project.editable },
      health: { status: container.health }, source: 'docker', confidence: 'verified', dependencies: [],
      metadata: { service: container.service, containerIds: [container.id] }, ...servicePreferences.get(id),
    };
  }));
  if (method === 'GET' && path === '/service-platform') {
    return json({
      hostId, sampledAt: Date.now(), services, ports: [], partial: true,
      runtimes: [{ runtime: 'docker', status: 'ready' }, { runtime: 'host', status: 'unavailable', reason: '离线预览不连接宿主机服务管理器' }],
      summary: {
        total: services.length, managed: services.filter(s => s.managed).length,
        running: services.filter(s => s.status === 'running').length,
        stopped: services.filter(s => s.status === 'stopped').length, attention: 0,
      },
    });
  }
  if (method === 'GET' && path === '/service-platform/operations') return json({ operations: [] });
  const service = services.find(s => s.id === (url.searchParams.get('id') || body.id));
  if (method === 'GET' && ['/service-platform/detail', '/service-platform/logs'].includes(path)) {
    if (!service) return json({ message: '示例服务不存在' }, 404);
    if (path.endsWith('/detail')) return json(service);
    return json({ text: service.name === 'wiki-api' ? logs : '[INFO] ' + service.name + ' (示例日志)' });
  }
  if (method === 'PUT' && path === '/service-platform/preferences' && service) {
    if (Object.keys(body).some(key => !['id', 'hostId', 'favorite', 'group'].includes(key))) return unsupported();
    const preferences = { ...servicePreferences.get(service.id) };
    if (typeof body.favorite === 'boolean') preferences.favorite = body.favorite;
    if (typeof body.group === 'string') preferences.group = body.group;
    servicePreferences.set(service.id, preferences);
    return json({ ...service, ...preferences });
  }
  return unsupported();
}

export async function previewFetch(input, options = {}) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
  // No native-fetch fallback: unexpected hosts, paths and methods stay offline.
  if (url.origin !== location.origin) return unsupported();
  const path = url.pathname.replace(/^\/api\/v1/, '');
  const method = (options.method || input?.method || 'GET').toUpperCase();
  if (method === 'GET' && /^\/system\/infrastructure(?:\/history|\/storage)?$/.test(path)) return json(previewInfrastructure(path, url.searchParams));
  const incidentResponse = previewIncidentFetch(path, method);
  if (incidentResponse) return incidentResponse;
  let body = {};
  try { body = JSON.parse(options.body || '{}'); } catch { return json({ message: '示例请求格式无效' }, 400); }
  if (path === '/service-platform' || path.startsWith('/service-platform/')) return previewServices(path, method, url, body);
  const sreResponse = previewSreFetch(path, method, body);
  if (sreResponse) return sreResponse;
  if (method === 'GET' && path === '/maintenance/') {
    return json({
      hostId: 'local', settings: { backupPath: '' }, imageCheck: { proxyUrl: '' }, tasks: [], backups: [],
      containers: projects.flatMap(project => project.containers.map(container => ({
        ...container, projectId: project.id, projectName: project.projectName, managed: project.managed,
        updateCheckAvailable: false, updateCheckReason: '离线预览使用示例数据',
      }))),
    });
  }
  if (path === '/projects/groups' && method === 'GET') return json({ groups: projectGroups });
  if (path === '/projects/groups' && method === 'POST') {
    const name = String(body.name || '').trim(); if (!name) return json({ message: '请填写分组名称' }, 400);
    let group = projectGroups.find(g => g.name === name); if (!group) { group = { id: 'demo-group-' + serial++, name, pinned: !!body.pinned }; projectGroups.push(group); } return json(group);
  }
  if (path.startsWith('/projects/groups/')) {
    const id = path.split('/').at(-1), group = projectGroups.find(g => g.id === id);
    if (method === 'DELETE') { const index = projectGroups.findIndex(g => g.id === id); if (index >= 0) projectGroups.splice(index, 1); for (const p of projects) if (p.groupId === id) { p.groupId = null; p.groupName = '未分组'; } return json({ ok: true }); }
    if (method === 'PATCH' && group) { Object.assign(group, body); for (const p of projects) if (p.groupId === id) p.groupName = group.name; return json(group); }
  }
  if ((path === '/projects/management' || path === '/projects/group-assignments') && method === 'PUT') {
    if (body.expectedHostId && body.expectedHostId !== 'local') return json({ message: '节点已变化' }, 409);
    if (path.endsWith('/management')) for (const p of projects) { p.managed = (body.projectIds || []).includes(p.id); p.mountEnabled = p.managed && (body.mountProjectIds || []).includes(p.id); }
    for (const a of body.assignments || []) { const p = projects.find(p => p.id === a.projectId); if (p) { p.groupId = a.groupId; p.groupName = projectGroups.find(g => g.id === a.groupId)?.name || '未分组'; } }
    return json({ ok: true });
  }
  const pid = path.split('/')[2];
  const project = projects.find(item => item.id === pid);
  if (project && path.endsWith('/env') && method === 'PUT') {
    const value = previewEnv(pid, body.file || '.env');
    if (body.expectedVersion && body.expectedVersion !== value.version) return json({ message: '环境变量文件已被其他窗口修改，当前草稿已保留', code: 'ENV_VERSION_CONFLICT' }, 409);
    value.raw = body.raw || ''; value.version = (BigInt('0x' + value.version) + 1n).toString(16).padStart(64, '0');
    return json({ ok: true, version: value.version });
  }
  const reads = {
    '/health': { status: 'ok', docker: 'ok', preview: true },
    '/auth/status': {
      authenticated: true, setupRequired: false,
      principal: { id: 'admin', username: 'admin', displayName: '预览管理员', role: 'admin', enabled: true },
    },
    '/projects': { projects },
    '/events/task-reviews': { reviews: [] },
    '/maintenance/targets': { targets: [] },
    '/projects/standalone-containers': { hostId: 'local', hostName: '本地 Docker', containers: [] },
    '/hosts': { hosts: [previewHost] },
    '/hosts/active': { activeHostId: 'local' },
    '/system/metrics': metrics,
    '/system/capabilities': { shellEnabled: false, compose: true, platform: 'linux', version: product.version, buildRevision: null, preview: true },
    '/personal/preferences': preferences,
    '/personal/notifications': { enabled: false, channels: [] },
    '/personal/updates': { enabled: false, lastResults: [], lastCheck: at },
    '/personal/operations': { operations },
    '/personal/maintenance/usage': storage,
    '/personal/maintenance/ai-retention': aiRetention(),
    '/ops/notifications/events': { events: ['exit', 'oom', 'unhealthy'] },
    '/ops/blueprints': { blueprints: [] },
    '/ops/guardian': { enabled: false },
    '/ops/inspection/overview': inspection,
    '/ops/inspection/reports': { reports: inspection.reports || [] },
    '/metrics/retention-policy': { preview: { deleted30d: 0, compactedRows: 0, rawDays: 7, totalDays: 30 } },
    '/ops/alert-events': { events: alerts },
    '/ops/storage/df': storage,
    '/ops/storage/resources': { ...resources, checkedAt: Date.now() },
    '/ops/storage/volume-backups': { backups },
    '/ops/storage/volume-volumes': { volumes: [{ name: 'cache_data', driver: 'local' }] },
    '/ai/agent/roles': { roles: [
      { id: 'auto', label: '自动分配', description: '按明确意图进行确定性路由；不确定时交给规划师' },
      { id: 'planner', label: '规划师', description: '拆解任务并协调只读诊断与执行' },
      { id: 'validator', label: '验证员', description: '只读检查与结果核验', safety: '只读工具集' },
    ] },
    '/ops/storage/overview': (() => {
      const containers = projects.flatMap(project => project.containers.map(container => ({
        containerId: container.id, name: container.name, projectId: project.id, projectName: project.projectName,
        writableBytes: 0, state: 'ready',
      })));
      return {
        hostId: 'local', hostName: '本机 · 示例', engineId: 'preview-engine', revision: 'preview-local',
        capacityBudget: { partial: false, reservations: ['held','unknown','released','reconciled'].map((state, index) => ({
          id: 'preview-reservation-' + index, hostId: 'local', engineId: 'preview-engine', state,
          taskId: 'preview-task-' + index, operation: ['volume.backup','source.deploy','backup.restore','business.restore'][index],
          createdAt: Date.now() - index * 60000, evidence: {}, entries: [{ purpose: '示例归档目录', bytes: 512 * 1024 ** 2,
            filesystem: 'a'.repeat(64), sample: { path: '/example/backups', availableBytes: 8 * 1024 ** 3, collectedAt: Date.now() - 60000 } }],
        })) },
        scannedAt: Date.now(), scanVersion: 'preview-only', disks: { disks: metrics.disk.map(disk => ({ ...disk, mountpoint: disk.mount })) },
        usage: { status: 'pending' }, native: {
          status: 'unavailable', reason: '离线预览不连接宿主机目录采集器',
          docker: { engineId: 'preview-engine', dockerRoot: '/var/lib/docker', logs: [], containerCount: containers.length, bindMounts: [] },
        },
        images: resources.images, volumes: resources.volumes, networks: resources.networks,
        paths: [], containers, backups, backupLimit: 500, backupBytes: backups.reduce((sum, item) => sum + item.bytes, 0),
        recommendations: [], warnings: [], sources: [
          { kind: 'docker', source: 'fictional-preview', scope: 'example-inventory', hostId: 'local', collectedAt: Date.now(), complete: true, status: 'ready' },
          { kind: 'host', source: 'not-connected', scope: 'host-directories', hostId: 'local', collectedAt: null, complete: false, status: 'unavailable' },
        ],
      };
    })(),
    '/ops/storage/analysis': { logPolicies: previewLogPolicies(), hostId: 'local', revision: 'preview-local', usage: { status: 'unavailable', message: '离线预览不采集真实宿主容量' }, native: { status: 'ready', reason: '以下目录数据为离线示例，不是当前主机采样', directories: [{ category: 'application', path: '/home/demo/.local/state/composeops', status: 'ready', bytes: 2.4 * 1024 ** 3, entries: 240, inaccessible: 0, truncated: false, topDirectories: [{ name: 'agent-event-archive', path: '/home/demo/.local/state/composeops/agent-event-archive', bytes: 1.2 * 1024 ** 3, files: 12 }, { name: 'maintenance', path: '/home/demo/.local/state/composeops/maintenance', bytes: 768 * 1024 ** 2, files: 8 }, { name: 'host-metrics', path: '/home/demo/.local/state/composeops/host-metrics', bytes: 128 * 1024 ** 2, files: 2 }], topDirectoriesOmittedBytes: 0, largest: [] }], docker: { engineId: 'preview-engine', dockerRoot: '/var/lib/docker', logs: [], containerCount: 0, bindMounts: [], complete: true } }, sources: [{ kind: 'container-logging', source: 'fictional-preview', scope: 'bounded-container-log-config', hostId: 'local', collectedAt: Date.now(), complete: false, status: 'partial' }, { kind: 'directories', source: 'fictional-preview', scope: 'fixed-roots-bounded', hostId: 'local', collectedAt: Date.now(), complete: true, status: 'ready' }], containers: [], containerState: 'ready', volumes: [] },
    '/ops/storage/cleanup/history': { operations: [] },
    '/ai/config': aiConfig(),
    '/ai/sessions': { sessions },
    '/ai/history': { history: histories.get(Number(url.searchParams.get('sessionId'))) || [], hasMore: false },
    '/ai/agent/memories': { memories: [] },
    '/ai/agent/executions': { plans: [], executions: [] },
    '/ai/agent/usage': { days: 30, totals: { calls: 0, sessions: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, models: [], daily: [] },
    '/ai/agent/audit-events': { events: [] },
    // The offline preview never starts real Agent background work; expose a truthful empty task center.
    '/ai/agent/tasks': { tasks: [] },
    '/ai/agent/feedback': { feedback: [] },
    '/jobs': { jobs: [...jobs.values()] },
    '/ops-tickets': { tickets: [], stats: { open: 0, blocked: 0, review: 0, terminal: 0 } },
    '/ops-tickets/worker/status': { running: false, mode: 'disabled' },
    '/cron': { jobs: cronJobs.map(enrichCronJob), types: cronTypes, targets: [cronTarget], currentTarget: cronTarget, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, '/cron/history': { history: [] },
    '/gitops': { repos: [] }, '/gitops/drift': { repos: [], summary: {} },
    '/metrics/alerts': { alerts: [] }, '/metrics/historical': { data: [], metrics: [] },
    '/system/mcp': { enabled: false, mode: 'readonly', tokenConfigured: false, tools: [], endpoints: {} },
    '/projects/mount-plan': { projects, summary: { total: 4, managed: 3, operable: 3, unmanaged: 1 }, mounts: [], pendingProjects: [], unsupportedProjects: [], parentSuggestions: [] },
    '/events/events': { events: eventRecords.filter(event => ['eventType', 'status', 'severity'].every(key => !url.searchParams.get(key) || event[key] === url.searchParams.get(key))) },
    '/events/events/stats': { stats: { total: eventRecords.length, open: eventRecords.filter(event => event.status === 'open').length, byType: { alert: eventRecords.length }, bySeverity: { warning: eventRecords.length }, byStatus: Object.fromEntries(['open', 'acknowledged', 'resolved', 'closed'].map(status => [status, eventRecords.filter(event => event.status === status).length])) } },
    '/workflows/definitions': { definitions: [] }, '/workflows/instances': { instances: [] },
    '/cmdb/assets': { assets: [], total: 0 }, '/cmdb/topology': { nodes: [], edges: [] },
    '/cost-analysis/report': costReport, '/cost-analysis/trends': costReport.trends,
    '/cost-analysis/suggestions': { suggestions: [] },
    '/marketplace/stats': { totalBuiltin: 3, totalCommunity: 0, totalCustom: 1, totalFavorites: marketplaceTemplates.filter(t => t.favorited).length, categories: ['Web', 'Database', 'DevOps', 'Custom'], communityAvailable: false },
  };
  if (path.startsWith('/events/events/') && method === 'PATCH') {
    const event = eventRecords.find(item => String(item.id) === path.split('/').pop());
    if (!event) return json({ message: '示例事件不存在' }, 404);
    if (['open', 'acknowledged', 'resolved', 'closed'].includes(body.status)) event.status = body.status;
    return json({ event });
  }
  if (path === '/cron/preview' && method === 'GET') {
    try { return json(previewSchedule(url.searchParams.get('cron'), new Date(), url.searchParams.get('timezone') || undefined)); }
    catch (error) { return json({ message: error.message }, 400); }
  }
  if (path === '/cron' && method === 'POST') {
    try { validateCron(body.cron); timingOptions(body); } catch (error) { return json({ message: error.message }, 400); }
    if (!body.name?.trim() || !cronTypes[body.type]) return json({ message: '请填写名称并选择任务类型' }, 400);
    const job = { ...timingOptions(body), name: body.name.trim().slice(0, 60), cron: body.cron.trim(), type: body.type, enabled: body.enabled !== false, id: 'demo-cron-' + serial++, createdAt: Date.now() };
    job.scope = body.scope || (body.projectId ? 'project' : cronTypes[body.type].scope);
    if (job.scope === 'project') {
      const project = projects.find(item => item.id === body.projectId && item.managed && item.hostId === body.hostId);
      if (!project || !['db-backup', 'volume-backup', 'pull-images'].includes(body.type)) return json({ message: '示例项目范围无效' }, 400);
      job.target = { ...cronTarget, projectId: project.id, projectName: project.projectName };
    } else if (job.scope === 'host') job.target = { ...cronTarget };
    cronJobs.push(job); return json(enrichCronJob(job));
  }
  if (path.startsWith('/cron/') && ['PUT', 'DELETE'].includes(method)) {
    const job = cronJobs.find(item => item.id === pid);
    if (!job) return json({ message: '示例任务不存在' }, 404);
    if (method === 'PUT') {
      try { if (body.cron !== undefined) validateCron(body.cron); timingOptions(body, job); }
      catch (error) { return json({ message: error.message }, 400); }
      if (body.type !== undefined && !cronTypes[body.type]) return json({ message: '未知任务类型' }, 400);
      Object.assign(job, timingOptions(body, job));
      if (body.name !== undefined) job.name = String(body.name).trim().slice(0, 60) || job.name;
      if (body.cron !== undefined) job.cron = String(body.cron).trim();
      if (body.type !== undefined) job.type = body.type;
      if (body.enabled !== undefined) job.enabled = Boolean(body.enabled);
      return json(enrichCronJob(job));
    }
    cronJobs.splice(cronJobs.indexOf(job), 1);
    return json({ ok: true });
  }
  if (path === '/marketplace/templates/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const source = url.searchParams.get('source');
    const category = url.searchParams.get('category');
    return json({ results: marketplaceTemplates.filter(t => (!q || `${t.name} ${t.description} ${t.category}`.toLowerCase().includes(q)) && (!source || source === 'all' || (source === 'builtin' ? !/^(custom|community)-/.test(t.id) : t.id.startsWith(source + '-'))) && (!category || category === 'all' || t.category === category) && (url.searchParams.get('onlyFavorites') !== 'true' || t.favorited)) });
  }
  if (path.startsWith('/marketplace/favorites/') && ['POST', 'DELETE'].includes(method)) {
    const template = marketplaceTemplates.find(t => t.id === path.split('/').pop());
    if (!template) return json({ message: '示例模板不存在' }, 404);
    template.favorited = method === 'POST';
    return json({ ok: true });
  }
  if (method === 'GET') {
    if (path in reads) return json(clone(reads[path]));
    if (path.startsWith('/jobs/') && jobs.has(pid)) return json(jobs.get(pid));
    if (project) {
      if (path === '/projects/' + pid) return json(project);
      if (path.endsWith('/compose')) return json({ hostId: 'local', content: compose.get(pid), filePath: project.composeFiles[0], path: project.composeFiles[0], fileIndex: 0 });
      if (path.endsWith('/backups')) return json({ backups: [] });
      if (path.endsWith('/activity')) return json({ activity: [], operations: [], backups: [] });
      if (path.endsWith('/updates')) return json({ results: [], updates: [], images: [], hasUpdate: false });
      if (path.endsWith('/webui')) return json({ links: [], urls: [] });
      if (path.endsWith('/env/files')) return json({ files: ['.env', '.env.production'].map(name => ({ name, exists: true })) });
      if (path.endsWith('/env')) { const file = url.searchParams.get('file') || '.env', value = previewEnv(pid, file); return json({ ...value, entries: parseDotenv(value.raw), exists: true, file, path: project.workingDir + '/' + file }); }
      if (path.endsWith('/db-dump')) return json({ targets: [] });
      if (path.endsWith('/stats/stream')) return eventStream([{ type: 'stats', containers: metrics.containers.filter(c => c.projectId === pid) }]);
    }
    if (path.endsWith('/compaction')) return json({ compactedBeforeId: 0, summary: '' });
  }
  if (path === '/cost-analysis/snapshot' && method === 'POST') { const snapshot = { ...costReport.summary, timestamp: Date.now() }; costReport.trends.push(snapshot); return json(snapshot); }
  if (path.startsWith('/ops/storage/resources/') && method === 'DELETE') {
    if (url.searchParams.get('expectedHostId') !== resources.hostId) return json({ error: 'resource_host_changed', message: '示例节点已切换，请刷新后重试' }, 409);
    const [, , , , kind, rawId] = path.split('/');
    const key = { image: 'images', volume: 'volumes', network: 'networks' }[kind];
    const id = decodeURIComponent(rawId || '');
    const row = resources[key]?.find(item => (kind === 'volume' ? item.name : item.id) === id);
    if (!row) return json({ message: '示例资源不存在' }, 404);
    if (row.inUse || row.builtin || (kind === 'volume' && !row.orphan) || (kind === 'network' && !row.unused)) return json({ message: '资源仍被引用，拒绝删除' }, 409);
    if (kind === 'image') {
      const tag = url.searchParams.get('imageTag');
      if (tag) {
        if (!row.tags.includes(tag) || row.tags.length < 2 || /rollback|backup/i.test(tag))
          return json({ message: '标签已变化或受保护，请重新核对' }, 409);
        row.tags = row.tags.filter(item => item !== tag);
        return json({ ok: true, untagged: tag, kind, id });
      }
      if (row.tags.length > 1 || row.tags.some(tag => /rollback|backup/i.test(tag)))
        return json({ message: '请逐项核对镜像标签' }, 409);
    }
    resources[key] = resources[key].filter(item => item !== row);
    return json({ ok: true, removed: true, kind, id });
  }
  if (path === '/ai/agent/execute-stream' && method === 'POST') return agentStream(body, options.signal);
  const sessionTaskMatch = path.match(/^\/ai\/agent\/sessions\/(\d+)\/(runs|operations)$/);
  if (sessionTaskMatch && method === 'GET') {
    return json(sessionTaskMatch[2] === 'operations' ? { operations: [] } : { runs: [...agentRuns.values()].filter(run => Number(run.sessionId) === Number(sessionTaskMatch[1])) });
  }
  const agentRunMatch = path.match(/^\/ai\/agent\/runs\/([^/]+)(\/stop|\/resume)?$/);
  if (agentRunMatch) {
    const run = agentRuns.get(agentRunMatch[1]);
    if (!run) return json({ message: '该模拟任务不存在，预览刷新后会重置。' }, 404);
    if (method === 'GET' && !agentRunMatch[2]) return json({ run, effects: [], events: [] });
    if (method === 'POST' && agentRunMatch[2] === '/resume') {
      if (run.revision !== body.revision || !['failed', 'interrupted'].includes(run.status)) return json({ message: '模拟任务状态已变化，请刷新后重试。' }, 409);
      // Detached simulated execution waits for a fresh approval in the task panel.
      void agentStream({ sessionId: run.sessionId, message: run.goal, role: run.context.role }, null, run).arrayBuffer().catch(() => {});
      return json({ run });
    }
    if (method === 'POST' && agentRunMatch[2] === '/stop') {
      const controls = pending.get(run.id);
      if (!controls) return json({ message: '该模拟任务已经结束，请刷新状态。' }, 409);
      controls.stop(); return json({ run });
    }
  }
  if (path === '/ai/agent/approve' && method === 'POST') {
    const respond = pending.get(body.executionId);
    if (!respond) return json({ message: '该演示审批已结束，请重新发起。' }, 409);
    respond.approve(body.approved === true); return json({ ok: true });
  }
  if (path === '/ai/agent/sessions' && method === 'POST') {
    const sessionId = serial++; sessions.unshift({ sessionId, title: '新的演示会话', kind: 'agent', createdAt: at, updatedAt: at });
    return json({ sessionId });
  }
  if (path === '/ai/logs' && method === 'POST') return json({ logs, count: 3 });
  if (path === '/ai/agent/approval-mode' && method === 'POST') return json({ mode: body.mode });
  if (path === '/ai/history' && method === 'DELETE') { histories.delete(Number(url.searchParams.get('sessionId'))); return json({ ok: true }); }
  if (path === '/ai/agent/feedback' && method === 'POST') return json({ ok: true });
  if (path.startsWith('/ai/channels/')) {
    const id = path.split('/')[3];
    const channel = channels.find(c => c.id === id);
    if (method === 'PUT') {
      // Keys are always fictional. Entered URLs remain inert strings in page memory.
      const value = { ...body, id, apiKey: '••••demo', hasApiKey: true, revision: 'demo-' + serial++ };
      if (channel) Object.assign(channel, value); else channels.push(value);
      return json({ channel: value, order: channels.map(c => c.id) });
    }
    if (channel && path.endsWith('/reveal-key')) return json({ apiKey: 'demo-key-not-a-real-credential' });
    if (channel && method === 'DELETE') { channels.splice(channels.indexOf(channel), 1); return json(aiConfig()); }
  }
  if (path === '/hosts/local/ping' && method === 'POST') {
    const containers = projects.flatMap(project => project.containers);
    Object.assign(previewHost, { latencyMs: 1, containerCount: containers.length, runningCount: containers.filter(c => c.state === 'running').length });
    return json({ ok: true, latencyMs: 1, host: previewHost });
  }
  if (path === '/hosts/local/group' && method === 'PATCH') {
    previewHost.group = body.group;
    return json({ id: 'local', group: body.group });
  }
  if (path === '/hosts/active' && method === 'PUT' && body.hostId === 'local') return json({ ok: true, activeHostId: 'local' });
  if (path === '/ai/channels/order' && method === 'POST') { const ordered = body.ids.map(id => channels.find(c => c.id === id)).filter(Boolean); channels.splice(0, channels.length, ...ordered); return json({ ok: true }); }
  if (path === '/ai/fetch-models' && method === 'POST') return json({ models: ['demo-tool-model', 'demo-backup-model'] });
  if (path === '/ai/config' && method === 'POST') return json(aiConfig());
  const sourcePath = path.match(/^\/projects\/([^/]+)\/source-deploy(\/receipt\/close)?$/);
  if (sourcePath && method === 'POST') {
    const projectId = decodeURIComponent(sourcePath[1]), closing = !!sourcePath[2];
    if (body.confirmed !== true || typeof body.expectedHostId !== 'string' || !body.expectedHostId
      || (closing && !body.requestId) || (body.requestId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId))) {
      return json({ error: 'SOURCE_REQUEST_INVALID', message: '需要有效的原请求标识、节点与明确确认' }, 400);
    }
    const requestId = body.requestId?.toLowerCase(), id = requestId ? 'source-' + requestId : 'demo-source-' + serial++;
    let job = jobs.get(id);
    if (job && (job.action !== 'source.deploy' || job.context.projectId !== projectId || job.context.hostId !== body.expectedHostId)) {
      return json({ error: 'SOURCE_REQUEST_REUSED', message: '请求标识已用于不同的源码部署' }, 422);
    }
    if (!job) {
      const sourceProject = projects.find(item => item.id === projectId);
      if (!closing) {
        if (body.expectedHostId !== 'local') return json({ error: 'SOURCE_HOST_CHANGED', message: '示例目标节点已变化' }, 409);
        if (!sourceProject) return json({ error: 'SOURCE_PROJECT_NOT_FOUND', message: '未发现该示例项目' }, 404);
        if (!sourceProject.managed || !sourceProject.editable) return json({ error: 'SOURCE_DEPLOY_FORBIDDEN', message: '示例项目未开放源码部署' }, 403);
      }
      const message = closing ? '该请求已关闭，所选项目均未执行。迟到的同标识请求不会启动任务。' : '离线模拟源码部署完成，未连接 Git 或 Docker。';
      const status = closing ? 'interrupted' : 'success';
      job = { id, type: 'project.deploy', action: 'source.deploy', status, total: 1, completed: closing ? 0 : 1,
        context: { requestId, hostId: body.expectedHostId, projectId, projectName: sourceProject?.projectName || projectId },
        result: closing ? { ok: false, requestClosed: true, executionStarted: false, outcomeUnknown: false, notExecutedProjectIds: [projectId], message } : { ok: true, message },
        items: [{ projectId, projectName: sourceProject?.projectName || projectId, status, output: message, exitCode: closing ? null : 0 }] };
      jobs.set(id, job);
    }
    return closing ? json(job) : eventStream([{ type: 'job', data: { jobId: id, ...job.context } }, { type: 'result', data: job.result }, { type: 'exit', data: { code: job.items[0].exitCode } }]);
  }
  if (path === '/jobs/receipts/close' && method === 'POST') {
    const id = 'batch-' + body.requestId;
    if (!body.confirmed || !body.requestId) return json({ message: '需要原请求标识和明确确认' }, 400);
    if (jobs.has(id)) return json(jobs.get(id));
    const ids = [...new Set(body.projectIds)];
    const message = '该请求已关闭，所选项目均未执行。迟到的同标识请求不会启动任务。';
    const job = { id, type: 'project.batch', action: body.action, status: 'interrupted', total: ids.length, completed: 0,
      context: { hostId: body.expectedHostId, requestId: body.requestId },
      result: { ok: false, outcomeUnknown: false, executionStarted: false, requestClosed: true, notExecutedProjectIds: ids, message },
      items: ids.map(projectId => ({ projectId, projectName: projectId, status: 'interrupted', output: message, exitCode: null })) };
    jobs.set(id, job); return json(job);
  }
  if (path === '/jobs' && method === 'POST') {
    const id = body.requestId ? 'batch-' + body.requestId : 'demo-job-' + serial++;
    if (jobs.has(id)) return json(jobs.get(id));
    if (body.expectedHostId && body.expectedHostId !== 'local') return json({ code: 'BATCH_HOST_CHANGED', message: '目标节点已变化' }, 409);
    const selected = projects.filter(p => body.projectIds?.includes(p.id));
    if (!['up', 'stop', 'restart'].includes(body.action)) return unsupported();
    for (const p of selected) { p.status = body.action === 'stop' ? 'stopped' : 'running'; for (const c of p.containers) { c.state = body.action === 'stop' ? 'exited' : 'running'; c.health = body.action === 'stop' ? '' : 'healthy'; } }
    const job = { id, type: 'project.batch', context: { hostId: 'local', requestId: body.requestId }, action: body.action, status: 'success', total: selected.length, completed: selected.length, items: selected.map(p => ({ projectId: p.id, projectName: p.projectName, status: 'success', output: '模拟操作完成，未连接 Docker。', exitCode: 0 })) };
    jobs.set(id, job); broadcast(); return json(job);
  }
  if (path === '/personal/maintenance/ai-retention' && method === 'PUT') {
    if (!Number.isInteger(body.days) || body.days < 7 || body.days > 3650) return json({ message: '请输入 7–3650 天' }, 400);
    aiRetentionDays = body.days; return json(aiRetention());
  }
  if (path === '/personal/maintenance/ai-retention/prune' && method === 'POST') {
    if (body.days !== aiRetentionDays) return json({ message: '期限已变化，请重新预览' }, 409);
    lastAiRetention = { ...aiRetention(), at: new Date().toISOString() }; return json(aiRetention());
  }
  if (project && path.endsWith('/deployment-review') && method === 'POST') {
    const token = 'offline-review-' + serial++;
    const content = compose.get(pid);
    deploymentReviews.set(token, { pid, content });
    const document = parseDocument(content);
    return json({ token, projectId: pid, projectName: project.projectName, hostId: 'local', files: project.composeFiles,
      content, expiresAt: Date.now() + 900000,
      issues: [...document.errors.map(error => ({ level: 'error', message: error.message })), { level: 'warn', message: '离线预览模拟合并配置，未运行 Docker。' }],
      preview: { added: [], removed: [], changed: [], restarted: [], portConflicts: [] } });
  }
  if (path === '/ops/deploy-preview' && method === 'POST') return json({ summary: { create: 0, recreate: 0, keep: 1, pulls: 0, conflicts: 0, orphan: 0 }, pullsNeeded: [], conflicts: [], volumeRisks: [], bindRisks: [], services: [], aiSummary: '离线宿主检查完成，仅使用示例数据。' });
  if (project && path.endsWith('/actions') && method === 'POST' && body.reviewToken) {
    const reviewed = deploymentReviews.get(body.reviewToken);
    if (!reviewed || reviewed.pid !== pid || reviewed.content !== compose.get(pid)) return json({ message: '配置已变化，本次未部署，请重新评审' }, 409);
    deploymentReviews.delete(body.reviewToken);
    return eventStream([{ type: 'stdout', data: '离线部署模拟完成，没有启动真实容器。' }, { type: 'exit', data: { code: 0 } }]);
  }
  if (project && path.endsWith('/compose/validate') && method === 'POST') {
    const document = parseDocument(body.content || '');
    return json({ valid: !document.errors.length, issues: [...document.errors.map(error => ({ level: 'error', message: error.message })), { level: 'warn', message: '离线预览仅检查 YAML 语法，未运行 docker compose config。' }] });
  }
  if (project && path.endsWith('/compose') && method === 'PUT') { compose.set(pid, body.content); return json({ ok: true, content: body.content }); }
  if (project && path.endsWith('/compose/preview')) return json({ preview: { added: [], removed: [], changed: [], restarted: [], portConflicts: [], unchanged: project.containers.map(c => ({ service: c.service })), warnings: ['仅保存演示内存，刷新后重置'] } });
  if (project && path.endsWith('/preferences')) { Object.assign(project, body); return json(project); }
  if (path === '/personal/preferences' && method === 'PUT') { Object.assign(preferences, body); return json(preferences); }
  if (path.includes('/volume-backups/') && path.endsWith('/verify') && method === 'POST') { Object.assign(backups[0], { verifyStatus: 'verified', verifyAt: at.slice(0, -1), verifyFiles: 128 }); return json({ ok: true, status: 'verified', files: 128, durationMs: 100, message: '离线模拟校验完成', backup: backups[0] }); }
  window.__previewUnsupported?.push(method + ' ' + path);
  return unsupported();
}

class PreviewSocket extends EventTarget {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url) {
    super(); this.url = String(url); this.readyState = 0; sockets.add(this);
    queueMicrotask(() => {
      if (this.readyState === 3) return;
      this.readyState = 1; const event = new Event('open'); this.onopen?.(event); this.dispatchEvent(event);
      if (this.url.includes('/ws/containers')) this.message({ type: 'snapshot', projects });
      if (this.url.includes('/ws/logs')) for (const line of logs.trim().split('\n')) this.message({ type: line.includes('ERROR') ? 'stderr' : 'stdout', data: line });
      if (this.url.includes('/ws/aggregated-logs')) for (const line of logs.trim().split('\n')) this.message({ type: 'line', data: { type: 'stdout', container: 'wiki-api', data: line } });
    });
  }
  message(value) { if (this.readyState !== 1) return; const event = new MessageEvent('message', { data: JSON.stringify(clone(value)) }); this.onmessage?.(event); this.dispatchEvent(event); }
  send(payload) {
    // Mirror the read-only log heartbeat without opening a network transport.
    if (/\/ws\/(logs|aggregated-logs)/.test(this.url) && payload === '{"type":"ping"}') this.message({ type: 'pong' });
  }
  close() { if (this.readyState === 3) return; this.readyState = 3; sockets.delete(this); const event = new Event('close'); this.onclose?.(event); this.dispatchEvent(event); }
}
export function installPreviewTransport() {
  window.__previewUnsupported = [];
  window.fetch = previewFetch;
  window.WebSocket = PreviewSocket;
  window.EventSource = class { constructor() { throw new Error('离线预览不连接事件服务器'); } };
  try { localStorage.setItem('composeops:onboarding-dismissed', '1'); } catch { /* private mode */ }
  // Keep direct export/download links from navigating to non-existent backend routes.
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (link && new URL(link.href, location.href).pathname.startsWith('/api/')) {
      event.preventDefault(); window.dispatchEvent(new CustomEvent('composeops:runtime-error', { detail: { message: '离线预览不提供真实数据导出，请在自己的部署中使用。' } }));
    }
  }, true);
}

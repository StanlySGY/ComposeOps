import teamRoutes from './routes/team.js';
import { getPrincipal } from './lib/auth.js';
import { stopAllAgentRuns } from './services/agent/runs.js';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import path from 'path';
import { fileURLToPath } from 'url';
import { registerFrontendStatic } from './lib/frontend-static.js';
import serviceRoutes from './routes/services.js';
import maintenanceRoutes from './routes/maintenance.js';
import fullBackupRoutes from './routes/full-backup.js';
import projectRoutes from './routes/projects.js';
import aiRoutes from './routes/ai.js';
import agentRoutes from './routes/agent.js';
import systemRoutes from './routes/system.js';
import servicePlatformRoutes from './routes/service-platform.js';
import wsRoutes from './routes/ws.js';
import authRoutes from './routes/auth.js';
import personalRoutes from './routes/personal.js';
import jobRoutes from './routes/jobs.js';
import hostRoutes from './routes/hosts.js';
import opsRoutes from './routes/ops.js';
import inspectionRoutes from './routes/inspection.js';
import cronRoutes from './routes/cron.js';
import metricsRoutes from './routes/metrics.js';
import gitopsRoutes from './routes/gitops.js';
import marketplaceRoutes from './routes/marketplace.js';
import costAnalysisRoutes from './routes/cost-analysis.js';
import cmdbRoutes from './routes/cmdb.js';
import workflowRoutes from './routes/workflow.js';
import eventCenterRoutes from './routes/event-center.js';
import opsTicketRoutes from './routes/ops-tickets.js';
import stateHistoryRoutes from './routes/state-history.js';
import mcpRoutes from './routes/mcp.js';
import { listHosts, getActiveHostId, getDockerForHost } from './services/docker-hosts.js';
import { isAuthenticated, isConfigured, setPassword, validateOrigin } from './lib/auth.js';
import { stopAlertMonitor } from './services/alert-monitor.js';
import { stopHealthAlerter } from './services/health-alerter.js';
import { stopCronScheduler } from './services/cron-scheduler.js';
import { closeAllWorkspaceRunners } from './services/compose-workspace.js';
import { stopAllGitOpsWatchers } from './services/gitops.js';
import { stopStateRecorder } from './services/container-events.js';
import incidentRoutes from './routes/incidents.js';
import sreRoutes from './routes/sre.js';
import { stopSreRuntime } from './services/sre-runtime.js';
import { stopIncidentObserver } from './services/incident-observer.js';
import platformMonitorRoutes from './routes/platform-monitor.js';
import telemetryRoutes from './routes/telemetry.js';
import serviceMetadataRoutes from './routes/service-metadata.js';
import knowledgeRoutes from './routes/knowledge.js';
import guardianRoutes from './routes/guardian.js';
import { stopPlatformMonitor } from './services/sre-platform.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 默认不信任任意来源的 X-Forwarded-*；需要代理时可填写 1 或逗号分隔的可信代理 IP/CIDR。 */
function resolveTrustProxy(value = process.env.TRUST_PROXY) {
  const raw = String(value ?? '').trim();
  if (!raw || /^(0|false|off|no)$/i.test(raw)) return false;
  if (/^(1|true|yes|all)$/i.test(raw)) return true;
  const proxies = raw.split(',').map((item) => item.trim()).filter(Boolean);
  return proxies.length ? proxies : false;
}

/** 无需登录即可访问的认证端点(状态查询/首次设置/登录)。 */
const PUBLIC_AUTH_PATHS = ['/api/v1/auth/status', '/api/v1/auth/setup', '/api/v1/auth/login'];

/**
 * 组装 Fastify 应用但不监听端口,便于 fastify.inject() 做路由级测试。
 * 端口监听与后台任务启动留给 index.js,保持"构建"与"运行"分离。
 * @param {Object} [options]
 * @param {boolean|Object} [options.logger] 传 false 可在测试里静音日志
 * @returns {Promise<import('fastify').FastifyInstance>}
 */
export async function buildApp({ logger = { level: process.env.LOG_LEVEL || 'info' } } = {}) {
  const fastify = Fastify({
    trustProxy: resolveTrustProxy(),
    logger,
  });

  // 实时日志与终端共享同一认证边界。
  await fastify.register(websocket, {
    options: { maxPayload: 10 * 1024 * 1024 },
  });

  // dockerode 实例挂载到 fastify 上供 ws 路由使用
  fastify.decorate('docker', getDockerForHost(getActiveHostId()));

  fastify.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.EMBED_MODE === '1') {
      // 跨域嵌入模式:允许被任意页面 iframe,放开跨源 WebSocket 连接。
      // 牺牲点击劫持防护,只该在面板本身另有网络隔离时使用。
      reply.header('Content-Security-Policy', "default-src 'self'; connect-src 'self' ws: wss: https:; img-src 'self' data: https: blob:; media-src 'self' https:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; worker-src 'self' blob:; frame-ancestors *;");
    } else {
      // 默认收紧:X-Frame-Options DENY、script-src 不放 unsafe-inline ——
      // 面板有 Shell/容器控制能力,点击劫持与注入面必须收紧。
      reply.header('X-Frame-Options', 'DENY');
      reply.header('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' data: https:; media-src 'self' https:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self' blob:");
    }
    return payload;
  });

  if (!isConfigured() && process.env.ADMIN_PASSWORD) {
    setPassword(process.env.ADMIN_PASSWORD);
  }

  fastify.addHook('onRequest', async (request, reply) => {
    const pathname = request.url.split('?')[0];
    // The router accepts encoded static path segments. Authorize its matched
    // route, never just the raw URL; keep raw-prefix protection for unknown paths.
    const routePath = request.routeOptions?.url || pathname;
    const protectedPath = [routePath, pathname].some(value => value.startsWith('/api/v1/') || value.startsWith('/ws/'));
    const publicAuthPath = PUBLIC_AUTH_PATHS.includes(routePath);
    // GitOps webhook 有独立的 token 校验(未配置 token 时端点直接 403),不走会话认证。
    const gitopsWebhookPath = routePath === '/api/v1/gitops/webhook/:id';
    if (protectedPath && !publicAuthPath && !gitopsWebhookPath && !isAuthenticated(request)) {
      return reply.code(401).send({ error: 'unauthorized', message: '请先登录' });
    }
    request.principal = getPrincipal(request);
    if (protectedPath && !publicAuthPath && !gitopsWebhookPath && request.principal?.role !== 'admin') {
      const memberAllowed = routePath.startsWith('/api/v1/team/') || ['/api/v1/auth/logout', '/api/v1/auth/password'].includes(routePath);
      if (!memberAllowed) return reply.code(403).send({ error: 'admin_required', message: '该功能仅管理员可用，请在成员工作台管理授权项目' });
    }
    if ((routePath.startsWith('/ws/') || pathname.startsWith('/ws/')) && !validateOrigin(request)) {
      return reply.code(403).send({ error: 'origin_rejected', message: 'WebSocket 请求来源不可信' });
    }
    if (protectedPath && !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !validateOrigin(request)) {
      return reply.code(403).send({ error: 'origin_rejected', message: '请求来源不可信' });
    }
  });

  // Fastify 默认把校验失败渲染成 { error: 'Bad Request' },丢掉了全站统一的机器可读 code。
  // 这里统一收敛成 { error, message },前端 client.js 读 message || error 才能拿到有效提示。
  fastify.setErrorHandler((error, request, reply) => {
    if (error.validation) {
      const context = error.validationContext || 'body';
      const first = error.validation[0] || {};
      const field = String(first.instancePath || '').replace(/^\//, '').replace(/\//g, '.');
      const detail = field ? `${field} ${first.message}` : first.message || error.message;
      return reply.code(400).send({
        error: 'validation_failed',
        message: `请求参数校验失败(${context}):${detail}`,
      });
    }
    const statusCode = Number(error.statusCode) >= 400 ? Number(error.statusCode) : 500;
    if (statusCode >= 500) {
      // 未捕获异常的原文只进日志,响应里不外泄内部细节。
      fastify.log.error({ err: error.message, stack: error.stack, url: request.url }, 'unhandled route error');
      return reply.code(statusCode).send({ error: 'internal_error', message: '服务器内部错误,请查看后端日志' });
    }
    return reply.code(statusCode).send({
      error: error.code ? String(error.code).toLowerCase() : 'request_failed',
      message: error.message || '请求处理失败',
    });
  });

  // REST API 前缀：/api/v1
  await fastify.register(
    async (api) => {
      await api.register(authRoutes, { prefix: '/auth' });
      await api.register(teamRoutes, { prefix: '/team' });
      await api.register(serviceRoutes, { prefix: '/services' });
      await api.register(projectRoutes, { prefix: '/projects' });
      await api.register(aiRoutes, { prefix: '/ai' });
      await api.register(agentRoutes, { prefix: '/ai' });
      await api.register(systemRoutes, { prefix: '/system' });
      await api.register(servicePlatformRoutes, { prefix: '/service-platform' });
      await api.register(personalRoutes, { prefix: '/personal' });
      await api.register(jobRoutes, { prefix: '/jobs' });
      await api.register(hostRoutes, { prefix: '/hosts' });
      await api.register(opsRoutes, { prefix: '/ops' });
      await api.register(fullBackupRoutes, { prefix: '/ops' });
      await api.register(maintenanceRoutes, { prefix: '/maintenance' });
      await api.register(inspectionRoutes, { prefix: '/ops' });
      await api.register(cronRoutes, { prefix: '/cron' });
      await api.register(metricsRoutes, { prefix: '/metrics' });
      await api.register(gitopsRoutes, { prefix: '/gitops' });
      await api.register(marketplaceRoutes, { prefix: '/marketplace' });
      await api.register(costAnalysisRoutes, { prefix: '/cost-analysis' });
      await api.register(cmdbRoutes, { prefix: '/cmdb' });
      await api.register(workflowRoutes, { prefix: '/workflows' });
      await api.register(eventCenterRoutes, { prefix: '/events' });
      await api.register(opsTicketRoutes, { prefix: '/ops-tickets' });
      await api.register(incidentRoutes, { prefix: '/incidents' });
      await api.register(sreRoutes, { prefix: '/sre' });
      await api.register(serviceMetadataRoutes, {});
      await api.register(knowledgeRoutes, {});
      await api.register(guardianRoutes, {});
      await api.register(stateHistoryRoutes, { prefix: '/state' });
    },
    { prefix: '/api/v1' }
  );

  // WebSocket 路由前缀（不经过 /api/v1，便于代理区分）
  await fastify.register(wsRoutes, { prefix: '/ws' });

  // MCP 协议端点(不经过 /api/v1 会话鉴权:使用独立 token,见 routes/mcp.js 安全模型)
  await fastify.register(mcpRoutes, { prefix: '/mcp' });
  await fastify.register(platformMonitorRoutes, { prefix: '/healthz/platform' });
  await fastify.register(telemetryRoutes, { prefix: '/otlp/v1' });

  // 面板自身存活与节点健康分开，远端不可达不能触发面板重启。
  // 增强版：包含数据库连接检查、服务依赖状态
  fastify.get('/health', async request => {
    const principal = getPrincipal(request);
    const isAdmin = principal?.role === 'admin';
    
    // 基础健康检查（所有用户可见）
    const baseHealth = { 
      status: 'ok', 
      ts: Date.now(),
      version: process.env.npm_package_version || 'dev',
      uptime: Math.floor(process.uptime())
    };
    
    if (!isAdmin) return baseHealth;
    
    // 管理员可见的详细健康信息
    const checks = {
      database: 'unknown',
      docker: 'unknown',
      services: {}
    };
    
    // 1. 数据库连接检查
    try {
      const { getDb } = await import('./lib/db.js');
      const db = getDb();
      db.prepare('SELECT 1').get();
      checks.database = 'ok';
    } catch (err) {
      checks.database = `error: ${err.message}`;
      baseHealth.status = 'degraded';
    }
    
    // 2. Docker 节点健康检查
    const started = Date.now();
    try {
      const hosts = await Promise.all(listHosts().map(async host => {
        const hostStart = Date.now();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
          await getDockerForHost(host.id).ping({ abortSignal: controller.signal });
          return { id: host.id, ok: true, latencyMs: Date.now() - hostStart };
        } catch { 
          return { id: host.id, ok: false, latencyMs: Date.now() - hostStart }; 
        } finally { 
          clearTimeout(timer); 
        }
      }));
      
      checks.docker = hosts.every(h => h.ok) ? 'ok' : 'degraded';
      checks.hosts = hosts;
      if (!hosts.every(h => h.ok)) baseHealth.status = 'degraded';
    } catch (err) {
      checks.docker = `error: ${err.message}`;
      baseHealth.status = 'degraded';
    }
    
    // 3. 关键服务状态（可选扩展）
    try {
      const { getCronSchedulerStatus } = await import('./services/cron-scheduler.js');
      checks.services.cron = getCronSchedulerStatus?.() || 'unknown';
    } catch { checks.services.cron = 'not_initialized'; }
    
    try {
      const { getAlertMonitorStatus } = await import('./services/alert-monitor.js');
      checks.services.alerts = getAlertMonitorStatus?.() || 'unknown';
    } catch { checks.services.alerts = 'not_initialized'; }
    
    return {
      ...baseHealth,
      checks,
      activeHostId: getActiveHostId(),
      latencyMs: Date.now() - started
    };
  });

  // 生产环境静态托管前端 dist。
  if (process.env.SERVE_FRONTEND !== '0') {
    const staticRoot = path.join(__dirname, '../../frontend/dist');
    try {
      await registerFrontendStatic(fastify, staticRoot);
    } catch {
      fastify.log.warn('frontend dist not found, skipping static serving');
    }
  }

  fastify.addHook('onClose', async () => {
    await stopAllAgentRuns();
    stopAlertMonitor();
    stopHealthAlerter();
    stopCronScheduler();
    stopAllGitOpsWatchers();
    stopStateRecorder();
    await stopIncidentObserver();
    await stopSreRuntime();
    await stopPlatformMonitor();
    await closeAllWorkspaceRunners();
  });

  return fastify;
}

export default buildApp;

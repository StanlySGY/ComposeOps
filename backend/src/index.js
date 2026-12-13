import { startServiceDiscovery } from './services/service-platform/platform.js';
import { recoverAgentRuns } from './services/agent/run-store.js';
import { buildApp } from './app.js';
import { startAlertMonitor } from './services/alert-monitor.js';

import { logConfigDiagnostics } from './lib/config-schema.js';
try { process.loadEnvFile?.(); } catch { /* .env 不存在或不可读时用进程环境变量,属预期 */ }

// 启动前环境检查：数据库路径、关键依赖
import fs from 'node:fs';
import path from 'node:path';

const DB_PATH = process.env.DB_PATH || './data/composeops.db';
const dbDir = path.dirname(DB_PATH);

// 确保数据目录存在
if (!fs.existsSync(dbDir)) {
  try {
    fs.mkdirSync(dbDir, { recursive: true });
    console.log(`[startup] Created data directory: ${dbDir}`);
  } catch (err) {
    console.error(`[FATAL] Cannot create data directory ${dbDir}:`, err.message);
    process.exit(1);
  }
}

// 检查数据库文件可写性（如果已存在）
if (fs.existsSync(DB_PATH)) {
  try {
    fs.accessSync(DB_PATH, fs.constants.W_OK);
  } catch (err) {
    console.error(`[FATAL] Database file ${DB_PATH} is not writable:`, err.message);
    process.exit(1);
  }
} else {
  console.log(`[startup] Database will be created at: ${DB_PATH}`);
}

// 配置 schema 验证与诊断
logConfigDiagnostics(console);
import { startHealthAlerter } from './services/health-alerter.js';
import { startCronScheduler } from './services/cron-scheduler.js';
import { startInspectionScheduler } from './services/inspection.js';
import { initializeBackgroundJobs } from './services/background-jobs.js';
import { initializeBackgroundTasks } from './services/agent/background-tasks.js';
import { markRunningWorkflowInstancesUnknown } from './lib/db.js';
import { recoverExpiredOpsEffects } from './services/ops-tickets.js';
import { startOpsEffectWorker, stopOpsEffectWorker } from './services/ops-effect-worker.js';
import { startWorkflowCronTriggers, stopWorkflowCronTriggers } from './services/event-router.js';
import { startTaskWatchdog, stopTaskWatchdog, markInterruptedAgentPlansUnknown } from './services/task-watchdog.js';
import { initGitOps } from './services/gitops.js';
import { startInfrastructureCollection, stopInfrastructureCollection } from './services/infrastructure.js';
import { startMetricsCollection } from './services/metrics-collector.js';
import { startDataMaintenance } from './services/maintenance.js';
import { startStateRecorder, stopStateRecorder } from './services/container-events.js';
import { getCostAnalysisReport } from './services/cost-analysis.js';
import { startSreRuntime, stopSreRuntime, recoverSreRuntime } from './services/sre-runtime.js';
import { startIncidentObserver, stopIncidentObserver } from './services/incident-observer.js';
import { startPlatformMonitor, stopPlatformMonitor } from './services/sre-platform.js';

const PORT = parseInt(process.env.PORT || process.env.APP_PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';

// 成本页首访要逐容器拉 stats、跑 docker df,较慢;后台按缓存 TTL 预热,
// 用户打开成本页时直接命中缓存(缓存见 cost-analysis.js 的 withCostCache)
const COST_WARMUP_MS = 2 * 60 * 1000;
function startCostWarmup() {
  const run = () => getCostAnalysisReport().catch(() => {});
  run();
  const timer = setInterval(run, COST_WARMUP_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

// 进程级兜底:代码里存在多处 fire-and-forget(void fn()),一旦某条路径漏 catch,
// 没有这个网就是进程级崩溃。unhandledRejection 记日志不退出(单用户面板可用性优先);
// uncaughtException 记日志后走优雅退出——异常状态下继续运行风险更大。
process.on('unhandledRejection', (reason) => {
  console.error('[process] Unhandled rejection:', reason);
});
process.on('uncaughtException', (error) => {
  console.error('[process] Uncaught exception:', error);
  void shutdown('uncaughtException');
});

const fastify = await buildApp();

// 各后台定时器的停止句柄:此前 metrics/巡检/成本预热的定时器启动后无人持有,
// 优雅退出期间仍可能触发一轮 Docker 采集/DB 写。
let stopMetricsTimers = null;
let stopServiceDiscovery = null;
let stopCostWarmup = null;

const start = async () => {
  try {
    recoverAgentRuns();
    recoverSreRuntime();
    const interruptedJobs = initializeBackgroundJobs();
    if (interruptedJobs.length) fastify.log.warn({ jobs: interruptedJobs }, 'marked unfinished background jobs as interrupted');
    const uncertainTasks = initializeBackgroundTasks();
    if (uncertainTasks.length) fastify.log.warn({ tasks: uncertainTasks }, 'reconciled interrupted Agent tasks: queued tasks failed safely; running tasks marked outcome_unknown and require Docker state verification');
    const interruptedAgentPlans = markInterruptedAgentPlansUnknown();
    if (interruptedAgentPlans.length) fastify.log.warn({ plans: interruptedAgentPlans }, 'marked Agent plans interrupted by previous process outcome_unknown; Docker state reconciliation is required');
    const effectRecovery = recoverExpiredOpsEffects();
    if (effectRecovery.requeued || effectRecovery.outcomeUnknown) fastify.log.warn({ effects: effectRecovery }, 'recovered expired durable effect leases; executing effects require manual reconciliation');
    const uncertainWorkflows = markRunningWorkflowInstancesUnknown();
    if (uncertainWorkflows.length) fastify.log.warn({ workflows: uncertainWorkflows }, 'marked interrupted workflows outcome_unknown; side effects will not be replayed automatically');
    await fastify.listen({ port: PORT, host: HOST });
    if (process.env.OPS_EFFECT_WORKER_ENABLED === '1') {
      startOpsEffectWorker({ logger: fastify.log });
      fastify.log.info('Controlled Effect Worker enabled (inspection and approved incident recovery)');
    }
    startAlertMonitor();
    startHealthAlerter();
    if (process.env.DISABLE_BACKGROUND_JOBS !== '1') { startIncidentObserver({ logger: fastify.log }); startSreRuntime({ logger: fastify.log }); startPlatformMonitor({ logger: fastify.log }); }
    startCronScheduler();
    startWorkflowCronTriggers();
    startTaskWatchdog();
    startInspectionScheduler(); // 自动巡检(默认关闭,按 setting 的间隔触发,见 inspection.js)
    initGitOps();
    const metricsIntervalSeconds = Number(process.env.METRICS_INTERVAL_SECONDS || 30);
    startInfrastructureCollection();
    stopServiceDiscovery = startServiceDiscovery();
    const metricsTimers = startMetricsCollection(metricsIntervalSeconds); // 默认 30 秒,可通过环境变量调整(最小 5 秒)
    stopMetricsTimers = () => {
      if (metricsTimers?.intervalId) clearInterval(metricsTimers.intervalId);
      if (metricsTimers?.pruneIntervalId) clearInterval(metricsTimers.pruneIntervalId);
    };
    startDataMaintenance(); // 周期清理 ai_history / operation_history / agent_plans / compose_backups / container_state_events
    // 状态历史常驻记录:事件流原本只在浏览器订阅时运行,无订阅者时宕机历史不会累积。
    startStateRecorder();
    // Guardian Daemon — 连续守护模式(v46)
    if (process.env.DISABLE_BACKGROUND_JOBS !== '1') { import('./services/guardian-daemon.js').then(m => m.startDaemon()).catch(e => fastify.log.warn({ err: e.message }, '[guardian-daemon] 启动失败')); }
    // P3: 预测性维护调度器 — 每 5 分钟运行一次预测分析，发现高风险时发射事件
    if (process.env.DISABLE_BACKGROUND_JOBS !== '1') { import('./services/agent/predictive-scheduler.js').then(m => m.startPredictiveScheduler()).catch(e => fastify.log.warn({ err: e.message }, '[predictive-scheduler] 启动失败')); }
    stopCostWarmup = startCostWarmup();
    fastify.log.info(`OpsDash backend listening on http://${HOST}:${PORT}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  fastify.log.info({ signal }, 'shutting down');
  try { await Promise.race([stopPlatformMonitor(), new Promise(resolve => setTimeout(resolve, 5000))]); } catch { /* 独立检查器会继续观测面板停机。 */ }
  stopInfrastructureCollection();
  stopServiceDiscovery?.();
  try { stopMetricsTimers?.(); } catch { /* 未启动时无需清理 */ }
  try { stopStateRecorder(); } catch { /* 未启动时无需清理 */ }
  try { await Promise.race([stopSreRuntime(), new Promise(resolve => setTimeout(resolve, 5000))]); } catch { /* durable runs remain unknown on interrupted shutdown */ }
  try { await stopIncidentObserver(); } catch { /* 未启动时无需清理 */ }
  try { stopCostWarmup?.(); } catch { /* 未启动时无需清理 */ }
  try {
    const workerShutdown = stopOpsEffectWorker();
    if (workerShutdown) await Promise.race([workerShutdown, new Promise((resolve) => setTimeout(resolve, 5000))]);
  } catch { /* Effect Worker 未启动时无需清理 */ }
  try { stopWorkflowCronTriggers(); } catch { /* 工作流 Cron 触发器未启动时无需清理 */ }
  try { stopTaskWatchdog(); } catch { /* Task Watchdog 未启动时无需清理 */ }
  try {
    const { stopInspectionScheduler } = await import('./services/inspection.js');
    stopInspectionScheduler();
  } catch { /* 巡检模块加载失败时无需清理 */ }
  try { const { stopPredictiveScheduler } = await import('./services/agent/predictive-scheduler.js'); stopPredictiveScheduler(); } catch { /* 预测调度器未启动时无需清理 */ }
  await Promise.race([
    fastify.close().catch((error) => fastify.log.error(error)),
    // SSE 长连接可能让 close 久等:10 秒后强制退出,容器编排不依赖无限等待
    new Promise((resolve) => setTimeout(resolve, 10_000)),
  ]);
  process.exit(0);
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

start();

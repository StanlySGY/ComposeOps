/**
 * Health Probe — 应用层健康探针
 * 
 * 第一性原理：真正的"感知"需要应用层探针，而非仅依赖容器生命周期事件。
 * 本模块提供 HTTP/TCP 探针调度器，支持：
 * - 可配置的探针端点（/health, /ready, /status）
 * - 自适应轮询间隔（健康时 60s，异常时 5s）
 * - 响应时间趋势分析
 * - 与 event-perception 集成，统一注入 Agent prompt
 */

const log = {
  debug: (...args) => console.log('[health-probe]', ...args),
  warn: (...args) => console.warn('[health-probe]', ...args),
};

/** 探针配置 */
const PROBE_CONFIG = {
  HEALTHY_INTERVAL_MS: 60000,    // 健康时 60s 轮询
  UNHEALTHY_INTERVAL_MS: 5000,   // 异常时 5s 轮询
  TIMEOUT_MS: 3000,              // 探针超时
  FAILURE_THRESHOLD: 2,          // 连续失败次数阈值
};

/**
 * 创建健康探针调度器
 * @param {Object} opts
 * @param {number|string} opts.projectId
 * @param {Array<{containerId: string, endpoint: string, port?: number}>} opts.targets
 * @returns {{ start: () => void, stop: () => void, getProbeResults: () => Map }}
 */
export function createHealthProbe(opts = {}) {
  const { projectId, targets = [] } = opts;
  const probeResults = new Map(); // containerId -> { status, lastCheck, responseTimeMs, consecutiveFailures }
  let intervalHandle = null;
  let isRunning = false;

  /**
   * 执行单个探针检查（通过 Docker exec）
   */
  async function checkProbe(target) {
    const { containerId, endpoint, port } = target;
    const startTime = Date.now();

    try {
      // 动态导入避免循环依赖
      const { getProjectDocker } = await import('../docker-hosts.js');
      const { findProject } = await import('../scanner.js');

      const project = findProject(projectId);
      if (!project) throw new Error(`Project ${projectId} not found`);

      const docker = getProjectDocker(project);
      const container = docker.getContainer(containerId);

      // 使用容器内部网络执行 curl/wget 检查
      const timeoutSec = Math.ceil(PROBE_CONFIG.TIMEOUT_MS / 1000);
      const checkCmd = port
        ? `curl -sf -m ${timeoutSec} http://localhost:${port}${endpoint}`
        : `wget -q -T ${timeoutSec} -O /dev/null http://localhost${endpoint}`;

      const exec = await container.exec({
        Cmd: ['sh', '-c', checkCmd],
        AttachStdout: true,
        AttachStderr: true,
      });

      const stream = await exec.start({ hijack: true, stdin: false });
      let _output = '';

      await new Promise((resolve) => {
        stream.on('data', (chunk) => { _output += chunk.toString(); });
        stream.on('end', resolve);
        setTimeout(resolve, PROBE_CONFIG.TIMEOUT_MS + 500); // 超时保护
      });

      const responseTimeMs = Date.now() - startTime;
      const inspectResult = await exec.inspect();
      const isSuccess = inspectResult.ExitCode === 0;

      // 更新探针结果
      const prev = probeResults.get(containerId) || { consecutiveFailures: 0 };
      const result = {
        status: isSuccess ? 'healthy' : 'unhealthy',
        lastCheck: Date.now(),
        responseTimeMs,
        consecutiveFailures: isSuccess ? 0 : (prev.consecutiveFailures || 0) + 1,
        endpoint,
        port,
      };

      probeResults.set(containerId, result);

      // 如果从健康变为不健康，记录告警
      if (!isSuccess && prev.status === 'healthy') {
        log.warn({ containerId, endpoint }, 'Health probe detected degradation');
      }

      return result;
    } catch (err) {
      const prev = probeResults.get(containerId) || { consecutiveFailures: 0 };
      const result = {
        status: 'error',
        lastCheck: Date.now(),
        responseTimeMs: Date.now() - startTime,
        consecutiveFailures: (prev.consecutiveFailures || 0) + 1,
        error: err.message,
        endpoint,
        port,
      };

      probeResults.set(containerId, result);
      log.debug({ containerId, err: err.message }, 'Health probe error');
      return result;
    }
  }

  /**
   * 执行所有探针检查
   */
  async function runAllProbes() {
    if (!isRunning) return;

    const results = await Promise.allSettled(
      targets.map(t => checkProbe(t))
    );

    // 自适应间隔：如果有异常，加快轮询
    const hasUnhealthy = results.some(r =>
      r.status === 'fulfilled' && r.value.consecutiveFailures >= PROBE_CONFIG.FAILURE_THRESHOLD
    );

    const nextInterval = hasUnhealthy
      ? PROBE_CONFIG.UNHEALTHY_INTERVAL_MS
      : PROBE_CONFIG.HEALTHY_INTERVAL_MS;

    // 重新调度下一次检查
    if (intervalHandle) clearTimeout(intervalHandle);
    intervalHandle = setTimeout(runAllProbes, nextInterval);
  }

  return {
    start() {
      if (isRunning) return;
      isRunning = true;
      log.debug({ projectId, targetCount: targets.length }, 'Starting health probe scheduler');
      runAllProbes();
    },

    stop() {
      isRunning = false;
      if (intervalHandle) {
        clearTimeout(intervalHandle);
        intervalHandle = null;
      }
      log.debug({ projectId }, 'Stopped health probe scheduler');
    },

    getProbeResults() {
      return new Map(probeResults);
    },
  };
}

/**
 * 从项目配置中提取探针目标
 * @param {Object} project - 项目对象（需含 services 数组）
 * @returns {Array<{containerId: string, endpoint: string, port?: number}>}
 */
export function extractProbeTargets(project) {
  const targets = [];

  if (project.services && Array.isArray(project.services)) {
    for (const svc of project.services) {
      if (svc.healthcheck && svc.healthcheck.test) {
        const testCmd = Array.isArray(svc.healthcheck.test)
          ? svc.healthcheck.test.join(' ')
          : svc.healthcheck.test;

        // 简单启发式：查找 curl/wget 命令中的 URL
        const urlMatch = testCmd.match(/https?:\/\/[^/\s]+(\/[^\s"']*)?/);
        if (urlMatch) {
          targets.push({
            containerId: svc.containerId || svc.id,
            endpoint: urlMatch[1] || '/',
            port: svc.ports?.[0]?.target || null,
          });
        }
      }
    }
  }

  return targets;
}

/**
 * 格式化探针结果为 system prompt 注入文本
 * @param {Map} probeResults - containerId -> result map
 * @returns {string}
 */
export function formatProbeResultsForPrompt(probeResults) {
  if (!probeResults || probeResults.size === 0) return '';

  const unhealthy = [];
  for (const [_containerId, result] of probeResults) {
    if (result.status !== 'healthy' && result.consecutiveFailures >= PROBE_CONFIG.FAILURE_THRESHOLD) {
      unhealthy.push(result);
    }
  }

  if (unhealthy.length === 0) return '';

  const lines = unhealthy.map(r =>
    `- [${r.status}] ${r.endpoint}${r.port ? ':' + r.port : ''} — 连续失败 ${r.consecutiveFailures} 次, 响应 ${r.responseTimeMs}ms`
  );

  return '<health-probe-status>\n应用层健康探针告警:\n' + lines.join('\n') + '\n</health-probe-status>';
}
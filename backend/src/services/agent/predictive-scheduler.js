/**
 * Predictive Scheduler — 预测性维护定时调度器
 * 
 * 每 5 分钟运行一次预测分析，发现高风险时发射事件到 EventCenter。
 * 集成现有 PredictiveEngine，扩展磁盘趋势和内存泄漏检测。
 */

import { predictor } from './predictor.js';
import { emitEvent } from '../events.js';
import db from '../../lib/db.js';

const PREDICTIVE_INTERVAL_MS = 5 * 60 * 1000; // 5 分钟

let schedulerHandle = null;

/**
 * 获取所有活跃项目 ID
 * @returns {Array<{id: number|string, name: string}>}
 */
function getActiveProjects() {
  try {
    return db.prepare('SELECT id, name FROM projects WHERE status != ? ORDER BY id').all('archived');
  } catch {
    return [];
  }
}

/**
 * 分析磁盘使用趋势（简单线性回归）
 * @param {number|string} projectId
 * @returns {Promise<{ok: boolean, predictions?: Array}>}
 */
async function analyzeDiskTrend(projectId) {
  try {
    // 通过 diagnostic.probe 执行 df -h
    const { getProjectDocker } = await import('../docker-hosts.js');
    const { findProject } = await import('../scanner.js');

    const project = findProject(projectId);
    if (!project) return { ok: false, reason: 'project_not_found' };

    const docker = getProjectDocker(project);

    // 执行 df -h 并解析输出
    const exec = await docker.createExec({
      Cmd: ['df', '-h'],
      AttachStdout: true,
      AttachStderr: true,
    });

    const stream = await exec.start({ hijack: true, stdin: false });
    let output = '';

    await new Promise((resolve) => {
      stream.on('data', (chunk) => { output += chunk.toString(); });
        stream.on('end', resolve);
      setTimeout(resolve, 5000); // 超时保护
    });

    const inspectResult = await exec.inspect();
    if (inspectResult.ExitCode !== 0) {
      return { ok: false, reason: 'df_failed' };
    }

    // 解析 df 输出，提取根分区使用率
    const lines = output.trim().split('\n');
    const predictions = [];

    for (const line of lines.slice(1)) { // 跳过 header
      const parts = line.trim().split(/\s+/);
      if (parts.length < 5) continue;

      const usageStr = parts[4].replace('%', '');
      const usage = parseInt(usageStr, 10);
      if (isNaN(usage)) continue;

      // 简单阈值告警（未来可接入历史数据做趋势分析）
      if (usage >= 90) {
        predictions.push({
          name: 'disk_usage',
          risk: usage >= 95 ? 'high' : 'medium',
          reason: `磁盘使用率已达 ${usage}%`,
          suggestion: usage >= 95 ? '立即清理磁盘空间或扩容' : '建议检查大文件和日志轮转配置',
        });
      }
    }

    return { ok: true, predictions };
  } catch (err) {
    console.error('[predictive-scheduler] analyzeDiskTrend error:', err.message);
    return { ok: false, reason: err.message };
  }
}

/**
 * 检测内存泄漏（多次采样容器 stats）
 * @param {string} containerId
 * @returns {Promise<{ok: boolean, leakDetected?: boolean}>}
 */
export async function detectMemoryLeak(containerId) {
  try {
    const { getActiveHostDocker } = await import('../docker-hosts.js');
    const docker = getActiveHostDocker();
    const container = docker.getContainer(containerId);

    // 采样 3 次，间隔 2 秒
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const stats = await container.stats({ stream: false });
      const memoryStats = stats.memory_stats || {};
      samples.push({
        rss: memoryStats.rss || 0,
        timestamp: Date.now(),
      });

      if (i < 2) {
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }

    // 检查 RSS 是否持续增长
    if (samples.length < 3) return { ok: false, reason: 'insufficient_samples' };

    const increasing = samples[1].rss > samples[0].rss && samples[2].rss > samples[1].rss;
    const growthRate = (samples[2].rss - samples[0].rss) / samples[0].rss;

    if (increasing && growthRate > 0.1) { // 10% 增长视为疑似泄漏
      return {
        ok: true,
        leakDetected: true,
        containerId,
        growthRate: Math.round(growthRate * 100),
        suggestion: '容器内存持续增长，建议检查应用内存泄漏或重启容器',
      };
    }

    return { ok: true, leakDetected: false };
  } catch (err) {
    console.error('[predictive-scheduler] detectMemoryLeak error:', err.message);
    return { ok: false, reason: err.message };
  }
}

/**
 * 运行一次预测周期
 */
async function runPredictionCycle() {
  try {
    const projects = getActiveProjects();

    for (const project of projects) {
      // 1. 重启趋势分析（现有 PredictiveEngine）
      const restartAnalysis = await predictor.analyzeRestarts(project.id);

      if (restartAnalysis.ok && restartAnalysis.predictions?.length > 0) {
        const highRisk = restartAnalysis.predictions.filter(p => p.risk === 'high');

        if (highRisk.length > 0) {
          emitEvent({
            type: 'predictive_alert',
            projectId: project.id,
            severity: 'warning',
            message: `预测性维护告警 [${project.name}]: ${highRisk.map(p => p.name).join(', ')}`,
            details: highRisk,
          });
        }
      }

      // 2. 磁盘使用趋势
      const diskAnalysis = await analyzeDiskTrend(project.id);
      if (diskAnalysis.ok && diskAnalysis.predictions?.length > 0) {
        const highRisk = diskAnalysis.predictions.filter(p => p.risk === 'high');
        if (highRisk.length > 0) {
          emitEvent({
            type: 'predictive_alert',
            projectId: project.id,
            severity: 'warning',
            message: `磁盘容量告警 [${project.name}]: ${highRisk.map(p => p.reason).join(', ')}`,
            details: highRisk,
          });
        }
      }
    }
  } catch (err) {
    console.error('[predictive-scheduler] Prediction cycle error:', err.message);
  }

  // 调度下一次
  schedulerHandle = setTimeout(runPredictionCycle, PREDICTIVE_INTERVAL_MS);
}

/**
 * 启动预测性维护调度器
 */
export function startPredictiveScheduler() {
  if (schedulerHandle) return;

  console.log('[predictive-scheduler] Starting predictive maintenance scheduler');
  runPredictionCycle();
}

/**
 * 停止预测性维护调度器
 */
export function stopPredictiveScheduler() {
  if (schedulerHandle) {
    clearTimeout(schedulerHandle);
    schedulerHandle = null;
    console.log('[predictive-scheduler] Stopped');
  }
}
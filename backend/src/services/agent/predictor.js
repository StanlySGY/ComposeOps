// predictor.js — 预测性自愈引擎:趋势分析 + 爆炸半径 + 事件知识图谱 + 闭环验证
/**
 * @experimental — 此模块尚未集成到生产运行时，仅由测试覆盖。
 * 未来版本可能通过路由或引擎自动接入。
 */
import { getProjectDocker } from '../docker-hosts.js';
import { findProject } from '../scanner.js';

/** Severity levels for incidents */
const SEVERITY = { LOW: 'low', MEDIUM: 'medium', HIGH: 'high', CRITICAL: 'critical' };

/** Trend directions */
const TREND = { RISING: 'rising', STABLE: 'stable', FALLING: 'falling' };

export class PredictiveEngine {
  constructor() {
    /** @type {Map<string, object>} incidentId -> { pattern, resolution, confidence } */
    this.incidentGraph = new Map();
    /** @type {Map<string, object>} containerId -> { samples: [], trend } */
    this.trendCache = new Map();
  }

  // ─── Restart analysis ────────────────────────────────────────────────

  /**
   * Analyze container restart frequency and predict failures.
   * Queries Docker container inspect data for RestartCount.
   * @param {number|string} projectId
   * @returns {Promise<{ ok: boolean, containers?: Array<object>, predictions?: Array<object>, error?: string }>}
   */
  async analyzeRestarts(projectId) {
    try {
      const project = findProject(projectId);
      if (!project) return { ok: false, error: '项目未找到' };

      const docker = getProjectDocker(project);
      const containers = await docker.listContainers({ all: true });
      const results = [];
      const predictions = [];

      for (const c of containers) {
        // Filter to project-related containers by label or name prefix
        const isProjectContainer = this._isProjectContainer(c, project);
        if (!isProjectContainer) continue;

        const inspect = await docker.getContainer(c.Id).inspect();
        const restartCount = inspect.RestartCount || 0;
        const state = inspect.State || {};
        const exitCode = state.ExitCode;

        // Cache trend data
        const containerKey = c.Id.substring(0, 12);
        this._updateTrendCache(containerKey, restartCount);
        const trend = this.trendCache.get(containerKey)?.trend || TREND.STABLE;

        results.push({
          containerId: containerKey,
          name: (c.Names && c.Names[0]) ? c.Names[0].replace(/^\//, '') : containerKey,
          restartCount,
          status: state.Status,
          exitCode,
          trend,
        });

        // Predictive heuristic: high restart count + rising trend = likely failure
        if (restartCount >= 5 && trend === TREND.RISING) {
          predictions.push({
            containerId: containerKey,
            name: results[results.length - 1].name,
            risk: 'high',
            reason: `重启次数 ${restartCount} 且趋势上升`,
            suggestion: '检查 OOM/健康检查配置或资源限制',
          });
        } else if (restartCount >= 3) {
          predictions.push({
            containerId: containerKey,
            name: results[results.length - 1].name,
            risk: 'medium',
            reason: `重启次数 ${restartCount}`,
            suggestion: '观察日志排查崩溃原因',
          });
        }
      }

      return { ok: true, containers: results, predictions };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  // ─── Resource exhaustion prediction ──────────────────────────────────

  /**
   * Predict resource exhaustion (disk full, memory leak) based on trends.
   * Uses simple linear regression on sampled metrics.
   * @param {number|string} projectId
   * @returns {Promise<{ ok: boolean, warnings?: Array<object>, error?: string }>}
   */
  async predictResourceExhaustion(projectId) {
    try {
      const project = findProject(projectId);
      if (!project) return { ok: false, error: '项目未找到' };

      const docker = getProjectDocker(project);
      const containers = await docker.listContainers({ all: true });
      const warnings = [];

      for (const c of containers) {
        if (!this._isProjectContainer(c, project)) continue;
        const containerKey = c.Id.substring(0, 12);

        try {
          // Get one-shot stats (stream: false)
          const stats = await docker.getContainer(c.Id).stats({ stream: false });
          if (!stats) continue;

          // Memory analysis
          const memUsage = stats.memory?.usage || 0;
          const memLimit = stats.memory?.limit || 1;
          const memPercent = (memUsage / memLimit) * 100;

          if (memPercent > 90) {
            warnings.push({
              containerId: containerKey,
              type: 'memory',
              severity: SEVERITY.HIGH,
              message: `内存使用 ${memPercent.toFixed(1)}%`,
              suggestion: memPercent > 95 ? '立即增加内存限制或重启' : '持续监控,准备扩容',
            });
          }

          // CPU analysis
          const cpuDelta = this._calcCpuPercent(stats);
          if (cpuDelta > 80) {
            warnings.push({
              containerId: containerKey,
              type: 'cpu',
              severity: SEVERITY.MEDIUM,
              message: `CPU 使用率 ${cpuDelta.toFixed(1)}%`,
              suggestion: '检查是否存在死循环或负载突增',
            });
          }

          // Trend-based prediction using cached samples
          const trendData = this.trendCache.get(containerKey);
          if (trendData && trendData.samples.length >= 5) {
            const memSamples = trendData.samples.map(s => s.memPercent).filter(v => v != null);
            if (memSamples.length >= 5) {
              const trend = this._linearRegression(memSamples);
              // If slope is positive and current value is high, predict exhaustion in N samples
              if (trend.slope > 0.5 && memPercent > 70) {
                const samplesToExhaustion = Math.ceil((100 - memPercent) / trend.slope);
                warnings.push({
                  containerId: containerKey,
                  type: 'memory_predicted',
                  severity: SEVERITY.CRITICAL,
                  message: `按当前趋势约 ${samplesToExhaustion} 个采样周期后内存耗尽`,
                  suggestion: '提前扩容或修复泄漏',
                });
              }
            }
          }
        } catch (_) { /* skip container stats errors */ }
      }

      return { ok: true, warnings };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  // ─── Blast radius calculation ────────────────────────────────────────

  /**
   * Calculate blast radius: how many services/projects are affected by a fix.
   * @param {{ type: string, target?: string }} fixAction - e.g. { type: 'restart', target: 'service-name' }
   * @param {number|string} projectId
   * @returns {{ ok: boolean, blastRadius?: object, error?: string }}
   */
  calculateBlastRadius(fixAction, projectId) {
    try {
      const project = findProject(projectId);
      if (!project) return { ok: false, error: '项目未找到' };

      // Count services in the compose file (approximate via project metadata)
      const composeFile = project.composeFile || '';
      let serviceCount = 0;
      let dependentServices = [];

      // Parse service names from compose content if available
      if (composeFile) {
        const lines = composeFile.split('\n');
        let inServices = false;
        for (const line of lines) {
          if (/^services\s*:/.test(line)) { inServices = true; continue; }
          if (inServices && /^\s{2}\S+:/.test(line)) {
            const svcName = line.trim().replace(/:.*$/, '');
            serviceCount++;
            // If fixAction targets a specific service, find dependents
            if (fixAction.target && svcName !== fixAction.target) {
              dependentServices.push(svcName);
            }
          }
          if (inServices && /^\S/.test(line) && !/^services/.test(line)) {
            inServices = false;
          }
        }
      }

      // Estimate blast radius based on action type
      let impactLevel = 'low';
      switch (fixAction.type) {
        case 'restart':
          impactLevel = fixAction.target ? 'medium' : 'high';
          break;
        case 'redeploy':
          impactLevel = 'critical';
          break;
        case 'config_change':
          impactLevel = 'medium';
          break;
        default:
          impactLevel = 'low';
      }

      return {
        ok: true,
        blastRadius: {
          totalServices: serviceCount,
          targetService: fixAction.target || null,
          dependentServices,
          impactLevel,
          estimatedDowntimeSeconds: fixAction.type === 'restart' ? 10 : fixAction.type === 'redeploy' ? 60 : 0,
        },
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  // ─── Incident knowledge graph ────────────────────────────────────────

  /**
   * Record an incident for the knowledge graph.
   * @param {{ id?: string, pattern: string[], symptoms: string[], resolution: string, severity?: string }} incident
   * @returns {{ ok: boolean, incidentId?: string }}
   */
  recordIncident(incident) {
    const id = incident.id || `inc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.incidentGraph.set(id, {
      id,
      pattern: Array.isArray(incident.pattern) ? incident.pattern : [],
      symptoms: Array.isArray(incident.symptoms) ? incident.symptoms : [],
      resolution: incident.resolution || '',
      severity: incident.severity || SEVERITY.MEDIUM,
      confidence: 0.5,
      createdAt: Date.now(),
      resolvedAt: null,
    });
    return { ok: true, incidentId: id };
  }

  /**
   * Match current situation against historical incidents using keyword matching.
   * @param {string[]} symptoms - Current observed symptoms/keywords
   * @returns {Array<{ incidentId: string, matchScore: number, resolution: string, severity: string }>}
   */
  matchSimilarIncidents(symptoms) {
    if (!Array.isArray(symptoms) || symptoms.length === 0) return [];

    const matches = [];
    const lowerSymptoms = symptoms.map(s => s.toLowerCase());

    for (const [id, incident] of this.incidentGraph) {
      let score = 0;
      // Match against stored patterns
      for (const pattern of incident.pattern) {
        const lowerPattern = pattern.toLowerCase();
        for (const symptom of lowerSymptoms) {
          if (symptom.includes(lowerPattern) || lowerPattern.includes(symptom)) {
            score += 1;
          }
        }
      }
      // Match against stored symptoms
      for (const stored of incident.symptoms) {
        const lowerStored = stored.toLowerCase();
        for (const symptom of lowerSymptoms) {
          if (symptom.includes(lowerStored) || lowerStored.includes(symptom)) {
            score += 0.5;
          }
        }
      }

      if (score > 0) {
        matches.push({
          incidentId: id,
          matchScore: score,
          resolution: incident.resolution,
          severity: incident.severity,
          confidence: Math.min(score / (incident.pattern.length + incident.symptoms.length), 1),
        });
      }
    }

    // Sort by match score descending
    matches.sort((a, b) => b.matchScore - a.matchScore);
    return matches;
  }

  /**
   * Get the incident knowledge graph summary.
   * @returns {{ totalIncidents: number, bySeverity: object, recentIncidents: Array<object> }}
   */
  getIncidentGraph() {
    const incidents = Array.from(this.incidentGraph.values());
    const bySeverity = {};
    for (const inc of incidents) {
      bySeverity[inc.severity] = (bySeverity[inc.severity] || 0) + 1;
    }

    // Recent 10 incidents sorted by creation time
    const recentIncidents = incidents
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 10);

    return { totalIncidents: incidents.length, bySeverity, recentIncidents };
  }

  // ─── Closed-loop verification ────────────────────────────────────────

  /**
   * Verify that a fix actually resolved the issue by re-inspecting after delay.
   * @param {{ type: string, target?: string }} fixAction
   * @param {number|string} projectId
   * @param {number} timeoutMs - Max time to wait for verification (default 30s)
   * @returns {Promise<{ ok: boolean, verified?: boolean, details?: object, error?: string }>}
   */
  async verifyFix(fixAction, projectId, timeoutMs = 30000) {
    try {
      const project = findProject(projectId);
      if (!project) return { ok: false, error: '项目未找到' };

      // Capture initial state
      const docker = getProjectDocker(project);
      const containers = await docker.listContainers({ all: true });
      const initialState = new Map();

      for (const c of containers) {
        if (!this._isProjectContainer(c, project)) continue;
        const inspect = await docker.getContainer(c.Id).inspect();
        initialState.set(c.Id, {
          status: inspect.State?.Status,
          restartCount: inspect.RestartCount || 0,
          running: inspect.State?.Running,
        });
      }

      // Wait for stabilization (half the timeout or 10s)
      const waitMs = Math.min(timeoutMs / 2, 10000);
      await new Promise(resolve => setTimeout(resolve, waitMs));

      // Re-inspect and compare
      const finalContainers = await docker.listContainers({ all: true });
      const comparisons = [];
      let verified = true;

      for (const c of finalContainers) {
        if (!this._isProjectContainer(c, project)) continue;
        const inspect = await docker.getContainer(c.Id).inspect();
        const before = initialState.get(c.Id);
        if (!before) continue;

        const after = {
          status: inspect.State?.Status,
          restartCount: inspect.RestartCount || 0,
          running: inspect.State?.Running,
        };

        const improved = (after.running && !before.running) ||
                         (after.restartCount === before.restartCount && after.running);

        comparisons.push({ containerId: c.Id.substring(0, 12), before, after, improved });
        if (!improved) verified = false;
      }

      return { ok: true, verified, details: { comparisons, waitMs } };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  // ─── Full predictive cycle ───────────────────────────────────────────

  /**
   * Run a full predictive cycle: observe -> predict -> detect -> explain -> guardrail -> act -> verify.
   * @param {number|string} projectId
   * @returns {Promise<object>}
   */
  async runPredictiveCycle(projectId) {
    const cycle = {
      timestamp: Date.now(),
      projectId,
      phases: {},
    };

    // Phase 1: Observe (restart analysis)
    try {
      cycle.phases.observe = await this.analyzeRestarts(projectId);
    } catch (err) {
      cycle.phases.observe = { ok: false, error: err.message };
    }

    // Phase 2: Predict (resource exhaustion)
    try {
      cycle.phases.predict = await this.predictResourceExhaustion(projectId);
    } catch (err) {
      cycle.phases.predict = { ok: false, error: err.message };
    }

    // Phase 3: Detect anomalies from predictions
    const detections = [];
    if (cycle.phases.predict?.warnings) {
      for (const w of cycle.phases.predict.warnings) {
        if (w.severity === SEVERITY.HIGH || w.severity === SEVERITY.CRITICAL) {
          detections.push(w);
        }
      }
    }
    if (cycle.phases.observe?.predictions) {
      for (const p of cycle.phases.observe.predictions) {
        if (p.risk === 'high') detections.push(p);
      }
    }
    cycle.phases.detect = { ok: true, detections };

    // Phase 4: Explain (match against incident graph)
    const symptoms = detections.map(d => d.reason || d.message || '');
    cycle.phases.explain = { ok: true, matches: this.matchSimilarIncidents(symptoms) };

    // Phase 5: Guardrail (blast radius check)
    if (detections.length > 0 && fixAction_suggested(detections)) {
      const suggestedFix = suggestFix(detections);
      cycle.phases.guardrail = this.calculateBlastRadius(suggestedFix, projectId);
    } else {
      cycle.phases.guardrail = { ok: true, blastRadius: null };
    }

    // Phase 6 & 7: Act and verify are not auto-executed (require approval)
    cycle.phases.act = { ok: true, status: 'requires_approval', detections: detections.length };
    cycle.phases.verify = { ok: true, status: 'pending' };

    return cycle;
  }

  // ─── Private helpers ─────────────────────────────────────────────────

  /**
   * Check if a container belongs to the given project.
   * @private
   */
  _isProjectContainer(container, project) {
    const labels = container.Labels || {};
    const name = (container.Names && container.Names[0]) ? container.Names[0] : '';
    // Match by compose project label or name prefix
    return labels['com.docker.compose.project'] === project.name ||
           labels['composeops.project'] === String(project.id) ||
           name.includes(String(project.name));
  }

  /**
   * Update trend cache for a container.
   * @private
   */
  _updateTrendCache(containerKey, restartCount) {
    let entry = this.trendCache.get(containerKey);
    if (!entry) {
      entry = { samples: [], trend: TREND.STABLE };
      this.trendCache.set(containerKey, entry);
    }
    entry.samples.push({ timestamp: Date.now(), restartCount });
    // Keep last 50 samples
    if (entry.samples.length > 50) entry.samples = entry.samples.slice(-50);

    // Determine trend from last 5 samples
    const recent = entry.samples.slice(-5);
    if (recent.length >= 3) {
      const diffs = [];
      for (let i = 1; i < recent.length; i++) {
        diffs.push(recent[i].restartCount - recent[i - 1].restartCount);
      }
      const avgDiff = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      if (avgDiff > 0.5) entry.trend = TREND.RISING;
      else if (avgDiff < -0.5) entry.trend = TREND.FALLING;
      else entry.trend = TREND.STABLE;
    }
  }

  /**
   * Calculate CPU percentage from Docker stats.
   * @private
   */
  _calcCpuPercent(stats) {
    const cpuStats = stats.cpu_stats || {};
    const precpu = stats.precpu_stats || {};
    const totalTicks = (cpuStats.system_cpu_usage || 0) - (precpu.system_cpu_usage || 0);
    const containerTicks = this._getContainerCpuTicks(cpuStats) - this._getContainerCpuTicks(precpu);
    const numCpus = cpuStats.online_cpus || 1;
    if (totalTicks <= 0) return 0;
    return (containerTicks / totalTicks) * numCpus * 100;
  }

  /** @private */
  _getContainerCpuTicks(cpuStats) {
    let ticks = 0;
    const cpuUsage = cpuStats.cpu_usage || {};
    for (const mode of Object.values(cpuUsage)) {
      if (typeof mode === 'number') ticks += mode;
    }
    return ticks;
  }

  /**
   * Simple linear regression: returns { slope, intercept }.
   * @private
   */
  _linearRegression(values) {
    const n = values.length;
    if (n < 2) return { slope: 0, intercept: values[0] || 0 };
    let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0;
    for (let i = 0; i < n; i++) {
      sumX += i;
      sumY += values[i];
      sumXY += i * values[i];
      sumX2 += i * i;
    }
    const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
    const intercept = (sumY - slope * sumX) / n;
    return { slope, intercept };
  }
}

/**
 * Check if any detection suggests an actionable fix.
 * @param {Array<object>} detections
 * @returns {boolean}
 */
function fixAction_suggested(detections) {
  return detections.some(d => d.suggestion || d.reason);
}

/**
 * Suggest a fix action based on detections.
 * @param {Array<object>} detections
 * @returns {{ type: string, target?: string }}
 */
function suggestFix(detections) {
  // Pick the first high-severity detection's container as target
  const high = detections.find(d => d.severity === 'high' || d.severity === 'critical' || d.risk === 'high');
  return { type: 'restart', target: high?.containerId || null };
}

/** Singleton predictor instance */
export const predictor = new PredictiveEngine();

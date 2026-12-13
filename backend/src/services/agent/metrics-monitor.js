// metrics-monitor.js — 轻量级指标异常检测:Docker stats 采样 + Z-Score/MAD 检测器
/**
 * Integrated into guardian-daemon for enhanced anomaly detection.
 */
import { getProjectDocker } from '../docker-hosts.js';
import { findProject } from '../scanner.js';

/** Default collection interval in ms */
const DEFAULT_INTERVAL = 15000; // 15 seconds

export class MetricsMonitor {
  constructor() {
    /** @type {Map<string, Array<object>>} containerId -> [{ timestamp, cpu, memory, netIO, blockIO }] */
    this.samples = new Map();
    /** Maximum samples retained per container */
    this.maxSamplesPerContainer = 100;
    /** @type {Array<object>} recent anomalies */
    this.anomalies = [];
    /** Maximum anomalies retained */
    this.maxAnomalies = 200;
    /** @type {NodeJS.Timeout|null} monitoring interval handle */
    this.monitoringInterval = null;
    /** @type {Set<string|number>} currently monitored project IDs */
    this.monitoredProjects = new Set();
    /** Collection interval override */
    this.collectionInterval = DEFAULT_INTERVAL;
  }

  // ─── Monitoring lifecycle ────────────────────────────────────────────

  /**
   * Start monitoring a project's containers.
   * Begins periodic stats collection at the configured interval.
   * @param {number|string} projectId
   * @returns {{ ok: boolean, error?: string }}
   */
  async startMonitoring(projectId) {
    const key = String(projectId);
    if (this.monitoredProjects.has(key)) return { ok: true };

    try {
      const project = findProject(projectId);
      if (!project) return { ok: false, error: '项目未找到' };

      this.monitoredProjects.add(key);

      // Initial collection
      await this.collectStats(projectId);

      // Start periodic collection if not already running
      if (!this.monitoringInterval) {
        this.monitoringInterval = setInterval(() => {
          this._collectAll();
        }, this.collectionInterval);
        // Don't let the interval keep the process alive
        if (this.monitoringInterval.unref) this.monitoringInterval.unref();
      }

      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  /**
   * Stop monitoring a project.
   * @param {number|string} projectId
   * @returns {{ ok: boolean }}
   */
  stopMonitoring(projectId) {
    const key = String(projectId);
    this.monitoredProjects.delete(key);

    // Stop interval if no projects are monitored
    if (this.monitoredProjects.size === 0 && this.monitoringInterval) {
      clearInterval(this.monitoringInterval);
      this.monitoringInterval = null;
    }

    return { ok: true };
  }

  /** @private */
  async _collectAll() {
    for (const projectId of this.monitoredProjects) {
      try {
        await this.collectStats(projectId);
      } catch (_) { /* swallow errors in background collection */ }
    }
  }

  // ─── Stats collection ────────────────────────────────────────────────

  /**
   * Collect one round of stats from all containers in a project.
   * @param {number|string} projectId
   * @returns {Promise<{ ok: boolean, collected?: number, error?: string }>}
   */
  async collectStats(projectId) {
    try {
      const project = findProject(projectId);
      if (!project) return { ok: false, error: '项目未找到' };

      const docker = getProjectDocker(project);
      const containers = await docker.listContainers({ all: true });
      let collected = 0;

      for (const c of containers) {
        // Filter to project containers
        if (!this._isProjectContainer(c, project)) continue;

        try {
          const containerId = c.Id.substring(0, 12);
          const stats = await docker.getContainer(c.Id).stats({ stream: false });
          if (!stats) continue;

          const sample = {
            timestamp: Date.now(),
            cpu: this._calcCpuPercent(stats),
            memory: this._calcMemoryPercent(stats),
            netIO: this._getNetIO(stats),
            blockIO: this._getBlockIO(stats),
          };

          // Store sample
          let samples = this.samples.get(containerId);
          if (!samples) {
            samples = [];
            this.samples.set(containerId, samples);
          }
          samples.push(sample);
          if (samples.length > this.maxSamplesPerContainer) {
            this.samples.set(containerId, samples.slice(-this.maxSamplesPerContainer));
          }

          collected++;

          // Run anomaly detection on this container
          this.detectAnomalies(containerId);
        } catch (_) { /* skip individual container errors */ }
      }

      return { ok: true, collected };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  // ─── Anomaly detection ───────────────────────────────────────────────

  /**
   * Z-Score anomaly detection.
   * Calculates mean and stddev, flags values beyond threshold standard deviations.
   * @param {number[]} values - Array of metric values
   * @param {number} threshold - Number of standard deviations (default 3.0)
   * @returns {Array<{ index: number, value: number, zScore: number }>}
   */
  detectZScoreAnomalies(values, threshold = 3.0) {
    if (!Array.isArray(values) || values.length < 3) return [];

    const n = values.length;
    const mean = values.reduce((a, b) => a + b, 0) / n;
    const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / n;
    const stddev = Math.sqrt(variance);

    if (stddev === 0) return []; // All values identical, no anomalies

    const anomalies = [];
    for (let i = 0; i < n; i++) {
      const zScore = Math.abs((values[i] - mean) / stddev);
      if (zScore > threshold) {
        anomalies.push({ index: i, value: values[i], zScore: Number(zScore.toFixed(2)) });
      }
    }
    return anomalies;
  }

  /**
   * MAD (Median Absolute Deviation) anomaly detection.
   * Uses median and MAD for robust detection against outliers.
   * @param {number[]} values - Array of metric values
   * @param {number} threshold - MAD multiplier (default 3.5)
   * @returns {Array<{ index: number, value: number, madScore: number }>}
   */
  detectMADAnomalies(values, threshold = 3.5) {
    if (!Array.isArray(values) || values.length < 3) return [];

    // Calculate median
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 !== 0
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;

    // Calculate MAD (median of |x_i - median|)
    const absoluteDeviations = values.map(v => Math.abs(v - median));
    const adSorted = [...absoluteDeviations].sort((a, b) => a - b);
    const adMid = Math.floor(adSorted.length / 2);
    const mad = adSorted.length % 2 !== 0
      ? adSorted[adMid]
      : (adSorted[adMid - 1] + adSorted[adMid]) / 2;

    if (mad === 0) return []; // All deviations identical, no anomalies detectable

    // Modified Z-Score: 0.6745 * (x_i - median) / MAD
    const k = 0.6745;
    const anomalies = [];
    for (let i = 0; i < values.length; i++) {
      const madScore = Math.abs(k * (values[i] - median) / mad);
      if (madScore > threshold) {
        anomalies.push({ index: i, value: values[i], madScore: Number(madScore.toFixed(2)) });
      }
    }
    return anomalies;
  }

  /**
   * Combined detection: run both Z-Score and MAD, merge results.
   * An anomaly is flagged if either detector triggers on the latest sample.
   * @param {string} containerId
   * @returns {{ ok: boolean, anomalies?: Array<object>, error?: string }}
   */
  detectAnomalies(containerId) {
    try {
      const samples = this.samples.get(containerId);
      if (!samples || samples.length < 5) return { ok: true, anomalies: [] };

      // Use last 20 samples for detection window
      const window = samples.slice(-20);
      const detectedAnomalies = [];

      // Check each metric dimension
      const metrics = ['cpu', 'memory', 'netIO', 'blockIO'];
      for (const metric of metrics) {
        const values = window.map(s => s[metric]).filter(v => typeof v === 'number' && !isNaN(v));
        if (values.length < 5) continue;

        // Only check the latest value against history
        const historyValues = values.slice(0, -1);
        const latestValue = values[values.length - 1];

        const _zAnomalies = this.detectZScoreAnomalies(historyValues);
        const _madAnomalies = this.detectMADAnomalies(historyValues);

        // Check if latest value is anomalous
        const mean = historyValues.reduce((a, b) => a + b, 0) / historyValues.length;
        const stddev = Math.sqrt(historyValues.reduce((sum, v) => sum + (v - mean) ** 2, 0) / historyValues.length);

        if (stddev > 0) {
          const zScore = Math.abs((latestValue - mean) / stddev);
          if (zScore > 3.0) {
            detectedAnomalies.push({
              containerId,
              metric,
              value: latestValue,
              detector: 'zscore',
              score: Number(zScore.toFixed(2)),
              timestamp: Date.now(),
            });
          }
        }

        // MAD check on latest
        const sorted = [...historyValues].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const median = sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        const deviations = historyValues.map(v => Math.abs(v - median)).sort((a, b) => a - b);
        const dMid = Math.floor(deviations.length / 2);
        const madVal = deviations.length % 2 !== 0 ? deviations[dMid] : (deviations[dMid - 1] + deviations[dMid]) / 2;

        if (madVal > 0) {
          const madScore = Math.abs(0.6745 * (latestValue - median) / madVal);
          if (madScore > 3.5) {
            detectedAnomalies.push({
              containerId,
              metric,
              value: latestValue,
              detector: 'mad',
              score: Number(madScore.toFixed(2)),
              timestamp: Date.now(),
            });
          }
        }
      }

      // Record anomalies
      for (const a of detectedAnomalies) {
        this._recordAnomaly(a);
      }

      return { ok: true, anomalies: detectedAnomalies };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  // ─── Trend prediction ────────────────────────────────────────────────

  /**
   * Simple linear regression for trend prediction.
   * Returns slope, intercept, and predicted next value.
   * @param {number[]} values - Time series values (oldest first)
   * @returns {{ slope: number, intercept: number, predicted: number, direction: string }}
   */
  predictTrend(values) {
    if (!Array.isArray(values) || values.length < 2) {
      return { slope: 0, intercept: values[0] || 0, predicted: values[0] || 0, direction: 'stable' };
    }

    const n = values.length;
    let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0;
    for (let i = 0; i < n; i++) {
      sumX += i;
      sumY += values[i];
      sumXY += i * values[i];
      sumX2 += i * i;
    }

    const denominator = n * sumX2 - sumX * sumX;
    if (denominator === 0) {
      return { slope: 0, intercept: values[0], predicted: values[0], direction: 'stable' };
    }

    const slope = (n * sumXY - sumX * sumY) / denominator;
    const intercept = (sumY - slope * sumX) / n;
    const predicted = slope * n + intercept;

    // Classify direction based on slope magnitude relative to mean
    const mean = sumY / n;
    const normalizedSlope = mean !== 0 ? Math.abs(slope / mean) : Math.abs(slope);

    let direction = 'stable';
    if (normalizedSlope > 0.02) {
      direction = slope > 0 ? 'rising' : 'falling';
    }

    return {
      slope: Number(slope.toFixed(4)),
      intercept: Number(intercept.toFixed(4)),
      predicted: Number(predicted.toFixed(4)),
      direction,
    };
  }

  // ─── Query methods ───────────────────────────────────────────────────

  /**
   * Get recent anomalies.
   * @param {number} limit - Maximum number of anomalies to return
   * @returns {Array<object>}
   */
  getAnomalies(limit = 50) {
    return this.anomalies.slice(-limit);
  }

  /**
   * Get samples for a specific container.
   * @param {string} containerId
   * @param {number} limit
   * @returns {Array<object>}
   */
  getSamples(containerId, limit = 50) {
    const samples = this.samples.get(containerId);
    if (!samples) return [];
    return samples.slice(-limit);
  }

  /**
   * Get monitoring status.
   * @returns {{ monitoredProjects: string[], totalContainers: number, anomalyCount: number, intervalMs: number }}
   */
  getStatus() {
    return {
      monitoredProjects: Array.from(this.monitoredProjects),
      totalContainers: this.samples.size,
      anomalyCount: this.anomalies.length,
      intervalMs: this.collectionInterval,
      running: this.monitoringInterval !== null,
    };
  }

  /**
   * Reset monitor state (useful for testing).
   */
  reset() {
    if (this.monitoringInterval) {
      clearInterval(this.monitoringInterval);
      this.monitoringInterval = null;
    }
    this.samples.clear();
    this.anomalies = [];
    this.monitoredProjects.clear();
  }

  // ─── Private helpers ─────────────────────────────────────────────────

  /** @private */
  _recordAnomaly(anomaly) {
    this.anomalies.push(anomaly);
    if (this.anomalies.length > this.maxAnomalies) {
      this.anomalies = this.anomalies.slice(-this.maxAnomalies);
    }
  }

  /** @private */
  _isProjectContainer(container, project) {
    const labels = container.Labels || {};
    const name = (container.Names && container.Names[0]) ? container.Names[0] : '';
    return labels['com.docker.compose.project'] === project.name ||
           labels['composeops.project'] === String(project.id) ||
           name.includes(String(project.name));
  }

  /** @private */
  _calcCpuPercent(stats) {
    const cpuStats = stats.cpu_stats || {};
    const precpu = stats.precpu_stats || {};
    const totalTicks = (cpuStats.system_cpu_usage || 0) - (precpu.system_cpu_usage || 0);
    const containerTicks = this._getContainerCpuTicks(cpuStats) - this._getContainerCpuTicks(precpu);
    const numCpus = cpuStats.online_cpus || 1;
    if (totalTicks <= 0) return 0;
    return Number(((containerTicks / totalTicks) * numCpus * 100).toFixed(2));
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

  /** @private */
  _calcMemoryPercent(stats) {
    const mem = stats.memory_stats || stats.memory || {};
    const usage = mem.usage || 0;
    const limit = mem.limit || 1;
    // Subtract cache from usage for more accurate percentage
    const cache = mem.cache || mem.inactive_file || 0;
    const effectiveUsage = Math.max(0, usage - cache);
    return Number(((effectiveUsage / limit) * 100).toFixed(2));
  }

  /** @private */
  _getNetIO(stats) {
    const networks = stats.networks || stats.network || {};
    let totalRx = 0;
    let totalTx = 0;
    for (const iface of Object.values(networks)) {
      totalRx += iface.rx_bytes || 0;
      totalTx += iface.tx_bytes || 0;
    }
    return totalRx + totalTx; // Total bytes transferred
  }

  /** @private */
  _getBlockIO(stats) {
    const io = stats.blkio_stats || stats.blkio || {};
    // blkio structure varies; try to extract read+write bytes
    let totalRead = 0;
    let totalWrite = 0;

    if (io.io_service_bytes_recursive) {
      for (const entry of io.io_service_bytes_recursive) {
        if (entry.op === 'read') totalRead += entry.value || 0;
        if (entry.op === 'write') totalWrite += entry.value || 0;
      }
    } else if (io.io_service_bytes) {
      totalRead = io.io_service_bytes.read || 0;
      totalWrite = io.io_service_bytes.write || 0;
    }

    return totalRead + totalWrite;
  }
}

/** Singleton metrics monitor instance */
export const metricsMonitor = new MetricsMonitor();

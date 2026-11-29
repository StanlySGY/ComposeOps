import { getActivityDocker } from './docker-hosts.js';
import { containerMetricValues } from '../lib/container-metric-values.js';

/** Read one resource snapshot; unsupported or missing counters remain null. */
export async function readContainerStat(containerId, docker = getActivityDocker(), signal) {
  const stat = await docker.getContainer(containerId).stats({ stream: false, ...(signal ? { abortSignal: signal } : {}) });
  return parseContainerStat(stat);
}

/** Share validity and working-set semantics with historical/Agent metrics. */
export function parseContainerStat(raw) {
  const values = containerMetricValues(raw);
  return {
    cpuPercent: round2(values.cpu),
    cpuReady: values.cpu !== null,
    memReady: values.memoryUsed !== null,
    memUsage: values.memoryUsed,
    memLimit: values.memoryLimit,
    memUsageMB: values.memoryUsed === null ? null : round2(values.memoryUsed / 1024 / 1024),
    memLimitMB: values.memoryLimit === null ? null : round2(values.memoryLimit / 1024 / 1024),
    memPercent: round2(values.memory),
    netIO: { rxBytes: values.network_rx, txBytes: values.network_tx },
    blockIO: { readBytes: values.disk_read, writeBytes: values.disk_write },
  };
}

function round2(value) {
  if (value === null || !Number.isFinite(value)) return null;
  return value > Number.MAX_VALUE / 100 ? value : Math.round(value * 100) / 100;
}

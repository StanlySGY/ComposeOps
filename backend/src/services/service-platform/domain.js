import { createHash } from 'node:crypto';
export const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const SERVICE_ACTIONS = ['start', 'stop', 'restart', 'pause', 'resume', 'reload', 'enable', 'disable'];
export const identityFingerprint = (s) =>
  digest({
    id: s.id,
    pid: s.pid,
    startedAt: s.startedAt,
    status: s.status,
    ...(s.runtime === 'systemd' ? { autostart: s.metadata?.enabled } : {}),
    ...(s.runtime === 'docker' ? { targets: s.metadata.containerIds, connection: s.metadata.hostRevision } : {}),
  });
export function normalizeService(s) {
  return {
    ports: [],
    resources: { cpuPercent: null, memoryBytes: null },
    dependencies: [],
    metadata: {},
    managed: false,
    ...s,
    capabilities: {
      inspect: true,
      logs: false,
      start: false,
      stop: false,
      restart: false,
      pause: false,
      resume: false,
      reload: false,
      enable: false,
      disable: false,
      configure: false,
      register: false,
      ...s.capabilities,
    },
    autostart: s.autostart ?? (s.metadata?.enabled ? { enabled: ['enabled', 'enabled-runtime'].includes(s.metadata.enabled), source: 'systemd', policy: s.metadata.enabled } : null),
    fingerprint: identityFingerprint(s),
    health: s.health || {
      status: s.status === 'failed' || s.status === 'degraded' ? 'unhealthy' : 'unknown',
      source: 'runtime',
      description: '运行状态不等同于业务健康',
    },
  };
}
export function serviceSummary(services) {
  return {
    total: services.length,
    managed: services.filter((s) => s.managed).length,
    running: services.filter((s) => s.status === 'running').length,
    stopped: services.filter((s) => s.status === 'stopped').length,
    attention: services.filter((s) => ['failed', 'degraded', 'unknown'].includes(s.status)).length,
  };
}

// Fictional effective configurations for the offline preview; no Docker access.
export function previewLogPolicies() {
  return {
    status: 'partial', complete: false, engineId: 'preview-engine', collectedAt: Date.now(),
    listedCount: 5, inspectedCount: 4, omittedCount: 0,
    counts: { unbounded: 1, rotating: 1, external: 1, disabled: 1, unknown: 1 },
    limits: { maxContainers: 200, concurrency: 4, timeoutMs: 8000, requestTimeoutMs: 1500 },
    rows: [
      { containerId: 'demo-wiki-api', name: 'wiki-api（示例）', projectName: 'knowledge-base', service: 'wiki-api', containerState: 'exited', driver: 'json-file', state: 'unbounded', reason: 'rotation_missing' },
      { containerId: 'demo-postgres', name: 'postgres（示例）', projectName: 'knowledge-base', service: 'postgres', containerState: 'running', driver: 'local', state: 'rotating', reason: 'rotation_configured', maxSize: '20m', maxFiles: 5, sizeDefault: true, filesDefault: true },
      { containerId: 'demo-homepage', name: 'homepage（示例）', projectName: 'homepage', service: 'homepage', containerState: 'running', driver: 'journald', state: 'external', reason: 'separate_retention' },
      { containerId: 'demo-redis', name: 'redis（示例）', projectName: 'cache', service: 'redis', containerState: 'running', driver: 'none', state: 'disabled', reason: 'logging_disabled' },
      { containerId: 'demo-worker', name: 'worker（示例）', projectName: 'sandbox', service: 'worker', containerState: 'running', driver: 'unknown', state: 'unknown', reason: 'inspect_failed' },
    ],
  };
}

// Read only the effective configuration of each existing container. The daemon's
// current defaults cannot tell us how an older container was created.
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' ? value.slice(0, 256) : '';
const unknown = (reason, driver = 'unknown') => ({ driver, state: 'unknown', reason });

function positiveSize(value) {
  if (typeof value !== 'string' || value.length > 40) return false;
  const match = /^([+]?(?:\d+(?:\.\d*)?|\.\d+)) ?([kmgtp](?:i?b)?|b)?$/i.exec(value);
  if (!match) return false;
  const power = { k: 1, m: 2, g: 3, t: 4, p: 5 }[match[2]?.[0].toLowerCase()] || 0;
  const bytes = Number(match[1]) * 1024 ** power;
  // Docker converts to signed int64 bytes. Sub-byte and overflowing values
  // cannot establish a positive rotation threshold.
  return Number.isFinite(bytes) && bytes >= 1 && bytes < 2 ** 63;
}

export function assessLogPolicy(logConfig) {
  if (!object(logConfig) || typeof logConfig.Type !== 'string' || !logConfig.Type) return unknown('missing_config');
  const driver = text(logConfig.Type);
  if (driver === 'none') return { driver, state: 'disabled', reason: 'logging_disabled' };
  if (!['json-file', 'local'].includes(driver)) return { driver, state: 'external', reason: 'separate_retention' };
  if (!object(logConfig.Config)) return unknown('missing_config', driver);
  const options = logConfig.Config;
  const maxFile = options['max-file'] === undefined ? (driver === 'local' ? '5' : '1') : options['max-file'];
  if (typeof maxFile !== 'string' || !/^\+?\d{1,16}$/.test(maxFile) || !Number.isSafeInteger(Number(maxFile)) || Number(maxFile) < 1) return unknown('invalid_config', driver);
  // Explicit -1 is seen on older Engines; never describe it as bounded.
  if (driver === 'json-file' && (options['max-size'] === undefined || options['max-size'] === '-1')) {
    return { driver, state: 'unbounded', reason: 'rotation_missing' };
  }
  const maxSize = options['max-size'] === undefined ? '20m' : options['max-size'];
  if (!positiveSize(maxSize)) return unknown('invalid_config', driver);
  // Keep Docker's original units. These are rotation settings, not measured
  // bytes or a hard disk quota (compression, oversize messages and cache differ).
  return { driver, state: 'rotating', reason: 'rotation_configured', maxSize, maxFiles: Number(maxFile),
    sizeDefault: options['max-size'] === undefined, filesDefault: options['max-file'] === undefined };
}

const failure = (reason, limits) => ({ status: 'failed', complete: false, reason, rows: [],
  listedCount: null, inspectedCount: 0, omittedCount: null, engineId: null, collectedAt: Date.now(), limits });

export async function collectContainerLogPolicies(docker, { maxContainers = 200, concurrency = 4, timeoutMs = 8000, requestTimeoutMs = 1500 } = {}) {
  const bounded = (value, maximum) => Number.isSafeInteger(value) && value > 0 ? Math.min(value, maximum) : maximum;
  maxContainers = bounded(maxContainers, 200);
  concurrency = bounded(concurrency, 4);
  timeoutMs = bounded(timeoutMs, 8000);
  requestTimeoutMs = bounded(requestTimeoutMs, 1500);
  const limits = { maxContainers, concurrency, timeoutMs, requestTimeoutMs };
  const deadline = Date.now() + timeoutMs;
  // Reserve time to verify Engine identity after inspection, even on partial scans.
  const inspectDeadline = deadline - Math.min(requestTimeoutMs, timeoutMs / 4);
  async function read(action, until = deadline) {
    const remaining = Math.min(requestTimeoutMs, until - Date.now());
    if (remaining <= 0) throw Object.assign(new Error('scan_limit'), { code: 'LOG_SCAN_TIMEOUT' });
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => action(controller.signal)),
        new Promise((_, reject) => { timer = setTimeout(() => {
          reject(Object.assign(new Error('scan_limit'), { code: 'LOG_SCAN_TIMEOUT' }));
          controller.abort();
        }, remaining); }),
      ]);
    } finally { clearTimeout(timer); }
  }
  let engine, inventory;
  try {
    [engine, inventory] = await Promise.all([
      read(abortSignal => docker.info({ abortSignal })),
      read(abortSignal => docker.listContainers({ all: true, abortSignal })),
    ]);
  } catch { return failure('inventory_unavailable', limits); }
  if (!Array.isArray(inventory) || typeof engine?.ID !== 'string' || !engine.ID) return failure('invalid_inventory', limits);
  const ids = new Set();
  if (inventory.some(row => !/^[a-f0-9]{64}$/.test(row?.Id || '') || ids.has(row.Id) || !ids.add(row.Id))) return failure('invalid_inventory', limits);
  const selected = inventory.slice(0, maxContainers), rows = new Array(selected.length);
  let cursor = 0, inspectedCount = 0;
  async function worker() {
    while (cursor < selected.length) {
      const index = cursor++, container = selected[index];
      const base = { containerId: container.Id, name: text(container.Names?.[0]).replace(/^\//, ''),
        containerState: text(container.State), projectName: text(container.Labels?.['com.docker.compose.project']),
        service: text(container.Labels?.['com.docker.compose.service']) };
      if (Date.now() >= inspectDeadline) { rows[index] = { ...base, ...unknown('scan_limit') }; continue; }
      try {
        const info = await read(abortSignal => docker.getContainer(container.Id).inspect({ abortSignal }), inspectDeadline);
        if (info?.Id !== container.Id) rows[index] = { ...base, ...unknown('identity_mismatch') };
        else { inspectedCount++; rows[index] = { ...base, ...assessLogPolicy(info.HostConfig?.LogConfig) }; }
      } catch (error) {
        rows[index] = { ...base, ...unknown(error?.code === 'LOG_SCAN_TIMEOUT' ? 'scan_limit' : error?.statusCode === 404 ? 'container_gone' : 'inspect_failed') };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, selected.length) }, worker));
  try {
    const after = await read(abortSignal => docker.info({ abortSignal }));
    if (after?.ID !== engine.ID) return failure('engine_changed', limits);
  } catch { return failure('engine_unverified', limits); }
  const counts = { unbounded: 0, rotating: 0, external: 0, disabled: 0, unknown: 0 };
  for (const row of rows) counts[row.state]++;
  const omittedCount = inventory.length - rows.length;
  const complete = omittedCount === 0 && counts.unknown === 0;
  return { status: complete ? 'ready' : 'partial', complete, rows, counts, listedCount: inventory.length,
    inspectedCount, omittedCount, engineId: engine.ID, collectedAt: Date.now(), limits };
}

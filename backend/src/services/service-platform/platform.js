import { resolveObservedServiceEvents } from '../../lib/event-query.js';
import db, { getSetting, setSetting, addOperation } from '../../lib/db.js';
import { getActiveHostId, hostConnectionRevision } from '../docker-hosts.js';
import { recordEvent } from '../event-center.js';
import { redactSecretValue, redactLogSnapshot } from '../../lib/secret-redactor.js';
import { DockerAdapter } from './runtimes/docker.js';
import { hostRequest } from './host-client.js';
import { normalizeService, serviceSummary, identityFingerprint, digest, fail, SERVICE_ACTIONS } from './domain.js';
const docker = new DockerAdapter(),
  cache = new Map(),
  locks = new Set(),
  history = new Map(),
  healthResults = new Map();
const read = (key, fallback) => {
  try {
    return JSON.parse(getSetting(key, JSON.stringify(fallback)));
  } catch {
    return fallback;
  }
};
const save = (key, value) => setSetting(key, JSON.stringify(value));
const prefKey = (id) => 'service-platform.pref.' + digest(id);
const opKey = (id) => 'service-platform.operation.' + id;
export function servicePreferences(id) {
  return read(prefKey(id), {});
}
function decorate(s) {
  const pref = servicePreferences(s.id);
  if (s.runtime === 'docker' && s.category === 'container' && pref.managed && !s.metadata.protected) {
    s.managed = true;
    s.capabilities = {
      ...s.capabilities,
      start: s.status === 'stopped',
      stop: ['running', 'degraded'].includes(s.status),
      restart: true,
      pause: s.status === 'running',
      resume: s.status === 'paused',
    };
  }
  return {
    ...s,
    group: pref.group || s.projectName || '',
    displayName: pref.displayName || s.displayName || s.name,
    healthCheck: pref.healthCheck || null,
    favorite: pref.favorite === true,
  };
}
export async function discoverServices(hostId = getActiveHostId(), fresh = false) {
  const revision = hostConnectionRevision(hostId);
  let state = cache.get(hostId);
  if (!state || state.revision !== revision) {
    state = { revision };
    cache.set(hostId, state);
  }
  if (state.pending) return state.pending;
  if (!fresh && state.value && Date.now() - state.value.sampledAt < 5000) return state.value;
  state.pending = (async () => {
    const results = await Promise.allSettled([
      docker.discover(hostId),
      hostId === 'local'
        ? hostRequest('/snapshot')
        : Promise.resolve({
            services: [],
            runtimes: [
              {
                runtime: 'host',
                status: 'unavailable',
                reason: '当前宿主连接器仅绑定本机；远程 Docker 节点不混入本机服务',
              },
            ],
          }),
    ]);
    const services = [],
      runtimes = [],
      ports = [];
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (r.status === 'fulfilled') {
        services.push(...r.value.services.map((s) => decorate(normalizeService(s))));
        runtimes.push(...r.value.runtimes);
        ports.push(...(r.value.ports || []));
      } else
        runtimes.push({
          runtime: i ? 'host' : 'docker',
          status: 'unavailable',
          reason: i ? '宿主连接器未接入或暂不可用' : 'Docker 节点暂不可用',
        });
    }
    for (const s of services.filter((s) => s.runtime === 'docker'))
      for (const p of s.ports) ports.push({ ...p, services: [s.id], source: 'docker' });
    let cursor = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (cursor < services.length) {
          const s = services[cursor++];
          if (hostId !== 'local' || !s.healthCheck) continue;
          const key = s.id + digest(s.healthCheck);
          let h = healthResults.get(key);
          if (!h || Date.now() - h.at > 30000) {
            try {
              h = { at: Date.now(), value: await hostRequest('/health', s.healthCheck) };
            } catch {
              h = {
                at: Date.now(),
                value: { status: 'unknown', source: s.healthCheck.type, description: '宿主健康采集不可用' },
              };
            }
            healthResults.set(key, h);
          }
          s.health = h.value;
          if (s.status === 'running' && s.health.status === 'unhealthy') s.status = 'degraded';
        }
      }),
    );
    for (const [key, h] of healthResults) if (Date.now() - h.at > 120000) healthResults.delete(key);
    const previous = new Map((state.value?.services || []).map((s) => [s.id, s]));
    for (const s of services) {
      const old = previous.get(s.id);
      if (s.status === 'running' && (!old || old.status !== 'running')) {
        try { resolveObservedServiceEvents({ hostId, serviceId: s.id, evidence: { status: s.status, sampledAt: Date.now() } }); } catch { /* secondary event evidence */ }
      }
      if (old && old.status !== s.status) {
        try {
          recordEvent({
            eventType: 'service_state',
            source: 'service-platform',
            title: `${s.displayName}：${old.status} → ${s.status}`,
            assetId: s.id,
            assetName: s.displayName,
            severity: ['failed', 'degraded'].includes(s.status) ? 'warning' : 'info',
            status: ['failed', 'degraded'].includes(s.status) ? 'open' : 'recorded',
            payload: { to: '/service-platform?service=' + encodeURIComponent(s.id), runtime: s.runtime, hostId, fromState: old.status, toState: s.status, correlationKey: hostId + ':' + s.id },
          });
        } catch {
          /* secondary event delivery */
        }
      }
      const points = history.get(s.id) || [];
      points.push({ at: Date.now(), ...s.resources });
      history.set(s.id, points.slice(-120));
    }
    for (const [id, old] of previous) {
      if (services.some((s) => s.id === id) || !runtimes.some((r) => r.runtime === old.runtime && r.status === 'ready'))
        continue;
      try {
        recordEvent({
          eventType: 'service_state',
          source: 'service-platform',
          title: `${old.displayName}：不再可见`,
          assetId: id,
          assetName: old.displayName,
          severity: 'info',
          status: 'recorded',
          payload: { runtime: old.runtime, hostId, correlationKey: hostId + ':' + id, reason: '退出、删除或采集范围变化，需核对原生运行时' },
        });
      } catch {
        /* secondary event delivery */
      }
    }
    // Bound observation memory, including short-lived processes.
    for (const [id, points] of history) if (points.at(-1)?.at < Date.now() - 15 * 60000) history.delete(id);
    const value = {
      sampledAt: Date.now(),
      hostId,
      services,
      runtimes,
      ports,
      summary: serviceSummary(services),
      partial: runtimes.some((r) => r.status !== 'ready'),
    };
    state.value = value;
    return value;
  })().finally(() => {
    state.pending = null;
  });
  return state.pending;
}
export async function inspectService(id, hostId = getActiveHostId()) {
  if (
    typeof id !== 'string' ||
    id.length > 1000 ||
    !/^(docker|systemd|process|pm2|supervisor|openvpn3):[A-Za-z0-9_-]+$/.test(id)
  )
    throw fail('服务标识无效');
  const s = id.startsWith('docker:')
    ? await docker.inspect(id, hostId)
    : hostId === 'local'
      ? await hostRequest('/inspect?id=' + encodeURIComponent(id))
      : null;
  if (!s) throw fail('此服务不属于当前节点', 404);
  const result = decorate(normalizeService(s));
  result.history = history.get(id) || [];
  const latest = cache.get(hostId)?.value?.services.find((s) => s.id === id);
  if (latest?.healthCheck) result.health = latest.health;
  return redactSecretValue(result);
}
export async function serviceLogs(id, hostId = getActiveHostId()) {
  const service = await inspectService(id, hostId);
  if (!service.capabilities.logs) throw fail('该服务未配置可读日志来源', 409);
  const result =
    service.runtime === 'docker' ? await docker.logs(service) : await hostRequest('/logs?id=' + encodeURIComponent(id));
  return { ...result, text: redactLogSnapshot(result.text, 128000).logs };
}
export function listServiceOperations(id = '') {
  return db
    .prepare("SELECT value FROM settings WHERE key LIKE 'service-platform.operation.%' ORDER BY rowid DESC LIMIT 200")
    .all()
    .map((r) => JSON.parse(r.value))
    .filter((x) => !id || x.id === id)
    .map((x) => ({ ...x, canReplay: false }));
}
export async function operateService(input, actor = 'admin') {
  const { id, action, requestId, expectedFingerprint, hostId, confirmed } = input;
  if (
    !/^[\da-f-]{36}$/i.test(requestId || '') ||
    !SERVICE_ACTIONS.includes(action) ||
    typeof id !== 'string' ||
    !hostId
  )
    throw fail('操作参数无效');
  if (confirmed !== true) throw fail('请确认操作对象和影响', 403);
  const fingerprint = digest({ id, action, expectedFingerprint, hostId }),
    existing = read(opKey(requestId), null);
  if (existing) {
    if (existing.fingerprint !== fingerprint) throw fail('相同请求标识的参数不同', 409);
    return existing;
  }
  if (
    db
      .prepare(
        "SELECT key FROM settings WHERE key LIKE 'service-platform.operation.%' AND json_extract(value,'$.id')=? AND json_extract(value,'$.status')='outcome_unknown' LIMIT 1",
      )
      .get(id)
  )
    throw fail('此服务存在结果未知的操作，请先核对原回执', 409);
  if (locks.has(id) || locks.has('request:' + requestId)) throw fail('服务有进行中的操作', 409);
  locks.add(id);
  locks.add('request:' + requestId);
  let record;
  try {
    const service = await inspectService(id, hostId);
    if (service.fingerprint !== expectedFingerprint) throw fail('服务状态已变化，请刷新后重新确认', 409);
    if (!service.capabilities[action]) throw fail(service.metadata.managementReason || '服务不支持该操作', 403);
    record = {
      id,
      hostId,
      action,
      requestId,
      fingerprint,
      actor,
      status: 'outcome_unknown',
      serviceName: service.displayName,
      startedAt: new Date().toISOString(),
      before: { status: service.status, pid: service.pid, autostart: service.autostart },
      risk: ['stop', 'restart', 'pause', 'disable'].includes(action) ? 'high' : 'medium',
      confirmed: true,
    };
    save(opKey(requestId), record);
    const result =
      service.runtime === 'docker'
        ? await docker.action(service, action)
        : await hostRequest('/operation', {
            id,
            action,
            requestId,
            expectedFingerprint: identityFingerprint(service),
            confirmed: true,
          });
    record = {
      ...record,
      status: result.status,
      verified: result.verified === true,
      error: result.error || '',
      finishedAt: new Date().toISOString(),
      after: result.after ? { status: result.after.status, pid: result.after.pid, autostart: result.after.autostart || result.after.metadata?.enabled } : result.states || null,
    };
    save(opKey(requestId), record);
    cache.delete(hostId);
    try {
      addOperation({
        action: 'service.' + action,
        status: record.status,
        projectName: service.displayName,
        detail: JSON.stringify({ runtime: service.runtime, requestId, id }),
      });
      recordEvent({
        eventType: 'operation',
        source: 'service-platform',
        title: `${service.displayName} · ${action}`,
        detail: record.status,
        assetId: id,
        assetName: service.displayName,
        payload: { requestId, to: '/service-platform?service=' + encodeURIComponent(id) },
      });
    } catch {
      record.warnings = ['操作已记录，次要事件写入失败'];
    }
    return record;
  } catch (e) {
    if (record) {
      record = {
        ...record,
        status: e.outcomeUnknown || e.statusCode >= 500 || !e.statusCode ? 'outcome_unknown' : 'failed',
        error:
          e.statusCode < 500 && !e.outcomeUnknown
            ? redactLogSnapshot(e.message, 1500).logs
            : '操作未确认完成，请核对服务状态和原请求记录',
        finishedAt: new Date().toISOString(),
      };
      save(opKey(requestId), record);
      return record;
    }
    throw e;
  } finally {
    locks.delete(id);
    locks.delete('request:' + requestId);
  }
}
export async function setServicePreferences(id, hostId, input) {
  const service = await inspectService(id, hostId);
  const current = servicePreferences(id);
  if (input.managed !== undefined && (!id.startsWith('docker:') || input.confirmed !== true))
    throw fail('纳管需要确认且仅适用于独立容器');
  const next = { ...current };
  if (input.favorite !== undefined) {
    if (typeof input.favorite !== 'boolean') throw fail('收藏状态无效');
    next.favorite = input.favorite;
  }
  for (const key of ['group', 'displayName'])
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'string' || input[key].length > 100) throw fail('名称过长');
      next[key] = input[key];
    }
  if (input.managed !== undefined) next.managed = input.managed === true;
  if (input.healthCheck !== undefined) {
    if (input.healthCheck !== null) {
      const c = input.healthCheck;
      if (
        hostId !== 'local' ||
        !['tcp', 'http'].includes(c.type) ||
        !Number.isInteger(c.port) ||
        !service.ports.some((p) => p.port === c.port && (service.runtime !== 'docker' || p.published))
      )
        throw fail('请选择该服务可见的本机监听或发布端口');
      if (
        c.path !== undefined &&
        (typeof c.path !== 'string' || !c.path.startsWith('/') || c.path.startsWith('//') || /[\r\n\0]/.test(c.path))
      )
        throw fail('HTTP 路径无效');
    }
    next.healthCheck = input.healthCheck;
  }
  save(prefKey(id), next);
  cache.delete(hostId);
  return next;
}
export async function registerServiceDefinition(input) {
  if (input.hostId !== 'local') throw fail('启动定义仅支持本机节点');
  if (input.confirmed !== true) throw fail('请确认启动定义', 403);
  const result = await hostRequest('/definition', input);
  cache.delete('local');
  return result;
}
export async function enrollHostService(id, confirmed, hostId) {
  if (hostId !== 'local') throw fail('宿主纳管仅支持本机节点');
  if (confirmed !== true) throw fail('请确认纳管', 403);
  const result = await hostRequest('/enroll', { id, confirmed: true });
  cache.delete('local');
  return result;
}
export function startServiceDiscovery() {
  const timer = setInterval(() => {
    void discoverServices('local', true).catch(() => {});
  }, 15000);
  timer.unref();
  void discoverServices('local').catch(() => {});
  return () => clearInterval(timer);
}

export function reconcileServiceOperation(input, actor = 'admin') {
  if (
    input.confirmed !== true ||
    input.confirmation !== '已人工核对，不重放' ||
    typeof input.reason !== 'string' ||
    input.reason.trim().length < 8
  )
    throw fail('需要人工核对说明和固定确认串');
  if (locks.has(input.id) || locks.has('request:' + input.requestId)) throw fail('请求仍在处理中，请等待原回执', 409);
  const fingerprint = digest({
    id: input.id,
    action: input.action,
    expectedFingerprint: input.expectedFingerprint,
    hostId: input.hostId,
  });
  const existing = read(opKey(input.requestId), null);
  if (existing && existing.fingerprint !== fingerprint) throw fail('原请求参数不匹配', 409);
  if (existing && existing.status !== 'outcome_unknown') return existing;
  const record = {
    ...(existing || {
      id: input.id,
      hostId: input.hostId,
      action: input.action,
      requestId: input.requestId,
      fingerprint,
      startedAt: new Date().toISOString(),
    }),
    status: existing ? 'reconciled_unknown' : 'closed_not_dispatched',
    verified: false,
    reconciledBy: actor,
    reconciledAt: new Date().toISOString(),
    reconcileReason: redactLogSnapshot(input.reason, 500).logs,
  };
  save(opKey(input.requestId), record);
  return record;
}

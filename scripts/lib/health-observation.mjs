import { performance } from 'node:perf_hooks';

const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID']);
const reasons = {
  ok: '健康检查通过', invalid_url: '健康检查地址无效', timeout: '健康检查超过期限',
  http_error: '健康接口返回非成功状态', invalid_json: '健康接口未返回有效 JSON',
  invalid_body: '健康接口状态字段无效', unhealthy: '健康接口报告异常',
  response_limit: '健康响应超过大小上限', network_error: '健康请求连接或读取失败',
};
function networkCode(error) {
  for (let item = error, depth = 0; item && depth < 5; item = item.cause, depth++) {
    if (NETWORK_CODES.has(item.code)) return item.code;
    for (const nested of Array.isArray(item.errors) ? item.errors.slice(0, 5) : []) if (NETWORK_CODES.has(nested?.code)) return nested.code;
  }
  return null;
}
const failure = code => Object.assign(new Error(code), { observationCode: code });
export async function probePublicHealth(value, { fetcher = fetch, timeoutMs = 10000, maxBytes = 65536, now = Date.now, monotonic = () => performance.now(), scheduleDelayMs = 0 } = {}) {
  const startedAt = now(), started = monotonic(), controller = new AbortController();
  let stage = 'config', httpStatus = null, timer, response, reader;
  const base = () => ({ startedAt, at: now(), latencyMs: Math.max(0, Math.round(monotonic() - started)), scheduleDelayMs: Math.max(0, Math.round(scheduleDelayMs)), stage, httpStatus });
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw failure('invalid_url');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) throw failure('invalid_url');
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(failure('timeout')); }, timeoutMs); });
    const work = async () => {
      stage = 'request';
      response = await fetcher(url, { method: 'GET', redirect: 'manual', signal: controller.signal });
      httpStatus = response.status;
      if (httpStatus !== 200) throw failure('http_error');
      stage = 'body';
      if (!response.body) throw failure('invalid_json');
      reader = response.body.getReader();
      const decoder = new TextDecoder(); let size = 0, text = '';
      for (;;) {
        const part = await reader.read(); if (part.done) break;
        size += part.value.byteLength;
        if (size > maxBytes) throw failure('response_limit');
        text += decoder.decode(part.value, { stream: true });
      }
      text += decoder.decode(); stage = 'validate';
      let body; try { body = JSON.parse(text); } catch { throw failure('invalid_json'); }
      if (!body || typeof body !== 'object' || typeof body.status !== 'string') throw failure('invalid_body');
      if (body.status !== 'ok') throw failure('unhealthy');
      return { ...base(), ok: true, code: 'ok', reason: reasons.ok };
    };
    return await Promise.race([work(), deadline]);
  } catch (error) {
    const code = stage === 'config' ? 'invalid_url' : controller.signal.aborted ? 'timeout' : Object.hasOwn(reasons, error.observationCode) ? error.observationCode : 'network_error';
    return { ...base(), ok: false, code, reason: reasons[code] || reasons.network_error, networkCode: networkCode(error) };
  } finally {
    clearTimeout(timer); controller.abort();
    try { const cancellation = reader ? reader.cancel() : response?.body?.cancel(); cancellation?.catch(() => {}); } catch { /* A receipt remains evidence even if cleanup fails. */ }
  }
}

/** Stop closes dispatch first and then drains the active probe before final reports. */
export function startHealthObservation(url, { intervalMs = 60000, probe = probePublicHealth, probeOptions, monotonic = () => performance.now(), onUpdate = () => {}, onError = () => {}, setTimer = setInterval, clearTimer = clearInterval } = {}) {
  const state = { checks: 0, completed: 0, pending: 0, failures: [], last: null, maxLatencyMs: 0, maxScheduleDelayMs: 0, missedIntervals: 0 };
  if (!url) return { state, stop: async () => state };
  if (!Number.isFinite(intervalMs) || intervalMs < 1) throw new Error('Invalid health interval');
  let stopped = false, active = null, due = monotonic();
  function check() {
    if (stopped) return;
    const delay = Math.max(0, monotonic() - due), missed = Math.floor(delay / intervalMs);
    state.missedIntervals += missed; due += (missed + 1) * intervalMs;
    state.maxScheduleDelayMs = Math.max(state.maxScheduleDelayMs, Math.round(delay));
    if (active) { state.missedIntervals++; return; }
    state.checks++; state.pending = 1;
    active = Promise.resolve().then(() => probe(url, { ...probeOptions, scheduleDelayMs: delay })).then(result => {
      state.completed++; state.pending = 0; state.last = result;
      state.maxLatencyMs = Math.max(state.maxLatencyMs, result.latencyMs || 0);
      if (!result.ok) state.failures.push(result);
    }).catch(() => {
      state.completed++; state.pending = 0;
      state.last = { at: Date.now(), ok: false, code: 'observer_error', reason: '健康检查器内部异常' };
      state.failures.push(state.last);
    }).finally(() => {
      active = null;
      if (!stopped) { try { onUpdate(state); } catch (error) { onError(error); } }
    });
  }
  check(); const timer = setTimer(check, intervalMs);
  return { state, async stop() { stopped = true; clearTimer(timer); await active; return state; } };
}

export function observationPassed({ interrupted, exitCode, elapsedSeconds, requiredSeconds, soakStatus, health }) {
  return !interrupted && exitCode === 0 && elapsedSeconds >= requiredSeconds && soakStatus === 'passed'
    && health.pending === 0 && health.checks === health.completed && !health.failures.length && !health.missedIntervals;
}

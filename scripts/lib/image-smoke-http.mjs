import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';

const failure = (code, message) => Object.assign(new Error(message), { code });
function positiveInteger(value, name, maximum = 2 ** 31 - 1) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new TypeError(`Invalid ${name}`);
}
function cancelBody(body) {
  try { body?.cancel()?.catch(() => {}); } catch { /* Cleanup must not mask the request result. */ }
}

/** One attempt, including body consumption. In particular, POSTs are never retried. */
export async function readSmokeResponse(url, {
  fetcher = fetch, timeoutMs = 10000, maxBytes = 1024 * 1024, statusOnly = false,
  method = 'GET', headers, body,
} = {}) {
  positiveInteger(timeoutMs, 'HTTP timeout');
  positiveInteger(maxBytes, 'response limit');
  const controller = new AbortController();
  const timeout = failure('IMAGE_HTTP_TIMEOUT', 'Image acceptance HTTP deadline exceeded');
  let timer, response, reader;
  // AbortSignal.timeout uses an unreferenced timer. A CLI awaiting a transport
  // with no active handles can otherwise exit 13 without reaching its finally.
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { reject(timeout); controller.abort(timeout); }, timeoutMs);
  });
  const work = async () => {
    response = await fetcher(url, { method, headers, body, redirect: 'manual', signal: controller.signal });
    // A transport that ignored abort may return after the outer finally ran.
    if (controller.signal.aborted) { cancelBody(response.body); throw timeout; }
    const result = { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], text: '' };
    if (statusOnly) return result;
    if (!response.body) throw failure('IMAGE_HTTP_BODY_MISSING', 'Image acceptance response has no body');
    reader = response.body.getReader();
    const decoder = new TextDecoder(); let bytes = 0;
    for (;;) {
      const part = await reader.read();
      controller.signal.throwIfAborted();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) throw failure('IMAGE_HTTP_RESPONSE_LIMIT', 'Image acceptance response exceeds size limit');
      result.text += decoder.decode(part.value, { stream: true });
    }
    result.text += decoder.decode();
    return result;
  };
  try { return await Promise.race([work(), deadline]); }
  finally {
    clearTimeout(timer); controller.abort();
    cancelBody(reader || response?.body);
  }
}

/** Read-only readiness retries share a monotonic total deadline and an attempt cap. */
export async function waitForImageHealth(base, {
  fetcher = fetch, timeoutMs = 360000, requestTimeoutMs = 2500, intervalMs = 500, maxAttempts = 120,
} = {}) {
  positiveInteger(timeoutMs, 'health timeout', 360000);
  positiveInteger(requestTimeoutMs, 'request timeout');
  positiveInteger(intervalMs, 'retry interval');
  positiveInteger(maxAttempts, 'attempt limit', 120);
  const started = performance.now();
  let attempts = 0, last = null;
  const remaining = () => Math.floor(timeoutMs - (performance.now() - started));
  while (attempts < maxAttempts && remaining() > 0) {
    attempts++;
    try {
      const response = await readSmokeResponse(new URL('/health', base), {
        fetcher, timeoutMs: Math.max(1, Math.min(requestTimeoutMs, remaining())), maxBytes: 65536,
      });
      if (response.status !== 200) last = { code: 'http_status', status: response.status };
      else {
        let data;
        try { data = JSON.parse(response.text); } catch { /* Record only a fixed code, never the body. */ }
        if (data?.status === 'ok') return { attempts, elapsedMs: Math.round(performance.now() - started) };
        last = { code: data === undefined ? 'invalid_json' : 'unhealthy', status: response.status };
      }
    } catch (error) {
      const codes = { IMAGE_HTTP_TIMEOUT: 'timeout', IMAGE_HTTP_RESPONSE_LIMIT: 'response_limit', IMAGE_HTTP_BODY_MISSING: 'missing_body' };
      last = { code: codes[error.code] || 'request_failed' };
    }
    if (attempts < maxAttempts && remaining() > 0) await delay(Math.min(intervalMs, remaining()));
  }
  throw Object.assign(failure('IMAGE_HEALTH_NOT_READY', 'Container did not become healthy'), {
    diagnostics: { attempts, elapsedMs: Math.round(performance.now() - started), last },
  });
}

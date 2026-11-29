import { addAbortSignal } from 'node:stream';

export const MAX_DOCKER_LOG_BYTES = 8 * 1024 * 1024;
const fail = (message, statusCode, code) => Object.assign(new Error(message), { statusCode, code });
const oversized = () => fail('日志快照超过读取上限，请缩小日志范围后重试；未返回不完整日志。', 413, 'LOG_SNAPSHOT_TOO_LARGE');

/** Stream a finite follow=false response, including error bodies, before buffering it. */
function openSnapshot(container, options, signal) {
  // Alternate transports and test doubles may implement logs directly.
  if (typeof container.modem?.dial !== 'function') return container.logs({ ...options, abortSignal: signal });
  return new Promise((resolve, reject) => {
    // Let the bounded reader handle every HTTP status. docker-modem otherwise
    // concatenates error bodies before returning an error to its caller.
    const statusCodes = Object.fromEntries(Array.from({ length: 500 }, (_, index) => [index + 100, true]));
    container.modem.dial({
      path: '/containers/' + encodeURIComponent(container.id) + '/logs?', method: 'GET',
      isStream: true, abortSignal: signal, statusCodes, options,
    }, (error, stream) => error ? reject(error) : resolve(stream));
  });
}

/** No partial snapshot is returned: truncating before secret discovery can expose a secret suffix. */
export async function readDockerLogSnapshot(container, {
  tail = 200, timestamps = false, signal, maxBytes = MAX_DOCKER_LOG_BYTES, timeoutMs = 15000,
} = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_DOCKER_LOG_BYTES) throw new TypeError('日志字节上限无效');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new TypeError('日志读取期限无效');
  if (!Number.isSafeInteger(tail) || tail < 1 || tail > 10000) throw new TypeError('日志行数必须为 1 至 10000');
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => controller.abort(fail('日志读取超时，请检查节点连接后重试。', 504, 'LOG_SNAPSHOT_TIMEOUT')), timeoutMs);
  let stream, rejectAborted;
  const aborted = new Promise((_, reject) => {
    rejectAborted = () => reject(controller.signal.reason);
    controller.signal.addEventListener('abort', rejectAborted, { once: true });
  });
  // A late transport response must also be destroyed after timeout/cancellation.
  const read = async () => {
    controller.signal.throwIfAborted();
    stream = await openSnapshot(container, { follow: false, stdout: true, stderr: true, tail, timestamps }, controller.signal);
    if (controller.signal.aborted) { stream?.destroy?.(); controller.signal.throwIfAborted(); }
    if (Buffer.isBuffer(stream) || stream instanceof Uint8Array) {
      if (stream.byteLength > maxBytes) throw oversized();
      return Buffer.from(stream);
    }
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw new TypeError('Docker 日志响应不是 Buffer 或 Readable');
    addAbortSignal(controller.signal, stream);
    const chunks = []; let size = 0;
    for await (const chunk of stream) {
      controller.signal.throwIfAborted();
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) throw oversized();
      chunks.push(bytes);
    }
    controller.signal.throwIfAborted();
    if (stream.statusCode && stream.statusCode !== 200) {
      throw fail(`Docker 日志读取失败（HTTP ${stream.statusCode}）`, stream.statusCode === 404 ? 404 : 502, 'DOCKER_LOG_REQUEST_FAILED');
    }
    return Buffer.concat(chunks, size);
  };
  try { return await Promise.race([read(), aborted]); }
  finally {
    clearTimeout(timer); signal?.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', rejectAborted);
    controller.abort(); stream?.destroy?.();
  }
}

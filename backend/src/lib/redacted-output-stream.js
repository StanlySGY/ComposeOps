import { harvestSecretValues, redactSecrets, redactSecretStreamTail, secretStreamHoldbackLength } from './secret-redactor.js';

const PENDING_LIMIT = 64 * 1024;
const PIECE_LENGTH = 4096;
const OUTPUT_LIMIT_NOTICE = '\n[输出含过长的未闭合字段，已停止记录此输出流的后续内容；操作仍会继续，请核对实际状态。]\n';

/** Keep ambiguous suffixes private until their secret/value boundary is known. */
export function createRedactedOutputStream(onOutput) {
  let pending = '', blocked = false, closed = false;
  return {
    write(chunk) {
      if (closed || blocked) return;
      const text = String(chunk ?? '');
      for (let start = 0; start < text.length;) {
        let end = Math.min(start + PIECE_LENGTH, text.length);
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
        const source = pending + text.slice(start, end);
        start = end;
        const hold = secretStreamHoldbackLength(source);
        const complete = hold ? source.slice(0, -hold) : source;
        pending = hold ? source.slice(-hold) : '';
        if (complete) {
          harvestSecretValues(complete);
          onOutput(redactSecrets(complete, { maxLength: Infinity }));
        }
        if (Buffer.byteLength(pending, 'utf8') > PENDING_LIMIT) {
          // Dropping only the key would expose the following value fragments.
          // Stop this stream rather than retaining unbounded private text.
          pending = ''; blocked = true; onOutput(OUTPUT_LIMIT_NOTICE); break;
        }
      }
    },
    end() {
      if (closed) return;
      closed = true;
      if (pending) onOutput(redactSecretStreamTail(pending));
      pending = '';
    },
  };
}

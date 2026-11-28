import { gunzipSync } from 'node:zlib';
import { authenticateTelemetry, ingestOtlp } from '../services/sre-telemetry.js';
import { safeIncidentData } from '../services/incident-store.js';

export default async function telemetryRoutes(fastify, { authenticate = authenticateTelemetry } = {}) {
  // OTLP/HTTP errors use google.rpc.Status JSON. The optional code/details fields
  // are omitted; exporters decide retryability from HTTP status and Retry-After.
  fastify.setErrorHandler((error, request, reply) => {
    const status = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : 500;
    if (status >= 500) request.log.error({ error: String(safeIncidentData(error.message)) }, '遥测接收失败');
    if (status === 429) reply.header('Retry-After', '60');
    reply.header('Cache-Control', 'no-store').code(status).type('application/json').send({ message: status >= 500 ? '遥测接收失败，请检查服务状态' : String(safeIncidentData(error.message || '遥测请求无效')) });
  });
  fastify.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const credential = await authenticate(request.headers.authorization);
    // Fastify gives each request its own object; no other hook writes this field.
    // eslint-disable-next-line require-atomic-updates
    request.telemetryCredential = credential;
    if (request.headers['content-encoding'] && !['identity', 'gzip'].includes(request.headers['content-encoding'])) throw Object.assign(new Error('仅支持 identity 或 gzip 编码'), { statusCode: 415 });
  });
  fastify.removeContentTypeParser('application/json');
  fastify.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 1024 * 1024 }, (request, body, done) => {
    try {
      const buffer = request.headers['content-encoding'] === 'gzip' ? gunzipSync(body, { maxOutputLength: 1024 * 1024 }) : body;
      done(null, JSON.parse(buffer.toString('utf8')));
    } catch { done(Object.assign(new Error('遥测 JSON 或压缩内容无效，解压后不得超过 1 MiB'), { statusCode: 400 })); }
  });
  for (const signal of ['traces', 'logs']) fastify.post('/' + signal, { bodyLimit: 1024 * 1024 }, async request => {
    ingestOtlp(request.body, signal, request.telemetryCredential); return {};
  });
}

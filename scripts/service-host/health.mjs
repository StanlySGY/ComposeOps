import http from 'node:http';
import net from 'node:net';
import { failure } from './common.mjs';
export function validateHealth(input) {
  if (
    !input ||
    !['http', 'tcp'].includes(input.type) ||
    !Number.isInteger(input.port) ||
    input.port < 1 ||
    input.port > 65535
  )
    throw failure('健康检查只支持本机 HTTP/TCP 与有效端口');
  const pathname = input.path || '/';
  if (
    typeof pathname !== 'string' ||
    !pathname.startsWith('/') ||
    pathname.startsWith('//') ||
    /[\r\n\0]/.test(pathname) ||
    pathname.length > 500
  )
    throw failure('健康检查路径无效');
  return { type: input.type, port: input.port, path: pathname };
}
export async function checkHealth(input) {
  const c = validateHealth(input),
    started = Date.now();
  return new Promise((resolve) => {
    let settled = false,
      connection;
    const finish = (ok, description) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      connection?.destroy();
      resolve({
        status: ok ? 'healthy' : 'unhealthy',
        source: c.type,
        description,
        checkedAt: new Date().toISOString(),
        durationMs: Date.now() - started,
      });
    };
    const timer = setTimeout(() => finish(false, '健康检查超时（3 秒）'), 3000);
    if (c.type === 'tcp') {
      connection = net.connect({ host: '127.0.0.1', port: c.port });
      connection.once('connect', () => finish(true, 'TCP 连接成功'));
    } else {
      connection = http.get({ host: '127.0.0.1', port: c.port, path: c.path, agent: false }, (res) => {
        res.destroy();
        finish(res.statusCode >= 200 && res.statusCode < 300, `HTTP ${res.statusCode}`);
      });
    }
    connection.once('error', () => finish(false, '本机端口连接失败'));
  });
}

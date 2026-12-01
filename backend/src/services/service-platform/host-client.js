import http from 'node:http';
import { fail } from './domain.js';
export function hostRequest(
  path,
  body,
  { socketPath = process.env.COMPOSEOPS_SERVICE_HOST_SOCKET, timeoutMs = 45000 } = {},
) {
  if (!socketPath) return Promise.reject(fail('宿主连接器未接入，请在运行时页面查看接入说明', 503));
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath, path, method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : {} },
      (res) => {
        let size = 0;
        const chunks = [];
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 8 * 1024 * 1024) {
            req.destroy(fail('宿主响应超过上限', 413));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          try {
            const value = JSON.parse(Buffer.concat(chunks).toString());
            if (res.statusCode !== 200)
              reject(
                Object.assign(fail(value.error || '宿主连接器拒绝请求', res.statusCode), {
                  outcomeUnknown: value.outcomeUnknown,
                }),
              );
            else resolve(value);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () =>
      req.destroy(Object.assign(fail('宿主连接器超时；写入结果需要核对', 504), { outcomeUnknown: !!body })),
    );
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

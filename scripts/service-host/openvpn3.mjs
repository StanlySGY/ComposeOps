import { entity, run, redact } from './common.mjs';
// Official openvpn3-linux sessions-list output, verified against upstream 1017fbef.
// Session paths are native identities. No PID control, disconnect or guessed restart.
export function parseSessions(text) {
  const blocks = String(text)
    .split(/(?=^\s*Path:\s*\/net\/openvpn\/v3\/sessions\/)/m)
    .filter((x) => /^\s*Path:/m.test(x));
  return blocks
    .map((block) => {
      const path = /^\s*Path:\s*(\S+)/m.exec(block)?.[1];
      if (!/^\/net\/openvpn\/v3\/sessions\/[A-Za-z0-9_]+$/.test(path || '')) return null;
      const field = (name) => new RegExp('^\\s*' + name + ':\\s*(.+)$', 'm').exec(block)?.[1]?.trim() || '';
      const status = field('Status'),
        created = field('Created').replace(/\s+PID:.*$/, '');
      return entity('openvpn3', path, {
        name: redact(field('Config name') || 'OpenVPN 3'),
        category: 'vpn',
        pid: Number(/\bPID:\s*(\d+)/.exec(block)?.[1]) || null,
        startedAt: created || null,
        status:
          /\bConnected\b/i.test(status) && !/disconnect/i.test(status)
            ? 'running'
            : /fail|error/i.test(status)
              ? 'failed'
              : 'unknown',
        capabilities: { inspect: true, logs: false, start: false, stop: false, restart: false },
        metadata: {
          sessionPath: path,
          application: 'OpenVPN 3',
          nativeState: redact(status),
          device: /\bDevice:\s*(\S+)/.exec(block)?.[1] || null,
          protected: true,
          managementReason: '原生 OpenVPN 3 会话；保留 VPN 管理权，仅观察，不按 PID 操作',
        },
      });
    })
    .filter(Boolean);
}
export class OpenVPN3Adapter {
  async discover() {
    try {
      const text = await run('openvpn3', ['sessions-list']);
      const services = parseSessions(text);
      if (!services.length && !/No sessions available/.test(text))
        return {
          services: [],
          runtimes: [{ runtime: 'openvpn3', status: 'partial', reason: '原生输出格式未知，未推断会话状态' }],
        };
      return { services, runtimes: [{ runtime: 'openvpn3', status: 'ready', count: services.length }] };
    } catch {
      return {
        services: [],
        runtimes: [
          {
            runtime: 'openvpn3',
            status: 'unavailable',
            reason: 'OpenVPN 3 未安装、会话管理器不可用或当前用户无权查询',
          },
        ],
      };
    }
  }
}

import { redactLogSnapshot } from '../../backend/src/lib/secret-redactor.js';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
export const failure = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export function redact(text) {
  return redactLogSnapshot(String(text ?? ''), 2_000_000).logs;
}
export const hash = (value) => createHash('sha256').update(String(value)).digest('hex');
export const textFile = (file) => readFile(file, 'utf8');
export function run(file, args, options = {}) {
  return new Promise((resolve, reject) =>
    execFile(
      file,
      args,
      {
        timeout: 12000,
        maxBuffer: 2 * 1024 * 1024,
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C', TZ: 'UTC', SYSTEMD_PAGER: '', SYSTEMD_COLORS: '0' },
        ...options,
      },
      (error, stdout, stderr) => {
        if (error && !(options.acceptExitCodes || []).includes(error.code))
          reject(
            Object.assign(
              failure(
                redact(stderr || error.message).slice(0, 1500),
                error.code === 'EACCES' || /denied|authentication|not permitted/i.test(stderr) ? 403 : 502,
              ),
              { outcomeUnknown: error.killed || error.signal != null },
            ),
          );
        else resolve(stdout);
      },
    ),
  );
}
export function entity(runtime, runtimeId, values = {}) {
  return {
    id: `${runtime}:${Buffer.from(runtimeId).toString('base64url')}`,
    runtime,
    runtimeId,
    hostId: 'local',
    name: runtimeId,
    displayName: '',
    category: 'service',
    status: 'unknown',
    pid: null,
    startedAt: null,
    ports: [],
    resources: { cpuPercent: null, memoryBytes: null },
    dependencies: [],
    capabilities: {
      inspect: true,
      logs: false,
      start: false,
      stop: false,
      restart: false,
      configure: false,
      register: false,
    },
    managed: false,
    source: runtime,
    confidence: 'verified',
    metadata: {},
    ...values,
  };
}
export function splitId(id) {
  if (
    typeof id !== 'string' ||
    id.length > 1000 ||
    !/^(systemd|process|pm2|supervisor|openvpn3):[A-Za-z0-9_-]+$/.test(id)
  )
    throw failure('服务标识无效');
  const i = id.indexOf(':');
  const key = Buffer.from(id.slice(i + 1), 'base64url').toString();
  if (Buffer.from(key).toString('base64url') !== id.slice(i + 1)) throw failure('服务标识编码无效');
  return [id.slice(0, i), key];
}
export const protectedName = (value) =>
  /openvpn|vpn|tailscale|ssh|network|docker|containerd|dbus|composeops|opsdash/i.test(value);
export const numberOrNull = (value) => (/^\d+$/.test(String(value)) && Number(value) < 2 ** 63 ? Number(value) : null);

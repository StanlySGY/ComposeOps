import { access, stat, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { entity, run, failure, redact, protectedName } from './common.mjs';
export class OptionalAdapters {
  constructor(config) {
    this.config = config;
  }
  async pm2(action = 'list', s) {
    const home = this.config.pm2Home || path.join(os.homedir(), '.pm2');
    const socket = path.join(home, 'rpc.sock');
    if (!(await stat(socket)).isSocket()) throw failure('PM2 daemon 未运行');
    const root =
      this.config.pm2ModuleRoot || path.dirname(path.dirname(await realpath((await run('which', ['pm2'])).trim())));
    const target = s
      ? JSON.stringify({ nativeId: s.metadata.nativeId, name: s.name, createdAt: s.metadata.createdAt, pid: s.pid })
      : '';
    return JSON.parse(
      await run(process.execPath, [
        fileURLToPath(new URL('./pm2-rpc.cjs', import.meta.url)),
        root,
        home,
        action,
        target,
      ]),
    );
  }
  async discover() {
    const services = [],
      runtimes = [];
    try {
      const list = await this.pm2();
      for (const p of list) {
        const id = String(p.pm_id) + '@' + String(p.name),
          allowed = (this.config.allowedPm2 || []).includes(p.name) && !protectedName(p.name);
        services.push(
          entity('pm2', id, {
            name: p.name,
            pid: p.pid || null,
            startedAt: p.pm2_env?.pm_uptime ? new Date(p.pm2_env.pm_uptime).toISOString() : null,
            status: p.pm2_env?.status === 'online' ? 'running' : p.pm2_env?.status === 'errored' ? 'failed' : 'stopped',
            managed: allowed,
            resources: { cpuPercent: p.monit?.cpu ?? null, memoryBytes: p.monit?.memory ?? null },
            capabilities: { inspect: true, logs: true, start: allowed, stop: allowed, restart: allowed },
            metadata: {
              nativeId: String(p.pm_id),
              createdAt: String(p.pm2_env?.created_at || ''),
              namespace: p.pm2_env?.namespace,
              restarts: p.pm2_env?.restart_time,
              manager: 'PM2',
              managementReason: allowed ? '已授权 PM2 管理' : '未授权写入',
            },
          }),
        );
      }
      runtimes.push({ runtime: 'pm2', status: 'ready' });
    } catch (e) {
      runtimes.push({ runtime: 'pm2', status: 'unavailable', reason: redact(e.message).slice(0, 250) });
    }
    try {
      if (!this.config.supervisorConfig) throw failure('未配置 Supervisor 本机配置路径');
      await access(this.config.supervisorConfig);
      const text = await run('supervisorctl', ['-c', this.config.supervisorConfig, 'status'], { acceptExitCodes: [3] });
      for (const line of text.trim().split('\n')) {
        const [name, state] = line.trim().split(/\s+/);
        if (
          !name ||
          !/^[-A-Za-z0-9_.:]+$/.test(name) ||
          name.startsWith('-') ||
          !['RUNNING', 'STOPPED', 'STARTING', 'BACKOFF', 'STOPPING', 'EXITED', 'FATAL', 'UNKNOWN'].includes(state)
        )
          continue;
        const allowed = (this.config.allowedSupervisor || []).includes(name) && !protectedName(name);
        services.push(
          entity('supervisor', name, {
            name,
            status: state === 'RUNNING' ? 'running' : ['FATAL', 'BACKOFF'].includes(state) ? 'failed' : 'stopped',
            pid: Number(/pid (\d+)/.exec(line)?.[1]) || null,
            managed: allowed,
            capabilities: { inspect: true, logs: true, start: allowed, stop: allowed, restart: allowed },
            metadata: { nativeState: state, manager: 'Supervisor' },
          }),
        );
      }
      runtimes.push({ runtime: 'supervisor', status: 'ready' });
    } catch (e) {
      runtimes.push({ runtime: 'supervisor', status: 'unavailable', reason: redact(e.message).slice(0, 250) });
    }
    return { services, runtimes };
  }
  async action(s, action) {
    if (!s.managed || !['start', 'stop', 'restart'].includes(action)) throw failure('运行时没有授权此操作', 403);
    const current = (await this.discover()).services.find((x) => x.id === s.id);
    if (!current || current.pid !== s.pid || current.startedAt !== s.startedAt || current.managed !== true)
      throw failure('原生运行时身份已变化', 409);
    if (s.runtime === 'pm2') await this.pm2(action, s);
    else await run('supervisorctl', ['-c', this.config.supervisorConfig, action, s.runtimeId]);
    return (await this.discover()).services.find((x) => x.id === s.id);
  }
  async logs(s) {
    return {
      bounded: true,
      text: redact(
        s.runtime === 'pm2'
          ? (await this.pm2('logs', s)).text
          : await run('supervisorctl', ['-c', this.config.supervisorConfig, 'tail', s.runtimeId, 'stdout']),
      ).slice(-128000),
    };
  }
}

import { entity, run, failure, protectedName, numberOrNull, redact } from './common.mjs';
const unitPattern = /^[a-zA-Z0-9_.@:\\-]+\.service$/;
export function validateUnit(unit) {
  if (!unitPattern.test(unit) || unit.startsWith('-') || unit.length > 250) throw failure('无效的 systemd unit');
  return unit;
}
export const unitArgs = (scope) =>
  scope === 'user' ? ['--user', '--no-ask-password', '--no-pager'] : ['--system', '--no-ask-password', '--no-pager'];
export function parseProperties(text) {
  return Object.fromEntries(
    text
      .split('\n')
      .filter((x) => x.includes('='))
      .map((x) => {
        const n = x.indexOf('=');
        return [x.slice(0, n), x.slice(n + 1)];
      }),
  );
}
const properties =
  'Id,Description,ActiveState,SubState,LoadState,UnitFileState,MainPID,ControlGroup,MemoryCurrent,CPUUsageNSec,ActiveEnterTimestamp,FragmentPath,Requires,Wants,After,Result,ExecMainStatus,Restart,CanReload';
export class SystemdAdapter {
  constructor(config) {
    this.config = config;
    this.previous = new Map();
  }
  allowed(scope, unit) {
    return !protectedName(unit) && (this.config.allowedUnits || []).includes(`${scope}:${unit}`);
  }
  async read(scope, unit) {
    if (!['user', 'system'].includes(scope)) throw failure('systemd 范围无效');
    validateUnit(unit);
    const p = parseProperties(await run('systemctl', [...unitArgs(scope), 'show', unit, `--property=${properties}`]));
    if (p.LoadState === 'not-found') throw failure('服务不存在', 404);
    const now = Date.now(),
      key = `${scope}:${unit}`,
      old = this.previous.get(key),
      ns = numberOrNull(p.CPUUsageNSec);
    const cpu =
      old && ns !== null && old.ns !== null && ns >= old.ns && now > old.at
        ? (ns - old.ns) / (now - old.at) / 1e4
        : null;
    this.previous.set(key, { ns, at: now });
    const allowed = this.allowed(scope, unit),
      active = p.ActiveState === 'active',
      failed = p.ActiveState === 'failed';
    return entity('systemd', key, {
      name: unit,
      displayName: redact(p.Description),
      status: failed
        ? 'failed'
        : active
          ? 'running'
          : ['activating', 'deactivating', 'reloading'].includes(p.ActiveState)
            ? 'transitioning'
            : 'stopped',
      pid: Number(p.MainPID) || null,
      startedAt:
        p.ActiveEnterTimestamp && Number.isFinite(Date.parse(p.ActiveEnterTimestamp))
          ? new Date(p.ActiveEnterTimestamp).toISOString()
          : null,
      managed: allowed,
      resources: { cpuPercent: cpu, memoryBytes: numberOrNull(p.MemoryCurrent) },
      capabilities: {
        inspect: true,
        logs: true,
        start: allowed && !active,
        stop: allowed && active,
        restart: allowed,
        reload: allowed && active && p.CanReload === 'yes',
        enable: allowed && p.UnitFileState === 'disabled',
        disable: allowed && ['enabled', 'enabled-runtime'].includes(p.UnitFileState),
        configure: false,
        register: false,
      },
      dependencies: [...new Set((p.Requires || '').split(' ').filter(Boolean))].map((name) => ({
        name,
        runtime: 'systemd',
        type: 'declared',
        relationship: 'requires',
      })),
      metadata: {
        scope,
        unit,
        activeState: p.ActiveState,
        subState: p.SubState,
        controlGroup: p.ControlGroup,
        unitFile: p.FragmentPath,
        enabled: p.UnitFileState,
        result: p.Result,
        exitCode: p.ExecMainStatus,
        restartPolicy: p.Restart,
        application: /openvpn/i.test(unit) ? 'OpenVPN' : null,
        protected: protectedName(unit),
        managementReason: allowed
          ? '已授权原生 systemd 管理'
          : protectedName(unit)
            ? '关键网络或管理服务，默认仅观察'
            : '宿主尚未授权此 unit；可查看状态和日志',
      },
    });
  }
  async discover() {
    const services = [],
      runtimes = [];
    for (const scope of ['system', 'user']) {
      try {
        const [units, files] = await Promise.all([
          run('systemctl', [...unitArgs(scope), 'list-units', '--type=service', '--all', '--plain', '--no-legend']),
          run('systemctl', [...unitArgs(scope), 'list-unit-files', '--type=service', '--no-legend']),
        ]);
        const names = [
          ...new Set(
            [
              ...units.split('\n').map((x) => x.trim().replace(/^●\s*/, '').split(/\s+/)[0]),
              ...files
                .split('\n')
                .filter((x) => /\s(enabled|enabled-runtime)\s/.test(x))
                .map((x) => x.trim().split(/\s+/)[0]),
            ].filter((x) => unitPattern.test(x) && !x.endsWith('@.service')),
          ),
        ];
        let cursor = 0,
          unreadable = 0,
          absent = 0;
        await Promise.all(
          Array.from({ length: 4 }, async () => {
            while (cursor < names.length) {
              const name = names[cursor++];
              try {
                services.push(await this.read(scope, name));
              } catch (error) {
                if (error.statusCode === 404) absent++;
                else unreadable++;
              }
            }
          }),
        );
        runtimes.push({
          runtime: 'systemd',
          scope,
          status: unreadable ? 'partial' : 'ready',
          unreadable,
          absent,
          count: services.filter((s) => s.metadata.scope === scope).length,
        });
      } catch (e) {
        runtimes.push({ runtime: 'systemd', scope, status: 'unavailable', reason: e.message });
      }
    }
    return { services, runtimes };
  }
  async inspect(runtimeId) {
    const i = runtimeId.indexOf(':');
    return this.read(runtimeId.slice(0, i), runtimeId.slice(i + 1));
  }
  async action(service, action) {
    const { scope, unit } = service.metadata;
    if (!this.allowed(scope, unit)) throw failure('宿主没有授权此服务操作', 403);
    if (!['start', 'stop', 'restart', 'reload', 'enable', 'disable'].includes(action) || !service.capabilities[action]) throw failure('不支持此操作', 403);
    await run('systemctl', [...unitArgs(scope), action, validateUnit(unit)], { timeout: 30000 });
    return this.read(scope, unit);
  }
  async logs(service) {
    return {
      text: redact(
        await run('journalctl', [
          ...(service.metadata.scope === 'user' ? ['--user'] : []),
          '-u',
          validateUnit(service.metadata.unit),
          '--no-pager',
          '-n',
          '300',
          '--output=short-iso',
        ]),
      ).slice(-128000),
      bounded: true,
      source: 'journalctl',
    };
  }
}

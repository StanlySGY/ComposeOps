import { readdir, readFile, readlink, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { entity, failure, run, redact, protectedName } from './common.mjs';
export function parseStat(text) {
  const end = text.lastIndexOf(')'),
    pid = Number(text.slice(0, text.indexOf(' '))),
    rest = text.slice(end + 2).split(' ');
  if (end < 0 || rest.length < 22) throw failure('进程快照无效');
  return {
    pid,
    name: text.slice(text.indexOf('(') + 1, end),
    state: rest[0],
    ppid: Number(rest[1]),
    ticks: Number(rest[11]) + Number(rest[12]),
    startTicks: rest[19],
    rssPages: Number(rest[21]),
  };
}
export function ownerFor(cgroup, units) {
  if (/(?:docker[-/][a-f0-9]{12,}|kubepods|libpod)/.test(cgroup)) return 'container';
  const paths = cgroup.split('\n').map((x) => x.split(':').slice(2).join(':'));
  const match = units
    .filter(
      (s) =>
        !/^user@/.test(s.name) &&
        s.metadata.controlGroup &&
        paths.some((p) => p === s.metadata.controlGroup || p.startsWith(s.metadata.controlGroup + '/')),
    )
    .sort((a, b) => b.metadata.controlGroup.length - a.metadata.controlGroup.length)[0];
  return (
    match?.id || (/[^/]+\.service(?:\/|$)/.test(cgroup.replace(/user@\d+\.service/g, '')) ? 'native-manager' : null)
  );
}
export function safeCommand(argv) {
  // Do not guess whether positional arguments are credentials. Show only executable and option names.
  return argv
    .map((v, i) =>
      i === 0
        ? redact(v)
        : v.startsWith('-')
          ? v.split('=')[0] + (v.includes('=') ? '=[REDACTED]' : '')
          : '[参数已隐藏]',
    )
    .join(' ')
    .slice(0, 1600);
}
export class ProcessAdapter {
  constructor(config) {
    this.config = config;
    this.previous = new Map();
    this.clockTicks = 100;
    this.pageSize = 4096;
  }
  async init() {
    this.boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
    this.bootTime = Number(/^btime (\d+)$/m.exec(await readFile('/proc/stat', 'utf8'))[1]) * 1000;
    this.clockTicks = Number((await run('getconf', ['CLK_TCK'])).trim());
    this.pageSize = Number((await run('getconf', ['PAGESIZE'])).trim());
    try {
      await run('python3', [
        '-c',
        'import os,signal;assert hasattr(os,"pidfd_open") and hasattr(signal,"pidfd_send_signal")',
      ]);
      this.canSignal = true;
    } catch {
      this.canSignal = false;
    }
  }
  async read(pid, units = []) {
    const [raw, cgroup, command, info] = await Promise.all([
      readFile(`/proc/${pid}/stat`, 'utf8'),
      readFile(`/proc/${pid}/cgroup`, 'utf8'),
      readFile(`/proc/${pid}/cmdline`),
      stat(`/proc/${pid}`),
    ]);
    const p = parseStat(raw),
      argv = command.toString().split('\0').filter(Boolean),
      owner = ownerFor(cgroup, units),
      now = Date.now(),
      key = `${this.boot}:${pid}:${p.startTicks}`,
      old = this.previous.get(key);
    const cpu =
      old && now > old.at
        ? Math.max(0, ((p.ticks - old.ticks) / this.clockTicks / ((now - old.at) / 1000)) * 100)
        : null;
    this.previous.set(key, { at: now, ticks: p.ticks });
    const owned = info.uid === process.getuid(),
      protectedProcess =
        pid <= 1 ||
        pid === process.pid ||
        protectedName(`${p.name} ${argv[0] || ''}`) ||
        owner !== null ||
        p.ppid === process.pid;
    const allowed = owned && !protectedProcess && this.config.allowProcessStop === true && this.canSignal === true;
    let cwd = '';
    try {
      cwd = await readlink(`/proc/${pid}/cwd`);
    } catch {
      /* inaccessible */
    }
    return entity('process', key, {
      name: p.name,
      category: /openvpn/i.test(p.name) ? 'vpn' : 'process',
      status: p.state === 'Z' ? 'stopped' : 'running',
      pid,
      startedAt: new Date(this.bootTime + (Number(p.startTicks) / this.clockTicks) * 1000).toISOString(),
      resources: { cpuPercent: cpu, memoryBytes: p.rssPages * this.pageSize },
      confidence: owner ? 'verified' : 'unclassified',
      capabilities: {
        inspect: true,
        logs: false,
        start: false,
        restart: false,
        stop: allowed,
        register: owned && !protectedProcess && this.config.allowRegistration === true,
      },
      dependencies: p.ppid > 1 ? [{ name: `PID ${p.ppid}`, type: 'observed', relationship: 'parent' }] : [],
      metadata: {
        bootId: this.boot,
        startTicks: p.startTicks,
        uid: info.uid,
        ppid: p.ppid,
        cwd,
        command: safeCommand(argv),
        executable: argv[0] || '',
        owner,
        protected: protectedProcess,
        application: /openvpn/i.test(p.name) ? 'OpenVPN' : null,
        ...(/openvpn/i.test(p.name)
          ? {
              configPath:
                argv[argv.indexOf('--config') + 1] && argv.includes('--config')
                  ? redact(argv[argv.indexOf('--config') + 1])
                  : null,
              device: argv.includes('--dev') ? argv[argv.indexOf('--dev') + 1] : null,
            }
          : {}),
        managementReason: protectedProcess
          ? '由原生管理器管理或关键进程，仅观察'
          : owned
            ? '待识别进程；无启动定义，不能重启'
            : '其他用户进程，仅观察',
      },
    });
  }
  async discover(units, managedPids = new Set()) {
    if (!this.boot) await this.init();
    const ids = (await readdir('/proc')).filter((x) => /^\d+$/.test(x)).map(Number);
    const services = [];
    let unreadable = 0,
      cursor = 0;
    await Promise.all(
      Array.from({ length: 12 }, async () => {
        while (cursor < ids.length) {
          const pid = ids[cursor++];
          try {
            const s = await this.read(pid, units);
            if (!s.metadata.owner && !managedPids.has(pid) && s.metadata.executable && s.status !== 'stopped')
              services.push(s);
          } catch {
            unreadable++;
          }
        }
      }),
    );
    const cutoff = Date.now() - 120000;
    for (const [k, v] of this.previous) if (v.at < cutoff) this.previous.delete(k);
    return {
      services,
      runtimes: [{ runtime: 'process', status: 'ready', count: services.length, unreadable, scope: 'host' }],
    };
  }
  async inspect(key) {
    if (!/^[a-f0-9-]{36}:\d+:\d+$/.test(key)) throw failure('进程身份格式无效');
    const [boot, pid, ticks] = key.split(':');
    const s = await this.read(Number(pid));
    if (s.metadata.bootId !== boot || s.metadata.startTicks !== ticks) throw failure('进程已退出或 PID 已复用', 409);
    return s;
  }
  async action(service, action) {
    if (action !== 'stop' || !service.capabilities.stop) throw failure('该进程没有授权的停止能力', 403);
    await run('python3', [
      fileURLToPath(new URL('./pidfd_signal.py', import.meta.url)),
      String(service.pid),
      service.metadata.bootId,
      service.metadata.startTicks,
      String(service.metadata.uid),
    ]);
    return {
      ...service,
      status: 'transitioning',
      metadata: {
        ...service.metadata,
        signalDelivered: true,
        managementReason: '已向固定进程发送 SIGTERM，正在核对退出状态',
      },
    };
  }
}

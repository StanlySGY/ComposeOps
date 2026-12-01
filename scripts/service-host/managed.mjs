import { mkdir, readFile, writeFile, rename, access, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { hash, failure, run, protectedName } from './common.mjs';
export const quote = (s) => '"' + s.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%') + '"';
export function validateDefinition(input) {
  const name = String(input.name || '').trim(),
    argv = input.argv,
    cwd = input.cwd;
  if (!name || /[\r\n\0]/.test(name) || name.length > 100 || protectedName(name))
    throw failure('名称为空、过长或属于受保护服务');
  if (
    !Array.isArray(argv) ||
    !argv.length ||
    argv.length > 80 ||
    argv.some((x) => typeof x !== 'string' || x.length > 4096 || /[\0\r\n]/.test(x)) ||
    !path.isAbsolute(argv[0])
  )
    throw failure('请提供绝对路径可执行文件和独立参数数组');
  if (!path.isAbsolute(cwd || '') || /[\0\r\n]/.test(cwd)) throw failure('工作目录必须是绝对路径');
  if (protectedName(argv[0])) throw failure('VPN 和关键管理进程必须保留原生管理方式', 403);
  const env = input.environment || {};
  if (
    typeof env !== 'object' ||
    Array.isArray(env) ||
    Object.keys(env).length > 80 ||
    Object.entries(env).some(
      ([k, v]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string' || /[\0\r\n]/.test(v) || v.length > 4096,
    )
  )
    throw failure('环境变量格式无效');
  return {
    name,
    argv,
    cwd,
    environment: env,
    restart: input.restart === true,
    observedId: typeof input.observedId === 'string' ? input.observedId : null,
  };
}
export class ManagedDefinitions {
  constructor(config, systemd, processes) {
    this.config = config;
    this.systemd = systemd;
    this.processes = processes;
    this.dir = config.stateDir;
  }
  async load() {
    try {
      this.definitions = JSON.parse(await readFile(path.join(this.dir, 'definitions.json'), 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      this.definitions = [];
    }
    for (const d of this.definitions) this.allow(d.unit);
  }
  allow(unit) {
    this.config.allowedUnits = [...new Set([...(this.config.allowedUnits || []), `user:${unit}`])];
  }
  async save(input) {
    if (this.saving) throw failure('另一份启动定义正在保存', 409);
    this.saving = true;
    try {
      return await this.saveDefinition(input);
    } finally {
      this.saving = false;
    }
  }
  async saveDefinition(input) {
    if (!this.config.allowRegistration) throw failure('宿主未开启服务登记', 403);
    const d = validateDefinition(input);
    await access(d.argv[0], 1);
    if (!(await stat(d.cwd)).isDirectory()) throw failure('工作目录不是目录');
    if (d.observedId) {
      const s = await this.processes.inspect(d.observedId);
      if (!s.capabilities.register) throw failure('该进程不能登记', 403);
    }
    const id = hash(d.name).slice(0, 20),
      unit = `sop-${id}.service`;
    if (this.definitions.some((x) => x.unit === unit)) throw failure('同名服务已经登记', 409);
    const dir = path.join(os.homedir(), '.config/systemd/user');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const text = `[Unit]\nDescription=${d.name.replaceAll('%', '%%')}\n[Service]\nType=exec\nWorkingDirectory=${quote(d.cwd)}\nExecStart=${d.argv.map((v) => quote(v.replaceAll('$', '$$'))).join(' ')}\n${Object.entries(
      d.environment,
    )
      .map(([k, v]) => 'Environment=' + quote(k + '=' + v))
      .join(
        '\n',
      )}\nRestart=${d.restart ? 'on-failure' : 'no'}\nNoNewPrivileges=yes\n[Install]\nWantedBy=default.target\n`;
    await writeFile(path.join(dir, unit), text, { mode: 0o600, flag: 'wx' });
    const definition = { ...d, unit, createdAt: new Date().toISOString() };
    const next = [...this.definitions, definition];
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(this.dir, 'definitions.json.tmp');
    await writeFile(tmp, JSON.stringify(next), { mode: 0o600 });
    await rename(tmp, path.join(this.dir, 'definitions.json'));
    this.definitions = next;
    this.allow(unit);
    let warning = '';
    try {
      await run('systemctl', ['--user', '--no-ask-password', 'daemon-reload']);
    } catch {
      warning = '启动定义已持久保存，但 systemd 刷新失败，请核对用户管理器；不要重复登记';
    }
    return {
      unit,
      name: d.name,
      status: 'registered',
      started: false,
      warning,
      message: warning || '启动定义已保存，未接管或停止现有进程；从服务详情确认启动。',
    };
  }
  async guard(unit) {
    const d = this.definitions.find((x) => x.unit === unit);
    if (!d?.observedId) return;
    try {
      await this.processes.inspect(d.observedId);
    } catch (e) {
      if (e.statusCode === 409 || e.code === 'ENOENT') return;
      throw e;
    }
    throw failure('登记时观察到的原进程仍存在，拒绝重复启动；请先人工完成交接', 409);
  }
  decorate(services) {
    for (const s of services) {
      const d = this.definitions.find((x) => s.metadata.unit === x.unit);
      if (d) {
        s.displayName = d.name;
        s.metadata.definition = {
          name: d.name,
          executable: d.argv[0],
          argumentCount: d.argv.length - 1,
          cwd: d.cwd,
          restart: d.restart,
          environmentKeys: Object.keys(d.environment),
          observedId: d.observedId,
        };
        s.metadata.managementReason = '已登记为用户级 systemd 服务';
      }
    }
    return services;
  }
}

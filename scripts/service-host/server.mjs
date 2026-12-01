import { identityFingerprint } from '../../backend/src/services/service-platform/domain.js';
import { hostStorage, hostStorageCapacity } from './storage.mjs';
import http from 'node:http';
import { checkHealth } from './health.mjs';
import { mkdir, readFile, writeFile, rename, chmod, lstat, unlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SystemdAdapter } from './systemd.mjs';
import { ProcessAdapter } from './process.mjs';
import { OpenVPN3Adapter } from './openvpn3.mjs';
import { OptionalAdapters } from './optional.mjs';
import { ManagedDefinitions } from './managed.mjs';
import { failure, run, splitId, hash, redact, protectedName } from './common.mjs';
export function parsePorts(text) {
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const f = line.trim().split(/\s+/),
        address = f[4] || '',
        match = /^(.*):(\d+)$/.exec(address);
      if (!match) return null;
      return {
        protocol: f[0],
        state: f[1],
        address: match[1],
        port: Number(match[2]),
        pids: [...line.matchAll(/pid=(\d+)/g)].map((x) => Number(x[1])),
      };
    })
    .filter(Boolean);
}
export async function createHostServer(config) {
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  const systemd = new SystemdAdapter(config),
    processes = new ProcessAdapter(config),
    optional = new OptionalAdapters(config),
    vpn = new OpenVPN3Adapter(),
    definitions = new ManagedDefinitions(config, systemd, processes);
  await processes.init();
  await definitions.load();
  try {
    config.allowedUnits = [
      ...new Set([
        ...(config.allowedUnits || []),
        ...JSON.parse(await readFile(path.join(config.stateDir, 'enrolled-units.json'), 'utf8')),
      ]),
    ];
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  let cached = null,
    pending = null;
  const locks = new Set();
  async function snapshot(force = false) {
    if (pending) return pending;
    if (!force && cached && Date.now() - cached.sampledAt < 5000) return cached;
    pending = (async () => {
      const [s, o, v] = await Promise.all([systemd.discover(), optional.discover(), vpn.discover()]);
      const p = await processes.discover(s.services, new Set([...o.services, ...v.services].map((x) => x.pid)));
      const services = definitions.decorate([...s.services, ...o.services, ...v.services, ...p.services]);
      let ports = [],
        portError = '';
      try {
        ports = parsePorts(await run('ss', ['-H', '-lntup']));
      } catch (e) {
        portError = e.message;
      }
      for (const port of ports) {
        const owners = new Set();
        for (const pid of port.pids) {
          const direct = services.find((s) => s.pid === pid);
          if (direct) owners.add(direct.id);
          else
            try {
              const proc = await processes.read(pid, s.services);
              if (services.some((s) => s.id === proc.metadata.owner)) owners.add(proc.metadata.owner);
            } catch {
              /* exited or inaccessible */
            }
        }
        port.services = [...owners];
        for (const s of services)
          if (port.services.includes(s.id))
            s.ports.push({ protocol: port.protocol, address: port.address, port: port.port });
      }
      const next = {
        sampledAt: Date.now(),
        hostId: 'local',
        services,
        runtimes: [...s.runtimes, ...p.runtimes, ...o.runtimes, ...v.runtimes],
        ports,
        portError,
      };
      cached = next;
      return next;
    })().finally(() => {
      pending = null;
    });
    return pending;
  }
  async function inspect(id) {
    const [runtime, key] = splitId(id);
    if (runtime === 'systemd') return definitions.decorate([await systemd.inspect(key)])[0];
    if (runtime === 'process') return processes.inspect(key);
    const s = (await (runtime === 'openvpn3' ? vpn : optional).discover()).services.find((x) => x.id === id);
    if (!s) throw failure('服务已消失', 404);
    return s;
  }
  async function execute(payload) {
    const { id, action, requestId, expectedFingerprint, confirmed } = payload;
    splitId(id);
    if (!['start', 'stop', 'restart', 'reload', 'enable', 'disable'].includes(action) || !/^([a-f0-9]{64})$/.test(expectedFingerprint || ''))
      throw failure('操作参数无效');
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(requestId || '')) throw failure('缺少唯一请求标识');
    if (confirmed !== true) throw failure('必须确认此操作', 403);
    const file = path.join(config.stateDir, `operation-${requestId}.json`),
      fingerprint = hash(JSON.stringify({ id, action, expectedFingerprint }));
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (saved.fingerprint !== fingerprint) throw failure('请求标识已用于其他操作', 409);
      return saved;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    if (locks.has(id) || locks.has('request:' + requestId)) throw failure('此服务已有执行中的操作', 409);
    locks.add(id);
    locks.add('request:' + requestId);
    let record;
    const save = async () => {
      const tmp = file + '.tmp';
      await writeFile(tmp, JSON.stringify(record), { mode: 0o600 });
      await rename(tmp, file);
    };
    try {
      const service = await inspect(id);
      if (identityFingerprint(service) !== expectedFingerprint)
        throw failure('服务状态或身份已改变，请重新审阅', 409);
      if (!service.capabilities[action]) throw failure('此服务不支持或未授权该操作', 403);
      if (service.runtime === 'systemd' && ['start', 'restart'].includes(action)) await definitions.guard(service.metadata.unit);
      const pendingRecord = {
        requestId,
        id,
        action,
        fingerprint,
        status: 'outcome_unknown',
        startedAt: new Date().toISOString(),
      };
      await writeFile(file, JSON.stringify(pendingRecord), { mode: 0o600, flag: 'wx' });
      record = pendingRecord;
      const adapter = service.runtime === 'systemd' ? systemd : service.runtime === 'process' ? processes : optional;
      let after = await adapter.action(service, action);
      cached = null;
      if (service.runtime === 'process') {
        for (let i = 0; i < 20; i++) {
          await new Promise((r) => setTimeout(r, 100));
          try {
            after = await inspect(id);
            if (after.status === 'stopped') break;
          } catch (e) {
            if (e.code === 'ENOENT' || e.statusCode === 409) {
              after = { ...service, status: 'stopped' };
              break;
            }
            throw e;
          }
        }
      }
      const verified = action === 'enable' ? ['enabled', 'enabled-runtime'].includes(after?.metadata?.enabled)
        : action === 'disable' ? after?.metadata?.enabled === 'disabled'
        : action === 'stop' ? after?.status === 'stopped' : after?.status === 'running';
      record = {
        ...record,
        status: verified ? 'succeeded' : 'unverified',
        after,
        verified,
        finishedAt: new Date().toISOString(),
      };
      await save();
      return record;
    } catch (e) {
      if (record) {
        record = {
          ...record,
          status: e.statusCode === 403 && !e.outcomeUnknown ? 'failed' : 'outcome_unknown',
          error: redact(e.message),
          finishedAt: new Date().toISOString(),
        };
        await save();
        return record;
      }
      throw e;
    } finally {
      locks.delete(id);
      locks.delete('request:' + requestId);
    }
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.origin) throw failure('宿主连接器不接受浏览器来源', 403);
      const url = new URL(req.url, 'http://local');
      let body = {};
      if (req.method === 'POST') {
        let bytes = 0,
          parts = [];
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 65536) throw failure('请求过大', 413);
          parts.push(chunk);
        }
        body = JSON.parse(Buffer.concat(parts).toString() || '{}');
      }
      let result;
      if (req.method === 'GET' && url.pathname === '/snapshot') result = await snapshot(url.searchParams.has('fresh'));
      else if (req.method === 'GET' && url.pathname === '/storage/capacity') result = await hostStorageCapacity();
      else if (req.method === 'GET' && url.pathname === '/storage') result = await hostStorage();
      else if (req.method === 'GET' && url.pathname === '/inspect') {
        const s = await inspect(url.searchParams.get('id'));
        const snap = await snapshot();
        result = { ...s, ports: snap.services.find((x) => x.id === s.id)?.ports || [] };
        if (s.category === 'vpn' || s.metadata.application?.includes('OpenVPN')) {
          try {
            const [interfaces, routes] = await Promise.all([
              run('ip', ['-j', 'address', 'show']),
              run('ip', ['-j', 'route', 'show']),
            ]);
            result.metadata.network = { interfaces: JSON.parse(interfaces), routes: JSON.parse(routes) };
          } catch {
            result.metadata.network = { status: 'unavailable' };
          }
        }
      } else if (req.method === 'GET' && url.pathname === '/logs') {
        const s = await inspect(url.searchParams.get('id'));
        if (!s.capabilities.logs) throw failure('没有可用日志来源', 409);
        result = await (s.runtime === 'systemd' ? systemd : optional).logs(s);
      } else if (req.method === 'POST' && url.pathname === '/health') result = await checkHealth(body);
      else if (req.method === 'POST' && url.pathname === '/operation') result = await execute(body);
      else if (req.method === 'POST' && url.pathname === '/enroll') {
        if (body.confirmed !== true || !config.allowEnrollment) throw failure('宿主未授权纳管', 403);
        const s = await inspect(body.id);
        if (s.runtime !== 'systemd' || protectedName(s.name)) throw failure('只允许非关键 systemd 服务纳管', 403);
        const next = [...new Set([...(config.allowedUnits || []), s.runtimeId])];
        const file = path.join(config.stateDir, 'enrolled-units.json');
        await writeFile(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
        await rename(file + '.tmp', file);
        config.allowedUnits = next;
        cached = null;
        result = { enrolled: true };
      } else if (req.method === 'POST' && url.pathname === '/definition') {
        if (body.confirmed !== true) throw failure('请确认启动定义', 403);
        result = await definitions.save(body);
        cached = null;
      } else throw failure('接口不存在', 404);
      const data = JSON.stringify(result);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(data);
    } catch (e) {
      res.writeHead(e instanceof SyntaxError ? 400 : e.statusCode || 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: redact(e.message), outcomeUnknown: !!e.outcomeUnknown }));
    }
  });
  return { server, snapshot };
}
if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  const configPath = process.env.COMPOSEOPS_SERVICE_HOST_CONFIG;
  if (!configPath) throw failure('请配置 COMPOSEOPS_SERVICE_HOST_CONFIG');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  if (!path.isAbsolute(config.socketPath || '') || !path.isAbsolute(config.stateDir || ''))
    throw failure('连接器 socket 与状态目录必须是绝对路径');
  await mkdir(path.dirname(config.socketPath), { recursive: true, mode: 0o700 });
  try {
    const st = await lstat(config.socketPath);
    if (!st.isSocket()) throw failure('拒绝覆盖非 socket 文件');
    await new Promise((resolve, reject) => {
      const req = http.get({ socketPath: config.socketPath, path: '/snapshot' }, () =>
        reject(failure('连接器已经运行')),
      );
      req.on('error', (e) => (e.code === 'ECONNREFUSED' ? resolve() : reject(e)));
      req.setTimeout(2000, () => req.destroy(failure('已有 socket 无法确认是否存活')));
    });
    await unlink(config.socketPath);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const { server } = await createHostServer(config);
  server.listen(config.socketPath, async () => {
    await chmod(config.socketPath, 0o600);
    console.log('ComposeOps service host ready');
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
}

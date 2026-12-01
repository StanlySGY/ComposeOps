import { sampleContainers } from '../../container-sampler.js';
import { getDockerForHost, hostConnectionRevision } from '../../docker-hosts.js';
import { getProjectPreference } from '../../../lib/db.js';
import { readDockerLogSnapshot } from '../../../lib/docker-log-snapshot.js';
import { redactLogSnapshot } from '../../../lib/secret-redactor.js';
import { normalizeService, fail } from '../domain.js';
export function groupDockerServices(containers, hostId, revision, portsById = {}) {
  const groups = new Map();
  for (const c of containers) {
    const key = c.projectId && c.service ? `compose:${c.projectId}:${c.service}` : `container:${c.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  return [...groups].map(([key, rows]) => {
    const first = rows[0],
      compose = key.startsWith('compose:'),
      running = rows.filter((x) => x.state === 'running').length;
    const application = rows.some((x) => /openvpn/i.test(`${x.name} ${x.image || ''}`)) ? 'OpenVPN' : null;
    const protectedService = rows.some(
      (x) =>
        /^(opsdash|composeops[-_])|openvpn|tailscale|wireguard/i.test(x.name) ||
        /openvpn|tailscale|wireguard/i.test(x.image || ''),
    );
    const managed = compose ? !!getProjectPreference(first.projectId).managed : false;
    const status = rows.every(x => x.state === 'paused') ? 'paused' : rows.some((x) => x.health === 'unhealthy')
      ? 'degraded'
      : running === rows.length
        ? 'running'
        : running
          ? 'degraded'
          : rows.some((x) => x.oomKilled || x.state === 'dead')
            ? 'failed'
            : 'stopped';
    const sum = (k) => (rows.every((x) => Number.isFinite(x[k])) ? rows.reduce((n, x) => n + x[k], 0) : null);
    return normalizeService({
      id: `docker:${Buffer.from(hostId + ':' + key).toString('base64url')}`,
      hostId,
      runtime: 'docker',
      runtimeId: key,
      name: compose ? first.service : first.name,
      displayName: '',
      category: compose ? 'compose' : 'container',
      projectId: first.projectId || null,
      projectName: first.projectName || null,
      status,
      pid: null,
      startedAt: first.startedAt || null,
      managed,
      source: 'docker-labels',
      confidence: 'verified',
      ports: rows.flatMap((x) => portsById[x.id] || []),
      resources: {
        cpuPercent: sum('cpuPercent'),
        memoryBytes: sum('memUsage'),
        networkRx: sum('networkRx'),
        networkTx: sum('networkTx'),
      },
      capabilities: {
        inspect: true,
        logs: true,
        start: managed && !protectedService && running < rows.length,
        stop: managed && !protectedService && running > 0,
        restart: managed && !protectedService,
        pause: managed && !protectedService && running === rows.length,
        resume: managed && !protectedService && rows.every(x => x.state === 'paused'),
        configure: compose && managed,
        register: !compose,
      },
      health: {
        status: rows.some((x) => x.health === 'unhealthy')
          ? 'unhealthy'
          : rows.every((x) => x.health === 'healthy')
            ? 'healthy'
            : 'unknown',
        source: 'docker-healthcheck',
        description: '未配置 HEALTHCHECK 时保留未知',
      },
      dependencies: [],
      metadata: {
        service: compose ? first.service : null,
        containers: rows.map(({ raw: _raw, ...c }) => c),
        containerIds: rows.map((c) => c.id).sort(),
        hostRevision: revision,
        managementReason: managed ? '已纳管 Compose 项目' : '尚未纳管，生命周期操作需先授权',
        image: first.image,
        application,
        protected: protectedService,
      },
    });
  });
}
export class DockerAdapter {
  async discover(hostId) {
    const docker = getDockerForHost(hostId),
      revision = hostConnectionRevision(hostId);
    const [sample, list] = await Promise.all([
      sampleContainers(hostId, 0),
      docker.listContainers({
        all: true,
        abortSignal: AbortSignal.timeout(8000),
      }),
    ]);
    const ports = Object.fromEntries(
      list.map((c) => [
        c.Id,
        (c.Ports || []).map((p) => ({
          protocol: p.Type,
          address: p.IP || '',
          port: p.PublicPort || p.PrivatePort,
          containerPort: p.PrivatePort,
          published: !!p.PublicPort,
        })),
      ]),
    );
    return {
      services: groupDockerServices(sample.containers, hostId, revision, ports),
      runtimes: [
        {
          runtime: 'docker',
          status: 'ready',
          hostId,
          engineId: sample.engine.id,
        },
      ],
    };
  }
  async inspect(id, hostId) {
    const s = (await this.discover(hostId)).services.find((x) => x.id === id);
    if (!s) throw fail('Docker 服务不存在', 404);
    const docker = getDockerForHost(hostId);
    const details = [];
    for (const cid of s.metadata.containerIds.slice(0, 30)) {
      const d = await docker.getContainer(cid).inspect({ abortSignal: AbortSignal.timeout(5000) });
      details.push({
        id: cid,
        name: d.Name,
        image: d.Config.Image,
        pid: d.State.Pid,
        startedAt: d.State.StartedAt,
        health: d.State.Health?.Status,
        networks: Object.keys(d.NetworkSettings.Networks || {}),
        mounts: (d.Mounts || []).map((m) => ({
          type: m.Type,
          source: m.Source,
          name: m.Name || null,
          target: m.Destination,
          readOnly: !m.RW,
        })),
        environmentKeys: (d.Config.Env || []).map((e) => e.split('=')[0]),
        restartPolicy: d.HostConfig?.RestartPolicy?.Name || 'no',
      });
      for (const dep of (d.Config.Labels?.['com.docker.compose.depends_on'] || '').split(',').filter(Boolean))
        s.dependencies.push({
          name: dep.split(':')[0],
          type: 'declared',
          relationship: 'depends_on',
        });
    }
    s.metadata.details = details;
    s.autostart = { enabled: details.every(d => ['always', 'unless-stopped'].includes(d.restartPolicy)), source: 'docker', policy: [...new Set(details.map(d => d.restartPolicy))].join(', ') };
    s.startedAt = details[0]?.startedAt || s.startedAt;
    return s;
  }
  async action(s, action) {
    if (!['start', 'stop', 'restart', 'pause', 'resume'].includes(action) || !s.capabilities?.[action]) throw fail('服务不支持此操作', 403);
    if (s.metadata.protected) throw fail('不能从通用服务入口操作面板自身', 403);
    if (hostConnectionRevision(s.hostId) !== s.metadata.hostRevision) throw fail('节点连接已变化', 409);
    const docker = getDockerForHost(s.hostId);
    let dispatched = false;
    try {
      for (const id of s.metadata.containerIds) {
        if (hostConnectionRevision(s.hostId) !== s.metadata.hostRevision) throw fail('节点连接已变化', 409);
        const c = docker.getContainer(id);
        const state = (await c.inspect({ abortSignal: AbortSignal.timeout(5000) })).State;
        if (action === 'start' && !state.Running) {
          dispatched = true;
          await c.start({ abortSignal: AbortSignal.timeout(30000) });
        } else if (action === 'stop' && state.Running) {
          dispatched = true;
          await c.stop({ t: 10, abortSignal: AbortSignal.timeout(30000) });
        } else if (action === 'restart') {
          dispatched = true;
          await c.restart({ t: 10, abortSignal: AbortSignal.timeout(30000) });
        } else if (action === 'pause' && state.Running && !state.Paused) {
          dispatched = true;
          await c.pause({ abortSignal: AbortSignal.timeout(30000) });
        } else if (action === 'resume' && state.Paused) {
          dispatched = true;
          await c.unpause({ abortSignal: AbortSignal.timeout(30000) });
        }
      }
      const states = await Promise.all(
        s.metadata.containerIds.map((id) =>
          docker.getContainer(id).inspect({ abortSignal: AbortSignal.timeout(5000) }),
        ),
      );
      const verified = states.every((x) =>
        action === 'stop' ? !x.State.Running : action === 'pause' ? x.State.Paused : x.State.Running && !x.State.Paused && x.State.Health?.Status !== 'unhealthy',
      );
      return {
        status: verified ? 'succeeded' : 'unverified',
        verified,
        states: states.map(x => ({ id: x.Id, running: x.State.Running, paused: x.State.Paused, health: x.State.Health?.Status || 'unknown' })),
        message: '已核对容器运行状态；业务健康需以应用检查为准',
      };
    } catch (error) {
      // A later replica or post-check may fail after an earlier mutation succeeded.
      // Preserve uncertainty regardless of the HTTP status; never make this replayable.
      if (dispatched) error.outcomeUnknown = true;
      throw error;
    }
  }

  async logs(s) {
    let text = '';
    const docker = getDockerForHost(s.hostId);
    for (const id of s.metadata.containerIds.slice(0, 8)) {
      const c = docker.getContainer(id),
        inspect = await c.inspect({ abortSignal: AbortSignal.timeout(5000) }),
        buf = await readDockerLogSnapshot(c, {
          tail: 200,
          maxBytes: 1024 * 1024,
        });
      let content = '';
      if (inspect.Config.Tty) content = buf.toString();
      else {
        let i = 0;
        while (i + 8 <= buf.length) {
          const len = buf.readUInt32BE(i + 4);
          content += buf.subarray(i + 8, i + 8 + len).toString();
          i += 8 + len;
        }
      }
      text += `[${id.slice(0, 12)}]\n${content}\n`;
    }
    return {
      text: redactLogSnapshot(text, 128000).logs,
      bounded: true,
      source: 'docker',
    };
  }
}

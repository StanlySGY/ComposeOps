import { access } from 'fs/promises';
import path from 'node:path';
import { extractHostPorts } from './project-ports.js';
import { getActiveHostId, getHost, getDockerForHost, hostConnectionRevision, listHosts } from './docker-hosts.js';
import { getProjectMountEnabled, getProjectPreference, getSetting, listCustomComposeProjects } from '../lib/db.js';
import { safeProjectMountPath } from './mount-plan.js';
import { composeProjectId } from './project-id.js';

const COMPOSE_PROJECT_LABEL = 'com.docker.compose.project';
const COMPOSE_WORKDIR_LABEL = 'com.docker.compose.project.working_dir';
const COMPOSE_CONFIG_LABEL = 'com.docker.compose.project.config_files';
import { projectGroupMetadata } from './project-groups.js';
import { batchUpsertFromScanner, updateDependenciesFromCompose, batchLearnFromScan } from './service-metadata.js';
const OWNER_LABEL = 'myops.owner';
const UNCATEGORIZED = 'Uncategorized';

/**
 * 判断宿主机路径在当前进程文件系统里是否可达（容器化下取决于是否 bind-mount）。
 * 只读检查（R_OK），不抛错；不可达返回 false。
 */
async function isReachable(p) {
  if (!p) return false;
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * 扫描全机 Compose 容器，按 myops.owner 标签分组。
 *
 * 判定标准：过滤包含 com.docker.compose.project 标签的容器。
 * 项目唯一标识：com.docker.compose.project.working_dir
 * Owner 来源：myops.owner 标签，缺失归类为 Uncategorized。
 *
 * 权限：所有项目先自动发现。本地已挂载或 SSH 节点上路径安全时 editable=true。
 * 仅有 Docker API 的 TCP 节点不能编辑远端 Compose 文件。未纳管项目不能操作。
 *
 * @returns {Promise<{owners: string[], groupedByOwner: Object}>}
 */
export async function scanAndGroupServices() {
  const projectList = await scanProjects();
  const groupedByOwner = {};
  const ownerSet = new Set();
  for (const project of projectList) {
    if (!groupedByOwner[project.owner]) groupedByOwner[project.owner] = [];
    groupedByOwner[project.owner].push(project);
    ownerSet.add(project.owner);
  }
  const owners = [...ownerSet].sort((a, b) => {
    if (a === UNCATEGORIZED) return 1;
    if (b === UNCATEGORIZED) return -1;
    return a.localeCompare(b);
  });
  return { owners, groupedByOwner };
}

function parseComposeFiles(raw, workingDir) {
  const files = String(raw || '').split(',').map((item) => item.trim()).filter(Boolean);
  return files.length ? files : (workingDir ? [`${workingDir}/docker-compose.yml`] : []);
}

// 短 TTL 缓存:scanProjects 是几乎所有 /projects/:id/* 请求、WS 日志与 Agent 工具的
// 入口,每次都是"全容器列表 + 逐项目可达性探测";Docker
// 事件(尤其 health_status 抖动)还会逐事件再触发。3 秒内复用同一份快照足以削峰,
// 对动作后的验收窗口(runGate 自己直接查 Docker)没有可感知影响。
const SCAN_CACHE_TTL_MS = 3000;
const scanCaches = new Map();
const scanInFlights = new Map();

function projectSnapshot(data) {
  // 权限和个人偏好不缓存,授权/撤销必须在下一次访问时立即生效。
  return structuredClone(data).map(project => {
    const preference = getProjectPreference(project.id);
    project.managed = !!preference.managed;
    project.mountEnabled = getProjectMountEnabled(project.id);
    project.editable = project.managed && project.mountEnabled && (project.mounted || project.workspaceAvailable);
    project.composeMode = project.editable ? (project.mounted ? 'direct' : 'workspace') : 'containers';
    project.favorite = !!preference.favorite;
    project.note = preference.note || '';
    project.operationalIntent = preference.operationalIntent || 'unknown';
    Object.assign(project, projectGroupMetadata(project.id));
    return project;
  }).sort((a, b) => Number(b.managed) - Number(a.managed) || Number(b.favorite) - Number(a.favorite) ||
    a.owner.localeCompare(b.owner) || a.projectName.localeCompare(b.projectName));
}

/** 主动失效扫描缓存(节点切换/需要强制刷新时调用)。 */
export function invalidateScanCache() {
  scanCaches.clear();
  scanInFlights.clear();
}

function readScanWithin(work, signal) {
  if (signal.aborted) { Promise.resolve(work).catch(() => {}); return Promise.reject(signal.reason); }
  let onAbort;
  const cancelled = new Promise((_, reject) => { onAbort = () => reject(signal.reason); signal.addEventListener('abort', onAbort, { once: true }); });
  return Promise.race([work, cancelled]).finally(() => signal.removeEventListener('abort', onAbort));
}

export async function scanProjects(hostId = getActiveHostId(), { background = false, signal, timeoutMs = 10000 } = {}) {
  signal?.throwIfAborted();
  const host = getHost(hostId);
  if (!host) throw Object.assign(new Error('Docker 节点不存在'), { statusCode: 404 });
  const client = getDockerForHost(hostId), revision = hostConnectionRevision(hostId);
  const decorate = data => {
    signal?.throwIfAborted();
    if (!getHost(hostId) || hostConnectionRevision(hostId) !== revision) throw Object.assign(new Error('扫描期间节点配置已变化，请刷新后重试'), { statusCode: 409 });
    return projectSnapshot(data).map(project => ({ ...project, ...(background ? {} : { activeHostAtScan: hostId }) }));
  };
  const cache = scanCaches.get(hostId);
  if (cache?.client === client && cache.revision === revision && Date.now() - cache.at < SCAN_CACHE_TTL_MS) return decorate(cache.data);
  const inflight = scanInFlights.get(hostId);
  if (inflight?.client === client && inflight.revision === revision) return decorate(await (signal ? readScanWithin(inflight.promise, signal) : inflight.promise));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(Object.assign(new Error(`节点「${host.name}」项目扫描超时，请检查连接后重试`), { statusCode: 504 })), timeoutMs);
  const pending = { client, revision, promise: null };
  scanInFlights.set(hostId, pending);
  pending.promise = readScanWithin(scanProjectsUncached(client, host, controller.signal), controller.signal).then(data => {
    if (scanInFlights.get(hostId) === pending && getHost(hostId) && hostConnectionRevision(hostId) === revision) scanCaches.set(hostId, { client, revision, at: Date.now(), data });
    return data;
  }).finally(() => { clearTimeout(timer); controller.abort(); if (scanInFlights.get(hostId) === pending) scanInFlights.delete(hostId); });
  return decorate(await (signal ? readScanWithin(pending.promise, signal) : pending.promise));
}

/** Return coverage alongside successful nodes; unavailable is never an empty node. */
export async function scanProjectInventory({ signal, timeoutMs = 10000 } = {}) {
  signal?.throwIfAborted();
  const hosts = listHosts().map(host => ({ ...host, revision: hostConnectionRevision(host.id) })), nodes = new Array(hosts.length), projectsByHost = new Array(hosts.length);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(Object.assign(new Error('全节点项目扫描已到期限'), { statusCode: 504 })), timeoutMs);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let next = 0;
  try {
    await Promise.all(Array.from({ length: Math.min(4, hosts.length) }, async () => {
      while (next < hosts.length) {
        const index = next++, host = hosts[index];
        try {
          const assertRevision = () => { if (!getHost(host.id) || hostConnectionRevision(host.id) !== host.revision) throw Object.assign(new Error('节点配置已变化'), { statusCode: 409 }); };
          assertRevision();
          projectsByHost[index] = await scanProjects(host.id, { background: true, signal: combined, timeoutMs });
          assertRevision();
          nodes[index] = { hostId: host.id, hostName: host.name, status: 'ready', projectCount: projectsByHost[index].length };
        } catch (error) {
          projectsByHost[index] = [];
          nodes[index] = { hostId: host.id, hostName: host.name, status: 'unavailable', code: error.statusCode || 502,
            message: error.statusCode === 409 ? '扫描期间节点配置已变化' : combined.aborted || error.statusCode === 504 ? '项目扫描超时' : '项目列表读取失败，请检查节点连接' };
        }
      }
    }));
    signal?.throwIfAborted();
    const nodeErrors = nodes.filter(node => node.status !== 'ready');
    return { projects: projectsByHost.flatMap(items => items || []), nodes, nodeErrors, complete: !nodeErrors.length,
      scannedHosts: hosts.length - nodeErrors.length, totalHosts: hosts.length };
  } finally { clearTimeout(timer); controller.abort(); }
}

export async function scanAllProjects({ requireComplete = true, ...options } = {}) {
  const inventory = await scanProjectInventory(options);
  if (requireComplete && !inventory.complete) throw Object.assign(new Error(`项目扫描不完整：${inventory.nodeErrors.map(node => node.hostName).join('、')} 未能读取，未确认全部节点范围`), { statusCode: 503, nodeErrors: inventory.nodeErrors });
  return inventory.projects;
}

async function scanProjectsUncached(activeDocker, host, signal) {
  const nodeType = host.type;
  let containers;
  const projects = new Map();
  // Newly-created Compose projects must remain visible even before Compose has
  // managed to create a container (for example, when an image registry is down).
  for (const registered of listCustomComposeProjects(host.id)) {
    const workingDir = safeProjectMountPath(registered.workingDir);
    const projectName = String(registered.projectName || '');
    const composeFile = path.posix.normalize(String(registered.composeFile || ''));
    if (!workingDir || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(projectName) ||
        path.posix.dirname(composeFile) !== workingDir || !path.posix.isAbsolute(composeFile)) continue;
    const key = `${workingDir}\0${projectName}`;
    projects.set(key, {
      id: registered.projectId,
      hostId: host.id,
      hostName: host.name,
      projectName,
      owner: registered.owner || 'Personal',
      workingDir,
      composeFiles: [composeFile],
      composeFile,
      containers: [],
      registered: true,
    });
  }
  try {
    containers = await readScanWithin(activeDocker.listContainers({ all: true, abortSignal: signal }), signal);
    if (!Array.isArray(containers)) throw new Error('Invalid container list');
  } catch (cause) {
    signal.throwIfAborted();
    throw Object.assign(new Error(`节点「${host.name}」容器列表读取失败，请检查连接后重试`, { cause }), { statusCode: 502 });
  }

  // 按 compose project 分组（以 workingDir 为 key）
  for (const c of containers) {
    const labels = c.Labels || {};
    const projectName = labels[COMPOSE_PROJECT_LABEL];
    if (!projectName) continue; // 非 compose 容器，跳过

    const workingDir = labels[COMPOSE_WORKDIR_LABEL] || '';
    const composeFileRaw = labels[COMPOSE_CONFIG_LABEL] || '';
    const composeFiles = parseComposeFiles(composeFileRaw, workingDir);
    const owner = labels[OWNER_LABEL] || UNCATEGORIZED;
    const key = workingDir ? `${workingDir}\0${projectName}` : `${owner}/${projectName}`;

    if (!projects.has(key)) {
      projects.set(key, {
        id: composeProjectId(workingDir, projectName, host.id, getSetting('projects.legacy_host_id', 'local')),
        hostId: host.id,
        hostName: host.name,
        projectName,
        owner,
        workingDir,
        composeFiles,
        composeFile: composeFiles[0] || '',
        containers: [],
      });
    }

    const project = projects.get(key);
    const started = Number(c.Created || 0) * 1000;
    const statusMatch = /\((\d+) days?\)/.exec(c.Status || '');
    const stopped = statusMatch ? Date.now() - Number(statusMatch[1]) * 86400000 : null;
    project.containers.push({
      id: c.Id,
      name: (c.Names[0] || '').replace(/^\//, ''),
      service: labels['com.docker.compose.service'] || '',
      networkMode: c.HostConfig?.NetworkMode || '',
      state: c.State,
      statusText: c.Status,
      exitCode: /Exited \((\d+)\)/.test(c.Status || '') ? Number(/Exited \((\d+)\)/.exec(c.Status)[1]) : null,
      image: c.Image,
      imageId: c.ImageID || '',
      // Docker 列表 API 的 Mounts 包含 named/anonymous volume 引用；保留它们供 CMDB 建立血缘关系。
      volumes: (c.Mounts || []).filter((mount) => mount?.Type === 'volume' && mount?.Name).map((mount) => mount.Name),
      created: c.Created,
      startedAt: started || null,
      stoppedAt: stopped,
      health: /\((healthy|unhealthy|starting)\)/.exec(c.Status || '')?.[1] || null,
      ports: (c.Ports || []).filter((port) => port.PublicPort).map((port) => ({
        private: port.PrivatePort,
        public: port.PublicPort,
        ip: port.IP,
        type: port.Type,
      })),
    });
  }

  const hostContainers = [...projects.values()].flatMap(project => project.containers).filter(container => container.networkMode === 'host' || container.state !== 'running');
  const metadataDeadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let hostIndex = 0;
  await Promise.all(Array.from({ length: Math.min(6, hostContainers.length) }, async () => {
    while (hostIndex < hostContainers.length && !metadataDeadline.aborted) {
      const container = hostContainers[hostIndex++];
      try {
        const info = await readScanWithin(activeDocker.getContainer(container.id).inspect({ abortSignal: metadataDeadline }), metadataDeadline);
        if (container.networkMode === 'host') container.hostPorts = extractHostPorts(info);
        container.exitCode = info.State?.ExitCode ?? container.exitCode;
        container.oomKilled = !!info.State?.OOMKilled;
        container.stateError = info.State?.Error || '';
      }
      catch { container.hostPorts = []; }
    }
  }));

  // 计算每个 project 的状态：running | stopped | partial + 可达性检查
  for (const project of projects.values()) {
    signal.throwIfAborted();
    const runningCount = project.containers.filter(c => c.state === 'running').length;
    if (project.containers.length === 0) {
      project.status = 'stopped';
    } else if (runningCount === project.containers.length) {
      project.status = 'running';
    } else if (runningCount === 0) {
      project.status = 'stopped';
    } else {
      project.status = 'partial';
    }

    // 容器化下，workingDir 是宿主机路径；只有挂载进来的才可达 → 才能编辑/执行生命周期。
    // 同时返回细分状态，便于前端区分“目录未挂载”和“标签里的文件已经失效”。
    project.workingDirReachable = nodeType === 'local' && await isReachable(project.workingDir);
    const composeReachability = await Promise.all(project.composeFiles.map(async (file) => ({
      path: file,
      reachable: await isReachable(file),
    })));
    project.unreachableComposeFiles = composeReachability
      .filter((file) => !file.reachable)
      .map((file) => file.path);
    project.mounted = nodeType === 'local' && project.workingDirReachable && composeReachability.length > 0 &&
      composeReachability.every((file) => file.reachable);
    // 本地未挂载目录走短生命周期 workspace 容器;SSH 节点直接在远端主机上读写,TCP 只有 Docker API。
    const sshHost = nodeType === 'ssh';
    const workspaceRoot = (nodeType === 'local' || sshHost) ? safeProjectMountPath(project.workingDir) : '';
    project.workspaceAvailable = !!workspaceRoot && project.composeFiles.length > 0 &&
      project.composeFiles.every((file) => {
        const normalized = path.posix.normalize(file);
        return path.posix.isAbsolute(normalized) && normalized.startsWith(`${workspaceRoot}/`);
      });
    if (project.mounted) project.mountState = 'ready';
    else if (!project.workingDir) project.mountState = 'metadata_missing';
    else if (nodeType === 'tcp') project.mountState = 'remote_api_only';
    else if (project.registered && project.workspaceAvailable) project.mountState = 'workspace_available';
    else if (sshHost && project.workspaceAvailable) project.mountState = 'remote_ssh';
    else if (!project.workingDirReachable) project.mountState = 'directory_unreachable';
    else project.mountState = 'compose_files_unreachable';
  }
  // Phase 1: 业务语义层 — 自动为新发现的 service 创建 metadata 条目
  // Phase 1-3: AI学习闭环 — 自动为新发现的 service 创建 metadata + 从观察中学习
  try { batchUpsertFromScanner([...projects.values()]); } catch { /* non-blocking */ }
  try { batchLearnFromScan([...projects.values()]); } catch { /* non-blocking */ }
  // Phase 1: 解析 compose depends_on 填充 auto_discovered_deps
  try {
    const dependsOnMap = {};
    for (const project of projects.values()) {
      if (!project.id) continue;
      // 从容器网络模式推断简单依赖：host 网络的容器可能依赖 bridge 网络的服务
      const hostModeServices = project.containers.filter(c => c.networkMode === 'host').map(c => c.service).filter(Boolean);
      const bridgeServices = project.containers.filter(c => c.networkMode !== 'host' && c.state === 'running').map(c => c.service).filter(Boolean);
      if (hostModeServices.length > 0 && bridgeServices.length > 0) {
        for (const hSvc of hostModeServices) {
          if (!dependsOnMap[hSvc]) dependsOnMap[hSvc] = [];
          for (const bSvc of bridgeServices) {
            if (bSvc !== hSvc && !dependsOnMap[hSvc].includes(bSvc)) {
              dependsOnMap[hSvc].push(bSvc);
            }
          }
        }
      }
    }
    if (Object.keys(dependsOnMap).length > 0) {
      // 按 project 分组更新（这里简化处理，实际可能需要更精确的 project 映射）
      for (const project of projects.values()) {
        if (project.id && Object.keys(dependsOnMap).some(svc => project.containers.some(c => c.service === svc))) {
          updateDependenciesFromCompose(project.id, dependsOnMap);
        }
      }
    }
  } catch { /* non-blocking */ }

  return [...projects.values()];
}

export async function findProject(id) {
  return (await scanProjects()).find((project) => project.id === id) || null;
}

export async function findProjectContainer(projectIdValue, containerId) {
  const project = await findProject(projectIdValue);
  if (!project) return { project: null, container: null };
  const container = project.containers.find((item) =>
    item.id === containerId || item.id.startsWith(containerId) || item.name === containerId
  ) || null;
  return { project, container };
}

/**
 * 扫描当前所有 compose 项目的 workingDir（宿主机路径集合）。
 * 供 compose 路由做 allowlist：只放行 Docker 自己上报的路径，不依赖配置。
 */
export { OWNER_LABEL, UNCATEGORIZED };

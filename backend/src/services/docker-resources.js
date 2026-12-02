import { getActiveHost, getActivityDocker } from './docker-hosts.js';

/**
 * 细粒度 Docker 资源清单(镜像 / 卷 / 网络),用于"能看清该删什么再删"的
 * 自助清理,也是对 Portainer 最常用能力的吸纳。与 docker-storage.js 的
 * 聚合 system df 互为补充:这里逐项枚举 + 逐项状态标注,而非一锅端 prune。
 */

const NONE_TAG = '<none>:<none>';

/** dockerode listImages -> 规范化镜像条目。 */
export function normalizeImage(image = {}, containers = []) {
  const repoTags = Array.isArray(image.RepoTags) ? image.RepoTags : [];
  const tags = repoTags.filter((tag) => tag && tag !== NONE_TAG);
  const size = Number(image.Size) || 0;
  const references = containers.filter((container) => container.ImageID === image.Id);
  const count = Math.max(0, Number(image.Containers) || 0, references.length);
  return {
    id: String(image.Id || ''),
    tags,
    protectedTags: tags.filter(tag => /rollback|backup/i.test(tag)),
    size,
    created: image.Created ? Number(image.Created) * 1000 : null,
    containers: count,
    dangling: tags.length === 0,
    inUse: count > 0,
  };
}

/**
 * 从 Docker 全量容器列表统计卷引用。必须包含 stopped/exited 容器：
 * 只要容器仍存在并持有 Mounts，就不能把它的数据卷标为孤儿。
 */
export function countVolumeReferences(containers = []) {
  const references = new Map();
  for (const container of Array.isArray(containers) ? containers : []) {
    const containerId = String(container?.Id || container?.ID || container?.Names?.[0] || 'unknown-container');
    for (const mount of Array.isArray(container?.Mounts) ? container.Mounts : []) {
      if (mount?.Type !== 'volume' || !mount?.Name) continue;
      const name = String(mount.Name);
      if (!references.has(name)) references.set(name, new Set());
      references.get(name).add(containerId);
    }
  }
  return new Map([...references].map(([name, ids]) => [name, ids.size]));
}

/** dockerode listVolumes -> 规范化卷条目；引用状态以 Docker 容器 Mounts 为准。 */
export function normalizeVolumes(listResult = {}, containers = []) {
  const volumes = Array.isArray(listResult.Volumes) ? listResult.Volumes : [];
  const referenceCounts = countVolumeReferences(containers);
  return volumes.map((volume) => {
    const name = String(volume.Name || '');
    const refCount = referenceCounts.get(name) || 0;
    const rawSize = volume.UsageData?.Size;
    const size = rawSize == null || Number(rawSize) < 0 ? null : Number(rawSize);
    const createdAt = volume.CreatedAt ? new Date(volume.CreatedAt).getTime() : null;
    return {
      name,
      driver: String(volume.Driver || ''),
      mountpoint: String(volume.Mountpoint || ''),
      scope: String(volume.Scope || 'local'),
      size,
      refCount,
      orphan: refCount === 0,
      createdAt,
    };
  });
}

/** dockerode listNetworks -> 规范化网络条目。 */
export function normalizeNetwork(network = {}, allContainers = []) {
  const driver = String(network.Driver || '');
  const containers = network.Containers && typeof network.Containers === 'object' ? network.Containers : {};
  const references = new Set(Object.keys(containers));
  for (const container of allContainers) {
    const links = Object.entries(container.NetworkSettings?.Networks || {});
    if (links.some(([name, link]) => (network.Id && link?.NetworkID === network.Id) || name === network.Name)) {
      references.add(container.Id || container.ID || container.Names?.[0]);
    }
  }
  const attached = references.size;
  const builtin = ['bridge', 'host', 'none'].includes(network.Name);
  const createdAt = network.Created ? new Date(network.Created).getTime() : null;
  return {
    id: String(network.Id || ''),
    name: String(network.Name || ''),
    driver,
    scope: String(network.Scope || ''),
    internal: !!network.Internal,
    attached,
    builtin,
    unused: attached === 0 && !builtin,
    createdAt,
  };
}

/** GET /ops/storage/resources:一次性返回镜像 / 卷 / 网络清单及逐项状态。 */
export async function listDockerResources({ containers } = {}) {
  const host = getActiveHost();
  const docker = getActivityDocker();
  const [imagesRaw, volumesRaw, networksRaw, containersRaw] = await Promise.all([
    docker.listImages({ all: true }).catch((error) => { throw wrap(error); }),
    docker.listVolumes().catch((error) => { throw wrap(error); }),
    docker.listNetworks().catch((error) => { throw wrap(error); }),
    // 引用关系不完整时整个清单失败关闭，绝不能把未知卷降级标记为可删除。
    containers || docker.listContainers({ all: true }).catch((error) => { throw wrap(error); }),
  ]);
  const images = imagesRaw.map((image) => normalizeImage(image, containersRaw));
  const volumes = normalizeVolumes(volumesRaw, containersRaw);
  const networks = networksRaw.map((network) => normalizeNetwork(network, containersRaw));
  const warnings = Array.isArray(volumesRaw?.Warnings) ? volumesRaw.Warnings : [];
  return {
    hostId: host.id,
    hostName: host.name,
    images,
    volumes,
    networks,
    warnings,
    counts: {
      images: images.length,
      danglingImages: images.filter((i) => i.dangling).length,
      volumes: volumes.length,
      orphanVolumes: volumes.filter((v) => v.orphan).length,
      networks: networks.length,
      unusedNetworks: networks.filter((n) => n.unused).length,
    },
    checkedAt: Date.now(),
  };
}

/**
 * DELETE /ops/storage/resources/:kind/:id:删除单个资源。
 * 默认不强制删除:列表加载后资源可能被新容器引用,由 Docker 拒绝删除可保护数据。
 */
export async function removeDockerResource(kind, id, _force = false, expectedHostId, imageTag) {
  if (expectedHostId && expectedHostId !== getActiveHost().id) {
    throw Object.assign(new Error('Docker 节点已切换，请刷新资源清单后重新确认'), { statusCode: 409, code: 'resource_host_changed' });
  }
  const docker = getActivityDocker();
  if (kind === 'image') {
    const conflict = message => Object.assign(new Error(message), { statusCode: 409 });
    const [details, containers] = await Promise.all([
      docker.getImage(id).inspect(), docker.listContainers({ all: true }),
    ]);
    const row = normalizeImage(details, containers);
    if (row.inUse) throw conflict('镜像仍被容器引用，包括已停止的容器。');
    if (imageTag) {
      if (id !== row.id || !row.tags.includes(imageTag) || row.tags.length < 2)
        throw conflict('标签已变化，请刷新后重新核对镜像及其标签。');
      if (row.protectedTags.includes(imageTag)) throw conflict('回滚或备份标签受保护。');
      const tagged = docker.getImage(imageTag);
      if ((await tagged.inspect()).Id !== id) throw conflict('标签已指向另一个镜像，请刷新清单。');
      await tagged.remove({ force: false });
      return { kind, id, untagged: imageTag };
    }
    if (row.protectedTags.length) throw conflict('镜像含受保护的回滚或备份标签，可在镜像页单独移除其他标签。');
    if (row.tags.length > 1) throw conflict('此镜像有多个标签，请在镜像页选择要移除的标签。');
    try {
      await docker.getImage(row.id).remove({ force: false });
    } catch (error) {
      if (error.statusCode === 409) throw conflict('Docker 拒绝删除，镜像存在引用或依赖。请检查关联容器、标签和子镜像。');
      throw error;
    }
    return { kind, id, removed: true };
  }
  if (kind === 'volume') {
    // 删除前再次查询所有容器（包括已停止容器），阻止过期列表或并发挂载导致误删。
    const containers = await docker.listContainers({ all: true }).catch((error) => { throw wrap(error); });
    const refCount = countVolumeReferences(containers).get(id) || 0;
    if (refCount > 0) {
      throw Object.assign(new Error(`数据卷仍被 ${refCount} 个容器引用，拒绝删除`), { statusCode: 409 });
    }
    // 不强制删除；Docker daemon 仍是最后一道并发竞态保护。
    await docker.getVolume(id).remove({ force: false });
    return { kind, id, removed: true };
  }
  if (kind === 'network') {
    const network = docker.getNetwork(id);
    const [details, containers] = await Promise.all([network.inspect(), docker.listContainers({ all: true })]);
    if (!normalizeNetwork(details, containers).unused) {
      throw Object.assign(new Error('网络为 Docker 内置网络或仍被容器引用，拒绝删除'), { statusCode: 409 });
    }
    await network.remove();
    return { kind, id, removed: true };
  }
  throw Object.assign(new Error(`未知资源类型:${kind}`), { statusCode: 400 });
}

function wrap(error) {
  if (error?.statusCode) return error;
  return Object.assign(new Error(error?.message || 'docker 调用失败'), { statusCode: 502 });
}

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { getDockerForHost, hostConnectionRevision } from './docker-hosts.js';
import { collectDockerOutput } from '../lib/docker-streams.js';
import { capacityError, filesystemBudgetKey } from './storage-budget.js';

const IMAGE = 'busybox:1.36';
const MiB = 1024 ** 2;
const quote = text => "'" + String(text).replaceAll("'", "'\\''") + "'";
const safeBytes = text => {
  if (!/^\d+$/.test(text)) throw capacityError('容量采样包含无效数字');
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw capacityError('容量采样超出安全整数范围');
  return value;
};
export const estimateStorageBytes = bytes => {
  const value = Math.ceil(bytes * 1.2) + 16 * MiB;
  if (!Number.isSafeInteger(bytes) || bytes < 0 || !Number.isSafeInteger(value)) throw capacityError('无法估算本次写入需求');
  return value;
};

export function parseCapacityOutput(output, targets, collectedAt = Date.now()) {
  const lines = output.trim().split('\n');
  const machineId = lines.shift()?.trim();
  if (lines.length !== targets.length) throw capacityError('容量采样不完整');
  return targets.map((target, index) => {
    const parts = lines[index].trim().split(/\s+/);
    if (parts.length !== 7) throw capacityError('容量采样格式无效');
    const [fsid, fsType, blockSize, available, device, inode, measured] = parts;
    const availableBytes = safeBytes(blockSize) * safeBytes(available);
    if (!Number.isSafeInteger(availableBytes) || safeBytes(blockSize) === 0) throw capacityError('容量采样溢出');
    const sample = { machineId, fsid: fsid.toLowerCase(), fsType: fsType.toLowerCase(), device, inode,
      path: target.source, availableBytes, collectedAt, complete: true, collector: 'docker-readonly-statfs' };
    filesystemBudgetKey(sample);
    const measuredBytes = safeBytes(measured);
    return { purpose: target.purpose, sample, measuredBytes,
      bytes: target.bytes ?? estimateStorageBytes(measuredBytes) };
  });
}

/** Fixed read-only mounts, no caller-provided shell; every request is bounded.
 * Named volumes must already exist. Bind Mounts never create missing host paths.
 * The machine ID is read from the daemon host, never from the panel filesystem.
 */
export const dockerCapacity = {
  async preparePanel(directory, purpose, bytes) {
    let source = directory;
    if (existsSync('/.dockerenv')) {
      const hostname = process.env.HOSTNAME?.trim();
      if (!hostname) throw capacityError('无法确认面板存储挂载身份');
      const self = await getDockerForHost('local').getContainer(hostname).inspect({ abortSignal: AbortSignal.timeout(10000) });
      const { resolveMountedHostPath } = await import('./volume-backup.js');
      source = resolveMountedHostPath(self, directory);
    }
    return dockerCapacity.prepare('local', [{ type: 'bind', source, purpose, bytes }]);
  },
  async prepare(hostId, targets, { beforeEffect = async () => {}, engineId } = {}) {
    if (!Array.isArray(targets) || !targets.length || targets.length > 16) throw capacityError('容量目标无效');
    const revision = hostConnectionRevision(hostId), docker = getDockerForHost(hostId);
    const info = await docker.info({ abortSignal: AbortSignal.timeout(10000) });
    if (!info.ID || info.OSType !== 'linux' || (engineId && engineId !== info.ID)) throw capacityError('Docker Engine 身份或平台无法确认');
    const assertCurrent = async () => {
      await beforeEffect();
      if (revision !== hostConnectionRevision(hostId)) throw capacityError('容量采样期间节点连接已变化');
      if ((await docker.info({ abortSignal: AbortSignal.timeout(10000) })).ID !== info.ID) throw capacityError('容量采样期间 Docker Engine 已变化');
    };
    targets = targets.map(t => ({ ...t, source: t.source === '$docker-root' ? info.DockerRootDir : t.source }));
    for (const target of targets) {
      if (!['bind', 'volume'].includes(target.type) || typeof target.source !== 'string' || /[\0\r\n]/.test(target.source)
        || (target.type === 'bind' ? !target.source.startsWith('/') : !/^[\w][\w.-]+$/.test(target.source))
        || !['directory', 'archive', undefined].includes(target.measure)
        || (target.measure === 'archive' && !/^[\w.-]+$/.test(target.file || ''))) throw capacityError('容量目标路径无效');
      if (target.type === 'volume') await docker.getVolume(target.source).inspect({ abortSignal: AbortSignal.timeout(10000) });
    }
    // Image bootstrap is bounded and happens before any archive/build mutation.
    await beforeEffect();
    try { await docker.getImage(IMAGE).inspect({ abortSignal: AbortSignal.timeout(10000) }); }
    catch (error) {
      if (error.statusCode !== 404) throw error;
      throw capacityError('容量采样镜像 busybox:1.36 尚未准备，请在该节点准备镜像后重试');
    }
    await assertCurrent();
    return { engineId: info.ID, assertCurrent, targets, collect: async () => {
      await assertCurrent();
      const collectedAt = Date.now();
      const commands = ['set -eu', 'set -o pipefail', 'cat /capacity-machine-id'];
      targets.forEach((target, index) => {
        const mount = `/capacity/${index}`;
        const measure = target.measure === 'directory' ? `du -sb ${mount} | cut -f1`
          : target.measure === 'archive' ? `gzip -dc ${quote(mount + '/' + target.file)} | wc -c` : 'printf 0';
        commands.push(`identity=$(stat -f -c '%i %t %S %a' ${mount})`, `node=$(stat -c '%d %i' ${mount})`,
          `measured=$(${measure})`, `printf '%s %s %s\\n' "$identity" "$node" "$measured"`);
      });
      const name = 'composeops-capacity-' + randomUUID();
      let container, timer;
      const controller = new AbortController();
      const work = async () => {
        container = await docker.createContainer({ name, Image: IMAGE, Cmd: ['sh', '-c', commands.join('\n')],
          Labels: { 'composeops.role': 'capacity-probe' },
          HostConfig: { NetworkMode: 'none', ReadonlyRootfs: true, Memory: 64 * MiB, PidsLimit: 32,
            SecurityOpt: ['no-new-privileges:true'], CapDrop: ['ALL'], CapAdd: ['DAC_READ_SEARCH'],
            Mounts: [{ Type: 'bind', Source: '/etc/machine-id', Target: '/capacity-machine-id', ReadOnly: true },
              ...targets.map((t, i) => ({ Type: t.type, Source: t.source, Target: `/capacity/${i}`, ReadOnly: true,
                ...(t.type === 'volume' ? { VolumeOptions: { NoCopy: true } } : {}) }))],
            LogConfig: { Type: 'json-file', Config: { 'max-size': '64k', 'max-file': '1' } } },
          abortSignal: controller.signal });
        await container.start({ abortSignal: controller.signal });
        const result = await container.wait({ abortSignal: controller.signal });
        if (result.StatusCode !== 0) throw capacityError('目标容量或需求无法完整读取，请检查挂载、权限与文件系统');
        const output = await collectDockerOutput(await container.logs({ stdout: true, stderr: true, follow: false, tail: 20, abortSignal: controller.signal }));
        await assertCurrent();
        // Named volume sources are identified separately in purpose; sample.path
        // remains the observed mount path instead of pretending it is a host path.
        return parseCapacityOutput(output, targets.map(t => ({ ...t, source: t.type === 'volume' ? '/volume/' + t.source : t.source })), collectedAt)
          .map(entry => ({ ...entry, sample: { ...entry.sample, hostId, engineId: info.ID, hostRevision: revision } }));
      };
      try {
        return await Promise.race([work(), new Promise((_, reject) => { timer = setTimeout(() => {
          controller.abort(); reject(capacityError('容量采样超过 30 秒，未取得完整证据'));
        }, 30000); })]);
      } finally {
        clearTimeout(timer); controller.abort();
        // Use the reserved name as well, including create-response-loss cases.
        await docker.getContainer(container?.id || name).remove({ force: true, v: false, abortSignal: AbortSignal.timeout(5000) }).catch(() => {});
      }
    } };
  },
};

export function targetFromBackupBind(bind, purpose, extra = {}) {
  const [source] = bind.split(':');
  return { type: source.startsWith('/') ? 'bind' : 'volume', source, purpose, ...extra };
}

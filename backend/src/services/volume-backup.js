import { checkArchiveMounts, limitArchiveSize, checkArchiveExit } from './volume-archive-guard.js';
import { addVolumeWarning, recordVolumeOutcome, volumeOutcomeWarnings, volumeOutcomeFailure } from './volume-backup-outcomes.js';
import { dockerCapacity, estimateStorageBytes, targetFromBackupBind } from './docker-capacity.js';
import { withStorageReservation } from './storage-budget.js';
/**
 * 数据卷备份:用一次性 helper 容器(busybox)把项目的命名卷打包为 tar.gz。
 *
 * - 备份目录:setting 'backup.volume_dir',默认独立 Docker 命名卷;
 *   该路径始终解析在**当前激活 Docker 宿主**的文件系统上(远程 SSH/TCP 宿主同理)。
 * - 仅备份命名卷(compose 顶层 volumes / 服务引用的命名卷);bind mount 与
 *   变量引用会被跳过并在结果里注明原因。
 * - 恢复 = helper 容器反向 untar(覆盖卷内容,路由层必须先经用户确认)。
 * - 每个卷保留最近 20 份,与 compose 文件备份策略一致。
 */

import { mkdir, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { getDockerForHost, getHost, getProjectHost } from './docker-hosts.js';
import { readCompose } from './compose-runner.js';
import { readWorkspaceCompose } from './compose-workspace.js';
import { withProjectOperationLock } from './project-operation-lock.js';
import { collectDockerOutput, demuxStream } from '../lib/docker-streams.js';
import { getSetting, addVolumeBackup, listVolumeBackups, getVolumeBackup, deleteVolumeBackupRow, pruneVolumeBackups, updateVolumeBackupVerify } from '../lib/db.js';

const HELPER_IMAGE = 'busybox:1.36';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const legacyDataDir = path.join(__dirname, '../../data');
const defaultVolume = process.env.COMPOSEOPS_VOLUME_BACKUP_VOLUME || 'composeops-volume-backups';
const defaultStore = 'volume:' + assertVolumeName(defaultVolume);

export function getBackupDir(host = null) {
  const hostId = host?.id || 'local';
  return getSetting(`backup.volume_dir.${hostId}`, getSetting('backup.volume_dir', '')) || defaultStore;
}

function hostForId(hostId) {
  const host = getHost(hostId || 'local');
  if (!host) throw Object.assign(new Error(`备份所属 Docker 节点不存在:${hostId}`), { statusCode: 409 });
  return host;
}

function isLocalHost(host) {
  return (host?.id || 'local') === 'local' || host?.type === 'local';
}

/**
 * 从 Compose 内容解析"值得备份"的命名卷(纯函数,便于单测)。
 * 返回 [{ name, external, skip }] —— skip 非空表示该引用不会纳入备份及原因。
 */
export function parseProjectVolumes(composeContent) {
  let doc;
  try {
    doc = parseYaml(String(composeContent || ''));
  } catch {
    return { volumes: [], error: 'compose 文件不是合法 YAML' };
  }
  if (!doc || typeof doc !== 'object') return { volumes: [], error: '' };
  const topVolumes = doc.volumes && typeof doc.volumes === 'object' ? doc.volumes : {};
  const merged = new Map();
  for (const [name, def] of Object.entries(topVolumes)) {
    const definition = def && typeof def === 'object' ? def : {};
    merged.set(name, {
      name,
      composeName: name,
      dockerName: typeof definition.name === 'string' ? definition.name.trim() : '',
      external: !!definition.external,
      skip: '',
    });
  }
  const services = doc.services && typeof doc.services === 'object' ? doc.services : {};
  for (const [serviceName, service] of Object.entries(services)) {
    const mounts = Array.isArray(service?.volumes) ? service.volumes : [];
    for (const mount of mounts) {
      const isString = typeof mount === 'string';
      const source = isString ? String(mount).split(':')[0] : String(mount?.source || '');
      const type = isString ? '' : String(mount?.type || '');
      if (!source) continue;
      if (!isString && type === 'bind' || source.startsWith('.') || source.startsWith('/') || source.startsWith('~')) {
        merged.set(source, { name: source, external: false, skip: `bind mount(${serviceName})不纳入备份` });
        continue;
      }
      if (!isString && (type === 'tmpfs' || type === 'npipe')) {
        merged.set(source, { name: source, external: false, skip: `${type}挂载(${serviceName})不纳入备份` });
        continue;
      }
      if (source.startsWith('$')) {
        merged.set(source, { name: source, external: false, skip: `变量引用(${serviceName})无法解析` });
        continue;
      }
      if (merged.has(source)) continue;
      merged.set(source, { name: source, composeName: source, dockerName: '', external: false, skip: '' });
    }
  }
  return { volumes: [...merged.values()], error: '' };
}

/**
 * 将 Compose 中的逻辑卷键解析为 Docker 实际卷名。
 * 普通卷默认带 Compose 项目前缀,external 卷不带前缀,显式 name 优先;
 * 已存在清单只用于判断期望卷是否存在,不会把同名裸卷误认成项目卷。
 */
export function resolveProjectVolumeNames(volumes, projectName = '', existingNames = []) {
  const existing = new Set(existingNames);
  const prefix = String(projectName || '').trim();
  return (Array.isArray(volumes) ? volumes : []).map((item) => {
    if (item?.skip) return { ...item, composeName: item.composeName || item.name, exists: null };
    const composeName = String(item?.composeName || item?.name || '').trim();
    const candidates = [];
    const addCandidate = (value) => {
      const candidate = String(value || '').trim();
      if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
    };
    if (item?.dockerName) addCandidate(item.dockerName);
    else if (item?.external) addCandidate(composeName);
    else if (prefix) addCandidate(`${prefix}_${composeName}`);
    else addCandidate(composeName);
    const name = candidates[0] || composeName;
    const existingName = candidates.find((candidate) => existing.has(candidate));
    return {
      ...item,
      name: existingName || name,
      composeName,
      exists: existing.has(existingName || name),
    };
  });
}

function composeReaderForProject(project) {
  if (project?.composeMode === 'direct') return readCompose;
  if (project?.composeMode === 'workspace') return readWorkspaceCompose;
  throw Object.assign(
    new Error('当前 Docker 节点没有可安全读取的 Compose 工作区,无法列出数据卷'),
    { statusCode: 409, code: 'COMPOSE_WORKSPACE_REQUIRED' },
  );
}

/** 列出项目可备份卷:解析 compose + 校验卷在当前宿主上存在。 */
export async function listProjectVolumes(project, host = getProjectHost(project)) {
  const compose = await composeReaderForProject(project)(project);
  const { volumes, error } = parseProjectVolumes(compose.content);
  if (error) throw Object.assign(new Error(error), { statusCode: 400 });
  const docker = getDockerForHost(host?.id || 'local');
  const existing = new Set();
  try {
    const all = await docker.listVolumes();
    for (const volume of all?.Volumes || all || []) existing.add(volume.Name);
  } catch { /* Docker API 不可列出卷时仅返回未确认存在。 */ }
  return resolveProjectVolumeNames(volumes, project.projectName, existing).map(item =>
    item.name === defaultVolume && getBackupDir(host) === defaultStore
      ? { ...item, skip: '此卷保存备份归档' } : item);
}

export function safeFileName(projectName, volume, timestamp = Date.now()) {
  const clean = (value) => String(value || 'x').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
  const project = clean(projectName);
  const actualVolume = clean(volume);
  const volumeSuffix = actualVolume.startsWith(`${project}_`) ? actualVolume.slice(project.length + 1) : actualVolume;
  return `${project}_${volumeSuffix || 'volume'}_${timestamp}_${randomBytes(8).toString('hex')}.tar.gz`;
}

/** 同一项目操作与同一宿主上的共享卷操作都必须串行化。 */
function withVolumeOperationLock(projectId, hostId, volume, task) {
  return withProjectOperationLock(projectId, () =>
    withProjectOperationLock(`volume:${hostId}:${volume}`, task));
}

function assertBackupFileName(file) {
  const value = String(file || '');
  if (!value || value.length > 255 || !/^[A-Za-z0-9_.-]+\.tar\.gz$/.test(value) || /[\\/\0]/.test(value)) {
    throw Object.assign(new Error('备份文件名不合法'), { statusCode: 409 });
  }
  return value;
}

function assertVolumeName(volume) {
  const value = String(volume || '');
  if (!value || value.length > 255 || !/^[A-Za-z0-9_.-]+$/.test(value)) {
    throw Object.assign(new Error('卷名不合法'), { statusCode: 400 });
  }
  return value;
}

async function ensureHelperImage(docker) {
  try {
    await docker.getImage(HELPER_IMAGE).inspect();
    return;
  } catch { /* helper 镜像已存在或检查失败时继续 pull 流程。 */ }
  const stream = await docker.pull(HELPER_IMAGE);
  await new Promise((resolve, reject) => {
    docker.modem.followProgress(stream, (error) => (error ? reject(error) : resolve()));
  });
}

/** 跑一次性 helper 容器执行命令,返回 { exitCode, output }。 */
async function runHelper(docker, cmd, binds, { onResource = () => {}, timeoutMs = 0, beforeEffect = async () => {}, budget = null, reservationId = '' } = {}) {
  await ensureHelperImage(docker);
  await beforeEffect();
  if (budget) {
    const probe = await dockerCapacity.prepare(budget.hostId, budget.targets, { beforeEffect });
    return withStorageReservation({ hostId: budget.hostId, engineId: probe.engineId, operation: budget.operation,
      taskId: budget.taskId || randomBytes(16).toString('hex'), projectId: budget.projectId }, async () => budget.entries(await probe.collect()),
    async (reservation, markStarted) => {
      await probe.assertCurrent();
      const checks = reservation.entries.map(entry => {
        const target = budget.targets.find(t => t.purpose === entry.purpose);
        const bind = binds.find(b => b.split(':')[0] === target?.source);
        const mount = bind?.split(':')[1];
        if (!mount || !/^\/[a-z]+$/.test(mount)) throw new Error('预留目标与执行挂载不匹配');
        const expected = `${entry.sample.fsid} ${entry.sample.fsType} ${entry.sample.device} ${entry.sample.inode}`;
        return `[ "$(stat -f -c '%i %t' ${mount}) $(stat -c '%d %i' ${mount})" = "${expected}" ] || exit 81`;
      }).join('\n');
      return runHelper(docker, checks + '\n' + cmd, binds, { onResource, timeoutMs, reservationId: reservation.id, beforeEffect: async () => {
        await beforeEffect();
        markStarted();
      } });
    });
  }
  const resourceName = 'composeops-backup-' + randomBytes(12).toString('hex');
  await onResource({ kind: 'container', id: resourceName, state: 'reserved' });
  await beforeEffect();
  const container = await docker.createContainer({
    name: resourceName, Image: HELPER_IMAGE,
    Cmd: ['sh', '-c', cmd],
    // The helper only needs its bind mounts; a transient network endpoint is unnecessary.
    HostConfig: { Binds: binds, NetworkMode: 'none' },
    Labels: { 'composeops.role': 'volume-backup', ...(reservationId ? { 'composeops.storage-reservation': reservationId } : {}) },
  });
  try {
    await onResource({ kind: 'container', id: resourceName, state: 'created' });
    await beforeEffect();
    await container.start();
    let timeout;
    const wait = timeoutMs > 0
      ? await Promise.race([container.wait(), new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('备份验证 helper 超过 5 分钟')), timeoutMs); })]).finally(() => clearTimeout(timeout))
      : await container.wait();
    const logStream = await container.logs({ stdout: true, stderr: true, follow: false });
    const output = await collectDockerOutput(logStream);
    return { exitCode: wait.StatusCode ?? wait, output: output.trim() };
  } finally {
    try {
      await container.remove({ force: true });
      await onResource({ kind: 'container', id: resourceName, state: 'removed' });
    } catch (error) {
      await onResource({ kind: 'container', id: resourceName, state: 'cleanup_failed' });
      // Cleanup failure intentionally overrides success; leaving resources is not a successful run.
      // eslint-disable-next-line no-unsafe-finally
      throw Object.assign(new Error('备份 helper 清理失败：' + error.message), { cleanupFailed: true, resourceId: container.id });
    }
  }
}


/** 将应用容器内的备份目录映射为 Docker daemon 所在宿主机上的真实路径。 */
export function resolveMountedHostPath(containerInfo, targetPath) {
  const target = path.posix.resolve(targetPath);
  const mounts = Array.isArray(containerInfo?.Mounts) ? containerInfo.Mounts : [];
  const matches = mounts
    .filter((mount) => typeof mount?.Destination === 'string' && typeof mount?.Source === 'string')
    .map((mount) => ({ ...mount, destination: path.posix.resolve(mount.Destination) }))
    .filter((mount) => {
      const relative = path.posix.relative(mount.destination, target);
      return relative === '' || (!relative.startsWith('..') && !path.posix.isAbsolute(relative));
    })
    .sort((a, b) => b.destination.length - a.destination.length);
  if (!matches.length) {
    throw Object.assign(new Error('备份目录 ' + target + ' 不在应用容器的任何挂载点内；请将目录放入持久化挂载或配置宿主机可访问的目录'), { statusCode: 400 });
  }
  const mount = matches[0];
  return path.posix.resolve(mount.Source, path.posix.relative(mount.destination, target));
}

async function resolveBackupDirForDocker(docker, host, dir) {
  if (!isLocalHost(host)) return dir;
  try {
    const hostname = process.env.HOSTNAME?.trim();
    if (!hostname) throw new Error('当前环境没有面板容器身份');
    const appContainer = await docker.getContainer(hostname).inspect();
    return resolveMountedHostPath(appContainer, dir);
  } catch (error) {
    if (error?.statusCode === 400) throw error;
    if (existsSync('/.dockerenv')) {
      throw Object.assign(new Error('无法读取当前应用容器的挂载信息，拒绝把容器内路径误用为宿主机 bind mount 源'), { statusCode: 502 });
    }
    return dir;
  }
}

async function resolveBackupBind(host, docker, mode, dir) {
  // A stored volume reference survives changing the configured destination.
  if (dir.startsWith('volume:')) {
    const name = dir.slice(7);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(name)) throw Object.assign(new Error('备份卷名不合法'), { statusCode: 400 });
    return name + ':/backup:' + mode;
  }
  if (!path.posix.isAbsolute(dir) || dir.includes(':')) {
    throw Object.assign(new Error('请使用卷外的绝对路径作为备份目录'), { statusCode: 400 });
  }
  const source = await resolveBackupDirForDocker(docker, host, dir);
  return `${source}:/backup:${mode}`;
}

async function volumeBinds(volume, mode, host, docker, dir) {
  return [`${volume}:/src:${mode}`, await resolveBackupBind(host, docker, 'rw', dir)];
}

// The old default belongs only to this panel's data directory. An unrelated
// application can legitimately have files under that same relative name.
async function legacySourceTest(host) {
  if (!isLocalHost(host)) return 'false';
  const data = await stat(legacyDataDir, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!data) return 'false';
  // Device/inode numbers identify the panel data directory only on its own node.
  return `[ "$(stat -c '%d:%i' /src)" = "${data.dev}:${data.ino}" ]`;
}

function recordDir(record, host) {
  return record.archiveDir || getBackupDir(host);
}

/** 备份单个命名卷,返回新纪录。 */
export async function createVolumeBackup(project, volumeName, { beforeEffect = async () => {} } = {}) {
  volumeName = assertVolumeName(volumeName);
  const host = getProjectHost(project);
  const hostId = host?.id || 'local';
  return withVolumeOperationLock(project?.id, hostId, volumeName, async () => {
    await beforeEffect();
    const volumes = await listProjectVolumes(project, host);
    const match = volumes.find((item) => item.name === volumeName);
    if (!match) throw Object.assign(new Error('该卷未在项目 Compose 配置中声明'), { statusCode: 404 });
    if (match.skip) throw Object.assign(new Error(match.skip), { statusCode: 400 });
    if (match.exists !== true) {
      const missing = match.exists === false;
      throw Object.assign(
        new Error(missing ? '该卷尚未在当前宿主上创建' : '无法确认该卷在当前宿主上存在，已拒绝自动创建空卷'),
        { statusCode: missing ? 404 : 409 },
      );
    }

    const dir = getBackupDir(host);
    const docker = getDockerForHost(hostId);
    if (!dir.startsWith('volume:') && isLocalHost(host)) await mkdir(dir, { recursive: true });
    const file = safeFileName(project.projectName, volumeName);
    const temporaryFile = `.composeops-volume-${randomBytes(12).toString('hex')}.partial`;
    const started = Date.now();
    const binds = await volumeBinds(volumeName, 'ro', host, docker, dir);
    // The configured archive volume is the only missing volume we may create.
    // The application source has already been verified above.
    if (dir.startsWith('volume:')) {
      await beforeEffect();
      await docker.createVolume({ Name: dir.slice(7) });
    }
    const command = [
      'set -eu',
      checkArchiveMounts,
      limitArchiveSize,
      `if ${await legacySourceTest(host)}; then set -- --exclude ./volume-backups; else set --; fi`,
      `tmp="/backup/${temporaryFile}"`,
      `trap 'rm -f "$tmp"' EXIT`,
      'write_archive "$tmp" "$@" -C /src .',
      'size_output=$(du -b "$tmp")',
      'bytes=$(printf "%s\\n" "$size_output" | cut -f1)',
      `mv "$tmp" "/backup/${file}"`,
      `printf '%s\\n' "$bytes"`,
    ].join('\n');
    const { exitCode, output } = await runHelper(
      docker,
      command,
      binds,
      { beforeEffect, budget: { hostId, projectId: project.id, operation: 'volume.backup',
        targets: [targetFromBackupBind(binds[1], '归档目录', { bytes: 1 }),
          { type: 'volume', source: volumeName, purpose: '源卷大小', measure: 'directory' }],
        entries: rows => [{ ...rows[0], bytes: estimateStorageBytes(rows[1].measuredBytes) }],
      } },
    ).catch((error) => {
      throw Object.assign(error, { message: `helper 容器执行失败:${error.message}`, statusCode: error.statusCode || 502 });
    });
    checkArchiveExit(exitCode);
    if (exitCode !== 0) {
      const detail = output.slice(0, 200);
      const lowSpace = /\bENOSPC\b|no space left on device|disk quota exceeded|file size limit exceeded/i.test(output);
      const message = lowSpace
        ? `备份目录空间不足:${detail}。正常退出时会清理临时归档，强制中断可能留下 .partial；为保护现有恢复点，本次不会自动删除任何已有备份。请先释放备份目录空间或调整 backup.volume_dir 后重试。`
        : `卷备份失败(exit ${exitCode}):${detail}`;
      throw Object.assign(new Error(message), { statusCode: 502, code: lowSpace ? 'VOLUME_BACKUP_DISK_FULL' : 'VOLUME_BACKUP_FAILED' });
    }
    const bytes = Number(output.split('\n').pop()) || (!dir.startsWith('volume:') && isLocalHost(host)
      ? (await stat(path.join(dir, file)).catch(() => null))?.size || 0
      : 0);
    let id;
    try {
      id = addVolumeBackup({ projectId: project.id, projectName: project.projectName, volume: volumeName, file, bytes, host: hostId, archiveDir: dir });
    } catch (error) {
      await removeBackupFile(file, hostId, dir).catch((cleanupError) => {
        console.error('[volume-backup] 数据库写入失败且新备份文件清理失败:', cleanupError.message);
      });
      throw error;
    }
    const warnings = [];
    recordVolumeOutcome(warnings, {
      operation: { action: 'volume.backup', status: 'success', detail: `${project.projectName}/${volumeName} → ${file}` },
      event: { eventType: 'backup', source: 'volume-backup', title: `卷备份完成 · ${volumeName}`, status: 'resolved', payload: { backupId: id, projectId: project.id, hostId, to: `/resources?tab=backups&projectId=${project.id}&hostId=${encodeURIComponent(hostId)}&from=ops-center` } },
    });
    // The new archive and its primary row are already committed. Retention cannot reverse that result.
    try {
      for (const stale of pruneVolumeBackups(project.id, volumeName, { host: hostId })) {
        try {
          await removeBackupFile(stale.file, stale.host, stale.archiveDir);
          deleteVolumeBackupRow(stale.id);
        } catch (error) { addVolumeWarning(warnings, 'retention_incomplete', error); }
      }
    } catch (error) { addVolumeWarning(warnings, 'retention_incomplete', error); }
    return { id, file, bytes, durationMs: Date.now() - started, ...volumeOutcomeWarnings(warnings) };
  });
}

async function removeBackupFile(file, hostId, dir) {
  file = assertBackupFileName(file);
  const host = hostForId(hostId);
  const docker = getDockerForHost(host.id);
  const { exitCode, output } = await runHelper(docker, `rm -f "/backup/${file}"`, [await resolveBackupBind(host, docker, 'rw', dir || getBackupDir(host))]);
  if (exitCode !== 0) throw Object.assign(new Error(`删除备份文件失败(exit ${exitCode}):${output.slice(0, 200)}`), { statusCode: 502 });
}

/** 恢复:把备份 tar 解回卷(覆盖现有内容)。 */
export async function restoreVolumeBackup(id) {
  const initial = getVolumeBackup(id);
  if (!initial) throw Object.assign(new Error('备份记录不存在'), { statusCode: 404 });
  const initialVolume = assertVolumeName(initial.volume);
  const initialHost = hostForId(initial.host);
  return withVolumeOperationLock(initial.projectId, initialHost.id, initialVolume, async () => {
    const record = getVolumeBackup(id);
    if (!record) throw Object.assign(new Error('备份记录不存在'), { statusCode: 404 });
    const file = assertBackupFileName(record.file);
    const volume = assertVolumeName(record.volume);
    const host = hostForId(record.host);
    const docker = getDockerForHost(host.id);

    const dir = recordDir(record, host);
    const legacy = await legacySourceTest(host);
    const preflight = [checkArchiveMounts,
      `if ${legacy} && [ -d /src/volume-backups ]; then entry=$(find /src/volume-backups -mindepth 1 -maxdepth 1 -print -quit) || exit 81; [ -z "$entry" ] || exit 83; fi`,
    ].join('\n');
    const check = await runHelper(docker, preflight, [`${volume}:/src:ro`, await resolveBackupBind(host, docker, 'ro', dir)]);
    checkArchiveExit(check.exitCode);
    if (check.exitCode !== 0) throw new Error('卷恢复前置检查失败');

    // Verify the whole archive and extraction in a disposable volume before touching the target.
    const verified = await verifyVolumeBackup(id);
    const warnings = [...(verified.warnings || [])];

    // The safety archive lives beside the requested archive, outside the volume being replaced.
    // If replacement fails, the EXIT trap clears any partial restore and puts the original data back.
    const safetyFile = `.composeops-restore-${record.id}-${randomBytes(8).toString('hex')}.tar.gz`;
    const command = [
      'set -eu',
      preflight,
      limitArchiveSize,
      `rollback="/backup/${safetyFile}"`,
      'snapshot_ready=0',
      'committed=0',
      'cleanup_restore() {',
      '  status=$?',
      '  trap - EXIT',
      '  if [ "$snapshot_ready" -eq 1 ] && [ "$committed" -eq 0 ]; then',
      '    echo "卷恢复失败，正在补偿恢复原卷内容" >&2',
      '    if ! find /src -mindepth 1 -maxdepth 1 -exec rm -rf {} +; then',
      '      echo "ROLLBACK_FAILED: 无法清理部分恢复内容，原卷安全备份保留在 $rollback" >&2',
      '      exit 90',
      '    fi',
      '    if ! tar xzf "$rollback" -C /src; then',
      '      echo "ROLLBACK_FAILED: 原卷安全备份保留在 $rollback" >&2',
      '      exit 90',
      '    fi',
      '  fi',
      '  rm -f "$rollback" || true',
      '  exit "$status"',
      '}',
      'trap cleanup_restore EXIT',
      'write_archive "$rollback" -C /src .',
      'snapshot_ready=1',
      'find /src -mindepth 1 -maxdepth 1 -exec rm -rf {} +',
      `tar xzf "/backup/${file}" -C /src`,
      'committed=1',
    ].join('\n');

    let result;
    try {
      const binds = await volumeBinds(volume, 'rw', host, docker, dir);
      result = await runHelper(docker, command, binds, { budget: { hostId: host.id, projectId: record.projectId,
        taskId: 'restore-' + record.id + '-' + randomBytes(8).toString('hex'), operation: 'volume.restore',
        targets: [targetFromBackupBind(binds[1], '原卷安全归档', { measure: 'archive', file }),
          { type: 'volume', source: volume, purpose: '恢复目标卷', measure: 'directory' }],
        entries: rows => [{ ...rows[0], bytes: estimateStorageBytes(rows[1].measuredBytes) },
          { ...rows[1], bytes: estimateStorageBytes(rows[0].measuredBytes) }],
      } });
    } catch (error) {
      const message = `helper 容器执行失败:${error.message}`;
      recordVolumeOutcome(warnings, { operation: { action: 'volume.restore', status: 'failed', detail: `${record.projectName}/${record.volume} ← ${record.file}: ${message}` } });
      throw volumeOutcomeFailure(message, warnings);
    }
    checkArchiveExit(result.exitCode);
    if (result.exitCode !== 0) {
      const compensationFailed = result.output.includes('ROLLBACK_FAILED');
      let recoveryBackupId = null;
      if (compensationFailed) {
        try {
          const safetyBytes = !dir.startsWith('volume:') && isLocalHost(host)
            ? (await stat(path.join(dir, safetyFile)).catch(() => null))?.size || 0
            : 0;
          recoveryBackupId = addVolumeBackup({
            projectId: record.projectId,
            projectName: record.projectName,
            volume: record.volume,
            file: safetyFile,
            bytes: safetyBytes,
            host: host.id, archiveDir: dir,
          });
        } catch (registrationError) {
          console.error('[volume-backup] 卷恢复补偿失败，安全包未能登记为可下载备份:', registrationError.message);
        }
      }
      const message = compensationFailed
        ? `卷恢复失败(exit ${result.exitCode})，且原数据补偿恢复失败；安全包 ${safetyFile}${recoveryBackupId ? ` 已登记为备份记录 #${recoveryBackupId}，可下载并再次验证恢复` : ` 保留在备份位置 ${dir}，但未能登记为可下载备份`}`
        : `卷恢复失败(exit ${result.exitCode})；已尝试补偿恢复原卷数据:${result.output.slice(0, 200)}`;
      recordVolumeOutcome(warnings, { operation: { action: 'volume.restore', status: 'failed', detail: `${record.projectName}/${record.volume} ← ${record.file}: ${message}` } });
      throw volumeOutcomeFailure(message, warnings);
    }
    recordVolumeOutcome(warnings, { operation: { action: 'volume.restore', status: 'success', detail: `${record.projectName}/${record.volume} ← ${record.file}` } });
    return { ok: true, volume: record.volume, replaced: true, ...volumeOutcomeWarnings(warnings) };
  });
}

/**
 * 还原演练(备份自证):不动原卷,把备份真实地解进一个一次性临时卷验证可用性。
 * 两步法:① tar tzf 读完整个压缩包(gzip CRC + tar 结构全量校验)并统计条目;
 * ② 解进一次性卷统计文件数。任何一步失败都把 verify_status 落库为 failed。
 * "能还原的备份才叫备份"——演练结果随备份记录持久化,供 UI 展示可信度。
 */
export async function verifyVolumeBackup(id, { onResource = () => {} } = {}) {
  const initial = getVolumeBackup(id);
  if (!initial) throw Object.assign(new Error('备份记录不存在'), { statusCode: 404 });
  return withProjectOperationLock(initial.projectId, async () => {
    const record = getVolumeBackup(id);
    if (!record) throw Object.assign(new Error('备份记录不存在'), { statusCode: 404 });
    const file = assertBackupFileName(record.file);
    const host = hostForId(record.host);
    const docker = getDockerForHost(host.id);
    const started = Date.now();
    const warnings = [];
    const fail = (message) => {
      try {
        if (!updateVolumeBackupVerify(record.id, { status: 'failed', files: null })) throw new Error('备份记录已不存在');
      } catch (error) { addVolumeWarning(warnings, 'verification_not_recorded', error); }
      recordVolumeOutcome(warnings, {
        event: { eventType: 'alert', source: 'volume-verify', title: `备份演练失败 · ${record.volume}`, detail: message, severity: 'danger', payload: { backupId: record.id, projectId: record.projectId, hostId: record.host, to: `/resources?tab=backups&projectId=${record.projectId}&hostId=${encodeURIComponent(record.host)}&from=events` } },
        operation: { action: 'volume.verify', status: 'failed', detail: `${record.projectName}/${record.volume} ← ${record.file}: ${message}` },
      });
      return volumeOutcomeFailure(message, warnings);
    };

    // ① 压缩包完整性:列出全部条目(gzip CRC 校验贯穿整个解压过程)
    const listing = await runHelper(
      docker,
      `tar tzf "/backup/${file}" >/dev/null && tar tzf "/backup/${file}" | wc -l`,
      [await resolveBackupBind(host, docker, 'ro', recordDir(record, host))], { onResource, timeoutMs: 300000 },
    ).catch((error) => { throw fail(`helper 容器执行失败:${error.message}`); });
    if (listing.exitCode !== 0) {
      throw fail(`备份已损坏(exit ${listing.exitCode}):${listing.output.slice(0, 200)}`);
    }
    const entries = Number(listing.output.split('\n').pop()) || 0;

    // ② 还原演练：解包到一次性临时卷并统计文件数，不修改原卷
    const tmpVolume = `composeops-verify-${randomBytes(12).toString('hex')}`;
    await onResource({ kind: 'volume', id: tmpVolume, state: 'reserved' });
    let verification, primaryError;
    try {
      await docker.createVolume({ Name: tmpVolume, Labels: { 'composeops.role': 'volume-verify' } });
      await onResource({ kind: 'volume', id: tmpVolume, state: 'created' });
      const restore = await runHelper(
        docker,
        `tar xzf "/backup/${file}" -C /src && find /src -type f | wc -l && du -sh /src | cut -f1`,
        [`${tmpVolume}:/src:rw`, await resolveBackupBind(host, docker, 'ro', recordDir(record, host))],
        { onResource, timeoutMs: 300000, budget: { hostId: host.id, projectId: record.projectId, operation: 'volume.verify',
          targets: [targetFromBackupBind(await resolveBackupBind(host, docker, 'ro', recordDir(record, host)), '归档解压需求', { measure: 'archive', file }),
            { type: 'volume', source: tmpVolume, purpose: '隔离恢复卷', bytes: 1 }],
          entries: rows => [{ ...rows[1], bytes: estimateStorageBytes(rows[0].measuredBytes) }],
        } },
      ).catch((error) => { throw fail(`helper 容器执行失败:${error.message}`); });
      if (restore.exitCode !== 0) {
        throw fail(`还原演练失败(exit ${restore.exitCode}):${restore.output.slice(0, 200)}`);
      }
      const lines = restore.output.split('\n').filter((line) => line.trim() !== '');
      const files = Number(lines[lines.length - 2]) || 0;
      const sizeHuman = lines[lines.length - 1] || '';
      const status = files > 0 ? 'verified' : 'empty';
      verification = { status, entries, files, sizeHuman };
    } catch (error) { primaryError = error; throw error; } finally {
      try {
        await docker.getVolume(tmpVolume).remove();
        await onResource({ kind: 'volume', id: tmpVolume, state: 'removed' });
      } catch (error) {
        if (error.statusCode === 404) await onResource({ kind: 'volume', id: tmpVolume, state: 'removed' });
        else {
          await onResource({ kind: 'volume', id: tmpVolume, state: 'cleanup_failed' });
          // Persist the cleanup failure instead of returning an apparently verified recovery.
          // eslint-disable-next-line no-unsafe-finally
          throw Object.assign(fail('隔离恢复卷清理失败：' + tmpVolume + (primaryError ? `；此前错误：${primaryError.message}` : '')), { cleanupFailed: true, resourceId: tmpVolume });
        }
      }
    }
    // Only report a successful rehearsal after extraction, cleanup and its primary evidence are confirmed.
    try {
      if (!updateVolumeBackupVerify(record.id, verification)) throw new Error('备份记录已不存在');
    } catch (error) {
      addVolumeWarning(warnings, 'verification_not_recorded', error);
      throw volumeOutcomeFailure('已完成隔离解包并清理临时卷，但演练结果未能保存，尚未确认演练通过', warnings);
    }
    recordVolumeOutcome(warnings, {
      event: { eventType: 'backup', source: 'volume-verify', title: `备份演练完成 · ${record.volume}`, detail: `${verification.files} 个文件`, status: 'resolved', payload: { backupId: record.id, to: `/resources?tab=backups&from=events` } },
      operation: { action: 'volume.verify', status: 'success', detail: `${record.projectName}/${record.volume} ← ${file}:${verification.files} 个文件` },
    });
    return { ok: true, ...verification, durationMs: Date.now() - started, cleanup: 'removed', scope: 'isolated_archive_extraction', ...volumeOutcomeWarnings(warnings) };
  });
}

export async function deleteVolumeBackup(id) {
  const initial = getVolumeBackup(id);
  if (!initial) throw Object.assign(new Error('备份记录不存在'), { statusCode: 404 });
  return withProjectOperationLock(initial.projectId, async () => {
    const record = getVolumeBackup(id);
    if (!record) throw Object.assign(new Error('备份记录不存在'), { statusCode: 404 });
    await removeBackupFile(record.file, record.host, record.archiveDir);
    deleteVolumeBackupRow(id);
    const warnings = [];
    recordVolumeOutcome(warnings, { operation: { action: 'volume.backup.delete', status: 'success', detail: `${record.projectName}/${record.volume} × ${record.file}` } });
    return { ok: true, ...volumeOutcomeWarnings(warnings) };
  });
}

export async function listBackups(projectId = '') {
  return listVolumeBackups(projectId);
}

/** 备份文件是否存在且可下载。 */
async function resolveBackupFile(record) {
  const file = assertBackupFileName(record.file);
  const host = hostForId(record.host);
  const isLocal = isLocalHost(host);
  const dir = recordDir(record, host);
  if (isLocal && !dir.startsWith('volume:')) {
    const target = path.join(dir, file);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) throw Object.assign(new Error('备份文件已不存在(可能被清理)'), { statusCode: 410 });
    return { kind: 'local', path: target, bytes: info.size };
  }
  return { kind: 'remote' };
}

/** 下载备份文件:本地宿主走文件流;远程宿主经 helper 容器 cat 流式转发。 */
export async function streamBackupToReply(id, reply) {
  const record = getVolumeBackup(id);
  if (!record) throw Object.assign(new Error('备份记录不存在'), { statusCode: 404 });
  const file = assertBackupFileName(record.file);
  const resolved = await resolveBackupFile(record);
  if (resolved.kind === 'local') {
    reply.header('Content-Type', 'application/gzip');
    reply.header('Content-Disposition', `attachment; filename="${file}"`);
    reply.header('Content-Length', resolved.bytes);
    return reply.send(createReadStream(resolved.path));
  }
  // 远程宿主:一次性 helper 容器读取文件,demux 后只把 stdout 转发给浏览器
  const host = hostForId(record.host);
  const docker = getDockerForHost(host.id);
  await ensureHelperImage(docker);
  const container = await docker.createContainer({
    Image: HELPER_IMAGE,
    Cmd: ['sh', '-c', `cat "/backup/${file}"`],
    // A recovery archive remains downloadable even after its source volume is gone.
    HostConfig: { Binds: [await resolveBackupBind(host, docker, 'ro', recordDir(record, host))], NetworkMode: 'none' },
    Labels: { 'composeops.role': 'volume-backup' },
  });
  let attach = null;
  let demux = null;
  let cleaned = false;
  let containerFinished = false;
  let stdoutFinished = false;
  let stderrFinished = false;
  const output = new PassThrough();
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    reply.raw.off?.('close', onReplyClose);
    demux?.stdout?.unpipe(output);
    demux?.stdout?.destroy();
    demux?.stderr?.destroy();
    demux?.destroy();
    attach?.destroy?.();
    await container.remove({ force: true }).catch(() => {});
  };
  const onReplyClose = () => { output.destroy(); void cleanup(); };
  const abortStream = (error) => {
    if (cleaned) return;
    void cleanup().finally(() => {
      if (!reply.raw.headersSent) {
        reply.removeHeader('Content-Type');
        reply.removeHeader('Content-Disposition');
      }
      output.destroy(Object.assign(new Error(`远程备份读取失败:${error?.message || '归档读取未完整结束'}`), { statusCode: 502 }));
    });
  };
  const markStreamFinished = () => {
    if (stdoutFinished && stderrFinished) finishNormally();
  };
  const finishNormally = () => {
    if (!containerFinished || !stdoutFinished || !stderrFinished || cleaned) return;
    void cleanup().then(() => output.end());
  };
  try {
    reply.raw.once('close', onReplyClose);
    attach = await container.attach({ stream: true, stdout: true, stderr: true, logs: false });
    await container.start();
    if (cleaned) throw new Error('客户端已断开');
    demux = demuxStream({ strict: true });
    attach.on('error', abortStream);
    attach.once('close', () => {
      if (!attach.readableEnded) abortStream(new Error('Docker 下载连接提前关闭'));
    });
    demux.on('error', abortStream);
    demux.stdout.on('error', abortStream);
    demux.stderr.on('error', abortStream);
    demux.stdout.once('end', () => {
      stdoutFinished = true;
      markStreamFinished();
    });
    demux.stderr.once('end', () => {
      stderrFinished = true;
      markStreamFinished();
    });
    attach.pipe(demux);
    demux.stderr.resume();
    demux.stdout.pipe(output, { end: false });
    const onContainerFinished = (result) => {
      if (result && result.StatusCode !== undefined && Number(result.StatusCode) !== 0) {
        abortStream(new Error(`helper exit ${result.StatusCode}`));
        return;
      }
      containerFinished = true;
      finishNormally();
      // Process exit can precede delivery of buffered bytes by minutes on a slow
      // connection. End only after both output streams drain; close/error aborts.
    };
    void container.wait().then(onContainerFinished, abortStream);
    reply.header('Content-Type', 'application/gzip');
    reply.header('Content-Disposition', `attachment; filename="${file}"`);
    return reply.send(output);
  } catch (error) {
    await cleanup();
    output.destroy();
    throw Object.assign(new Error(`远程备份读取失败:${error.message}`), { statusCode: 502 });
  }
}

/** 兼容旧调用:本地宿主文件流(仅用于测试与本地快捷路径)。 */
export async function openBackupStream(id) {
  const record = getVolumeBackup(id);
  if (!record) throw Object.assign(new Error('备份记录不存在'), { statusCode: 404 });
  const resolved = await resolveBackupFile(record);
  if (resolved.kind !== 'local') {
    throw Object.assign(new Error('远程宿主上的备份请使用流式下载'), { statusCode: 400 });
  }
  return { stream: createReadStream(resolved.path), fileName: record.file, bytes: resolved.bytes };
}

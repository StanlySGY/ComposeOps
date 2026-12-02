import path from 'node:path';
import { constants } from 'node:fs';
import { open, opendir, lstat, mkdir, rename, unlink, rmdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import { decryptArtifact } from './maintenance-archive.js';
import { syncClient } from './maintenance-sync.js';

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const fdPath = (handle) => '/proc/self/fd/' + handle.fd;
const identity = (info) => [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
const sameDirectory = (a, b) => a.dev === b.dev && a.ino === b.ino && b.isDirectory();
const fail = () => { throw new Error('备份文件、身份或完整性发生变化，已停止清理'); };

async function entries(directory) {
  const names = [];
  for await (const entry of await opendir(directory)) {
    if (names.length >= 512) fail();
    names.push(entry.name);
  }
  return names.sort();
}

// 打开目录和文件句柄后固定 inode。校验期间和每次删除前再次检查身份。
async function verifiedBackup(directory, backup, key) {
  if (!uuid.test(backup.id) || !backup.complete || !backup.fileVerified || !backup.artifacts?.length) fail();
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const opened = { handle, info: await handle.stat(), files: [], backup, directory };
  try {
    const names = await entries(fdPath(handle));
    const expected = [...backup.artifacts.map((artifact) => artifact.file), 'receipt.json'];
    if (names.includes('journal.json')) expected.push('journal.json');
    if (new Set(expected).size !== expected.length || JSON.stringify(names) !== JSON.stringify(expected.sort())) fail();
    for (const name of names) {
      if (!/^[\w-]+\.(?:tar|json)\.enc$|^(?:receipt|journal)\.json$/.test(name)) fail();
      const fileHandle = await open(path.join(fdPath(handle), name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const file = { name, handle: fileHandle, info: await fileHandle.stat() };
      opened.files.push(file);
      if (!file.info.isFile() || file.info.nlink !== 1 || file.info.dev !== opened.info.dev) fail();
      const sha256 = createHash('sha256'), sha1 = createHash('sha1');
      for await (const chunk of fileHandle.createReadStream({ autoClose: false, start: 0 })) {
        sha256.update(chunk);
        sha1.update(chunk);
      }
      file.digest = { bytes: file.info.size, sha256: sha256.digest('hex'), sha1: sha1.digest('hex') };
      const artifact = backup.artifacts.find((item) => item.file === name);
      if (artifact && (artifact.bytes !== file.digest.bytes || artifact.sha256 !== file.digest.sha256)) fail();
    }
    const receiptFile = opened.files.find((file) => file.name === 'receipt.json');
    // 显式起始位置读取，避免摘要流推进句柄位置影响后续 JSON 读取。
    const receipt = JSON.parse(await readPinned(receiptFile));
    if (receipt.id !== backup.id || receipt.type !== 'full' || receipt.complete !== true || receipt.fileVerified !== true ||
      !Array.isArray(receipt.artifacts) || receipt.artifacts.length !== backup.artifacts.length ||
      !backup.artifacts.every((a) => receipt.artifacts.some((b) => a.file === b.file && a.bytes === b.bytes && a.sha256 === b.sha256))) fail();
    const manifestFile = opened.files.find((file) => file.name === 'manifest.json.enc');
    if (!manifestFile) fail();
    const chunks = [];
    let size = 0;
    await decryptArtifact(fdPath(manifestFile.handle), key, new Writable({ write(chunk, _encoding, done) {
      size += chunk.length;
      if (size > 32 * 1024 ** 2) return done(new Error('备份清单过大'));
      chunks.push(chunk);
      done();
    } }));
    const manifest = JSON.parse(Buffer.concat(chunks).toString());
    if (manifest.id !== backup.id || manifest.hostId !== backup.hostId || manifest.type !== 'full' ||
      (manifest.engineId && manifest.engineId !== backup.engineId) ||
      !Array.isArray(manifest.artifacts) || manifest.artifacts.length + 1 !== backup.artifacts.length ||
      !manifest.artifacts.every((a) => backup.artifacts.some((b) => a.file === b.file && a.bytes === b.bytes && a.sha256 === b.sha256))) fail();
    const scope = [...new Set([
      ...(manifest.projects || []).map((project) => project.id),
      ...(manifest.containers || []).filter((c) => !c.Config?.Labels?.['com.docker.compose.project']).map((c) => `standalone:${backup.hostId}:${c.Id}`),
    ])].sort();
    if (!scope.length || JSON.stringify(scope) !== JSON.stringify([...new Set(backup.applicationIds)].sort())) fail();
    const journal = opened.files.find((file) => file.name === 'journal.json');
    if (journal) {
      const state = JSON.parse(await readPinned(journal));
      if (!Array.isArray(state.resumeIds) || state.resumeIds.length) fail();
    }
    await unchanged(opened);
    return opened;
  } catch (error) {
    await closeBackup(opened);
    throw error;
  }
}

async function readPinned(file) {
  if (file.info.size > 2 * 1024 ** 2) fail();
  const buffer = Buffer.alloc(file.info.size);
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await file.handle.read(buffer, offset, buffer.length - offset, offset);
    if (!bytesRead) fail();
    offset += bytesRead;
  }
  return buffer.toString('utf8');
}

async function unchanged(opened) {
  if (!sameDirectory(opened.info, await lstat(opened.directory))) fail();
  if (JSON.stringify(await entries(fdPath(opened.handle))) !== JSON.stringify(opened.files.map((file) => file.name).sort())) fail();
  for (const file of opened.files) {
    if (identity(await lstat(path.join(fdPath(opened.handle), file.name))) !== identity(file.info) ||
      identity(await file.handle.stat()) !== identity(file.info)) fail();
  }
}

async function closeBackup(opened) {
  await Promise.allSettled(opened.files.map((file) => file.handle.close()));
  await opened.handle.close();
}

export async function runRetention(config, { output = '/backup', retainedRoot = '/retained', emit = () => {}, client = syncClient(config, { emit }) } = {}) {
  const result = { backupId: config.backup?.id, localState: 'retained', deletedFiles: [], reclaimedBytes: 0 };
  const retained = [];
  let candidate, root, quarantine;
  try {
    if (!uuid.test(config.id) || !uuid.test(config.backup?.id) || config.target?.offsiteConfirmed !== true || !config.retained?.length) fail();
    const backup = config.backup;
    const key = Buffer.from(config.key, 'base64');
    root = await open(output, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    candidate = await verifiedBackup(path.join(fdPath(root), backup.id), backup, key);
    for (const [index, item] of config.retained.entries()) {
      if (item.hostId !== backup.hostId || item.engineId !== backup.engineId || item.id === backup.id ||
        !(Date.parse(item.createdAt) > Date.parse(backup.createdAt))) fail();
      retained.push(await verifiedBackup(path.join(retainedRoot, String(index)), item, key));
    }
    for (const applicationId of backup.applicationIds) {
      if (new Set(config.retained.filter((b) => b.applicationIds.includes(applicationId)).map((b) => b.id)).size < 3) fail();
    }
    emit({ status: 'running', stage: '重新读取异地副本并校验全部文件' });
    const remotePath = config.target.remotePath + '/' + backup.hostId + '/' + backup.id;
    const destination = config.target.type === '115'
      ? await client.existingDirectory(remotePath)
      : await client.directory(remotePath, { create: false });
    for (const file of candidate.files.filter((file) => file.name !== 'journal.json'))
      await client.verify(file.name, destination, file.digest);
    result.verifiedAt = new Date().toISOString();
    result.verification = config.target.type === '115' ? 'sha1-and-size' : 'download-sha256';
    for (const item of [...retained, candidate]) await unchanged(item);
    const quarantinePath = path.join(fdPath(root), '.retention-' + config.id);
    await mkdir(quarantinePath, { mode: 0o700 });
    quarantine = await open(quarantinePath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const isolated = path.join(fdPath(quarantine), 'backup');
    // 从此处开始，任何错误都要求人工核对，不能自动重放删除。
    result.localState = 'unknown';
    await rename(candidate.directory, isolated);
    await root.sync();
    await quarantine.sync();
    candidate.directory = isolated;
    await unchanged(candidate);
    result.localState = 'partial';
    emit({ status: 'running', stage: '异地复核通过，清理旧本地副本', result });
    for (const file of candidate.files) {
      const name = path.join(fdPath(candidate.handle), file.name);
      if (identity(await lstat(name)) !== identity(file.info)) fail();
      await unlink(name);
      result.deletedFiles.push(file.name);
      result.reclaimedBytes += file.info.size;
    }
    await candidate.handle.sync();
    await rmdir(isolated);
    await quarantine.sync();
    await rmdir(quarantinePath);
    await root.sync();
    result.localState = 'deleted';
    return result;
  } catch {
    return { ...result, error: result.localState === 'retained'
      ? '本地保留副本或异地内容复核未通过，旧备份继续保留'
      : '清理未完整确认，请核对任务对应的 .retention 目录；已停止自动清理' };
  } finally {
    for (const item of [...retained, candidate].filter(Boolean)) await closeBackup(item);
    await quarantine?.close();
    await root?.close();
  }
}

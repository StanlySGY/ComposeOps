import { open, opendir, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const execute = promisify(execFile);
const SNAP_NAME = /^[a-z][a-z0-9-]{0,62}(?:_[a-z0-9]{1,10})?$/;
const SNAP_REVISION = /^(?:[1-9][0-9]{0,9}|x[1-9][0-9]{0,9})$/;
const DISABLED = /(?:^|,)(?:disabled|已禁用)(?:,|$)/;
const MAX_SNAPS = 256;
const command = (id, title, script, consequence) => ({ id, title, script, consequence, execution: 'manual', shell: 'bash', requiresSudo: true });

function failure(error) {
  const status = error.code === 'ENOENT' ? 'unsupported' : ['EACCES', 'EPERM'].includes(error.code) ? 'permission_denied' : error.killed || error.code === 'ETIMEDOUT' ? 'timeout' : 'unavailable';
  return { status, complete: false, bytes: null, count: null };
}

// LANGUAGE can override translated messages even when LC_ALL=C. Recognize both
// known forms and never interpolate an unchecked package identifier into shell.
export function parseSnapRevisions(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 256 * 1024) return { complete: false, revisions: [], disabled: [] };
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (!/^(?:Name|名称)\s/.test(lines[0] || '')) return { complete: false, revisions: [], disabled: [] };
  const revisions = [], seen = new Set();
  let complete = lines.length > 1 && lines.length <= MAX_SNAPS + 1;
  for (const line of lines.slice(1, MAX_SNAPS + 1)) {
    const fields = line.trim().split(/\s+/), [name, , revision] = fields, notes = fields.at(-1);
    const key = `${name}:${revision}`;
    if (fields.length !== 6 || !SNAP_NAME.test(name) || !SNAP_REVISION.test(revision) || seen.has(key)) { complete = false; continue; }
    seen.add(key);
    revisions.push({ name, revision, disabled: DISABLED.test(notes) });
  }
  return { complete, revisions, disabled: revisions.filter(row => row.disabled) };
}

export function snapRemovalScript(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_SNAPS || rows.some(row => !SNAP_NAME.test(row.name) || !SNAP_REVISION.test(row.revision) || row.disabled !== true)) return null;
  if (new Set(rows.map(row => `${row.name}:${row.revision}`)).size !== rows.length) return null;
  return `(
  set -euo pipefail
  sudo -v
  while read -r snap_name snap_revision; do
    snap_inventory="$(LC_ALL=C LANGUAGE=C snap list --all)"
    if printf '%s\\n' "$snap_inventory" | awk -v name="$snap_name" -v revision="$snap_revision" '
      $1 == name && $3 == revision && $NF ~ /(^|,)(disabled|已禁用)(,|$)/ { found = 1 }
      END { exit !found }
    '; then
      sudo snap remove "$snap_name" --revision="$snap_revision"
    else
      printf '跳过已变化的修订：%s %s\\n' "$snap_name" "$snap_revision"
    fi
  done <<'COMPOSEOPS_SNAP_REVISIONS'
${rows.map(row => `${row.name} ${row.revision}`).join('\n')}
COMPOSEOPS_SNAP_REVISIONS
  df -h /
)`;
}

async function smallFile(filename, limit = 4096) {
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > limit) throw Object.assign(Error('oversized'), { code: 'EFBIG' });
    return buffer.subarray(0, bytesRead).toString('utf8').trim();
  } finally { await file.close(); }
}

// The injected roots/runner are for isolated tests; no HTTP route accepts them.
export async function collectSnapRevisions({ run = execute, root = '/var/lib/snapd/snaps' } = {}) {
  try {
    const { stdout } = await run('snap', ['list', '--all'], { timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, env: { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' } });
    const parsed = parseSnapRevisions(stdout);
    let bytes = 0, complete = parsed.complete, knownCount = 0;
    const rows = [], seen = new Set();
    for (const row of parsed.disabled) {
      let allocatedBytes = null;
      try {
        const info = await lstat(path.join(root, `${row.name}_${row.revision}.snap`));
        if (!info.isFile() || !Number.isSafeInteger(info.blocks * 512)) throw Error('invalid archive');
        allocatedBytes = info.blocks * 512;
        const identity = `${info.dev}:${info.ino}`;
        if (!seen.has(identity)) { bytes += allocatedBytes; seen.add(identity); }
        knownCount++;
      } catch { complete = false; }
      rows.push({ ...row, allocatedBytes });
    }
    return { status: complete ? 'ready' : 'partial', complete, count: rows.length, bytes: complete ? bytes : null, knownBytes: bytes, knownCount, rows, inventoryComplete: parsed.complete };
  } catch (error) { return { ...failure(error), rows: [], inventoryComplete: false }; }
}

export async function measureArchives(root, { accept = name => name.endsWith('.deb'), maxEntries = 2048, maxMs = 500, scope = 'top-level-package-archives' } = {}) {
  let directory;
  try {
    directory = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const parent = await directory.stat(), seen = new Set(), started = Date.now();
    let entries = 0, bytes = 0, count = 0, hardlinkedBytes = 0, complete = true;
    const iterator = await opendir(`/proc/self/fd/${directory.fd}`);
    for await (const entry of iterator) {
      if (++entries > maxEntries || Date.now() - started >= maxMs) { complete = false; break; }
      if (!accept(entry.name) || entry.isSymbolicLink()) continue;
      try {
        const info = await lstat(`/proc/self/fd/${directory.fd}/${entry.name}`);
        if (!info.isFile() || info.dev !== parent.dev) continue;
        count++;
        const identity = `${info.dev}:${info.ino}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        bytes += info.blocks * 512;
        if (info.nlink > 1) hardlinkedBytes += info.blocks * 512;
      } catch { complete = false; }
    }
    return { status: complete ? 'ready' : 'partial', complete, count, bytes: complete ? bytes : null, knownBytes: bytes, hardlinkedBytes, scope, readOnly: true };
  } catch (error) { return { ...failure(error), scope, readOnly: true }; }
  finally { if (directory) await directory.close(); }
}

export async function collectDeletedLoops({ root = '/sys/block', maxEntries = 256, maxMs = 1000 } = {}) {
  const rows = [], started = Date.now();
  let entries = 0, complete = true;
  try {
    const iterator = await opendir(root);
    for await (const entry of iterator) {
      if (++entries > maxEntries || Date.now() - started >= maxMs) { complete = false; break; }
      if (!/^loop[0-9]+$/.test(entry.name)) continue;
      try {
        const backing = await smallFile(path.join(root, entry.name, 'loop/backing_file'));
        if (!backing.endsWith(' (deleted)')) continue;
        const size = await smallFile(path.join(root, entry.name, 'size'), 64);
        const sectors = /^[0-9]+$/.test(size) ? Number(size) : NaN;
        rows.push({ device: `/dev/${entry.name}`, backingFile: backing.slice(0, -10), deviceBytes: Number.isSafeInteger(sectors * 512) ? sectors * 512 : null });
      } catch (error) { if (error.code !== 'ENOENT') complete = false; }
    }
    return { status: complete ? 'ready' : 'partial', complete, rows, scope: 'loop-backing-files-only', readOnly: true };
  } catch (error) { return { ...failure(error), rows, scope: 'loop-backing-files-only', readOnly: true }; }
}

export async function collectHousekeeping({ scanDirectory, snap = collectSnapRevisions, apt = () => measureArchives('/var/cache/apt/archives'), snapCache = () => measureArchives('/var/lib/snapd/cache', { accept: () => true, scope: 'snap-shared-cache-top-level' }), loops = collectDeletedLoops } = {}) {
  const [snapshots, packages, sharedCache, deletedLoops, journal] = await Promise.all([
    snap(), apt(), snapCache(), loops(),
    scanDirectory('/var/log/journal', { maxEntries: 1000, maxMs: 750, maxDepth: 2 }).then(result => ({ ...result, status: result.complete ? 'ready' : 'partial', knownBytes: result.bytes, bytes: result.complete ? result.bytes : null })).catch(failure),
  ]);
  const commands = [];
  const script = snapshots.inventoryComplete && snapRemovalScript(snapshots.rows);
  if (script) commands.push(command('snap-disabled', '清理已核对的旧 Snap 修订', script, '逐项复核仍为禁用状态后删除，保留当前版本；删除的旧修订不能直接用于回退。'));
  if (packages.status !== 'unsupported' && (packages.count > 0 || packages.complete !== true)) commands.push(command('apt-cache', '清理 APT 安装包缓存', 'sudo apt-get clean', '删除已下载的安装包缓存，已安装软件保留；下次安装可能需要重新下载。'));
  commands.push(command('journal-14-days', '清理 14 天前的 journal 归档', 'sudo journalctl --vacuum-time=14d\nsudo journalctl --disk-usage', '仅清理符合期限的归档文件，近期与活动日志保留；没有到期归档时可能释放 0 字节。'));
  commands.push(command('rotated-logs-14-days', '清理 14 天前的压缩系统日志', "sudo find /var/log -maxdepth 1 -type f \\\n  \\( -name 'syslog.[0-9]*.gz' -o -name 'kern.log.[0-9]*.gz' \\) \\\n  -mmin +20160 -print -delete", '删除超过 14 天的压缩 syslog/kern.log 归档；活动日志和未压缩的最近轮转文件保留。'));
  return { version: 1, collectedAt: Date.now(), readOnly: true, scope: 'snap-apt-journal-loop', snap: snapshots, snapCache: sharedCache, apt: packages, journal, deletedLoops, commands,
    measurementNote: '文件块占用不是可释放承诺；硬链接、共享缓存、打开文件或 loop 引用会延迟回收。清理后应同时复核目标是否消失与宿主可用空间变化，期间写入也会影响净变化。',
    protectedNote: '数据库、WAL、业务卷、停止应用、回滚镜像和正在使用的缓存不在此清理范围内。无需为释放空间强制卸载设备或终止应用。' };
}

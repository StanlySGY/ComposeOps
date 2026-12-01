import { collectDockerStoragePaths } from './docker-storage.mjs';
import { opendir, lstat, open, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
// Read-only, fixed-root inventory. Never follows links, crosses devices, or accepts
// a browser-provided path. Partial totals remain explicitly partial.
export async function scanDirectory(root, { maxEntries = 5000, maxMs = 1500, maxDepth = 5 } = {}) {
  const started = Date.now();
  // Pin each directory inode. All child paths are resolved relative to its fd,
  // so rename/symlink substitution cannot redirect traversal outside the root.
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const rootHandle = await open(root, flags);
  let entries = 0, bytes = 0, inaccessible = 0, truncated = false;
  const largest = [], seen = new Set();
  const first = await rootHandle.stat();
  const atLimit = () => entries >= maxEntries || Date.now() - started >= maxMs;
  async function walk(directory, display, depth) {
    if (atLimit()) { truncated = true; return; }
    const pinned = `/proc/self/fd/${directory.fd}`;
    const iterator = await opendir(pinned);
    for await (const entry of iterator) {
      if (atLimit()) { truncated = true; break; }
      entries++;
      if (entry.isSymbolicLink()) continue;
      const item = path.join(pinned, entry.name), shown = path.join(display, entry.name);
      try {
        const info = await lstat(item);
        if (info.isSymbolicLink() || info.dev !== first.dev) continue;
        if (info.isDirectory()) {
          if (depth >= maxDepth) { truncated = true; continue; }
          const child = await open(item, flags);
          try { if ((await child.stat()).dev === first.dev) await walk(child, shown, depth + 1); }
          finally { await child.close(); }
        } else if (info.isFile()) {
          const identity = `${info.dev}:${info.ino}`;
          if (seen.has(identity)) continue;
          seen.add(identity);
          const allocated = Number(info.blocks) * 512;
          bytes += allocated;
          largest.push({ path: shown, bytes: allocated, modifiedAt: info.mtimeMs, protected: true });
          largest.sort((a, b) => b.bytes - a.bytes);
          if (largest.length > 20) largest.pop();
        }
      } catch { inaccessible++; }
    }
  }
  try { await walk(rootHandle, root, 0); }
  finally { await rootHandle.close(); }
  return { path: root, bytes, entries, inaccessible, truncated: truncated || inaccessible > 0, largest, durationMs: Date.now() - started, limits: { maxEntries, maxMs, maxDepth }, complete: !truncated && inaccessible === 0, readOnly: true };
}
const decodeMount = value => value.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
export function parseStorageMounts(text) {
  const ignored = new Set(['proc','sysfs','devtmpfs','devpts','cgroup','cgroup2','securityfs','pstore','debugfs','tracefs','mqueue','hugetlbfs','fusectl','configfs','autofs','rpc_pipefs','binfmt_misc']);
  const rows = [];
  for (const line of text.split('\n')) {
    const [left, right] = line.split(' - '); if (!right) continue;
    const fields = left.split(' '), tail = right.split(' ');
    if (fields.length < 6 || ignored.has(tail[0])) continue;
    const mountpoint = decodeMount(fields[4]);
    if (/\/(?:docker|containers)\/.*\/(?:merged|shm)$/.test(mountpoint)) continue;
    rows.push({ mountId: fields[0], device: fields[2], root: decodeMount(fields[3]), mountpoint, fsType: tail[0], source: decodeMount(tail[1] || ''), readOnly: fields[5].split(',').includes('ro'), volatile: tail[0] === 'tmpfs' });
  }
  return rows;
}
let capacityPending;
export function hostStorageCapacity() {
  if (capacityPending) return capacityPending;
  capacityPending = collectCapacity().finally(() => { capacityPending = null; });
  return capacityPending;
}
async function collectCapacity() {
  const started = Date.now();
  const mounts = parseStorageMounts(await readFile('/proc/self/mountinfo', 'utf8'));
  const disks = new Array(Math.min(mounts.length, 64));
  let cursor = 0;
  async function worker() {
    while (cursor < disks.length) {
      const index = cursor++, mount = mounts[index];
      const row = { ...mount, status:'unavailable', collectedAt:Date.now(), collector:'host-connector', scope:mount.mountpoint, complete:false };
      disks[index] = row;
      // Remote/FUSE mounts can hang in kernel I/O. Never probe these by default.
      if (/^(?:nfs|cifs|smb|fuse|ceph|gluster)/.test(mount.fsType) || Date.now()-started > 3000) continue;
      try {
        const {stdout} = await execFileAsync('stat', ['-f','-c','%S %b %f %a','--',mount.mountpoint], {timeout:1000,killSignal:'SIGKILL',maxBuffer:4096,env:{...process.env,LC_ALL:'C'}});
        const [size,blocks,free,available] = stdout.trim().split(/\s+/).map(Number);
        if (![size,blocks,free,available].every(Number.isFinite) || size <= 0 || blocks < 0) continue;
        Object.assign(row,{total:blocks*size,free:available*size,used:(blocks-free)*size,status:'ready',complete:true,collectedAt:Date.now()});
      } catch { /* Keep partial mounts visible; do not stall all host discovery. */ }
    }
  }
  await Promise.all(Array.from({length:4},worker));
  return { status:'ready', scannedAt:Date.now(), durationMs:Date.now()-started, rootDisk:disks.find(d=>d.mountpoint==='/' && d.status==='ready') || null, disks, complete:mounts.length<=64 && disks.every(d=>d.status==='ready'), scope:'visible-host-mounts', source:'host-connector:/proc/self/mountinfo+stat', note:'挂载可能共用同一设备，容量不能直接累加。', readOnly:true };
}

let pending;
export function hostStorage() {
  if (pending) return pending;
  pending = (async () => {
    const roots = [
      ["logs", "/var/log"],
      ["temporary", "/tmp"],
      ["cache", path.join(os.homedir(), ".cache")],
      ["application", path.join(os.homedir(), ".local/state/composeops")],
    ];
    const directories = new Array(roots.length);
    let cursor = 0;
    async function scanRoots() {
      while (cursor < roots.length) {
        const index = cursor++;
        const [category, root] = roots[index];
        try {
          const result = await scanDirectory(root);
          directories[index] = { category, status: 'ready', source: 'host-connector', collectedAt: Date.now(), scope: root, ...result };
        } catch {
          directories[index] = { category, path: root, status: 'unavailable', readOnly: true };
        }
      }
    }
    // These independent inventories must not serialize their scan deadlines.
    // Keep directory traversal concurrency bounded while capacity remains usable.
    const [, docker, capacity] = await Promise.all([
      Promise.all(Array.from({ length: 2 }, scanRoots)),
      readFile('/proc/self/mountinfo', 'utf8').then(text => collectDockerStoragePaths({ scanDirectory, mounts: parseStorageMounts(text) })),
      hostStorageCapacity().catch(() => ({ rootDisk: null, disks: [], complete: false })),
    ]);
    return {
      ...capacity,
      status: "ready",
      scannedAt: Date.now(),
      directories,
      docker,
      readOnly: true,
    };
  })().finally(() => {
    pending = null;
  });
  return pending;
}

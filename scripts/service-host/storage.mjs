import { opendir, lstat, statfs, open } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import os from "node:os";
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
  return { path: root, bytes, entries, inaccessible, truncated: truncated || inaccessible > 0, largest, durationMs: Date.now() - started, readOnly: true };
}
export async function hostStorageCapacity() {
  const s = await statfs("/");
  return {
    status: "ready",
    scannedAt: Date.now(),
    rootDisk: {
      mountpoint: "/",
      total: s.blocks * s.bsize,
      free: s.bavail * s.bsize,
      used: (s.blocks - s.bfree) * s.bsize,
      source: "host-connector",
    },
    readOnly: true,
  };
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
    const directories = [];
    for (const [category, root] of roots) {
      try {
        directories.push({
          category,
          status: "ready",
          ...(await scanDirectory(root)),
        });
      } catch {
        directories.push({
          category,
          path: root,
          status: "unavailable",
          readOnly: true,
        });
      }
    }
    let rootDisk = null;
    try {
      const s = await statfs("/");
      rootDisk = {
        mountpoint: "/",
        total: s.blocks * s.bsize,
        free: s.bavail * s.bsize,
        used: (s.blocks - s.bfree) * s.bsize,
        source: "host-connector",
      };
    } catch {
      /* Preserve unavailable. */
    }
    return {
      status: "ready",
      scannedAt: Date.now(),
      directories,
      rootDisk,
      readOnly: true,
    };
  })().finally(() => {
    pending = null;
  });
  return pending;
}

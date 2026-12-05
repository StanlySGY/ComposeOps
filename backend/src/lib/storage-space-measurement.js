// A successful removal and a filesystem's net free-space change are separate
// observations. Never subtract missing, stale or unrelated filesystem samples.
export function observedRootSpaceChange(before, after) {
  const first = before?.rootDisk, last = after?.rootDisk;
  if (!first || !last || first.mountpoint !== '/' || last.mountpoint !== '/') return null;
  const identityKeys = ['mountId', 'device', 'source', 'fsType', 'root'];
  if (identityKeys.some(key => typeof first[key] !== 'string' || !first[key] || first[key] !== last[key])) return null;
  if (first.status !== 'ready' || last.status !== 'ready' || first.complete !== true || last.complete !== true) return null;
  if (!Number.isSafeInteger(first.collectedAt) || !Number.isSafeInteger(last.collectedAt) || last.collectedAt <= first.collectedAt) return null;
  if (![first.free, last.free].every(value => Number.isSafeInteger(value) && value >= 0)) return null;
  return last.free - first.free;
}

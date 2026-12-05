import test from 'node:test';
import assert from 'node:assert/strict';
import { observedRootSpaceChange } from '../src/lib/storage-space-measurement.js';
const sample = (overrides = {}) => ({ scannedAt: 500, rootDisk: { mountId: '31', mountpoint: '/', device: '259:2', source: '/dev/nvme0n1p2', fsType: 'ext4', root: '/', status: 'ready', complete: true, free: 1024, collectedAt: 100, ...overrides } });
test('same-filesystem measurements retain positive, zero and negative net changes', () => {
  assert.equal(observedRootSpaceChange(sample(), sample({ free: 4096, collectedAt: 200 })), 3072);
  assert.equal(observedRootSpaceChange(sample(), sample({ free: 1024, collectedAt: 200 })), 0);
  assert.equal(observedRootSpaceChange(sample(), sample({ free: 0, collectedAt: 200 })), -1024);
});
test('a changed, incomplete or stale filesystem observation cannot imply reclaimed bytes', () => {
  for (const changed of [
    { mountId: '88' }, { device: '8:1' }, { source: '/dev/other' }, { fsType: 'tmpfs' }, { root: '/other' }, { mountpoint: '/app' },
    { collectedAt: 100 }, { collectedAt: 99 }, { collectedAt: undefined }, { complete: false }, { status: 'unavailable' },
    { free: -1 }, { free: NaN }, { free: Infinity }, { free: '4096' }, { free: Number.MAX_SAFE_INTEGER + 1 },
  ]) assert.equal(observedRootSpaceChange(sample(), sample({ free: 4096, collectedAt: 200, ...changed })), null);
  assert.equal(observedRootSpaceChange(null, sample()), null);
  assert.equal(observedRootSpaceChange({ rootDisk: { free: 10 } }, { rootDisk: { free: 20 } }), null);
  const old = sample(); const cached = sample(); cached.scannedAt = 99999;
  assert.equal(observedRootSpaceChange(old, cached), null);
});

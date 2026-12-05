#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, link, open, unlink, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { scanDirectory } from './service-host/storage.mjs';
import { collectSnapRevisions, collectDeletedLoops, measureArchives, snapRemovalScript } from './service-host/housekeeping.mjs';
import { captureSource, sameSource, createEvidenceDirectory, saveReport } from './lib/quality-evidence.mjs';

const { values } = parseArgs({ options: { output: { type: 'string' } } });
if (!values.output) throw Error('需要 --output=/outside/new-directory');
const repo = path.resolve(import.meta.dirname, '..');
const source = captureSource(repo), output = createEvidenceDirectory(repo, values.output);
const root = await mkdtemp(path.join(os.tmpdir(), 'composeops-housekeeping-'));
const report = { status: 'running', source, productionDataChanged: false, scope: 'real temporary files and hard links; mocked Snap inventory and sysfs loop entries', checks: {}, startedAt: Date.now() };
const file = path.join(output, 'acceptance.json');
saveReport(file, report);
let handle;
try {
  const start = performance.now(), cache = path.join(root, 'cache');
  await mkdir(cache);
  const target = path.join(cache, 'fixture.deb'), retained = path.join(root, 'installed-package');
  await writeFile(target, Buffer.alloc(8 * 1024 * 1024, 0x63), { mode: 0o600 });
  await link(target, retained);
  const before = await scanDirectory(cache);
  assert.equal(before.hardlinkedBytes, before.bytes);
  assert(before.bytes >= 8 * 1024 * 1024);
  await unlink(target);
  const after = await scanDirectory(cache), kept = await stat(retained);
  assert.equal(after.bytes, 0); assert.equal(kept.nlink, 1); assert(kept.blocks * 512 >= before.bytes);
  report.checks.hardlinkDeletionPreservesRetainedFile = true;
  handle = await open(retained, constants.O_RDONLY);
  await unlink(retained);
  const openDeleted = await handle.stat();
  assert.equal(openDeleted.nlink, 0); assert(openDeleted.blocks > 0);
  const sample = Buffer.alloc(4); await handle.read(sample, 0, sample.length, 0);
  assert.deepEqual([...sample], [0x63, 0x63, 0x63, 0x63]);
  report.checks.deletedFileCanRemainAllocatedWhileOpen = true;
  await handle.close(); handle = null;
  report.checks.temporaryFileReferenceReleased = true;
  assert.equal((await measureArchives(cache)).count, 0);
  const snapRoot = path.join(root, 'snaps'); await mkdir(snapRoot);
  await writeFile(path.join(snapRoot, 'fixture_1.snap'), 'fixture');
  const snapshots = await collectSnapRevisions({ root: snapRoot, run: async () => ({ stdout: '名称 版本 修订版本 追踪 发布者 注记\nfixture 1.0 1 stable local 已禁用\nfixture 2.0 2 stable local -\n' }) });
  assert.equal(snapshots.count, 1); assert.equal(snapshots.complete, true);
  assert.match(snapRemovalScript(snapshots.rows), /fixture 1\nCOMPOSEOPS_SNAP_REVISIONS/);
  assert(!snapRemovalScript(snapshots.rows).includes('fixture 2\n'));
  report.checks.translatedSnapPlanBoundToReviewedRevision = true;
  const sys = path.join(root, 'sys'); await mkdir(path.join(sys, 'loop1/loop'), { recursive: true });
  await writeFile(path.join(sys, 'loop1/loop/backing_file'), '/fixture/deleted.snap (deleted)');
  await writeFile(path.join(sys, 'loop1/size'), '2048');
  const loops = await collectDeletedLoops({ root: sys });
  assert.equal(loops.rows[0].backingFile, '/fixture/deleted.snap'); assert.equal(loops.rows[0].deviceBytes, 1048576);
  report.checks.deletedLoopFixtureVisibleWithoutUnmount = true;
  report.durationMs = Math.round(performance.now() - start);
  report.finalSource = captureSource(repo); report.sourceUnchanged = sameSource(source, report.finalSource);
  assert(report.sourceUnchanged, 'source changed during acceptance');
  report.status = 'checks-passed';
} catch (error) {
  report.status = 'failed'; report.error = error.code || error.name; process.exitCode = 1;
} finally {
  try {
    if (handle) await handle.close();
    await rm(root, { recursive: true, force: true });
    report.fixtureRemoved = true;
    if (report.status === 'checks-passed') report.status = 'passed';
  } catch { report.status = 'failed'; report.fixtureRemoved = false; process.exitCode = 1; }
  report.finishedAt = Date.now(); saveReport(file, report);
}
console.log(JSON.stringify({ status: report.status, checks: report.checks, fixtureRemoved: report.fixtureRemoved, productionDataChanged: false, report: file }));

#!/usr/bin/env node
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { captureSource, sameSource, createEvidenceDirectory, saveReport } from './lib/quality-evidence.mjs';

const { values } = parseArgs({ options: { output: { type: 'string' } } });
if (!values.output) throw Error('需要 --output=/outside/new-directory');
const repo = path.resolve(import.meta.dirname, '..'), output = createEvidenceDirectory(repo, values.output);
const directory = await mkdtemp(path.join(os.tmpdir(), 'composeops-storage-receipt-'));
process.env.DB_PATH = path.join(directory, 'test.db');
delete process.env.DB_ENCRYPTION_KEY; delete process.env.DB_ENCRYPTION_KEY_FILE;
const marker = randomUUID(), name = 'composeops-receipt-' + marker;
const report = { status: 'running', source: captureSource(repo), startedAt: Date.now(), productionDataChanged: false,
  scope: 'one uniquely labelled disposable Docker network; isolated DB; real removal with injected partial post-inventory', checks: {} };
const file = path.join(output, 'acceptance.json'); saveReport(file, report);
let docker, networkId, db;
try {
  ({ default: db } = await import('../backend/src/lib/db.js'));
  const { getDockerForHost } = await import('../backend/src/services/docker-hosts.js');
  const { createStorageManager, storageOverview } = await import('../backend/src/services/storage-center.js');
  docker = getDockerForHost('local');
  const network = await docker.createNetwork({ Name: name, Driver: 'bridge', Labels: { 'composeops.acceptance': marker } });
  networkId = network.id;
  let removed = false, writes = 0;
  const overview = async host => {
    assert.equal(host, 'local');
    const snapshot = await storageOverview(host);
    return removed ? { ...snapshot, warnings: ['isolated incomplete-inventory fixture'] } : snapshot;
  };
  const manager = createStorageManager({ overview, remove: async (kind, id, host) => {
    assert.equal(kind, 'network'); assert.equal(id, networkId); assert.equal(host, 'local');
    const current = await docker.getNetwork(id).inspect();
    assert.equal(current.Name, name); assert.equal(current.Labels['composeops.acceptance'], marker);
    assert.equal(Object.keys(current.Containers || {}).length, 0);
    writes++; await docker.getNetwork(id).remove(); removed = true;
  } });
  const snapshot = await overview('local'), target = snapshot.networks.find(row => row.id === networkId);
  assert(target); assert.equal(target.risk.protected, false);
  const plan = await manager.preview({ hostId: 'local', revision: snapshot.revision, scannedAt: snapshot.scannedAt,
    scanVersion: snapshot.scanVersion, targets: [{ kind: 'network', id: networkId, identity: target.identity }] });
  const request = { requestId: randomUUID(), planId: plan.id, fingerprint: plan.fingerprint, confirm: 'CLEAN_SELECTED_RESOURCES' };
  const result = await manager.execute(request);
  assert.equal(result.status, 'unverified'); assert.equal(result.verified, false); assert.equal(result.observedInventoryComplete, false);
  await assert.rejects(docker.getNetwork(networkId).inspect(), error => error.statusCode === 404);
  report.checks.realRemovalWithPartialInventoryStaysUnverified = true;
  for (const retry of [request, { ...request, requestId: randomUUID() }]) assert.equal((await manager.execute(retry)).requestId, request.requestId);
  assert.equal(writes, 1); report.checks.originalAndNewRequestIdsCannotReplayPlan = true;
  const reconciled = await manager.reconcile({ requestId: request.requestId, confirmation: 'REVIEWED_NO_REPLAY', reason: '隔离验收已用原 Engine 查询精确网络 ID，返回 404，核对删除已发生；不重放。' }, 'isolated-reviewer');
  assert.equal(reconciled.status, 'reconciled_unknown'); assert.equal(reconciled.canReplay, false); assert.equal(reconciled.observedInventoryComplete, false);
  report.checks.manualReviewPreservesUnknownOutcomeAndPartialEvidence = true;
  report.finalSource = captureSource(repo); report.sourceUnchanged = sameSource(report.source, report.finalSource); assert(report.sourceUnchanged);
  report.status = 'checks-passed';
} catch (error) { report.status = 'failed'; report.error = error.code || error.message; process.exitCode = 1; }
finally {
  try {
    if (networkId) {
      const resource = await docker.getNetwork(networkId).inspect().catch(error => { if (error.statusCode === 404) return null; throw error; });
      if (resource) {
        assert.equal(resource.Name, name); assert.equal(resource.Labels['composeops.acceptance'], marker);
        await docker.getNetwork(networkId).remove();
      }
    }
    db?.close(); await rm(directory, { recursive: true, force: true }); report.fixtureRemoved = true;
    if (report.status === 'checks-passed') report.status = 'passed';
  } catch (error) { report.status = 'failed'; report.cleanupError = error.code || error.message; process.exitCode = 1; }
  report.finishedAt = Date.now(); saveReport(file, report);
}
console.log(JSON.stringify({ status: report.status, checks: report.checks, fixtureRemoved: report.fixtureRemoved, evidence: file }));

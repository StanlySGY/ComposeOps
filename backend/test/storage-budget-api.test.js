import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const directory = await mkdtemp(path.join(os.tmpdir(), 'budget-api-'));
process.env.DB_PATH = path.join(directory, 'db.sqlite');
const { buildApp } = await import('../src/app.js');
const { setPassword, issueSession } = await import('../src/lib/auth.js');
const { getDockerForHost } = await import('../src/services/docker-hosts.js');
const { storageBudget, liveStorageReservations } = await import('../src/services/storage-budget.js');
const { reconcileStorageReservation } = await import('../src/services/storage-budget-review.js');
const { mutateCatalog } = await import('../src/services/maintenance-store.js');
const app = await buildApp({ logger: false });
setPassword('fixture-capacity-password');
let cookie;
issueSession({ header: (_, value) => { cookie = value.split(';')[0]; } });
test.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
const create = (id, operation = 'test') => storageBudget.reserve({ id, taskId: id, hostId: 'local', engineId: 'engine', operation,
  sampledRevision: storageBudget.revision(), entries: [{ purpose: 'test', bytes: 1024, sample: {
    machineId: 'a'.repeat(32), fsid: '1234', fsType: 'ef53', path: '/fixture', device: '1', inode: '2',
    collectedAt: Date.now(), complete: true, availableBytes: 10 * 1024 ** 3 } }] });
const input = id => ({ id, hostId: 'local', confirmation: 'WRITERS_STOPPED_NO_REPLAY', reason: '已人工检查原执行器与残留文件，全部写入停止' });
test('administrator API requires authentication, exact confirmation and matching host; review does not claim freed bytes', async t => {
  t.mock.method(getDockerForHost('local'), 'info', async () => ({ ID: 'engine' }));
  create('api'); storageBudget.settle('api', 'unknown');
  assert.equal((await app.inject({ url: '/api/v1/ops/storage/reservations?hostId=local' })).statusCode, 401);
  const read = await app.inject({ url: '/api/v1/ops/storage/reservations?hostId=local', headers: { cookie } });
  assert.equal(read.statusCode, 200); assert.equal(read.json().reservations[0].state, 'unknown');
  const request = payload => app.inject({ method: 'POST', url: '/api/v1/ops/storage/reservations/reconcile', headers: { cookie }, payload });
  assert.equal((await request({ ...input('api'), confirmation: 'yes' })).statusCode, 400);
  assert.equal((await request({ ...input('api'), hostId: 'other' })).statusCode, 404);
  const result = await request(input('api')); assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().state, 'reconciled'); assert.equal(result.json().evidence.measuredReleasedBytes, null);
  assert.equal(result.json().evidence.canReplay, false);
});
test('a stale interrupted task cannot release a detached worker that is still running', async t => {
  create('detached'); storageBudget.settle('detached', 'unknown');
  mutateCatalog(s => s.tasks.push({ id: 'detached', status: 'interrupted', workerId: 'worker' }));
  t.mock.method(getDockerForHost('local'), 'info', async () => ({ ID: 'engine' }));
  t.mock.method(getDockerForHost('local'), 'getContainer', () => ({ inspect: async () => ({
    Config: { Labels: { 'composeops.maintenance': 'detached' } }, State: { Running: true, Status: 'running' },
  }) }));
  await assert.rejects(reconcileStorageReservation(input('detached'), 'admin'), /尚未确认停止/);
  assert.equal(storageBudget.get('detached').state, 'unknown');
});
test('restarted volume helpers must be stopped before manual review can release their reservation', async t => {
  create('volume-worker', 'volume.backup'); storageBudget.settle('volume-worker', 'unknown');
  const docker = getDockerForHost('local');
  t.mock.method(docker, 'info', async () => ({ ID: 'engine' }));
  let state = 'running';
  t.mock.method(docker, 'listContainers', async options => {
    assert.deepEqual(options.filters.label, ['composeops.storage-reservation=volume-worker']);
    return [{ State: state }];
  });
  await assert.rejects(reconcileStorageReservation(input('volume-worker'), 'admin'), /尚未确认停止/);
  state = 'exited';
  assert.equal((await reconcileStorageReservation(input('volume-worker'), 'admin')).state, 'reconciled');
});
test('live tasks and detached maintenance workers cannot be manually released; wrong Engine remains blocked', async t => {
  create('live'); liveStorageReservations.add('live');
  await assert.rejects(reconcileStorageReservation(input('live'), 'admin'), /仍在执行/);
  liveStorageReservations.delete('live');
  mutateCatalog(s => s.tasks.push({ id: 'live', status: 'running' }));
  await assert.rejects(reconcileStorageReservation(input('live'), 'admin'), /仍在执行/);
  mutateCatalog(s => { s.tasks.find(row => row.id === 'live').status = 'interrupted'; });
  t.mock.method(getDockerForHost('local'), 'info', async () => ({ ID: 'other-engine' }));
  await assert.rejects(reconcileStorageReservation(input('live'), 'admin'), /原 Docker Engine/);
  assert.equal(storageBudget.get('live').state, 'held');
});

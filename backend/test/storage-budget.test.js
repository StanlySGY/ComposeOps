import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from '../src/lib/sqlite.js';
import { fork } from 'node:child_process';
import { installStorageBudgetSchema } from '../src/lib/storage-budget-schema.js';

const root = await mkdtemp(path.join(os.tmpdir(), 'storage-budget-'));
process.env.DB_PATH = path.join(root, 'app.db');
const { createStorageBudgetStore, reserveStorageCapacity, withStorageReservation, filesystemBudgetKey, STORAGE_HEADROOM } = await import('../src/services/storage-budget.js');
const { parseCapacityOutput } = await import('../src/services/docker-capacity.js');
test.after(() => rm(root, { recursive: true, force: true }));
const MiB = 1024 ** 2;
const sample = (patch = {}) => ({ machineId: 'a'.repeat(32), fsid: '1234', fsType: 'ef53', device: '123', inode: '7',
  path: '/archive', complete: true, collectedAt: 100000, availableBytes: 1000 * MiB + STORAGE_HEADROOM, ...patch });
const entry = (bytes = 600 * MiB, patch) => ({ sample: sample(patch), purpose: 'fixture', bytes });
const input = (id, entries = [entry()]) => ({ id, hostId: 'local', engineId: 'engine', operation: 'test', taskId: id, entries });
function fixture(t, file = ':memory:') {
  const database = new Database(file); installStorageBudgetSchema(database);
  t.after(() => database.close());
  return { database, store: createStorageBudgetStore(database, { now: () => 100000 }) };
}
test('atomic reservations aggregate bind aliases and different Engine connection aliases on one filesystem', t => {
  const { store } = fixture(t);
  store.reserve({ ...input('first'), sampledRevision: store.revision() });
  assert.throws(() => store.reserve({ ...input('other', [entry(600 * MiB, { path: '/other', inode: '88', device: '555' })]),
    hostId: 'another-connection', engineId: 'another-daemon', sampledRevision: store.revision() }), { code: 'STORAGE_CAPACITY_INSUFFICIENT' });
  store.reserve({ ...input('exact', [entry(400 * MiB)]), sampledRevision: store.revision() });
  assert.equal(store.list('local').reservations.length, 2);
});
test('multiple targets on one disk sum their demands atomically; shortage inserts nothing', t => {
  const { store } = fixture(t);
  assert.throws(() => store.reserve({ ...input('too-big', [entry(), entry()]), sampledRevision: store.revision() }), /容量不足/);
  assert.equal(store.list('local').reservations.length, 0);
  store.reserve({ ...input('separate', [entry(), entry(600 * MiB, { fsid: '5678' })]), sampledRevision: store.revision() });
});
test('strict sample and byte validation rejects stale, partial, unsupported and overflowing evidence', t => {
  const { store } = fixture(t);
  for (const patch of [{ complete: false }, { collectedAt: 1 }, { collectedAt: 100001 }, { availableBytes: -1 },
    { availableBytes: Number.MAX_SAFE_INTEGER + 1 }, { fsType: '794c7630' }, { fsid: '0' }, { machineId: '' }, { device: '' }]) {
    assert.throws(() => store.reserve({ ...input('bad', [entry(1, patch)]), sampledRevision: store.revision() }));
  }
  for (const bytes of [0, -1, NaN, Infinity, 1.5, '123', Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => store.reserve({ ...input('bad', [entry(bytes)]), sampledRevision: store.revision() }));
  assert.equal(store.list('local').reservations.length, 0);
});
test('a sample taken before another reservation is released must be resampled', async t => {
  const { store } = fixture(t);
  store.reserve({ ...input('first'), sampledRevision: store.revision() });
  let samples = 0;
  const result = await reserveStorageCapacity(input('next'), async () => {
    samples++;
    if (samples === 1) store.settle('first', 'released', { reason: 'completed' });
    return [entry(300 * MiB, { availableBytes: samples === 1 ? 2000 * MiB : 400 * MiB + STORAGE_HEADROOM })];
  }, store);
  assert.equal(samples, 2); assert.equal(result.entries[0].sample.availableBytes, 400 * MiB + STORAGE_HEADROOM);
});
test('interleaved acquisitions cannot independently spend the same free bytes', async t => {
  const { store } = fixture(t);
  const results = await Promise.allSettled(['a', 'b'].map(id => reserveStorageCapacity(input(id), async () => {
    await new Promise(resolve => setImmediate(resolve)); return [entry()];
  }, store)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'STORAGE_CAPACITY_INSUFFICIENT');
});
test('durable unknown reservations survive reopening and are never released by elapsed time or repeated failure', t => {
  const file = path.join(root, 'restart.db');
  const first = fixture(t, file), second = fixture(t, file);
  first.store.reserve({ ...input('old'), sampledRevision: first.store.revision() });
  const restarted = createStorageBudgetStore(second.database, { now: () => 100000, ownerId: 'another-process' });
  assert.equal(restarted.get('old').state, 'unknown');
  assert.equal(restarted.list('local').reservations[0].state, 'unknown');
  second.store.settle('old', 'unknown', { reason: 'interrupted' });
  assert.equal(second.store.get('old').state, 'unknown');
  assert.throws(() => second.store.reserve({ ...input('new'), sampledRevision: second.store.revision() }), /容量不足/);
  second.store.settle('old', 'reconciled', { actor: 'admin', reason: 'reviewed', measuredReleasedBytes: null });
  second.store.settle('old', 'unknown');
  assert.equal(second.store.get('old').state, 'reconciled');
  assert.equal(second.store.get('old').evidence.measuredReleasedBytes, null);
  assert.throws(() => second.store.reserve({ ...input('old'), sampledRevision: second.store.revision() }), /禁止重复派发/);
});
test('independent processes cannot double-spend one filesystem reservation', async t => {
  const { database } = fixture(t, path.join(root, 'parallel.db'));
  database.pragma('journal_mode=WAL');
  const { writeFile } = await import('node:fs/promises');
  const worker = path.join(root, 'reserve-worker.mjs');
  await writeFile(worker, `import Database from ${JSON.stringify(new URL('../src/lib/sqlite.js', import.meta.url).href)};
    import { createStorageBudgetStore } from ${JSON.stringify(new URL('../src/services/storage-budget.js', import.meta.url).href)};
    const db = new Database(process.argv[2]); db.pragma('busy_timeout=5000');
    const store = createStorageBudgetStore(db, { now: () => 100000 });
    const revision = store.revision(); process.send({ ready: true });
    process.once('message', () => {
      try { store.reserve({ ...JSON.parse(process.argv[3]), sampledRevision: revision }); process.send({ ok: true }); }
      catch (error) { process.send({ ok: false, code: error.code }); }
      finally { db.close(); process.disconnect(); }
    });`);
  const children = ['process-a', 'process-b'].map(id => fork(worker, [path.join(root, 'parallel.db'), JSON.stringify(input(id))], {
    env: { ...process.env, DB_PATH: path.join(root, id + '.db') }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }));
  const exits = children.map(child => new Promise(resolve => child.once('exit', resolve)));
  t.after(() => children.forEach(child => { if (child.exitCode === null) child.kill(); }));
  await Promise.all(children.map(child => new Promise((resolve, reject) => {
    child.once('message', resolve); child.once('error', reject); child.once('exit', () => reject(new Error('worker exited before ready')));
  })));
  const pending = children.map(child => new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); }));
  children.forEach(child => child.send('reserve'));
  const results = await Promise.all(pending);
  await Promise.all(exits);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(database.prepare('SELECT count(*) AS n FROM storage_reservations').get().n, 1);
});
test('lifecycle keeps started failures, unknown exits and persistence failures; no automatic retry', async t => {
  const { store, database } = fixture(t);
  await assert.rejects(withStorageReservation(input('preflight'), async () => [entry()], async () => { throw new Error('scope changed'); }, store), /scope changed/);
  assert.equal(store.get('preflight').state, 'released');
  await assert.rejects(withStorageReservation(input('failed'), async () => [entry()], async (_, started) => { started(); throw new Error('lost connection'); }, store), /lost connection/);
  assert.equal(store.get('failed').state, 'unknown');
  store.settle('failed', 'reconciled');
  await withStorageReservation(input('null-exit'), async () => [entry()], async (_, started) => { started(); return { exitCode: null }; }, store);
  assert.equal(store.get('null-exit').state, 'unknown');
  store.settle('null-exit', 'reconciled');
  database.exec("CREATE TRIGGER fail_reservation BEFORE INSERT ON storage_reservations BEGIN SELECT RAISE(FAIL, 'disk persistence failed'); END");
  let calls = 0;
  await assert.rejects(withStorageReservation(input('cannot-save'), async () => [entry()], async () => { calls++; }, store), /persistence failed/);
  assert.equal(calls, 0);
});
test('probe parsing keeps zero availability, rejects truncated and corrupt output, groups mount aliases', () => {
  const targets = [{ source: '/backup', purpose: 'archive', bytes: 123 }];
  const raw = 'a'.repeat(32) + '\n1234 ef53 4096 0 123 7 100\n';
  const [parsed] = parseCapacityOutput(raw, targets);
  assert.equal(parsed.sample.availableBytes, 0); assert.equal(parsed.measuredBytes, 100);
  assert.equal(filesystemBudgetKey(parsed.sample), filesystemBudgetKey({ ...parsed.sample, path: '/alias', inode: '8' }));
  for (const output of ['', raw + 'extra', raw.replace('4096', 'NaN'), raw.replace('ef53', '0'), raw.replace(' 0 ', ' 9999999999999999999 ')])
    assert.throws(() => parseCapacityOutput(output, targets));
});

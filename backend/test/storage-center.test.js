import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
const dir = await mkdtemp(path.join(tmpdir(), "storage-center-"));
process.env.DB_PATH = path.join(dir, "test.db");
const { createStorageManager, storageRisk, resourceIdentity, storageScanVersion, storageHistory } =
  await import("../src/services/storage-center.js");
const { scanDirectory } =
  await import("../../scripts/service-host/storage.mjs");
test.after(() => rm(dir, { recursive: true, force: true }));
function fixture() {
  const saved = new Map(),
    images = [
      { id: "sha256:a", size: 30, tags: ["app:old"], created: 1, inUse: false },
    ],
    volumes = [{ name: "data", size: 20, createdAt: 1, refCount: 0 }],
    networks = [];
  for (const [kind, rows] of [
    ["image", images],
    ["volume", volumes],
  ])
    for (const row of rows) {
      row.identity = resourceIdentity(kind, row);
      row.risk = storageRisk(kind, row);
    }
  let engineId = "engine-one", scannedAt, postInventory;
  let writes = 0,
    fail = false;
  const snapshot = () =>
    structuredClone({
      hostId: "fixture",
      revision: "connection-1",
      engineId, scannedAt,
      images,
      volumes,
      networks,
      disks: { status: "unavailable" },
      ...(writes > 0 ? postInventory : {}),
    });
  const manager = createStorageManager({
    overview: async () => snapshot(),
    read: (k) => saved.get(k) || null,
    save: (k, v) => saved.set(k, structuredClone(v)),
    audit: () => {},
    remove: async (kind, id) => {
      writes++;
      if (fail) throw Error("connection lost");
      const rows = kind === "image" ? images : volumes;
      rows.splice(
        rows.findIndex((r) => (r.id || r.name) === id),
        1,
      );
    },
  });
  return {
    manager,
    saved,
    images,
    volumes,
    snapshot,
    afterScan: (value) => { postInventory = value; },
    writes: () => writes,
    switchEngine: () => { engineId = "engine-two"; },
    timestamp: () => { scannedAt = Date.now(); },
    fail: () => {
      fail = true;
    },
  };
}
const preview = (f, kind = "image") =>
  f.manager.preview({
    hostId: "fixture",
    revision: "connection-1",
    scanVersion: storageScanVersion(f.snapshot()),
    targets: [
      {
        kind,
        id: kind === "image" ? "sha256:a" : "data",
        identity: (kind === "image" ? f.images : f.volumes)[0].identity,
      },
    ],
  });
const input = (plan) => ({
  planId: plan.id,
  fingerprint: plan.fingerprint,
  requestId: randomUUID(),
  confirm: "CLEAN_SELECTED_RESOURCES",
});
test("cleanup binds immutable target identity and verifies deletion without inventing reclaimed bytes", async () => {
  const f = fixture(),
    plan = await preview(f),
    request = input(plan);
  const result = await f.manager.execute(request);
  assert.equal(result.status, "succeeded");
  assert.equal(result.observedFreedBytes, null);
  assert.equal(result.verified, true);
  assert.equal(plan.estimatedBytes, null);
  await f.manager.execute(request);
  await f.manager.execute({ ...request, requestId: randomUUID() });
  assert.equal(f.writes(), 1);
});
test("volumes are always high risk and protected application/database volumes never become recommendations", () => {
  for (const name of [
    "composeops_opsdash-data",
    "postgres-data",
    "backup-history",
  ])
    assert.equal(storageRisk("volume", { name }).protected, true);
  assert.equal(storageRisk("volume", { name: "unused" }).level, "high");
  assert.equal(storageRisk("volume", { name: "unused" }).automatic, false);
});

test('partial post-cleanup inventory never proves absence or permits automatic replay', async () => {
  for (const partial of [
    { warnings: ['private-volume-plugin-detail'] },
    { sources: [{ kind: 'docker', status: 'partial', complete: false }] },
    { images: undefined },
  ]) {
    const f = fixture(); f.afterScan(partial);
    const plan = await preview(f), request = input(plan);
    const result = await f.manager.execute(request);
    assert.equal(result.status, 'unverified'); assert.equal(result.verified, false);
    assert.equal(result.observedInventoryComplete, false); assert.match(result.verificationNote, /清单不完整/);
    assert(!JSON.stringify(result).includes('private-volume-plugin-detail'));
    assert.equal(f.saved.get('uncertain.fixture'), request.requestId);
    assert.equal((await f.manager.execute(request)).requestId, request.requestId);
    assert.equal((await f.manager.execute({ ...request, requestId: randomUUID() })).requestId, request.requestId);
    assert.equal(f.writes(), 1);
  }
});

test('host filesystem permission gaps do not invalidate complete Docker removal evidence', async () => {
  const f = fixture(); f.afterScan({ sources: [{ kind: 'host', status: 'partial', complete: false }, { kind: 'docker', status: 'ready', complete: true }] });
  const result = await f.manager.execute(input(await preview(f)));
  assert.equal(result.status, 'succeeded'); assert.equal(result.verified, true);
  assert.equal(result.observedInventoryComplete, true); assert.equal(result.observedFreedBytes, null);
});
test("requires strong per-volume confirmation; stopped container references block deletion", async () => {
  const f = fixture(),
    plan = await preview(f, "volume");
  await assert.rejects(f.manager.execute(input(plan)), /逐项/);
  f.volumes[0].refCount = 1;
  await assert.rejects(
    f.manager.execute({ ...input(plan), volumeConfirmation: "data" }),
    /引用/,
  );
  assert.equal(f.writes(), 0);
});
test("expired/recreated targets and changed connection cannot be deleted using an earlier preview", async () => {
  const f = fixture(),
    plan = await preview(f);
  f.images[0].identity = "changed";
  await assert.rejects(f.manager.execute(input(plan)), /身份/);
  assert.equal(f.writes(), 0);
});
test("unknown deletion outcome is persistent, is never replayed and blocks new plans", async () => {
  const f = fixture(),
    plan = await preview(f);
  f.fail();
  const request = input(plan),
    r = await f.manager.execute(request);
  assert.equal(r.status, "outcome_unknown");
  assert.equal(f.writes(), 1);
  await f.manager.execute(request);
  assert.equal(f.writes(), 1);
  const newPlan = await preview(f);
  await assert.rejects(f.manager.execute(input(newPlan)), /未确认/);
});
test("failed persistence prevents all destructive calls", async () => {
  const f = fixture(),
    plan = await preview(f);
  const manager = createStorageManager({
    overview: async () => f.snapshot(),
    read: (k) => f.saved.get(k),
    save: () => {
      throw Error("disk full");
    },
    remove: () => {
      throw Error("must not execute");
    },
  });
  await assert.rejects(manager.execute(input(plan)), /disk full/);
  assert.equal(f.writes(), 0);
});
test("bounded directory scan ignores symlinks and reports truncation", async () => {
  const root = path.join(dir, "scan"),
    outside = path.join(dir, "outside");
  await mkdir(root);
  await writeFile(outside, "secret".repeat(4000));
  for (let i = 0; i < 8; i++)
    await writeFile(path.join(root, "file-" + i), "x");
  await symlink(outside, path.join(root, "link"));
  const full = await scanDirectory(root);
  assert.equal(
    full.largest.some((x) => x.path.endsWith("link")),
    false,
  );
  assert.equal(full.entries, 9);
  const small = await scanDirectory(root, { maxEntries: 2 });
  assert.equal(small.truncated, true);
  assert.equal(small.readOnly, true);
});

test("bounded directory scan attributes allocated bytes to safe top-level directories", async () => {
  const root = path.join(dir, "breakdown");
  await mkdir(path.join(root, "alpha", "nested"), { recursive: true });
  await mkdir(path.join(root, "beta"), { recursive: true });
  await writeFile(path.join(root, "root-file"), Buffer.alloc(4096));
  await writeFile(path.join(root, "alpha", "one"), Buffer.alloc(4096));
  await writeFile(path.join(root, "alpha", "nested", "two"), Buffer.alloc(8192));
  await writeFile(path.join(root, "beta", "three"), Buffer.alloc(16384));
  for (let i = 0; i < 22; i++) {
    await mkdir(path.join(root, `extra-${i}`));
    await writeFile(path.join(root, `extra-${i}`, "data"), Buffer.alloc(4096));
  }
  const result = await scanDirectory(root);
  const rows = Object.fromEntries(result.topDirectories.map(row => [row.name, row]));
  assert.equal(result.complete, true);
  assert.equal(rows.alpha.files, 2);
  assert.equal(rows.beta.files, 1);
  assert.ok(rows.beta.bytes > rows.alpha.bytes);
  assert.equal(rows["."].files, 1);
  assert.equal(result.topDirectories.length, 20);
  assert.ok(result.topDirectoriesOmittedBytes > 0);
  assert.equal(result.topDirectories.reduce((sum, row) => sum + row.bytes, 0) + result.topDirectoriesOmittedBytes, result.bytes);
});

test("manual reconciliation preserves unknown outcome and never replays removal", async () => {
  const f = fixture(),
    plan = await preview(f),
    request = input(plan);
  f.fail();
  await f.manager.execute(request);
  await assert.rejects(
    f.manager.reconcile({
      requestId: request.requestId,
      confirmation: "REVIEWED_NO_REPLAY",
      reason: "short",
    }),
    /说明/,
  );
  const r = await f.manager.reconcile(
    {
      requestId: request.requestId,
      confirmation: "REVIEWED_NO_REPLAY",
      reason: "Reviewed resource identity and Docker status",
    },
    "reviewer",
  );
  assert.equal(r.status, "reconciled_unknown");
  assert.equal(r.canReplay, false);
  assert.equal(r.observedRemaining.length, 1);
  assert.equal(f.writes(), 1);
  assert.equal(f.saved.get("uncertain.fixture"), null);
});
test("expired preview and reused request identifier fail before any write", async () => {
  const f = fixture(),
    plan = await preview(f);
  f.saved.set("plan." + plan.id, { ...plan, expiresAt: 1 });
  await assert.rejects(f.manager.execute(input(plan)), /过期/);
  assert.equal(f.writes(), 0);
});
test("node cleanup lock rejects interleaved plans while a native deletion is pending", async () => {
  const f = fixture(),
    plan = await preview(f);
  let release, entered;
  const gate = new Promise((r) => (release = r)),
    ready = new Promise((r) => (entered = r));
  const manager = createStorageManager({
    overview: async () => f.snapshot(),
    read: (k) => f.saved.get(k),
    save: (k, v) => f.saved.set(k, structuredClone(v)),
    audit: () => {},
    remove: async () => {
      entered();
      await gate;
      f.images.length = 0;
    },
  });
  const first = manager.execute(input(plan));
  await ready;
  const next = await preview(f);
  await assert.rejects(manager.execute(input(next)), /未确认|进行中/);
  release();
  assert.equal((await first).status, "succeeded");
});

test("rollback image tags remain protected even without container references",()=>{assert.equal(storageRisk("image",{tags:["composeops:rollback-before-release"],inUse:false}).protected,true);});

test('volume confirmation accepts line order and surrounding whitespace but rejects missing or extra names', async () => {
  const f = fixture(), extra = {name:'second-data',size:1,createdAt:2,refCount:0};
  extra.identity=resourceIdentity('volume',extra);extra.risk=storageRisk('volume',extra);f.volumes.push(extra);
  const plan=await f.manager.preview({hostId:'fixture',revision:'connection-1',scanVersion:storageScanVersion(f.snapshot()),targets:f.volumes.map(v=>({kind:'volume',id:v.name,identity:v.identity}))});
  await assert.rejects(f.manager.execute({...input(plan),volumeConfirmation:'data'}),/逐项/);
  await assert.rejects(f.manager.execute({...input(plan),volumeConfirmation:'second-data\ndata\nextra'}),/逐项/);
  assert.equal(f.writes(),0);
  assert.equal((await f.manager.execute({...input(plan),volumeConfirmation:' second-data \r\n data\n'})).status,'succeeded');
  assert.equal(f.writes(),2);
});

test('scan version refuses changed ownership before preview and execute', async () => {
  const f=fixture(), scan=storageScanVersion(f.snapshot());
  f.images[0].associations=[{containerId:'new-owner'}];
  await assert.rejects(f.manager.preview({hostId:'fixture',revision:'connection-1',scanVersion:scan,targets:[{kind:'image',id:'sha256:a',identity:f.images[0].identity}]}), /扫描/);
  const plan=await preview(f); f.images[0].associations=[];
  await assert.rejects(f.manager.execute(input(plan)),/引用/);assert.equal(f.writes(),0);
});
test('partial cleanup records completed and uncertain targets without retrying', async () => {
  const f=fixture(); const second={...f.images[0],id:'sha256:b'};second.identity=resourceIdentity('image',second);f.images.push(second);
  const plan=await f.manager.preview({hostId:'fixture',revision:'connection-1',scanVersion:storageScanVersion(f.snapshot()),targets:f.images.map(r=>({kind:'image',id:r.id,identity:r.identity}))});
  let calls=0;
  const manager=createStorageManager({overview:async()=>f.snapshot(),read:k=>f.saved.get(k),save:(k,v)=>f.saved.set(k,structuredClone(v)),audit:()=>{},remove:async()=>{if(++calls===1) f.images.shift();else throw Error('unknown native result');}});
  const req=input(plan), result=await manager.execute(req);
  assert.equal(result.status,'outcome_unknown');assert.equal(result.partial,true);assert.equal(result.progress.completed,1);assert.equal(result.results[0].id,'sha256:a');assert.equal(result.remaining[0].dispatched,true);
  await manager.execute(req);assert.equal(calls,2);
});
test('mount parser distinguishes disk mounts, escaped paths and temporary filesystems', async()=>{
 const {parseStorageMounts}=await import('../../scripts/service-host/storage.mjs');
 const rows=parseStorageMounts('1 0 8:1 / / rw - ext4 /dev/sda1 rw\n2 1 0:2 / /proc rw - proc proc rw\n3 1 8:2 / /media/My\\040Disk ro - ext4 /dev/sdb1 ro\n4 1 0:3 / /run rw - tmpfs tmpfs rw');
 assert.equal(rows.length,3);assert.equal(rows[1].mountpoint,'/media/My Disk');assert.equal(rows[1].readOnly,true);assert.equal(rows[2].volatile,true);
});

test('cleanup rejects an Engine replacement at the same configured endpoint', async () => {
 const f=fixture(),plan=await preview(f);f.switchEngine();
 await assert.rejects(f.manager.execute(input(plan)),/引用已变化/);assert.equal(f.writes(),0);
});
test('stale inventory timestamps require another scan before preview',async()=>{
 const f=fixture();f.timestamp();
 await assert.rejects(f.manager.preview({hostId:'fixture',revision:'connection-1',scanVersion:storageScanVersion(f.snapshot()),scannedAt:Date.now()-301000,targets:[{kind:'image',id:f.images[0].id,identity:f.images[0].identity}]}),/过期/);
 assert.equal(f.writes(),0);
});

test('a replacement Engine cannot verify a deletion or clear the original uncertainty', async () => {
  const f = fixture();
  const plan = await preview(f);
  const request = input(plan);
  const manager = createStorageManager({
    overview: async () => f.snapshot(),
    read: key => f.saved.get(key),
    save: (key, value) => f.saved.set(key, structuredClone(value)),
    audit: () => {},
    remove: () => { f.images.length = 0; f.switchEngine(); },
  });
  const result = await manager.execute(request);
  assert.equal(result.status, 'outcome_unknown');
  assert.equal(result.engineId, 'engine-one');
  const review = { requestId: request.requestId, confirmation: 'REVIEWED_NO_REPLAY', reason: '核对原节点及其镜像清单' };
  await assert.rejects(manager.reconcile(review), /原引擎/);
  delete f.saved.get('run.' + request.requestId).engineId; // Legacy receipts use their original plan.
  await assert.rejects(manager.reconcile(review), /原引擎/);
  assert.equal(f.saved.get('uncertain.fixture'), request.requestId);
});

test('overlapping manual reviews keep the first recorded reviewer and evidence', async () => {
  const f = fixture();
  const request = input(await preview(f));
  f.fail();
  await f.manager.execute(request);
  delete f.saved.get('run.' + request.requestId).engineId;
  const review = { requestId: request.requestId, confirmation: 'REVIEWED_NO_REPLAY', reason: '已核对原节点和清理记录' };
  const [first, second] = await Promise.all([f.manager.reconcile(review, 'first'), f.manager.reconcile(review, 'second')]);
  assert.equal(first.reconciledBy, 'first');
  assert.deepEqual(second, first);
  assert.deepEqual(f.saved.get('run.' + request.requestId), first);
  assert.equal(f.writes(), 1);
});

test('a storage write failure rolls back the claim, receipt and host marker before dispatch', async () => {
  const { default: db, getSetting } = await import('../src/lib/db.js');
  const f = fixture();
  let writes = 0;
  f.manager = createStorageManager({
    overview: async () => f.snapshot(),
    remove: () => { writes++; f.images.length = 0; },
    audit: () => {},
  });
  const plan = await preview(f);
  const request = input(plan);
  db.exec(`CREATE TEMP TRIGGER reject_storage_marker BEFORE INSERT ON settings
    WHEN NEW.key = 'storage-center.uncertain.fixture'
    BEGIN SELECT RAISE(ABORT, 'marker write failed'); END;`);
  try {
    await assert.rejects(f.manager.execute(request), /marker write failed/);
    assert.equal(writes, 0);
    assert.equal(getSetting('storage-center.claim.' + plan.id), null);
    assert.equal(getSetting('storage-center.run.' + request.requestId), null);
  } finally {
    db.exec('DROP TRIGGER reject_storage_marker');
  }
  assert.equal((await f.manager.execute(request)).status, 'succeeded');
  assert.equal(writes, 1);
});

test('two nodes racing for one request ID dispatch only the operation that won the claim', async () => {
  const f = fixture();
  const writes = [];
  const waiting = Promise.withResolvers();
  const release = Promise.withResolvers();
  let block = false;
  const manager = createStorageManager({
    overview: async hostId => {
      if (hostId === 'other' && block) { waiting.resolve(); await release.promise; }
      const snapshot = { ...f.snapshot(), hostId };
      if (writes.includes(hostId)) snapshot.images = [];
      return snapshot;
    },
    read: key => f.saved.get(key),
    save: (key, value) => f.saved.set(key, structuredClone(value)),
    remove: (_kind, _id, hostId) => { writes.push(hostId); },
    audit: () => {},
  });
  const localPlan = await preview(f);
  const otherPlan = await manager.preview({
    hostId: 'other', revision: localPlan.revision,
    scanVersion: storageScanVersion({ ...f.snapshot(), hostId: 'other' }),
    targets: localPlan.targets,
  });
  const localRequest = input(localPlan);
  block = true;
  const second = manager.execute({ ...input(otherPlan), requestId: localRequest.requestId });
  await waiting.promise;
  try {
    assert.equal((await manager.execute(localRequest)).status, 'succeeded');
  } finally { release.resolve(); }
  await assert.rejects(second, /标识参数冲突/);
  assert.deepEqual(writes, ['fixture']);
  assert.equal(f.saved.get('run.' + localRequest.requestId).hostId, 'fixture');
  assert.equal(f.saved.has('claim.' + otherPlan.id), false);
});

test('storage history and backup windows apply per host, including legacy local backups', async () => {
  const { default: db, setSetting, addVolumeBackup, listHostVolumeBackups } = await import('../src/lib/db.js');
  db.transaction(() => {
    for (let i = 0; i <= 501; i++) {
      const hostId = i === 0 ? 'quiet' : 'busy';
      const backup = { host: i === 0 ? '' : hostId, projectId: 'app', projectName: 'app', volume: 'data', file: 'archive-' + i };
      addVolumeBackup(backup);
      if (i < 111) setSetting('storage-center.run.history-' + i, JSON.stringify({ hostId, order: i }));
    }
  })();
  assert.deepEqual(storageHistory('quiet'), [{ hostId: 'quiet', order: 0 }]);
  assert.equal(storageHistory('busy').length, 100);
  assert.equal(storageHistory().length, 100);
  assert.equal(listHostVolumeBackups('local')[0].file, 'archive-0');
  assert.equal(listHostVolumeBackups('busy').length, 500);
});

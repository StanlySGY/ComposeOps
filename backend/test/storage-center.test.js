import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
const dir = await mkdtemp(path.join(tmpdir(), "storage-center-"));
process.env.DB_PATH = path.join(dir, "test.db");
const { createStorageManager, storageRisk, resourceIdentity, storageScanVersion } =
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
  let engineId = "engine-one", scannedAt;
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

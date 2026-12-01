import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
const dir = await mkdtemp(path.join(tmpdir(), "storage-center-"));
process.env.DB_PATH = path.join(dir, "test.db");
const { createStorageManager, storageRisk, resourceIdentity } =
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
  let writes = 0,
    fail = false;
  const snapshot = () =>
    structuredClone({
      hostId: "fixture",
      revision: "connection-1",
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
    fail: () => {
      fail = true;
    },
  };
}
const preview = (f, kind = "image") =>
  f.manager.preview({
    hostId: "fixture",
    revision: "connection-1",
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
  const plan=await f.manager.preview({hostId:'fixture',revision:'connection-1',targets:f.volumes.map(v=>({kind:'volume',id:v.name,identity:v.identity}))});
  await assert.rejects(f.manager.execute({...input(plan),volumeConfirmation:'data'}),/逐项/);
  await assert.rejects(f.manager.execute({...input(plan),volumeConfirmation:'second-data\ndata\nextra'}),/逐项/);
  assert.equal(f.writes(),0);
  assert.equal((await f.manager.execute({...input(plan),volumeConfirmation:' second-data \r\n data\n'})).status,'succeeded');
  assert.equal(f.writes(),2);
});

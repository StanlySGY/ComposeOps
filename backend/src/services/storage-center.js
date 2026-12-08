import { createHash, randomUUID } from "node:crypto";
import { observedRootSpaceChange } from '../lib/storage-space-measurement.js';
import db, {
  getSetting,
  setSetting,
  listHostVolumeBackups,
  addOperation,
} from "../lib/db.js";
import {
  getHost,
  getDockerForHost,
  hostConnectionRevision,
  withDockerHostScope,
} from "./docker-hosts.js";
import {
  listDockerResources,
  removeDockerResource,
  normalizeImage,
  normalizeVolumes,
  normalizeNetwork,
} from "./docker-resources.js";
import { getSystemStorageDf } from "./docker-storage.js";
import { readDockerDiskUsage, diskUsageFailure } from "./docker-disk-usage.js";
import { infrastructureStorage } from "./infrastructure.js";
import { hostRequest } from "./service-platform/host-client.js";
import { collectContainerLogPolicies } from './container-log-policy.js';
import { storageBudget } from './storage-budget.js';
const fail = (message, statusCode = 400) =>
  Object.assign(new Error(message), { statusCode });
const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const prefix = "storage-center.";
const locks = new Set();
// An omitted resource is evidence of absence only when the Docker inventory is
// complete. Host filesystem/permission failures do not affect this inventory.
function completeCleanupInventory(snapshot) {
  return ['images', 'volumes', 'networks'].every(key => Array.isArray(snapshot[key])) && !snapshot.warnings?.length &&
    (snapshot.sources || []).filter(source => source.kind === 'docker').every(source => source.complete === true);
}
export function resourceIdentity(kind, resource) {
  return hash({
    kind,
    id: resource.id || resource.name,
    created: resource.created || resource.createdAt,
    driver: resource.driver,
    mountpoint: resource.mountpoint,
    tags: [...(resource.tags || [])].sort(),
  });
}
export function storageRisk(kind, resource) {
  const name = resource.name || resource.id || "";
  if (kind === "volume")
    return {
      level: "high",
      automatic: false,
      protected:
        /opsdash|composeops.*data|database|postgres|mysql|mariadb|backup/i.test(
          name,
        ),
      reason: "数据卷可能保存数据库或应用持久数据；未引用不代表可以删除。",
    };
  if (kind === "image")
    return {
      level: resource.dangling ? "safe" : "confirm",
      automatic: false,
      protected: resource.inUse || resource.tags?.length > 1 || (resource.tags || []).some(tag => /rollback|backup/i.test(tag)),
      reason: (resource.tags || []).some(tag => /rollback|backup/i.test(tag))
        ? "包含回滚或备份标签，保留用于恢复。"
        : resource.tags?.length > 1
        ? "镜像拥有多个标签，请在镜像页逐项核对。"
        : resource.inUse
        ? "仍被容器引用，包括停止的容器。"
        : "删除后再次使用需要重新拉取；共享层释放量可能低于镜像大小。",
    };
  if (kind === "network")
    return {
      level: "confirm",
      automatic: false,
      protected: !resource.unused,
      reason: "仅允许删除无容器引用且非 Docker 内置的网络。",
    };
  throw fail("不支持清理此类数据");
}
export function storageScanVersion(snapshot) {
  const rows = ['images','volumes','networks'].flatMap(kind => (snapshot[kind] || []).map(row => ({
    kind, id: row.id || row.name, identity:row.identity, refs:row.refCount ?? row.attached ?? row.inUse,
    owners:(row.associations || []).map(owner=>owner.containerId).sort(), protected:row.risk?.protected,
  }))).sort((a,b)=>(a.kind+a.id).localeCompare(b.kind+b.id));
  return hash({hostId:snapshot.hostId,revision:snapshot.revision,engineId:snapshot.engineId,rows});
}
function backupEvidence(kind, id, backups = []) {
  const matches = kind === 'volume' ? backups.filter(b=>b.volume === id) : [];
  return { status:matches.length ? 'recorded_unverified' : 'unknown', count:matches.length, latestAt:matches.map(b=>b.createdAt).sort().at(-1) || null, restorableVerified:false };
}
function refs(container) {
  const labels = container.Labels || {};
  return {
    containerId: container.Id,
    name: (container.Names?.[0] || "").replace(/^\//, ""),
    state: container.State,
    projectName: labels["com.docker.compose.project"] || "",
    service: labels["com.docker.compose.service"] || "",
    workingDir: labels["com.docker.compose.project.working_dir"] || "",
  };
}
export async function storageOverview(hostId = "local") {
  if (!getHost(hostId)) throw fail("节点不存在", 404);
  const revision = hostConnectionRevision(hostId),
    docker = getDockerForHost(hostId);
  const containersRequest = docker.listContainers({
    all: true,
    abortSignal: AbortSignal.timeout(10000),
  });
  const [inventory, containers, native, engine] = await Promise.all([
    withDockerHostScope(hostId, () =>
      listDockerResources({ containers: containersRequest }),
    ),
    containersRequest,
    hostId === "local"
      ? hostRequest("/storage/capacity").catch(() => ({
          status: "unavailable",
          reason: "宿主存储分析尚未接入；Docker 与已有宿主指标仍可使用。",
        }))
      : { status: "unsupported", reason: "远程宿主目录分析尚未接入。" },
    docker.info({abortSignal: AbortSignal.timeout(10000)}),
  ]);
  if (revision !== hostConnectionRevision(hostId))
    throw fail("节点连接已变化，请重新扫描", 409);
  const decorate = (kind, row, associations) => ({
    ...row,
    kind,
    identity: resourceIdentity(kind, row),
    risk: storageRisk(kind, row),
    associations,
  });
  const images = inventory.images.map((row) =>
    decorate(
      "image",
      row,
      containers.filter((c) => c.ImageID === row.id).map(refs),
    ),
  );
  const volumes = inventory.volumes.map((row) =>
    decorate(
      "volume",
      row,
      containers
        .filter((c) =>
          c.Mounts?.some((m) => m.Type === "volume" && m.Name === row.name),
        )
        .map(refs),
    ),
  );
  const networks = inventory.networks.map((row) =>
    decorate(
      "network",
      row,
      containers
        .filter((c) =>
          Object.values(c.NetworkSettings?.Networks || {}).some(
            (n) => n.NetworkID === row.id,
          ),
        )
        .map(refs),
    ),
  );
  const paths = new Map();
  for (const c of containers)
    for (const m of c.Mounts || []) {
      const key = `${m.Type}:${m.Name || m.Source}`;
      if (!paths.has(key))
        paths.set(key, {
          type: m.Type,
          name: m.Name || "",
          path: m.Source,
          bytes: null,
          protected: true,
          associations: [],
        });
      paths.get(key).associations.push({
        ...refs(c),
        target: m.Destination,
        readOnly: !m.RW,
      });
    }
  const backups = listHostVolumeBackups(hostId)
    .map((b) => ({
      id: b.id,
      projectId: b.projectId,
      projectName: b.projectName,
      volume: b.volume,
      bytes: b.bytes,
      createdAt: b.createdAt,
      protected: true,
    }));
  const recommendations = [...images, ...networks, ...volumes]
    .filter(
      (row) =>
        row.kind !== 'volume' && !(
          row.inUse ||
          row.refCount > 0 ||
          row.attached > 0 ||
          row.risk.protected
        ),
    )
    .map((row) => ({
      kind: row.kind,
      id: row.id || row.name,
      identity: row.identity,
      name: row.tags?.join(", ") || row.name || row.id,
      resourceBytes: row.size ?? null,
      estimatedBytes: null,
      reclaimableState: "unknown",
      risk: row.risk,
      associations: row.associations,
    }));
  const snapshot = {
    capacityBudget: storageBudget.list(hostId),
    hostId,
    hostName: getHost(hostId).name,
    engineId: engine.ID,
    revision,
    scannedAt: Date.now(),
    disks: infrastructureStorage(hostId),
    usage: { status: "pending" },
    native,
    images,
    volumes,
    networks,
    paths: [...paths.values()],
    containers: containers.map((c) => ({
      ...refs(c),
      writableBytes: Number.isFinite(c.SizeRw) && c.SizeRw >= 0 ? c.SizeRw : null,
    })),
    backups,
    backupLimit: 500,
    backupBytes: backups.reduce((n, b) => n + b.bytes, 0),
    recommendations,
    warnings: inventory.warnings,
    sources: [
      {kind:'host',source:'host-connector',scope:'visible-host-mounts',hostId,collectedAt:native.scannedAt || null,complete:native.complete === true,status:native.status},
      {kind:'docker',source:'docker-engine',scope:'all-containers-images-volumes-networks',hostId,collectedAt:Date.now(),complete:!(inventory.warnings?.length),status:inventory.warnings?.length ? 'partial' : 'ready'},
      {kind:'backups',source:'composeops-catalog',scope:'latest-500-registered-volume-backups',hostId,collectedAt:Date.now(),complete:backups.length<500,status:'ready'},
    ],
  };
  snapshot.scanVersion = storageScanVersion(snapshot);
  return snapshot;
}
const analyses = new Map();
export function storageAnalysis(hostId = "local") {
  if (!getHost(hostId)) throw fail("节点不存在", 404);
  const revision = hostConnectionRevision(hostId),
    key = hostId + ":" + revision;
  if (analyses.has(key)) return analyses.get(key);
  const task = (async () => {
    const [usage, containers, native, volumes, logPolicies] = await Promise.all([
      withDockerHostScope(hostId, () => getSystemStorageDf())
        .then((value) => ({ status: "ready", value }))
        .catch(error => ({ status: "failed", ...diskUsageFailure(error) })),
      getDockerForHost(hostId)
        .listContainers({
          all: true,
          size: true,
          abortSignal: AbortSignal.timeout(10000),
        })
        .then((rows) =>
          rows.map((c) => ({ ...refs(c), writableBytes: Number.isFinite(c.SizeRw) && c.SizeRw >= 0 ? c.SizeRw : null })),
        )
        .catch(() => null),
      hostId === "local"
        ? hostRequest("/storage").catch(() => ({
            status: "failed",
            reason: "宿主存储分析尚未接入；Docker 与已有宿主指标仍可使用。",
          }))
        : { status: "unsupported", reason: "远程宿主目录分析尚未接入。" },
      readDockerDiskUsage(hostId).then(snapshot => (snapshot.VolumeUsage?.Items || snapshot.Volumes || []).map(v => ({ name: v.Name, bytes: Number.isFinite(v.UsageData?.Size) && v.UsageData.Size >= 0 ? v.UsageData.Size : null }))).catch(() => []),
      collectContainerLogPolicies(getDockerForHost(hostId)),
    ]);
    if (revision !== hostConnectionRevision(hostId))
      throw fail("节点连接已变化，请重新扫描", 409);
    return {
      hostId,
      revision,
      collectedAt: Date.now(),
      sources: [{kind:'docker-usage',source:'docker-engine',scope:'disk-usage-and-writable-layers',hostId,collectedAt:usage.value?.checkedAt || null,complete:usage.status==='ready' && containers!==null && ['images','containers','volumes','buildCache'].every(k=>usage.value?.[k]?.complete),status:usage.status}, {kind:'directories',source:'host-connector',scope:'fixed-roots-bounded',hostId,collectedAt:native.scannedAt || null,complete:native.status==='ready' && native.docker?.complete===true && (native.directories || []).every(d=>d.status==='ready'&&!d.truncated),status:native.status},
        {kind:'container-logging',source:'docker-engine',scope:'bounded-container-log-config',hostId,collectedAt:logPolicies.collectedAt,complete:logPolicies.complete,status:logPolicies.status}],
      logPolicies,
      usage,
      containers,
      containerState: containers === null ? 'failed' : containers.every(c=>Number.isFinite(c.writableBytes)) ? 'ready' : 'partial',
      native,
      volumes,
      analyzedAt: Date.now(),
    };
  })().finally(() => analyses.delete(key));
  analyses.set(key, task);
  return task;
}
const read = (key) => {
  const value = getSetting(prefix + key);
  return value ? JSON.parse(value) : null;
};
const save = (key, value) => setSetting(prefix + key, JSON.stringify(value));
export function storageHistory(hostId) {
  const filter = hostId ? " AND json_extract(value, '$.hostId') = ?" : "";
  const query = db.prepare("SELECT value FROM settings WHERE key LIKE 'storage-center.run.%'" +
    filter + " ORDER BY rowid DESC LIMIT 100");
  return (hostId ? query.all(hostId) : query.all()).map(row => JSON.parse(row.value));
}
async function inspectCleanupTarget(hostId, target) {
  const revision = hostConnectionRevision(hostId),
    docker = getDockerForHost(hostId);
  const [containers, resource, engine] = await Promise.all([
    docker.listContainers({ all: true }),
    target.kind === "image"
      ? docker.getImage(target.id).inspect()
      : target.kind === "volume"
        ? docker.getVolume(target.id).inspect()
        : docker.getNetwork(target.id).inspect(),
    docker.info({abortSignal: AbortSignal.timeout(10000)}),
  ]);
  if (revision !== hostConnectionRevision(hostId))
    throw fail("节点连接已变化", 409);
  const row =
    target.kind === "image"
      ? normalizeImage(
          {
            ...resource,
            Created: Math.floor(Date.parse(resource.Created) / 1000),
          },
          containers,
        )
      : target.kind === "volume"
        ? normalizeVolumes({ Volumes: [resource] }, containers)[0]
        : normalizeNetwork(resource, containers);
  return {
    revision,
    engineId: engine.ID,
    row: {
      ...row,
      identity: resourceIdentity(target.kind, row),
      risk: storageRisk(target.kind, row),
    },
  };
}
const defaults = {
  inspectTarget: inspectCleanupTarget,
  overview: storageOverview,
  read,
  save,
  remove: (kind, id, hostId) =>
    withDockerHostScope(hostId, () =>
      removeDockerResource(kind, id, false, hostId),
    ),
  audit: addOperation,
};
export function createStorageManager(overrides = {}) {
  const deps = { ...defaults, ...overrides };
  if (overrides.overview && !overrides.inspectTarget)
    deps.inspectTarget = async (hostId, target) => {
      const snapshot = await deps.overview(hostId);
      return { revision: snapshot.revision, engineId: snapshot.engineId, row: selected(snapshot, target) };
    };
  function selected(snapshot, target) {
    if (!["image", "volume", "network"].includes(target.kind))
      throw fail("不支持清理此类数据");
    const rows =
      snapshot[
        { image: "images", volume: "volumes", network: "networks" }[target.kind]
      ] || [];
    const row = rows.find((r) => (r.id || r.name) === target.id);
    if (!row) throw fail("清理目标已消失，请重新扫描", 409);
    if (row.risk.protected || row.inUse || row.refCount > 0 || row.attached > 0)
      throw fail("资源仍被引用或属于受保护数据，拒绝清理", 409);
    return row;
  }
  return {
    async reconcile(input, actor = "admin") {
      const record = deps.read("run." + input.requestId);
      if (!record) throw fail("原清理回执不存在", 404);
      if (
        input.confirmation !== "REVIEWED_NO_REPLAY" ||
        typeof input.reason !== "string" ||
        input.reason.trim().length < 8 ||
        input.reason.length > 500
      )
        throw fail("需要明确人工核对说明", 403);
      if (locks.has(record.hostId)) throw fail("原清理仍在执行", 409);
      if (!["outcome_unknown", "unverified"].includes(record.status))
        return record;
      const snapshot = await deps.overview(record.hostId);
      const origin = record.engineId ? record : deps.read("plan." + record.planId);
      if (!origin?.engineId || snapshot.hostId !== record.hostId || snapshot.engineId !== origin.engineId)
        throw fail("当前 Docker Engine 与原清理记录不匹配，请连接原引擎后核对", 409);
      // Two reviewers may have scanned concurrently. Preserve the first completed review.
      const latest = deps.read("run." + input.requestId);
      if (!["outcome_unknown", "unverified"].includes(latest.status)) return latest;
      const next = {
        ...record,
        status: "reconciled_unknown",
        reconciledBy: actor,
        reconciledAt: Date.now(),
        reconciliation: input.reason.trim(),
        observedInventoryComplete: completeCleanupInventory(snapshot),
        observedRemaining: record.targets
          .filter((t) =>
            (
              snapshot[
                { image: "images", volume: "volumes", network: "networks" }[
                  t.kind
                ]
              ] || []
            ).some((r) => (r.id || r.name) === t.id),
          )
          .map((t) => ({ kind: t.kind, id: t.id })),
        canReplay: false,
      };
      db.transaction(() => {
        deps.save("run." + input.requestId, next);
        if (deps.read("uncertain." + record.hostId) === input.requestId)
          deps.save("uncertain." + record.hostId, null);
      })();
      return next;
    },
    async preview(input) {
      if (
        !Array.isArray(input.targets) ||
        input.targets.length < 1 ||
        input.targets.length > 100 ||
        new Set(input.targets.map((t) => t.kind + ":" + t.id)).size !==
          input.targets.length
      )
        throw fail("请选择 1 至 100 个不同清理目标");
      const snapshot = await deps.overview(input.hostId);
      if (!snapshot.engineId) throw fail("无法确认 Docker Engine 身份，请重新扫描", 409);
      if (snapshot.scannedAt && (!Number.isFinite(input.scannedAt) || Date.now()-input.scannedAt > 300000 || input.scannedAt>Date.now()+5000)) throw fail('存储扫描已过期，请重新扫描',409);
      const scanVersion = snapshot.scanVersion || storageScanVersion(snapshot);
      if (input.scanVersion !== scanVersion) throw fail('存储扫描已变化，请刷新清单后重新预览', 409);
      if (snapshot.revision !== input.revision)
        throw fail("节点连接已变化，请重新扫描", 409);
      const targets = input.targets.map((target) => {
        const row = selected(snapshot, target);
        if (row.identity !== target.identity)
          throw fail("资源身份已变化，请重新审阅", 409);
        return {
          kind: target.kind,
          id: target.id,
          identity: row.identity,
          resourceBytes: row.size ?? null,
          estimatedBytes: null,
          reclaimableState: "unknown",
          risk: row.risk,
          associations: row.associations || [],
          ownership: row.associations?.length ? 'known' : 'unknown',
          affectsRunningServices: (row.associations || []).some(owner=>owner.state==='running'),
          persistentData: target.kind === 'volume',
          backup: backupEvidence(target.kind, target.id, snapshot.backups),
          name: row.tags?.join(", ") || row.name || row.id,
        };
      });
      const plan = {
        id: randomUUID(),
        hostId: snapshot.hostId,
        revision: snapshot.revision,
        scanVersion,
        engineId: snapshot.engineId,
        hostName: snapshot.hostName || snapshot.hostId,
        createdAt: Date.now(),
        expiresAt: Date.now() + 300000,
        targets,
          estimatedBytes: null,
        highRisk: targets.some((r) => r.risk.level === "high"),
      };
      plan.fingerprint = hash(plan);
      deps.save("plan." + plan.id, plan);
      return plan;
    },
    async execute(input, actor = "admin") {
      if (!/^[a-f0-9-]{36}$/i.test(input.requestId || ""))
        throw fail("需要唯一请求标识");
      const fingerprint = hash({
        planId: input.planId,
        fingerprint: input.fingerprint,
        requestId: input.requestId,
      });
      const existing = deps.read("run." + input.requestId);
      if (existing) {
        if (existing.fingerprint !== fingerprint)
          throw fail("请求标识参数冲突", 409);
        return existing;
      }
      const plan = deps.read("plan." + input.planId);
      if (
        !plan ||
        plan.fingerprint !== input.fingerprint ||
        plan.expiresAt < Date.now()
      )
        throw fail("清理预览已过期，请重新审阅", 409);
      if (input.confirm !== "CLEAN_SELECTED_RESOURCES")
        throw fail("请明确确认清理范围", 403);
      if (
        plan.highRisk &&
        (typeof input.volumeConfirmation === 'string' ? input.volumeConfirmation.split(/\r?\n/).map(name => name.trim()).filter(Boolean).sort().join('\n') : '') !==
          plan.targets
            .filter((r) => r.kind === "volume")
            .map((r) => r.id)
            .sort()
            .join("\n")
      )
        throw fail("高风险清理需要逐项输入数据卷名称", 403);
      const claim = deps.read("claim." + plan.id);
      if (claim) {
        const run = deps.read("run." + claim);
        if (run) return run;
        throw fail("清理计划已有未确认执行，禁止重复派发", 409);
      }
      if (deps.read("uncertain." + plan.hostId))
        throw fail("该节点存在结果未确认的清理，请先核对操作记录", 409);
      if (locks.has(plan.hostId)) throw fail("该节点已有清理进行中", 409);
      locks.add(plan.hostId);
      let record;
      try {
        const before = await deps.overview(plan.hostId);
        if ((before.scanVersion || storageScanVersion(before)) !== plan.scanVersion) throw fail('资源身份或引用已变化，请重新预览清理范围', 409);
        if (!plan.engineId || before.engineId !== plan.engineId || before.revision !== plan.revision)
          throw fail("节点连接已变化", 409);
        for (const target of plan.targets)
          if (selected(before, target).identity !== target.identity)
            throw fail("资源身份已变化，请重新审阅", 409);
        const initial = {
          requestId: input.requestId,
          planId: plan.id,
          fingerprint,
          hostId: plan.hostId,
          engineId: plan.engineId,
          actor,
          startedAt: Date.now(),
          status: "outcome_unknown",
          targets: plan.targets,
          results: [],
          progress: { completed:0, total:plan.targets.length },
          scanVersion: plan.scanVersion,
          canReplay: false,
        };
        const prior = db.transaction(() => {
          // Another node may have claimed the same request ID while the overview was running.
          const saved = deps.read("run." + input.requestId);
          if (saved && saved.fingerprint !== fingerprint) throw fail("请求标识参数冲突", 409);
          if (saved) return saved;
          deps.save("claim." + plan.id, input.requestId);
          deps.save("run." + input.requestId, initial);
          deps.save("uncertain." + plan.hostId, input.requestId);
        })();
        if (prior) return prior;
        record = initial;
        for (const target of plan.targets) {
          const current = await deps.inspectTarget(plan.hostId, target);
          if (
            current.row.risk.protected ||
            current.row.inUse ||
            current.row.refCount > 0 ||
            current.row.attached > 0
          )
            throw fail("资源仍被引用或属于受保护数据，拒绝清理", 409);
          if (
            current.revision !== plan.revision ||
            current.engineId !== plan.engineId ||
            current.row.identity !== target.identity
          )
            throw fail("资源或节点已变化，已停止后续清理", 409);
          record.current = target;
          deps.save("run." + input.requestId, record);
          await deps.remove(target.kind, target.id, plan.hostId);
          record.results.push({
            kind: target.kind,
            id: target.id,
            removed: true,
          });
          record.current = null;
          record.progress.completed = record.results.length;
          deps.save("run." + input.requestId, record);
        }
        const after = await deps.overview(plan.hostId);
        if (!plan.engineId || after.engineId !== plan.engineId || after.revision !== plan.revision)
          throw fail("验证时节点连接已变化", 409);
        const inventoryComplete = completeCleanupInventory(after);
        const absent = inventoryComplete && plan.targets.every(target => {
          const rows = after[{ image: 'images', volume: 'volumes', network: 'networks' }[target.kind]];
          return Array.isArray(rows) && !rows.some(row => (row.id || row.name) === target.id);
        });
        const observedFreedBytes = observedRootSpaceChange(before.native, after.native);
        record = { ...record, status: absent ? "succeeded" : "unverified", verified: absent, observedFreedBytes, observedInventoryComplete: inventoryComplete };
        if (!inventoryComplete) record.verificationNote = '清理后的 Docker 资源清单不完整，尚不能验证目标移除；请核对原记录，不会自动重放删除。';
        record.measurementScope =
          observedFreedBytes === null ? null : "host-root-filesystem";
        record.measurementNote =
          "空间差值来自宿主采样，可能受并发写入和共享层影响；未采样时不伪造释放量。";
      } catch (error) {
        if (!record) throw error;
        record.status =
          record.current || record.results.length
            ? "outcome_unknown"
            : "failed";
        record.partial = record.results.length > 0;
        record.remaining = plan.targets.slice(record.results.length).map(t=>({kind:t.kind,id:t.id,dispatched:record.current?.id===t.id}));
        record.error = "清理未完整验收，请查询原记录并核对资源；不会自动重放。";
      } finally {
        if (!record) locks.delete(plan.hostId);
      }
      try {
        record.finishedAt = Date.now();
        db.transaction(() => {
          deps.save("run." + input.requestId, record);
          if (!["outcome_unknown", "unverified"].includes(record.status))
            deps.save("uncertain." + plan.hostId, null);
        })();
        try {
          deps.audit({
            action: "storage.cleanup",
            status: record.status,
            detail: JSON.stringify({
              requestId: record.requestId,
              hostId: record.hostId,
              removed: record.results.length,
            }),
          });
        } catch {
          record.auditWarning = true;
        }
        return record;
      } finally {
        locks.delete(plan.hostId);
      }
    },
  };
}
export const storageManager = createStorageManager();

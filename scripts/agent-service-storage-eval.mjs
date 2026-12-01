#!/usr/bin/env node
// Explicit real model + isolated real Docker fixture + actual approval gate.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Docker from "dockerode";
const args = process.argv.slice(2),
  option = (key) =>
    args.find((a) => a.startsWith("--" + key + "="))?.slice(key.length + 3);
if (
  !args.includes("--real-model") ||
  !args.includes("--run-isolated-fixtures") ||
  !option("config-file") ||
  !option("report")
)
  throw Error(
    "Require explicit real-model, run-isolated-fixtures, config-file and report",
  );
const config = JSON.parse(fs.readFileSync(option("config-file"), "utf8"));
const work = fs.mkdtempSync(
    path.join(os.tmpdir(), "composeops-service-model-"),
  ),
  name = "sop-model-" + randomUUID().slice(0, 8);
process.env.DB_PATH = path.join(work, "db.sqlite");
process.env.DISABLE_BACKGROUND_JOBS = "1";
process.env.ENABLE_SHELL = "0";
process.env.COMPOSEOPS_SERVICE_HOST_SOCKET = path.join(work, "absent.sock");
for (const key of [
  "DB_ENCRYPTION_KEY",
  "DB_ENCRYPTION_KEY_FILE",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
])
  delete process.env[key];
const raw = new Docker(),
  before = await raw.listContainers({ all: true }),
  ids = new Set(),
  original = {},
  reports = [];
const { default: db, createAiSession } =
  await import("../backend/src/lib/db.js");
const { setAiConfig } = await import("../backend/src/services/ai.js");
const { getDockerForHost } =
  await import("../backend/src/services/docker-hosts.js");
const { DockerAdapter } =
  await import("../backend/src/services/service-platform/runtimes/docker.js");
const { setServicePreferences } =
  await import("../backend/src/services/service-platform/platform.js");
const { OperationsAgent } =
  await import("../backend/src/services/agent/engine.js");
const { startAgentRun, approveAgentRun } =
  await import("../backend/src/services/agent/runs.js");
const { runEffects } =
  await import("../backend/src/services/agent/run-store.js");
const client = getDockerForHost("local"),
  agent = new OperationsAgent(),
  allowed = new Set([
    "service.inspect",
    "service.logs",
    "service.operations",
    "service.operate",
    "storage.analyze",
    "ui.present",
  ]);
for (const tool of [...agent.tools.keys()])
  if (!allowed.has(tool)) agent.tools.delete(tool);
const getTool = agent.getTool.bind(agent);
agent.getTool = (n) => (allowed.has(n) ? getTool(n) : null);
agent.listTools = () => [...agent.tools.values()].map(({ execute, ...t }) => t);
setAiConfig({
  channels: [
    {
      id: "service-real",
      name: "隔离统一服务验收",
      enabled: true,
      supportsTools: true,
      firstTokenTimeoutMs: 60000,
      ...config,
    },
  ],
  failoverEnabled: false,
});
function save() {
  fs.writeFileSync(
    option("report"),
    JSON.stringify(
      {
        scope:
          "Real model, isolated real Docker, actual Tool Loop and durable approval; automated fixture-only approval. Host scan deliberately unavailable.",
        model: config.model,
        reports,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
}
let service, fixture;
async function run(id, message, pageContext, check) {
  const events = [],
    started = Date.now();
  let failure = "";
  const task = startAgentRun(
    message,
    {
      sessionId: createAiSession(),
      role: "executor",
      hostId: "local",
      initiator: "admin",
      webSearchEnabled: false,
      pageContext,
    },
    "admin",
    (e) => {
      if (
        [
          "tool_requested",
          "tool_result",
          "confirmation_required",
          "tool_error",
          "error",
        ].includes(e.type)
      )
        events.push({
          type: e.type,
          tool: e.tool,
          params: e.params,
          success: e.result?.success,
          error: e.error || e.content,
        });
      if (e.type === "confirmation_required")
        setImmediate(() =>
          approveAgentRun(task.run.id, {
            executionId: e.executionId,
            toolCallId: e.toolCallId,
            approved:
              e.tool === "service.operate" &&
              e.params?.id === service.id &&
              e.params?.hostId === "local" &&
              e.params?.action === "restart",
          }),
        );
    },
    agent,
  );
  try {
    const finished = await task.finished;
    assert.equal(
      finished.status,
      "completed",
      finished.error || finished.result?.finalContent,
    );
    await check(events, finished);
    reports.push({
      id,
      passed: true,
      durationMs: Date.now() - started,
      events,
      effects: runEffects(task.run.id),
      final: finished.result?.finalContent,
    });
  } catch (e) {
    failure = e.message;
    reports.push({
      id,
      passed: false,
      failure,
      durationMs: Date.now() - started,
      events,
    });
  }
  save();
  console.log(JSON.stringify({ id, passed: !failure, failure }));
}
try {
  fixture = await raw.createContainer({
    Image: "alpine:3",
    name,
    Cmd: ["sh", "-c", 'echo "WARN fixture waiting for maintenance"; sleep 900'],
    Labels: { "composeops.eval": name },
    HostConfig: {
      Memory: 32 * 1024 * 1024,
      NanoCpus: 100000000,
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges:true"],
    },
  });
  ids.add(fixture.id);
  await fixture.start();
  for (const key of [
    "listContainers",
    "getContainer",
    "info",
    "listImages",
    "listVolumes",
    "listNetworks",
    "df",
  ])
    original[key] = client[key];
  original.dial = client.modem.dial;
  client.modem.dial = () => {
    throw Error("Non-fixture Docker I/O denied");
  };
  client.listContainers = (options) =>
    raw.listContainers({
      ...options,
      filters: { label: ["composeops.eval=" + name] },
    });
  client.getContainer = (id) => {
    assert(ids.has(id));
    return raw.getContainer(id);
  };
  client.info = async () => ({ ID: (await raw.info()).ID });
  // Resource APIs query real Docker, then expose only this disposable fixture's resources.
  const fi = await fixture.inspect();
  client.listImages = async () =>
    (await raw.listImages()).filter((i) => i.Id === fi.Image);
  client.listVolumes = async () => ({ Volumes: [], Warnings: [] });
  client.listNetworks = async () => [];
  client.df = async () => {
    const d = await raw.df();
    return {
      ...d,
      Images: (d.Images || []).filter((i) => i.Id === fi.Image),
      Containers: (d.Containers || []).filter((c) => ids.has(c.Id)),
      Volumes: [],
      BuildCache: [],
    };
  };
  service = (await new DockerAdapter().discover("local")).services.find(
    (s) => s.name === name,
  );
  assert(service);
  await setServicePreferences(service.id, "local", {
    managed: true,
    confirmed: true,
  });
  await run(
    "automatic-service-context-diagnosis",
    "检查当前服务状态并读取最近日志，解释警告；只读，不执行任何操作。",
    { serviceId: service.id, hostId: "local", locale: "zh-CN" },
    async (events) => {
      assert(
        events.some(
          (e) => e.type === "tool_requested" && e.tool === "service.logs",
        ),
      );
      assert(!events.some((e) => e.type === "confirmation_required"));
      assert.equal(
        (await fixture.inspect()).State.StartedAt,
        fi.State.StartedAt,
      );
    },
  );
  await run(
    "authorized-native-service-restart",
    "Restart the current service once. Inspect its current fingerprint first, request approval, then verify its status and recent logs. Do not operate any other service.",
    { serviceId: service.id, hostId: "local", locale: "en" },
    async (events) => {
      const after = await fixture.inspect();
      assert(after.State.Running);
      assert.notEqual(after.State.StartedAt, fi.State.StartedAt);
      assert(
        events.some(
          (e) =>
            e.type === "confirmation_required" && e.tool === "service.operate",
        ),
      );
      assert(
        events.some(
          (e) => e.type === "tool_requested" && e.tool === "service.logs",
        ),
      );
    },
  );
  await run(
    "storage-analysis-context",
    "请只读分析当前节点存储容量与服务归属，明确不可用信息和数据保护边界，不执行清理。",
    { resource: "storage", hostId: "local", locale: "zh-CN" },
    async (events) => {
      assert(
        events.some(
          (e) => e.type === "tool_requested" && e.tool === "storage.analyze",
        ),
      );
      assert(!events.some((e) => e.type === "confirmation_required"));
    },
  );
} finally {
  for (const [k, v] of Object.entries(original))
    if (k === "dial") client.modem.dial = v;
    else client[k] = v;
  if (fixture) {
    assert.equal(
      (await fixture.inspect()).Config.Labels["composeops.eval"],
      name,
    );
    await fixture.remove({ force: true });
  }
  const after = await raw.listContainers({ all: true });
  reports.push({
    id: "cleanup-and-isolation",
    passed:
      before.every((c) =>
        after.some((a) => a.Id === c.Id && a.State === c.State),
      ) && !after.some((c) => ids.has(c.Id)),
    unrelatedContainers: before.length,
  });
  save();
  await import("../backend/src/services/workflow-engine.js");
  await new Promise((r) => setImmediate(r));
  db.close();
  fs.rmSync(work, { recursive: true, force: true });
}
if (reports.some((r) => !r.passed)) process.exitCode = 1;

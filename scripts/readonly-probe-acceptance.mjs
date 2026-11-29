#!/usr/bin/env node
// Disposable, unmounted, offline fixture. Never sends diagnostic commands to an existing container.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import Docker from 'dockerode';
import { execReadonly } from '../backend/src/lib/docker-exec.js';

const image = process.argv[2];
assert.match(image || '', /^(?:sha256:[a-f0-9]{64}|.+@sha256:[a-f0-9]{64})$/);
const docker = new Docker(), token = randomBytes(8).toString('hex');
const label = 'composeops.readonly-probe-acceptance';
const existing = (await docker.listContainers({ all: true })).map(item => item.Id);
let container;
try {
  container = await docker.createContainer({
    Image: image, name: 'readonly-probe-' + token, Labels: { [label]: token }, User: '65534:65534',
    Entrypoint: ['sh', '-c'], Cmd: ['mkfifo /tmp/probe-pipe && exec sleep 300'],
    HostConfig: { NetworkMode: 'none', ReadonlyRootfs: true, CapDrop: ['ALL'], PidsLimit: 32,
      Memory: 64 * 1024 * 1024, NanoCpus: 250000000, Tmpfs: { '/tmp': 'rw,nosuid,nodev,noexec,size=1m,mode=1777' } },
  });
  await container.start();
  const success = await execReadonly(container, 'cat /etc/os-release');
  assert.equal(success.exitCode, 0); assert.match(success.stdout, /ID=/); assert.equal(success.stderr, '');
  const failure = await execReadonly(container, 'cat /tmp/no-such-diagnostic-file');
  assert.notEqual(failure.exitCode, 0); assert.equal(failure.stdout, ''); assert.match(failure.stderr, /no-such-diagnostic-file/);
  await assert.rejects(execReadonly(container, 'cat /dev/zero', { maxBytes: 8192 }), { code: 'PROBE_OUTPUT_TOO_LARGE' });
  // Verify these failures happen after Docker returned the actual exec stream,
  // rather than accidentally passing because create/start itself was slow.
  const observeStart = onStart => ({ exec: async options => {
    const execution = await container.exec(options);
    return {
      start: async options => { const stream = await execution.start(options); onStart(); return stream; },
      inspect: options => execution.inspect(options),
    };
  } });
  let timeoutReading = false;
  await assert.rejects(execReadonly(observeStart(() => { timeoutReading = true; }), 'cat /tmp/probe-pipe', { timeoutMs: 1000 }), error => {
    assert.equal(error.code, 'PROBE_TIMEOUT'); assert.match(error.message, /不代表容器内命令已结束/); return true;
  });
  assert.equal(timeoutReading, true, '超时必须发生在实际 exec 流返回之后');
  const controller = new AbortController();
  let timer, cancellationReading = false;
  try {
    const observed = observeStart(() => { cancellationReading = true; timer = setTimeout(() => controller.abort(), 100); });
    await assert.rejects(execReadonly(observed, 'cat /tmp/probe-pipe', { signal: controller.signal }), { code: 'PROBE_ABORTED' });
    assert.equal(cancellationReading, true);
  } finally { clearTimeout(timer); }
  assert.equal((await container.inspect()).State.Running, true);
  const remaining = new Set((await docker.listContainers({ all: true })).map(item => item.Id));
  assert.ok(existing.every(id => remaining.has(id)), '已有容器必须保留');
  console.log(JSON.stringify({ passed: true, stdoutAndStderrSeparated: true, nonzeroExitPreserved: true,
    byteLimitEnforced: true, fifoTimeoutEnforced: true, cancellationEnforced: true, fixtureStillRunning: true,
    existingContainersPreserved: existing.length }));
} finally {
  if (container) {
    const inspected = await container.inspect();
    assert.equal(inspected.Config.Labels[label], token);
    await container.remove({ force: true });
    assert.ok(!(await docker.listContainers({ all: true })).some(item => item.Id === container.id));
    console.log(JSON.stringify({ fixtureRemoved: true }));
  }
}

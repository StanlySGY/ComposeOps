import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveAccount } from '../src/lib/accounts.js';
import { createAiSession, setProjectPreference } from '../src/lib/db.js';
import { getDockerForHost, hostConnectionRevision } from '../src/services/docker-hosts.js';
import { scanProjects, invalidateScanCache } from '../src/services/scanner.js';
import { MemberAgent } from '../src/services/agent/member-agent.js';
import { createRun, runEffects, runDurableEffect } from '../src/services/agent/run-store.js';

const docker = getDockerForHost('local');
const original = { list: docker.listContainers, get: docker.getContainer, socket: docker.modem.socketPath };
const containerId = 'd'.repeat(64), labels = { 'com.docker.compose.project': 'agent-boundary', 'com.docker.compose.service': 'web' };
const row = { Id: containerId, Names: ['/agent-boundary'], State: 'running', Status: 'Up', Image: 'synthetic:v1', Labels: labels, HostConfig: {}, Ports: [] };
let onList, onInspect, onLogs, onWrite, writes, inspections, context, account;
const inspect = () => ({ Id: containerId, Config: { Labels: labels }, State: { Running: true, Status: 'running' } });
function resetDocker() {
  docker.modem.socketPath = original.socket; writes = inspections = 0;
  onList = onInspect = onLogs = onWrite = () => {};
  docker.listContainers = async () => { await onList(); return [row]; };
  docker.getContainer = () => ({
    inspect: async () => { const result = inspect(); await onInspect(++inspections, result); return result; },
    logs: async () => { await onLogs(); return Buffer.from('SYNTHETIC_MEMBER_LOG'); },
    restart: async () => { writes++; await onWrite(); },
  });
  invalidateScanCache();
}
resetDocker();
const [project] = await scanProjects('local'), grants = [{ hostId: 'local', projectId: project.id }];
account = saveAccount({ username: 'agentboundary', password: 'synthetic-boundary-password', role: 'operator', grants }, 'admin');
const agent = new MemberAgent();
test.beforeEach(() => {
  resetDocker(); setProjectPreference(project.id, { managed: true });
  account = saveAccount({ ...account, enabled: true, grants }, 'admin');
  context = { sessionId: createAiSession(), initiator: account.id, hostId: 'local', projectId: project.id,
    memberScope: { accountId: account.id, accountRevision: account.revision, hostId: 'local', projectId: project.id, hostRevision: hostConnectionRevision('local') } };
  context.durableRunId = createRun('合成范围回归', context, account.id).id;
});
test.after(() => { docker.listContainers = original.list; docker.getContainer = original.get; docker.modem.socketPath = original.socket; invalidateScanCache(); });
const execute = (name = 'compose.restart') => agent.executeTool(name, name === 'compose.ps' ? {} : { containerId }, context);
const unknown = () => { assert.equal(writes, 1); assert.equal(runEffects(context.durableRunId)[0]?.status, 'unknown'); };

test('member agent: project removed from management during scan cannot return status', async () => {
  onList = () => setProjectPreference(project.id, { managed: false });
  await assert.rejects(execute('compose.ps'), /纳管|不可用/);
});
test('member agent: management removal during initial inspect prevents a write', async () => {
  onInspect = () => setProjectPreference(project.id, { managed: false });
  await assert.rejects(execute(), /纳管|不可用/); assert.equal(writes, 0); assert.deepEqual(runEffects(context.durableRunId), []);
});
test('member agent: management removal while logs load cannot disclose content', async () => {
  onLogs = () => setProjectPreference(project.id, { managed: false });
  await assert.rejects(execute('compose.logs'), /纳管|不可用/);
});
test('member agent: access revoked during write retains an unknown durable effect', async () => {
  onWrite = () => { account = saveAccount({ ...account, grants: [] }, 'admin'); };
  await assert.rejects(execute(), /权限|授权/); unknown();
});
test('member agent: connection changed during write cannot pass verification', async () => {
  onWrite = () => { docker.modem.socketPath = '/synthetic/other.sock'; };
  await assert.rejects(execute(), /权限|连接/); unknown();
});
test('member agent: unmanagement after write cannot pass verification or replay', async () => {
  onWrite = () => setProjectPreference(project.id, { managed: false });
  await assert.rejects(execute(), /纳管|不可用/); unknown();
  setProjectPreference(project.id, { managed: true });
  await assert.rejects(execute(), /结果未知/); unknown();
});
test('member agent: access lost during final inspect cannot report success', async () => {
  onInspect = count => { if (count === 2) account = saveAccount({ ...account, grants: [] }, 'admin'); };
  await assert.rejects(execute(), /权限|授权/); unknown();
});
test('member agent: final container identity must match the authorized project', async () => {
  onInspect = (count, result) => { if (count === 2) result.Config = { Labels: { ...labels, 'com.docker.compose.project': 'another-project' } }; };
  await assert.rejects(execute(), /身份/); unknown();
});
test('member agent: verified writes record their original connection and project identity', async () => {
  const result = await execute(); assert.equal(result.success, true); assert.equal(result.postconditionStatus, 'passed');
  const [effect] = runEffects(context.durableRunId); assert.equal(effect.status, 'succeeded'); assert.equal(writes, 1);
  assert.equal(effect.result.verification.target.hostRevision, context.memberScope.hostRevision); assert.equal(effect.result.verification.target.projectName, project.projectName);
  await execute(); assert.equal(writes, 1, 'known completed effect is not executed twice');
});
test('member agent: prior-version succeeded effects retain their deduplication identity', async () => {
  await runDurableEffect(context.durableRunId, 'compose.restart', { hostId: 'local', projectId: project.id, containerId }, async () => ({ ok: true, state: 'running', verification: { status: 'passed' } }));
  const result = await execute(); assert.equal(result.success, true); assert.equal(writes, 0); assert.equal(runEffects(context.durableRunId).length, 1);
});

test('member agent: an already cancelled execution cannot dispatch or create effect evidence', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(agent.executeTool('compose.restart', { containerId }, context, [], { signal: controller.signal }), /abort/i);
  assert.equal(writes, 0);
  assert.deepEqual(runEffects(context.durableRunId), []);
});

test('member agent: cancellation during container inspection blocks dispatch before durable effect starts', async () => {
  const controller = new AbortController();
  onInspect = () => controller.abort();
  await assert.rejects(agent.executeTool('compose.restart', { containerId }, context, [], { signal: controller.signal }), /abort/i);
  assert.equal(writes, 0);
  assert.deepEqual(runEffects(context.durableRunId), []);
});

test('member agent: cancellation after dispatch still preserves the real verified outcome', async () => {
  const controller = new AbortController();
  onWrite = () => controller.abort();
  const result = await agent.executeTool('compose.restart', { containerId }, context, [], { signal: controller.signal });
  assert.equal(writes, 1);
  assert.equal(result.success, true);
  assert.equal(runEffects(context.durableRunId)[0].status, 'succeeded');
});

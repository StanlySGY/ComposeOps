import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import db, { setSetting, getSetting, createAiSession, setProjectPreference, addAlertEvent, listVolumeBackups } from '../src/lib/db.js';
import { OperationsAgent } from '../src/services/agent/engine.js';
import { MemberAgent } from '../src/services/agent/member-agent.js';
import { getDockerForHost, hostConnectionRevision, upsertHost, deleteHost } from '../src/services/docker-hosts.js';
import { scanProjects, invalidateScanCache } from '../src/services/scanner.js';
import { createJob, deleteJob, listJobs, listHistory, runJobNow } from '../src/services/cron-scheduler.js';

const { dockerCapacity } = await import('../src/services/docker-capacity.js');
test.beforeEach(t => {
  t.mock.method(dockerCapacity, 'prepare', async (_host, targets) => ({
    engineId: 'fixture-engine', assertCurrent: async () => {},
    collect: async () => targets.map(target => ({ purpose: target.purpose, bytes: target.bytes || 1024,
      measuredBytes: 1024, sample: { machineId: 'a'.repeat(32), fsid: '1234', fsType: 'ef53', device: '1', inode: '2',
        path: '/fixture', availableBytes: 100 * 1024 ** 3, collectedAt: Date.now(), complete: true } })),
  }));
});

const agent = new OperationsAgent();

test('工具要求的项目权限和参数 schema 必须一致', () => {
  const invalid = [...agent.tools.values()].filter(tool =>
    (tool.requiresProject || ['managed', 'editable'].includes(tool.requiredPermission)) &&
    (!tool.parameters?.properties?.projectId || !tool.parameters.required?.includes('projectId')));
  assert.deepEqual(invalid.map(tool => tool.name), []);
});

test('全局网络查询无需虚构项目，仍固定任务指定节点', async t => {
  const host = upsertHost({ name: 'network-scope-fixture', type: 'tcp', host: '127.0.0.1', port: 9 });
  t.after(() => deleteHost(host.id));
  const client = getDockerForHost(host.id);
  const local = t.mock.method(getDockerForHost('local'), 'listNetworks', () => { throw new Error('不得读取本机'); });
  t.mock.method(client, 'listNetworks', async () => [{ Id: 'net1', Name: 'fixture-net', Driver: 'bridge', Scope: 'local' }]);
  t.mock.method(client, 'getNetwork', name => ({ inspect: async () => ({ Id: 'net1', Name: name, Containers: { c1: { Name: 'api', IPv4Address: '172.30.0.2/16' } } }) }));
  const listed = await agent.executeTool('network.inspect', {}, { hostId: host.id });
  assert.equal(listed.success, true); assert.equal(listed.result.networks[0].name, 'fixture-net');
  const detail = await agent.executeTool('network.inspect', { network: 'fixture-net' }, { hostId: host.id });
  assert.equal(detail.success, true); assert.equal(detail.result.containers[0].name, 'api');
  assert.equal(local.mock.callCount(), 0);
});

test('全局告警可确认和静默，真实更新仍需存在的事件', async () => {
  const event = addAlertEvent({ key: 'scope-fixture', title: '隔离告警' });
  for (const [action, read, muted] of [['acknowledge', 1, 0], ['mute', 1, 1], ['unmute', 1, 0]]) {
    const outcome = await agent.executeTool('event.update', { eventId: event.id, action });
    assert.equal(outcome.success, true);
    const stored = db.prepare('SELECT read,muted FROM alert_events WHERE id=?').get(event.id);
    assert.equal(stored.read, read); assert.equal(stored.muted, muted);
  }
  assert.equal((await agent.executeTool('event.update', { eventId: 999999, action: 'mute' })).success, false);
});

test('安全审计全局入口只检查已纳管项目，不要求捏造 projectId', async t => {
  const docker = getDockerForHost('local'), inspected = [];
  t.mock.method(docker, 'listContainers', async () => ['owned', 'foreign'].map(name => ({ Id: name, Names: ['/' + name], State: 'running', Labels: { 'com.docker.compose.project': name } })));
  t.mock.method(docker, 'getContainer', id => ({ inspect: async () => { inspected.push(id); return { Config: { User: '1000' }, State: {}, HostConfig: {} }; } }));
  invalidateScanCache(); t.after(invalidateScanCache);
  const projects = await scanProjects();
  setProjectPreference(projects.find(project => project.projectName === 'owned').id, { managed: true });
  const result = await agent.executeTool('security.audit');
  assert.equal(result.success, true); assert.deepEqual(inspected, ['owned']);
});

test('全局定时任务可创建且保留确认要求，不立即触发任务', async t => {
  const result = await agent.executeTool('cron.create', { name: '隔离更新计划', type: 'images-check', cron: '0 0 1 1 *', scope: 'all' });
  assert.equal(result.success, true);
  t.after(() => deleteJob(result.result.id));
  assert.equal(agent.getTool('cron.create').confirmationRequired, true);
  assert.ok((await listJobs()).some(job => job.id === result.result.id && job.scope === 'all'));
});

test('定时任务显式 all/host 范围优先于页面中旧的项目上下文', async t => {
  for (const params of [
    { name: '全局范围', type: 'images-check', scope: 'all' },
    { name: '节点范围', type: 'inspection', scope: 'host', hostId: 'local', connectionRevision: hostConnectionRevision('local') },
  ]) {
    const result = await agent.executeTool('cron.create', { ...params, cron: '0 0 1 1 *' }, { projectId: 'stale-page-project' });
    assert.equal(result.success, true);
    t.after(() => deleteJob(result.result.id));
    assert.equal(result.result.scope, params.scope); assert.equal(result.result.target?.projectId, undefined);
  }
});

async function volumeFixture(t, compose = 'services:\n  app:\n    image: fixture\n    volumes:\n      - data:/data\n      - ./config:/config\nvolumes:\n  data: {}\n') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agent-volume-scope-'));
  const file = path.join(root, 'compose.yaml'), docker = getDockerForHost('local'), created = [];
  await writeFile(file, compose); setSetting('backup.volume_dir', path.join(root, 'backups'));
  t.after(async () => { invalidateScanCache(); await rm(root, { recursive: true, force: true }); });
  t.mock.method(docker, 'listContainers', async () => [{ Id: 'backup-app', Names: ['/backup-app'], State: 'running', Labels: { 'com.docker.compose.project': 'backup-fixture', 'com.docker.compose.project.working_dir': root, 'com.docker.compose.project.config_files': file } }]);
  t.mock.method(docker, 'listVolumes', async () => ({ Volumes: [{ Name: 'backup-fixture_data' }] }));
  t.mock.method(docker, 'getImage', () => ({ inspect: async () => ({}) }));
  t.mock.method(docker, 'createContainer', async options => {
    created.push(options);
    return { start: async () => {}, wait: async () => ({ StatusCode: 0 }), logs: async () => {
      const data = Buffer.from('123\n'), header = Buffer.alloc(8); header[0] = 1; header.writeUInt32BE(data.length, 4); return Buffer.concat([header, data]);
    }, remove: async () => {} };
  });
  invalidateScanCache(); const [project] = await scanProjects();
  setProjectPreference(project.id, { managed: true, mountEnabled: true });
  return { project, docker, created };
}

test('卷备份可继承页面项目，默认仅备份命名卷并说明跳过的绑定挂载', async t => {
  const { project, created } = await volumeFixture(t);
  const result = await agent.executeTool('volume.backup', {}, { projectId: project.id });
  assert.equal(result.success, true);
  assert.equal(result.result.backed.length, 1); assert.equal(result.result.backed[0].volume, 'backup-fixture_data');
  assert.equal(result.result.skipped.length, 1); assert.match(result.result.skipped[0].reason, /bind mount/);
  assert.equal(created.length, 1); assert.ok(created[0].HostConfig.Binds.some(bind => bind === 'backup-fixture_data:/src:ro'));
  assert.equal(listVolumeBackups(project.id).length, 1);
});

test('Agent 卷备份将次要记录警告保留在工具结果和摘要中', async t => {
  const { project, created } = await volumeFixture(t);
  db.exec("CREATE TRIGGER volume_event_fault BEFORE INSERT ON event_records WHEN NEW.source='volume-backup' BEGIN SELECT RAISE(ABORT, 'fixture event failure'); END");
  t.after(() => db.exec('DROP TRIGGER volume_event_fault'));
  const result = await agent.executeTool('volume.backup', { projectId: project.id });
  assert.equal(result.success, true); assert.equal(result.result.ok, true); assert.equal(created.length, 1);
  assert.equal(result.result.warnings[0].code, 'event_not_recorded');
  assert.match(result.result.note, /已备份 1 个卷.*事件中心记录未确认.*无需重复执行/);
});

test('定时卷备份不会将已保存归档标为失败，计划历史保留记录警告', async t => {
  const { project, docker, created } = await volumeFixture(t);
  t.mock.method(docker, 'info', async () => ({ ID: 'volume-fixture-engine' }));
  db.exec("CREATE TRIGGER volume_event_fault BEFORE INSERT ON event_records WHEN NEW.source='volume-backup' BEGIN SELECT RAISE(ABORT, 'fixture event failure'); END");
  t.after(() => db.exec('DROP TRIGGER volume_event_fault'));
  const job = await createJob({ name: '卷备份结果提示', type: 'volume-backup', cron: '0 0 * * *', scope: 'project', hostId: 'local', projectId: project.id, enabled: false });
  t.after(() => deleteJob(job.id));
  const result = await runJobNow(job.id);
  assert.equal(result.ok, true); assert.equal(created.length, 1);
  assert.match(result.summary, /共 1 个卷.*事件中心记录未确认/);
  const history = (await listHistory()).find(item => item.jobId === job.id);
  assert.equal(history.status, 'success'); assert.match(history.summary, /事件中心记录未确认/);
});

test('卷备份显式项目优先，缺少/撤销授权和外来卷均不能创建 helper', async t => {
  const { project, created } = await volumeFixture(t);
  const success = await agent.executeTool('volume.backup', { projectId: project.id, volume: 'backup-fixture_data' }, { projectId: 'foreign' });
  assert.equal(success.success, true); assert.equal(created.length, 1);
  await assert.rejects(agent.executeTool('volume.backup'), /projectId/);
  const foreign = await agent.executeTool('volume.backup', { projectId: project.id, volume: 'foreign-data' });
  assert.equal(foreign.success, false); assert.match(foreign.error, /未在项目/);
  setProjectPreference(project.id, { managed: false, mountEnabled: true });
  await assert.rejects(agent.executeTool('volume.backup', { projectId: project.id }), /纳管|管理/);
  setProjectPreference(project.id, { managed: true, mountEnabled: false });
  await assert.rejects(agent.executeTool('volume.backup', { projectId: project.id }), /可编辑/);
  assert.equal(created.length, 1);
});

test('项目没有命名卷时仅解释跳过，不对 bind mount 创建备份', async t => {
  const { project, created } = await volumeFixture(t, 'services:\n  app:\n    image: fixture\n    volumes:\n      - ./config:/config\n');
  const result = await agent.executeTool('volume.backup', { projectId: project.id });
  assert.equal(result.success, true); assert.equal(result.result.backed.length, 0); assert.equal(result.result.skipped.length, 1);
  assert.equal(created.length, 0);
});

test('成员执行器仍没有全局查询/告警/审计/计划及卷备份工具', () => {
  const member = new MemberAgent();
  for (const name of ['network.inspect', 'event.update', 'security.audit', 'cron.create', 'volume.backup']) assert.equal(member.getTool(name), null);
});

test('真实 Tool Loop 的审批参数与执行范围一致，显式 all 不被页面项目覆盖', { timeout: 10000 }, async t => {
  const { project, docker } = await volumeFixture(t);
  t.mock.method(docker, 'info', async () => ({ ID: 'scope-fixture-engine', Name: 'fixture' }));
  t.mock.method(docker, 'getContainer', () => ({ inspect: async () => ({ Config: {}, State: { Status: 'running' } }) }));
  const channels = getSetting('ai.channels', '');
  t.after(() => setSetting('ai.channels', channels));
  setSetting('ai.channels', JSON.stringify([{ id: 'scope-fixture', name: '隔离范围验证', enabled: true, supportsTools: true,
    apiKey: 'isolated-test-key', baseUrl: 'http://scope.test/v1', model: 'fixture' }]));
  const loop = new OperationsAgent(), tool = loop.getTool('cron.create');
  loop.tools.clear(); loop.tools.set('cron.create', tool);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    assert.ok(String(url).startsWith('http://scope.test/')); calls++;
    const delta = calls === 1 ? { tool_calls: [{ index: 0, id: 'global-cron', function: { name: 'cron.create',
      arguments: JSON.stringify({ name: 'loop-global-fixture', type: 'images-check', scope: 'all', cron: '0 0 1 1 *' }) } }] }
      : { content: '已保存全局计划，尚未执行。' };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: calls === 1 ? 'tool_calls' : 'stop' }], usage: { total_tokens: 50 } }) + '\n\ndata: [DONE]\n\n');
  });
  t.after(async () => { for (const job of await listJobs()) if (job.name === 'loop-global-fixture') await deleteJob(job.id); });
  const events = [];
  const result = await loop.executeWithLoop('创建定时任务，全局检查镜像更新', { sessionId: createAiSession(), role: 'executor', hostId: 'local', projectId: project.id, containerId: 'backup-app', enablePlanReview: false }, event => {
    events.push(event);
    if (event.type === 'confirmation_required') setImmediate(() => loop.approveToolCall(event.executionId, event.toolCallId, true));
  });
  assert.equal(result.success, true);
  const approval = events.find(event => event.type === 'confirmation_required');
  assert.ok(approval); assert.equal(approval.params.scope, 'all'); assert.equal(approval.params.projectId, undefined);
  const completed = events.find(event => event.type === 'tool_result' && event.tool === 'cron.create');
  assert.equal(completed.result.success, true); assert.equal(completed.result.result.scope, 'all');
  assert.equal(calls, 2);
});

test('显式项目与 all 范围冲突仍拒绝，缺失源卷也不能自动创建', async t => {
  const { project, docker, created } = await volumeFixture(t);
  const result = await agent.executeTool('cron.create', { name: '冲突范围', type: 'images-check', cron: '0 0 1 1 *', scope: 'all',
    projectId: project.id, hostId: 'local', connectionRevision: hostConnectionRevision('local') });
  assert.equal(result.success, false); assert.match(result.error, /范围不一致/);
  t.mock.method(docker, 'listVolumes', async () => ({ Volumes: [] }));
  const missing = await agent.executeTool('volume.backup', { projectId: project.id });
  assert.equal(missing.success, false); assert.match(missing.error, /尚未.*创建/); assert.equal(created.length, 0);
});

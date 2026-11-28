import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import db, { setProjectPreference } from '../src/lib/db.js';
import { createIncidentObserver } from '../src/services/incident-observer.js';
import { getIncidentDetail, listIncidents } from '../src/services/incident-store.js';
import { saveSreProfile, pauseSreProfile } from '../src/services/sre-profiles.js';
import { resetSecretRedactor } from '../src/lib/secret-redactor.js';

let sequence = 0;
async function fixture(application = false) {
  db.prepare("UPDATE ops_incidents SET closed_at='2026-01-01' WHERE closed_at IS NULL").run();
  db.prepare('UPDATE sre_profiles SET enabled=0').run(); resetSecretRedactor();
  const host = { id: 'observer-context-' + ++sequence, type: 'local', updatedAt: 1 };
  const project = { id: host.id + '-app', hostId: host.id, projectName: 'synthetic', managed: true, containers: [{ id: host.id + '-web', service: 'web' }] };
  setProjectPreference(project.id, { managed: true });
  const item = { Id: project.containers[0].id, Created: 'synthetic', Config: { Tty: true, Labels: { 'com.docker.compose.project': project.projectName, 'com.docker.compose.service': 'web' } }, State: { Status: 'running', Running: true, Health: { Status: 'unhealthy' } } };
  const calls = { info: 0, inspect: 0, logs: 0, list: 0, recover: 0 };
  const hooks = { scan() {}, info() {}, inspect() {}, logs() {}, list() {} };
  let content = 'synthetic latest log', profile;
  const docker = { info: async () => { calls.info++; await hooks.info(); return { ID: 'synthetic-engine' }; },
    listContainers: async () => { calls.list++; await hooks.list(); return [{ Id: item.Id }]; },
    getContainer: () => ({ inspect: async () => { calls.inspect++; await hooks.inspect(); return structuredClone(item); },
      logs: async () => { calls.logs++; await hooks.logs(); return Buffer.from(content); } }) };
  if (application) {
    profile = await saveSreProfile({ hostId: host.id, projectId: project.id, serviceName: 'web', config: { url: 'http://127.0.0.1:1/health' } }, 'synthetic-admin', { hostForId: () => host, scan: async () => [project], dockerForHost: () => docker });
    calls.info = 0; project.containers.splice(0);
  }
  const observer = createIncidentObserver({ scan: async () => { await hooks.scan(); return [project]; }, hostForId: () => host, dockerForHost: () => docker,
    probeRunner: { runOnce: async () => {} }, autoRecover: async () => { calls.recover++; }, logger: {} });
  return { host, project, item, calls, hooks, observer, profile, setContent: value => { content = value; }, incidents: () => listIncidents({ hostId: host.id }) };
}
for (const phase of ['scan', 'info', 'inspect', 'logs']) test('容器观测在 ' + phase + ' 期间撤管后停止实时采集', async () => {
  const f = await fixture(); f.hooks[phase] = () => setProjectPreference(f.project.id, { managed: false });
  await f.observer.runOnce(); await f.observer.stop();
  assert.equal(f.calls.recover, 0);
  if (phase === 'scan') assert.equal(f.calls.info, 0);
  if (['scan', 'info'].includes(phase)) assert.equal(f.calls.inspect, 0);
  if (phase !== 'logs') { assert.equal(f.calls.logs, 0); assert.equal(f.incidents().length, 0); }
  else assert.equal(getIncidentDetail(f.incidents()[0].id).evidence.some(row => row.kind === 'logs'), false);
});
for (const phase of ['info', 'logs']) test('节点在 ' + phase + ' 期间变化后不采信日志或自动处置', async () => {
  const f = await fixture(); f.hooks[phase] = () => { f.host.updatedAt++; };
  await f.observer.runOnce(); await f.observer.stop(); assert.equal(f.calls.recover, 0);
  if (phase === 'info') assert.equal(f.calls.inspect, 0);
  else assert.equal(getIncidentDetail(f.incidents()[0].id).evidence.some(row => row.kind === 'logs'), false);
});
test('停止观察器后不派发仍在 Engine 查询之后的 inspect', async () => {
  const f = await fixture(); f.hooks.info = () => { void f.observer.stop(); };
  await f.observer.runOnce(); assert.equal(f.calls.inspect, 0); assert.equal(f.calls.recover, 0);
});
for (const phase of ['info', 'list', 'inspect']) for (const mode of ['management', 'host', 'pause', 'stop']) test('无容器应用在 ' + phase + ' 期间失效后停止采集：' + mode, async () => {
  const f = await fixture(true); f.hooks[phase] = () => {
    if (mode === 'management') setProjectPreference(f.project.id, { managed: false });
    if (mode === 'host') f.host.updatedAt++;
    if (mode === 'pause') pauseSreProfile(f.profile.id);
    if (mode === 'stop') void f.observer.stop();
  };
  await f.observer.runOnce(); await f.observer.stop(); assert.equal(f.incidents().length, 0);
  if (phase === 'info') assert.equal(f.calls.list, 0);
  if (phase !== 'inspect') assert.equal(f.calls.inspect, 0);
});
test('故障日志在持久化后仍保留最新尾部与完整值脱敏', async () => {
  const f = await fixture(), secret = 'synthetic-secret-' + 'x'.repeat(450), marker = 'LAST-REAL-FAILURE';
  f.setContent('PASSWORD=' + secret + '\n' + 'old log\n'.repeat(3000) + secret + '\n' + marker);
  await f.observer.runOnce(); await f.observer.stop();
  const evidence = getIncidentDetail(f.incidents()[0].id).evidence.find(row => row.kind === 'logs');
  assert.ok(evidence.data.logs.endsWith(marker)); assert.equal(evidence.data.logs.includes(secret), false); assert.equal(evidence.data.truncated, true);
});
test('超限日志保存真实缺口，不能保存未脱敏原文', async () => {
  const f = await fixture(); f.setContent('x'.repeat(2_000_001)); await f.observer.runOnce(); await f.observer.stop();
  const evidence = getIncidentDetail(f.incidents()[0].id).evidence;
  assert.equal(evidence.some(row => row.kind === 'logs'), false); assert.ok(evidence.some(row => row.kind === 'logs_unavailable'));
});
test('正常范围的容器观测保留日志并进入后续评估', async () => {
  const f = await fixture(); await f.observer.runOnce(); await f.observer.stop();
  assert.equal(f.calls.logs, 1); assert.equal(f.calls.recover, 1); assert.ok(getIncidentDetail(f.incidents()[0].id).evidence.some(row => row.kind === 'logs'));
  assert.equal(f.calls.inspect, 1, '日志复用已核验的容器身份，避免再次 inspect 引入未检查间隔');
});
test('真实读取错误记录为日志缺口而非有效日志', async () => {
  const f = await fixture(); f.hooks.logs = () => { throw new Error('synthetic denied'); };
  await f.observer.runOnce(); await f.observer.stop();
  const evidence = getIncidentDetail(f.incidents()[0].id).evidence;
  assert.equal(evidence.some(row => row.kind === 'logs'), false); assert.ok(evidence.some(row => row.kind === 'logs_unavailable'));
});
test('应用列表返回其他服务容器时不能采信状态', async () => {
  const f = await fixture(true); f.item.Config.Labels['com.docker.compose.service'] = 'other';
  const status = await f.observer.runOnce(); await f.observer.stop();
  assert.equal(f.incidents().length, 0); assert.equal(status.failures, 1);
});

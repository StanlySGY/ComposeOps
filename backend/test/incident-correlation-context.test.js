import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setProjectPreference } from '../src/lib/db.js';
import { recordIncidentObservation } from '../src/services/incident-store.js';
import { collectIncidentCorrelation } from '../src/services/incident-correlation.js';
import { hostRevision } from '../src/services/incident-observer.js';
import { resetSecretRedactor } from '../src/lib/secret-redactor.js';

let sequence = 0;
function fixture() {
  resetSecretRedactor();
  const host = { id: 'correlation-context-' + ++sequence, type: 'local', updatedAt: 1 };
  const project = { id: host.id + '-app', hostId: host.id, projectName: 'synthetic-app', managed: true, editable: true, mountEnabled: true, containers: [{ id: host.id + '-web', service: 'web' }] };
  setProjectPreference(project.id, { managed: true });
  const container = project.containers[0], item = { Id: container.id, Config: { Labels: { 'com.docker.compose.project': project.projectName, 'com.docker.compose.service': 'web' } } };
  const incident = recordIncidentObservation({ project, identity: { hostRevision: hostRevision(host), engineId: 'synthetic-engine', containerId: container.id, createdAt: 'synthetic', composeProject: project.projectName }, snapshot: { id: container.id, service: 'web', healthy: false, state: 'exited', fault: 'synthetic fault', startedAt: 'synthetic' } });
  const calls = { info: 0, capture: 0, inspect: 0, logs: 0 }, hooks = { scan() {}, info() {}, capture() {}, inspect() {}, logs() {} };
  const opts = { scan: async () => { await hooks.scan(); return [project]; }, host: () => host,
    dockerForHost: () => ({ info: async () => { calls.info++; await hooks.info(); return { ID: 'synthetic-engine' }; }, getContainer: () => ({ inspect: async () => { calls.inspect++; await hooks.inspect(); return item; } }) }),
    capture: async () => { calls.capture++; await hooks.capture(); return { fingerprint: 'synthetic-config', effective: { services: { web: {} } } }; },
    logs: async () => { calls.logs++; await hooks.logs(); return 'synthetic latest log'; },
  };
  return { host, project, incident, calls, hooks, opts };
}
for (const phase of ['scan', 'info', 'capture', 'inspect', 'logs']) test('关联采集在 ' + phase + ' 期间撤管后不保留实时证据', async () => {
  const f = fixture(); f.hooks[phase] = () => setProjectPreference(f.project.id, { managed: false });
  const result = await collectIncidentCorrelation(f.incident.id, f.opts);
  assert.equal(result.timeline.filter(row => ['logs_snapshot', 'dependency'].includes(row.kind)).length, 0);
  assert.ok(result.timeline.some(row => row.id === 'current-observation'), '历史故障证据仍保留');
  assert.match(result.gaps.join(' '), /撤管|纳管/);
  if (phase !== 'logs') assert.equal(f.calls.logs, 0);
});
test('节点在 Engine 查询期间变化，禁止继续读取 Compose 与日志', async () => {
  const f = fixture(); f.hooks.info = () => { f.host.updatedAt++; };
  const result = await collectIncidentCorrelation(f.incident.id, f.opts);
  assert.equal(f.calls.capture, 0); assert.equal(f.calls.logs, 0); assert.match(result.gaps.join(' '), /节点|变化/);
});
test('不挂载 Compose 时也核对日志抵达后的节点范围', async () => {
  const f = fixture(); f.project.editable = false; f.hooks.logs = () => { f.host.updatedAt++; };
  const result = await collectIncidentCorrelation(f.incident.id, f.opts);
  assert.equal(result.timeline.some(row => row.kind === 'logs_snapshot'), false); assert.match(result.gaps.join(' '), /节点|变化/);
});
test('关联日志保留最新尾部，完整快照脱敏后再截断', async () => {
  const f = fixture(), secret = 'synthetic-secret-' + 'x'.repeat(450), marker = 'LAST-REAL-FAILURE';
  f.opts.logs = async () => 'PASSWORD=' + secret + '\n' + 'old log\n'.repeat(3000) + secret + '\n' + marker;
  const result = await collectIncidentCorrelation(f.incident.id, f.opts), snapshot = result.timeline.find(row => row.kind === 'logs_snapshot');
  assert.ok(snapshot.data.logs.endsWith(marker)); assert.equal(snapshot.data.logs.includes(secret), false); assert.equal(snapshot.data.truncated, true); assert.ok(snapshot.data.logs.length <= 8000);
});
test('正常关联保留依赖与日志，并且锁能在完成后释放', async () => {
  const f = fixture();
  for (let index = 0; index < 2; index++) {
    const result = await collectIncidentCorrelation(f.incident.id, f.opts);
    assert.ok(result.timeline.some(row => row.kind === 'dependency')); assert.ok(result.timeline.some(row => row.kind === 'logs_snapshot'));
  }
  assert.equal(f.calls.logs, 2);
});
test('中途撤管丢弃已采集日志并停止后续容器读取', async () => {
  const f = fixture();
  f.project.containers.push({ id: f.host.id + '-web-2', service: 'web' }, { id: f.host.id + '-web-3', service: 'web' });
  f.opts.dockerForHost = () => ({ info: async () => ({ ID: 'synthetic-engine' }), getContainer: id => ({ inspect: async () => {
    f.calls.inspect++;
    if (f.calls.inspect === 2) setProjectPreference(f.project.id, { managed: false });
    return { Id: id, Config: { Labels: { 'com.docker.compose.project': f.project.projectName, 'com.docker.compose.service': 'web' } } };
  } }) });
  const result = await collectIncidentCorrelation(f.incident.id, f.opts);
  assert.equal(f.calls.logs, 1); assert.equal(f.calls.inspect, 2);
  assert.equal(result.timeline.some(row => row.kind === 'logs_snapshot' || row.kind === 'dependency'), false);
  assert.ok(result.timeline.some(row => row.id === 'current-observation'));
});
test('过大日志保留采集缺口而不返回未脱敏内容', async () => {
  const f = fixture(); f.opts.logs = async () => 'x'.repeat(2_000_001);
  const result = await collectIncidentCorrelation(f.incident.id, f.opts);
  assert.equal(result.timeline.some(row => row.kind === 'logs_snapshot'), false);
  assert.match(result.gaps.join(' '), /web 当前日志无法读取/);
  assert.ok(result.timeline.some(row => row.kind === 'dependency'));
});

import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import db, { setProjectPreference } from '../src/lib/db.js';
import { saveSreProfile, pauseSreProfile } from '../src/services/sre-profiles.js';
import { createProbeRunner, latestProbe } from '../src/services/sre-probes.js';

let sequence = 0;
async function fixture() {
  db.prepare('UPDATE sre_profiles SET enabled=0').run();
  const host = { id: 'probe-context-' + ++sequence, type: 'local', updatedAt: 1 }, project = { id: 'probe-app-' + sequence, hostId: host.id, managed: true, projectName: 'synthetic', containers: [{ service: 'web' }] };
  setProjectPreference(project.id, { managed: true });
  const deps = { hostForId: () => host, scan: async () => [project], dockerForHost: () => ({ info: async () => ({ ID: 'synthetic-engine' }) }) };
  const profile = await saveSreProfile({ hostId: host.id, projectId: project.id, serviceName: 'web', config: { url: 'http://127.0.0.1:1/health' } }, 'synthetic-admin', deps);
  let calls = 0;
  return { host, project, profile, deps, probe: async () => { calls++; return { outcome: 'good', statusCode: 200 }; }, calls: () => calls };
}
for (const mode of ['management', 'host', 'pause', 'stop']) test('探针在 Engine 查询期间范围失效后不再发出 HTTP：' + mode, async () => {
  const f = await fixture(); let active = true;
  const runner = createProbeRunner({ ...f.deps, probe: f.probe, dockerForHost: () => ({ info: async () => {
    if (mode === 'management') setProjectPreference(f.project.id, { managed: false });
    if (mode === 'host') f.host.updatedAt++;
    if (mode === 'pause') pauseSreProfile(f.profile.id);
    if (mode === 'stop') active = false;
    return { ID: 'synthetic-engine' };
  } }) });
  await runner.runOnce({ isCurrent: () => active }); assert.equal(f.calls(), 0);
  assert.notEqual(latestProbe(f.profile)?.outcome, 'good');
});
for (const mode of ['management', 'host']) test('HTTP 在途期间范围失效不能写入达标样本：' + mode, async () => {
  const f = await fixture();
  const runner = createProbeRunner({ ...f.deps, probe: async () => {
    if (mode === 'management') setProjectPreference(f.project.id, { managed: false }); else f.host.updatedAt++;
    return { outcome: 'good', statusCode: 200 };
  } });
  await runner.runOnce(); assert.notEqual(latestProbe(f.profile)?.outcome, 'good');
});
test('有效范围正常执行探针并保留成功证据', async () => {
  const f = await fixture(); await createProbeRunner({ ...f.deps, probe: f.probe }).runOnce();
  assert.equal(f.calls(), 1); assert.equal(latestProbe(f.profile).outcome, 'good');
});

import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import db, { setProjectPreference } from '../src/lib/db.js';
import { saveSreProfile, getSreProfile } from '../src/services/sre-profiles.js';
import { saveAutonomyPolicy, getAutonomyPolicy } from '../src/services/sre-autonomy.js';
import sreRoutes from '../src/routes/sre.js';

let sequence = 0;
async function fixture() {
  const project = { id: 'authorization-version-' + ++sequence, hostId: 'local', projectName: 'synthetic-app', managed: true, containers: [{ id: 'synthetic-container', service: 'web' }] };
  setProjectPreference(project.id, { managed: true });
  const deps = { scan: async () => [project], dockerForHost: () => ({ info: async () => ({ ID: 'synthetic-engine' }) }) };
  const profile = await saveSreProfile({ hostId: 'local', projectId: project.id, serviceName: 'web', config: { url: 'http://127.0.0.1:1/health' } }, 'synthetic-admin', deps);
  const intent = { version: 0, profileVersion: profile.version, enabled: true, confirm: 'ENABLE_AUTONOMY', expiresAt: Date.now() + 3600000, cooldownMs: 300000, maxDaily: 1 };
  return { profile, deps, intent };
}
test('首次自动授权也必须绑定用户审阅的目标版本', async () => {
  const { profile, deps, intent } = await fixture();
  await saveSreProfile({ ...profile, config: { ...profile.config, expectedStatus: 204 } }, 'synthetic-admin', deps);
  assert.equal(getAutonomyPolicy(profile.id), null);
  assert.throws(() => saveAutonomyPolicy(profile.id, intent), /目标.*版本|版本.*目标/);
  assert.equal(getAutonomyPolicy(profile.id), null);
});
test('缺少目标版本时禁止启用自动重启', async () => {
  const { profile, intent } = await fixture(); delete intent.profileVersion;
  assert.throws(() => saveAutonomyPolicy(profile.id, intent), /目标.*版本|版本.*目标/);
  assert.equal(getAutonomyPolicy(profile.id), null);
});
test('精确目标版本可授权，随后暂停授权无需目标版本', async () => {
  const { profile, intent } = await fixture();
  const policy = saveAutonomyPolicy(profile.id, intent);
  assert.equal(policy.profileVersion, profile.version); assert.equal(policy.enabled, true);
  const disabled = saveAutonomyPolicy(profile.id, { enabled: false, version: policy.version });
  assert.equal(disabled.enabled, false);
});
test('授权策略版本检查仍阻止旧策略覆盖', async () => {
  const { profile, intent } = await fixture(); saveAutonomyPolicy(profile.id, intent);
  assert.throws(() => saveAutonomyPolicy(profile.id, intent), /授权版本/);
});
test('HTTP 自动授权拒绝旧页面目标版本且保留零授权', async () => {
  const { profile, deps, intent } = await fixture();
  await saveSreProfile({ ...profile, config: { ...profile.config, failureThreshold: 4 } }, 'synthetic-admin', deps);
  const app = Fastify(); await app.register(sreRoutes, { prefix: '/sre' });
  try {
    const result = await app.inject({ method: 'PUT', url: '/sre/profiles/' + profile.id + '/autonomy', payload: intent });
    assert.equal(result.statusCode, 409, result.body); assert.equal(getAutonomyPolicy(profile.id), null);
    const accepted = await app.inject({ method: 'PUT', url: '/sre/profiles/' + profile.id + '/autonomy', payload: { ...intent, profileVersion: getSreProfile(profile.id).version } });
    assert.equal(accepted.statusCode, 200, accepted.body);
  } finally { await app.close(); }
});
test('扫描期间节点配置替换不能把旧项目目录保存到新节点身份', async () => {
  const host = { id: 'synthetic-host', type: 'local', updatedAt: 1 };
  const project = { id: 'scan-change-' + ++sequence, hostId: host.id, projectName: 'synthetic-app', managed: true, containers: [{ service: 'web' }] };
  setProjectPreference(project.id, { managed: true });
  await assert.rejects(saveSreProfile({ hostId: host.id, projectId: project.id, serviceName: 'web', config: { url: 'http://127.0.0.1:1/health' } }, 'synthetic-admin', {
    hostForId: () => host, scan: async () => { host.updatedAt++; return [project]; }, dockerForHost: () => ({ info: async () => ({ ID: 'replacement-engine' }) }),
  }), /节点|变化/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sre_profiles WHERE project_id=?').get(project.id).n, 0);
});

import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import db from '../src/lib/db.js';
import { listSreReleasePage } from '../src/services/sre-releases.js';
import sreRoutes from '../src/routes/sre.js';

function add(id, { status = 'succeeded', hostId = 'local', projectId = 'app', at = 1000, recipe = 'application-release-v1' } = {}) {
  db.prepare(`INSERT INTO sre_changes (id,status,host_id,project_id,profile_id,review_json,result_json,created_at,updated_at,expires_at,reviewed_by)
    VALUES(?,?,?,?,?,?,?, ?,?,?,?)`).run(id, status, hostId, projectId, 'profile', JSON.stringify({ recipe, projectName: 'fixture', services: [], order: [] }), '{}', at, at, at + 10000, 'fixture');
}
test.beforeEach(() => db.prepare('DELETE FROM sre_changes').run());
test('先筛选发布类型与节点项目，历史窗口外的旧未知和回退中记录优先返回', () => {
  add('old-unknown', { status: 'outcome_unknown', at: 1 }); add('rollback', { status: 'verifying_rollback', at: 2 });
  db.transaction(() => {
    for (let i = 0; i < 150; i++) {
      add('single-' + i, { recipe: 'single-service', at: 10000 + i });
      add('foreign-' + i, { hostId: 'other', at: 20000 + i });
      add('other-project-' + i, { projectId: 'another', at: 30000 + i });
      add('success-' + i, { at: 1000 + i });
    }
  })();
  const page = listSreReleasePage({ hostId: 'local', projectId: 'app' });
  assert.deepEqual(page.releases.slice(0, 3).map(row => row.id), ['old-unknown', 'rollback', 'success-149']);
  assert.equal(page.releases.length, 100); assert.equal(page.listing.truncated, true);
  assert.deepEqual(page.listing.scope, { hostId: 'local', projectId: 'app' });
  assert.ok(page.releases.every(row => row.hostId === 'local' && row.projectId === 'app' && row.review.recipe === 'application-release-v1'));
});
test('截断通过多读一条核对，恰好100条不误报；无范围保留全局只读列表', () => {
  for (let i = 0; i < 100; i++) add('r-' + i);
  assert.equal(listSreReleasePage().listing.truncated, false);
  add('r-100'); assert.equal(listSreReleasePage().listing.truncated, true);
  assert.deepEqual(listSreReleasePage({ hostId: 'missing', projectId: 'app' }).releases, []);
});
test('未知记录超过窗口仍有明确截断信号，不返回无界列表', () => {
  for (let i = 0; i < 102; i++) add('unknown-' + i, { status: 'outcome_unknown', at: i });
  const page = listSreReleasePage(); assert.equal(page.releases.length, 100); assert.equal(page.listing.truncated, true);
  assert.ok(page.releases.every(row => row.status === 'outcome_unknown'));
});
test('查询范围必须成对且参数化，非法范围不会降级到全局', async () => {
  add('local-only');
  for (const scope of [{ hostId: 'local' }, { projectId: 'app' }, { hostId: '', projectId: 'app' }, { hostId: ['local'], projectId: 'app' }]) {
    assert.throws(() => listSreReleasePage(scope), error => error.statusCode === 400);
  }
  assert.equal(listSreReleasePage({ hostId: "local' OR 1=1 --", projectId: 'app' }).releases.length, 0);
  const app = Fastify(); await app.register(sreRoutes, { prefix: '/sre' });
  try {
    for (const query of ['?hostId=local', '?projectId=app', '?hostId=&projectId=app']) {
      const response = await app.inject('/sre/releases' + query); assert.equal(response.statusCode, 400, response.body);
    }
    const response = await app.inject('/sre/releases?hostId=local&projectId=app');
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().releases[0].id, 'local-only'); assert.equal(response.json().listing.truncated, false);
    assert.match(response.json().releases[0].fingerprint, /^[a-f0-9]{64}$/);
  } finally { await app.close(); }
});

import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import db from '../src/lib/db.js';
import { runMigrations } from '../src/lib/db.js';

// Ensure service_metadata table exists (migration v44)
runMigrations(db);

const {
  getServiceMetadata,
  listServiceMetadata,
  upsertServiceMetadata,
  batchUpsertFromScanner,
  getDependencyGraph,
  getImpactAnalysis,
  inferImportance,
  updateDependenciesFromCompose,
} = await import('../src/services/service-metadata.js');

test('service-metadata: upsert creates new entry', () => {
  const result = upsertServiceMetadata({
    projectId: 'proj-1',
    serviceName: 'web',
    importance: 'high',
    businessDesc: 'Main web frontend',
    owner: 'team-a',
    tags: ['frontend', 'nginx'],
  });
  assert.ok(result);
  assert.equal(result.project_id, 'proj-1');
  assert.equal(result.service_name, 'web');
  assert.equal(result.importance, 'high');
  assert.equal(result.business_desc, 'Main web frontend');
});

test('service-metadata: upsert updates existing entry', () => {
  const result = upsertServiceMetadata({
    projectId: 'proj-1',
    serviceName: 'web',
    importance: 'critical',
    businessDesc: 'Updated description',
  });
  assert.equal(result.importance, 'critical');
  assert.equal(result.business_desc, 'Updated description');
});

test('service-metadata: upsert rejects missing projectId', () => {
  assert.throws(() => upsertServiceMetadata({ serviceName: 'web' }), /projectId and serviceName are required/);
});

test('service-metadata: upsert rejects invalid importance', () => {
  assert.throws(
    () => upsertServiceMetadata({ projectId: 'p1', serviceName: 'svc', importance: 'super-critical' }),
    /importance must be one of/
  );
});

test('service-metadata: getServiceMetadata returns null for unknown', () => {
  const result = getServiceMetadata('nonexistent', 'nope');
  assert.equal(result, null);
});

test('service-metadata: listServiceMetadata returns all entries for project', () => {
  upsertServiceMetadata({ projectId: 'proj-2', serviceName: 'db', importance: 'critical' });
  upsertServiceMetadata({ projectId: 'proj-2', serviceName: 'cache', importance: 'low' });
  upsertServiceMetadata({ projectId: 'proj-2', serviceName: 'api', importance: 'high' });
  const list = listServiceMetadata('proj-2');
  assert.ok(list.length >= 3);
  // Verify all expected services are present (ORDER BY importance DESC is alphabetical)
  const names = list.map(m => m.service_name);
  assert.ok(names.includes('db'));
  assert.ok(names.includes('cache'));
  assert.ok(names.includes('api'));
});

test('service-metadata: batchUpsertFromScanner creates entries for containers', () => {
  const projects = [
    {
      id: 'proj-scan-1',
      hostId: 'host-1',
      containers: [
        { service: 'web' },
        { service: 'api' },
        { service: 'web' }, // duplicate
        { service: '' }, // empty, skip
      ],
    },
  ];
  const result = batchUpsertFromScanner(projects);
  assert.equal(result.scanned, 1);
  assert.ok(result.newEntries >= 2, `expected >=2 new entries, got ${result.newEntries}`);
});

test('service-metadata: getDependencyGraph builds nodes and edges', () => {
  upsertServiceMetadata({ projectId: 'proj-3', serviceName: 'web' });
  upsertServiceMetadata({ projectId: 'proj-3', serviceName: 'api' });
  updateDependenciesFromCompose('proj-3', { web: ['api'] });

  const graph = getDependencyGraph('proj-3');
  assert.ok(graph.nodes.length >= 2);
  assert.ok(Array.isArray(graph.edges));
  // web depends on api
  const webNode = graph.nodes.find(n => n.id === 'web');
  assert.ok(webNode, 'web node should exist');
  assert.ok(webNode.deps.includes('api'), 'web should depend on api');
});

test('service-metadata: getImpactAnalysis finds affected services', () => {
  upsertServiceMetadata({ projectId: 'proj-4', serviceName: 'db', importance: 'critical' });
  upsertServiceMetadata({ projectId: 'proj-4', serviceName: 'api' });
  upsertServiceMetadata({ projectId: 'proj-4', serviceName: 'web' });
  updateDependenciesFromCompose('proj-4', { api: ['db'], web: ['api'] });

  const impact = getImpactAnalysis('db', 'proj-4');
  assert.equal(impact.service, 'db');
  // api depends on db, web depends on api → both affected
  assert.ok(impact.affectedServices.length >= 1);
});

test('service-metadata: inferImportance host network = critical', () => {
  assert.equal(inferImportance({ networkMode: 'host' }), 'critical');
});

test('service-metadata: inferImportance health + replicas = high', () => {
  assert.equal(inferImportance({ networkMode: 'bridge', health: 'healthy', replicas: 3 }), 'high');
});

test('service-metadata: inferImportance with ports = normal', () => {
  assert.equal(inferImportance({ networkMode: 'bridge', ports: ['80:80'] }), 'normal');
});

test('service-metadata: inferImportance no ports = low', () => {
  assert.equal(inferImportance({ networkMode: 'bridge' }), 'low');
});

test('service-metadata: updateDependenciesFromCompose merges without duplicates', () => {
  upsertServiceMetadata({ projectId: 'proj-5', serviceName: 'svc-a' });
  upsertServiceMetadata({ projectId: 'proj-5', serviceName: 'svc-b' });
  updateDependenciesFromCompose('proj-5', { 'svc-a': ['svc-b'] });
  updateDependenciesFromCompose('proj-5', { 'svc-a': ['svc-b'] }); // duplicate

  const meta = getServiceMetadata('proj-5', 'svc-a');
  const deps = JSON.parse(meta.auto_discovered_deps);
  assert.equal(deps.length, 1, 'should not create duplicate dependency');
});

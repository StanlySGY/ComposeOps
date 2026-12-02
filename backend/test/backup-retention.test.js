import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';

const directory = await mkdtemp('/tmp/composeops-backup-retention-');
process.env.DB_PATH = directory + '/test.db';
process.env.MAINTENANCE_DATA_DIR = directory + '/maintenance';
process.env.COMPOSEOPS_RUNNER_IMAGE = 'fixture:local';
const { buildBackupRetentionPreview, maintenanceOverview, refreshTasks, startSync, scheduleBackupRetention, saveRetentionPolicy, saveSyncTarget, prepareFullRestore } = await import('../src/services/container-maintenance.js');
const { catalog, mutateCatalog, seal } = await import('../src/services/maintenance-store.js');
const { default: docker } = await import('../src/services/docker.js');
const { default: db } = await import('../src/lib/db.js');
test.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
const targets = [{ id: 'remote-1', revision: 'revision-1', name: '异地副本', offsiteConfirmed: true }];
const preview = (backups, tasks = [], keep = 3) => buildBackupRetentionPreview(backups, tasks, keep, targets);

function workerLogs(result) {
  const payload = Buffer.from('COMPOSEOPS_RESULT:' + JSON.stringify({ status: 'success', result }) + '\n');
  const header = Buffer.alloc(8);
  header[0] = 1;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}


const backup = (id, createdAt, names = ['app'], verified = true) => ({
  id,
  names,
  hostId: 'local',
  engineId: 'engine-1',
  applicationIds: names,
  complete: true,
  fileVerified: true,
  createdAt: `2026-01-${String(createdAt).padStart(2, '0')}T00:00:00.000Z`,
  bytes: 100,
  ...(verified ? { remoteVerifiedTargets: [{ targetId: 'remote-1', targetRevision: 'revision-1', verification: 'download-sha256', verifiedAt: '2026-02-01T00:00:00.000Z' }] } : {}),
});

test('retention keeps the newest three backups for each application independently', () => {
  const rows = [backup('a1', 1), backup('a2', 2), backup('a3', 3), backup('a4', 4)];
  const result = preview(rows);
  assert.deepEqual(result.backups.filter((item) => item.eligible).map((item) => item.id), ['a1']);
  assert.equal(result.keepPerApplication, 3);
});

test('a multi-application backup is retained when it is among the newest three for any application', () => {
  const rows = [
    backup('shared', 1, ['app-a', 'app-b']),
    backup('a2', 2, ['app-a']), backup('a3', 3, ['app-a']), backup('a4', 4, ['app-a']),
    backup('b2', 2, ['app-b']), backup('b3', 3, ['app-b']),
  ];
  const result = preview(rows);
  assert.equal(result.backups.find((item) => item.id === 'shared').eligible, false);
});

test('missing remote verification or active sync/restore references fail closed', () => {
  const rows = [backup('eligible', 1), backup('unverified', 2, ['app'], false), backup('syncing', 3), backup('latest1', 4), backup('latest2', 5), backup('latest3', 6)];
  const tasks = [
    { hostId: 'local', action: 'sync', status: 'running', backupIds: ['syncing'] },
    { hostId: 'local', action: 'restore', status: 'interrupted', names: ['eligible'] },
  ];
  const result = preview(rows, tasks);
  assert.equal(result.backups.find((item) => item.id === 'eligible').eligible, false);
  assert.equal(result.backups.find((item) => item.id === 'unverified').eligible, false);
  assert.equal(result.backups.find((item) => item.id === 'syncing').eligible, false);
});

test('same display names on different applications, hosts and engines keep independent recovery points', () => {
  const oldest = backup('old', 1);
  const recent = [2, 3, 4].map((day) => backup('new-' + day, day));
  for (const scope of [{ applicationIds: ['other'] }, { hostId: 'other' }, { engineId: 'other' }]) {
    const result = preview([oldest, ...recent.map((row) => ({ ...row, ...scope }))]);
    assert.equal(result.backups.find((row) => row.id === 'old').eligible, false);
  }
});

test('legacy backups use durable scope evidence and preserve records whose scope is unknown', () => {
  const rows = [1, 2, 3, 4].map((day) => backup('backup-' + day, day));
  delete rows[0].applicationIds;
  delete rows[0].engineId;
  assert.equal(preview(rows).backups.find((row) => row.id === 'backup-1').eligible, false);
  const task = { id: 'backup-1', action: 'backup', hostId: 'local', engineId: 'engine-1', lockIds: ['app'] };
  assert.equal(preview(rows, [task]).backups.find((row) => row.id === 'backup-1').eligible, true);
  assert.equal(preview(rows, [{ ...task, hostId: 'other' }]).backups.find((row) => row.id === 'backup-1').eligible, false);
});

test('incomplete backups and invalid dates cannot displace verified local recovery points', () => {
  const rows = [1, 2, 3, 4].map((day) => backup('backup-' + day, day));
  for (const change of [{ complete: false }, { fileVerified: false }, { createdAt: 'invalid' }]) {
    const result = preview([...rows.slice(0, 3), { ...rows[3], ...change }]);
    assert.equal(result.backups.every((row) => !row.eligible), true);
  }
  assert.throws(() => preview(rows, [], 0), /正整数/);
  assert.throws(() => preview(rows, [], 1.5), /正整数/);
  const custom = preview(rows, [], 2);
  assert.equal(custom.backups.filter((row) => row.eligible).length, 2);
  assert.match(custom.backups[0].reasons.join(), /2 份/);
});

test('unknown legacy sync references protect the host until the task outcome is known', () => {
  const rows = [1, 2, 3, 4].map((day) => backup('backup-' + day, day));
  const task = { hostId: 'local', action: 'sync', status: 'interrupted' };
  assert.equal(preview(rows, [task]).backups.some((row) => row.eligible), false);
  assert.equal(preview(rows, [{ ...task, hostId: undefined, backupIds: ['backup-1'] }]).backups.some((row) => row.eligible), false);
  for (const change of [{ hostId: 'other' }, { test: true }, { status: 'success' }]) {
    assert.equal(preview(rows, [{ ...task, ...change }]).backups.filter((row) => row.eligible).length, 1);
  }
});

test('changed targets or unverified receipts never qualify as remote content verification', () => {
  const rows = [1, 2, 3, 4].map((day) => backup('backup-' + day, day));
  for (const change of [{ targetRevision: 'old' }, { targetId: 'removed' }, { verification: 'uploaded' }, { verifiedAt: 'invalid' }]) {
    const modified = { ...rows[0], remoteVerifiedTargets: [{ ...rows[0].remoteVerifiedTargets[0], ...change }] };
    assert.equal(preview([modified, ...rows.slice(1)]).backups.find((row) => row.id === modified.id).eligible, false);
  }
});

test('sync launches once, persists exact backup references and records only matching verification', async (t) => {
  let config;
  let launches = 0;
  let removed = 0;
  const worker = {
    id: 'worker',
    start: async () => {},
    exec: async () => ({
      start: async () => {
        const stream = new PassThrough();
        stream.on('data', (data) => { config = JSON.parse(data.toString()); });
        return stream;
      },
      inspect: async () => ({ ExitCode: 0 }),
    }),
    inspect: async () => ({ Config: { Labels: { 'composeops.maintenance': config.id, 'composeops.host': 'local' } }, State: { Running: false } }),
    logs: async () => workerLogs({ uploaded: ['requested', 'unrequested'], verification: 'download-sha256' }),
    wait: async () => ({ StatusCode: 0 }),
    remove: async () => { removed++; },
  };
  t.mock.method(docker, 'info', async () => ({ OSType: 'linux', ID: 'engine-1' }));
  t.mock.method(docker, 'getContainer', () => worker);
  t.mock.method(docker, 'createContainer', async () => { launches++; return worker; });
  mutateCatalog((state) => {
    state.tasks = [];
    state.targets = [{ ...targets[0], tested: true, credentials: seal({ password: 'fixture' }) }];
    state.backups = ['requested', 'unrequested'].map((id) => ({ ...backup(id, 1, ['app'], false), backupPath: '/backups/apps' }));
  });
  const task = await startSync({ targetId: 'remote-1', backupIds: ['requested'], hostId: 'local' });
  assert.equal(launches, 1);
  assert.equal(task.workerId, 'worker');
  assert.deepEqual(catalog().tasks[0].backupIds, ['requested']);
  assert.deepEqual(config.backups.map((row) => row.id), ['requested']);
  const result = await refreshTasks();
  assert.equal(result.tasks[0].status, 'success');
  assert.equal(result.backups[0].remoteVerifiedTargets[0].targetRevision, 'revision-1');
  assert.equal(result.backups[1].remoteVerifiedTargets, undefined);
  assert.equal(removed, 1);
  await refreshTasks();
  assert.equal(launches, 1);
});

test('target edits during sync invalidate the receipt while a connection test still completes normally', async (t) => {
  const task = { id: 'sync-1', hostId: 'local', engineId: 'engine-1', workerId: 'worker', targetId: 'remote-1', targetRevision: 'revision-1', backupIds: ['backup-1'], action: 'sync', status: 'running' };
  t.mock.method(docker, 'info', async () => ({ ID: 'engine-1' }));
  t.mock.method(docker, 'getContainer', () => ({
    inspect: async () => ({ Config: { Labels: { 'composeops.maintenance': task.id, 'composeops.host': 'local' } }, State: { Running: false } }),
    logs: async () => workerLogs({ uploaded: ['backup-1'], verification: 'download-sha256' }),
    wait: async () => ({ StatusCode: 0 }),
    remove: async () => {},
  }));
  mutateCatalog((state) => {
    state.tasks = [task];
    state.targets = [{ ...targets[0], revision: 'changed', tested: false }];
    state.backups = [backup('backup-1', 1, ['app'], false)];
  });
  const changed = await refreshTasks();
  assert.equal(changed.tasks[0].status, 'success');
  assert.equal(changed.backups[0].remoteVerifiedTargets, undefined);
  mutateCatalog((state) => {
    state.tasks = [{ ...task, test: true }];
    state.targets[0].revision = task.targetRevision;
  });
  const tested = await refreshTasks();
  assert.equal(tested.targets[0].tested, true);
  assert.equal(tested.backups[0].remoteVerifiedTargets, undefined);
});

test('maintenance overview preserves containers and limits retention rows to the active host', async (t) => {
  t.mock.method(docker, 'listContainers', async () => [{ Id: 'container-1', Names: ['/app-web'], Image: 'fixture:local', State: 'running', Labels: {} }]);
  mutateCatalog((state) => {
    state.tasks = [];
    state.targets = targets;
    state.backups = [backup('local-backup', 1), { ...backup('foreign-backup', 2), hostId: 'other' }];
  });
  const result = await maintenanceOverview();
  assert.equal(result.hostId, 'local');
  assert.equal(result.containers[0].name, 'app-web');
  assert.equal(result.settings.hostId, 'local');
  assert.deepEqual(result.retention.backups.map((row) => row.id), ['local-backup']);
});

test('已删除和部分清理副本不能挤掉应保留的三份，异地声明为必需', () => {
  const rows = [1, 2, 3, 4].map((day) => backup('backup-' + day, day));
  const result = preview([...rows.slice(0, 3), { ...rows[3], localState: 'deleted' }]);
  assert.equal(result.backups.length, 3);
  assert.ok(result.backups.every((row) => !row.eligible));
  assert.ok(preview([...rows.slice(0, 3), { ...rows[3], localState: 'partial' }]).backups.every((row) => !row.eligible));
  assert.ok(buildBackupRetentionPreview(rows, [], 3, [{ ...targets[0], offsiteConfirmed: false }]).backups.every((row) => !row.eligible));
});

test('自动清理持久登记后启动一次，阻止并发恢复/同步/目标变更，完成后保存删除证据', async (t) => {
  let config, containerOptions, launches = 0;
  let running = true;
  const worker = {
    id: 'retention-worker', start: async () => {},
    exec: async () => ({ start: async () => {
      const stream = new PassThrough();
      stream.on('data', (data) => { config = JSON.parse(data.toString()); });
      return stream;
    }, inspect: async () => ({ ExitCode: 0 }) }),
    inspect: async () => ({ Config: { Labels: { 'composeops.maintenance': config.id, 'composeops.host': 'local' } }, State: { Running: running } }),
    logs: async () => running ? Buffer.alloc(0) : workerLogs({ backupId: config.backup.id, localState: 'deleted', reclaimedBytes: 100, deletedFiles: ['data.tar.enc'], verification: 'download-sha256', verifiedAt: new Date().toISOString() }),
    wait: async () => ({ StatusCode: 0 }), remove: async () => {},
  };
  t.mock.method(docker, 'info', async () => ({ OSType: 'linux', ID: 'engine-1' }));
  t.mock.method(docker, 'getContainer', () => worker);
  t.mock.method(docker, 'createContainer', async (options) => {
    assert.equal(catalog().tasks[0].action, 'retention');
    assert.equal(catalog().tasks[0].workerId, null);
    containerOptions = options;
    launches++;
    return worker;
  });
  mutateCatalog((state) => {
    state.tasks = [];
    state.retentionPolicies = {};
    state.targets = [{ ...targets[0], tested: true, credentials: seal({ password: 'fixture' }) }];
    state.backups = [1, 2, 3, 4].map((day) => ({ ...backup(randomUUID(), day), backupPath: '/backups/apps' }));
  });
  await scheduleBackupRetention();
  assert.equal(launches, 0);
  assert.throws(() => saveRetentionPolicy({ expectedHostId: 'foreign', enabled: true, confirmed: true }), /节点/);
  assert.throws(() => saveRetentionPolicy({ expectedHostId: 'local', enabled: true }), /确认/);
  saveRetentionPolicy({ expectedHostId: 'local', enabled: true, confirmed: true });
  await Promise.all([scheduleBackupRetention(), scheduleBackupRetention()]);
  assert.equal(launches, 1);
  assert.equal(config.mode, 'retention');
  assert.equal(config.retained.length, 3);
  assert.equal(containerOptions.HostConfig.Mounts.length, 4);
  assert.equal(containerOptions.HostConfig.Mounts.filter((m) => !m.ReadOnly).length, 1);
  assert.ok(containerOptions.HostConfig.Mounts.every((m) => m.Source !== '/' && !m.Source.includes('docker.sock')));
  await assert.rejects(startSync({ targetId: 'remote-1', backupIds: [config.backup.id] }), /清理/);
  await assert.rejects(prepareFullRestore({ backupId: config.backup.id, expectedHostId: 'local', destination: '/restored' }), /清理/);
  assert.throws(() => saveSyncTarget({ id: 'remote-1' }), /清理/);
  await refreshTasks();
  assert.equal(catalog().tasks[0].status, 'running');
  running = false;
  await refreshTasks();
  assert.equal(catalog().tasks[0].status, 'success');
  assert.equal(catalog().backups.find((b) => b.id === config.backup.id).localState, 'deleted');
  await scheduleBackupRetention();
  assert.equal(launches, 1);
});

test('重启后中断清理和缺少结果的失败均阻止重放与同步', async (t) => {
  t.mock.method(docker, 'info', async () => ({ OSType: 'linux', ID: 'engine-1' }));
  t.mock.method(docker, 'getContainer', () => ({ inspect: async () => ({ Image: 'fixture:local' }) }));
  for (const status of ['interrupted', 'failed']) {
    mutateCatalog((state) => {
      state.tasks = [{ id: randomUUID(), action: 'retention', hostId: 'local', targetId: 'remote-1', backupIds: ['backup-1'], status }];
    });
    await assert.rejects(startSync({ targetId: 'remote-1', backupIds: ['backup-1'] }), /清理/);
    await scheduleBackupRetention();
    assert.equal(catalog().tasks.length, 1);
  }
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'composeops-volume-outcomes-'));
process.env.DB_PATH = path.join(root, 'fixture.db');
const { default: db, setSetting, addVolumeBackup, getVolumeBackup, listVolumeBackups } = await import('../src/lib/db.js');
const { createVolumeBackup, restoreVolumeBackup, verifyVolumeBackup, deleteVolumeBackup } = await import('../src/services/volume-backup.js');
const { getActivityDocker } = await import('../src/services/docker-hosts.js');
const docker = getActivityDocker();
setSetting('backup.volume_dir', root);
const composeFile = path.join(root, 'compose.yaml');
fs.writeFileSync(composeFile, 'services:\n  app:\n    image: busybox:1.36\n    volumes: [data:/data]\nvolumes:\n  data:\n    external: true\n    name: outcome-volume\n');
const project = { id: 'outcome-project', projectName: 'outcome-project', composeMode: 'direct', workingDir: root, composeFiles: [composeFile] };
const { dockerCapacity } = await import('../src/services/docker-capacity.js');
test.beforeEach(t => {
  t.mock.method(dockerCapacity, 'prepare', async (_host, targets) => ({
    engineId: 'fixture-engine', assertCurrent: async () => {},
    collect: async () => targets.map(target => ({ purpose: target.purpose, bytes: target.bytes || 1024,
      measuredBytes: 1024, sample: { machineId: 'a'.repeat(32), fsid: '1234', fsType: 'ef53', device: '1', inode: '2',
        path: '/fixture', availableBytes: 100 * 1024 ** 3, collectedAt: Date.now(), complete: true } })),
  }));
});
test.after(async () => { await import('../src/services/event-router.js'); await new Promise(resolve => setImmediate(resolve)); db.close(); fs.rmSync(root, { recursive: true, force: true }); });

function frame(text) {
  const body = Buffer.from(text), header = Buffer.alloc(8);
  header[0] = 1; header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}
function helpers(t, { restoreCode = 0, cleanupFailure = false, corrupt = false } = {}) {
  const commands = [], removed = [];
  t.mock.method(docker, 'getImage', () => ({ inspect: async () => ({}) }));
  t.mock.method(docker, 'listVolumes', async () => ({ Volumes: [{ Name: 'outcome-volume' }] }));
  t.mock.method(docker, 'createVolume', async () => ({}));
  t.mock.method(docker, 'getVolume', name => ({ remove: async () => { if (cleanupFailure) throw new Error('volume busy'); removed.push(name); } }));
  t.mock.method(docker, 'createContainer', async options => {
    const command = options.Cmd[2]; commands.push(command);
    const listing = command.startsWith('tar tzf');
    const extraction = command.includes('tar xzf') && !command.includes('snapshot_ready=0');
    const restore = command.includes('snapshot_ready=0');
    return { id: `outcome-helper-${commands.length}`, start: async () => {},
      wait: async () => ({ StatusCode: listing && corrupt ? 2 : restore ? restoreCode : 0 }),
      logs: async () => frame(listing ? (corrupt ? 'archive CRC mismatch\n' : '2\n') : extraction ? '1\n4K\n' : restore ? 'restore I/O failed\n' : '128\n'),
      remove: async () => {} };
  });
  return { commands, removed };
}
function fault(t, table, { when = '', operation = 'INSERT', name = 'recording_fault' } = {}) {
  db.exec(`CREATE TRIGGER ${name} BEFORE ${operation} ON ${table} ${when ? `WHEN ${when}` : ''} BEGIN SELECT RAISE(ABORT, 'injected record failure PASSWORD=fixture-private'); END`);
  t.after(() => db.exec(`DROP TRIGGER IF EXISTS ${name}`));
}
function backup(suffix) {
  return addVolumeBackup({ projectId: `${project.id}-${suffix}`, projectName: project.projectName, volume: 'outcome-volume', file: `${suffix}.tar.gz`, bytes: 128, host: 'local' });
}
function assertWarning(result, code) {
  assert.ok(result.warnings?.some(warning => warning.code === code));
  assert.doesNotMatch(JSON.stringify(result.warnings), /fixture-private|injected record failure/);
}

for (const [table, code] of [['operation_history', 'operation_not_recorded'], ['event_records', 'event_not_recorded']]) {
  test(`已保存的卷备份不因 ${table} 写失败而报整体失败`, async t => {
    const { commands } = helpers(t);
    fault(t, table);
    const result = await createVolumeBackup(project, 'outcome-volume');
    assert.ok(getVolumeBackup(result.id)); assert.equal(commands.length, 1);
    assertWarning(result, code);
    const other = table === 'event_records' ? 'operation_history' : 'event_records';
    assert.ok(db.prepare(`SELECT count(*) AS n FROM ${other}`).get().n, '另外一种次要记录仍应独立尝试');
  });
}
test('备份主记录失败仍拒绝成功，并清理本次新归档', async t => {
  const { commands } = helpers(t);
  const before = listVolumeBackups(project.id).length;
  fault(t, 'volume_backups');
  await assert.rejects(createVolumeBackup(project, 'outcome-volume'), /injected record failure/);
  assert.equal(listVolumeBackups(project.id).length, before);
  assert.equal(commands.length, 2); assert.match(commands[1], /^rm -f/);
});
test('超限旧备份清理失败保留记录，并返回已完成新备份和留存警告', async t => {
  helpers(t);
  const retentionProject = { ...project, id: 'retention-outcomes' };
  for (let i = 0; i < 21; i++) addVolumeBackup({ projectId: retentionProject.id, projectName: project.projectName, volume: 'outcome-volume', file: `stale-${i}.tar.gz`, host: 'local' });
  fault(t, 'volume_backups', { operation: 'DELETE' });
  const result = await createVolumeBackup(retentionProject, 'outcome-volume');
  assert.ok(getVolumeBackup(result.id)); assert.equal(listVolumeBackups(retentionProject.id).length, 22);
  assertWarning(result, 'retention_incomplete');
  assert.equal(result.warnings.filter(w => w.code === 'retention_incomplete').length, 1, '批量旧记录故障应合并提示');
});
test('删除完成后历史记录失败，不得诱导再次删除', async t => {
  const id = backup('delete'); helpers(t); fault(t, 'operation_history');
  const result = await deleteVolumeBackup(id);
  assert.equal(result.ok, true); assert.equal(getVolumeBackup(id), null); assertWarning(result, 'operation_not_recorded');
});
test('删除主记录失败不得返回已完成', async t => {
  const id = backup('delete-primary'); helpers(t); fault(t, 'volume_backups', { operation: 'DELETE' });
  await assert.rejects(deleteVolumeBackup(id), /injected record failure/); assert.ok(getVolumeBackup(id));
});
for (const table of ['operation_history', 'event_records']) {
  test(`验证已保存且临时卷已清理时，${table} 故障仅为警告`, async t => {
    const id = backup(`verify-${table}`), { removed } = helpers(t); fault(t, table);
    const result = await verifyVolumeBackup(id);
    assert.equal(result.ok, true); assert.equal(result.cleanup, 'removed'); assert.equal(removed.length, 1);
    assert.equal(getVolumeBackup(id).verifyStatus, 'verified');
    assertWarning(result, table === 'event_records' ? 'event_not_recorded' : 'operation_not_recorded');
  });
}
test('验证结果主记录失败仍拒绝成功并清理临时卷', async t => {
  const id = backup('verify-primary'), { removed } = helpers(t);
  fault(t, 'volume_backups', { operation: 'UPDATE' });
  await assert.rejects(verifyVolumeBackup(id), /演练结果未能保存/);
  assert.notEqual(getVolumeBackup(id).verifyStatus, 'verified'); assert.equal(removed.length, 1);
});
test('损坏归档的真实错误不会被失败记录异常替换', async t => {
  const id = backup('corrupt'), { commands } = helpers(t, { corrupt: true });
  fault(t, 'operation_history'); fault(t, 'event_records', { name: 'event_fault' });
  await assert.rejects(verifyVolumeBackup(id), error => /备份已损坏.*CRC mismatch/.test(error.message));
  assert.equal(commands.length, 1); assert.equal(getVolumeBackup(id).verifyStatus, 'failed');
});
test('临时卷清理失败仍报告清理失败，即便事件和操作历史均不可用', async t => {
  const id = backup('cleanup'), { removed } = helpers(t, { cleanupFailure: true });
  fault(t, 'operation_history'); fault(t, 'event_records', { name: 'event_fault' });
  await assert.rejects(verifyVolumeBackup(id), error => error.cleanupFailed === true && /隔离恢复卷清理失败/.test(error.message));
  assert.equal(removed.length, 0); assert.equal(getVolumeBackup(id).verifyStatus, 'failed');
});
test('恢复已完成时历史异常只能提示警告，不会重新执行恢复', async t => {
  const id = backup('restore'), { commands } = helpers(t);
  fault(t, 'operation_history');
  const result = await restoreVolumeBackup(id);
  assert.equal(result.ok, true); assert.equal(result.replaced, true); assertWarning(result, 'operation_not_recorded');
  assert.equal(commands.filter(command => command.includes('snapshot_ready=0')).length, 1);
});
test('真实恢复失败保留原始原因，操作历史异常不能遮盖错误', async t => {
  const id = backup('restore-failure'), { commands } = helpers(t, { restoreCode: 3 });
  fault(t, 'operation_history', { when: "NEW.action='volume.restore'" });
  await assert.rejects(restoreVolumeBackup(id), /卷恢复失败\(exit 3\).*restore I\/O failed/);
  assert.equal(commands.filter(command => command.includes('snapshot_ready=0')).length, 1);
});

// Run with a built panel image: node scripts/volume-backup-recursion-integration.mjs IMAGE
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const inside = process.argv[2] === '--fixture';
if (inside) {
  const { mkdirSync, writeFileSync, readdirSync, symlinkSync } = await import('node:fs');
  const { createVolumeBackup, restoreVolumeBackup, verifyVolumeBackup, deleteVolumeBackup } = await import('/app/backend/src/services/volume-backup.js');
  const { setSetting, addVolumeBackup, listVolumeBackups, getVolumeBackup } = await import('/app/backend/src/lib/db.js');
  const data = '/app/backend/data', legacy = data + '/volume-backups';
  const volume = process.env.FIXTURE_VOLUME, store = process.env.COMPOSEOPS_VOLUME_BACKUP_VOLUME;
  writeFileSync('/tmp/compose.yaml', 'services:\n  app:\n    image: busybox:1.36\n    volumes: [data:/data]\nvolumes:\n  data:\n    external: true\n    name: ' + volume + '\n');
  const project = { id: volume, projectName: volume, composeMode: 'direct', workingDir: '/tmp', composeFiles: ['/tmp/compose.yaml'] };
  mkdirSync(legacy);
  writeFileSync(legacy + '/old.tar.gz', randomBytes(512 * 1024));
  writeFileSync(legacy + '/.composeops-volume-interrupted.partial', randomBytes(256 * 1024));
  writeFileSync(data + '/payload', randomBytes(64 * 1024));
  mkdirSync(data + '/business/volume-backups', { recursive: true });
  writeFileSync(data + '/business/volume-backups/keep', 'business file');
  const sizes = [];
  let first;
  for (let i = 0; i < 3; i++) {
    const saved = await createVolumeBackup(project, volume);
    first ||= saved;
    sizes.push(saved.bytes);
    assert.equal(getVolumeBackup(saved.id).archiveDir, 'volume:' + store);
    const contents = execFileSync('tar', ['tzf', '/archive/' + saved.file], { encoding: 'utf8' }).trim().split('\n');
    assert.ok(contents.includes('./payload') && contents.includes('./business/volume-backups/keep'));
    assert.ok(!contents.some(entry => entry.startsWith('./volume-backups')));
  }
  assert.ok(sizes.every(bytes => bytes >= 65536 && bytes < 68 * 1024));
  assert.ok(Math.max(...sizes) - Math.min(...sizes) < 512);
  assert.equal((await verifyVolumeBackup(first.id)).files, 2);
  await assert.rejects(restoreVolumeBackup(first.id), /含旧版卷备份/);

  symlinkSync('volume-backups', data + '/alias');
  for (const dir of [legacy, data, data + '/alias']) {
    setSetting('backup.volume_dir.local', dir);
    await assert.rejects(createVolumeBackup(project, volume), err => err.statusCode === 409 && /重叠/.test(err.message));
    assert.equal(listVolumeBackups(project.id).length, 3);
  }
  const old = addVolumeBackup({ projectId: project.id, projectName: volume, volume, file: 'old.tar.gz', archiveDir: legacy });
  await assert.rejects(restoreVolumeBackup(old), /重叠/);
  assert.equal(getVolumeBackup(old).verifyStatus, '');
  assert.deepEqual(readdirSync(legacy).sort(), ['.composeops-volume-interrupted.partial', 'old.tar.gz']);
  assert.equal(readFileSync(data + '/payload').length, 65536);
  const { default: Fastify } = await import('/app/node_modules/fastify/fastify.js');
  const { default: routes } = await import('/app/backend/src/routes/ops.js');
  const app = Fastify();
  try {
    await app.register(routes);
    const download = await app.inject({ method: 'GET', url: '/storage/volume-backups/' + first.id + '/download' });
    assert.equal(download.statusCode, 200);
    assert.deepEqual(download.rawPayload, readFileSync('/archive/' + first.file));
  } finally { await app.close(); }
  await deleteVolumeBackup(first.id);
  assert.equal(readdirSync('/archive').length, 2);
  console.log(JSON.stringify({ archiveBytes: sizes, previousFilesPreserved: 2, overlappingPathsRejected: 3, isolatedRestoreVerified: true }));
} else {
  const image = process.argv[2];
  assert.ok(image, 'Pass the panel image to test');
  const id = 'co-recursion-' + randomBytes(10).toString('hex');
  const volumes = [id + '-data', id + '-archives'];
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120000 });
  const created = [];
  try {
    for (const volume of volumes) {
      docker('volume', 'create', '--label', 'composeops.fixture=' + id, volume);
      created.push(volume);
    }
    const output = docker('run', '--rm', '--name', id, '--network', 'none',
      '-e', 'DB_PATH=/tmp/fixture.db', '-e', 'FIXTURE_VOLUME=' + volumes[0], '-e', 'COMPOSEOPS_VOLUME_BACKUP_VOLUME=' + volumes[1],
      '-v', volumes[0] + ':/app/backend/data', '-v', volumes[1] + ':/archive:ro', '-v', '/var/run/docker.sock:/var/run/docker.sock',
      '-v', process.argv[1] + ':/tmp/recursion.mjs:ro', image, 'node', '/tmp/recursion.mjs', '--fixture');
    const { checkArchiveMounts, limitArchiveSize } = await import('../backend/src/services/volume-archive-guard.js');
    const check = (mountArgs, cmd, expected) => assert.throws(
      () => docker('run', '--rm', '--network', 'none', ...mountArgs, 'busybox:1.36', 'sh', '-ec', cmd),
      error => error.status === expected
    );
    check(['--tmpfs', '/backup:size=8m'], limitArchiveSize, 82);
    check(['-v', volumes[0] + ':/backup:ro', '-v', docker('volume', 'inspect', '--format', '{{.Mountpoint}}', volumes[0]).trim() + '/business:/src:ro'], checkArchiveMounts, 80);
    console.log(output.trim().split('\n').at(-1));
  } finally {
    for (const name of created) {
      assert.equal(docker('volume', 'inspect', '--format', '{{index .Labels "composeops.fixture"}}', name).trim(), id);
      docker('volume', 'rm', name);
    }
  }
}

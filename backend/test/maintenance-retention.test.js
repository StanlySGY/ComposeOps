import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, symlink, link, rename, lstat } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
import { encryptArtifact } from '../src/services/maintenance-archive.js';
import { runRetention } from '../src/services/maintenance-retention.js';
import { Drive115 } from '../src/services/maintenance-115.js';

async function fixture(t) {
  const root = await mkdtemp('/tmp/composeops-retention-worker-');
  const output = path.join(root, 'backup'), retainedRoot = path.join(root, 'retained');
  await mkdir(output);
  await mkdir(retainedRoot);
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = randomBytes(32), backups = [];
  for (let i = 0; i < 4; i++) {
    const id = randomUUID();
    const directory = i ? path.join(retainedRoot, String(i - 1)) : path.join(output, id);
    await mkdir(directory);
    const data = { ...await encryptArtifact('test application data', path.join(directory, 'data.tar.enc'), key), file: 'data.tar.enc', kind: 'volume' };
    const manifest = { id, hostId: 'local', engineId: 'engine-1', type: 'full', projects: [{ id: 'app' }], containers: [], artifacts: [data] };
    const manifestArtifact = { ...await encryptArtifact(JSON.stringify(manifest), path.join(directory, 'manifest.json.enc'), key), file: 'manifest.json.enc', kind: 'manifest' };
    const receipt = { id, type: 'full', complete: true, fileVerified: true, artifacts: [data, manifestArtifact], createdAt: `2026-12-0${i + 1}T00:00:00.000Z` };
    await writeFile(path.join(directory, 'receipt.json'), JSON.stringify(receipt));
    await writeFile(path.join(directory, 'journal.json'), JSON.stringify({ resumeIds: [] }));
    backups.push({ ...receipt, hostId: 'local', engineId: 'engine-1', applicationIds: ['app'] });
  }
  const files = new Map(), requests = [];
  const remoteRoot = '/archives/local/' + backups[0].id;
  for (const name of ['data.tar.enc', 'manifest.json.enc', 'receipt.json'])
    files.set(remoteRoot + '/' + name, await readFile(path.join(output, backups[0].id, name)));
  let onRead = () => {};
  const server = http.createServer(async (req, res) => {
    requests.push({ method: req.method, url: req.url });
    await onRead(req);
    if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
    const content = files.get(req.url);
    res.writeHead(content ? 200 : 404);
    res.end(content);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const config = { id: randomUUID(), key: key.toString('base64'), backup: backups[0], retained: backups.slice(1),
    target: { type: 'webdav', url: `http://127.0.0.1:${server.address().port}`, remotePath: '/archives', user: 'fixture', credentials: { password: 'fixture' }, offsiteConfirmed: true } };
  return { root, output, retainedRoot, config, files, requests, setOnRead: (fn) => { onRead = fn; },
    directory: path.join(output, backups[0].id), options: { output, retainedRoot } };
}

test('真实加密归档与 HTTP 异地复核后只删除旧副本，保留三份完整副本', async (t) => {
  const f = await fixture(t);
  const result = await runRetention(f.config, f.options);
  assert.equal(result.error, undefined);
  assert.equal(result.localState, 'deleted');
  assert.equal(result.deletedFiles.length, 4);
  assert.ok(result.reclaimedBytes > 0);
  assert.deepEqual(await readdir(f.output), []);
  assert.equal((await readdir(f.retainedRoot)).length, 3);
  assert.equal(f.requests.length, 3);
  assert.ok(f.requests.every((request) => request.method === 'GET'));
  const repeated = await runRetention(f.config, f.options);
  assert.equal(repeated.localState, 'retained');
  assert.ok(repeated.error);
  assert.equal(f.requests.length, 3);
});

for (const change of ['missing', 'corrupt', 'oversized']) {
  test(`异地副本 ${change} 时保留全部本地文件`, async (t) => {
    const f = await fixture(t), key = [...f.files.keys()][0];
    if (change === 'missing') f.files.delete(key);
    else f.files.set(key, Buffer.alloc(f.files.get(key).length + (change === 'oversized' ? 1 : 0)));
    const result = await runRetention(f.config, f.options);
    assert.equal(result.localState, 'retained');
    assert.ok(result.error);
    assert.equal((await readdir(f.directory)).length, 4);
  });
}

for (const change of ['extra', 'symlink', 'hardlink', 'retained-missing', 'retained-corrupt', 'scope', 'journal', 'unconfirmed']) {
  test(`本地安全检查 ${change} 失败时不请求远端或删除文件`, async (t) => {
    const f = await fixture(t);
    const file = path.join(f.directory, 'data.tar.enc');
    if (change === 'extra') await writeFile(path.join(f.directory, 'unexpected.txt'), 'keep');
    if (change === 'symlink') { await rename(file, path.join(f.root, 'original')); await symlink(path.join(f.root, 'original'), file); }
    if (change === 'hardlink') await link(file, path.join(f.root, 'extra-link'));
    if (change === 'retained-missing') await rm(path.join(f.retainedRoot, '0'), { recursive: true });
    if (change === 'retained-corrupt') await writeFile(path.join(f.retainedRoot, '0', 'data.tar.enc'), 'changed');
    if (change === 'scope') f.config.backup.applicationIds = ['wrong-app'];
    if (change === 'journal') await writeFile(path.join(f.directory, 'journal.json'), JSON.stringify({ resumeIds: ['app'] }));
    if (change === 'unconfirmed') f.config.target.offsiteConfirmed = false;
    const result = await runRetention(f.config, f.options);
    assert.equal(result.localState, 'retained');
    assert.ok(result.error);
    assert.equal(f.requests.length, 0);
    assert.ok((await lstat(f.directory)).isDirectory());
  });
}

test('远端校验期间替换目录时拒绝清理新旧目录', async (t) => {
  const f = await fixture(t);
  let replaced = false;
  f.setOnRead(async () => {
    if (replaced) return;
    replaced = true;
    await rename(f.directory, f.directory + '-original');
    await mkdir(f.directory);
    await writeFile(path.join(f.directory, 'important'), 'keep');
  });
  const result = await runRetention(f.config, f.options);
  assert.equal(result.localState, 'retained');
  assert.equal(await readFile(path.join(f.directory, 'important'), 'utf8'), 'keep');
  assert.equal((await readdir(f.directory + '-original')).length, 4);
});

test('删除开始后文件变化时保留部分结果和隔离目录，失败不能冒充完成', async (t) => {
  const f = await fixture(t);
  const result = await runRetention(f.config, { ...f.options, emit(event) {
    if (event.result?.localState === 'partial') {
      // 同步创建额外条目，用最终 rmdir 失败模拟删除后的文件系统错误。
      const fs = process.getBuiltinModule('fs');
      fs.writeFileSync(path.join(f.output, '.retention-' + f.config.id, 'backup', 'external'), 'keep');
    }
  } });
  assert.equal(result.localState, 'partial');
  assert.equal(result.deletedFiles.length, 4);
  assert.ok(result.error);
  assert.equal(await readFile(path.join(f.output, '.retention-' + f.config.id, 'backup', 'external'), 'utf8'), 'keep');
});

test('115 只查询现有目录及精确 SHA1/大小，缺失与同名冲突均拒绝', async () => {
  const drive = new Drive115({});
  const rows = [{ fn: 'archive', fc: '1', sha1: 'ABCD', fs: '10' }];
  drive.files = async () => rows;
  drive.call = async () => { throw new Error('不应创建或上传'); };
  await drive.verify('archive', '10', { sha1: 'abcd', bytes: 10 });
  rows.push({ ...rows[0] });
  await assert.rejects(drive.verify('archive', '10', { sha1: 'abcd', bytes: 10 }));
  rows.splice(0);
  await assert.rejects(drive.existingDirectory('/missing'), /不存在/);
});

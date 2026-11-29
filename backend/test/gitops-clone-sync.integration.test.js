import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve, sep, join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

const tempDir = mkdtempSync(join(tmpdir(), 'composeops-gitops-e2e-'));
process.env.DB_PATH = join(tempDir, 'test.db');

const { addGitOpsRepo, deleteGitOpsRepo, getGitOpsHistory, listGitOpsRepos, rollbackGitOpsRepo, syncGitOpsRepo, updateGitOpsRepo } = await import('../src/services/gitops.js');

const gitEnv = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '',
  NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
};

function git(args, cwd = tempDir) {
  return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolveValue) => { resolvePromise = resolveValue; });
  return { promise, resolve: resolvePromise };
}

const httpRoot = join(tempDir, 'http-root');
const bareRepo = join(httpRoot, 'repo.git');
const seedRepo = join(tempDir, 'seed');
mkdirSync(httpRoot, { recursive: true });
git(['init', '--bare', '--initial-branch=main', bareRepo]);
git(['init', '--initial-branch=main', seedRepo]);
git(['config', 'user.name', 'ComposeOps Integration'], seedRepo);
git(['config', 'user.email', 'composeops-integration@example.invalid'], seedRepo);
writeFileSync(join(seedRepo, 'release.txt'), 'release-1\n');
git(['add', 'release.txt'], seedRepo);
git(['commit', '-m', 'release 1'], seedRepo);
git(['remote', 'add', 'origin', bareRepo], seedRepo);
git(['push', 'origin', 'main'], seedRepo);
git(['--git-dir', bareRepo, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
git(['--git-dir', bareRepo, 'update-server-info']);

let pendingInfoGate = null;
const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
  if (pendingInfoGate && pathname.endsWith('/info/refs')) {
    const gate = pendingInfoGate;
    pendingInfoGate = null;
    gate.requested.resolve();
    await gate.release.promise;
  }
  const filePath = resolve(httpRoot, '.' + pathname);
  if (filePath !== httpRoot && !filePath.startsWith(httpRoot + sep)) {
    response.writeHead(404).end();
    return;
  }
  const stream = createReadStream(filePath);
  stream.on('error', () => response.writeHead(404).end());
  stream.pipe(response);
});

await new Promise((resolveListen, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolveListen);
});
const address = server.address();
const remoteUrl = 'http://127.0.0.1:' + address.port + '/repo.git';

function addTestRepo(suffix, branch = 'main') {
  return addGitOpsRepo({
    name: 'integration-' + suffix,
    url: remoteUrl,
    branch,
    localPath: join(tempDir, 'checkout-' + suffix),
    projectId: 'integration-' + suffix,
    autoSync: false,
  });
}

test.after(async () => {
  await new Promise((resolveClose) => server.close(resolveClose));
  rmSync(tempDir, { recursive: true, force: true });
});

test('gitops integration: HTTP clone, no-op sync, remote commit sync and history', async () => {
  const repo = addTestRepo('clone-sync');
  const first = await syncGitOpsRepo(repo.id);
  assert.equal(first.ok, true);
  assert.equal(first.hasChanges, false, 'first clone establishes the baseline rather than reporting a new update');
  assert.equal(readFileSync(join(repo.localPath, 'release.txt'), 'utf8'), 'release-1\n');
  assert.equal(listGitOpsRepos().find((item) => item.id === repo.id).lastCommit, first.commit);

  const noChange = await syncGitOpsRepo(repo.id);
  assert.equal(noChange.hasChanges, false, 'syncing the same remote commit must not report an update');
  assert.equal(noChange.commit, first.commit);

  writeFileSync(join(seedRepo, 'release.txt'), 'release-2\n');
  writeFileSync(join(seedRepo, 'notes.txt'), 'new remote file\n');
  git(['add', 'release.txt', 'notes.txt'], seedRepo);
  git(['commit', '-m', 'release 2'], seedRepo);
  git(['push', 'origin', 'main'], seedRepo);
  git(['--git-dir', bareRepo, 'update-server-info']);

  const updated = await syncGitOpsRepo(repo.id);
  assert.equal(updated.hasChanges, true, 'new remote commit must be reported to the UI');
  assert.notEqual(updated.commit, first.commit);
  assert.equal(readFileSync(join(repo.localPath, 'release.txt'), 'utf8'), 'release-2\n');
  assert.equal(readFileSync(join(repo.localPath, 'notes.txt'), 'utf8'), 'new remote file\n');
  const history = await getGitOpsHistory(repo.id, 10);
  assert.equal(history.commits.length, 2);
  assert.equal(history.commits[0].hash, updated.commit);
  assert.equal(history.commits[0].message, 'release 2');
});

test('gitops integration: same-repository sync, rollback, update and delete are mutually exclusive', async () => {
  const repo = addTestRepo('locking');
  const requested = deferred();
  const release = deferred();
  pendingInfoGate = { requested, release };

  const firstSync = syncGitOpsRepo(repo.id);
  await requested.promise;
  await assert.rejects(syncGitOpsRepo(repo.id), (error) => error.statusCode === 409 && error.code === 'GITOPS_OPERATION_IN_PROGRESS');
  await assert.rejects(rollbackGitOpsRepo(repo.id, '0123456789012345678901234567890123456789'), (error) => error.statusCode === 409 && error.code === 'GITOPS_OPERATION_IN_PROGRESS');
  assert.throws(() => updateGitOpsRepo(repo.id, { name: 'raced-update' }), (error) => error.statusCode === 409 && error.code === 'GITOPS_OPERATION_IN_PROGRESS');
  assert.throws(() => deleteGitOpsRepo(repo.id), (error) => error.statusCode === 409 && error.code === 'GITOPS_OPERATION_IN_PROGRESS');
  const parallelRepo = addTestRepo('parallel-config-add');

  release.resolve();
  const result = await firstSync;
  assert.equal(result.ok, true);
  assert.equal(listGitOpsRepos().some((item) => item.id === repo.id), true);
  assert.equal(listGitOpsRepos().some((item) => item.id === parallelRepo.id), true, 'sync state write must preserve other repository configuration added in parallel');
});

test('gitops integration: sync reattaches the configured branch after branch changes and rollback', async () => {
  const repo = addTestRepo('branch-reattach', 'main');
  const initial = await syncGitOpsRepo(repo.id);
  const mainCommit = initial.commit;

  git(['checkout', '-b', 'release'], seedRepo);
  writeFileSync(join(seedRepo, 'release.txt'), 'release branch\n');
  git(['add', 'release.txt'], seedRepo);
  git(['commit', '-m', 'release branch'], seedRepo);
  git(['push', 'origin', 'release'], seedRepo);
  git(['--git-dir', bareRepo, 'update-server-info']);

  updateGitOpsRepo(repo.id, { branch: 'release' });
  const switched = await syncGitOpsRepo(repo.id);
  assert.equal(git(['symbolic-ref', '--short', 'HEAD'], repo.localPath), 'release', 'sync must switch the checkout to the configured branch, not only move the current branch pointer');
  assert.equal(readFileSync(join(repo.localPath, 'release.txt'), 'utf8'), 'release branch\n');

  await rollbackGitOpsRepo(repo.id, mainCommit);
  assert.equal(git(['rev-parse', 'HEAD'], repo.localPath), mainCommit);
  assert.throws(() => git(['symbolic-ref', '--short', 'HEAD'], repo.localPath), /detached|symbolic ref|not a symbolic ref/i);
  assert.equal(listGitOpsRepos().find((item) => item.id === repo.id).status, 'rolled_back', 'rollback must not be reported as a normal branch sync');

  const recovered = await syncGitOpsRepo(repo.id);
  assert.equal(recovered.commit, switched.commit);
  assert.equal(git(['symbolic-ref', '--short', 'HEAD'], repo.localPath), 'release', 'sync after rollback must reattach the configured branch');
  assert.equal(git(['rev-parse', 'HEAD'], repo.localPath), switched.commit);
  assert.equal(listGitOpsRepos().find((item) => item.id === repo.id).status, 'synced');
});

test('gitops integration: nonexistent branch leaves a clear error instead of a false synced state', async () => {
  const repo = addTestRepo('missing-branch', 'branch-that-does-not-exist');
  await assert.rejects(syncGitOpsRepo(repo.id), /Git 同步失败/);
  const saved = listGitOpsRepos().find((item) => item.id === repo.id);
  assert.equal(saved.status, 'error');
  assert.match(saved.lastError, /branch-that-does-not-exist|Remote branch/);
  assert.equal(existsSync(join(repo.localPath, '.git')), false);
});


test('gitops HTTP contract: bounded history, editable payload and file-only rollback', async () => {
  const { default: Fastify } = await import('fastify');
  const { default: gitopsRoutes } = await import('../src/routes/gitops.js');
  const app = Fastify();
  await app.register(gitopsRoutes, { prefix: '/gitops' });
  const repo = addTestRepo('http-contract');
  try {
    const synced = await app.inject({ method: 'POST', url: `/gitops/${repo.id}/sync` });
    assert.equal(synced.statusCode, 200, synced.body);
    assert.equal(synced.json().ok, true);
    const invalid = await app.inject(`/gitops/${repo.id}/history?limit=200`);
    assert.equal(invalid.statusCode, 400, 'previous UI history limit violates the API schema');
    const valid = await app.inject(`/gitops/${repo.id}/history?limit=100`);
    assert.equal(valid.statusCode, 200, valid.body);
    assert.ok(valid.json().commits.length >= 2);
    const patched = await app.inject({ method: 'PATCH', url: `/gitops/${repo.id}`, payload: { name: 'edited by UI', url: repo.url, branch: repo.branch, localPath: repo.localPath, projectId: repo.projectId, autoSync: false, sshKey: '' } });
    assert.equal(patched.statusCode, 200, patched.body);
    assert.equal(patched.json().name, 'edited by UI');
    const previous = valid.json().commits.at(-1);
    const rolled = await app.inject({ method: 'POST', url: `/gitops/${repo.id}/rollback`, payload: { commitHash: previous.hash } });
    assert.equal(rolled.statusCode, 200, rolled.body);
    assert.equal(rolled.json().commit, previous.hash);
    assert.equal(readFileSync(join(repo.localPath, 'release.txt'), 'utf8'), 'release-1\n');
    assert.equal(listGitOpsRepos().find(item => item.id === repo.id).status, 'rolled_back');
    assert.equal('deployment' in rolled.json(), false, 'rollback only reports the Git worktree result');
    const drift = await app.inject('/gitops/drift');
    assert.equal(drift.statusCode, 200, drift.body);
    assert.equal(Array.isArray(drift.json()), true, 'actual drift route returns a list, not an envelope');
    const row = drift.json().find(item => item.repoId === repo.id);
    assert.equal(row.status, 'detached');
    assert.ok(row.repairs.some(repair => repair.action === 'checkout'));
    assert.ok(row.scannedAt);
  } finally { await app.close(); }
});

test('gitops integration: 通知拒绝或回执丢失不把已完成的文件回滚报告为失败', async t => {
  const { getSetting, setSetting } = await import('../src/lib/db.js');
  const { queryEvents } = await import('../src/services/event-center.js');
  const previousConfig = getSetting('notifications.config', '{}');
  t.after(() => setSetting('notifications.config', previousConfig));
  let outcome = 'failed', calls = 0;
  const receiver = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      calls++;
      if (outcome === 'outcome_unknown') response.destroy();
      else response.writeHead(outcome === 'sent' || (outcome === 'partial' && request.url === '/notify') ? 204 : 401).end();
    });
  });
  await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve));
  t.after(async () => { receiver.closeAllConnections(); await new Promise(resolve => receiver.close(resolve)); });
  for (const status of ['failed', 'outcome_unknown', 'sent', 'partial', 'skipped']) {
    outcome = status;
    const endpoint = `http://127.0.0.1:${receiver.address().port}`;
    setSetting('notifications.config', JSON.stringify({ enabled: status !== 'skipped', channels: [
      { type: 'webhook', enabled: true, endpoint: endpoint + '/notify' },
      { type: 'bark', enabled: status === 'partial', endpoint: endpoint + '/reject' },
    ] }));
    const repo = addTestRepo('receipt-' + status);
    await syncGitOpsRepo(repo.id);
    const target = (await getGitOpsHistory(repo.id)).commits.at(-1).hash;
    const result = await rollbackGitOpsRepo(repo.id, target);
    assert.equal(result.ok, true);
    assert.equal(result.notification.status, status);
    assert.equal(git(['rev-parse', 'HEAD'], repo.localPath), target);
    assert.equal(readFileSync(join(repo.localPath, 'release.txt'), 'utf8'), 'release-1\n');
    assert.equal(listGitOpsRepos().find(item => item.id === repo.id).status, 'rolled_back');
    const event = queryEvents({ eventType: 'gitops' }).find(item => item.payload?.repoId === repo.id && item.title === 'GitOps 回滚完成');
    assert.equal(event.payload.notification.status, status);
  }
  assert.equal(calls, 5);
});

test('gitops integration: 状态保存失败仍报告已经核验的同步和回滚文件结果', async t => {
  const { default: db, setSetting } = await import('../src/lib/db.js');
  const repo = addTestRepo('state-write-fault');
  setSetting('gitops.repositories', JSON.stringify(listGitOpsRepos().map(item => item.id === repo.id ? { ...item, lastCommit: '0'.repeat(40) } : item)));
  const currentCommit = git(['rev-parse', 'main'], seedRepo);
  db.exec(`CREATE TRIGGER gitops_state_write_fault BEFORE UPDATE ON settings
    WHEN NEW.key = 'gitops.repositories' BEGIN SELECT RAISE(ABORT, 'fixture state write rejected'); END`);
  t.after(() => db.exec('DROP TRIGGER IF EXISTS gitops_state_write_fault'));
  const result = await syncGitOpsRepo(repo.id);
  assert.equal(result.ok, true);
  assert.equal(result.commit, currentCommit);
  assert.equal(git(['rev-parse', 'HEAD'], repo.localPath), currentCommit);
  assert.ok(result.warnings.some(item => item.code === 'state_not_saved'));
  assert.equal(listGitOpsRepos().find(item => item.id === repo.id).status, 'pending');
  const repeated = await syncGitOpsRepo(repo.id);
  assert.equal(repeated.hasChanges, false, '数据库旧提交不能使无变更同步重复发送新版本通知');

  const target = (await getGitOpsHistory(repo.id)).commits.at(-1).hash;
  const rolled = await rollbackGitOpsRepo(repo.id, target.slice(0, 12));
  assert.equal(rolled.ok, true);
  assert.equal(rolled.commit, target, '短提交 ID 应返回已经核验的完整 HEAD');
  assert.equal(git(['rev-parse', 'HEAD'], repo.localPath), target);
  assert.ok(rolled.warnings.some(item => item.code === 'state_not_saved'));
});

test('gitops integration: 事件写入失败不覆盖文件成功或原始 Git 错误', async t => {
  const { default: db } = await import('../src/lib/db.js');
  const repo = addTestRepo('event-write-fault');
  db.exec(`CREATE TRIGGER gitops_event_write_fault BEFORE INSERT ON event_records
    WHEN NEW.event_type = 'gitops' BEGIN SELECT RAISE(ABORT, 'fixture event write rejected'); END`);
  t.after(() => db.exec('DROP TRIGGER IF EXISTS gitops_event_write_fault'));
  const result = await syncGitOpsRepo(repo.id);
  assert.equal(result.ok, true);
  assert.equal(git(['rev-parse', 'HEAD'], repo.localPath), result.commit);
  assert.ok(result.warnings.some(item => item.code === 'event_not_recorded'));
  writeFileSync(join(repo.localPath, 'release.txt'), 'uncommitted fixture data\n');
  await assert.rejects(syncGitOpsRepo(repo.id), /未提交的已跟踪文件改动/);
  assert.equal(readFileSync(join(repo.localPath, 'release.txt'), 'utf8'), 'uncommitted fixture data\n');
});

test('gitops HTTP contract: 操作记录失败不会将完成的配置写入、同步和回滚变成 HTTP 失败', async t => {
  const { default: db, getSetting, setSetting } = await import('../src/lib/db.js');
  const { default: Fastify } = await import('fastify');
  const { default: gitopsRoutes } = await import('../src/routes/gitops.js');
  const app = Fastify();
  await app.register(gitopsRoutes, { prefix: '/gitops' });
  t.after(() => app.close());
  db.exec(`CREATE TRIGGER gitops_operation_write_fault BEFORE INSERT ON operation_history
    WHEN NEW.action LIKE 'gitops.%' BEGIN SELECT RAISE(ABORT, 'fixture operation write rejected'); END`);
  t.after(() => db.exec('DROP TRIGGER IF EXISTS gitops_operation_write_fault'));
  const created = await app.inject({ method: 'POST', url: '/gitops', payload: {
    name: 'audit failure fixture', url: remoteUrl, branch: 'main', localPath: join(tempDir, 'audit-fault'), projectId: 'audit-fault', autoSync: false,
  } });
  assert.equal(created.statusCode, 200, created.body);
  const repo = created.json();
  assert.ok(repo.warnings.some(item => item.code === 'operation_not_recorded'));
  assert.ok(listGitOpsRepos().some(item => item.id === repo.id));
  const previousToken = getSetting('gitops.webhook_token', '');
  setSetting('gitops.webhook_token', 'isolated-webhook-fixture-token');
  t.after(() => setSetting('gitops.webhook_token', previousToken));
  const webhook = await app.inject({ method: 'POST', url: `/gitops/webhook/${repo.id}`, headers: { 'x-composeops-token': 'isolated-webhook-fixture-token' } });
  assert.equal(webhook.statusCode, 200, webhook.body);
  assert.equal(webhook.json().ok, true);
  assert.ok(webhook.json().warnings.some(item => item.code === 'operation_not_recorded'));
  for (const suffix of ['/sync', '/rollback']) {
    const payload = suffix === '/rollback' ? { commitHash: (await getGitOpsHistory(repo.id)).commits.at(-1).hash } : {};
    const response = await app.inject({ method: 'POST', url: `/gitops/${repo.id}${suffix}`, payload });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().ok, true);
    assert.equal(git(['rev-parse', 'HEAD'], repo.localPath), response.json().commit);
    assert.ok(response.json().warnings.some(item => item.code === 'operation_not_recorded'));
  }
  const updated = await app.inject({ method: 'PATCH', url: `/gitops/${repo.id}`, payload: { name: 'saved despite missing audit' } });
  assert.equal(updated.statusCode, 200, updated.body);
  assert.equal(listGitOpsRepos().find(item => item.id === repo.id).name, 'saved despite missing audit');
  assert.ok(updated.json().warnings.some(item => item.code === 'operation_not_recorded'));
  const removed = await app.inject({ method: 'DELETE', url: `/gitops/${repo.id}` });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.ok(removed.json().warnings.some(item => item.code === 'operation_not_recorded'));
  assert.equal(listGitOpsRepos().some(item => item.id === repo.id), false);
  assert.ok(existsSync(join(repo.localPath, '.git')));
});

test('gitops HTTP contract: 全部记录通道失效时仍返回可核对的工作区提交及每项缺失证据', async t => {
  const { default: db } = await import('../src/lib/db.js');
  const { default: Fastify } = await import('fastify');
  const { default: gitopsRoutes } = await import('../src/routes/gitops.js');
  const app = Fastify(); await app.register(gitopsRoutes, { prefix: '/gitops' });
  t.after(() => app.close());
  const repo = addTestRepo('all-recording-faults');
  db.exec(`CREATE TRIGGER gitops_all_state BEFORE UPDATE ON settings WHEN NEW.key = 'gitops.repositories' BEGIN SELECT RAISE(ABORT, 'fixture state fault'); END;
    CREATE TRIGGER gitops_all_event BEFORE INSERT ON event_records WHEN NEW.event_type = 'gitops' BEGIN SELECT RAISE(ABORT, 'fixture event fault'); END;
    CREATE TRIGGER gitops_all_operation BEFORE INSERT ON operation_history WHEN NEW.action LIKE 'gitops.%' BEGIN SELECT RAISE(ABORT, 'fixture audit fault'); END;`);
  t.after(() => db.exec('DROP TRIGGER IF EXISTS gitops_all_state; DROP TRIGGER IF EXISTS gitops_all_event; DROP TRIGGER IF EXISTS gitops_all_operation;'));
  const response = await app.inject({ method: 'POST', url: `/gitops/${repo.id}/sync` });
  assert.equal(response.statusCode, 200, response.body);
  const result = response.json();
  assert.equal(result.ok, true);
  assert.equal(git(['rev-parse', 'HEAD'], repo.localPath), result.commit);
  assert.deepEqual(result.warnings.map(item => item.code), ['state_not_saved', 'event_not_recorded', 'operation_not_recorded']);
  assert.equal(listGitOpsRepos().find(item => item.id === repo.id).status, 'pending');
  // 互斥锁已释放；下轮只核对无变化，不重报新版本。
  const again = await app.inject({ method: 'POST', url: `/gitops/${repo.id}/sync` });
  assert.equal(again.statusCode, 200, again.body);
  assert.equal(again.json().hasChanges, false);
});

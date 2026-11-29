import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';

if (process.env.COMPOSEOPS_DOCKER_ACCEPTANCE !== '1') throw new Error('Set COMPOSEOPS_DOCKER_ACCEPTANCE=1 to create an isolated Git/Docker fixture.');
const root = mkdtempSync(path.join(os.tmpdir(), 'composeops-source-acceptance-'));
const suffix = randomUUID().slice(0, 8), projectName = `co-source-${suffix}`, originName = `co-source-origin-${suffix}`;
const seed = path.join(root, 'seed'), remote = path.join(root, 'remote.git'), work = path.join(root, 'work');
const composeFile = path.join(work, 'compose.yaml');
const runnerImage = process.env.COMPOSEOPS_RUNNER_IMAGE || 'stanly1997/opsdash:latest';
process.env.COMPOSEOPS_RUNNER_IMAGE = runnerImage;
process.env.DB_PATH = path.join(root, 'acceptance.db');
delete process.env.DB_ENCRYPTION_KEY;
delete process.env.DB_ENCRYPTION_KEY_FILE;
const command = (executable, args, options = {}) => execFileSync(executable, args, { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
const docker = (...args) => command('docker', args);
const git = (directory, ...args) => command('git', ['-C', directory, ...args]);
const compose = (...args) => docker('compose', '-p', projectName, '-f', composeFile, ...args);
const config = marker => `services:\n  probe:\n    image: busybox:1.36\n    command: ["sleep", "600"]\n    environment:\n      ACCEPTANCE_MARKER: ${marker}\n`;
let app, projectId, passed = false, originStarted = false;
try {
  mkdirSync(seed);
  git(seed, 'init', '-b', 'main');
  git(seed, 'config', 'user.email', 'fixture@example.invalid');
  git(seed, 'config', 'user.name', 'ComposeOps acceptance');
  writeFileSync(path.join(seed, 'compose.yaml'), config('v1'));
  git(seed, 'add', 'compose.yaml'); git(seed, 'commit', '-m', 'fixture v1');
  command('git', ['clone', '--bare', seed, remote]);
  command('git', ['clone', remote, work]);
  git(seed, 'remote', 'add', 'origin', remote);
  // No published port: synthetic Git history is served only on Docker's bridge.
  docker('run', '-d', '--name', originName, '--network', 'bridge',
    '--user', `${process.getuid()}:${process.getgid()}`,
    '-v', `${remote}:/git/remote.git:ro`, runnerImage,
    'git', '-c', 'safe.directory=/git/remote.git', 'daemon', '--reuseaddr', '--export-all', '--base-path=/git', '--listen=0.0.0.0', '/git');
  originStarted = true;
  const address = JSON.parse(docker('inspect', '--format', '{{json .NetworkSettings.Networks}}', originName)).bridge?.IPAddress;
  assert.match(address, /^\d+\.\d+\.\d+\.\d+$/);
  git(work, 'remote', 'set-url', 'origin', `git://${address}/remote.git`);
  compose('up', '-d');
  const containerId = () => compose('ps', '-q', 'probe');
  const marker = () => docker('inspect', '--format', '{{range .Config.Env}}{{println .}}{{end}}', containerId()).split('\n').find(line => line.startsWith('ACCEPTANCE_MARKER='));
  assert.equal(marker(), 'ACCEPTANCE_MARKER=v1');

  const { default: Fastify } = await import('fastify');
  const { default: routes } = await import('../backend/src/routes/projects.js');
  const { scanProjects, invalidateScanCache } = await import('../backend/src/services/scanner.js');
  const { setProjectPreference } = await import('../backend/src/lib/db.js');
  const { getObservedBackgroundJob } = await import('../backend/src/services/deployment-jobs.js');
  const project = (await scanProjects()).find(item => item.projectName === projectName);
  assert.ok(project); assert.equal(project.workingDir, work);
  projectId = project.id;
  setProjectPreference(project.id, { managed: true, mountEnabled: true }); invalidateScanCache();
  app = Fastify({ logger: false });
  await app.register(routes, { prefix: '/projects' });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const url = `${base}/projects/${encodeURIComponent(project.id)}/source-deploy`;
  const submit = (requestId, options = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId, expectedHostId: 'local', confirmed: true }), signal: AbortSignal.timeout(90000), ...options });
  const finish = async id => {
    for (let i = 0; i < 600; i++) {
      const job = getObservedBackgroundJob(id);
      if (job && !['queued', 'running'].includes(job.status)) return job;
      await delay(100);
    }
    throw new Error('Temporary source deployment did not finish within 60 seconds.');
  };
  const publish = marker => {
    writeFileSync(path.join(seed, 'compose.yaml'), config(marker));
    git(seed, 'add', 'compose.yaml'); git(seed, 'commit', '-m', `fixture ${marker}`); git(seed, 'push', 'origin', 'main');
    return git(seed, 'rev-parse', 'HEAD');
  };
  const original = git(work, 'rev-parse', 'HEAD'), updated = publish('v2');
  const initialOwner = { uid: statSync(composeFile).uid, gid: statSync(composeFile).gid };
  const requestId = randomUUID(), controller = new AbortController();
  const response = await submit(requestId, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]) });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  let frames = '';
  while (!frames.includes('"type":"job"')) {
    const frame = await reader.read(); assert.equal(frame.done, false);
    frames += new TextDecoder().decode(frame.value);
  }
  assert.ok(frames.includes(`source-${requestId}`));
  controller.abort(); await reader.cancel().catch(() => {});
  const completed = await finish(`source-${requestId}`);
  assert.equal(completed.status, 'success', JSON.stringify(completed.result));
  assert.equal(completed.items[0].exitCode, 0);
  assert.equal(completed.result.beforeCommit, original); assert.equal(completed.result.afterCommit, updated);
  assert.equal(git(work, 'rev-parse', 'HEAD'), updated); assert.equal(marker(), 'ACCEPTANCE_MARKER=v2');
  assert.deepEqual({ uid: statSync(composeFile).uid, gid: statSync(composeFile).gid }, initialOwner,
    'source pull must preserve host ownership of checked-out files');
  const fetchHead = statSync(path.join(work, '.git', 'FETCH_HEAD'));
  assert.deepEqual({ uid: fetchHead.uid, gid: fetchHead.gid }, initialOwner, 'Git metadata keeps host ownership');
  const deployedContainer = containerId();
  publish('v3');
  const repeated = await submit(requestId); assert.equal(repeated.status, 200);
  assert.match(await repeated.text(), /"type":"exit","data":\{"code":0\}/);
  assert.equal(git(work, 'rev-parse', 'HEAD'), updated, 'same request must not pull the new remote commit');
  assert.equal(containerId(), deployedContainer, 'same request must not recreate the container');
  assert.equal(marker(), 'ACCEPTANCE_MARKER=v2');

  const closedId = randomUUID();
  const close = await fetch(url + '/receipt/close', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ requestId: closedId, expectedHostId: 'local', confirmed: true }) });
  assert.equal(close.status, 200); assert.equal((await close.json()).result.requestClosed, true);
  const late = await submit(closedId); assert.equal(late.status, 200); await late.text();
  assert.equal(git(work, 'rev-parse', 'HEAD'), updated); assert.equal(containerId(), deployedContainer);
  const dirty = config('v2') + '# preserve this local change\n'; writeFileSync(composeFile, dirty);
  const dirtyId = randomUUID(), rejected = await submit(dirtyId); assert.equal(rejected.status, 200); await rejected.text();
  const failed = await finish(`source-${dirtyId}`);
  assert.equal(failed.status, 'failed'); assert.equal(failed.items[0].exitCode, null);
  assert.match(failed.result.message, /未提交/);
  assert.equal(readFileSync(composeFile, 'utf8'), dirty); assert.equal(git(work, 'rev-parse', 'HEAD'), updated);
  assert.equal(containerId(), deployedContainer); assert.equal(marker(), 'ACCEPTANCE_MARKER=v2');
  passed = true;
  console.log(JSON.stringify({ passed, realGitAndDocker: true, observerDisconnectContinues: true,
    duplicateRequestDoesNotPullOrRecreate: true, closedRequestDoesNotExecute: true, dirtyWorktreePreserved: true,
    hostFileOwnershipPreserved: true, initialOwner, root, projectName, runnerImage }, null, 2));
} finally {
  await app?.close();
  const cleanupErrors = [];
  if (!passed && originStarted) {
    try { writeFileSync(path.join(root, 'git-server.log'), docker('logs', originName)); } catch { /* keep primary failure */ }
  }
  try { compose('down', '--remove-orphans'); } catch (error) { cleanupErrors.push(error.message); }
  if (originStarted) { try { docker('rm', '-f', originName); } catch (error) { cleanupErrors.push(error.message); } }
  if (projectId) {
    const helpers = docker('ps', '-aq', '--filter', 'label=composeops.helper=compose-workspace', '--filter', `label=composeops.project=${projectId}`).split('\n').filter(Boolean);
    if (helpers.length) { try { docker('rm', '-f', ...helpers); } catch (error) { cleanupErrors.push(error.message); } }
  }
  if (passed && cleanupErrors.length === 0) {
    // Git inside the workspace runner creates root-owned object directories.
    // Restrict ownership repair to this newly-created fixture mount.
    docker('run', '--rm', '--network', 'none', '--read-only', '-v', `${root}:/fixture`, runnerImage,
      'chown', '-R', `${process.getuid()}:${process.getgid()}`, '/fixture');
    rmSync(root, { recursive: true, force: true });
    console.log('Temporary source project, Git server and workspace helpers removed.');
  } else console.error('Fixture files retained for investigation:', root);
  if (cleanupErrors.length) throw new Error(`Temporary fixture cleanup failed: ${cleanupErrors.join('; ')}`);
}

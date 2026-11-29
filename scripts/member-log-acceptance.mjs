// Real Docker logs through both member entrypoints; all accounts and targets are temporary.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';

const image = process.argv[2];
assert.match(image || '', /^(?:sha256:[a-f0-9]{64}|[^\s]+@sha256:[a-f0-9]{64})$/, 'Pass a locally available pinned Node image');
const root = mkdtempSync(path.join(os.tmpdir(), 'composeops-member-logs-'));
process.env.DB_PATH = path.join(root, 'test.db');
process.env.DISABLE_BACKGROUND_JOBS = '1'; process.env.SERVE_FRONTEND = '0';
const docker = args => execFileSync('docker', args, { encoding: 'utf8', timeout: 60000 }).trim();
const suffix = randomBytes(6).toString('hex'), created = [];
let app;
try {
  const { buildApp } = await import('../backend/src/app.js');
  const { setProjectPreference, createAiSession } = await import('../backend/src/lib/db.js');
  const { saveAccount } = await import('../backend/src/lib/accounts.js');
  const { scanProjects, invalidateScanCache } = await import('../backend/src/services/scanner.js');
  const { hostConnectionRevision } = await import('../backend/src/services/docker-hosts.js');
  const { MemberAgent } = await import('../backend/src/services/agent/member-agent.js');
  const { createRun } = await import('../backend/src/services/agent/run-store.js');
  const { resetSecretRedactor } = await import('../backend/src/lib/secret-redactor.js');
  const { readDockerLogSnapshot } = await import('../backend/src/lib/docker-log-snapshot.js');
  const { getDockerForHost } = await import('../backend/src/services/docker-hosts.js');
  app = await buildApp({ logger: false });
  await app.inject({ method: 'POST', url: '/api/v1/auth/setup', payload: { password: randomBytes(24).toString('hex') } });
  const checks = [];
  for (const tty of [false, true]) {
    const name = `member-logs-${suffix}-${tty ? 'tty' : 'frames'}`;
    const secret = `syntheticMemberLogSecret${suffix}`;
    const marker = `LATEST_MEMBER_LOG_${tty ? 'TTY' : 'FRAMES'}`;
    // One long line keeps the secret assignment within Docker's 200-line tail.
    const source = `process.stdout.write(${JSON.stringify(`PASSWORD=${secret}\n`)} + 'ordinary line '.repeat(11000) + ${JSON.stringify(`\necho ${secret}\n${marker}\n`)})`;
    const id = docker(['run', '-d', '--pull', 'never', '--network', 'none', '--memory', '64m', '--cpus', '0.25',
      '--name', name, '--label', `com.docker.compose.project=${name}`, '--label', 'com.docker.compose.service=app',
      ...(tty ? ['--tty'] : []), image, 'node', '-e', source]);
    created.push(id); assert.equal(docker(['wait', id]), '0');
    await assert.rejects(readDockerLogSnapshot(getDockerForHost('local').getContainer(id), { maxBytes: 8192 }),
      { statusCode: 413, code: 'LOG_SNAPSHOT_TOO_LARGE' });
    invalidateScanCache(); const project = (await scanProjects('local')).find(item => item.projectName === name);
    assert.ok(project); setProjectPreference(project.id, { managed: true });
    const password = randomBytes(24).toString('hex');
    const member = saveAccount({ username: `reader${tty ? 'tty' : 'frames'}`, password, role: 'viewer', grants: [{ hostId: 'local', projectId: project.id }] }, 'admin');
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: member.username, password } });
    assert.equal(login.statusCode, 200); resetSecretRedactor();
    const res = await app.inject({ url: `/api/v1/team/projects/local/${project.id}/containers/${id}/logs`, headers: { cookie: login.headers['set-cookie'].split(';')[0] } });
    assert.equal(res.statusCode, 200, res.body.slice(0, 200));
    const snapshot = res.json(); assert.ok(snapshot.logs.includes(marker)); assert.ok(!snapshot.logs.includes(secret)); assert.equal(snapshot.truncated, true); assert.ok(snapshot.logs.length <= 128000);
    const context = { initiator: member.id, sessionId: createAiSession(), hostId: 'local', projectId: project.id,
      memberScope: { accountId: member.id, accountRevision: member.revision, hostId: 'local', projectId: project.id, hostRevision: hostConnectionRevision('local') } };
    context.durableRunId = createRun('真实 Docker 日志脱敏验收', context, member.id).id;
    resetSecretRedactor(); const result = (await new MemberAgent().executeTool('compose.logs', { containerId: id }, context)).result;
    assert.ok(result.logs.includes(marker)); assert.ok(!result.logs.includes(secret)); assert.equal(result.truncated, true); assert.ok(result.logs.length <= 16000);
    checks.push({ tty, api: 'passed', agent: 'passed', latestLogPreserved: true, repeatedSecretMasked: true, rawByteLimitEnforced: true });
  }
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await app?.close();
  for (const id of created) docker(['rm', '-f', id]);
  rmSync(root, { recursive: true, force: true });
}

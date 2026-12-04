import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { captureSource, sameSource, createEvidenceDirectory, saveReport, fileSha256 } from '../../scripts/lib/quality-evidence.mjs';
import { CODE_CHECKS, runCheck, runQuality, verifyQuality } from '../../scripts/lib/quality-runner.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-evidence-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo'); fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q');
  fs.writeFileSync(path.join(repo, 'package-lock.json'), '{}\n');
  fs.writeFileSync(path.join(repo, 'code.js'), 'export const value = 1;\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.txt\n');
  const commit = () => { git('add', '.'); git('-c', 'user.name=Quality Test', '-c', 'user.email=quality@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'); };
  commit();
  return { root, repo, git, commit, output: path.join(root, 'run') };
}
const command = (id, source, timeoutMs = 5000) => ({ id, command: process.execPath, args: ['-e', source], timeoutMs });

test('源指纹区分未提交内容、未跟踪文件、删除、权限、锁文件和新提交', t => {
  const f = fixture(t), original = captureSource(f.repo);
  assert.equal(original.dirty, false);
  fs.writeFileSync(path.join(f.repo, 'ignored.txt'), 'local-only');
  assert.ok(sameSource(original, captureSource(f.repo)));
  fs.writeFileSync(path.join(f.repo, 'code.js'), 'export const value = 2;\n');
  assert.equal(sameSource(original, captureSource(f.repo)), false);
  f.git('checkout', '--', 'code.js');
  fs.writeFileSync(path.join(f.repo, 'new.js'), 'new file');
  assert.equal(captureSource(f.repo).dirty, true); assert.equal(sameSource(original, captureSource(f.repo)), false);
  fs.unlinkSync(path.join(f.repo, 'new.js'));
  fs.unlinkSync(path.join(f.repo, 'code.js')); assert.equal(sameSource(original, captureSource(f.repo)), false);
  f.git('checkout', '--', 'code.js');
  fs.chmodSync(path.join(f.repo, 'code.js'), 0o755); assert.equal(sameSource(original, captureSource(f.repo)), false);
  fs.chmodSync(path.join(f.repo, 'code.js'), 0o644);
  fs.writeFileSync(path.join(f.repo, 'package-lock.json'), '{"version":2}\n');
  assert.notEqual(original.lockSha256, captureSource(f.repo).lockSha256);
  f.commit(); assert.equal(captureSource(f.repo).dirty, false); assert.equal(sameSource(original, captureSource(f.repo)), false);
});

test('证据目录私有、不覆盖、不通过符号链接写回仓库', t => {
  const f = fixture(t);
  const output = createEvidenceDirectory(f.repo, f.output);
  assert.equal(fs.statSync(output).mode & 0o777, 0o700);
  assert.throws(() => createEvidenceDirectory(f.repo, f.output), /EEXIST/);
  fs.symlinkSync(f.repo, path.join(f.root, 'repo-link'));
  assert.throws(() => createEvidenceDirectory(f.repo, path.join(f.root, 'repo-link', 'evidence')), /仓库之外/);
  assert.equal(fs.existsSync(path.join(f.repo, 'evidence')), false);
  saveReport(path.join(output, 'report.json'), { status: 'failed' });
  assert.equal(fs.statSync(path.join(output, 'report.json')).mode & 0o777, 0o600);
});

test('同一 Git 提交在私有脚本与新 checkout 中具有相同源指纹', t => {
  const f = fixture(t), script = path.join(f.repo, 'code.js');
  fs.chmodSync(script, 0o700); f.commit();
  const copied = path.join(f.root, 'checkout'); f.git('worktree', 'add', '--detach', copied, 'HEAD');
  fs.chmodSync(path.join(copied, 'code.js'), 0o755);
  const original = captureSource(f.repo), checkout = captureSource(copied);
  assert.equal(original.dirty, false); assert.equal(checkout.dirty, false);
  assert.ok(sameSource(original, checkout));
  fs.chmodSync(path.join(copied, 'code.js'), 0o644);
  assert.equal(sameSource(original, captureSource(copied)), false);
});

test('非零退出保留日志、失败结果与 pending 步骤，后续不执行', async t => {
  const f = fixture(t);
  const { report, file } = await runQuality({ ...f, checks: [command('failure', 'console.error("failure evidence"); process.exit(7)'), command('later', 'console.log("must not run")')] });
  assert.equal(report.status, 'failed'); assert.equal(report.checks[0].exitCode, 7);
  assert.equal(report.checks[1].status, 'pending'); assert.equal(report.cleanSourceVerified, false);
  assert.match(fs.readFileSync(path.join(f.output, 'failure.log'), 'utf8'), /failure evidence/);
  assert.equal(fs.existsSync(path.join(f.output, 'later.log')), false);
  assert.equal(JSON.parse(fs.readFileSync(file)).status, 'failed');
  await assert.rejects(runQuality({ ...f, checks: [] }), /EEXIST/);
});

test('顺序执行使用独立数据库并清理，只读环境密钥不传入', async t => {
  const f = fixture(t);
  const probe = 'console.log(JSON.stringify({ db: process.env.DB_PATH, key: process.env.DB_ENCRYPTION_KEY, keyFile: process.env.DB_ENCRYPTION_KEY_FILE, cron: process.env.CRON_DATA_FILE }))';
  const { report } = await runQuality({ ...f, checks: [command('first', probe), command('second', probe)] });
  assert.equal(report.status, 'passed');
  const one = JSON.parse(fs.readFileSync(path.join(f.output, 'first.log'), 'utf8'));
  const two = JSON.parse(fs.readFileSync(path.join(f.output, 'second.log'), 'utf8'));
  assert.deepEqual(one, two); assert.notEqual(one.db, process.env.DB_PATH);
  assert.equal(fs.existsSync(path.dirname(one.db)), false);
  assert.equal(one.key, undefined); assert.equal(one.keyFile, undefined);
});

test('验收中改动源文件时停止，不能把混合版本记为通过', async t => {
  const f = fixture(t);
  const { report } = await runQuality({ ...f, checks: [command('change', 'require("node:fs").appendFileSync("code.js", "// changed")'), command('later', 'console.log("must not run")')] });
  assert.equal(report.status, 'failed'); assert.equal(report.reason, 'source-changed');
  assert.equal(report.checks[1].status, 'pending'); assert.equal(report.sourceUnchanged, false);
});

test('开发工作区可验证，但不能生成干净提交的合格证据', async t => {
  const f = fixture(t); fs.writeFileSync(path.join(f.repo, 'draft.js'), '// local change');
  const { report, file } = await runQuality({ ...f, checks: [command('check', 'console.log("ok")')] });
  assert.equal(report.status, 'passed'); assert.equal(report.cleanSourceVerified, false);
  assert.throws(() => verifyQuality(f.repo, file), /证据未完成/);
});

test('超时、信号退出、启动失败和日志超限均不能视为成功', async t => {
  const f = fixture(t); fs.mkdirSync(f.output);
  const context = { repo: f.repo, output: f.output, env: process.env };
  const timeout = await runCheck(command('timeout', 'setInterval(() => {}, 1000)', 100), context);
  assert.equal(timeout.status, 'failed'); assert.equal(timeout.reason, 'timeout');
  const signalled = await runCheck(command('signal', 'process.kill(process.pid, "SIGTERM")'), context);
  assert.equal(signalled.status, 'failed'); assert.equal(signalled.exitCode, null);
  const missing = await runCheck({ id: 'missing', command: path.join(f.root, 'missing-command'), args: [], timeoutMs: 5000 }, context);
  assert.equal(missing.status, 'failed'); assert.equal(missing.reason, 'spawn-error');
  const capped = await runCheck(command('capped', 'console.log("x".repeat(10000))'), { ...context, maxLogBytes: 100 });
  assert.equal(capped.status, 'failed'); assert.equal(capped.reason, 'log-limit');
  assert.equal(fs.statSync(path.join(f.output, 'capped.log')).size, 100);
});

test('取消正在执行的验收会留下 interrupted，且不再启动后续步骤', async t => {
  const f = fixture(t), controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 150);
  t.after(() => clearTimeout(timer));
  const { report } = await runQuality({ ...f, signal: controller.signal, checks: [command('waiting', 'setInterval(() => {}, 1000)'), command('later', 'console.log("must not run")')] });
  assert.equal(report.status, 'interrupted'); assert.equal(report.cleanSourceVerified, false);
  assert.equal(report.checks[1].status, 'pending');
});

test('取消时父进程先退出仍清理忽略 TERM 的子进程', { skip: process.platform !== 'linux' }, async t => {
  const f = fixture(t); fs.mkdirSync(f.output);
  const marker = path.join(f.output, 'descendant.pid'), controller = new AbortController();
  const grandchild = `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`;
  const parent = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'ignore' }); setInterval(() => {}, 1000);`;
  const promise = runCheck(command('tree', parent), { repo: f.repo, output: f.output, env: process.env, signal: controller.signal });
  let pid;
  t.after(() => { controller.abort(); if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ } } });
  const deadline = Date.now() + 4000;
  while (!fs.existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(fs.existsSync(marker), 'descendant must start');
  pid = Number(fs.readFileSync(marker, 'utf8')); controller.abort();
  assert.equal((await promise).status, 'interrupted');
  let running = true;
  for (let i = 0; i < 50 && running; i++) {
    try { running = !fs.readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z '); }
    catch (error) { if (error.code !== 'ENOENT') throw error; running = false; }
    if (running) await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(running, false, 'descendant cannot continue after cancellation');
});

test('证据校验拒绝中断、漏测、旧版本、修改日志和被缩短的步骤', t => {
  const f = fixture(t); fs.mkdirSync(f.output);
  const identity = captureSource(f.repo);
  const report = { schemaVersion: 1, scope: 'code', status: 'passed', source: identity, finalSource: identity,
    finishedAt: new Date().toISOString(), checks: CODE_CHECKS.map(check => {
      const log = `${check.id}.log`; fs.writeFileSync(path.join(f.output, log), check.id);
      return { ...check, status: 'passed', exitCode: 0, log, logSha256: fileSha256(path.join(f.output, log)) };
    }) };
  const file = path.join(f.output, 'quality.json');
  const verify = value => { saveReport(file, value); return verifyQuality(f.repo, file); };
  assert.equal(verify(report).status, 'passed');
  for (const status of ['running', 'failed', 'interrupted']) assert.throws(() => verify({ ...report, status }));
  assert.throws(() => verify({ ...report, checks: report.checks.slice(1) }), /步骤不完整/);
  const shortened = structuredClone(report); shortened.checks[2].args.push('test/one.test.js');
  assert.throws(() => verify(shortened), /步骤或日志/);
  const unknown = structuredClone(report); unknown.checks[2].exitCode = null;
  assert.throws(() => verify(unknown), /步骤或日志/);
  fs.appendFileSync(path.join(f.output, 'backend.log'), 'modified');
  assert.throws(() => verify(report), /步骤或日志/);
  fs.writeFileSync(path.join(f.output, 'backend.log'), 'backend');
  fs.writeFileSync(path.join(f.repo, 'code.js'), '// next candidate'); f.commit();
  assert.throws(() => verify(report), /当前版本不一致/);
});

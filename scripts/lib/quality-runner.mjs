import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { captureSource, sameSource, createEvidenceDirectory, saveReport, fileSha256 } from './quality-evidence.mjs';

export const CODE_CHECKS = [
  { id: 'versions', command: process.execPath, args: ['scripts/release-notes.mjs'], timeoutMs: 60000 },
  { id: 'lint', command: 'npm', args: ['run', 'lint'], timeoutMs: 180000 },
  { id: 'backend', command: 'npm', args: ['test', '--workspace=backend'], timeoutMs: 900000 },
  { id: 'frontend', command: 'npm', args: ['test', '--workspace=frontend', '--', '--maxWorkers=2'], timeoutMs: 720000 },
  { id: 'build', command: 'npm', args: ['run', 'build'], timeoutMs: 300000 },
  { id: 'preview', command: 'npm', args: ['run', 'build:preview', '--workspace=frontend'], timeoutMs: 300000 },
];

export function runCheck(check, { repo, output, env, signal, maxLogBytes = 32 * 1024 * 1024 }) {
  if (signal?.aborted) return Promise.resolve({ ...check, status: 'interrupted', exitCode: null });
  return new Promise((resolve, reject) => {
    const log = `${check.id}.log`, file = path.join(output, log);
    const fd = fs.openSync(file, 'wx', 0o600), started = performance.now();
    const startedAt = new Date().toISOString();
    let reason, written = 0, escalation;
    const child = spawn(check.command, check.args, { cwd: repo, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    function kill(signalName) {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signalName);
        else child.kill(signalName);
      } catch (error) { if (error.code !== 'ESRCH') reason ||= 'stop-error'; }
    }
    function stop(why) {
      if (reason) return;
      reason = why; kill('SIGTERM');
      escalation = setTimeout(() => kill('SIGKILL'), 5000);
    }
    const abort = () => stop('interrupted');
    const timeout = setTimeout(() => stop('timeout'), check.timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const append = chunk => {
      if (reason === 'log-write-error') return;
      try {
        const remaining = Math.max(0, maxLogBytes - written);
        const bytes = chunk.subarray(0, remaining);
        fs.writeFileSync(fd, bytes); written += bytes.length;
        if (chunk.length > remaining) stop('log-limit');
      } catch { stop('log-write-error'); }
    };
    child.stdout.on('data', append); child.stderr.on('data', append);
    child.once('error', () => { reason ||= 'spawn-error'; });
    child.once('close', (exitCode, exitSignal) => {
      // A parent can exit while a descendant ignores TERM and closes its pipes.
      // Do not leave that descendant behind when clearing the escalation timer.
      if (reason && process.platform !== 'win32') kill('SIGKILL');
      clearTimeout(timeout); clearTimeout(escalation); signal?.removeEventListener('abort', abort);
      try {
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        resolve({ ...check, startedAt, finishedAt: new Date().toISOString(), elapsedSeconds: (performance.now() - started) / 1000,
          status: reason === 'interrupted' ? 'interrupted' : !reason && exitCode === 0 && !exitSignal ? 'passed' : 'failed',
          exitCode, signal: exitSignal, reason: reason || null, log, logSha256: fileSha256(file) });
      } catch (error) { reject(error); }
    });
  });
}

export async function runQuality({ repo, output: requested, signal, checks = CODE_CHECKS, onProgress = () => {} }) {
  const source = captureSource(repo);
  const output = createEvidenceDirectory(repo, requested);
  const file = path.join(output, 'quality.json');
  const report = { schemaVersion: 1, scope: checks === CODE_CHECKS ? 'code' : 'custom', status: 'running',
    source, startedAt: new Date().toISOString(), runtime: { node: process.version, platform: process.platform, arch: process.arch },
    checks: checks.map(check => ({ ...check, status: 'pending' })), cleanSourceVerified: false };
  const persist = () => { report.updatedAt = new Date().toISOString(); saveReport(file, report); };
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'composeops-quality-'));
  const env = { ...process.env, DB_PATH: path.join(scratch, 'test.db'), CRON_DATA_FILE: path.join(scratch, 'cron.json') };
  for (const name of ['DB_ENCRYPTION_KEY', 'DB_ENCRYPTION_KEY_FILE', 'COMPOSEOPS_DOCKER_ACCEPTANCE']) delete env[name];
  try {
    persist();
    for (let i = 0; i < checks.length; i++) {
      if (signal?.aborted) { report.status = 'interrupted'; break; }
      if (!sameSource(source, captureSource(repo))) { report.reason = 'source-changed'; report.status = 'failed'; break; }
      report.checks[i].status = 'running'; persist(); onProgress(`开始 ${checks[i].id} → ${path.join(output, checks[i].id + '.log')}`);
      report.checks[i] = await runCheck(checks[i], { repo, output, env, signal });
      onProgress(`${checks[i].id}: ${report.checks[i].status}`); persist();
      if (report.checks[i].status !== 'passed') { report.status = report.checks[i].status; break; }
    }
    report.finalSource = captureSource(repo);
    report.sourceUnchanged = sameSource(source, report.finalSource);
    if (signal?.aborted) report.status = 'interrupted';
    else if (!report.sourceUnchanged) { report.status = 'failed'; report.reason = 'source-changed'; }
    else if (report.checks.every(check => check.status === 'passed')) report.status = 'passed';
    report.cleanSourceVerified = report.status === 'passed' && !source.dirty && report.sourceUnchanged;
  } catch {
    report.status = signal?.aborted ? 'interrupted' : 'failed'; report.reason = 'runner-error';
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    report.finishedAt = new Date().toISOString(); persist();
  }
  return { file, report };
}

export function verifyQuality(repo, file) {
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (report.schemaVersion !== 1 || report.scope !== 'code' || report.status !== 'passed' || !report.finishedAt ||
      report.source?.dirty !== false || report.finalSource?.dirty !== false ||
      !sameSource(report.source, report.finalSource) || !sameSource(report.source, captureSource(repo))) {
    throw new Error('证据未完成、来源不干净或与当前版本不一致');
  }
  if (!Array.isArray(report.checks) || report.checks.length !== CODE_CHECKS.length) throw new Error('验收步骤不完整');
  for (let i = 0; i < CODE_CHECKS.length; i++) {
    const expected = CODE_CHECKS[i], actual = report.checks[i];
    // Node's absolute installation path can differ after downloading a CI artifact.
    const commandMatches = expected.id === 'versions' ? path.basename(actual.command || '') === path.basename(process.execPath) : actual.command === expected.command;
    if (actual.id !== expected.id || !commandMatches || JSON.stringify(actual.args) !== JSON.stringify(expected.args) ||
        actual.timeoutMs !== expected.timeoutMs || actual.status !== 'passed' || actual.exitCode !== 0 || actual.signal || actual.reason ||
        actual.log !== `${expected.id}.log` || actual.logSha256 !== fileSha256(path.join(path.dirname(file), actual.log))) {
      throw new Error('验收步骤或日志校验失败：' + expected.id);
    }
  }
  return report;
}

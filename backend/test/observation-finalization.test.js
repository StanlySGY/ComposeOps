import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { startHealthObservation, observationPassed } from '../../scripts/lib/health-observation.mjs';
const script = fileURLToPath(new URL('../../scripts/agent-long-observation.mjs', import.meta.url));
// Run the actual CLI lifecycle with isolated process/filesystem adapters; no long
// wall-clock interval, child process, or production request is started here.
const source = fs.readFileSync(script, 'utf8').replace(/^#!.*\n/, '').replace(/^import .*;\n/gm, '').replaceAll('import.meta.dirname', JSON.stringify(path.dirname(script)));
async function fixture(t) {
  const child = new EventEmitter(), fakeProcess = new EventEmitter(), reports = [];
  let clock = 0, rejectProbe, resolveProbe, writeFailure = false, kills = 0;
  child.kill = () => { kills++; }; fakeProcess.execPath = process.execPath;
  const context = { fs: { mkdirSync() {}, openSync() { return 1; }, closeSync() {}, renameSync() {}, writeFileSync(_file, value) { if (writeFailure) throw new Error('isolated report storage failure'); reports.push(JSON.parse(value)); }, readFileSync() { return JSON.stringify({ status: 'passed' }); } }, path,
    spawn: () => child, execFileSync: () => 'fixture-revision', parseArgs: () => ({ values: { hours: '24', output: '/isolated-observation', health: 'http://fixture.test/health' } }),
    performance: { now: () => clock }, Date, process: fakeProcess, console,
    startHealthObservation: (url, options) => startHealthObservation(url, { ...options, probe: () => new Promise((resolve, reject) => { resolveProbe = resolve; rejectProbe = reject; }), monotonic: () => clock, setTimer: () => 1, clearTimer() {} }), observationPassed };
  vm.runInNewContext(source, context); await Promise.resolve();
  t.after(() => resolveProbe?.({ ok: true }));
  return { child, fakeProcess, reports, setClock: value => { clock = value; }, setWriteFailure: value => { writeFailure = value; }, kills: () => kills, reject: () => rejectProbe(new Error('synthetic failure')), succeed: () => resolveProbe({ ok: true, latencyMs: 0 }) };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
test('CLI 等待未结束探测，迟到失败进入最终报告而非先写 passed', async t => {
  const f = await fixture(t); f.setClock(86401000); f.child.emit('exit', 0, null); await flush();
  assert.equal(f.reports.at(-1).status, 'running'); f.reject(); await flush();
  const final = f.reports.at(-1); assert.equal(final.status, 'failed'); assert.equal(final.health.failures.length, 1); assert.equal(final.health.pending, 0); assert.equal(f.fakeProcess.exitCode, 1);
});
test('CLI 用负载退出时长判定，等待末次探测不能补足不足 24 小时的负载', async t => {
  const f = await fixture(t); f.setClock(86399000); f.child.emit('exit', 0, null); f.setClock(86405000); f.succeed(); await flush();
  const final = f.reports.at(-1); assert.equal(final.status, 'failed'); assert.equal(final.soakElapsedSeconds, 86399); assert.equal(final.elapsedSeconds, 86405);
});
test('CLI 收到中断后保留 interrupted，迟到探测不覆盖为 running 或 passed', async t => {
  const f = await fixture(t); f.setClock(86401000); f.fakeProcess.emit('SIGTERM');
  assert.equal(f.reports.at(-1).status, 'interrupted'); assert.equal(f.reports.at(-1).health.pending, 1);
  f.child.emit('exit', 0, null); f.succeed(); await flush();
  assert.equal(f.reports.at(-1).status, 'interrupted'); assert.equal(f.reports.at(-1).health.pending, 0);
  assert.ok(!f.reports.some(report => report.status === 'passed'));
});

test('CLI 中断状态不可写仍停止子任务，避免留下无证据的孤立负载', async t => {
  const f = await fixture(t); f.setWriteFailure(true); f.fakeProcess.emit('SIGTERM');
  assert.equal(f.kills(), 1); f.setWriteFailure(false); f.child.emit('exit', 0, null); f.succeed(); await flush();
  assert.equal(f.reports.at(-1).status, 'interrupted');
});

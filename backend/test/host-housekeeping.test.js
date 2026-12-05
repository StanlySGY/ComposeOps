import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink, link, stat, readFile, utimes, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseSnapRevisions, snapRemovalScript, collectSnapRevisions, collectDeletedLoops, measureArchives, collectHousekeeping } from '../../scripts/service-host/housekeeping.mjs';
import { scanDirectory } from '../../scripts/service-host/storage.mjs';

const run = promisify(execFile);
const english = 'Name Version Rev Tracking Publisher Notes\ncode 1.0 281 latest/stable vscode disabled,classic\ncode 2.0 282 latest/stable vscode classic\n';
const chinese = '名称 版本 修订版本 追踪 发布者 注记\ncode 1.0 281 latest/stable vscode 已禁用,classic\ncode 2.0 282 latest/stable vscode classic\n';
async function fixture(t) { const root = await mkdtemp(path.join(os.tmpdir(), 'housekeeping-')); t.after(() => rm(root, { recursive: true, force: true })); return root; }

test('Snap inventory recognizes translated flags, active revisions and local revision ids', () => {
  for (const text of [english, chinese]) {
    const result = parseSnapRevisions(text);
    assert.equal(result.complete, true);
    assert.deepEqual(result.disabled, [{ name: 'code', revision: '281', disabled: true }]);
    assert.equal(result.revisions.length, 2);
  }
  const local = parseSnapRevisions(english + 'local_test 1.0 x4 - user disabled\n');
  assert.equal(local.complete, true);
  assert.equal(local.disabled[1].revision, 'x4');
});

test('unrecognized, truncated or unsafe inventory cannot generate an automatic success or shell injection', () => {
  for (const text of ['', 'private failure details', 'Name Version Rev Tracking Publisher Notes', english.repeat(2), english + 'bad;touch 1 8 stable dev disabled\n', english + 'code 1 $(id) stable dev disabled\n', 'a'.repeat(256 * 1024 + 1)]) assert.equal(parseSnapRevisions(text).complete, false);
  assert.equal(snapRemovalScript([]), null);
  for (const row of [{ name: '-code', revision: '2', disabled: true }, { name: 'code', revision: '2;id', disabled: true }, { name: 'code', revision: '2', disabled: false }]) assert.equal(snapRemovalScript([row]), null);
  const large = 'Name Version Rev Tracking Publisher Notes\n' + Array.from({ length: 300 }, (_, i) => `app ${i} ${i + 1} stable dev disabled`).join('\n');
  const limited = parseSnapRevisions(large);
  assert.equal(limited.complete, false); assert.equal(limited.revisions.length, 256);
});

test('generated script executes only reviewed revisions still disabled, never newly discovered or active ones', async t => {
  const root = await fixture(t), log = path.join(root, 'calls');
  const script = snapRemovalScript([{ name: 'code', revision: '281', disabled: true }, { name: 'core20', revision: '2922', disabled: true }]);
  const bin = path.join(root, 'bin'); await mkdir(bin);
  await writeFile(path.join(bin, 'sudo'), '#!/bin/sh\n[ "$1" = -v ] && exit 0\nexec "$@"\n', { mode: 0o700 });
  await writeFile(path.join(bin, 'df'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  await writeFile(path.join(bin, 'snap'), '#!/bin/sh\nif [ "$1" = list ]; then cat "$FIXTURE_LIST"; else printf "%s\\n" "$*" >> "$FIXTURE_LOG"; fi\n', { mode: 0o700 });
  const inventory = path.join(root, 'inventory');
  await writeFile(inventory, chinese + 'core20 1 2922 stable canonical base\nother 1 9 stable dev 已禁用\n');
  const scriptFile = path.join(root, 'manual.sh'); await writeFile(scriptFile, script);
  await run('bash', ['-n', scriptFile]);
  const result = await run('bash', [scriptFile], { timeout: 5000, env: { ...process.env, PATH: bin + ':' + process.env.PATH, FIXTURE_LIST: inventory, FIXTURE_LOG: log } });
  assert.equal((await readFile(log, 'utf8')).trim(), 'remove code --revision=281');
  assert.match(result.stdout, /跳过已变化的修订：core20 2922/);
});

test('Snap read is bounded, measures file blocks, and keeps partial or private errors explicit', async t => {
  const root = await fixture(t); await writeFile(path.join(root, 'code_281.snap'), 'fixture');
  const result = await collectSnapRevisions({ root, run: async (file, args, options) => {
    assert.equal(file, 'snap'); assert.deepEqual(args, ['list', '--all']); assert.equal(options.timeout, 3000); assert.equal(options.env.LANGUAGE, 'C'); assert.equal(options.maxBuffer, 256 * 1024); return { stdout: chinese };
  } });
  assert.equal(result.status, 'ready'); assert.equal(result.count, 1); assert.equal(result.bytes, (await stat(path.join(root, 'code_281.snap'))).blocks * 512);
  await rm(path.join(root, 'code_281.snap')); await symlink('/etc/passwd', path.join(root, 'code_281.snap'));
  const partial = await collectSnapRevisions({ root, run: async () => ({ stdout: english }) });
  assert.equal(partial.status, 'partial'); assert.equal(partial.bytes, null); assert.equal(partial.rows[0].allocatedBytes, null);
  for (const [code, status] of [['ENOENT', 'unsupported'], ['EACCES', 'permission_denied'], ['ETIMEDOUT', 'timeout']]) {
    const failed = await collectSnapRevisions({ run: async () => { throw Object.assign(Error('secret-value'), { code }); } });
    assert.equal(failed.status, status); assert.equal(failed.count, null); assert.equal(failed.bytes, null); assert(!JSON.stringify(failed).includes('secret-value'));
  }
});

test('Snap command refreshes inventory before each removal and stops when inspection fails', async t => {
  const root = await fixture(t), bin = path.join(root, 'bin'), log = path.join(root, 'calls'); await mkdir(bin);
  const inventory = path.join(root, 'inventory'), nextInventory = path.join(root, 'next-inventory');
  await writeFile(path.join(bin, 'sudo'), '#!/bin/sh\n[ "$1" = -v ] && exit 0\nexec "$@"\n', { mode: 0o700 });
  await writeFile(path.join(bin, 'df'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  await writeFile(path.join(bin, 'snap'), '#!/bin/sh\nif [ "$1" = list ]; then cat "$FIXTURE_LIST"; else printf "%s\\n" "$*" >> "$FIXTURE_LOG"; cp "$FIXTURE_NEXT" "$FIXTURE_LIST"; fi\n', { mode: 0o700 });
  await writeFile(inventory, english + 'core20 1 2922 stable canonical disabled\n');
  await writeFile(nextInventory, english + 'core20 1 2922 stable canonical base\n');
  const script = snapRemovalScript([{ name: 'code', revision: '281', disabled: true }, { name: 'core20', revision: '2922', disabled: true }]);
  const options = { timeout: 5000, env: { ...process.env, PATH: bin + ':' + process.env.PATH, FIXTURE_LIST: inventory, FIXTURE_NEXT: nextInventory, FIXTURE_LOG: log } };
  const result = await run('bash', ['-c', script], options);
  assert.equal((await readFile(log, 'utf8')).trim(), 'remove code --revision=281');
  assert.match(result.stdout, /跳过已变化的修订：core20 2922/);
  await rm(log); await rm(inventory);
  await assert.rejects(run('bash', ['-c', script], options));
  await assert.rejects(stat(log), { code: 'ENOENT' });
});

test('partially measured journal usage remains explicitly incomplete', async () => {
  const report = await collectHousekeeping({
    snapCache: async () => ({ status: 'permission_denied', bytes: null, count: null, complete: false }),
    scanDirectory: async () => ({ complete: false, bytes: 8192, truncated: true }),
    snap: async () => ({ inventoryComplete: false, rows: [] }),
    apt: async () => ({ status: 'unsupported' }), loops: async () => ({ complete: true, rows: [] }),
  });
  assert.equal(report.journal.status, 'partial'); assert.equal(report.journal.bytes, null);
  assert.equal(report.journal.knownBytes, 8192); assert.equal(report.journal.complete, false);
});

test('package archive totals deduplicate hard links and exclude symlinks and unrelated files', async t => {
  const root = await fixture(t), dir = path.join(root, 'archives'); await mkdir(dir);
  const archive = path.join(dir, 'one.deb'); await writeFile(archive, 'fixture'); await link(archive, path.join(dir, 'two.deb')); await link(archive, path.join(root, 'outside.deb'));
  await symlink(archive, path.join(dir, 'linked.deb')); await writeFile(path.join(dir, 'keep.db'), 'private database');
  const result = await measureArchives(dir), size = (await stat(archive)).blocks * 512;
  assert.equal(result.count, 2); assert.equal(result.bytes, size); assert.equal(result.hardlinkedBytes, size);
  const partial = await measureArchives(dir, { maxEntries: 0 }); assert.equal(partial.complete, false); assert.equal(partial.bytes, null);
  const missing = await measureArchives(path.join(root, 'missing')); assert.equal(missing.status, 'unsupported'); assert.equal(missing.count, null);
  const scanned = await scanDirectory(dir); assert.equal(scanned.hardlinkedBytes, size); assert.equal(scanned.largest.find(row => row.path === archive || row.path.endsWith('two.deb')).links, 3);
});

test('deleted loop evidence is bounded and never treats virtual size as reclaimed bytes', async t => {
  const root = await fixture(t);
  for (const [device, backing] of [['loop9', '/var/lib/snapd/snaps/core26_750.snap (deleted)'], ['loop18', '/keep/current.snap'], ['other', '/not-a-loop (deleted)']]) {
    await mkdir(path.join(root, device, 'loop'), { recursive: true });
    await writeFile(path.join(root, device, 'loop/backing_file'), backing);
    await writeFile(path.join(root, device, 'size'), '128\n');
  }
  const result = await collectDeletedLoops({ root });
  assert.equal(result.complete, true); assert.deepEqual(result.rows, [{ device: '/dev/loop9', backingFile: '/var/lib/snapd/snaps/core26_750.snap', deviceBytes: 65536 }]);
  assert.equal(result.reclaimedBytes, undefined);
  assert.equal((await collectDeletedLoops({ root, maxEntries: 0 })).complete, false);
  await writeFile(path.join(root, 'loop9/loop/backing_file'), 'x'.repeat(4097));
  const oversized = await collectDeletedLoops({ root }); assert.equal(oversized.complete, false); assert.equal(oversized.rows.length, 0);
});

test('Snap shared cache is measured independently and never becomes a deletion candidate', async t => {
  const root = await fixture(t), cache = path.join(root, 'cache'); await mkdir(cache);
  const file = path.join(cache, 'opaque-digest'); await writeFile(file, 'shared cache fixture');
  await link(file, path.join(cache, 'second-name')); await link(file, path.join(root, 'active.snap'));
  await symlink(path.join(root, 'active.snap'), path.join(cache, 'linked'));
  const report = await collectHousekeeping({
    scanDirectory: async () => ({ complete: true, bytes: 0 }),
    snap: async () => ({ inventoryComplete: true, rows: [], count: 0, bytes: 0, complete: true }),
    apt: async () => ({ status: 'unsupported' }), loops: async () => ({ complete: true, rows: [] }),
    snapCache: () => measureArchives(cache, { accept: () => true, scope: 'snap-shared-cache-top-level' }),
  });
  assert.equal(report.snap.count, 0); assert.equal(report.snapCache.count, 2);
  assert.equal(report.snapCache.bytes, (await stat(file)).blocks * 512);
  assert.equal(report.snapCache.hardlinkedBytes, report.snapCache.bytes);
  assert.equal(report.snapCache.scope, 'snap-shared-cache-top-level'); assert.equal(report.snapCache.readOnly, true);
  assert(!report.commands.some(entry => entry.script.includes(cache) || entry.script.includes('/var/lib/snapd/cache')));
  assert.equal(await readFile(path.join(root, 'active.snap'), 'utf8'), 'shared cache fixture');
});

test('manual plans preserve unsupported states and use only fixed, non-executing command templates', async () => {
  const report = await collectHousekeeping({
    snapCache: async () => ({ status: 'permission_denied', bytes: null, count: null, complete: false }),
    scanDirectory: async root => { assert.equal(root, '/var/log/journal'); throw Object.assign(Error('private'), { code: 'EACCES' }); },
    snap: async () => ({ status: 'unsupported', count: null, bytes: null, rows: [], inventoryComplete: false }),
    apt: async () => ({ status: 'ready', count: 2, bytes: 4096, complete: true }),
    loops: async () => ({ status: 'ready', rows: [], complete: true }),
  });
  assert.equal(report.snapCache.status, 'permission_denied'); assert.equal(report.snapCache.bytes, null); assert(!report.commands.some(c => c.id === 'snap-cache'));
  assert.equal(report.readOnly, true); assert.equal(report.journal.status, 'permission_denied'); assert(!JSON.stringify(report).includes('private'));
  assert.equal(report.commands.find(c => c.id === 'snap-disabled'), undefined);
  assert.equal(report.commands.find(c => c.id === 'apt-cache').script, 'sudo apt-get clean');
  for (const entry of report.commands) { assert.equal(entry.execution, 'manual'); assert.equal(entry.requiresSudo, true); assert(!entry.script.includes('--purge')); assert(!entry.script.includes('--terminate')); }
  const rotated = report.commands.find(c => c.id === 'rotated-logs-14-days').script;
  await run('bash', ['-n', '-c', rotated]); assert.match(rotated, /-mmin \+20160/); assert.match(rotated, /-maxdepth 1 -type f/);
});

test('generated log cleanup really removes only expired top-level compressed system logs', async t => {
  const root = await fixture(t), bin = path.join(root, 'bin'), logs = path.join(root, 'logs');
  await mkdir(bin); await mkdir(logs); await mkdir(path.join(logs, 'nested'));
  const old = new Date(Date.now() - 20 * 86400_000);
  for (const name of ['syslog.2.gz', 'kern.log.3.gz', 'syslog.1', 'app.2.gz', 'syslog', 'nested/syslog.4.gz']) {
    const file = path.join(logs, name); await writeFile(file, 'isolated fixture'); await utimes(file, old, old);
  }
  await writeFile(path.join(logs, 'syslog.8.gz'), 'recent archive');
  await symlink(path.join(logs, 'nested/syslog.4.gz'), path.join(logs, 'syslog.9.gz'));
  await writeFile(path.join(bin, 'sudo'), '#!/bin/sh\n[ "$1" = find ] || exit 99\nexec "$@"\n', { mode: 0o700 });
  await writeFile(path.join(bin, 'find'), '#!/bin/sh\n[ "$1" = /var/log ] || exit 98\nshift\nexec /usr/bin/find "$FIXTURE_LOG_ROOT" "$@"\n', { mode: 0o700 });
  const report = await collectHousekeeping({
    snapCache: async () => ({ status: 'permission_denied', bytes: null, count: null, complete: false }),
    scanDirectory: async () => ({ complete: true, bytes: 0 }),
    snap: async () => ({ inventoryComplete: false, rows: [] }),
    apt: async () => ({ status: 'unsupported' }), loops: async () => ({ complete: true, rows: [] }),
  });
  const script = report.commands.find(entry => entry.id === 'rotated-logs-14-days').script;
  const result = await run('bash', ['-c', script], { timeout: 5000, env: { ...process.env, PATH: bin + ':' + process.env.PATH, FIXTURE_LOG_ROOT: logs } });
  assert.deepEqual(result.stdout.trim().split('\n').map(file => path.basename(file)).sort(), ['kern.log.3.gz', 'syslog.2.gz']);
  assert.deepEqual((await readdir(logs)).sort(), ['app.2.gz', 'nested', 'syslog', 'syslog.1', 'syslog.8.gz', 'syslog.9.gz']);
  assert.equal(await readFile(path.join(logs, 'nested/syslog.4.gz'), 'utf8'), 'isolated fixture');
});

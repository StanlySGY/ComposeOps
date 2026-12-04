import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const fileSha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Hash file names, modes and bytes, including untracked, non-ignored changes.
// Ignored dependencies/configuration are deliberately not a source attestation.
export function captureSource(repo) {
  const git = args => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (fs.realpathSync(git(['rev-parse', '--show-toplevel']).trim()) !== fs.realpathSync(repo)) throw new Error('需要在 Git 仓库根目录验收');
  const hash = createHash('sha256');
  const files = [...new Set(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean))].sort();
  for (const name of files) {
    const file = path.join(repo, name);
    hash.update(JSON.stringify(name) + '\0');
    let stat;
    try { stat = fs.lstatSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!stat) { hash.update('missing\0'); continue; }
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error('验收源文件不支持目录或特殊文件：' + name);
    const bytes = stat.isSymbolicLink() ? Buffer.from(fs.readlinkSync(file)) : fs.readFileSync(file);
    // Git records the owner's executable bit, not group/other permission bits.
    // A private 0700 script and its fresh 0755 checkout are the same source.
    hash.update(`${stat.isSymbolicLink() ? 'link' : 'file'}:${stat.mode & 0o100}:${bytes.length}\0`).update(bytes);
  }
  return {
    revision: git(['rev-parse', 'HEAD']).trim(),
    tree: git(['rev-parse', 'HEAD^{tree}']).trim(),
    dirty: git(['status', '--porcelain=v1', '--untracked-files=all']).length !== 0,
    sourceSha256: hash.digest('hex'),
    lockSha256: fileSha256(path.join(repo, 'package-lock.json')),
  };
}

export function sameSource(a, b) {
  return Boolean(a && b && ['revision', 'tree', 'dirty', 'sourceSha256', 'lockSha256'].every(key => a[key] !== undefined && a[key] === b[key]));
}

export function createEvidenceDirectory(repo, requested) {
  const root = fs.realpathSync(repo);
  // Require an existing parent, resolving symlinks before creating anything.
  const parent = fs.realpathSync(path.dirname(path.resolve(requested)));
  const output = path.join(parent, path.basename(path.resolve(requested)));
  if (output === root || output.startsWith(root + path.sep)) throw new Error('验收证据必须放在仓库之外');
  fs.mkdirSync(output, { mode: 0o700 }); // EEXIST: never overwrite/reuse old evidence.
  return output;
}

export function saveReport(file, report) {
  const temp = file + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(report, null, 2) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temp, file);
}

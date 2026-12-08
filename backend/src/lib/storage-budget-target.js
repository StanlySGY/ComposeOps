import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);

/** Worker-side check, using the actual bound path immediately before writes.
 * This module deliberately has no DB import: detached workers must not open
 * or create their own copy of the panel's reservation ledger.
 */
export async function assertBudgetTarget(sample, file) {
  if (!sample) throw new Error('容量预留缺少目标文件系统证据');
  const options = { timeout: 5000, maxBuffer: 4096, env: { ...process.env, LC_ALL: 'C' } };
  const fs = await execute('stat', ['-f', '-c', '%i %t', '--', file], options);
  const node = await execute('stat', ['-c', '%d %i', '--', file], options);
  if (fs.stdout.trim().toLowerCase() !== `${sample.fsid} ${sample.fsType}` || node.stdout.trim() !== `${sample.device} ${sample.inode}`)
    throw new Error('写入目标与已预留文件系统或目录身份不一致，请重新预检');
}

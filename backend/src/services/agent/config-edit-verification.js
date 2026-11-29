import { createHash } from 'node:crypto';
import { readCompose, runConfigCheck } from '../compose-runner.js';
import { readWorkspaceCompose, runWorkspaceComposeArgs } from '../compose-workspace.js';
import { findProject } from '../scanner.js';
import { redactSecrets } from '../../lib/secret-redactor.js';

export const composeContentHash = content => createHash('sha256').update(content, 'utf8').digest('hex');

/** Verify the saved file and the complete model; never redeploy or undo an edit. */
export async function verifyConfigEdit(params, result, context = {}, dependencies = {}) {
  const io = { readCompose, runConfigCheck, readWorkspaceCompose, runWorkspaceComposeArgs, findProject, ...dependencies };
  const failure = reason => ({ valid: false, reason: `${reason}。请先重新读取并核对当前文件，勿直接重复编辑或回滚。` });
  const fileIndex = Number(params.fileIndex ?? 0);
  if (!Number.isInteger(fileIndex) || fileIndex < 0 || result?.ok !== true || result.fileIndex !== fileIndex
    || typeof result.filePath !== 'string' || !/^[a-f0-9]{64}$/.test(result.savedContentHash || '')) {
    return failure('缺少本次配置保存的文件身份或内容指纹，无法完成后置验收');
  }
  try {
    context.signal?.throwIfAborted();
    const project = context.project || await io.findProject(params.projectId || context.projectId);
    if (!project || project.id !== (params.projectId || context.projectId || project.id)) return failure('目标项目已变化或不可见');
    const read = project.mounted ? io.readCompose : io.readWorkspaceCompose;
    const matchesSaved = async () => {
      const current = await read(project, fileIndex);
      return current.path === result.filePath && composeContentHash(current.content) === result.savedContentHash;
    };
    if (!await matchesSaved()) return failure('目标文件路径或内容与本次保存记录不一致');
    context.signal?.throwIfAborted();
    if (project.mounted) await io.runConfigCheck(project, project.composeFiles);
    else {
      let stderr = '';
      const code = await io.runWorkspaceComposeArgs(project, ['config', '--quiet'], (stream, chunk) => {
        if (stream === 'stderr') stderr = (stderr + String(chunk)).slice(-4000);
      }, { timeoutMs: 30000, signal: context.signal });
      if (code !== 0) throw new Error(stderr.trim() || `Compose 合并配置校验退出码 ${code}`);
    }
    context.signal?.throwIfAborted();
    if (!await matchesSaved()) return failure('合并配置验收期间目标文件路径或内容发生变化');
    return { valid: true, status: 'passed', reason: '已核对保存文件的内容指纹，并通过完整合并配置校验；尚未部署到运行容器。' };
  } catch (error) {
    return failure('保存后的配置验收未完成：' + redactSecrets(error.message || '读取或校验失败'));
  }
}

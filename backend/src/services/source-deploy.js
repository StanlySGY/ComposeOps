import { redactSecrets } from '../lib/secret-redactor.js';
import { assertProjectHostUnchanged } from './docker-hosts.js';
import { execInRunner, withRunner } from './compose-workspace.js';
import { composeProjectOptions } from './compose-runner.js';
import { withProjectOperationLock } from './project-operation-lock.js';
import { addOperation, getSetting } from '../lib/db.js';
import { invalidateScanCache } from './scanner.js';
import { recordDeploymentCompletion, isUncertainDeploymentExit } from './deployment-outcomes.js';
import { dockerCapacity } from './docker-capacity.js';
import { withStorageReservation } from './storage-budget.js';
import { randomUUID } from 'node:crypto';

const GIT_TIMEOUT_MS = 120_000;
const COMPOSE_CONFIG_TIMEOUT_MS = 60_000;
const COMPOSE_BUILD_TIMEOUT_MS = 15 * 60_000;

function outputText(result) {
  return redactSecrets(String(result?.stderr || result?.stdout || '')).trim().slice(-4000);
}

async function runChecked(runCommand, onOutput, label, args, timeoutMs, mutation = false) {
  onOutput('stdout', '\n[' + label + '] ' + args.join(' ') + '\n');
  let result;
  try { result = await runCommand(args, { timeoutMs }); }
  catch (error) {
    error.stage = label;
    error.outcomeUnknown = mutation && error.executionStarted !== false;
    if (error.outcomeUnknown) error.message = label + '执行结果需核对，远端命令可能仍在执行；请勿直接重复部署：' + redactSecrets(error.message || '命令连接中断');
    throw error;
  }
  if (result?.code !== 0) {
    const detail = outputText(result);
    const outcomeUnknown = mutation && isUncertainDeploymentExit(result?.code);
    throw Object.assign(
      new Error(label + (outcomeUnknown ? '执行结果需核对，远端命令可能仍在执行；请勿直接重复部署' : '失败') +
        ' (exit ' + (result?.code ?? 'unknown') + ')' + (detail ? '：\n' + detail : '')),
      { statusCode: 422, code: outcomeUnknown ? 'SOURCE_DEPLOY_OUTCOME_UNKNOWN' : 'SOURCE_DEPLOY_STEP_FAILED',
        exitCode: Number.isInteger(result?.code) && result.code > 0 && result.code <= 255 ? result.code : null,
        stage: label, outcomeUnknown },
    );
  }
  return result;
}

/**
 * 执行源码更新闭环的确定性步骤。runCommand 注入点使 Git/Compose 顺序可在
 * 不连接 Docker daemon、不触碰真实仓库的情况下验证。
 */
export async function executeSourceDeployment(project, { runCommand: executeCommand, onOutput = () => {}, beforeCommand = () => {} } = {}) {
  if (typeof executeCommand !== 'function') throw new TypeError('runCommand 必须是函数');
  const runCommand = async (args, options) => { await beforeCommand(); return executeCommand(args, options); };
  const root = String(project?.workingDir || '');
  if (!root.startsWith('/')) throw Object.assign(new Error('项目工作目录不是安全的绝对路径'), { statusCode: 409 });
  if (!Array.isArray(project.composeFiles) || project.composeFiles.length === 0) {
    throw Object.assign(new Error('项目没有可用的 Compose 文件'), { statusCode: 409 });
  }

  // withRunner 已校验项目真实路径；仅信任本次命令的这一个仓库。
  const git = (...args) => ['git', '-c', `safe.directory=${root}`, '-C', root, ...args];
  const rootResult = await runChecked(runCommand, onOutput, '检查 Git 仓库根目录', git('rev-parse', '--show-prefix'), GIT_TIMEOUT_MS);
  const repoPrefix = String(rootResult.stdout || '').trim();
  if (repoPrefix) {
    throw Object.assign(new Error('项目工作目录位于 Git 仓库子目录中；为避免拉取整个父仓库，请将 Compose 项目工作目录设置为 Git 仓库根目录'), { statusCode: 409, code: 'SOURCE_DEPLOY_REPOSITORY_ROOT_MISMATCH' });
  }

  const branchResult = await runChecked(runCommand, onOutput, '检查当前分支', git('branch', '--show-current'), GIT_TIMEOUT_MS);
  const branch = String(branchResult.stdout || '').trim();
  if (!branch) throw Object.assign(new Error('当前处于 detached HEAD，无法安全执行 git pull；请先切回跟踪分支'), { statusCode: 409, code: 'SOURCE_DEPLOY_DETACHED_HEAD' });

  onOutput('stdout', '\n[检查远端跟踪分支]\n');
  let upstreamResult;
  try { upstreamResult = await runCommand(git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'), { timeoutMs: GIT_TIMEOUT_MS }); }
  catch (error) { error.outcomeUnknown = false; error.stage = '检查远端跟踪分支'; throw error; }
  const upstream = String(upstreamResult.stdout || '').trim();
  if (upstreamResult.code !== 0 || !upstream) {
    throw Object.assign(new Error('当前分支没有可用的 upstream，无法执行 git pull'), {
      statusCode: 409, code: 'SOURCE_DEPLOY_NO_UPSTREAM',
      exitCode: Number.isInteger(upstreamResult.code) && upstreamResult.code > 0 && upstreamResult.code <= 255 ? upstreamResult.code : null,
    });
  }
  onOutput('stdout', '当前分支：' + branch + ' → ' + upstream + '\n');

  const statusResult = await runChecked(runCommand, onOutput, '检查工作区是否干净', git('status', '--porcelain=v1', '--untracked-files=all'), GIT_TIMEOUT_MS);
  const dirtyEntries = String(statusResult.stdout || '').trim().split('\n').filter(Boolean);
  if (dirtyEntries.length) {
    const preview = dirtyEntries.slice(0, 20).join('\n');
    const remaining = dirtyEntries.length > 20 ? '\n……另有 ' + (dirtyEntries.length - 20) + ' 项' : '';
    throw Object.assign(
      new Error('Git 工作区存在未提交或未跟踪文件，已停止更新。请先自行处理这些文件后重试：\n' + preview + remaining),
      { statusCode: 409, code: 'SOURCE_DEPLOY_WORKTREE_DIRTY' },
    );
  }

  const beforeResult = await runChecked(runCommand, onOutput, '记录更新前版本', git('rev-parse', 'HEAD'), GIT_TIMEOUT_MS);
  const beforeCommit = String(beforeResult.stdout || '').trim();
  if (!/^[0-9a-f]{40}$/i.test(beforeCommit)) {
    throw Object.assign(new Error('无法读取更新前的 Git commit，已停止部署'), { statusCode: 409, code: 'SOURCE_DEPLOY_INVALID_HEAD' });
  }

  await runChecked(runCommand, onOutput, '拉取源码 (git pull --ff-only)', git('pull', '--ff-only'), GIT_TIMEOUT_MS, true);

  const afterResult = await runChecked(runCommand, onOutput, '记录更新后版本', git('rev-parse', 'HEAD'), GIT_TIMEOUT_MS);
  const afterCommit = String(afterResult.stdout || '').trim();
  if (!/^[0-9a-f]{40}$/i.test(afterCommit)) {
    throw Object.assign(new Error('git pull 后无法确认当前 commit，已停止 Compose 构建'), { statusCode: 409, code: 'SOURCE_DEPLOY_INVALID_HEAD' });
  }
  onOutput('stdout', '拉取后的版本：' + beforeCommit.slice(0, 7) + ' → ' + afterCommit.slice(0, 7) + '\n');
  const postPullStatus = await runChecked(runCommand, onOutput, '复查拉取后的工作区', git('status', '--porcelain=v1', '--untracked-files=all'), GIT_TIMEOUT_MS);
  if (String(postPullStatus.stdout || '').trim()) {
    throw Object.assign(new Error('git pull 后工作区出现额外修改，已停止 Compose 构建；请人工检查，不会自动清理'), { statusCode: 409, code: 'SOURCE_DEPLOY_POST_PULL_DIRTY' });
  }

  const compose = ['docker', 'compose', '--project-directory', root, ...composeProjectOptions(project, project.composeFiles)];
  await runChecked(runCommand, onOutput, '校验 Compose 配置', [...compose, 'config', '--quiet'], COMPOSE_CONFIG_TIMEOUT_MS);
  await runChecked(runCommand, onOutput, '构建并启动服务 (docker compose up -d --build)', [...compose, 'up', '-d', '--build'], COMPOSE_BUILD_TIMEOUT_MS, true);

  const result = { branch, upstream, beforeCommit, afterCommit, updated: beforeCommit !== afterCommit };
  onOutput('stdout', '\n源码更新与 Compose 构建启动命令已完成。\n分支：' + branch + ' (' + upstream + ')\n版本：' + beforeCommit.slice(0, 7) + ' → ' + afterCommit.slice(0, 7) + '\n请继续检查容器运行状态与应用健康情况；本操作不自动回退数据库或数据卷。\n');
  return result;
}

/** Git checkout must keep the host directory owner's UID/GID, not the helper's root user. */
export async function sourceGitUser(runner, project, execute = execInRunner) {
  if (runner.__ssh) return undefined; // SSH already uses the configured remote account.
  let result;
  try { result = await execute(runner, ['stat', '-c', '%u:%g', '--', project.workingDir], { timeoutMs: 15000 }); }
  catch (error) { error.executionStarted = false; error.outcomeUnknown = false; throw error; }
  const user = String(result?.stdout || '').trim();
  if (result?.code !== 0 || !/^\d{1,10}:\d{1,10}$/.test(user) || user.split(':').some(value => Number(value) >= 4294967295)) {
    throw Object.assign(new Error('无法确认源码目录所有者，本次未执行 Git 更新；请先检查目录权限。'),
      { statusCode: 409, code: 'SOURCE_DEPLOY_OWNER_UNAVAILABLE', executionStarted: false, outcomeUnknown: false });
  }
  return user;
}

/** 在项目互斥锁和对应 Docker 节点的安全工作区中执行 Git + Compose。 */
export async function runSourceDeployment(project, { onOutput = () => {}, onExec, beforeCommand = () => {}, taskId = randomUUID() } = {}) {
  return withProjectOperationLock(project.id, async () => {
    assertProjectHostUnchanged(project);
    await beforeCommand();
    return withRunner(project, async (runner) => {
      await beforeCommand();
      const gitUser = await sourceGitUser(runner, project);
      const hostId = project.host?.id || project.hostId || 'local';
      // BuildKit demand cannot be inferred from the checkout or image size.
      // Reserve an explicit admission budget; this is not a filesystem quota.
      const buildBytes = Number(getSetting(`storage.source_build_bytes.${project.id}`, 4 * 1024 ** 3));
      if (!Number.isSafeInteger(buildBytes) || buildBytes < 256 * 1024 ** 2) throw new Error('源码构建容量预算无效，请设置至少 256 MiB');
      const probe = await dockerCapacity.prepare(hostId, [
        { type: 'bind', source: '$docker-root', purpose: 'Docker 构建工作空间', bytes: buildBytes },
        { type: 'bind', source: project.workingDir, purpose: 'Git 更新工作空间', bytes: 512 * 1024 ** 2 },
      ], { beforeEffect: beforeCommand });
      return withStorageReservation({ hostId, engineId: probe.engineId, projectId: project.id, operation: 'source.deploy', taskId },
        probe.collect, async (reservation, markStarted) => {
          await probe.assertCurrent();
          onOutput('stdout', `\n容量预留 ${reservation.id}：构建 ${buildBytes} 字节，Git 更新 512 MiB；这是预计需求，不是硬配额。\n`);
          const result = await executeSourceDeployment(project, {
            beforeCommand: async () => { await beforeCommand(); await probe.assertCurrent(); },
            onOutput: (stream, chunk) => onOutput(stream, redactSecrets(String(chunk ?? ''))),
            runCommand: async (args, options) => {
              if (args.includes('pull') || (args[0] === 'docker' && args.includes('up'))) markStarted();
              return execInRunner(runner, args, {
                timeoutMs: options.timeoutMs,
                ...(args[0] === 'git' && gitUser !== undefined ? { user: gitUser } : {}),
                onOutput: (stream, chunk) => onOutput(stream, redactSecrets(String(chunk ?? ''))),
                onExec,
              });
            },
          });
          assertProjectHostUnchanged(project);
          return { ...result, storageReservationId: reservation.id };
        });
    });
  });
}


/** The operation history is supplementary; the deployment job owns the result. */
export async function runRecordedSourceDeployment(project, options = {}, dependencies = {}) {
  const deploy = dependencies.runSourceDeployment || runSourceDeployment;
  const warnings = [];
  let output = '', ok = false;
  const onOutput = (type, text) => {
    output = (output + text).slice(-20000);
    options.onOutput?.(type, text);
  };
  try {
    const result = await deploy(project, { ...options, onOutput });
    ok = true;
    return { ...result, ok: true, warnings, projectId: project.id, workingDir: project.workingDir,
      message: '源码更新与 Compose 构建启动命令已完成，请检查容器健康状态。' };
  } catch (error) {
    output = (output + '\n' + redactSecrets(error.message)).slice(-20000);
    error.warnings = warnings;
    throw error;
  } finally {
    recordDeploymentCompletion({ warnings, invalidate: dependencies.invalidateScanCache || invalidateScanCache,
      recordOperation: dependencies.addOperation || addOperation, onOutput,
      operation: { projectId: project.id, projectName: project.projectName, action: 'source.deploy',
        status: ok ? 'success' : 'failed', detail: output },
    });
  }
}

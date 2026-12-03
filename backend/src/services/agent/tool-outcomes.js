import { isUncertainDeploymentExit } from '../deployment-outcomes.js';

// Runtime health cannot replace the receipt of the command just submitted.
// Non-command tools and pending background tasks may legitimately omit exitCode.
export function toolResultFailure(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.outcomeUnknown === true || result.verification?.status === 'unknown' ||
      (Object.hasOwn(result, 'exitCode') && isUncertainDeploymentExit(result.exitCode))) {
    return { status: 'unknown', reason: '操作结果未确认，命令可能仍在执行；请核对原任务与实际资源，不要自动重试。' };
  }
  if (Object.hasOwn(result, 'exitCode') && result.exitCode !== 0) {
    return { status: 'failed', reason: `命令退出码为 ${result.exitCode}，未确认本次操作成功；请核对已发生的变更。` };
  }
  if (result.success === false || result.ok === false) {
    return { status: 'failed', reason: '执行器未确认操作成功，请核对原始结果；不要依据其他资源的运行状态重试。' };
  }
  return null;
}

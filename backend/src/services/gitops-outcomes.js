import { addOperation } from '../lib/db.js';
import { redactSecrets } from '../lib/secret-redactor.js';

const WARNINGS = {
  state_not_saved: '工作区文件操作已完成，但仓库状态未保存；列表可能显示旧状态，请核对工作区提交，无需重复执行文件操作。',
  event_not_recorded: '操作已完成，但事件中心记录未确认；请检查平台数据库与日志，无需重复执行。',
  operation_not_recorded: '操作已完成，但操作历史记录未确认；请检查平台数据库与日志，无需重复执行。',
};

/** Secondary persistence failures never reverse a confirmed primary result. */
export function withGitOpsWarning(result, code, error) {
  const message = WARNINGS[code];
  if (!message) throw new Error('未知的 GitOps 结果提示');
  console.warn(`[GitOps] ${code}: ${message}`, redactSecrets(String(error?.message || '').slice(0, 1000)));
  return { ...result, warnings: [...(result.warnings || []), { code, message }] };
}

export function recordGitOpsOperation(result, operation) {
  try {
    addOperation(operation);
    return result;
  } catch (error) {
    return withGitOpsWarning(result, 'operation_not_recorded', error);
  }
}

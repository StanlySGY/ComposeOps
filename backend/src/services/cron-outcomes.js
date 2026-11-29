import { addOperation } from '../lib/db.js';
import { redactSecrets } from '../lib/secret-redactor.js';

const messages = {
  event_not_recorded: '事件中心记录未确认，请检查平台数据库与日志。',
  operation_not_recorded: '操作历史记录未确认，请检查平台数据库与日志。',
  run_not_recorded: '本次执行历史未能保存，计划已暂停待核对；请检查实际目标，不要自动重复执行。',
  warning_not_saved: '附加提示未能写入执行历史，请保留当前提示并检查平台日志。',
};
export function addCronWarning(warnings, code, error) {
  const message = messages[code];
  if (!message) throw new Error('未知的计划任务记录提示');
  if (!warnings.some(warning => warning.code === code)) warnings.push({ code, message });
  console.warn(`[cron-scheduler] ${code}:`, redactSecrets(String(error?.message || '').slice(0, 1000)));
}
export function recordCronOperation(result, operation) {
  try { addOperation(operation); return result; }
  catch (error) {
    const warnings = [...(result.warnings || [])];
    addCronWarning(warnings, 'operation_not_recorded', error);
    return { ...result, warnings };
  }
}
export function withCronFailureWarnings(error, warnings) {
  if (!warnings.length) return error;
  error.warnings = [...(error.warnings || []), ...warnings.filter(warning => !error.warnings?.some(item => item.code === warning.code))];
  error.message += `；附加记录提示：${warnings.map(warning => warning.message).join('')}`;
  return error;
}

import { addOperation } from '../lib/db.js';
import { redactSecrets } from '../lib/secret-redactor.js';
import { recordEvent } from './event-center.js';

const MESSAGES = {
  operation_not_recorded: '操作历史记录未确认，请检查平台数据库与日志。',
  event_not_recorded: '事件中心记录未确认，请检查平台数据库与日志。',
  retention_incomplete: '新备份已保存，但部分超限旧备份未能清理，请检查备份列表和磁盘空间。',
  verification_not_recorded: '演练结果未能保存，列表可能仍显示旧状态，请检查平台数据库与日志。',
};

/** Only secondary reporting/retention belongs here; archive and restore failures still throw. */
export function addVolumeWarning(warnings, code, error) {
  const message = MESSAGES[code];
  if (!message) throw new Error('未知的卷操作结果提示');
  if (!warnings.some(warning => warning.code === code)) warnings.push({ code, message });
  console.warn(`[volume-backup] ${code}:`, redactSecrets(String(error?.message || '').slice(0, 1000)));
}

export function recordVolumeOutcome(warnings, { operation, event } = {}) {
  if (operation) {
    try { addOperation(operation); }
    catch (error) { addVolumeWarning(warnings, 'operation_not_recorded', error); }
  }
  if (event) {
    try { recordEvent(event); }
    catch (error) { addVolumeWarning(warnings, 'event_not_recorded', error); }
  }
}

export function volumeOutcomeWarnings(warnings) {
  return warnings.length ? { warnings: [...warnings] } : {};
}

export function volumeOutcomeFailure(message, warnings, extra = {}) {
  return Object.assign(new Error(message + (warnings.length ? `；附加记录提示：${warnings.map(warning => warning.message).join('')}` : '')), {
    statusCode: 502, ...volumeOutcomeWarnings(warnings), ...extra,
  });
}

export function volumeWarningSummary(warnings) {
  return warnings?.length ? `；附加提示：${[...new Set(warnings.map(warning => warning.message))].join('')}已完成的操作无需重复执行。` : '';
}

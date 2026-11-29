/** A secondary delivery failure must not invite repeating a completed checkout. */
export function gitopsNotificationWarning(notification) {
  const messages = {
    failed: '回滚通知发送失败；文件回滚已完成，无需重复回滚。',
    outcome_unknown: '回滚通知送达状态未知，请先核对接收端；文件回滚已完成，无需重复回滚。',
    partial: '回滚通知仅部分渠道确认接收，请核对其他接收端；文件回滚已完成，无需重复回滚。',
  };
  return messages[notification?.status] || '';
}

export function gitopsResultWarning(result) {
  const messages = {
    state_not_saved: '仓库状态未保存，列表可能显示旧值',
    event_not_recorded: '事件中心记录未确认',
    operation_not_recorded: '操作历史记录未确认',
  };
  const warnings = Array.isArray(result?.warnings) ? result.warnings : [];
  const issues = [...new Set(warnings.map(item => messages[item?.code]).filter(Boolean))];
  const recording = issues.length ? issues.join('；') + '。请核对工作区提交并检查平台数据库与日志，无需重复执行。' : '';
  return [gitopsNotificationWarning(result?.notification), recording].filter(Boolean).join('\n');
}

/** A secondary delivery failure must not invite repeating a completed checkout. */
export function gitopsNotificationWarning(notification) {
  const messages = {
    failed: '回滚通知发送失败；文件回滚已完成，无需重复回滚。',
    outcome_unknown: '回滚通知送达状态未知，请先核对接收端；文件回滚已完成，无需重复回滚。',
    partial: '回滚通知仅部分渠道确认接收，请核对其他接收端；文件回滚已完成，无需重复回滚。',
  };
  return messages[notification?.status] || '';
}

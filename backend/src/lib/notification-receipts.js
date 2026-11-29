const MAX_RECEIPT_BYTES = 64 * 1024;

function unknownReceipt(cause) {
  return Object.assign(new Error('通知业务回执无效或未读完，结果未知，请核对接收端', { cause }), {
    code: 'NOTIFICATION_OUTCOME_UNKNOWN', outcomeUnknown: true, retryable: false,
  });
}

/** Provider response text can contain credentials or echo submitted data. Only
 * expose the provider's numeric code; never include its raw error description. */
export async function verifyNotificationReceipt(response, type) {
  let value;
  try {
    let bytes = 0, text = '';
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > MAX_RECEIPT_BYTES) throw new Error('receipt_limit');
      text += decoder.decode(chunk, { stream: true });
    }
    value = JSON.parse(text + decoder.decode());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_receipt');
  } catch (error) { throw unknownReceipt(error); }

  let code, accepted;
  if (type === 'telegram') {
    if (typeof value.ok !== 'boolean') throw unknownReceipt();
    accepted = value.ok;
    code = Number.isSafeInteger(value.error_code) ? value.error_code : null;
  } else {
    let codes = type === 'feishu'
      ? [value.code, value.StatusCode].filter(item => item !== undefined)
      : [type === 'wecom' || type === 'dingtalk' ? value.errcode : value.code];
    // DingTalk's older APIs also document decimal strings as error codes.
    if (type === 'dingtalk') codes = codes.map(item => typeof item === 'string' && /^-?(0|[1-9]\d*)$/.test(item) ? Number(item) : item);
    if (!codes.length || !codes.every(Number.isSafeInteger)) throw unknownReceipt();
    code = codes.find(item => item !== (type === 'bark' ? 200 : 0));
    accepted = code === undefined;
  }
  if (!accepted) {
    const seconds = type === 'telegram' && code === 429 ? value.parameters?.retry_after : undefined;
    const retryAfterMs = Number.isSafeInteger(seconds) && seconds >= 0 && Number.isSafeInteger(Date.now() + seconds * 1000) ? seconds * 1000 : undefined;
    throw Object.assign(new Error(`通知渠道拒绝发送（${type}${code == null ? '' : `，错误码 ${code}`}）`), {
      code: 'NOTIFICATION_REJECTED', outcomeUnknown: false, retryable: retryAfterMs !== undefined,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }
}

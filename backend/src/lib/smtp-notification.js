const TIMEOUT_MS = 10000;

function smtpFailure(error) {
  if (error.code === 'NOTIFICATION_PARTIAL' || error.code === 'NOTIFICATION_OUTCOME_UNKNOWN') return error;
  const responseCode = Number(error.responseCode);
  if (Number.isInteger(responseCode) && responseCode >= 400 && responseCode < 600) {
    return Object.assign(new Error(`邮件服务器拒绝发送（SMTP ${responseCode}）`), {
      retryable: responseCode < 500, outcomeUnknown: false,
    });
  }
  if (error.code === 'EDNS' || [error.code, error.originalCode].includes('ECONNREFUSED')) {
    return Object.assign(new Error('邮件服务器连接未建立，尚未发送'), { retryable: true, outcomeUnknown: false });
  }
  if (['EAUTH', 'ETLS', 'EENVELOPE', 'ERR_ACCESS_DENIED'].includes(error.code)) {
    return Object.assign(new Error('邮件鉴权、加密连接或收件配置无效，尚未发送'), { retryable: false, outcomeUnknown: false });
  }
  // Nodemailer reports command=CONN for socket failures even after DATA. It
  // cannot establish whether the receiver accepted the message before closing.
  return Object.assign(new Error('未收到邮件发送回执，结果未知，请核对接收端'), {
    code: 'NOTIFICATION_OUTCOME_UNKNOWN', outcomeUnknown: true, retryable: false,
  });
}

export async function sendEmailNotification(config, title, body) {
  if (!config.smtpHost || !config.emailTo || !(config.emailFrom || config.smtpUser)) {
    throw Object.assign(new Error('邮件服务器、发件人与收件人配置不完整，尚未发送'), { retryable: false });
  }
  const nodemailer = (await import('nodemailer')).default;
  const transporter = nodemailer.createTransport({
    host: config.smtpHost, port: config.smtpPort, secure: !!config.smtpSecure,
    connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS,
    dnsTimeout: TIMEOUT_MS,
    auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPassword } : undefined,
  });
  try {
    const info = await transporter.sendMail({ from: config.emailFrom || config.smtpUser, to: config.emailTo, subject: title, text: body });
    if (!Array.isArray(info.accepted) || !info.accepted.length || !Array.isArray(info.rejected)) throw new Error('invalid_smtp_receipt');
    const acceptedCount = info.accepted.length, rejectedCount = info.rejected.length;
    if (rejectedCount) throw Object.assign(new Error(`邮件服务器接受 ${acceptedCount} 个收件人，拒绝 ${rejectedCount} 个；请核对收件配置，不会自动重发`), {
      code: 'NOTIFICATION_PARTIAL', partial: true, retryable: false, outcomeUnknown: false, acceptedCount, rejectedCount,
    });
    return { acknowledgement: 'smtp', acceptedCount, rejectedCount };
  } catch (error) { throw smtpFailure(error); }
  finally { try { transporter.close(); } catch { /* Cleanup must not invalidate a received acknowledgement. */ } }
}

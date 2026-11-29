import { getSetting, setSetting } from '../lib/db.js';
import { verifyNotificationReceipt } from '../lib/notification-receipts.js';
import { sendEmailNotification } from '../lib/smtp-notification.js';

const CHANNEL_TYPES = ['bark', 'telegram', 'wecom', 'dingtalk', 'feishu', 'email', 'webhook'];

const DEFAULTS = {
  enabled: false,
  type: 'bark',
  endpoint: '',
  token: '',
  chatId: '',
  memoryThreshold: 90,
  dockerStorageThresholdGb: 50,
  intervalSeconds: 60,
  smtpHost: '',
  smtpPort: 465,
  smtpSecure: true,
  smtpUser: '',
  smtpPassword: '',
  emailFrom: '',
  emailTo: '',
  events: ['exit', 'oom', 'unhealthy'],
};

function blankChannel(type) {
  return {
    type,
    enabled: false,
    endpoint: '',
    token: '',
    chatId: '',
    smtpHost: '',
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: '',
    smtpPassword: '',
    emailFrom: '',
    emailTo: '',
  };
}

function clampChannel(channel) {
  const next = { ...channel };
  next.enabled = !!next.enabled;
  next.smtpPort = Math.max(1, Math.min(Number(next.smtpPort) || 465, 65535));
  next.smtpSecure = next.smtpSecure !== false;
  return next;
}

function channelFrom(source = {}, fallbackType = 'bark') {
  const type = CHANNEL_TYPES.includes(source.type) ? source.type : fallbackType;
  const next = blankChannel(type);
  for (const key of Object.keys(next)) {
    if (key === 'type') continue;
    if (source[key] !== undefined && source[key] !== 'configured') next[key] = source[key];
  }
  return clampChannel(next);
}

function assembleChannels(saved) {
  const stored = Array.isArray(saved.channels) ? saved.channels : null;
  if (!stored) {
    const legacy = channelFrom({ ...saved, enabled: true }, saved.type || 'bark');
    legacy.enabled = !!saved.enabled;
    return CHANNEL_TYPES.map((type) => (type === legacy.type ? legacy : blankChannel(type)));
  }
  return CHANNEL_TYPES.map((type) => {
    const found = stored.find((item) => item?.type === type);
    return found ? channelFrom(found, type) : blankChannel(type);
  });
}

function maskChannel(channel) {
  const copy = { ...channel };
  if (copy.token) copy.token = 'configured';
  if (copy.smtpPassword) copy.smtpPassword = 'configured';
  return copy;
}

export function getNotificationConfig(maskSecrets = false) {
  let saved = {};
  try { saved = JSON.parse(getSetting('notifications.config', '{}')); } catch { /* 坏配置按默认 */ }
  const config = { ...DEFAULTS, ...saved, channels: assembleChannels(saved) };
  if (maskSecrets) {
    if (config.token) config.token = 'configured';
    if (config.smtpPassword) config.smtpPassword = 'configured';
    config.channels = config.channels.map(maskChannel);
  }
  return config;
}

/** 用户在"触发事件"里勾选的告警类型;空/非法时回退默认三项。 */
export function enabledAlertEvents(config = null) {
  const cfg = config || getNotificationConfig(false);
  const events = cfg?.events;
  return Array.isArray(events) && events.length ? events : [...DEFAULTS.events];
}

function mirrorPrimary(next) {
  const primary = next.channels.find((channel) => channel.enabled) || next.channels[0];
  if (!primary) return next;
  next.type = primary.type;
  const credential = primary.type === 'telegram' || primary.type === 'email';
  next.endpoint = credential ? '' : (primary.endpoint || '');
  next.token = primary.token || '';
  next.chatId = primary.chatId || '';
  next.smtpHost = primary.smtpHost || '';
  next.smtpPort = primary.smtpPort;
  next.smtpSecure = primary.smtpSecure;
  next.smtpUser = primary.smtpUser || '';
  next.smtpPassword = primary.smtpPassword || '';
  next.emailFrom = primary.emailFrom || '';
  next.emailTo = primary.emailTo || '';
  return next;
}

export function saveNotificationConfig(input = {}) {
  const current = getNotificationConfig(false);
  const next = { ...current };
  for (const key of Object.keys(DEFAULTS)) {
    if (input[key] !== undefined && input[key] !== 'configured') next[key] = input[key];
  }
  if (Array.isArray(input.channels)) {
    next.channels = CHANNEL_TYPES.map((type) => {
      const incoming = input.channels.find((item) => item?.type === type);
      const prev = current.channels.find((item) => item.type === type) || blankChannel(type);
      if (!incoming) return prev;
      const merged = channelFrom({ ...prev, ...incoming, type }, type);
      if (incoming.token === undefined || incoming.token === 'configured') merged.token = prev.token;
      if (incoming.smtpPassword === undefined || incoming.smtpPassword === 'configured') merged.smtpPassword = prev.smtpPassword;
      return merged;
    });
  } else if (['type', 'endpoint', 'token', 'chatId', 'smtpHost', 'smtpPort', 'smtpSecure', 'smtpUser', 'smtpPassword', 'emailFrom', 'emailTo'].some(key => Object.hasOwn(input, key))) {
    const type = CHANNEL_TYPES.includes(next.type) ? next.type : 'bark';
    next.channels = current.channels.map((channel) => {
      if (channel.type !== type) return { ...channel, enabled: false };
      const merged = channelFrom({
        ...channel,
        endpoint: next.endpoint,
        token: input.token === 'configured' ? channel.token : next.token,
        chatId: next.chatId,
        smtpHost: next.smtpHost,
        smtpPort: next.smtpPort,
        smtpSecure: next.smtpSecure,
        smtpUser: next.smtpUser,
        smtpPassword: input.smtpPassword === 'configured' ? channel.smtpPassword : next.smtpPassword,
        emailFrom: next.emailFrom,
        emailTo: next.emailTo,
        type,
        enabled: true,
      }, type);
      return merged;
    });
  }
  mirrorPrimary(next);
  if (!CHANNEL_TYPES.includes(next.type)) throw new Error('不支持的通知类型');
  next.memoryThreshold = Math.max(1, Math.min(Number(next.memoryThreshold) || 90, 100));
  next.dockerStorageThresholdGb = Math.max(1, Number(next.dockerStorageThresholdGb) || 50);
  next.intervalSeconds = Math.max(30, Math.min(Number(next.intervalSeconds) || 60, 3600));
  next.smtpPort = Math.max(1, Math.min(Number(next.smtpPort) || 465, 65535));
  setSetting('notifications.config', JSON.stringify(next));
  return getNotificationConfig(true);
}

const NOTIFICATION_ATTEMPTS = 3;
const NOTIFICATION_TIMEOUT_MS = 10000;
const NOTIFICATION_RETRY_BASE_MS = 250;

function notificationRetryDelay(error, attempt, baseDelayMs) {
  if (Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= 0) {
    return error.retryAfterMs;
  }
  return Math.min(baseDelayMs * (2 ** attempt), 2000);
}

function isRetryableNotificationError(error) {
  if (error?.retryable === false) return false;
  if (error?.retryable === true) return true;
  if (error?.status) return [408, 425, 429].includes(Number(error.status)) || Number(error.status) >= 500;
  return false;
}

function retryAfterDelay(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const header = value.trim();
  if (/^\d+$/.test(header)) {
    const ms = Number(header) * 1000;
    return Number.isSafeInteger(ms) && Number.isSafeInteger(Date.now() + ms) ? ms : Infinity;
  }
  // Reject JavaScript date parser extensions such as negative numeric strings.
  if (!/^[A-Za-z]{3,9}[, ]/.test(header)) return undefined;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

/** Retry explicit transient rejections only. A lost POST receipt is not proof of non-delivery. */
export async function postJson(url, body, headers = {}, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const attempts = Math.max(1, Math.min(Number(options.attempts) || NOTIFICATION_ATTEMPTS, 5));
  const timeoutMs = Math.max(1, Math.min(Number(options.timeoutMs) || NOTIFICATION_TIMEOUT_MS, 60000));
  const baseDelayMs = Math.max(0, Math.min(Number(options.baseDelayMs ?? NOTIFICATION_RETRY_BASE_MS), 5000));
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const payload = JSON.stringify(body);
  let lastError;

  for (let attempt = 0; attempt < attempts; attempt++) {
    options.signal?.throwIfAborted();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(Object.assign(new Error('通知请求超时'), { code: 'NOTIFICATION_TIMEOUT' }));
    }, timeoutMs);
    timer.unref?.();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: payload,
        signal,
      });
      if (options.receiptType && (response.ok || (options.receiptType === 'telegram' && response.status === 429))) await verifyNotificationReceipt(response, options.receiptType);
      else {
        // Generic webhooks use HTTP acknowledgements. Release unused response
        // bodies without buffering them or waiting for GC.
        try { await response.body?.cancel(); } catch { /* Cleanup cannot invalidate a received acknowledgement. */ }
      }
      if (!response.ok) {
        const retryAfterMs = retryAfterDelay(response.headers?.get?.('retry-after'));
        throw Object.assign(new Error(`通知服务返回 ${response.status}`), {
          status: response.status,
          retryAfterMs,
          retryable: retryAfterMs !== Infinity && ([408, 425, 429].includes(response.status) || response.status >= 500),
        });
      }
      return;
    } catch (error) {
      if (!response) {
        throw Object.assign(new Error(controller.signal.aborted ? '通知请求超时，结果未知，请核对接收端' : '未收到通知回执，结果未知，请核对接收端', { cause: error }), {
          code: 'NOTIFICATION_OUTCOME_UNKNOWN', outcomeUnknown: true, retryable: false,
        });
      }
      if (error.code === 'NOTIFICATION_OUTCOME_UNKNOWN') throw error;
      if (options.signal?.aborted) throw options.signal.reason || error;
      lastError = error.code === 'NOTIFICATION_REJECTED' ? error : controller.signal.aborted ? controller.signal.reason || error : error;
      const headerDelay = retryAfterDelay(response.headers?.get?.('retry-after'));
      if (headerDelay !== undefined) lastError.retryAfterMs = Math.max(lastError.retryAfterMs || 0, headerDelay);
      if (lastError.retryAfterMs === Infinity) lastError.retryable = false;
      if (attempt + 1 >= attempts || !isRetryableNotificationError(lastError)) throw lastError;
      const delay = notificationRetryDelay(lastError, attempt, baseDelayMs);
      // Keep request latency bounded without shortening a server's requested
      // cooldown. Durable callers can schedule the original delay instead.
      if (delay > 5000) throw lastError;
      clearTimeout(timer);
      await sleep(delay);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('通知发送失败');
}

async function deliver(type, config, title, body) {
  if (type === 'bark') {
    if (!config.endpoint) throw new Error('未配置 Bark 地址');
    await postJson(config.endpoint, { title, body, group: 'ComposeOps' }, {}, { receiptType: type });
  } else if (type === 'telegram') {
    if (!config.token || !config.chatId) throw new Error('未配置 Telegram Token/Chat ID');
    await postJson(`https://api.telegram.org/bot${config.token}/sendMessage`, {
      chat_id: config.chatId,
      text: `${title}\n${body}`,
    }, {}, { receiptType: type });
  } else if (type === 'wecom') {
    if (!config.endpoint) throw new Error('未配置企业微信 Webhook');
    await postJson(config.endpoint, { msgtype: 'text', text: { content: `${title}\n${body}` } }, {}, { receiptType: type });
  } else if (type === 'dingtalk') {
    if (!config.endpoint) throw new Error('未配置钉钉 Webhook');
    await postJson(config.endpoint, { msgtype: 'text', text: { content: `${title}\n${body}` } }, {}, { receiptType: type });
  } else if (type === 'feishu') {
    if (!config.endpoint) throw new Error('未配置飞书 Webhook');
    await postJson(config.endpoint, { msg_type: 'text', content: { text: `${title}\n${body}` } }, {}, { receiptType: type });
  } else if (type === 'webhook') {
    if (!config.endpoint) throw new Error('未配置 Webhook');
    await postJson(config.endpoint, { title, body, source: 'ComposeOps', timestamp: new Date().toISOString() });
  } else if (type === 'email') {
    return sendEmailNotification(config, title, body);
  } else {
    throw new Error('不支持的通知类型');
  }
}

function resolveChannel(channel, storedChannels) {
  const prev = storedChannels.find((item) => item.type === channel.type) || blankChannel(channel.type);
  const resolved = channelFrom({ ...prev, ...channel, type: channel.type }, channel.type);
  if (!channel.token || channel.token === 'configured') resolved.token = prev.token || '';
  if (!channel.smtpPassword || channel.smtpPassword === 'configured') resolved.smtpPassword = prev.smtpPassword || '';
  resolved.enabled = !!channel.enabled;
  return resolved;
}

export async function sendNotification(title, body, override = null) {
  const stored = getNotificationConfig(false);
  const config = override ? { ...stored, ...override, channels: stored.channels } : stored;
  if (!config.enabled && !override) return { skipped: true };
  if (override && override.enabled === false) return { skipped: true };
  const incoming = Array.isArray(override?.channels) ? override.channels : (override ? null : stored.channels);
  const enabled = (incoming || [{ ...config, type: config.type, enabled: true }])
    .filter((item) => item?.enabled)
    .map((item) => resolveChannel(item, stored.channels));
  if (!enabled.length) throw new Error('未启用任何通知渠道');
  const results = [];
  for (const channel of enabled) {
    try {
      const receipt = await deliver(channel.type, { ...config, ...channel }, title, body);
      results.push({ type: channel.type, ok: true, ...receipt });
    } catch (error) {
      results.push({ type: channel.type, ok: false, error: error.message, outcomeUnknown: !!error.outcomeUnknown, retryable: error.retryable !== false,
        ...(error.partial ? { partial: true, acceptedCount: error.acceptedCount, rejectedCount: error.rejectedCount } : {}),
        ...(Number.isFinite(error.retryAfterMs) ? { retryAfterMs: error.retryAfterMs } : {}) });
    }
  }
  if (!results.some((item) => item.ok || item.partial)) {
    throw Object.assign(new Error(results.map((item) => `${item.type}: ${item.error}`).join('; ')), {
      results, outcomeUnknown: results.some(item => item.outcomeUnknown), retryable: results.some(item => item.retryable),
      retryAfterMs: Math.max(0, ...results.filter(item => item.retryable).map(item => item.retryAfterMs || 0)),
    });
  }
  return { ok: true, results };
}

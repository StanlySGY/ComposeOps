import { redactSecretValue, redactSecrets } from './secret-redactor.js';
import { stripAgentInternalText } from './agent-protocol-core.js';
import { stripTextToolProtocol } from '../services/ai.js';

const INTERNAL_TOKEN_PATTERN = /\btool_(?:call|calls|ca)\b|<\/?tool(?:[_ ]?[a-z]*)?/gi;

function cleanText(value) {
  const cleaned = stripAgentInternalText(stripTextToolProtocol(String(value || '')))
    .replace(INTERNAL_TOKEN_PATTERN, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  return redactSecrets(cleaned);
}

function cleanError(value) {
  const text = cleanText(value);
  return text.replace(/(?:工具|tool)\s*[：:]?\s*[\w.-]+/gi, '操作');
}

function cleanUsage(value) {
  if (!value || typeof value !== 'object') return null;
  const usage = {};
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens', 'rounds']) {
    if (value[key] === null || value[key] === undefined || value[key] === '') continue;
    const number = Number(value[key]);
    if (Number.isFinite(number) && number >= 0) usage[key] = Math.floor(number);
  }
  return Object.keys(usage).length ? usage : null;
}

export function toPublicAgentEvent(event) {
  if (!event || typeof event !== 'object') return null;
  // token 必须原样透传:分片在 ai.js 发射层已完成全量、有状态的协议剥离,
  // 这里若逐 token 再清洗(trim/正则),会吃掉分片边界的空白与换行,
  // 造成表格、代码块与前文粘连,以及英文词间空格丢失。
  if (event.type === 'token') return { type: 'token', content: String(event.content ?? '') };
  if (['channel_selected', 'channel_failed', 'channel_skipped'].includes(event.type)) {
    return { type: event.type, channelId: String(event.channelId || '').slice(0, 64),
      channelName: cleanText(event.channelName).slice(0, 80), model: cleanText(event.model).slice(0, 200), content: cleanText(event.content).slice(0, 400) };
  }
  if (event.type === 'durable_run') return { type: 'durable_run', runId: String(event.runId || '').slice(0, 128), status: String(event.status || '').slice(0, 32) };
  if (event.type === 'done') {
    // planId 是本次执行的审计主键,供前端把"点赞/点踩"精确写回对应计划。
    const publicEvent = { type: event.type, content: cleanText(event.content), planId: event.planId ? String(event.planId) : '' };
    const usage = cleanUsage(event.usage);
    if (usage) publicEvent.usage = usage;
    return publicEvent;
  }
  if (event.type === 'confirmation_required') {
    return {
      type: 'confirmation_required',
      executionId: String(event.executionId || ''),
      toolCallId: String(event.toolCallId || ''),
      tool: String(event.tool || ''),
      params: redactSecretValue(event.params || {}),
      // risk 透出给前端:critical 操作"本会话不再询问"不生效,弹窗要据此隐藏记忆按钮。
      risk: String(event.risk || ''),
      description: cleanText(event.description) || '该操作会修改系统状态,请确认是否继续。',
    };
  }
  if (event.type === 'action_completed') {
    return { type: 'action_completed', kind: event.kind, tool: String(event.tool || ''), projectId: event.projectId || null, hostId: event.hostId || null, ...(event.kind === 'cron_created' ? { result: redactSecretValue(event.result || {}) } : {}) };
  }
  if (event.type === 'tool_result' && event.tool === 'ui.present' && event.result?.success && Array.isArray(event.result?.result?.blocks)) {
    return { type: 'ui_present', toolCallId: String(event.toolCallId || ''), blocks: redactSecretValue(event.result.result.blocks).slice(0, 8) };
  }
  if (event.type === 'tool_result') {
    const result = redactSecretValue(event.result?.result);
    if (event.tool === 'project.list_managed' && Array.isArray(result)) return { type: 'context_data', toolCallId: String(event.toolCallId || ''), kind: 'projects', projects: result };
    if (event.tool === 'web.search' && Array.isArray(result?.sources)) return { type: 'context_data', toolCallId: String(event.toolCallId || ''), kind: 'search_sources', sources: result.sources };
    // 通用工具结果:只透出成败、耗时与脱敏摘要,不把完整结果体交给前端。
    // 失败摘要优先给可读的错误原因,绝不把 durationMs 等内部计时字段伪装成错误正文。
    // 成功结果摘要最多 600 字符,避免列表类工具被过早截断。
    let summary = '';
    const unsuccessful = event.result?.success === false;
    const human = [result?.message, result?.note, result?.summary].find((value) => typeof value === 'string' && value.trim());
    if (unsuccessful) {
      summary = cleanError(event.result?.error || result?.error || result?.message || '');
      if (!summary && human) summary = cleanText(human);
      if (!summary) summary = '操作失败，未返回详细原因';
    } else if (human) {
      summary = cleanText(human).slice(0, 600);
    } else if (result === undefined || result === null || (typeof result === 'object' && !Array.isArray(result) && Object.keys(result).length === 0) || (Array.isArray(result) && result.length === 0)) {
      summary = '执行成功，该操作没有返回数据';
    } else {
      try {
        const serialized = JSON.stringify(result);
        if (typeof serialized === 'string') summary = serialized.slice(0, 600);
      } catch { /* 结果不可序列化时使用下方的人话兜底。 */ }
    }
    if (!summary || summary === '{}' || summary === '[]' || summary === 'null') {
      summary = unsuccessful ? '操作失败，未返回详细原因' : '执行成功，该操作没有返回数据';
    }
    if (event.tool === 'notification.test' && Array.isArray(result?.results) && result.results.length) {
      const names = { bark: 'Bark', telegram: 'Telegram', wecom: '企业微信', dingtalk: '钉钉', feishu: '飞书', email: '邮件', webhook: 'Webhook' };
      const receipts = result.results.slice(0, 7).map(item => {
        const status = item.outcomeUnknown ? '结果未知' : item.partial ? '部分接收' : item.ok ? '已确认接收' : '失败';
        const error = item.error ? `（${cleanError(item.error).slice(0, 100)}）` : '';
        return `${names[item.type] || '通知渠道'}：${status}${error}`;
      });
      summary = [...receipts, '渠道接收不代表收件人实际送达或已阅读。'].join('\n');
    }
    if (event.tool === 'web.interact') {
      const page = result?.page || {};
      const rawScreenshot = event.result?.result?.page?.screenshotBase64;
      const screenshotBase64 = typeof page.screenshotBase64 === 'string' ? page.screenshotBase64 : '';
      const browserPreview = typeof rawScreenshot === 'string' && rawScreenshot.length <= 120000 && /^[A-Za-z0-9+/=]{1,120000}$/.test(screenshotBase64)
        ? { title: String(page.title || '').slice(0, 200), url: String(page.url || '').slice(0, 2048), screenshotBase64 }
        : null;
      const pageTitle = String(page.title || page.url || '网页').slice(0, 160);
      const steps = Array.isArray(page.steps) ? page.steps.length : 0;
      const summary = event.result?.success
        ? '已读取页面「' + pageTitle + '」，当前 ' + (Number(page.tabCount) || 1) + ' 个标签页，完成 ' + steps + ' 步交互。'
        : cleanError(event.result?.error || result?.error || '网页交互失败');
      return {
        type: 'tool_result', toolCallId: String(event.toolCallId || ''), tool: 'web.interact',
        success: !!event.result?.success, durationMs: Number(event.result?.durationMs || 0),
        summary, error: event.result?.success ? '' : summary,
        ...(browserPreview ? { browserPreview } : {}),
      };
    }
    return {
      type: 'tool_result',
      toolCallId: String(event.toolCallId || ''),
      tool: String(event.tool || ''),
      success: !!event.result?.success,
      durationMs: Number(event.result?.durationMs || 0),
      summary,
      ...(event.result?.postconditionStatus ? { verification: { status: String(event.result.postconditionStatus).slice(0, 32), reason: cleanText(event.result.postconditionReason).slice(0, 600) } } : {}),
      error: event.result?.success ? '' : cleanError(event.result?.error || result?.error || ''),
    };
  }
  if (event.type === 'tool_requested') {
    let paramsText = '';
    try { paramsText = JSON.stringify(redactSecretValue(event.params || {})).slice(0, 600); } catch { /* 参数仅用于展示,序列化失败时留空。 */ }
    return { type: 'tool_requested', toolCallId: String(event.toolCallId || ''), tool: String(event.tool || ''), paramsText };
  }
  // 思考/执行进度轨迹:元数据已脱敏,只透出阶段与一句话内容,供"执行动态"面板实时展示
  if (event.type === 'trace' && event.trace) {
    return {
      type: 'trace',
      phase: String(event.trace.phase || ''),
      content: cleanText(String(event.trace.content || '')).slice(0, 200),
      round: Number(event.trace.metadata?.loopCount) || 0,
    };
  }
  // 本次用户消息的落库 id:供前端"编辑并重发"时截断对应历史,保持前后端一致
  if (event.type === 'session_meta') {
    return { type: 'session_meta', userMessageId: Number(event.userMessageId) || 0 };
  }
  // 思考过程:两种事件
  //   thinking  = 轮次分隔(只有 round,没有正文),前端据此开一个新的思考轮次分组;
  //   reasoning = 模型真实推理增量(流式),原样透传不截断——截断会让思考过程看起来"没内容"。
  if (event.type === 'thinking') {
    return { type: 'thinking', round: Number(event.round) || 0, content: cleanText(String(event.content || '')).slice(0, 400) };
  }
  if (event.type === 'reasoning') {
    return { type: 'reasoning', round: Number(event.round) || 0, content: String(event.content ?? '') };
  }
  if (event.type === 'tool_executing') {
    // 执行参数必须透出:此前只带工具名,点开"参数与结果"是空的,用户看不到 Agent 到底要做什么。
    let paramsText = '';
    try { paramsText = JSON.stringify(redactSecretValue(event.params || {})).slice(0, 800); } catch { /* 参数仅用于展示,序列化失败时留空。 */ }
    return { type: 'tool_executing', toolCallId: String(event.toolCallId || ''), tool: String(event.tool || ''), paramsText };
  }
  if (event.type === 'tool_rejected') return { type: 'tool_rejected', toolCallId: String(event.toolCallId || ''), tool: String(event.tool || '') };
  if (event.type === 'tool_error') return { type: 'tool_error', toolCallId: String(event.toolCallId || ''), tool: String(event.tool || ''), error: cleanError(event.error) };
  // 本轮生效的审批模式:此前被本层丢弃,后端 /agent/approval-mode 因此成了无人的孤岛,
  // 前端也无从显示"现在到底问不问"。透出后工作台据此渲染模式选择器。
  if (event.type === 'approval_mode') return { type: 'approval_mode', mode: String(event.mode || 'ask') };
  // 达到最大循环次数:此前被本层丢弃,前端只看到流关闭无任何提示。
  if (event.type === 'max_loops_reached') return { type: 'max_loops_reached', maxLoops: Number(event.maxLoops) || 0 };
  // 后台任务搭车通知:一行式任务摘要,已脱敏(drainTaskNotifications 只给状态与尾部预览)
  if (event.type === 'task_notice') return { type: 'task_notice', content: cleanText(String(event.content || '')).slice(0, 1000) };
  // 会话自动压缩通知:一行式说明,前端以提示条同步展示(与 task_notice 同款 UI)。
  if (event.type === 'compaction') return { type: 'compaction', content: cleanText(String(event.content || '')).slice(0, 300), compactedMessages: Number(event.compactedMessages) || 0 };
  if (event.type === 'error') return { type: 'error', content: cleanError(event.error || event.content) || 'Agent 执行失败' };
  if (event.type === 'interrupted') return { type: 'interrupted', reason: cleanText(event.reason || event.content) || '执行已中断' };
  return null;
}

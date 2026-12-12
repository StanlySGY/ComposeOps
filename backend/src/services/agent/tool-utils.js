/**
 * Agent Tool Loop 工具函数集合。
 * 从 engine.js 拆出，纯函数无副作用。
 */

export function safeJson(value) {
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

/** 工具结果回喂 LLM 前截断:超过阈值保留首尾,防止日志大文本撑爆上下文。 */
const TOOL_RESULT_MAX = 24000;
export function truncateToolResult(text) {
  if (typeof text !== 'string' || text.length <= TOOL_RESULT_MAX) return text;
  const half = Math.floor(TOOL_RESULT_MAX / 2);
  return `${text.slice(0, half)}\n…[已截断 ${text.length - TOOL_RESULT_MAX} 字符]…\n${text.slice(-half)}`;
}

/** 宏的叶子结果也带共享 trace；仅移除执行信封中的轨迹，不改工具证据或公开动态。 */
export function compactModelToolResult(result) {
  const { thoughts: _thoughts, ...compact } = result;
  if (compact.isMacro && Array.isArray(compact.steps)) compact.steps = compact.steps.map(compactModelToolResult);
  if (compact.result?.page?.screenshotBase64) {
    compact.result = { ...compact.result, page: { ...compact.result.page, screenshotBase64: undefined } };
  }
  return compact;
}

/**
 * 静默轮次恢复(借鉴 EnsoCode silentTurn):模型返回了空轮(既无文本也无
 * 工具调用)时,不是继续空转或直接失败,而是剔掉空消息、在 system 末尾
 * 追加一次性 nudge 后重跑。最多重试一次;再次静默按失败收场。
 */
export const SILENT_TURN_NUDGE = `\n\n[系统提示]上一轮你没有输出任何内容,也没有调用任何工具。请直接用简体中文回答用户,或在需要信息时调用合适的工具;不要输出空白回复。`;

export function isSilentTurn(responseText, toolCalls) {
  return !String(responseText || '').trim() && !(Array.isArray(toolCalls) && toolCalls.length);
}

/** 累计单轮 LLM 用量到执行级汇总(Tool Loop 多轮工具调用时 done 事件需要全程总量)。 */
export function accumulateUsage(total, usage) {
  if (!usage || typeof usage !== 'object') return;
  const values = {};
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
    const value = Number(usage[key]);
    if (Number.isFinite(value) && value >= 0) values[key] = Math.floor(value);
  }
  if (!Object.keys(values).length) return;
  total.prompt_tokens += values.prompt_tokens || 0;
  total.completion_tokens += values.completion_tokens || 0;
  total.total_tokens += values.total_tokens ?? ((values.prompt_tokens || 0) + (values.completion_tokens || 0));
  total.rounds = (total.rounds || 0) + 1;
}

/** done 事件的 usage:有累计则输出全程总量(保留最后一轮的扩展字段),否则回退最后一轮原值。 */
export function buildDoneUsage(total, lastUsage) {
  if (!total.rounds) return lastUsage || null;
  return { ...(lastUsage || {}), ...total };
}

/** Classify tool execution error into categories for episodic memory. */
export function classifyToolError(errorMsg) {
  const text = String(errorMsg || '').toLowerCase();
  if (/timeout|超时/i.test(text)) return 'timeout';
  if (/permission|denied|forbidden|403/i.test(text)) return 'permission';
  if (/not found|404|不存在/i.test(text)) return 'not_found';
  if (/conflict|409|已存在/i.test(text)) return 'conflict';
  if (/network|econnrefused|econnreset/i.test(text)) return 'network';
  if (/disk|space|no space/i.test(text)) return 'disk';
  if (/memory|oom/i.test(text)) return 'memory';
  return 'unknown';
}

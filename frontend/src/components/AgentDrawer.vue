<!-- eslint-disable vue/no-v-html -- 放大浮层内容来自 renderAgentMarkdown 的 DOMPurify 净化结果。 -->
<template>
  <div v-if="open" class="agent-drawer-layer">
    <div class="agent-drawer-backdrop" aria-hidden="true" @click="closeAgent"></div>
    <aside ref="drawerEl" class="agent-drawer" role="dialog" aria-modal="true" :aria-label='tUi("页面 Agent")' tabindex="-1" @keydown="trapDrawerTab">
      <button type="button" class="agent-drawer-handle flex w-full justify-center border-0 bg-transparent pt-2 pb-0 md:hidden cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent" :aria-label='tUi("关闭 Agent")' @click="closeAgent">
        <span aria-hidden="true" class="h-1 w-10 rounded-full bg-surface-600"></span>
      </button>
      <header class="agent-drawer-head">
        <div class="flex min-w-0 items-center gap-2"><Bot class="h-4 w-4 text-status-info" /><div class="min-w-0"><strong class="block truncate">{{ tUi("页面 Agent") }}</strong><small class="block truncate">{{ pageContext.page || tUi("当前页面") }} · {{ pageContext.mode || tUi("运维问答与操作") }}</small></div></div>
        <div class="flex items-center gap-1"><button class="icon-btn" :title='tUi("新建会话(清空当前上下文)")' :aria-label='tUi("新建会话")' :disabled="busy" @click="startFreshSession"><MessageSquarePlus class="h-4 w-4" /></button><button class="icon-btn" :title='tUi("中断执行")' :aria-label='tUi("中断执行")' :disabled="!running" @click="interrupt"><Square class="h-4 w-4" /></button><button class="icon-btn" :title='tUi("关闭 Agent")' :aria-label='tUi("关闭 Agent")' @click="closeAgent"><X class="h-4 w-4" /></button></div>
      </header>
      <div class="agent-drawer-context"><span>{{ tUi("已携带当前页面上下文") }}</span><small>{{ contextSummary }}</small></div>
      <AgentRunsPanel :session-id="sessionId" :running="running" />
<AgentOperationsPanel :session-id="sessionId" :running="running" />
      <div ref="scrollEl" class="agent-drawer-messages" @scroll="onScroll" @click="handleRichBlockClick">
        <p v-if="running && !messages.length" class="agent-drawer-status" role="status">{{ tUi("正在准备会话…") }}</p><div v-else-if="!messages.length" class="agent-drawer-empty"><SceneIllustration kind="assistant" class="drawer-welcome-art" sizes="180px" /><p>{{ tUi("可以询问当前页面的数据、状态或操作方式。") }}</p><button class="preset-chip" @click="input = defaultPrompt; focusInput()">{{ defaultPrompt }}</button></div>
        <article v-for="message in messages" :key="message.id" class="agent-drawer-message" :class="message.role">
          <div class="agent-drawer-avatar"><UserRound v-if="message.role === 'user'" class="h-3.5 w-3.5" /><Bot v-else class="h-3.5 w-3.5" /></div>
          <div class="min-w-0 max-w-[calc(100%-2rem)]"><div v-if="message.tools?.length" class="agent-drawer-tools"><div class="agent-drawer-tool-track"><span v-for="(tool, index) in message.tools" :key="index" class="agent-drawer-tool-chip" :class="tool.status"><i></i>{{ tool.tool }}<em v-if="tool.durationMs">{{ (tool.durationMs / 1000).toFixed(1) }}s</em></span></div><details v-if="toolDetailCount(message)" class="agent-drawer-tool-detail"><summary>{{ tUi("参数与结果({0})", [tUi(toolDetailCount(message))]) }}</summary><div v-for="(tool, index) in message.tools" :key="index" class="agent-drawer-tool-block" :class="tool.status"><strong>{{ tool.tool }} · {{ tUi(toolStatusLabel(tool.status)) }}</strong><pre v-if="tool.paramsText && tool.paramsText !== '{}'">{{ tool.paramsText }}</pre><pre v-if="tool.error" class="is-error">{{ tool.error }}</pre><pre v-if="tool.summary && tool.summary !== tool.error">{{ tool.summary }}</pre></div></details></div><div v-if="message.context?.projectName" class="agent-task-notice agent-context-resolved" role="status"><p>{{ tUi("已自动定位：{0}", [message.context.projectName]) }}<template v-if="message.context.serviceName"> {{ tUi("· {0} 服务", [tUi(message.context.serviceName)]) }}</template><template v-else-if="message.context.containerName"> · {{ tUi(message.context.containerName) }}</template></p></div><div v-if="message.taskNotices?.length" class="agent-task-notice"><p v-for="(notice, index) in message.taskNotices" :key="index">{{ tUi(notice) }}</p></div><AgentThinking v-if="message.role === 'assistant'" :thinking="message.thinking" :live="!!message.thinkingStreaming" /><div v-if="message.streaming && !message.content" class="agent-typing" role="status" aria-live="polite"><i></i><i></i><i></i><span>{{ tUi("正在处理") }}</span></div><div v-else-if="message.role === 'assistant' && !message.content" class="agent-empty-reply">{{ tUi("(未返回内容)") }}</div><AgentMarkdown v-else-if="message.role === 'assistant'" class="agent-drawer-markdown" :content="message.content" /><AgentStructuredUI v-if="message.role === 'assistant' && message.uiBlocks?.length" :blocks="message.uiBlocks" /><div v-else-if="message.role === 'user'" class="agent-drawer-user">{{ message.content }}</div>
            <p v-if="message.error" class="agent-drawer-error" role="alert">{{ tUi(message.error) }}</p><div v-if="message.interrupted && !running" class="agent-drawer-continue"><button type="button" class="btn-secondary btn-sm" :disabled="sendingBlocked" @click="continueSafely(message)"><Play class="h-3 w-3" />{{ tUi("继续执行") }}</button><small>{{ tUi("先核对结果，再继续剩余任务") }}</small></div>
            <div v-if="message.confirmation" class="agent-drawer-confirm"><strong>{{ tUi("需要确认后执行") }}<span v-if="message.confirmation.tool" class="ml-1.5 font-mono text-[11px] text-status-warn/80">{{ tUi(message.confirmation.tool) }}</span></strong><p>{{ tUi(message.confirmation.description) }}</p><p v-if="message.confirmation.error" class="mt-2 text-sm text-status-error" role="alert" aria-live="assertive">{{ tUi(message.confirmation.error) }}</p><details class="agent-confirm-params" @toggle="initParamsEdit($event, message)"><summary>{{ tUi("查看 / 编辑参数") }}</summary><textarea v-model="message.confirmation.paramsText" class="agent-confirm-params-text" :aria-label='tUi("确认执行参数 JSON")' rows="5" spellcheck="false"></textarea></details><div class="mt-2 flex flex-wrap gap-2"><button class="btn-primary btn-sm" :disabled="message.confirmation.busy" @click="approveWithParams(message)">{{ tUi("确认执行") }}</button><button v-if="message.confirmation.risk !== 'critical'" class="btn-secondary btn-sm" :disabled="message.confirmation.busy" @click="approveWithParams(message, 'call')">{{ tUi("确认并本会话不再询问(同参数)") }}</button><button class="btn-secondary btn-sm" :disabled="message.confirmation.busy" @click="reject(message)">{{ tUi("拒绝") }}</button></div></div>
          </div>
        </article>
      </div>
      <form class="agent-drawer-composer" @submit.prevent="submit"><AgentPendingQueue :items="pendingQueue" :paused="queuePaused" :busy="busy || sendingBlocked" @remove="removeQueued" @resume="resumeQueueSafely" /><p v-if="sendError || historyError" class="agent-drawer-error" role="alert">{{ sendError || historyError }}<a v-if="historyError" href="#/agent" @click="closeAgent">{{ tUi("返回工作台恢复历史") }}</a></p><p v-if="historyLoading" class="agent-drawer-status" role="status">{{ tUi("正在恢复会话历史…") }}</p><textarea ref="inputEl" v-model="input" class="agent-input" :aria-label='tUi("给页面 Agent 发送消息")' rows="3" :placeholder='tUi("询问当前页面或让 Agent 执行任务…")' @keydown="onComposerKeydown"></textarea><div class="flex items-center justify-between gap-2"><small class="text-surface-400">{{ running ? (pendingQueue.length ? tUi("执行中,已排队 ") + pendingQueue.length + tUi(" 条") : tUi("执行中,可继续输入并自动排队")) : tUi("需要修改时会先请求确认") }}</small><button class="btn-primary" type="submit" :disabled="!input.trim() || sendingBlocked"><Send class="h-4 w-4" />{{ running || queuePaused && pendingQueue.length ? tUi("排队") : tUi("发送") }}</button></div></form>
    </aside>
    <teleport to="body">
      <div v-if="zoomOpen" class="rich-zoom-mask" @click.self="closeZoom()" @wheel.prevent="onZoomWheel">
        <div ref="zoomDialogEl" class="rich-zoom-card agent-markdown" role="dialog" aria-modal="true" :aria-label='tUi("放大预览")' tabindex="-1" @keydown="trapZoomTab" :style="{ transform: `scale(${zoomScale})` }">
          <button class="rich-zoom-close" :title='tUi("关闭(Esc)")' :aria-label='tUi("关闭放大预览")' @click="closeZoom">×</button>
          <div class="rich-zoom-content" v-html="zoomContent"></div>
        </div>
      </div>
    </teleport>
  </div>
</template>

<script setup>
import { msg as tUi } from '../i18n/index.js';

import AgentOperationsPanel from './agent/AgentOperationsPanel.vue';
import AgentRunsPanel from './agent/AgentRunsPanel.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Bot, MessageSquarePlus, Play, Send, Square, UserRound, X } from 'lucide-vue-next';
import { useAgentConsole } from '../composables/useAgentConsole.js';
import { PAGE_DRAWER_CHANNEL, useAgentChat } from '../composables/useAgentChat.js';
import { useEscapeKey } from '../composables/useEscapeKey.js';
import AgentMarkdown from './common/AgentMarkdown.vue';
import SceneIllustration from './common/SceneIllustration.vue';
import AgentThinking from './agent/AgentThinking.vue';
import AgentPendingQueue from './agent/AgentPendingQueue.vue';
import AgentStructuredUI from './agent/AgentStructuredUI.vue';

const { open, context, closeAgent, openAgent } = useAgentConsole();
// 两种视图使用同一会话；收起、切页不会中断执行或清空草稿。
const chat = useAgentChat({ channel: PAGE_DRAWER_CHANNEL });
// onScroll 必须绑定到消息容器:此前漏绑导致 atBottom 恒为 true,
// 流式期间用户向上回看会被滚动跟随持续拽回底部。
const { busy, sendingBlocked, historyLoading, historyError, queuePaused, removeQueued, resumeQueue, continueAfterInterrupt, messages, input, running, sessionId, scrollEl, onScroll, scrollToBottom, resetSession, sendMessage, pendingQueue, approve, reject, interrupt, handleRichBlockClick, zoomOpen, zoomContent, zoomScale, zoomReturnFocus, onZoomWheel, closeZoom } = chat;
const inputEl = ref(null);
const sendError = ref('');
const drawerEl = ref(null);
const zoomDialogEl = ref(null);
let zoomOpener = null;
const ZOOM_FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, a[href], [tabindex]:not([tabindex="-1"])';
let drawerOpener = null;
const DRAWER_FOCUSABLE = 'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, a[href], [tabindex]:not([tabindex="-1"])';

watch(zoomOpen, async (isOpen) => {
  if (isOpen) {
    const activeElement = zoomReturnFocus.value || document.activeElement;
    zoomOpener = activeElement instanceof HTMLElement && activeElement !== document.body ? activeElement : null;
    await nextTick();
    const closeButton = zoomDialogEl.value?.querySelector('.rich-zoom-close');
    (closeButton || zoomDialogEl.value)?.focus({ preventScroll: true });
    return;
  }
  const opener = zoomOpener;
  zoomOpener = null;
  await nextTick();
  if (opener?.isConnected) opener.focus({ preventScroll: true });
});

function trapZoomTab(event) {
  if (event.key !== 'Tab') return;
  const dialog = zoomDialogEl.value;
  if (!dialog) return;
  const focusable = [...dialog.querySelectorAll(ZOOM_FOCUSABLE)].filter((element) => {
    if (element.closest('[hidden]') || element.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
  if (!focusable.length) {
    event.preventDefault();
    dialog.focus({ preventScroll: true });
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
    event.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog)) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}

function captureDrawerOpener() {
  const activeElement = document.activeElement;
  drawerOpener = activeElement instanceof HTMLElement
    && !drawerEl.value?.contains(activeElement)
    && activeElement !== document.body
    ? activeElement
    : null;
}

function restoreDrawerFocus() {
  const opener = drawerOpener;
  drawerOpener = null;
  if (opener?.isConnected) void nextTick(() => opener.focus());
}

function trapDrawerTab(event) {
  if (event.key !== 'Tab') return;
  const drawer = drawerEl.value;
  if (!drawer) return;
  const focusable = [...drawer.querySelectorAll(DRAWER_FOCUSABLE)].filter((element) => {
    if (element.closest('[hidden]') || element.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
  if (!focusable.length) {
    event.preventDefault();
    drawer.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === drawer)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === drawer)) {
    event.preventDefault();
    first.focus();
  }
}

function handleAgentPrompt(event) {
  const prompt = String(event.detail?.prompt || '').trim();
  if (!prompt) return;
  input.value = prompt;
  openAgent(event.detail?.context || {});
  if (open.value) focusInput();
}
function startFreshSession() {
  if (busy.value) return;
  resetSession(); sendError.value = '';
  focusInput();
}
const pageContext = computed(() => ({
  resource: context.value.resource || '', serviceId: context.value.serviceId || '', runtime: context.value.runtime || '',
  page: context.value.page || '当前页面', route: window.location.hash.replace(/^#/, '') || '/',
  mode: context.value.mode || '运维问答与操作', summary: context.value.summary || '', state: context.value.state || '',
  projectId: context.value.projectId || '', projectName: context.value.projectName || '',
  hostId: context.value.hostId || '', serviceName: context.value.serviceName || '', containerId: context.value.containerId || '',
}));
const contextSummary = computed(() => [
  pageContext.value.projectName ? `项目 ${pageContext.value.projectName}` : '',
  pageContext.value.serviceName ? `服务 ${pageContext.value.serviceName}` : '',
  pageContext.value.containerId ? '已定位单个容器' : '',
  pageContext.value.summary || pageContext.value.state || '路由与页面状态已同步',
].filter(Boolean).join(' · '));
const defaultPrompt = computed(() => {
  if (pageContext.value.mode === "cron-editor") return "根据当前表单帮我创建这个定时任务";
  if (pageContext.value.mode === "inspection-fix" || pageContext.value.mode === "inspection-review") return "分析这次巡检结论,给出处置建议";
  return "请分析当前页面,并告诉我可以做什么";
});
useEscapeKey({ active: open, onClose: closeAgent, layer: 'drawer', lockBody: true });
function focusInput() { void nextTick(() => inputEl.value?.focus()); }
async function submit() {
  const text = input.value.trim();
  if (!text || sendingBlocked.value) return;
  sendError.value = '';
  try { await sendMessage(text, { pageContext: pageContext.value }); }
  catch (error) { sendError.value = error.message || '消息未发送，请重试'; }
}
async function resumeQueueSafely() {
  sendError.value = '';
  try { await resumeQueue(); } catch (error) { sendError.value = error.message; }
}
async function continueSafely(message) {
  sendError.value = '';
  try { await continueAfterInterrupt({ pageContext: pageContext.value }, message.id); } catch (error) { sendError.value = error.message; }
}
function onComposerKeydown(event) {
  if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault(); void submit();
}
// 会话 id 在第一次发送时惰性创建(ensureSession),这里不做历史回填 ——
// 抽屉是"就当前页面问一句"的轻入口,续上历史会让上下文与页面不符。
watch(open, (value) => {
  if (!value) {
    restoreDrawerFocus();
    return;
  }
  captureDrawerOpener();
  focusInput(); scrollToBottom();
});
onMounted(() => {
  if (open.value) {
    captureDrawerOpener();
    focusInput();
  }
  window.addEventListener('composeops:agent-prompt', handleAgentPrompt);
});
onBeforeUnmount(() => {
  window.removeEventListener('composeops:agent-prompt', handleAgentPrompt);
  restoreDrawerFocus();
});
const TOOL_STATUS_LABELS = { requested: '已请求', executing: '执行中', done: '完成', failed: '失败', rejected: '已拒绝' };
function toolStatusLabel(status) { return TOOL_STATUS_LABELS[status] || status; }
/** 抽屉是精简视图,工具详情收进一个折叠块;没有可展示内容时不渲染。 */
function toolDetailCount(message) {
  return (message.tools || []).filter((tool) => (tool.paramsText && tool.paramsText !== '{}') || tool.summary || tool.error).length;
}
function initParamsEdit(event, message) {
  if (event.target.open && message.confirmation && message.confirmation.paramsText === undefined) {
    message.confirmation.paramsText = JSON.stringify(message.confirmation.params || {}, null, 2);
  }
}
function approveWithParams(message, remember = null) {
  let inputOverride = null;
  const confirmation = message.confirmation;
  if (confirmation?.paramsText !== undefined && confirmation.paramsText.trim()) {
    try {
      inputOverride = JSON.parse(confirmation.paramsText);
      if (!inputOverride || typeof inputOverride !== 'object' || Array.isArray(inputOverride)) throw new Error('参数必须是 JSON 对象');
    } catch {
      confirmation.error = '参数必须是合法 JSON 对象，请修正后再确认';
      return;
    }
  }
  void approve(message, inputOverride, remember);
}

</script>

<style scoped>
.agent-drawer-error { margin: 8px 0; padding: 8px 10px; border: 1px solid rgb(244 63 94 / .25); border-radius: 8px; background: rgb(244 63 94 / .06); color: #fda4af; font-size: 12px; line-height: 1.65; }.agent-drawer-error a { display: block; margin-top: 4px; text-decoration: underline; }.agent-drawer-status { margin-bottom: 8px; color: #a9c9bf; font-size: 12px; }.agent-drawer-continue { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; }.agent-drawer-continue small { color: #a3adb9; font-size: 11px; }
.agent-drawer-layer { position: fixed; inset: 0; z-index: 51; pointer-events: none; }.agent-drawer-backdrop { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: rgba(0,0,0,.58); pointer-events: auto; }.agent-drawer { position: absolute; top: 0; right: 0; display: flex; width: min(100vw, 30rem); max-width: 100%; height: 100%; flex-direction: column; color: #d4d4d8; border-left: 1px solid #3f4653; background: #181c23; box-shadow: -18px 0 45px rgba(0,0,0,.35); pointer-events: auto; }.agent-drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; border-bottom: 1px solid #303641; }.agent-drawer-head strong { font-size: 13px; color: #f4f4f5; }.agent-drawer-head small { color: #71717a; font-size: 10px; }.agent-drawer-context { padding: 9px 16px; border-bottom: 1px solid #272c35; background: #11151b; }.agent-drawer-context span, .agent-drawer-context small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }.agent-drawer-context span { color: #67e8f9; font-size: 10px; }.agent-drawer-context small { margin-top: 2px; color: #71717a; font-size: 10px; }.agent-drawer-messages { min-height: 0; flex: 1; overflow-y: auto; padding: 16px; }.agent-drawer-empty { display: grid; min-height: 100%; place-content: center; justify-items: center; gap: 10px; color: #71717a; font-size: 12px; text-align: center; }.agent-drawer-message { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 16px; }.agent-drawer-message.user { flex-direction: row-reverse; }.agent-drawer-avatar { display: grid; width: 25px; height: 25px; flex: 0 0 auto; place-items: center; color: #67e8f9; border: 1px solid #155e75; border-radius: 7px; background: #082f49; }.agent-drawer-message.user .agent-drawer-avatar { color: #a1a1aa; border-color: #3f4653; background: #20252d; }.agent-drawer-user, .agent-drawer-markdown { padding: 8px 10px; border-radius: 8px; font-size: 12px; line-height: 1.65; }.agent-drawer-user { white-space: pre-wrap; background: #082f49; color: #f4f4f5; }.agent-drawer-markdown { background: #20252d; color: #d4d4d8; }.agent-drawer-markdown :deep(p) { margin: 0 0 7px; }.agent-drawer-markdown :deep(p:last-child) { margin-bottom: 0; }.agent-drawer-markdown :deep(pre) { overflow: auto; padding: 8px; background: #11151b; }.agent-drawer-markdown :deep(table) { display: block; width: 100%; margin: 7px 0; overflow-x: auto; border-collapse: collapse; font-size: 11px; }.agent-drawer-markdown :deep(th), .agent-drawer-markdown :deep(td) { padding: 4px 7px; border: 1px solid #303641; text-align: left; vertical-align: top; }.agent-drawer-markdown :deep(th) { color: #e4e4e7; font-weight: 600; background: #11151b; }.agent-drawer-markdown :deep(tr:nth-child(even) td) { background: rgba(17,21,27,.4); }.agent-drawer-markdown :deep(hr) { margin: 10px 0; border: 0; border-top: 1px solid #303641; }
.agent-typing { display: inline-flex; align-items: center; gap: 4px; padding: 3px 0; color: #71717a; font-size: 11px; }
.agent-typing i { width: 4px; height: 4px; border-radius: 999px; background: #22d3ee; animation: typing-bounce 1.1s cubic-bezier(0.34, 1.3, 0.64, 1) infinite; }
.agent-typing i:nth-child(2) { animation-delay: .14s; }
.agent-typing i:nth-child(3) { animation-delay: .28s; }
@keyframes typing-bounce { 0%, 60%, 100% { transform: translateY(0); opacity: .5; } 30% { transform: translateY(-4px); opacity: 1; } }
.agent-empty-reply { color: #52525b; font-size: 11px; font-style: italic; }
.agent-drawer-tool-track { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 6px; }
.agent-drawer-tool-chip { display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; color: #a1a1aa; border: 1px solid #303641; border-radius: 999px; background: #181c23; font-size: 9px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.agent-drawer-tool-chip em { color: #52525b; font-style: normal; }
.agent-drawer-tool-chip i { width: 5px; height: 5px; border-radius: 999px; background: #52525b; }
.agent-drawer-tool-chip.executing i { background: #22d3ee; }
.agent-drawer-tool-chip.done i { background: #34d399; }
.agent-drawer-tool-chip.failed i { background: #fb7185; }
.agent-drawer-tool-chip.rejected i { background: #a78bfa; }
/* 抽屉里的工具详情:与工作台的工具卡片同源,但收进单个折叠块以保持精简 */
.agent-drawer-tool-detail { margin-bottom: 7px; }
.agent-drawer-tool-detail > summary { color: #67e8f9; font-size: 10px; cursor: pointer; }
.agent-drawer-tool-block { margin-top: 6px; padding: 7px 8px; border: 1px solid #303641; border-radius: 7px; background: #11151b; }
.agent-drawer-tool-block strong { display: block; margin-bottom: 4px; color: #a1a1aa; font-size: 9.5px; font-weight: 600; }
.agent-drawer-tool-block pre { margin: 0 0 5px; padding: 6px 7px; overflow: auto; max-height: 200px; color: #cbd5e1; border-radius: 5px; background: #0b0e13; font-size: 10px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
.agent-drawer-tool-block pre:last-child { margin-bottom: 0; }
.agent-drawer-tool-block pre.is-error { color: #fda4af; }
.agent-drawer-tool-block.failed strong { color: #fda4af; }
.agent-drawer-tool-block.done strong { color: #6ee7b7; }
/* 思考过程:默认收起,与工作台一致 */
.agent-drawer-thinking { margin-bottom: 7px; padding: 7px 9px; border: 1px solid #303641; border-radius: 7px; background: rgba(17, 21, 27, 0.6); }
.agent-drawer-thinking > summary { color: #67e8f9; font-size: 10px; font-weight: 600; cursor: pointer; }
.agent-drawer-thinking > div { margin-top: 6px; max-height: 220px; overflow-y: auto; color: #8b919c; font-size: 10.5px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }.agent-drawer-confirm { margin-top: 8px; padding: 10px; border: 1px solid rgba(146,64,14,.7); border-radius: 7px; background: rgba(69,26,3,.35); font-size: 11px; }.agent-drawer-confirm p { margin-top: 4px; color: #fde68a; line-height: 1.55; }
.agent-confirm-params { margin-top: 6px; }
.agent-confirm-params summary { color: rgba(254, 243, 199, 0.85); font-size: 10px; cursor: pointer; }
.agent-confirm-params-text { display: block; width: 100%; margin-top: 5px; padding: 6px 8px; color: #e4e4e7; border: 1px solid rgba(146, 64, 14, 0.5); border-radius: 6px; background: rgba(0, 0, 0, 0.3); font-family: ui-monospace, Menlo, monospace; font-size: 10px; outline: none; resize: vertical; }.agent-drawer-composer { padding: 12px 16px 16px; border-top: 1px solid #303641; background: #151920; }.agent-drawer-composer .agent-input { display: block; width: 100%; min-height: 76px; max-height: 160px; margin-bottom: 9px; resize: vertical; padding: 10px 12px; color: #f4f4f5; border: 1px solid #46505e; border-radius: 9px; outline: none; background: #0f1319; font-size: 12px; line-height: 1.6; }.agent-drawer-composer .agent-input:focus { border-color: #0891b2; box-shadow: 0 0 0 2px rgba(8,145,178,.16); }.agent-drawer-composer small { font-size: 10px; }.agent-drawer-composer button[type='submit'] { flex: 0 0 auto; }
@media (max-width: 520px) { .agent-drawer-head, .agent-drawer-context, .agent-drawer-messages { padding-left: 12px; padding-right: 12px; } .agent-drawer-composer { padding: 10px 12px 12px; } .agent-drawer-composer small { max-width: 65%; line-height: 1.4; } }
.drawer-welcome-art { width: 180px; margin-bottom: -8px; }
</style>

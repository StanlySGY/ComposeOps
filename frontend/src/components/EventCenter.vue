<template>
  <div class="relative header-events">
    <button ref="eventCenterTrigger" class="icon-btn relative" :title='tUi("事件中心")' :aria-label='tUi("打开事件中心")' :aria-expanded="open" :aria-controls="open ? 'event-center-panel' : undefined" @click="toggle">
      <Bell class="h-4 w-4" />
      <span v-if="unreadCount" class="event-count">{{ unreadCount > 9 ? '9+' : unreadCount }}</span>
    </button>
    <div v-if="open" class="fixed inset-0 z-50" aria-hidden="true" @click="closePanel"></div>
    <section v-if="open" id="event-center-panel" ref="eventCenterPanel" class="event-panel z-50" role="dialog" aria-modal="true" aria-labelledby="event-center-title" tabindex="-1" @keydown="trapFocus">
      <header class="event-panel-header border-b border-surface-800 px-4 py-3">
        <div class="min-w-0 flex-1"><h2 id="event-center-title" class="text-sm font-semibold text-surface-100">{{ tUi("事件中心") }}</h2><p class="mt-0.5 text-muted">{{ tUi("需要关注的运行状态与系统操作") }}</p></div>
        <div class="event-panel-options">
          <label class="toggle-label gap-1.5 text-[11px]" :title="guardian.aiConfigured ? tUi(&quot;开启后,新告警会自动触发 AI 诊断(守护模式)&quot;) : tUi(&quot;守护模式需要先在设置中配置 AI API Key&quot;)"><input type="checkbox" class="w-8 h-[18px]" :checked="guardian.enabled" :disabled="!guardian.aiConfigured" @change="toggleGuardian" />{{ tUi("AI 值守") }}</label>
          <label class="toggle-label gap-1.5 text-[11px]" :title='tUi("页面在后台时,新告警弹出系统通知")'><input type="checkbox" class="w-8 h-[18px]" :checked="desktopNotify" @change="toggleDesktopNotify" />{{ tUi("通知") }}</label>
          <button class="icon-btn" :title='tUi("刷新")' :aria-label='tUi("刷新事件")' :disabled="loading" @click="load"><RefreshCw class="h-4 w-4" :class="{ 'animate-spin': loading }" /></button>
        </div>
        <button class="icon-btn event-panel-close" :aria-label='tUi("关闭事件中心")' @click="closePanel"><X class="h-4 w-4" /></button>
      </header>
      <div class="max-h-[min(68vh,32rem)] overflow-y-auto p-2">
        <Skeleton v-if="loading && !events.length" class="p-3" :rows="3" :label='tUi("正在加载事件")' />
        <div v-for="event in events" :key="event.key" class="event-item" :class="{ 'event-read': event.read }">
          <router-link :to="event.to" class="flex min-w-0 flex-1 items-center gap-2" @click="closePanel">
            <span class="event-icon shrink-0" :class="event.tone"><component :is="event.icon" class="h-4 w-4" /></span>
            <span class="min-w-0 flex-1">
              <strong class="flex items-center gap-1.5">{{ tUi(event.title) }}<span v-if="event.priority === 'danger'" class="event-priority">{{ tUi("紧急") }}</span></strong>
              <small>{{ event.detail }}</small>
            </span>
          </router-link>
          <div class="flex shrink-0 items-center gap-1">
            <button v-if="event.persisted" class="icon-btn icon-btn-sm" :title="event.diagnosis ? tUi(&quot;查看 AI 诊断&quot;) : tUi(&quot;AI 诊断此告警(守护模式)&quot;)" :aria-label="event.diagnosis ? tUi(&quot;查看 AI 诊断&quot;) : tUi(&quot;AI 诊断此告警(守护模式)&quot;)" :disabled="diagnosingId === event.id" @click="diagnose(event)"><Sparkles class="h-3 w-3" :class="{ 'animate-spin text-status-info': diagnosingId === event.id, 'text-violet-400': event.diagnosis && diagnosingId !== event.id }" /></button>
            <button v-if="event.logs" class="icon-btn icon-btn-sm" :title="expandedLogEventId === event.id ? tUi(&quot;折叠日志&quot;) : tUi(&quot;展开日志&quot;)" :aria-label="expandedLogEventId === event.id ? tUi(&quot;折叠日志&quot;) : tUi(&quot;展开日志&quot;)" @click="toggleLogs(event)"><ChevronRight class="h-3 w-3" :class="{ 'rotate-90': expandedLogEventId === event.id }" /></button>
            <button v-if="event.persisted && !event.read" class="icon-btn icon-btn-sm" :title='tUi("标记已读")' :aria-label='tUi("标记已读")' @click="markRead(event)"><Check class="h-3 w-3" /></button>
            <button v-if="event.persisted" class="icon-btn icon-btn-sm" :title='tUi("静默此告警")' :aria-label='tUi("静默此告警")' @click="muteEvent(event)"><VolumeX class="h-3 w-3" /></button>
          </div>
          <div v-if="event.logs && expandedLogEventId === event.id" class="w-full basis-full"><pre class="event-logs">{{ event.logs }}</pre></div>
          <div v-if="expandedDiagnosisId === event.id" class="w-full basis-full rounded-lg border border-violet-500/30 bg-violet-950/20 p-2.5">
            <p class="mb-1 flex items-center gap-1 text-[11px] font-medium text-violet-300"><Sparkles class="h-3 w-3" />{{ tUi("AI 诊断(守护模式)") }}</p>
            <pre class="max-h-56 overflow-auto whitespace-pre-wrap font-mono text-[11px] leading-5 text-surface-200">{{ event.diagnosis || '正在诊断...' }}</pre>
            <div v-if="eventContainerLink({ target: event.to }, '/logs')" class="mt-2 flex gap-3 text-xs text-status-info"><router-link :to="eventContainerLink({ target: event.to }, '/logs')" @click="closePanel">{{ tUi("去日志") }}</router-link><router-link :to="eventContainerLink({ target: event.to }, '/monitor')" @click="closePanel">{{ tUi("去监控") }}</router-link></div>
            <button v-if="event.diagnosis" class="mt-2 inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/10 px-2 py-1 text-[11px] text-violet-300 hover:bg-violet-500/20" @click="planRepair(event)"><Wand2 class="h-3 w-3" />{{ tUi("一键生成修复计划") }}</button>
          </div>
        </div>
        <div v-if="loadError" class="flex items-center justify-between gap-3 rounded-lg bg-status-warn/10 px-3 py-3 text-xs text-status-warn" role="status">
          <span>{{ events.length ? tUi("刷新暂未完成，当前显示上次的事件") : tUi("事件暂时无法加载，请重试") }}</span>
          <button class="btn-secondary btn-sm shrink-0" :disabled="loading" @click="load">{{ tUi("重试") }}</button>
        </div>
        <EmptyState v-if="!loading && !loadError && !events.length" icon="CircleCheckBig" icon-class="text-status-ok" compact :title='tUi("当前没有待处理事件")' :description='tUi("异常与告警事件会出现在这里")' />
      </div>
      <footer class="flex items-center justify-between border-t border-surface-800 px-4 py-2.5 text-muted">
        <span>{{ tUi("{0} 未读 · {1} 个需要关注", [unreadCount, eventCount]) }}</span>
        <div class="flex items-center gap-2">
          <button class="text-muted hover:text-surface-200 text-xs" @click="pruneAll">{{ tUi("归档历史告警") }}</button>
          <router-link to="/events?tab=operations" class="text-status-info hover:text-blue-300" @click="closePanel">{{ tUi("操作与任务") }}</router-link>
        </div>
      </footer>
    </section>
    <ConfirmDialog :show="pruneDialog" :title='tUi("归档历史告警")' :message='tUi("归档已处理的历史告警。活动告警保留，原始证据不会删除。")' tone="warning" :confirm-text='tUi("归档历史")' :busy="pruneBusy" @confirm="confirmPrune" @cancel="pruneDialog = false" />
  </div>
</template>

<script setup>
import { msg as tUi } from '../i18n/index.js';

import { getAuthEpoch } from '../lib/auth-context.js';
import { notifyDataChanged } from '../lib/data-changes.js';
import { deepLink, eventContainerLink } from '../lib/deep-links.js';
import { computed, markRaw, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useEscapeKey } from '../composables/useEscapeKey.js';
import { useAgentConsole } from '../composables/useAgentConsole.js';
import { useWebSocket } from '../composables/useWebSocket.js';
import { useToastStore } from '../stores/toast.js';
import { AlertTriangle, Bell, Check, ChevronRight, CircleX, RefreshCw, RefreshCwOff, Sparkles, VolumeX, Wand2, X } from 'lucide-vue-next';
import { api, wsUrl } from '../api/client.js';
import EmptyState from './common/EmptyState.vue';
import Skeleton from './common/Skeleton.vue';
import ConfirmDialog from './common/ConfirmDialog.vue';

const open = ref(false);
const eventCenterTrigger = ref(null);
const eventCenterPanel = ref(null);
const loading = ref(false);
const loadError = ref(false);
const pruneBusy = ref(false);
const toast = useToastStore();
const projects = ref([]);
const operations = ref([]);
const updates = ref({ lastResults: [] });
const jobs = ref([]);
const desktopNotify = ref(localStorage.getItem('composeops:desktop-notify') === '1');

async function toggleDesktopNotify() {
  if (desktopNotify.value) {
    desktopNotify.value = false;
    localStorage.setItem('composeops:desktop-notify', '0');
    return;
  }
  if (!('Notification' in window)) {
    useToastStore().error('当前浏览器不支持桌面通知');
    return;
  }
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') {
    useToastStore().error('浏览器通知权限被拒绝,请在浏览器设置中允许');
    return;
  }
  desktopNotify.value = true;
  localStorage.setItem('composeops:desktop-notify', '1');
}

function notifyDesktop(item) {
  if (!desktopNotify.value || !('Notification' in window) || Notification.permission !== 'granted') return;
  if (document.visibilityState === 'visible') return; // 页面在前台时不需要系统通知
  try {
    const notify = new Notification(`ComposeOps · ${item.title || '告警'}`, {
      body: item.detail || '',
      tag: `composeops-${item.id || Date.now()}`,
    });
    notify.onclick = () => { window.focus(); notify.close(); };
  } catch {
    // 浏览器可能拒绝 Notification 构造,不影响事件中心本身。
  }
}
const alertEvents = ref([]);
const expandedLogEventId = ref(null);
const expandedDiagnosisId = ref(null);
const diagnosingId = ref('');
const guardian = ref({ enabled: false, aiConfigured: false });
const pruneDialog = ref(false);
let timer;

async function loadGuardian() {
  try { guardian.value = await api.getGuardian(); } catch { /* 状态获取失败按默认关闭 */ }
}
async function toggleGuardian() {
  try {
    guardian.value = await api.setGuardian(!guardian.value.enabled);
    toast.success(guardian.value.enabled ? '守护模式已开启：新告警将自动触发 AI 诊断' : '守护模式已关闭');
  } catch (e) {
    toast.error(e);
  }
}
/** 一键生成修复计划:把告警与 AI 诊断交给全局 Agent 抽屉,由它出计划、走确认门执行。 */
function planRepair(eventItem) {
  const { openAgent, updateAgentContext } = useAgentConsole();
  const message = [
    '请基于以下告警事件与 AI 诊断,生成一份修复计划:',
    `- 告警:${eventItem.title}${eventItem.detail ? ` · ${eventItem.detail}` : ''}`,
    `- AI 诊断:\n${eventItem.diagnosis || '(暂无诊断内容)'}`,
    '要求:先做必要的只读诊断(容器状态/日志/资源)核实,再列出分步修复计划;每一步标注风险等级,涉及变更的操作先展示计划等我确认,不要直接执行。',
  ].join('\n');
  updateAgentContext({ page: '事件中心', mode: 'alert-repair', summary: '来自事件中心的一条告警,请生成修复计划', state: JSON.stringify({ title: eventItem.title, detail: eventItem.detail, key: eventItem.key }) });
  openAgent();
  window.dispatchEvent(new CustomEvent('composeops:agent-prompt', { detail: { prompt: message } }));
  toast.success('已交给 AI 助手生成修复计划');
}
async function diagnose(eventItem) {
  if (diagnosingId.value) return;
  // 已有诊断结果时只做展开/收起,不重复请求
  if (eventItem.diagnosis && expandedDiagnosisId.value !== eventItem.id) { expandedDiagnosisId.value = eventItem.id; return; }
  if (expandedDiagnosisId.value === eventItem.id) { expandedDiagnosisId.value = null; return; }
  diagnosingId.value = eventItem.id;
  expandedDiagnosisId.value = eventItem.id;
  try {
    const result = await api.diagnoseAlertEvent(eventItem.id);
    const idx = alertEvents.value.findIndex((item) => item.id === eventItem.id);
    if (idx >= 0) alertEvents.value[idx] = { ...alertEvents.value[idx], diagnosis: result.diagnosis };
  } catch (e) {
    toast.error(`AI 诊断失败：${e.message}`);
    expandedDiagnosisId.value = null;
  } finally {
    diagnosingId.value = '';
  }
}

/** 事件推送为后台常驻流,断开后持续重连(退避到 30s),不打扰前台交互。 */
const eventStream = useWebSocket(() => wsUrl('/ws/events'), {
  maxReconnectAttempts: 10,
  maxReconnectDelay: 30000,
  onMessage: (event) => {
    try {
      const frame = JSON.parse(event.data);
      if (frame.type === 'event' && frame.data?.type === 'data_changed') {
        notifyDataChanged(frame.data);
        return;
      }
      if (frame.type === 'event' && frame.data?.type === 'event') {
        notifyDataChanged({ source: 'event-center' });
        return;
      }
      if (frame.type === 'event' && frame.data) {
        alertEvents.value = [frame.data, ...alertEvents.value.filter((item) => item.id !== frame.data.id)].slice(0, 60);
        notifyDesktop(frame.data);
      }
    } catch {
      // 忽略格式异常的推送帧,下一帧仍可继续更新事件中心。
    }
  },
  // 重连成功后补拉一次,填补断线期间漏掉的事件
  onOpen: ({ resumed }) => { if (resumed) void load(); },
});

const derivedEvents = computed(() => {
  const result = [];
  const since = Date.now() - 24 * 60 * 60 * 1000;
  for (const job of jobs.value.filter((item) => ['queued', 'running'].includes(item.status) || (['failed', 'interrupted'].includes(item.status) && new Date(`${item.createdAt}Z`).getTime() >= since)).slice(0, 4)) {
    const abnormal = ['failed', 'interrupted'].includes(job.status);
    result.push({
      key: `job-${job.id}`,
      title: job.status === 'failed' ? '批量任务执行失败' : job.status === 'interrupted' ? '批量任务意外中断' : '批量任务执行中',
      detail: `${job.action} · ${job.completed}/${job.total} 个项目`,
      to: deepLink('/events', { tab: 'operations', job: job.id, from: 'events' }),
      icon: markRaw(abnormal ? CircleX : RefreshCw),
      tone: abnormal ? 'danger' : 'info',
    });
  }
  for (const project of projects.value) {
    const unhealthy = project.containers.filter((container) => container.health === 'unhealthy').length;
    const stopped = project.containers.filter((container) => container.state !== 'running').length;
    if (project.status !== 'running' || unhealthy) {
      result.push({
        key: `project-${project.id}`,
        title: project.projectName,
        detail: unhealthy ? `${unhealthy} 个容器健康检查失败` : stopped ? `${stopped} 个容器未运行` : '项目状态异常',
        to: deepLink('/services', { focus: project.id, from: 'events' }),
        icon: markRaw(AlertTriangle),
        tone: project.status === 'stopped' ? 'danger' : 'warning',
      });
    }
  }
  for (const item of operations.value.filter((operation) => operation.status !== 'success' && new Date(`${operation.createdAt}Z`).getTime() >= since).slice(0, 5)) {
    result.push({
      key: `operation-${item.id}`,
      title: item.projectName || '系统操作失败',
      detail: item.detail || item.action,
      to: deepLink('/events', { tab: 'operations', status: 'failed' }),
      icon: markRaw(CircleX),
      tone: 'danger',
    });
  }
  const pendingImages = (updates.value.lastResults || []).filter((item) => item.status === 'updated' && projects.value.some((project) =>
    project.containers.some((container) => container.image === item.image && container.imageId !== item.after)
  ));
  if (pendingImages.length) {
    result.push({
      key: 'image-updates',
      title: `${pendingImages.length} 个镜像待应用`,
      detail: '相关项目需要重新创建容器后生效',
      to: '/settings?tab=maintenance',
      icon: markRaw(RefreshCwOff),
      tone: 'info',
    });
  }
  return result;
});

const persistedEvents = computed(() => alertEvents.value
  .filter((event) => !event.muted)
  .map((event) => ({
    key: `alert-${event.id}`,
    id: event.id,
    title: event.title,
    detail: event.detail,
    to: event.target || '/events',
    icon: markRaw(event.priority === 'danger' ? CircleX : AlertTriangle),
    tone: event.priority === 'danger' ? 'danger' : 'warning',
    priority: event.priority,
    read: !!event.read,
    createdAt: event.created_at,
    logs: event.logs || '',
    diagnosis: event.diagnosis || '',
    persisted: true,
  })));

const events = computed(() => {
  // 持久化告警优先;派生事件只保留未重复的(按 key 去重,补足未入库但在 UI 可见的)
  const seen = new Set();
  const result = [];
  for (const event of persistedEvents.value) {
    if (!event.read || event.priority === 'danger') {
      seen.add(event.key);
      result.push(event);
    }
  }
  for (const event of derivedEvents.value) {
    if (!seen.has(event.key)) {
      seen.add(event.key);
      result.push(event);
    }
  }
  return result.slice(0, 20);
});
const eventCount = computed(() => events.value.length);
const unreadCount = computed(() => persistedEvents.value.filter((event) => !event.read).length);

async function load() {
  if (loading.value) return;
  loading.value = true;
  const epoch = getAuthEpoch();
  loadError.value = false;
  try {
    const [projectData, operationData, updateData, jobData, alertData] = await Promise.all([
      api.getProjects(), api.getOperations(), api.getUpdateSettings(), api.listJobs(20), api.getAlertEvents(50),
    ]);
    if (epoch !== getAuthEpoch()) return;
    projects.value = projectData.projects || [];
    operations.value = operationData.operations || [];
    updates.value = updateData || { lastResults: [] };
    jobs.value = jobData.jobs || [];
    alertEvents.value = alertData.events || [];
  } catch {
    if (epoch === getAuthEpoch()) loadError.value = true;
  }
  finally { loading.value = false; }
  if (epoch === getAuthEpoch() && open.value) loadGuardian();
}
function connectEventStream() {
  eventStream.connect();
}

// Keep the stream lifecycle tied to panel visibility, regardless of whether it closes
// through Escape, the close button, the backdrop, or navigation to an event target.
watch(open, async (isOpen) => {
  if (isOpen) {
    void load();
    connectEventStream();
    await nextTick();
    eventCenterPanel.value?.focus();
    return;
  }
  eventStream.close();
  await nextTick();
  eventCenterTrigger.value?.focus();
});

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
function trapFocus(event) {
  if (event.key !== 'Tab') return;
  const panel = eventCenterPanel.value;
  if (!panel) return;
  const activeDialog = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null;
  // A nested confirmation dialog owns its own focus order.
  if (activeDialog && activeDialog !== panel) return;
  const focusable = [...panel.querySelectorAll(FOCUSABLE_SELECTOR)].filter((element) =>
    element.closest('[role="dialog"]') === panel && !element.closest('[hidden]') && element.getAttribute('aria-hidden') !== 'true'
  );
  if (!focusable.length) {
    event.preventDefault();
    panel.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel)) {
    event.preventDefault();
    first.focus();
  }
}
async function markRead(eventItem) {
  if (!eventItem.id) return;
  const updated = await api.updateAlertEvent(eventItem.id, { read: true }).catch(() => null);
  if (updated?.event) {
    const idx = alertEvents.value.findIndex((item) => item.id === eventItem.id);
    if (idx >= 0) alertEvents.value[idx] = updated.event;
  }
}
async function muteEvent(eventItem) {
  if (!eventItem.id) return;
  const updated = await api.updateAlertEvent(eventItem.id, { muted: true }).catch(() => null);
  if (updated?.event) {
    alertEvents.value = alertEvents.value.filter((item) => item.id !== eventItem.id);
  }
}
async function pruneAll() {
  pruneDialog.value = true;
}
async function confirmPrune() {
  if (pruneBusy.value) return;
  pruneBusy.value = true;
  try { await api.pruneAlertEvents(7); pruneDialog.value = false; await load(); } catch (error) { toast.error(error); }
  finally { pruneBusy.value = false; }
}
function toggleLogs(eventItem) {
  expandedLogEventId.value = expandedLogEventId.value === eventItem.id ? null : eventItem.id;
}
function toggle() { open.value = !open.value; }
function closePanel() { open.value = false; }
useEscapeKey({ active: open, onClose: closePanel, layer: 'event' });

let badgePending = false;
async function refreshVisibleEvents() {
  if (document.visibilityState === 'hidden') return;
  if (open.value) return load();
  if (badgePending) return;
  const epoch = getAuthEpoch(); badgePending = true;
  try { const result = await api.getAlertEvents(50); if (epoch === getAuthEpoch()) alertEvents.value = result.events || []; }
  catch { /* Expanded panel reports errors and retains its last data. */ }
  finally { badgePending = false; }
}
function visibilityChanged() {
  if (document.visibilityState === 'hidden') eventStream.close();
  else { void refreshVisibleEvents(); if (open.value) connectEventStream(); }
}
onMounted(() => { void refreshVisibleEvents(); timer = setInterval(refreshVisibleEvents, 60000); document.addEventListener('visibilitychange', visibilityChanged); });
onUnmounted(() => { clearInterval(timer); eventStream.close(); document.removeEventListener('visibilitychange', visibilityChanged); });
</script>

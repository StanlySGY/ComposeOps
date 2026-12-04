<template>
  <div class="page-shell page-shell-workspace logs-view" :class="{ 'show-options': optionsOpen || !projectId }">
    <ProjectContextNav :project="selectedProject" :container-id="containerId" />
    <div class="page-header">
      <div class="flex min-w-0 items-center gap-3">
        <div class="min-w-0"><h1 class="page-title">{{ tUi("实时日志") }}</h1><p class="page-subtitle log-subtitle">{{ projectName ? `${projectName}${activeContainerName ? ` / ${activeContainerName}` : tUi(" / 聚合日志")}` : tUi("多容器聚合、着色分流与即时过滤") }}</p></div>
      </div>
      <button v-if="projectId" class="btn-secondary logs-options-toggle" :aria-expanded="optionsOpen" aria-controls="log-toolbar" @click="optionsOpen = !optionsOpen"><SlidersHorizontal :size="15" />{{ optionsOpen ? tUi("收起选项") : tUi("日志选项") }}</button>
      <div id="log-toolbar" class="page-actions logs-toolbar-actions">
        <div class="logs-toolbar-group" role="group" :aria-label='tUi("日志来源与过滤")'>
        <select v-model="projectId" class="input log-option" :aria-label='tUi("选择日志项目")' @change="onProjectChange"><option value="">{{ tUi("选择项目") }}</option><option v-for="p in projects" :key="p.id" :value="p.id">{{ p.projectName }}</option></select>
        <button class="btn-secondary log-option" :class="{ 'btn-primary': aggregateMode }" :aria-pressed="aggregateMode" :disabled="!projectId" :title="aggregateMode ? tUi(&quot;当前为聚合模式,点击切换为单容器&quot;) : tUi(&quot;聚合所有选中容器&quot;)" @click="toggleAggregate"><Layers class="w-4 h-4" />{{ aggregateMode ? tUi("聚合中") : tUi("聚合") }}</button>
        <select v-model="levelFilter" class="input w-28 log-option" :title='tUi("级别过滤")' :aria-label='tUi("按日志级别过滤")'><option value="">{{ tUi("全部") }}</option><option value="error">ERROR{{ tUi(levelCounts.error ? ` (${levelCounts.error})` : '') }}</option><option value="warn">WARN{{ levelCounts.warn ? ` (${levelCounts.warn})` : '' }}</option></select>
        <label class="search-field w-52" :title='tUi("字段查询:level:error / container:api / stream:stderr / after:09:30 / “短语” / /正则/ / !取反;空格=与,| = 或")'><Search class="h-4 w-4" /><input ref="searchEl" v-model="search" :aria-label='tUi("搜索和过滤实时日志")' :placeholder='tUi("搜索日志，支持 level:error 等条件")' /></label>
        <button class="icon-btn log-option" :class="{ 'icon-btn-on': syntaxOpen }" :title='tUi("查询语法")' :aria-label='tUi("查询语法")' @click="syntaxOpen = true"><Braces class="w-4 h-4" /></button>
        </div>
        <router-link to="/resources?view=directories" class="btn-secondary log-option">{{ tUi('日志空间分析') }}</router-link>
        <div class="logs-toolbar-group logs-stream-actions" role="group" :aria-label='tUi("日志流操作")'>
        <button class="icon-btn log-option" :class="{ 'icon-btn-on': splitMode }" :disabled="!aggregateMode" :title="splitMode ? tUi(&quot;合并为单列(快捷键 s)&quot;) : tUi(&quot;按容器分栏显示(快捷键 s)&quot;)" :aria-label="splitMode ? tUi(&quot;合并为单列(快捷键 s)&quot;) : tUi(&quot;按容器分栏显示(快捷键 s)&quot;)" @click="toggleSplit"><Columns2 class="w-4 h-4" /></button>
        <button v-if="!connected && !connecting && !reconnecting" class="btn-primary" :disabled="!canConnect" @click="connect"><Play class="w-4 h-4" />{{ tUi("连接") }}</button>
        <button v-else class="btn-secondary log-disconnect" @click="disconnect"><Square class="w-4 h-4" />{{ tUi("断开") }}</button>
        <button class="btn-secondary log-pause" :aria-pressed="paused" :title="paused ? tUi(&quot;继续接收&quot;) : tUi(&quot;暂停显示&quot;)" :aria-label="paused ? tUi(&quot;继续接收&quot;) : tUi(&quot;暂停显示&quot;)" @click="togglePause"><Play v-if="paused" class="w-4 h-4" /><Pause v-else class="w-4 h-4" /><span>{{ paused ? tUi("继续") : tUi("暂停") }}</span></button>
        <button class="icon-btn log-option" :title='tUi("下载日志")' :aria-label='tUi("下载日志")' :disabled="!filtered.length" @click="download"><Download class="w-4 h-4" /></button>
        <button class="icon-btn log-option" :title='tUi("清屏")' :aria-label='tUi("清屏")' @click="clearLines"><Trash2 class="w-4 h-4" /></button>
        <button v-if="hasErrors" class="btn-primary" @click="diagnosis = true"><Sparkles class="w-4 h-4" />{{ tUi("AI 诊断") }}</button>
        </div>
      </div>
    </div>

    <!-- 容器选择条(借鉴 Dozzle:模糊匹配容器名 + 名称旁直接挂实时 CPU/内存) -->
    <div v-if="containers.length" class="container-picker log-option">
      <div class="flex flex-wrap items-center gap-2">
        <label class="search-field w-44"><Filter class="h-4 w-4" /><input v-model="containerQuery" :aria-label='tUi("过滤容器列表")' :placeholder="aggregateMode ? tUi(&quot;过滤容器(可多选)&quot;) : tUi(&quot;过滤容器(支持缩写)&quot;)" /></label>
        <span class="text-[11px] text-muted">{{ aggregateMode ? (selectedContainers.length ? tUi("已选 {0} 个容器", [selectedContainers.length]) : tUi("未选择时聚合全部容器")) : tUi("点击容器切换日志源") }}</span>
        <template v-if="aggregateMode">
          <button class="btn-secondary btn-sm" @click="selectVisibleContainers">{{ tUi("全选可见") }}</button>
          <button class="btn-secondary btn-sm" :disabled="!selectedContainers.length" @click="selectedContainers = []">{{ tUi("清空") }}</button>
        </template>
      </div>
      <div class="flex flex-wrap gap-1.5">
        <button
          v-for="c in visibleContainers"
          :key="c.id"
          class="container-chip"
          :class="{ active: aggregateMode ? selectedContainers.includes(c.id) : c.id === containerId }"
          :title="`${c.name} · ${c.state || tUi(&quot;未知状态&quot;)}${c.image ? ' · ' + c.image : ''}`"
          :aria-pressed="aggregateMode ? selectedContainers.includes(c.id) : c.id === containerId"
          @click="pickContainer(c)"
        >
          <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="c.state === 'running' ? 'bg-status-ok' : 'bg-surface-600'"></span>
          <span class="min-w-0 max-w-40 truncate">{{ c.name }}</span>
          <span v-if="liveStats[c.id]" class="metric-chip">{{ liveStats[c.id] }}</span>
        </button>
        <span v-if="!visibleContainers.length" class="py-1 text-[11px] text-muted">{{ tUi("没有匹配的容器") }}</span>
      </div>
    </div>

    <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}</p>
    <p v-if="offline || reconnecting" class="log-reconnect-notice" role="status">{{ tUi("{0}已显示的日志会保留。", [offline ? tUi("网络已离线，恢复联网后自动重连。") : tUi("连接中断，正在自动重试。")]) }}<button v-if="!offline" class="filter-reset" @click="retryConnection">{{ tUi("立即重试") }}</button></p>
    <p v-else-if="recoveryNotice" class="log-reconnect-notice" role="status">{{ tUi(recoveryNotice) }}<button class="filter-reset" :aria-label='tUi("关闭日志恢复提示")' @click="recoveryNotice = ''">{{ tUi("关闭") }}</button></p>
    <!-- 查询写错时保留上一次结果,只提示不静默清空日志。 -->
    <p v-if="queryError" class="alert-warning" role="alert">{{ tUi("查询语法有误:{0}", [queryError]) }}</p>
    <!-- 全部项目都未纳管时给出直达入口,避免下拉空白让人摸不着头脑。 -->
    <div v-if="needsProjectManagement" class="alert-warning flex flex-wrap items-center gap-2" role="status">
      <span class="flex-1">{{ tUi("当前没有已纳管的项目，纳管后即可在这里查看实时日志。") }}</span>
      <router-link class="btn-secondary" to="/settings?tab=mounts"><FolderCog :size="16" />{{ tUi("项目纳管") }}</router-link>
    </div>
    <div v-if="levelFilter" class="filter-summary" role="group" :aria-label='tUi("当前日志级别筛选")'><span>{{ tUi("仅显示 {0}", [levelFilter.toUpperCase()]) }}</span><button class="filter-reset" @click="levelFilter = ''">{{ tUi("清除级别筛选") }}</button></div>
    <p v-if="pausedDropped" class="text-xs text-status-warn" role="status">{{ tUi("暂停期间仅保留最近 5000 条日志,已丢弃 {0} 条。", [pausedDropped]) }}</p>
    <div class="log-status-strip flex flex-wrap items-center gap-3 text-muted">
      <span role="status" aria-live="polite" aria-atomic="true" :class="connected ? 'text-status-ok' : reconnecting ? 'text-status-warn' : ''"><span aria-hidden="true" class="status-dot" :class="connected ? 'bg-status-ok' : reconnecting ? 'bg-status-warn animate-pulse' : 'bg-surface-600'"></span>{{ connected ? tUi("已连接") : offline ? tUi("网络离线") : reconnecting ? tUi("重连中…") : connecting ? tUi("连接中…") : streamEnded ? tUi("日志已结束") : tUi("未连接") }}</span>
      <span>{{ tUi("{0} 条", [filtered.length]) }}</span>
      <span v-if="lines.length >= MAX_LINES" :title='tUi("更早的日志会随新日志到达移出本地缓冲区")'>{{ tUi("仅保留最近 {0} 条", [MAX_LINES]) }}</span>
      <span v-if="splitMode" class="text-surface-400">{{ tUi("{0} 栏", [panes.length]) }}</span>
      <span v-if="levelCounts.error" class="text-status-error">ERROR {{ tUi(levelCounts.error) }}</span>
      <span v-if="levelCounts.warn" class="text-status-warn">WARN {{ levelCounts.warn }}</span>
      <span v-if="paused" class="text-status-warn">{{ tUi("已暂停 · {0} 条待显示", [pending.length]) }}</span>
      <span v-if="sawError && !paused" class="text-status-error log-retained">{{ tUi("当前保留 {0} 行异常日志", [retainedCount]) }}</span>
      <label class="toggle-label ml-auto"><input v-model="autoScroll" type="checkbox" />{{ tUi("自动滚动") }}</label>
    </div>

    <!-- 分栏模式:聚合流的每条日志都带 containerName,按容器拆成并排栏,每栏各自虚拟滚动。 -->
    <div v-if="splitMode" class="log-pane-grid">
      <LogPane
        v-for="pane in panes"
        :key="pane.key"
        :lines="pane.lines"
        :heading="pane.name"
        :container-id="pane.id"
        :fallback-name="pane.name"
        :auto-scroll="autoScroll"
        :connected="connected"
        :paused="paused"
        :revision="revision"
        :resume-signal="resumeSignal"
        :expanded-ids="expandedIds"
        :retained-from="lines[0]?.id"
        @toggle-json="toggleJson"
      />
      <p v-if="!panes.length" class="text-muted px-2 py-1">{{ tUi("没有匹配当前查询的容器日志。") }}</p>
    </div>
    <LogPane
      v-else
      :lines="filtered"
      :fallback-name="activeContainerName"
      :empty-text="tUi(emptyMessage)"
      :auto-scroll="autoScroll"
      :connected="connected"
      :paused="paused"
      :revision="revision"
      :resume-signal="resumeSignal"
      :expanded-ids="expandedIds"
      :retained-from="lines[0]?.id"
      @toggle-json="toggleJson"
    />

    <QuerySyntaxModal :open="syntaxOpen" @close="syntaxOpen = false" />
    <AIDiagnosisModal v-if="diagnosis" :open="diagnosis" :project-id="projectId" :project-name="projectName" :container-id="containerId" :raw-logs="recentErrorLogs" :exit-code="null" @close="diagnosis = false" />
  </div>
</template>

<script setup>
import { useAgentPageContext } from '../composables/useAgentPageContext.js';
import { msg as tUi } from '../i18n/index.js';

import { returnTarget as resolveReturnTarget } from '../lib/deep-links.js';
import ProjectContextNav from '../components/services/ProjectContextNav.vue';
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, triggerRef, watch } from 'vue';
import { usePullRefresh } from '../composables/usePullRefresh.js';
import { useRoute, useRouter } from 'vue-router';
import { Braces, Columns2, Download, Filter, FolderCog, Layers, Pause, Play, Search, SlidersHorizontal, Sparkles, Square, Trash2 } from 'lucide-vue-next';
import { api, streamProjectStats, wsUrl } from '../api/client.js';
import AIDiagnosisModal from '../components/services/AIDiagnosisModal.vue';
import LogPane from '../components/logs/LogPane.vue';
import QuerySyntaxModal from '../components/logs/QuerySyntaxModal.vue';
import { filterContainers } from '../lib/container-match.js';
import { matchLogQuery, parseLogQuery } from '../lib/log-query.js';
import { useWebSocket } from '../composables/useWebSocket.js';
import { createLogResume } from '../lib/log-resume.js';

const route = useRoute();
const router = useRouter();
const logSourceRoute = ref(resolveReturnTarget(route.query.from) ? String(route.query.from) : '');
const projects = ref([]);
// 自动发现但未纳管的项目数量,用于日志页空状态时的纳管引导。
const unmanagedCount = ref(0);
const projectId = ref(route.query.projectId || '');
const containerId = ref(route.query.containerId || '');
const aggregateMode = ref(!!route.query.projectId && !route.query.containerId);
const selectedContainers = ref([]);
const containerQuery = ref('');
const levelFilter = ref('');
// 分栏视图只在聚合流上有意义:每条日志都带 containerName,才能按容器拆栏。
const splitMode = ref(false);
const syntaxOpen = ref(false);
const optionsOpen = ref(false);
const queryError = ref('');
const revision = ref(0);
const resumeSignal = ref(0);
const tail = ref(200);
const lines = shallowRef([]);
const pending = shallowRef([]);
const expandedIds = ref(new Set());
let flushFrame = 0;
const recoveryNotice = ref('');
let openedBefore = false;
let logResume = createLogResume([]);
function prepareLogUrl(url) {
  logResume = createLogResume([...lines.value, ...pending.value]);
  return url + logResume.query;
}
const search = ref('');
const paused = ref(false);
const pausedDropped = ref(0);
const streamEnded = ref(false);
const MAX_LINES = 5000;
let disposed = false;
let loadId = 0;
const autoScroll = ref(true);
const error = ref('');
const searchEl = ref(null);
const diagnosis = ref(false);
const sequence = ref(0);
const errorLines = ref(0);
const levelCounts = ref({ error: 0, warn: 0, info: 0 });
const sawError = ref(false);
const retainedCount = ref(0);
const liveStats = ref({});
let statsController = null;

/** 单容器与聚合两条流各自持有一个连接实例,URL 用 getter 读取最新筛选条件。 */
const logSocket = useWebSocket(
  () => wsUrl(`/ws/logs?projectId=${encodeURIComponent(projectId.value)}&containerId=${encodeURIComponent(containerId.value)}&tail=${tail.value}`),
  {
    watchNetwork: true,
    heartbeatInterval: 15000,
    prepareUrl: prepareLogUrl,
    onOpen: onStreamOpen,
    onMessage: (event) => ingest(event, false),
    onError: (err) => { error.value = err.message || '日志连接失败'; },
  }
);
const aggSocket = useWebSocket(
  () => {
    const ids = selectedContainers.value.join(',');
    return wsUrl(`/ws/aggregated-logs?projectId=${encodeURIComponent(projectId.value)}&containers=${ids ? encodeURIComponent(ids) : ''}&tail=${tail.value}`);
  },
  {
    watchNetwork: true,
    heartbeatInterval: 15000,
    prepareUrl: prepareLogUrl,
    onOpen: onStreamOpen,
    onMessage: (event) => ingest(event, true),
    onError: (err) => { error.value = err.message || '聚合日志连接失败'; },
  }
);

const connected = computed(() => logSocket.connected.value || aggSocket.connected.value);
const connecting = computed(() => logSocket.connecting.value || aggSocket.connecting.value);
const offline = computed(() => logSocket.offline.value || aggSocket.offline.value);
const reconnecting = computed(() => logSocket.reconnecting.value || aggSocket.reconnecting.value);

const selectedProject = computed(() => projects.value.find(p => p.id === projectId.value));
const containers = computed(() => projects.value.find((p) => p.id === projectId.value)?.containers || []);
const visibleContainers = computed(() => filterContainers(containers.value, containerQuery.value));
const activeContainerName = computed(() => containers.value.find((c) => c.id === containerId.value)?.name || '');
const projectName = computed(() => projects.value.find((p) => p.id === projectId.value)?.projectName || '');
useAgentPageContext(() => {
  const project = selectedProject.value, container = project?.containers?.find(row => row.id === containerId.value);
  return { page: '日志', hostId: project?.hostId || '', projectId: project?.id || '', projectName: project?.projectName || '', containerId: container?.id || '', serviceName: container?.service || '', summary: project?.projectName || '', state: JSON.stringify({ connected: connected.value, aggregate: aggregateMode.value, selectedContainers: selectedContainers.value }) };
});
const needsProjectManagement = computed(() => !projects.value.length && unmanagedCount.value > 0);
const hasErrors = computed(() => errorLines.value > 0);
const recentErrorLogs = computed(() => lines.value.filter((line) => line.level === 'error' || line.type === 'stderr').map((line) => line.data).join('\n').slice(-50000));
const canConnect = computed(() => projectId.value && (aggregateMode.value || containerId.value));

/**
 * 结构化查询(Dozzle 式字段谓词)。解析失败时保留上一次可用的查询,
 * 让正在输入的中间态(未闭合引号、写错的字段)不会把整屏日志清空。
 */
const activeQuery = ref({ branches: [], error: '', active: false });
watch(search, (value) => {
  const parsed = parseLogQuery(value);
  if (parsed.error) { queryError.value = parsed.error; return; }
  queryError.value = '';
  activeQuery.value = parsed;
}, { immediate: true });

const filtered = computed(() => {
  let result = lines.value;
  // 下拉框是 level: 谓词的快捷入口,两者叠加生效。
  if (levelFilter.value) result = result.filter((line) => (line.level || classifyLevel(line.data)) === levelFilter.value);
  if (activeQuery.value.active) result = result.filter((line) => matchLogQuery(activeQuery.value, line));
  return result;
});

const emptyMessage = computed(() => {
  if (needsProjectManagement.value) return '当前没有已纳管的项目，请先到「设置 → 项目纳管」授权后再查看日志。';
  if (!projectId.value) return '选择项目和日志来源后开始查看。';
  if (!canConnect.value) return '请选择容器，或开启聚合查看整个项目。';
  if (queryError.value) return '查询语法有误，已保留上一次结果。';
  if (lines.value.length && !filtered.value.length) return '没有匹配的日志，试试清除搜索或级别筛选。';
  if (streamEnded.value) return '日志已结束，当前没有可显示的内容。';
  if (offline.value) return '网络已离线，等待联网后恢复日志。';
  if (connecting.value || reconnecting.value) return '正在连接日志源，请稍候…';
  if (!connected.value && !reconnecting.value) return '日志已断开，点击「连接」继续查看。';
  return '已连接，等待新的日志…';
});

/** 分栏:按 containerName 归组(聚合流的每一行都由服务端打上容器名),栏头顺序稳定。 */
const panes = computed(() => {
  if (!splitMode.value) return [];
  const groups = new Map();
  for (const line of filtered.value) {
    const name = line.containerName || '未命名容器';
    let group = groups.get(name);
    if (!group) {
      group = { key: name, name, id: line.containerId || '', lines: [] };
      groups.set(name, group);
    }
    group.lines.push(line);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
});

// 只重读项目列表:日志流本身由 WebSocket 推,下拉刷新不主动断流重建连接。
usePullRefresh(reloadProjects, { keepAlive: true });
onMounted(() => {
  window.addEventListener('composeops:host-changed', onHostChanged);
  window.addEventListener('keydown', onKeydown);
  void reloadProjects();
});

let activatedBefore = false;
onActivated(() => {
  if (!activatedBefore) { activatedBefore = true; return; }
  disposed = false;
  void reloadProjects();
});
onDeactivated(() => {
  disposed = true;
  loadId += 1;
  disconnect();
  closeStats();
});

function onHostChanged() {
  loadId += 1;
  disconnect(); closeStats(); clearLines();
  projects.value = []; unmanagedCount.value = 0; projectId.value = ''; containerId.value = ''; selectedContainers.value = [];
  recoveryNotice.value = '节点已切换，请重新选择项目和容器。';
  if (!disposed) { syncRouteContext(); void reloadProjects(); }
}
async function reloadProjects() {
  const currentLoad = ++loadId;
  const [result, prefs] = await Promise.allSettled([api.getProjects(true), api.getPreferences()]);
  if (disposed || currentLoad !== loadId) return;
  if (prefs.status === 'fulfilled' && Number.isFinite(Number(prefs.value?.logTail))) tail.value = Number(prefs.value.logTail);
  if (result.status === 'rejected') {
    error.value = result.reason?.message || '项目列表刷新失败,请稍后重试';
    return;
  }
  const discovered = result.value?.projects || [];
  projects.value = discovered.filter(project => project.managed);
  unmanagedCount.value = discovered.length - projects.value.length;
  error.value = '';
  openStats();
  if (canConnect.value && projects.value.some(project => project.id === projectId.value)) connect();
}
watch(() => [route.query.projectId, route.query.containerId], ([nextProject, nextContainer]) => {
  if (route.name !== 'logs' || (!nextProject && !nextContainer)) return;
  disconnect();
  clearLines();
  projectId.value = nextProject || '';
  containerId.value = nextContainer || '';
  aggregateMode.value = !!nextProject && !nextContainer;
  selectedContainers.value = [];
  containerQuery.value = '';
  openStats();
  if (canConnect.value && projects.value.some(project => project.id === projectId.value)) connect();
});
watch(() => route.query.from, (source) => {
  if (resolveReturnTarget(source)) logSourceRoute.value = String(source);
});
function syncRouteContext() {
  const query = {};
  if (typeof route.query.returnTo === 'string') query.returnTo = route.query.returnTo;
  if (projectId.value) query.projectId = projectId.value;
  if (containerId.value) query.containerId = containerId.value;
  if (logSourceRoute.value) query.from = logSourceRoute.value;
  router.replace({ path: '/logs', query });
}
function onProjectChange() { containerId.value = ''; selectedContainers.value = []; containerQuery.value = ''; disconnect(); closeStats(); clearLines(); syncRouteContext(); }
function onContainerChange() { disconnect(); clearLines(); syncRouteContext(); }
function toggleAggregate() {
  aggregateMode.value = !aggregateMode.value;
  selectedContainers.value = [];
  disconnect();
  clearLines();
}

/** 容器 chip 点击:聚合模式改多选集合,单容器模式换日志源。 */
function pickContainer(container) {
  if (aggregateMode.value) {
    const index = selectedContainers.value.indexOf(container.id);
    if (index >= 0) selectedContainers.value.splice(index, 1);
    else selectedContainers.value.push(container.id);
    return;
  }
  if (containerId.value === container.id) return;
  containerId.value = container.id;
  onContainerChange();
}
function selectVisibleContainers() { selectedContainers.value = visibleContainers.value.map((c) => c.id); }
watch(() => selectedContainers.value.join(','), () => {
  if (!aggregateMode.value || disposed || !(connected.value || connecting.value || reconnecting.value)) return;
  disconnect();
  clearLines();
  connect();
});

function connect() {
  if (disposed || !canConnect.value) return;
  streamEnded.value = false;
  error.value = '';
  if (aggregateMode.value) aggSocket.connect();
  else logSocket.connect();
}
function retryConnection() { disconnect(); connect(); }

/** 补读仍受 Docker 日志保留和前端缓存限制,不承诺无损历史。 */
function onStreamOpen({ resumed } = {}) {
  error.value = '';
  if (resumed || openedBefore) {
    recoveryNotice.value = logResume.query
      ? '连接已恢复，正在从上次位置补读并去重；每容器最多补读 5000 条。超出上限、容器重建或日志轮转时可能有缺失。'
      : '连接已恢复，缺少可用读取位置，已重新读取最近日志；可能重复或有缺失。';
    queueLine({ id: ++sequence.value, type: 'stdout', level: 'info', data: '—— 连接已恢复 · 以下为重新读取的日志 ——' });
  }
  openedBefore = true;
}

function ingest(event, aggregate) {
  if (disposed) return;
  try {
    const frame = JSON.parse(event.data);
    if (frame.type === 'error') { error.value = frame.data; return; }
    if (frame.type === 'end') { streamEnded.value = true; disconnect(); return; }
    const line = aggregate ? (frame.type === 'line' ? frame.data : null)
      : (['stdout', 'stderr'].includes(frame.type) ? frame : null);
    if (!line || typeof line.data !== 'string') return;
    if (!logResume.accept(line)) return;
    queueLine({ ...line, id: ++sequence.value });
  } catch {
    // 非法 WebSocket 帧被丢弃,连接仍可继续接收后续日志。
  }
}
function queueLine(line) {
  pending.value.push(line);
  if (pending.value.length > MAX_LINES) {
    const overflow = pending.value.length - MAX_LINES;
    pending.value.splice(0, overflow);
    if (paused.value) pausedDropped.value += overflow;
  }
  if (!flushFrame) flushFrame = requestAnimationFrame(() => { flushFrame = 0; flushPending(); });
}
function flushPending() {
  if (paused.value) { triggerRef(pending); return; }
  if (!pending.value.length) return;
  const batch = pending.value;
  pending.value = [];
  appendBatch(batch);
}
function appendBatch(batch) {
  for (const item of batch) {
    const level = item.level || classifyLevel(item.data);
    item.level = level;
    levelCounts.value[level] = (levelCounts.value[level] || 0) + 1;
    if (level === 'error') { errorLines.value += 1; sawError.value = true; retainedCount.value += 1; }
  }
  const combined = [...lines.value, ...batch];
  if (combined.length > MAX_LINES) {
    const removed = combined.splice(0, combined.length - MAX_LINES);
    for (const oldLine of removed) {
      expandedIds.value.delete(oldLine.id);
      const oldLevel = oldLine.level || classifyLevel(oldLine.data);
      levelCounts.value[oldLevel] = Math.max(0, (levelCounts.value[oldLevel] || 0) - 1);
      if (oldLevel === 'error') {
        errorLines.value = Math.max(0, errorLines.value - 1);
        retainedCount.value = Math.max(0, retainedCount.value - 1);
      }
    }
  }
  lines.value = combined;
  bumpRevision();
}
function toggleJson(id, value) { if (value) expandedIds.value.add(id); else expandedIds.value.delete(id); }
function clearLines() {
  cancelAnimationFrame(flushFrame);
  flushFrame = 0;
  lines.value = [];
  pending.value = [];
  expandedIds.value.clear();
  recoveryNotice.value = '';
  openedBefore = false;
  logResume = createLogResume([]);
  pausedDropped.value = 0;
  errorLines.value = 0;
  levelCounts.value = { error: 0, warn: 0, info: 0 };
  sawError.value = false;
  retainedCount.value = 0;
  revision.value += 1;
}
function classifyLevel(text = '') {
  const t = String(text || '');
  if (/(error|exception|fatal|panic|crash|failed)/i.test(t)) return 'error';
  if (/(warn|deprecat)/i.test(t)) return 'warn';
  return 'info';
}
function togglePause() { flushPending(); paused.value = !paused.value; if (!paused.value) flushPending(); }
/** 虚拟滚动与跟随都在 LogPane 内部,这里只广播"有新行"和"回到底部"两个信号。 */
function bumpRevision() { revision.value += 1; }
function resumeScroll() { resumeSignal.value += 1; }
/** 分栏只在聚合流可用:单容器流本来就只有一路日志。 */
function toggleSplit() {
  if (!aggregateMode.value) return;
  splitMode.value = !splitMode.value;
  resumeSignal.value += 1;
}
function disconnect() {
  cancelAnimationFrame(flushFrame);
  flushFrame = 0;
  flushPending();
  logSocket.close();
  aggSocket.close();
}

const ACTIVE_TAG = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
function isTyping(target) {
  if (!target || !target.tagName) return false;
  if (ACTIVE_TAG.has(target.tagName) || target.isContentEditable) return true;
  return !!target.closest?.('.monaco-editor');
}
/** 与速查表一致的日志页快捷键:/ 聚焦搜索,Space 暂停/继续,End 恢复滚动,s 切换分栏。 */
function onKeydown(event) {
  if (disposed) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === '/') {
    if (isTyping(event.target)) return;
    event.preventDefault();
    searchEl.value?.focus();
    return;
  }
  if (isTyping(event.target)) return;
  // 焦点在按钮上时交给浏览器原生激活,避免一次按键触发两次。
  if (event.target?.closest?.('button')) return;
  if (event.key === ' ') { event.preventDefault(); togglePause(); }
  else if (event.key === 'End') { event.preventDefault(); resumeScroll(); }
  else if (event.key === 's' || event.key === 'S') { event.preventDefault(); toggleSplit(); }
}

function numberValue(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? String(Math.round(value * 10) / 10) : null;
}
/** 复用项目指标 SSE 流,在容器 chip 上挂实时 CPU/内存(Dozzle 侧栏同款)。 */
function closeStats() {
  statsController?.abort();
  statsController = null;
  liveStats.value = {};
}
function openStats() {
  closeStats();
  if (disposed || !projectId.value) return;
  if (!containers.value.some((c) => c.state === 'running')) return;
  const controller = new AbortController();
  statsController = controller;
  streamProjectStats(projectId.value, (frame) => {
    if (disposed || statsController !== controller) return;
    if (frame.type === 'error') { liveStats.value = {}; return; }
    if (frame.type !== 'stats') return;
    const next = {};
    for (const row of frame.data || []) {
      if (!row?.containerId) continue;
      const cpu = row.cpuReady === false || numberValue(row.cpuPercent) === null ? '—' : `${row.cpuPercent}%`;
      const memory = row.memReady === false ? null : numberValue(row.memUsageMB);
      next[row.containerId] = `${cpu} · ${memory === null ? '—' : `${memory}MB`}`;
    }
    liveStats.value = next;
  }, controller.signal, 5000).catch(() => {
    // 指标流不可用时静默降级,日志流本身不受影响。
  });
}

function download() {
  const blob = new Blob([filtered.value.map((l) => `${l.containerName || activeContainerName.value || ''}${l.ts ? ' ' + l.ts : ''} ${l.data}`).join('\n')], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `composeops-${Date.now()}.log`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 0);
}
onBeforeUnmount(() => {
  disposed = true;
  loadId += 1;
  disconnect();
  closeStats();
  window.removeEventListener('composeops:host-changed', onHostChanged);
  window.removeEventListener('keydown', onKeydown);
});
</script>

<style scoped>
.logs-view > .page-header { display: flex; flex-wrap: wrap; }
.log-reconnect-notice { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; border: 1px solid var(--color-surface-700); border-radius: 8px; font-size: 12px; color: var(--color-surface-300); background: var(--panel-raised); }
.logs-options-toggle { display: none; }
.logs-view .page-header > :first-child { margin-bottom: 14px; }
.logs-toolbar-actions { justify-content: space-between; width: 100%; max-width: none; }

.logs-toolbar-actions {
  align-items: stretch;
}

.logs-toolbar-group {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: .5rem;
}

.logs-toolbar-group .search-field {
  min-width: min(100%, 12rem);
}

.logs-stream-actions {
  border-inline-start: 1px solid var(--color-surface-800);
  padding-inline-start: .75rem;
}

@media (max-width: 1023px) {
  .logs-stream-actions {
    border-inline-start: 0;
    padding-inline-start: 0;
  }
}

@media (max-width: 639px) {
  .logs-toolbar-group {
    width: 100%;
  }

  .logs-toolbar-group .input,
  .logs-toolbar-group .search-field {
    min-width: 0;
    flex: 1 1 8rem;
  }

  .logs-view { gap: 10px; }
  .logs-view > .page-header { flex-direction: row; align-items: center; }
  .logs-view .page-header > :first-child { margin-bottom: 0; flex: 1; width: auto; }
  .logs-options-toggle { display: inline-flex; margin-left: auto; min-height: 36px; font-size: 12px; }
  .log-subtitle { display: none; }
  .logs-view:not(.show-options) .log-option { display: none; }
  .logs-toolbar-actions { gap: 8px; }
  .logs-toolbar-group .search-field { flex: 1 0 100%; order: -1; min-height: 40px; }
  .logs-stream-actions { padding: 0; gap: 6px; }
  .logs-stream-actions .btn-secondary, .logs-stream-actions .btn-primary { min-height: 36px; padding: 6px 10px; font-size: 12px; }
  .log-pause { order: -1; }
  .log-status-strip { font-size: 11px; gap: 8px; }
  .log-retained { display: none; }
  .log-status-strip .toggle-label { font-size: 11px; }
  .log-status-strip + .log-pane { min-height: 300px; }

}
</style>

<template>
  <div class="page-shell services-view">
    <div class="page-header">
      <div><h1 class="page-title">{{ tUi("服务总览") }}</h1><p v-if="store.error && !store.projects.length" class="page-subtitle">{{ tUi("项目清单暂不可用，请检查节点连接后刷新。") }}</p><p v-else class="page-subtitle">{{ tUi("自动发现 {0} 个项目 · 已纳管 {1} 个 · {2} 个容器", [store.projects.length, managedCount, containerCount]) }}</p></div>
      <div class="page-actions service-page-actions">
        <router-link to="/settings?tab=mounts" class="btn-secondary">{{ tUi("纳管与分组") }}</router-link>
        <button class="btn-secondary compose-create-button" :disabled="busy" @click="createComposeOpen = true"><Plus class="h-4 w-4" />{{ tUi("新建 Compose") }}</button>
      </div>
    </div>
    <div class="service-refresh-toolbar"><span v-if="lastUpdated" class="text-xs text-muted">{{ tUi("更新于 {0}", [lastUpdated]) }}</span><label class="toggle-label"><input v-model="autoRefresh" type="checkbox" />{{ tUi("自动刷新") }}</label><button class="btn-secondary btn-sm" :disabled="manualRefreshing || store.loading" :aria-busy="manualRefreshing" @click="manualRefresh"><RefreshCw class="w-4 h-4" :class="{ 'animate-spin': manualRefreshing || store.loading }" />{{ manualRefreshing ? tUi("刷新中") : tUi("刷新") }}</button><button class="icon-btn hidden md:inline-grid" :title='tUi("快捷键速查表(?)")' :aria-label='tUi("快捷键速查表")' @click="openCheatSheet"><Keyboard class="w-4 h-4" /></button></div>
    <p v-if="focusNotice" class="scope-callout" role="status">{{ tUi(focusNotice) }}</p>
    <p v-if="store.error" class="alert-error" role="alert">{{ tUi(store.error) }}<span v-if="store.projects.length"> {{ tUi("· 保留上次读取的项目，当前状态待刷新确认。") }}</span></p>
    <section v-if="pendingReceipt" class="batch-receipt-notice alert-warning" role="status" :aria-label="pendingSource ? tUi(&quot;源码部署请求接收状态&quot;) : tUi(&quot;批量请求接收状态&quot;)">
      <strong>{{ pendingSource ? (sourceSubmitting ? tUi("正在提交源码部署请求") : tUi("源码部署接收状态未知")) : (batchSubmitting ? tUi("正在提交批量请求") : tUi("批量请求接收状态未知")) }}</strong>
      <p>{{ tUi(batchReceiptMessage) }}</p><code>{{ pendingReceipt.id }}</code>
      <div class="flex flex-wrap gap-2 mt-2"><button class="btn-secondary btn-sm" :disabled="batchSubmitting || sourceSubmitting || jobQuerying || receiptClosing" @click="retryJobRead">{{ jobQuerying ? tUi("查询中…") : tUi("重新查询任务") }}</button><button v-if="canCloseReceipt" class="btn-ghost btn-sm" :disabled="batchSubmitting || sourceSubmitting || jobQuerying || receiptClosing" @click="closeReceiptConfirmation = true">{{ tUi("关闭未接收请求") }}</button><router-link class="btn-ghost btn-sm" :to="{ path: '/events', query: { tab: 'operations', job: pendingReceipt.id } }">{{ tUi("查看后台任务") }}</router-link></div>
    </section>
    <button v-if="output.action && !output.open" class="operation-receipt" :data-state="output.running ? 'running' : output.outcomeUnknown ? 'unknown' : output.failureReason || (output.exitCode != null && output.exitCode !== 0) ? 'failed' : 'done'" @click="output.open = true">
      <RefreshCw v-if="output.running" class="h-4 w-4 animate-spin" /><History v-else class="h-4 w-4" />
      <span><strong>{{ tUi(actionLabel(output.action)) }} · {{ output.name }}</strong><small>{{ output.running ? tUi("操作进行中，可重新打开查看输出") : tUi("上次操作记录 · 查看结果与状态核对") }}</small></span><span class="receipt-open">{{ tUi("查看输出") }}<ChevronRight :size="14" /></span>
    </button>
    <div v-if="store.projects.length" class="service-overview-strip">
      <span class="service-live-count"><span class="status-dot bg-status-ok"></span>{{ tUi("{0} / {1} 容器运行中", [runningContainerCount, containerCount]) }}</span>
      <button :aria-expanded="!metricsCollapsed" @click="toggleMetricsCollapsed"><Gauge :size="14" />{{ tUi("项目指标") }}<ChevronDown :size="13" :class="{ 'rotate-180': !metricsCollapsed }" /></button>
      <button v-if="inspection?.latest" :aria-expanded="!inspectionCollapsed" :title="tUi(&quot;最近巡检发现 {0} 项异常&quot;, [inspectionIssueTotal])" @click="toggleInspectionCollapsed"><ShieldCheck :size="14" />{{ tUi("AI 巡检结论") }}<span :class="inspectionGradeBadge">{{ inspection.latest.score ?? '—' }} · {{ tUi(inspectionGradeLabel) }}</span><ChevronDown :size="13" :class="{ 'rotate-180': !inspectionCollapsed }" /></button>
    </div>
    <!-- AI 巡检结论卡:可折叠;折叠时保留一行概要(分数 + 异常项计数) -->
    <section v-if="inspection?.latest && !inspectionCollapsed" class="card p-4">
      <div class="flex items-center gap-3">
        <h2 class="min-w-0 flex-1 text-sm font-medium">{{ tUi("最近一次巡检 · {0}", [inspection.latest.hostName || tUi("历史报告未记录节点")]) }}</h2>
        <template v-if="!inspectionCollapsed">
          <button class="btn-secondary shrink-0 btn-sm" @click="askAgentReviewInspection"><Bot class="h-3.5 w-3.5" />{{ tUi("让 Agent 分析") }}</button>
          <button class="btn-primary shrink-0 btn-sm" @click="router.push('/inspection')">{{ tUi("查看巡检") }}</button>
        </template>
      </div>
      <button v-if="!inspectionCollapsed" class="mt-3 flex w-full min-w-0 items-start gap-3 text-left" @click="router.push('/inspection')" :title='tUi("查看完整巡检报告")'>
        <span class="grid h-11 w-11 shrink-0 place-items-center rounded-xl border font-mono text-lg font-semibold" :class="inspectionTileClass">{{ inspection.latest.score ?? '—' }}</span>
        <span class="min-w-0 flex-1">
          <span class="flex flex-wrap items-center gap-2">
            <span class="text-sm font-medium text-surface-100">{{ tUi("AI 巡检:{0}", [tUi(inspectionGradeLabel)]) }}</span>
            <span class="count-badge" :class="inspectionGradeBadge">{{ inspection.latest.grade === 'healthy' ? tUi("无需处理") : inspectionGradeLabel }}</span>
          </span>
          <span class="mt-1 block truncate text-sm text-surface-300">{{ inspection.latest.summary || tUi("最近一次巡检") }}</span>
          <span class="mt-0.5 block text-xs text-muted">{{ inspection.latest.createdAt ? formatInspectionTime(inspection.latest.createdAt) : '' }}</span>
        </span>
      </button>
    </section>
    <!-- 指标条:可折叠;折叠时保留一行概要 -->
    <section v-if="store.projects.length && !metricsCollapsed" class="card p-3">
      <div v-if="!metricsCollapsed" class="metric-grid service-metrics mt-3">
        <MetricTile interactive :title='tUi("已纳管项目")' :value="managedCount" :sub="tUi(&quot;共 {0} 个项目&quot;, [store.projects.length])" :icon="Boxes" :active="filter === 'managed'" :aria-pressed="filter === 'managed'" @click="filter = filter === 'managed' ? 'all' : 'managed'" />
        <MetricTile interactive :title='tUi("健康运行")' :value="healthyCount" :sub='tUi("项目状态正常")' :icon="CircleCheckBig" tone="text-status-ok" :active="filter === 'running'" :aria-pressed="filter === 'running'" @click="filter = filter === 'running' ? 'all' : 'running'" />
        <MetricTile interactive :title='tUi("需要关注")' :value="attentionCount" :sub='tUi("故障或与运行意图不符")' :icon="AlertTriangle" tone="text-status-warn" :active="filter === 'attention'" :aria-pressed="filter === 'attention'" @click="filter = filter === 'attention' ? 'all' : 'attention'" />
        <MetricTile interactive :title='tUi("运行中容器")' :value="`${runningContainerCount} / ${containerCount}`" :sub="tUi(&quot;{0} 个未运行&quot;, [stoppedContainerCount])" :icon="Container" :active="filter === 'stopped'" :aria-pressed="filter === 'stopped'" @click="filter = filter === 'stopped' ? 'all' : 'stopped'" />
        <MetricTile :title='tUi("健康分数")' :value="healthScore" :sub='tUi("停机与维护不计入评分")' :icon="Gauge" :tone="healthTone" />
      </div>
    </section>
    <div v-if="store.projects.length" class="service-filter-views" role="group" :aria-label='tUi("常用服务筛选")'>
      <button v-for="view in quickFilters" :key="view.value" :aria-pressed="filter === view.value" @click="filter = view.value"><component :is="view.icon" class="h-3.5 w-3.5" />{{ tUi(view.label) }}<span>{{ view.count }}</span></button>
    </div>
    <div v-if="store.projects.length" class="toolbar-panel service-toolbar">
      <label class="search-field"><Search class="h-4 w-4" /><input v-model="searchQuery" type="search" :aria-label='tUi("搜索服务项目")' :placeholder='tUi("搜索项目、容器、镜像或路径")' /></label>
      <select v-model="filter" class="input sm:w-40" :aria-label='tUi("状态筛选")'><option value="all">{{ tUi("全部项目") }}</option><option value="attention">{{ tUi("需要关注") }}</option><option value="running">{{ tUi("健康运行") }}</option><option value="stopped">{{ tUi("已停止") }}</option><option value="managed">{{ tUi("已纳管") }}</option><option value="unmanaged">{{ tUi("未纳管") }}</option><option value="favorites">{{ tUi("仅收藏") }}</option></select>
      <select v-model="groupFilter" class="input sm:w-40" :aria-label='tUi("项目分组筛选")'><option value="">{{ tUi("全部分组") }}</option><option value="ungrouped">{{ tUi("未分组") }}</option><option v-for="group in projectGroups.groups" :key="group.id" :value="group.id">{{ tUi(group.name) }}</option></select><button class="btn-ghost btn-sm" @click="groupsOpen = true">{{ tUi("管理分组") }}</button>
      <select v-model="sort" class="input sm:w-40" :aria-label='tUi("项目排序")'><option value="priority">{{ tUi("异常与收藏优先") }}</option><option value="name">{{ tUi("按项目名称") }}</option><option value="owner">{{ tUi("按项目归属") }}</option></select>
      <button class="btn-ghost btn-sm" :disabled="!expandedIds.size" @click="collapseAll">{{ tUi("全部收起") }}</button>
      <label class="service-select-all"><input type="checkbox" :checked="allVisibleSelected" :indeterminate="someVisibleSelected && !allVisibleSelected" :disabled="busy || !visibleManagedProjects.length" @change="toggleAllVisible" />{{ tUi("选择当前") }}</label>
      <span class="ml-auto whitespace-nowrap text-muted" role="status" aria-live="polite">{{ tUi("显示 {0} / {1}", [visibleProjects.length, store.projects.length]) }}</span>
    </div>
    <div v-if="searchQuery || filter !== 'all' || groupFilter" class="filter-summary" role="group" :aria-label='tUi("当前服务筛选")'>
      <span>{{ tUi("正在筛选") }}</span><button v-if="groupFilter" class="filter-chip" @click="groupFilter = ''">{{ projectGroups.groups.find(g => g.id === groupFilter)?.name || tUi("未分组") }} ×</button>
      <button v-if="searchQuery" class="filter-chip" :aria-label='tUi("清除搜索关键词")' @click="searchQuery = ''"><Search class="h-3 w-3 shrink-0" /><span>{{ searchQuery }}</span><X class="h-3 w-3 shrink-0" /></button>
      <button v-if="filter !== 'all'" class="filter-chip" :aria-label='tUi("清除状态筛选")' @click="filter = 'all'"><span>{{ tUi(filterLabels[filter]) }}</span><X class="h-3 w-3" /></button>
      <button class="filter-reset" @click="resetFilters">{{ tUi("重置筛选") }}</button>
    </div>
    <p v-if="focusedOutsideFilter" class="text-xs text-muted" role="status">{{ tUi("定位项目不在当前筛选中，已临时显示在列表首位；原筛选条件仍然保留。") }}</p>
    <BatchOperationsBar v-if="selectedProjects.length" :selected-count="selectedProjects.length" :hidden-count="hiddenSelectedCount" :can-pull="selectedProjects.every(project => project.editable)" :busy="operationLocked" @run="runBatch" @clear="selectedIds = []" />
    <ConfirmDialog :show="batchConfirmation.show" :title="tUi('批量' + actionLabel(batchConfirmation.action))" :message="tUi(batchConfirmationMessage)" tone="warning" :confirm-text="tUi('确认' + actionLabel(batchConfirmation.action))" :busy="batchSubmitting" @confirm="confirmBatch" @cancel="batchConfirmation.show = false" />
    <ConfirmDialog :show="closeReceiptConfirmation" :title="pendingSource ? tUi(&quot;关闭未接收的源码部署请求&quot;) : tUi(&quot;关闭未接收的批量请求&quot;)" :message='tUi("服务器会先查询原任务。已经接收的任务只返回原记录；尚未接收时会保存关闭记录，阻止迟到请求再执行。这不会取消已经接收或正在运行的任务。")' tone="warning" :confirm-text='tUi("核查并关闭未接收请求")' :busy="receiptClosing" @confirm="closeBatchReceipt" @cancel="closeReceiptConfirmation = false" />
    <ConfirmDialog :show="!!restartTarget" :title='tUi("重启项目")' :message="tUi(&quot;确认重启 {0}?&quot;, [restartTarget?.projectName || ''])" tone="warning" :confirm-text='tUi("重启")' @confirm="confirmKeyboardRestart" @cancel="restartTarget = null" />
    <Skeleton v-if="store.loading && !store.projects.length" variant="cards" :rows="4" :label='tUi("服务列表加载中")' class="flex-1" />
    <EmptyState v-else-if="!store.projects.length && !store.error" icon="Boxes" :title='tUi("暂未发现 Compose 项目")' :description='tUi("可重新扫描当前节点，或从应用市场部署第一个应用。")' :action-label='tUi("重新扫描")' @action="refresh" />
    <EmptyState v-else-if="store.projects.length && !visibleProjects.length" icon="Search" :title='tUi("没有匹配当前条件的项目")' :description='tUi("调整搜索关键词或筛选条件后重试")' :action-label='tUi("清除筛选")' class="flex-1" @action="resetFilters" />
    <div v-else class="flex-1 space-y-4">
      <section v-for="group in groupedProjects" :key="group.id" class="service-project-group">
        <header class="service-group-heading"><button class="service-group-toggle" :aria-expanded="groupOpen(group)" @click="toggleGroup(group.id)"><ChevronDown :size="16" :class="{ '-rotate-90': !groupOpen(group) }" /><strong>{{ group.id ? group.name : tUi("未分组") }}</strong><span>{{ tUi("{0} 个项目", [group.projects.length]) }}</span></button><button v-if="group.projects.some(hasAttention)" class="text-status-warn text-xs" @click="filter = 'attention'; groupFilter = group.id || 'ungrouped'">{{ tUi("{0} 项需关注", [group.projects.filter(hasAttention).length]) }}</button></header>
        <div v-if="groupOpen(group)" class="service-group-content space-y-3">
      <ServiceProjectCard
        v-for="project in group.projects" :key="project.id" :project="project"
        :expanded="expandedIds.has(project.id) || !!searchQuery" :selected="selectedIds.includes(project.id)" :focused="route.query.focus === project.id || kbFocusId === project.id"
        :busy="operationLocked" :last-results="updateSettings.lastResults" :action-running="project.id === runningAction.id ? runningAction.action : ''"
        @agent-scope="serviceScopes[project.id] = $event" @toggle-expand="toggleExpanded(project.id)" @toggle-select="toggleSelection(project.id)" @refresh="refresh" @note-saved="project.note = $event" @activity="activityProject = project" @env="envProject = project" @upgrade="upgradeProject = project" @db-dump="dbDumpProject = project" @action="(action) => run(project, action)"
      />
        </div>
      </section>
    </div>
    <ProjectGroupsModal :show="groupsOpen" :projects="store.projects" :selected-ids="selectedIds" :host-id="hosts.activeHostId" @close="groupsOpen = false" @changed="refresh" />
    <StandaloneContainersPanel :host-id="hosts.activeHostId" @refresh="refresh(true)" />
    <OperationOutputDrawer v-if="output.open" :label="tUi(actionLabel(output.action))" :action="output.action" :context-valid="output.hostId === hosts.activeHostId" :name="output.name" :text="output.text" :project-id="output.projectId" :exit-code="output.exitCode" :failure-reason="output.failureReason" :outcome-unknown="output.outcomeUnknown" :running="output.running" :batch-tasks="batchTasks" :batch-progress="batchProgress" :completed-count="completedBatchTasks" :receipt-message="batchReceiptMessage" :querying="jobQuerying || batchSubmitting || sourceSubmitting || receiptClosing" :can-close-receipt="canCloseReceipt" @close-receipt="closeReceiptConfirmation = true" @query="retryJobRead" @close="closeOutput" @diagnose="openDiagnosisForOutput" @inspect="inspectOutputProject" @logs="openOutputTool('logs')" @review="openOutputTool('compose')" />
    <ProjectEnvModal v-if="envProject" :project="envProject" @close="closeEnv" @refresh="refresh" @apply="handleEnvApply" />
    <AIDiagnosisModal v-if="diagnosis" :open="!!diagnosis" :project-id="diagnosis.projectId" :project-name="diagnosis.projectName" :container-id="diagnosis.containerId" :raw-logs="diagnosis.rawLogs" :env-keys="diagnosis.envKeys" :failed-command="diagnosis.failedCommand" :exit-code="diagnosis.exitCode" :env-editable="diagnosis.envEditable" @close="diagnosis = null" />
    <ProjectActivityDrawer v-if="activityProject" :project="activityProject" @close="activityProject = null" @restored="handleRestored" />
    <ProjectUpgradeModal v-if="upgradeProject" :project="upgradeProject" :open="!!upgradeProject" @close="upgradeProject = null" @upgrade="handleUpgrade" />
    <DbDumpModal v-if="dbDumpProject" :project="dbDumpProject" @close="dbDumpProject = null" />
    <CustomComposeProjectModal :show="createComposeOpen" @close="createComposeOpen = false" @created="handleCustomComposeCreated" />
  </div>
</template>

<script setup>
import { useAgentPageContext } from '../composables/useAgentPageContext.js';
import { currentLocale as uiLocale } from '../i18n/index.js';

import { msg as tUi } from '../i18n/index.js';

import { useProjectGroupsStore } from '../stores/project-groups.js';
import ProjectGroupsModal from '../components/services/ProjectGroupsModal.vue';
import { useResourceTree } from '../composables/useResourceTree.js';
import { groupProjects } from '../lib/project-groups.js';
import { needsAttention as hasAttention, isHealthyProject } from '../lib/project-health.js';
import MetricTile from '../components/common/MetricTile.vue';
import { computed, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ShieldCheck, AlertTriangle, Bot, Boxes, ChevronDown, CircleCheckBig, Container, Gauge, Keyboard, Plus, RefreshCw, Search, Star, X } from 'lucide-vue-next';
import { useServicesStore } from '../stores/services.js';
import { useToastStore } from '../stores/toast.js';
import { useKeyboardNavigation } from '../composables/useKeyboardNavigation.js';
import { useWebSocket } from '../composables/useWebSocket.js';
import { useAgentConsole } from '../composables/useAgentConsole.js';
import { usePullRefresh } from '../composables/usePullRefresh.js';
import { api, streamComposeControl, wsUrl } from '../api/client.js';
import ProjectActivityDrawer from '../components/ProjectActivityDrawer.vue';
import ProjectEnvModal from '../components/services/ProjectEnvModal.vue';
import ServiceProjectCard from '../components/services/ServiceProjectCard.vue';
import StandaloneContainersPanel from '../components/services/StandaloneContainersPanel.vue';
import AIDiagnosisModal from '../components/services/AIDiagnosisModal.vue';
import ProjectUpgradeModal from '../components/services/ProjectUpgradeModal.vue';
import DbDumpModal from '../components/services/DbDumpModal.vue';
import BatchOperationsBar from '../components/services/BatchOperationsBar.vue';
import OperationOutputDrawer from '../components/services/OperationOutputDrawer.vue';
import CustomComposeProjectModal from '../components/services/CustomComposeProjectModal.vue';
import EmptyState from '../components/common/EmptyState.vue';
import Skeleton from '../components/common/Skeleton.vue';
import ConfirmDialog from '../components/common/ConfirmDialog.vue';
import { appendOperationOutput, applyOperationFrame, operationSucceeded } from '../lib/operation-feedback.js';
import { useBatchReceipt } from '../composables/useBatchReceipt.js';
import { useSourceDeploymentReceipt } from '../composables/useSourceDeploymentReceipt.js';
import { getAuthEpoch, onAuthEpochChange } from '../lib/auth-context.js';
import { useServiceFilters } from '../composables/useServiceFilters.js';
import { useHostsStore } from '../stores/hosts.js';
import { projectToolLocation } from '../lib/project-navigation.js';
import { ChevronRight, History } from 'lucide-vue-next';

const store = useServicesStore();
const hosts = useHostsStore();
const route = useRoute();
const router = useRouter();
const { openAgent, updateAgentContext } = useAgentConsole();
const serviceScopes = ref({});
const autoRefresh = ref(true); const busy = ref(false); const expandedIds = ref(new Set());
const createComposeOpen = ref(false), groupsOpen = ref(false);
const projectGroups = useProjectGroupsStore();
const { collapsedGroups, toggleGroup } = useResourceTree(computed(() => hosts.activeHostId), 'services');
const { searchQuery, filter, sort, groupFilter, resetFilters } = useServiceFilters();
const filterLabels = { attention: '需要关注', running: '健康运行', stopped: '已停止', managed: '已纳管', unmanaged: '未纳管', favorites: '仅收藏' };
const selectedIds = ref([]); const updateSettings = ref({ lastResults: [] }); const focusedProject = ref('');
const inspection = ref(null); const inspectionLoading = ref(false);
let inspectionGeneration = 0, inspectionController;
const batchTasks = ref([]); const activityProject = ref(null); const envProject = ref(null); const diagnosis = ref(null); const upgradeProject = ref(null); const dbDumpProject = ref(null); const runningAction = ref({ id: '', action: '' }); const kbFocusId = ref(''); const restartTarget = ref(null);
const GP = { healthy: 90, attention: 75, degraded: 55, critical: 0 };
const GRADE_LABELS = { healthy: '健康', attention: '需关注', degraded: '需处理', critical: '严重', incomplete: '信息不完整' };
const inspectionGradeLabel = computed(() => GRADE_LABELS[inspection.value?.latest?.grade] || '状态未知');
// 巡检异常项计数:latest.findings 存在时直接统计,否则退化为 reports[0].counts
const inspectionIssueCounts = computed(() => {
  const latest = inspection.value?.latest;
  if (Array.isArray(latest?.findings)) {
    return latest.findings.reduce((acc, item) => {
      if (item.level === 'critical') acc.critical += 1;
      else if (item.level === 'warning') acc.warning += 1;
      return acc;
    }, { critical: 0, warning: 0 });
  }
  return inspection.value?.reports?.[0]?.counts || { critical: 0, warning: 0 };
});
const inspectionIssueTotal = computed(() => inspectionIssueCounts.value.critical + inspectionIssueCounts.value.warning);
function loadCollapsedState(key) {
  try { const value = localStorage.getItem(key); return value === null || value === '1'; } catch { return true; }
}
const inspectionCollapsed = ref(loadCollapsedState('services.inspectionCollapsed'));
const metricsCollapsed = ref(loadCollapsedState('services.metricsCollapsed'));
watch(inspectionCollapsed, (value) => {
  try { localStorage.setItem('services.inspectionCollapsed', value ? '1' : '0'); } catch {
    // 折叠状态无法持久化时不影响当前页面交互。
  }
});
watch(metricsCollapsed, (value) => {
  try { localStorage.setItem('services.metricsCollapsed', value ? '1' : '0'); } catch {
    // 折叠状态无法持久化时不影响当前页面交互。
  }
});
function toggleInspectionCollapsed() { inspectionCollapsed.value = !inspectionCollapsed.value; }
function toggleMetricsCollapsed() { metricsCollapsed.value = !metricsCollapsed.value; }
const lastUpdated = computed(() => store.lastLoadedAt ? new Date(store.lastLoadedAt).toLocaleTimeString(uiLocale(), { hour12: false }) : '');
const inspectionGradeBadge = computed(() => {
  const grade = inspection.value?.latest?.grade;
  return { healthy: 'text-status-ok', attention: 'text-status-warn', degraded: 'text-status-warn', critical: 'text-status-error' }[grade] || 'text-surface-400';
});
const inspectionTileClass = computed(() => {
  const score = inspection.value?.latest?.score;
  const base = 'border';
  if (score == null) return `${base} border-surface-700 bg-surface-900 text-surface-300`;
  if (score >= GP.healthy) return `${base} border-status-ok/40 bg-status-ok/10 text-status-ok`;
  if (score >= GP.attention) return `${base} border-status-warn/40 bg-status-warn/10 text-status-warn`;
  return `${base} border-status-error/40 bg-status-error/10 text-status-error`;
});
function formatInspectionTime(value) {
  if (!value) return '';
  const time = value.includes('T') ? new Date(value) : new Date(`${value.replace(' ', 'T')}Z`);
  if (Number.isNaN(time.getTime())) return value;
  return `上次巡检 ${time.toLocaleString(uiLocale(), { hour12: false })}`;
}
async function loadInspection() {
  if (!pageActive || inspectionLoading.value) return;
  const generation = ++inspectionGeneration, hostId = hosts.activeHostId, authEpoch = getAuthEpoch();
  const controller = new AbortController();
  inspectionController = controller;
  const ownsRead = () => pageActive && generation === inspectionGeneration
    && hostId === hosts.activeHostId && authEpoch === getAuthEpoch();
  inspectionLoading.value = true;
  try {
    const result = await api.getInspectionOverview(1, { signal: controller.signal });
    if (ownsRead()) inspection.value = result;
  } catch {
    if (ownsRead()) inspection.value = null;
  } finally {
    if (generation === inspectionGeneration) {
      inspectionLoading.value = false;
      inspectionController = null;
    }
  }
}
function stopInspectionRead(clear = false) {
  inspectionGeneration++;
  inspectionController?.abort(); inspectionController = null;
  inspectionLoading.value = false;
  if (clear) inspection.value = null;
}
function askAgentReviewInspection() {
  const latest = inspection.value?.latest;
  updateAgentContext({ page: '服务总览', mode: 'inspection-review', summary: '请分析最近一次 AI 巡检结论' });
  openAgent();
  window.dispatchEvent(new CustomEvent('composeops:agent-prompt', { detail: { prompt: `请分析最近一次 AI 巡检结论并给出处置建议:\n\n${latest ? `节点 ${latest.hostName || '历史报告未记录节点'}（${latest.hostId || '未知'}） · ${latest.createdAt || '时间未知'} · 评分 ${latest.score ?? '未知'}/${GRADE_LABELS[latest.grade] || '状态未知'}:${latest.summary}` : '暂无巡检报告'}` } }));
}
let jobPollTimer; let activeJobId = ''; let jobPollInFlight = false;
let jobPollGeneration = 0, jobReadController = null, batchSubmitGeneration = 0, outputDisplayGeneration = 0;
const jobQuerying = ref(false), jobReadError = ref(''), receiptCloseError = ref('');
const batchReceipt = useBatchReceipt();
const pendingBatch = batchReceipt.pending;
const sourceReceipt = useSourceDeploymentReceipt(), pendingSource = sourceReceipt.pending;
const pendingReceipt = computed(() => pendingBatch.value || pendingSource.value);
const sourceSubmitting = ref(false);
const canCloseReceipt = computed(() => !!pendingSource.value || batchReceipt.canClose.value);
const closeReceiptConfirmation = ref(false), receiptClosing = ref(false);
const operationLocked = computed(() => busy.value || !!pendingReceipt.value);
const batchReceiptMessage = computed(() => receiptClosing.value ? '正在核查并关闭未接收请求；已有任务会保留原状态。' : pendingReceipt.value
  ? (batchSubmitting.value || sourceSubmitting.value ? '正在等待服务器回执，关闭面板不会撤销已提交的请求。' : '尚未确认服务器是否接收请求。请查询原任务并核对项目状态，暂勿重新提交请求。' + (receiptCloseError.value ? ` ${receiptCloseError.value}` : '') + (jobReadError.value ? ` ${jobReadError.value}` : ''))
  : jobReadError.value);
let controlController = null;
const output = reactive({ open: false, text: '', action: '', name: '', projectId: '', hostId: '', exitCode: null, failureReason: '', outcomeUnknown: false, resultConfirmed: false, running: false });
watch(() => output.running, (running) => { if (running) output.hostId = hosts.activeHostId; }, { flush: 'sync' });
const batchConfirmation = reactive({ show: false, action: '', projects: [], hostId: '' });
const batchConfirmationMessage = computed(() => {
  const names = batchConfirmation.projects.map(project => project.projectName).join('、');
  const impact = { up: '新增服务会被创建，配置或镜像变化的容器可能重建。', restart: '服务会短暂中断；重启不会应用配置或新镜像。', stop: '服务将不可访问，容器和数据保留。', pull: '只下载镜像，不更新运行中的容器；之后需应用配置。' }[batchConfirmation.action] || '';
  return `将对 ${batchConfirmation.projects.length} 个项目执行${actionLabel(batchConfirmation.action)}：${names}。${impact}操作按顺序执行。`;
});
const batchSubmitting = ref(false);
const containerCount = computed(() => store.projects.reduce((count, project) => count + project.containers.length, 0));
const managedCount = computed(() => store.projects.filter((project) => project.managed).length);
const runningContainerCount = computed(() => store.projects.reduce((count, project) => count + project.containers.filter((container) => container.state === 'running').length, 0));
const stoppedContainerCount = computed(() => containerCount.value - runningContainerCount.value);
const healthyCount = computed(() => store.projects.filter(isHealthyProject).length);
const attentionCount = computed(() => store.projects.filter(hasAttention).length);
const quickFilters = computed(() => [
  { value: 'all', label: '全部项目', icon: Boxes, count: store.projects.length },
  { value: 'attention', label: '需要关注', icon: AlertTriangle, count: attentionCount.value },
  { value: 'running', label: '健康运行', icon: CircleCheckBig, count: healthyCount.value },
  { value: 'favorites', label: '我的收藏', icon: Star, count: store.projects.filter(project => project.favorite).length },
]);
const healthScore = computed(() => {
  const assessed = store.projects.filter(project => isHealthyProject(project) || hasAttention(project));
  if (!assessed.length) return '—';
  const total = assessed.reduce((count, project) => count + Math.max(1, project.containers.length), 0);
  const penalties = assessed.reduce((sum, project) => {
    if (hasAttention(project)) sum += Math.max(1, project.containers.length) * (project.status === 'stopped' ? 1 : 0.6);
    return sum;
  }, 0);
  return Math.max(0, Math.round((1 - penalties / total) * 100));
});
const healthTone = computed(() => healthScore.value === '—' ? 'text-surface-400' : healthScore.value >= 90 ? 'text-status-ok' : healthScore.value >= 70 ? 'text-status-warn' : 'text-status-error');
const filteredProjects = computed(() => {
  const query = searchQuery.value.trim().toLowerCase();
  const matcher = statusMatchers[filter.value];
  const matches = store.projects.filter((project) => (!groupFilter.value || (groupFilter.value === 'ungrouped' ? !project.groupId : project.groupId === groupFilter.value)) && (!matcher || matcher(project)) && (!query || searchIndex(project).includes(query)));
  return [...matches].sort(sortComparators[sort.value]);
});
const focusedOutsideFilter = computed(() => store.projects.find(project => project.id === route.query.focus && !filteredProjects.value.some(item => item.id === project.id)));
const visibleProjects = computed(() => focusedOutsideFilter.value ? [focusedOutsideFilter.value, ...filteredProjects.value] : filteredProjects.value);
const groupedProjects = computed(() => groupProjects(visibleProjects.value, projectGroups.groups));
function groupOpen(group) { return !!searchQuery.value || group.projects.some(p => p.id === route.query.focus || p.id === kbFocusId.value) || !collapsedGroups.value.has(group.id); }
const visibleManagedProjects = computed(() => visibleProjects.value.filter((project) => project.managed));
const selectedProjects = computed(() => store.projects.filter((project) => selectedIds.value.includes(project.id) && project.managed));
useAgentPageContext(() => {
  const expanded = groupedProjects.value.filter(groupOpen).flatMap(group => group.projects).filter(project => expandedIds.value.has(project.id) || !!searchQuery.value);
  const project = expanded.length === 1 ? expanded[0] : null;
  const selection = project && serviceScopes.value[project.id];
  const service = selection?.hostId === project?.hostId ? selection : {};
  return { serviceName: service?.serviceName || '', containerId: service?.containerId || '', page: 'Compose 服务', hostId: hosts.activeHostId || '', projectId: project?.id || '', projectName: project?.projectName || '', summary: project?.projectName || 'Compose 服务', state: JSON.stringify({ expandedProjects: expanded.map(row => ({ projectId: row.id, projectName: row.projectName })), selectedProjects: selectedIds.value }) };
});
const allVisibleSelected = computed(() => visibleManagedProjects.value.length > 0 && visibleManagedProjects.value.every((project) => selectedIds.value.includes(project.id)));
const someVisibleSelected = computed(() => visibleManagedProjects.value.some(project => selectedIds.value.includes(project.id)));
const hiddenSelectedCount = computed(() => selectedProjects.value.filter(project => !visibleProjects.value.some(visible => visible.id === project.id)).length);
const manualRefreshing = ref(false);
async function manualRefresh() {
  if (manualRefreshing.value) return;
  manualRefreshing.value = true;
  try { await Promise.all([refresh(true), loadInspection()]); } finally { manualRefreshing.value = false; }
}
const completedBatchTasks = computed(() => batchTasks.value.filter((task) => ['success', 'failed'].includes(task.status)).length);
const batchProgress = computed(() => batchTasks.value.length ? Math.round(completedBatchTasks.value / batchTasks.value.length * 100) : 0);

function refresh(force = false) { return store.refresh(force === true); }
async function handleCustomComposeCreated(result) {
  await refresh(true);
  if (result?.projectId) {
    expandedIds.value = new Set([...expandedIds.value, result.projectId]);
  }
}
function searchIndex(project) { return [project.projectName, project.groupName, project.owner, project.workingDir, project.note, ...project.containers.flatMap((container) => [container.name, container.service, container.image])].join(' ').toLowerCase(); }
const statusMatchers = { attention: (p) => hasAttention(p), running: isHealthyProject, managed: (p) => p.managed, unmanaged: (p) => !p.managed, favorites: (p) => p.favorite, stopped: (p) => p.containers.some((c) => c.state !== 'running') };
const sortComparators = { name: (a, b) => a.projectName.localeCompare(b.projectName), owner: (a, b) => a.owner.localeCompare(b.owner) || a.projectName.localeCompare(b.projectName), priority: (a, b) => Number(hasAttention(b)) - Number(hasAttention(a)) || Number(b.favorite) - Number(a.favorite) || Number(b.managed) - Number(a.managed) || a.projectName.localeCompare(b.projectName) };
function toggleSelection(projectId) { selectedIds.value = selectedIds.value.includes(projectId) ? selectedIds.value.filter((id) => id !== projectId) : [...selectedIds.value, projectId]; }
function toggleAllVisible() { const visibleIds = visibleManagedProjects.value.map((project) => project.id); selectedIds.value = allVisibleSelected.value ? selectedIds.value.filter((id) => !visibleIds.includes(id)) : [...new Set([...selectedIds.value, ...visibleIds])]; }
function readExpanded(hostId) {
  try { const ids = JSON.parse(localStorage.getItem(`composeops:expanded-projects:${hostId}`) || '[]'); return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string').slice(0, 1000) : []); }
  catch { return new Set(); }
}
watch(() => hosts.activeHostId, (hostId) => { expandedIds.value = readExpanded(hostId); }, { immediate: true, flush: 'sync' });
watch(expandedIds, ids => { try { localStorage.setItem(`composeops:expanded-projects:${hosts.activeHostId}`, JSON.stringify([...ids].slice(0, 1000))); } catch { /* memory only */ } });
function collapseAll() { expandedIds.value = new Set(); }
function toggleExpanded(projectId) { const next = new Set(expandedIds.value); if (next.has(projectId)) next.delete(projectId); else next.add(projectId); expandedIds.value = next; }
function actionLabel(action) { return ({ up: '启动', restart: '重启', stop: '停止', pull: '拉取', ps: '状态', 'source-deploy': '拉取源码并重建', 'source.deploy': '拉取源码并重建', 'compose.create': '创建 Compose 项目', 'env.apply': '应用环境变量', 'env.save': '保存环境变量' })[action] || action; }
async function run(project, action) {
  if (operationLocked.value || !project.managed || (['pull', 'source-deploy'].includes(action) && !project.editable)) return;
  if (action === 'source-deploy') return runSourceProject(project);
  return runObservedControl(project, action, (onFrame, signal) => streamComposeControl(project.id, action, onFrame, null, null, signal));
}
function stopControlObservation() {
  const controller = controlController;
  controlController = null;
  controller?.abort();
  runningAction.value = { id: '', action: '' };
  busy.value = false; output.running = false;
}
async function runObservedControl(project, action, execute, { successMessage, requireResult = false } = {}) {
  stopJobPolling(); jobReadError.value = '';
  stopControlObservation();
  const controller = new AbortController(), hostId = hosts.activeHostId, authEpoch = getAuthEpoch();
  controlController = controller;
  const current = () => controlController === controller && pageActive && route.name === 'services'
    && hosts.activeHostId === hostId && getAuthEpoch() === authEpoch;
  runningAction.value = { id: project.id, action };
  busy.value = true; batchTasks.value = [];
  Object.assign(output, { open: true, text: '', action, name: project.projectName, projectId: project.id,
    hostId, exitCode: null, failureReason: '', outcomeUnknown: false, resultConfirmed: false, running: true });
  try {
    await execute(frame => { if (current()) applyOperationFrame(output, frame); }, controller.signal);
    if (!current()) return;
    if (successMessage) {
      if (operationSucceeded(output, { requireResult })) useToastStore().success(successMessage);
      else useToastStore().error(output.failureReason || '尚未确认操作成功，请检查操作输出');
    }
    await refresh(true);
  } catch (error) {
    if (current() && error.name !== 'AbortError') {
      output.text = appendOperationOutput(output.text, `\n[请求失败] ${error.message}\n未能完整接收操作结果，请核对服务实际状态。连接中断不代表命令失败或已停止。`);
    }
  } finally {
    if (controlController === controller) {
      controlController = null; runningAction.value = { id: '', action: '' };
      busy.value = false; output.running = false;
    }
  }
}
async function runSourceProject(project) {
  const hostId = hosts.activeHostId;
  let receipt;
  try { receipt = sourceReceipt.begin({ hostId, projectId: project.id, projectName: project.projectName }); }
  catch (error) { useToastStore().error(error.message); return; }
  const generation = ++batchSubmitGeneration, authEpoch = getAuthEpoch();
  const current = () => generation === batchSubmitGeneration && pageActive && route.name === 'services'
    && hosts.activeHostId === hostId && authEpoch === getAuthEpoch();
  stopJobPolling(); jobReadError.value = ''; receiptCloseError.value = '';
  sourceSubmitting.value = true; busy.value = true; batchTasks.value = [];
  Object.assign(output, { open: true, text: '', action: 'source.deploy', name: project.projectName,
    projectId: project.id, hostId, exitCode: null, failureReason: '', outcomeUnknown: false, resultConfirmed: false, running: false });
  try { await router.replace({ query: { ...route.query, job: receipt.id } }); }
  catch {
    sourceReceipt.discardUnsent(receipt.id);
    if (current()) { sourceSubmitting.value = false; busy.value = false; output.failureReason = '任务地址保存失败，本次未提交。'; }
    return;
  }
  if (!current()) { sourceReceipt.discardUnsent(receipt.id); return; }
  const controller = new AbortController(); controlController = controller;
  let rejected = false;
  try {
    await streamComposeControl(project.id, null, frame => {
      if (frame.type === 'job' && frame.data?.jobId === receipt.id) controller.abort();
    }, `/projects/${encodeURIComponent(project.id)}/source-deploy`,
    { confirmed: true, expectedHostId: hostId, requestId: receipt.requestId }, controller.signal);
  } catch (error) {
    if (!current()) return;
    rejected = sourceReceipt.rejected(error, receipt.id);
    if (rejected) {
      output.failureReason = error.message; output.text = '[请求未执行] ' + error.message;
      const query = { ...route.query }; delete query.job; void router.replace({ query });
    }
  } finally {
    if (controlController === controller) controlController = null;
    if (current()) { sourceSubmitting.value = false; busy.value = false; output.running = false; }
  }
  if (current() && !rejected) await pollJob(receipt.id, false);
}

async function handleEnvApply({ project }) {
  if (operationLocked.value) return;
  envProject.value = null;
  return runObservedControl(project, 'env.apply', (onFrame, signal) =>
    streamComposeControl(project.id, null, onFrame, `/projects/${project.id}/env/apply`, { restart: true }, signal),
  { successMessage: '环境变量应用命令已完成，请确认容器状态' });
}
async function handleUpgrade({ project, services }) {
  if (operationLocked.value) return;
  upgradeProject.value = null;
  return runObservedControl(project, 'images.upgrade', (onFrame, signal) => api.streamUpgrade(project.id, services, onFrame, signal),
    { successMessage: '镜像升级并通过健康检查', requireResult: true });
}
function openDiagnosisForOutput() {
  if (output.hostId !== hosts.activeHostId) return;
  const project = store.projects.find((p) => p.id === output.projectId);
  if (!project) return;
  diagnosis.value = {
    projectId: project.id,
    projectName: project.projectName,
    containerId: '',
    rawLogs: output.text.slice(-50000),
    envKeys: [],
    failedCommand: output.action ? `docker compose ${output.action}` : 'docker compose up -d --force-recreate',
    exitCode: output.exitCode,
    envEditable: !!project.editable,
  };
}
function inspectOutputProject() {
  if (output.hostId !== hosts.activeHostId) return;
  const projectId = String(output.projectId || '');
  if (!projectId) return;
  output.open = false;
  focusedProject.value = '';
  const query = { ...route.query, focus: projectId };
  delete query.job;
  router.replace({ path: '/services', query });
}
function openOutputTool(name) {
  if (output.hostId !== hosts.activeHostId) return;
  const project = store.projects.find(item => item.id === output.projectId);
  if (!project || (name === 'compose' && !project.editable)) return;
  const container = project.containers.find(item => item.state !== 'running' || item.health === 'unhealthy');
  output.open = false;
  router.push(projectToolLocation(name, project, container?.id, { from: 'services', returnTo: route.fullPath }));
}
async function runBatch(action) {
  const projects = selectedProjects.value;
  if (operationLocked.value || !projects.length || (action === 'pull' && projects.some(project => !project.editable))) return;
  batchConfirmation.hostId = hosts.activeHostId;
  batchConfirmation.action = action;
  batchConfirmation.projects = [...projects];
  batchConfirmation.show = true;
}
async function confirmBatch() {
  if (batchSubmitting.value || operationLocked.value) return;
  const { action, projects, hostId } = batchConfirmation;
  if (!projects.length || !action) return;
  if (hostId !== hosts.activeHostId) { batchConfirmation.show = false; useToastStore().error('节点已切换，请重新选择项目。'); return; }
  let receipt;
  try { receipt = batchReceipt.begin({ action, projectIds: projects.map(project => project.id), hostId }); }
  catch (error) { useToastStore().error(error.message); return; }
  const generation = ++batchSubmitGeneration, authEpoch = getAuthEpoch();
  const current = () => generation === batchSubmitGeneration && pageActive && route.name === 'services'
    && hosts.activeHostId === hostId && authEpoch === getAuthEpoch();
  stopJobPolling(); jobReadError.value = ''; receiptCloseError.value = '';
  batchConfirmation.show = false;
  batchSubmitting.value = true;
  busy.value = true; output.open = true; output.text = ''; output.action = action; output.name = String(projects.length) + ' 个项目';
  output.projectId = ''; output.hostId = hostId; output.exitCode = null; output.failureReason = ''; output.outcomeUnknown = false; output.resultConfirmed = false; output.running = false; batchTasks.value = [];
  // Save the fixed task URL before POST. Reload and navigation can only query it.
  try { await router.replace({ query: { ...route.query, job: receipt.id } }); }
  catch (error) {
    batchReceipt.discardUnsent(receipt.id);
    if (current()) { batchSubmitting.value = false; busy.value = false; output.failureReason = '任务地址保存失败，本次未提交。'; }
    return;
  }
  if (!current()) { batchReceipt.discardUnsent(receipt.id); return; }
  try {
    const job = await api.createProjectBatchJob(projects.map(project => project.id), action, { requestId: receipt.requestId, expectedHostId: hostId });
    if (!current()) return;
    if (job.id !== receipt.id) throw new Error('返回的任务标识与原请求不一致，请核对后台记录。');
    batchReceipt.received(job);
    batchSubmitting.value = false;
    activeJobId = job.id;
    applyJob(job, false);
    if (busy.value) jobPollTimer = setTimeout(() => void pollJob(job.id, false), 900);
  } catch (error) {
    if (!current()) return;
    busy.value = false; output.running = false;
    if (batchReceipt.rejected(error, receipt.id)) {
      output.failureReason = error.message;
      output.text = '[请求未执行] ' + error.message;
      const query = { ...route.query }; delete query.job;
      void router.replace({ query });
    } else {
      output.text = '[尚未确认接收状态] 请保留任务标识并查询原任务。';
      batchSubmitting.value = false;
      await pollJob(receipt.id, false);
    }
  } finally {
    if (current()) batchSubmitting.value = false;
  }
}
async function closeBatchReceipt() {
  const receipt = pendingReceipt.value;
  if (!receipt || !canCloseReceipt.value || batchSubmitting.value || sourceSubmitting.value || receiptClosing.value) return;
  const generation = ++batchSubmitGeneration, authEpoch = getAuthEpoch();
  const current = () => generation === batchSubmitGeneration && pageActive && route.name === 'services' && authEpoch === getAuthEpoch();
  receiptClosing.value = true; closeReceiptConfirmation.value = false;
  stopJobPolling(); jobReadError.value = ''; receiptCloseError.value = '';
  output.open = true; output.action = receipt.action; output.name = receipt.projectName || `${receipt.count} 个项目`;
  try {
    const job = receipt.action === 'source.deploy'
      ? await api.closeSourceDeploymentReceipt(receipt.projectId, { requestId: receipt.requestId, expectedHostId: receipt.hostId, confirmed: true })
      : await api.closeBatchReceipt({ requestId: receipt.requestId, projectIds: receipt.projectIds, action: receipt.action, expectedHostId: receipt.hostId, confirmed: true });
    if (!current()) return;
    if (job.id !== receipt.id) throw new Error('返回的任务标识不一致，请核对后台记录。');
    batchReceipt.received(job); sourceReceipt.received(job); activeJobId = job.id;
    applyJob(job, false);
    if (busy.value) jobPollTimer = setTimeout(() => void pollJob(job.id, false), 900);
  } catch (error) {
    if (current()) {
      receiptCloseError.value = `关闭请求未得到确认：${error.message} 请继续查询原任务。`;
      receiptClosing.value = false;
      await pollJob(receipt.id, false);
    }
  } finally { if (current()) receiptClosing.value = false; }
}
function applyJob(job, open = true) {
  if (open) output.open = true; output.action = job.action; output.name = job.context?.projectName || `${job.total} 个项目`;
  output.projectId = job.type === 'project.deploy' ? job.context?.projectId || '' : '';
  output.outcomeUnknown = job.result?.outcomeUnknown === true;
  output.failureReason = job.result?.ok === false ? job.result.message || job.persistenceWarning || '' : job.persistenceWarning || '';
  const commandExit = job.type === 'project.deploy' ? job.items[0]?.exitCode : undefined;
  output.exitCode = ['queued', 'running'].includes(job.status) || job.result?.outcomeUnknown || commandExit === null ? null
    : Number.isInteger(commandExit) ? commandExit : job.status === 'success' ? 0 : 1;
  batchTasks.value = job.items.map((item) => ({ id: item.id, name: item.projectName, status: job.result?.notExecutedProjectIds?.includes(item.projectId) ? 'skipped' : item.status }));
  output.text = job.items.map((item) => `\n\n===== ${item.projectName} =====\n${item.output || ''}`).join('');
  busy.value = ['queued', 'running'].includes(job.status);
  output.running = busy.value; output.hostId = job.context?.hostId || '';
  if (!busy.value) { selectedIds.value = []; refresh(true); }
}
function stopJobPolling() {
  jobPollGeneration++; activeJobId = ''; jobPollInFlight = false; jobQuerying.value = false;
  clearTimeout(jobPollTimer); jobReadController?.abort(); jobReadController = null;
}
function closeOutput() { outputDisplayGeneration++; output.open = false; }
async function pollJob(jobId, open = true) {
  if (!pageActive || route.name !== 'services' || batchSubmitting.value || sourceSubmitting.value || receiptClosing.value) return;
  if (jobPollInFlight && activeJobId === jobId) return;
  if (activeJobId !== jobId) stopJobPolling();
  clearTimeout(jobPollTimer);
  activeJobId = jobId; jobPollInFlight = true; jobQuerying.value = true;
  const generation = jobPollGeneration, authEpoch = getAuthEpoch(), displayGeneration = outputDisplayGeneration;
  const controller = new AbortController(); jobReadController = controller;
  const current = () => pageActive && route.name === 'services' && activeJobId === jobId
    && generation === jobPollGeneration && authEpoch === getAuthEpoch();
  try {
    const job = await api.getJob(jobId, { signal: controller.signal });
    if (!current()) return;
    if (job.id !== jobId) throw new Error('返回的任务标识不一致，请核对后台记录。');
    batchReceipt.received(job); sourceReceipt.received(job); jobReadError.value = ''; receiptCloseError.value = '';
    applyJob(job, open && displayGeneration === outputDisplayGeneration);
  } catch (error) {
    if (!current() || controller.signal.aborted) return;
    jobReadError.value = error.status === 404 ? '暂未查到任务记录；这不能证明原请求未被接收。' : `任务状态读取失败：${error.message}`;
    if (pendingReceipt.value?.id === jobId) {
      const receipt = pendingReceipt.value;
      output.action = receipt.action; output.name = receipt.projectName || `${receipt.count} 个项目`;
      output.projectId = receipt.projectId || '';
      output.hostId = receipt.hostId; output.running = false; busy.value = false;
    }
    if (open && displayGeneration === outputDisplayGeneration) output.open = true;
  } finally {
    if (current()) { jobPollInFlight = false; jobQuerying.value = false; jobReadController = null; }
  }
  // An unavailable receipt is retried explicitly. Do not turn a 404 or timeout
  // into another POST, nor repeatedly poll a broken connection in the background.
  if (busy.value && current() && !jobReadError.value) jobPollTimer = setTimeout(() => void pollJob(jobId, false), 900);
}
function retryJobRead() {
  const id = pendingReceipt.value?.id || activeJobId || route.query.job;
  if (id) void pollJob(String(id));
}
function resumeJobRead() {
  const id = pendingReceipt.value?.id || route.query.job;
  if (id) void pollJob(String(id));
}
const focusNotice = ref('');
async function focusProject() {
  const projectId = String(route.query.focus || '');
  const containerId = String(route.query.containerId || '');
  const service = String(route.query.service || '');
  const key = `${hosts.activeHostId}:${projectId}:${service}:${containerId}`;
  if (!projectId || focusedProject.value === key || store.loading || route.name !== 'services') return;
  const project = store.projects.find(item => item.id === projectId);
  if (!project) { focusNotice.value = '目标项目已移除或不属于当前节点，请返回来源页面核对。'; return; }
  focusNotice.value = containerId && !project.containers.some(c => c.id === containerId)
    ? '目标容器已移除或重建，已定位原项目；请核对当前服务。'
    : service && !project.containers.some(c => c.service === service) ? '目标服务已不在当前项目中，已定位原项目。' : '';
  focusedProject.value = key;
  if (!expandedIds.value.has(projectId)) toggleExpanded(projectId);
  await nextTick();
  if (route.name !== 'services' || route.query.focus !== projectId) return;
  const card = document.getElementById(`project-${projectId}`);
  const target = [...(card?.querySelectorAll('[data-container-id]') || [])].find(el => el.dataset.containerId === containerId)
    || [...(card?.querySelectorAll('[data-service-name]') || [])].find(el => el.dataset.serviceName === service) || card;
  target?.scrollIntoView?.({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
}

function closeEnv() {
  envProject.value = null;
  if (route.query.env) {
    const next = { ...route.query };
    delete next.env;
    router.replace({ query: next });
  }
}
async function openEnvFromQuery() {
  const projectId = String(route.query.env || '');
  if (!projectId || envProject.value?.id === projectId) return;
  const project = store.projects.find((p) => p.id === projectId);
  if (!project) return;
  envProject.value = project;
}
watch(() => route.query.env, openEnvFromQuery);
let pendingUpgradeLink = null;
watch([() => route.query.upgrade, () => store.projects], async ([id]) => {
  if (route.name !== 'services' || !id) return;
  const project = store.projects.find(item => item.id === id);
  if (!project || pendingUpgradeLink?.sourcePath === route.fullPath) return;
  const request = { sourcePath: route.fullPath, hostId: hosts.activeHostId, authEpoch: getAuthEpoch() };
  pendingUpgradeLink = request;
  const query = { ...route.query }; delete query.upgrade;
  const destination = { path: route.path, query, hash: route.hash };
  const targetPath = router.resolve(destination).fullPath;
  try {
    if (await router.replace(destination)) return;
    // Consume the link before mounting: modal route cleanup would otherwise
    // close the just-opened upgrade dialog on this query-only navigation.
    await nextTick();
    if (pendingUpgradeLink !== request || !pageActive || route.fullPath !== targetPath
      || hosts.activeHostId !== request.hostId || getAuthEpoch() !== request.authEpoch) return;
    upgradeProject.value = store.projects.find(item => item.id === id) || null;
  } finally { if (pendingUpgradeLink === request) pendingUpgradeLink = null; }
}, { immediate: true });

// WebSocket 实例只在 setup 顶层创建一次;autoRefresh 切换仅负责连接/断开。
const containerSocket = useWebSocket(
  () => wsUrl('/ws/containers'),
  {
    onMessage: (event) => {
      store.wsConnected = true;
      try { store.handleContainerEvent?.(JSON.parse(event.data)); } catch {
        // 忽略异常容器事件,后续事件仍会触发刷新。
      }
    },
    onOpen: ({ resumed }) => {
      store.wsConnected = true;
      store.stopAutoRefresh(); // WS 连上后立即停掉降级轮询
      if (!resumed) void store.refresh(false);
    },
    onClose: () => {
      store.wsConnected = false;
    },
  }
);

function startRealtime() {
  if (pageActive && autoRefresh.value) store.startWebSocket(containerSocket);
}
function stopRealtime() {
  store.stopAutoRefresh();
  store.stopWebSocket();
}
watch(autoRefresh, (value) => {
  if (!value) {
    stopRealtime();
    return;
  }
  startRealtime();
});
watch([() => route.name, () => route.query.focus, () => route.query.service, () => route.query.containerId, () => store.loading, () => store.projects], () => {
  if (route.name === 'services') {
    if (!route.query.focus) { focusedProject.value = ''; focusNotice.value = ''; }
    void focusProject();
  }
}, { deep: true });
usePullRefresh(manualRefresh, { keepAlive: true });
onMounted(async () => {
  const activationToken = pageActivationToken;
  void loadInspection();
  // 首次进入先拉项目列表,不依赖 WS 是否成功建立;
  // 后续 WS 打开成功会做一次非重连刷新,失败则降级轮询。
  await Promise.all([store.refresh(false), projectGroups.load()]);
  if (!pageActive || activationToken !== pageActivationToken) return;
  // 更新策略只是辅助信息,读取失败不能让整个服务页进入全局异常态。
  try { updateSettings.value = await api.getUpdateSettings(); }
  catch (error) { console.warn('[ServicesView] 更新策略读取失败,保留默认设置:', error?.message || error); }

  if (!pageActive || activationToken !== pageActivationToken) return;

  startRealtime();

  resumeJobRead();
  void openEnvFromQuery();
});
watch(() => route.query.job, (job) => {
  if (!pageActive || route.name !== 'services' || batchSubmitting.value || sourceSubmitting.value || receiptClosing.value) return;
  if (job) void pollJob(String(job)); else stopJobPolling();
});
watch(kbFocusId, (id) => {
  if (route.name !== 'services' || !id) return;
  nextTick(() => { document.getElementById(`project-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
});
useKeyboardNavigation({
  enabled: computed(() => route.name === 'services' && !envProject.value && !dbDumpProject.value && !upgradeProject.value && !activityProject.value && !diagnosis.value && !groupsOpen.value && !createComposeOpen.value),
  onCheatSheet: () => { window.dispatchEvent(new CustomEvent('composeops:open-cheatsheet')); },
  getProjectIds: () => visibleProjects.value.map((project) => project.id),
  onMove: (id) => { kbFocusId.value = id; },
  onAction: (action) => handleKbAction(action),
});
function openCheatSheet() { window.dispatchEvent(new CustomEvent('composeops:open-cheatsheet')); }
async function handleKbAction(action) {
  const project = store.projects.find((p) => p.id === kbFocusId.value);
  if (!project) return;
  if (action === 'expand') { toggleExpanded(project.id); return; }
  if (!project.managed) return;
  if (action === 'l') { router.push({ path: '/logs', query: { projectId: project.id, from: 'services', returnTo: route.fullPath } }); return; }
  if (action === 'e' && project.editable) { envProject.value = project; return; }
  if (action === 'c' && project.editable) { router.push({ path: '/compose', query: { projectId: project.id, from: 'services', returnTo: route.fullPath } }); return; }
  if (action === 'r') {
    restartTarget.value = project;
    return;
  }
  if (action === 'w') {
    try {
      const data = await api.getProjectWebUi(project.id);
      const url = data?.links?.[0]?.ports?.[0]?.url;
      if (url) window.open(url, '_blank', 'noopener');
      else useToastStore().info('该项目没有可直达的 WebUI 端口');
    } catch { useToastStore().error('WebUI 检测失败'); }
  }
}
function confirmKeyboardRestart() {
  const project = restartTarget.value;
  restartTarget.value = null;
  if (project) void run(project, 'restart');
}
function handleRestored(result) {
  if (!result?.projectId || result.projectId !== activityProject.value?.id) return;
  if (!expandedIds.value.has(result.projectId)) toggleExpanded(result.projectId);
  void refresh(true);
}
function pausePage() {
  stopInspectionRead();
  batchSubmitGeneration++; batchSubmitting.value = false; sourceSubmitting.value = false; receiptClosing.value = false; closeReceiptConfirmation.value = false; batchConfirmation.show = false;
  output.open = false;
  stopJobPolling();
  stopControlObservation();
  stopRealtime();
}
watch(() => hosts.activeHostId, () => {
  stopInspectionRead(true);
  if (pageActive) void loadInspection();
  batchSubmitGeneration++; batchSubmitting.value = false; sourceSubmitting.value = false; receiptClosing.value = false; closeReceiptConfirmation.value = false; batchConfirmation.show = false;
  stopControlObservation(); stopJobPolling(); output.open = false; selectedIds.value = [];
}, { flush: 'sync' });
const stopAuthListener = onAuthEpochChange((_epoch, { identityChanged }) => {
  stopInspectionRead(true);
  if (!identityChanged && pageActive) void loadInspection();
  batchSubmitGeneration++; batchSubmitting.value = false; sourceSubmitting.value = false; receiptClosing.value = false;
  closeReceiptConfirmation.value = false; batchConfirmation.show = false; stopControlObservation(); stopJobPolling(); output.open = false;
  // A new login remounts this page. Do not let the old account's URL recreate
  // its query drawer after the in-memory and session-storage receipts are gone.
  if (identityChanged && route.name === 'services' && route.query.job) {
    const query = { ...route.query }; delete query.job;
    void router.replace({ query });
  }
});
onUnmounted(stopAuthListener);
let activatedBefore = false;
let pageActive = true;
let pageActivationToken = 0;
onActivated(async () => {
  if (!activatedBefore) { activatedBefore = true; return; }
  pageActive = true;
  const activationToken = ++pageActivationToken;
  void loadInspection();
  await store.refresh(false);
  if (!pageActive || activationToken !== pageActivationToken) return;
  startRealtime();
  resumeJobRead();
});
onDeactivated(() => { pageActive = false; pageActivationToken += 1; pausePage(); });
onUnmounted(() => { pageActive = false; pageActivationToken += 1; pausePage(); });
</script>

<style scoped>
.batch-receipt-notice { display: block; font-size: 12px; }
.batch-receipt-notice p { margin: 6px 0; line-height: 1.7; }
.batch-receipt-notice code { display: block; overflow-wrap: anywhere; font-size: 11px; }
.service-group-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;background:var(--panel-surface);border:1px solid var(--line-subtle);border-radius:8px;margin-bottom:10px;flex-wrap:wrap}.service-group-toggle{display:flex;align-items:center;gap:8px;text-align:left;min-width:0}.service-group-toggle strong{overflow-wrap:anywhere}.service-group-toggle span{font-size:12px;color:var(--text-soft)}.service-group-content{margin-left:20px;padding-left:12px;border-left:1px solid var(--line-subtle)}
@media(max-width:600px){.service-group-content{margin-left:8px;padding-left:8px}}

.compose-create-button { background: color-mix(in srgb,var(--color-link) 10%,var(--panel-surface)); border-color: color-mix(in srgb,var(--color-link) 35%,var(--line-subtle)); color: var(--color-link); box-shadow: none; }
.compose-create-button:hover { background: color-mix(in srgb,var(--color-link) 16%,var(--panel-surface)); }
.service-refresh-toolbar { display:flex; align-items:center; justify-content:flex-end; gap:12px; padding-bottom:8px; border-bottom:1px solid var(--line-subtle); flex-wrap:wrap; }
@media(max-width:600px) { .compose-create-button { min-height:44px; }.service-refresh-toolbar { gap:8px; } }

.operation-receipt { display: flex; gap: 12px; align-items: center; text-align: left; padding: 13px 16px; border: 1px solid var(--line-subtle); border-radius: 10px; background: var(--panel-surface); transition: border-color 150ms, background-color 150ms; }
.operation-receipt:hover { border-color: var(--line-hover); background: var(--panel-raised); }.operation-receipt > svg { flex-shrink: 0; color: var(--color-link); }.operation-receipt strong { display: block; font-size: 12px; font-weight: 500; }.operation-receipt small { display: block; margin-top: 4px; font-size: 11px; color: var(--color-surface-400); }.receipt-open { margin-left: auto; display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--color-link); white-space: nowrap; }
.operation-receipt[data-state="failed"] { border-color: rgba(253,164,175,.25); }
@media (prefers-reduced-motion: reduce) { .operation-receipt { transition: none; } }
.service-overview-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; color: var(--color-surface-400); font-size: 12px; }
.service-live-count { display: inline-flex; align-items: center; gap: 7px; }
.service-overview-strip button { display: inline-flex; align-items: center; gap: 7px; min-height: 32px; border-radius: 6px; padding: 4px 7px; }
.service-overview-strip button:hover, .service-overview-strip button[aria-expanded="true"] { background: var(--panel-raised); color: var(--color-surface-100); }

.service-filter-views { display: flex; flex-wrap: wrap; gap: 4px; padding-bottom: 10px; border-bottom: 1px solid var(--line-subtle); }
.service-filter-views button { display: inline-flex; align-items: center; gap: 7px; min-height: 36px; padding: 7px 12px; border: 1px solid transparent; border-radius: 8px; color: var(--color-surface-400); font-size: 12px; transition: background-color 140ms, color 140ms; }
.service-filter-views button:hover { background: var(--panel-raised); color: var(--color-surface-100); }
.service-filter-views button[aria-pressed="true"] { background: var(--panel-raised); border-color: var(--line-subtle); color: var(--color-surface-100); }
.service-filter-views button span { min-width: 18px; text-align: center; padding: 0 4px; border-radius: 4px; background: rgba(154, 171, 194, .1); font-size: 10px; font-variant-numeric: tabular-nums; }
.service-select-all { display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; font-size: 12px; color: var(--color-surface-400); min-height: 36px; }
.service-select-all input { width: 16px; height: 16px; accent-color: var(--color-accent); }
.service-toolbar { flex-wrap: wrap; margin-top: -10px; border: 0; padding: 0; background: transparent; box-shadow: none; }
.service-toolbar .search-field { flex: 1 1 18rem; min-width: min(100%, 16rem); }
@media (min-width: 640px) and (max-width: 1023px) {
  .service-toolbar .search-field { flex-basis: 100%; }
  .service-toolbar > .input { flex: 1 1 10rem; }
}
@media (max-width: 639px) {
  .service-overview-strip { flex-wrap: nowrap; gap: 8px; overflow-x: auto; scrollbar-width: thin; }
  .service-overview-strip > * { flex-shrink: 0; white-space: nowrap; }
  .service-page-actions { justify-content: space-between; width: 100%; }
  .service-page-actions > span { display: none; }
  .service-filter-views { flex-wrap: nowrap; overflow-x: auto; padding-bottom: 8px; scrollbar-width: thin; }
  .service-filter-views button { flex-shrink: 0; white-space: nowrap; }
  .service-filter-views button { justify-content: flex-start; min-height: 40px; padding-inline: 10px; }
  .service-filter-views button span { margin-left: auto; }
  .service-toolbar { margin-top: -5px; }
  .service-toolbar { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .service-toolbar .search-field { grid-column: 1 / -1; width: auto; }
  .service-toolbar > .input { width: 100%; min-width: 0; }
  .service-toolbar > .toggle-label { width: auto; }
  .service-toolbar > [role="status"] { margin-left: 0; text-align: right; }
}
.service-filter-views { scroll-padding-inline: 10px; }
@media (prefers-reduced-motion: reduce) { .service-filter-views button { transition: none; } }
</style>

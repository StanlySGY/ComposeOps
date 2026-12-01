<template>
  <div class="page-shell" :aria-busy="loading || running">
    <div class="page-header">
      <div>
        <h1 class="page-title">{{ tUi("AI 巡检中心") }}</h1>
        <p class="page-subtitle">{{ tUi("只读巡检容器状态、磁盘、内存、备份时效与项目纳管,输出结论与建议,不执行任何变更") }}</p>
      </div>
      <div class="page-actions">
        <button class="btn-secondary" :disabled="loading" @click="load">
          <RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading || running }" />{{ tUi("刷新") }} </button>
        <button v-if="latest" class="btn-secondary" :title='tUi("让 Agent 根据本次巡检结论给出处置建议")' @click="askAgent">
          <Bot class="w-4 h-4" />{{ tUi("交给 Agent") }} </button>
        <button class="btn-primary" :disabled="running" @click="runNow">
          <Play class="w-4 h-4" :class="{ 'animate-pulse': running }" />{{ tUi("立即巡检") }} </button>
      </div>
    </div>

    <p class="scope-callout mb-3">{{ tUi("当前巡检节点：{0} · 报告与容量预测保留实际采集范围", [overview?.currentTarget?.hostName || tUi("当前工作节点")]) }}</p>
    <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}</p>
    <p v-if="loading" class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ tUi("正在加载巡检数据") }}</p>
    <p v-else-if="running" class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ tUi("正在执行只读巡检") }}</p>

    <!-- 概览卡片 -->
    <div v-if="latest" class="card p-4 sm:p-5">
      <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div class="flex items-center gap-4">
          <span class="grid h-14 w-14 shrink-0 place-items-center rounded-2xl border font-mono text-xl font-semibold" :class="tileClass(latest.score)">
            {{ latest.score ?? '—' }}
          </span>
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-base font-semibold text-surface-100">{{ tUi("最近巡检:{0}", [tUi(gradeLabel(latest.grade))]) }}</h2>
              <span class="count-badge" :class="gradeBadgeClass(latest.grade)">{{ latest.grade === 'healthy' ? tUi("无需处理") : GRADE_LABELS[latest.grade] }}</span>
            </div>
            <p class="mt-1 text-sm text-surface-300">{{ latest.summary }}</p>
            <p class="mt-1 text-xs text-muted">
              {{ tUi("{0} · {1} · {2} · 耗时 {3}", [latest.hostName || tUi("历史报告未记录节点"), formatTime(latest.createdAt), tUi(sourceLabel(latest.source)), latest.durationMs != null ? `${latest.durationMs}ms` : '—']) }}
            </p>
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-4 text-xs text-muted">
          <span class="flex items-center gap-1.5"><i class="status-dot bg-status-error"></i>{{ tUi("{0} 严重", [latest.counts?.critical || 0]) }}</span>
          <span class="flex items-center gap-1.5"><i class="status-dot bg-status-warn"></i>{{ tUi("{0} 关注", [latest.counts?.warning || 0]) }}</span>
          <span class="flex items-center gap-1.5"><i class="status-dot bg-surface-500"></i>{{ tUi("{0} 提示", [latest.counts?.info || 0]) }}</span>
          <button class="icon-btn" :title='tUi("查看完整报告")' :aria-label='tUi("查看完整报告")' @click="openDetail(latest.id)"><FileText class="h-4 w-4" /></button>
        </div>
      </div>

      <!-- 容量预测 -->
      <div v-if="latest.predictions?.length" class="mt-4 border-t border-surface-800 pt-4">
        <div class="mb-2 flex items-center gap-2"><span class="section-eyebrow">{{ tUi("容量预测") }}</span></div>
        <div class="grid gap-2 sm:grid-cols-2">
          <div v-for="prediction in latest.predictions" :key="prediction.metric" class="panel-card flex items-start gap-3">
            <component :is="prediction.status === 'unknown' ? Hourglass : prediction.status === 'warning' ? TriangleAlert : CheckCircle2" class="mt-0.5 h-4 w-4 shrink-0" :class="prediction.status === 'warning' ? 'text-status-warn' : prediction.status === 'unknown' ? 'text-surface-400' : 'text-status-ok'" />
            <div class="min-w-0">
              <p class="text-sm text-surface-200">{{ predictionTitle(prediction) }}</p>
              <p class="mt-0.5 text-xs leading-5 text-muted">{{ prediction.detail }}</p>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 自动巡检配置 -->
    <div class="panel-card flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <span class="section-eyebrow">{{ tUi("自动巡检") }}</span>
          <span class="count-badge" :class="schedule.enabled ? 'text-status-ok' : 'text-surface-400'">{{ schedule.enabled ? tUi("已启用") : tUi("已停用") }}</span>
        </div>
        <p class="mt-1 text-xs text-muted"> {{ tUi("按间隔自动执行只读巡检并留存报告;默认关闭,开启后每天最多执行一次。") }} <span v-if="schedule.target">{{ tUi("固定节点：{0}。", [schedule.target.hostName]) }}</span>
          <span v-if="schedule.targetError" class="text-status-warn">{{ schedule.targetError }}</span>
          <template v-if="schedule.lastRunAt">{{ tUi("上次执行:{0}", [formatTime(schedule.lastRunAt)]) }}</template>
        </p>
      </div>
      <div class="flex shrink-0 flex-wrap items-center gap-3">
<select v-if="overview?.targets?.length" v-model="scheduleTargetId" class="input w-40 input-sm" :aria-label='tUi("自动巡检节点")' :disabled="scheduleSaving" @change="saveScheduleTarget"><option v-for="target in overview.targets" :key="target.hostId" :value="target.hostId">{{ target.hostName }}</option></select>
        <select v-model="intervalHours" class="input w-40 input-sm" :disabled="!schedule.enabled || scheduleSaving" :aria-label='tUi("自动巡检间隔")' :title='tUi("自动巡检间隔")' @change="saveScheduleTarget">
          <option v-for="option in intervalOptions" :key="option.value" :value="option.value">{{ tUi(option.label) }}</option>
        </select>
        <label class="toggle-label"><input type="checkbox" :checked="schedule.enabled" :disabled="scheduleSaving" @change="toggleSchedule" /><span>{{ schedule.enabled ? tUi("关闭自动巡检") : tUi("开启自动巡检") }}</span></label>
      </div>
    </div>

    <!-- 报告列表 -->
    <div>
      <div class="mb-2 flex items-center justify-between">
        <h2 class="section-title">{{ tUi("报告历史") }}</h2>
        <button v-if="reports.length" class="btn-ghost btn-sm" @click="pruneReports"><Trash2 class="h-3.5 w-3.5" />{{ tUi("清理 180 天前") }}</button>
      </div>
      <div v-if="reports.length" class="table-wrap">
        <table class="data-table inspection-report-table">
          <thead>
            <tr>
              <th>{{ tUi("时间") }}</th>
              <th>{{ tUi("节点 / 来源") }}</th>
              <th>{{ tUi("评分") }}</th>
              <th>{{ tUi("结论") }}</th>
              <th>{{ tUi("明细") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="report in reports" :key="report.id" class="cursor-pointer" @click="openDetail(report.id)">
              <td :data-label='tUi("时间")' class="whitespace-nowrap">
                <button type="button" class="text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" :aria-label="tUi(&quot;查看巡检报告：{0}，来源：{1}&quot;, [formatTime(report.createdAt), tUi(sourceLabel(report.source))])" @click.stop="openDetail(report.id)">
                  {{ formatTime(report.createdAt) }}
                </button>
              </td>
              <td :data-label='tUi("节点 / 来源")'><p class="text-xs mb-1">{{ report.hostName || tUi("历史报告未记录节点") }}</p><span class="count-badge">{{ tUi(sourceLabel(report.source)) }}</span></td>
              <td :data-label='tUi("评分")'>
                <span class="inline-flex items-center gap-1.5">
                  <span class="font-mono font-semibold" :class="scoreTextClass(report.score)">{{ report.score ?? '—' }}</span>
                  <span class="text-xs" :class="gradeBadgeClass(report.grade)">{{ GRADE_LABELS[report.grade] }}</span>
                </span>
              </td>
              <td :data-label='tUi("结论")' class="max-w-[380px] truncate text-surface-400">{{ report.summary }}</td>
              <td :data-label='tUi("明细")' class="whitespace-nowrap">
                <span class="text-status-error">{{ tUi("{0} 严重", [report.counts?.critical || 0]) }}</span>
                <span class="mx-0.5 text-surface-400">/</span>
                <span class="text-status-warn">{{ tUi("{0} 关注", [report.counts?.warning || 0]) }}</span>
                <span class="mx-0.5 text-surface-400">/</span>
                <span class="text-surface-400">{{ tUi("{0} 提示", [report.counts?.info || 0]) }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <EmptyState v-else-if="!loading" :action-disabled="running" compact :title='tUi("还没有巡检报告")' :description='tUi("检查项目健康、资源与备份情况，生成可处理的建议。")' :action-label='tUi("现在巡检一次")' @action="runNow" />
    </div>

    <!-- 报告明细抽屉 -->
    <BaseModal :show="!!detail" :title="detail ? tUi(&quot;{0} · {1} · 评分 {2} / {3}&quot;, [formatTime(detail.report?.createdAt || detail.createdAt), tUi(sourceLabel(detail.report?.source || detail.source)), detailScore() ?? '—', tUi(detailGradeLabel())]) : ''" size-class="max-h-[88vh] max-w-3xl flex flex-col" body-class="min-h-0 flex-1 overflow-y-auto p-4" @close="closeDetail">
      <template #header-actions>
        <button class="btn-secondary btn-sm" :disabled="detailLoading" @click="askAgentForReport">{{ tUi("交给 Agent") }}</button>
      </template>
      <p v-if="detailLoading" class="text-sm text-muted" role="status" aria-live="polite" aria-atomic="true">{{ tUi("正在加载巡检报告明细…") }}</p>
      <template v-else-if="detail?.report">
        <p class="text-xs text-muted mb-3">{{ tUi("目标节点：{0}", [detail.report.hostName || tUi("历史报告未记录节点")]) }}<span v-if="detail.report.stats?.assessment?.complete === false"> {{ tUi("· 采集不完整，未给出整体健康评分；已发现的问题仍需处理。") }}</span></p>
        <p class="mb-4 rounded-lg border border-surface-800 bg-surface-950/50 px-3 py-2 text-sm text-surface-300">{{ detail.report.summary }}</p>

        <div v-if="detail.report.predictions?.length" class="mb-5">
          <h3 class="section-title mb-2">{{ tUi("容量预测") }}</h3>
          <div class="space-y-1.5">
            <p v-for="prediction in detail.report.predictions" :key="prediction.metric" class="flex items-start gap-2 text-sm text-surface-300">
              <component :is="prediction.status === 'unknown' ? Hourglass : prediction.status === 'warning' ? TriangleAlert : CheckCircle2" class="mt-0.5 h-4 w-4 shrink-0" :class="prediction.status === 'warning' ? 'text-status-warn' : 'text-status-ok'" />
              <span class="min-w-0">{{ prediction.detail }}</span>
            </p>
          </div>
        </div>

        <h3 class="section-title mb-2">{{ tUi("巡检项({0})", [(detail.report.findings || []).length]) }}</h3>
        <div v-if="detail.report.findings?.length" class="space-y-2">
          <article v-for="item in detail.report.findings" :key="item.id" class="rounded-xl border p-3" :class="levelBorderClass(item.level)">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium text-surface-100" :class="levelTextClass(item.level)">
                  <component :is="levelIcon(item.level)" class="mr-1.5 inline h-4 w-4 -mt-0.5" />{{ tUi(item.title) }}
                </p>
                <p class="mt-1 text-sm leading-relaxed text-surface-300">{{ item.detail }}</p>
                <p v-if="item.advice" class="mt-1.5 text-xs leading-5 text-muted">{{ tUi("建议:{0}", [item.advice]) }}</p>
              </div>
              <div v-if="item.tool" class="flex shrink-0 flex-col items-end gap-1.5">
                <button class="count-badge text-status-info hover:underline" @click="handoffToAgent(item)">{{ item.tool }}</button>
                <button class="btn-secondary btn-sm" @click="handoffToAgent(item)"><Bot class="h-3.5 w-3.5" />{{ tUi("让 Agent 处理") }}</button>
              </div>
            </div>
          </article>
        </div>
        <p v-else class="text-sm text-muted">{{ tUi("本次巡检未发现需要提示的事项。") }}</p>
        <p v-if="detail.report.durationMs != null" class="mt-4 text-xs text-muted">{{ tUi("耗时 {0}ms", [detail.report.durationMs]) }}</p>
      </template>
    </BaseModal>
  </div>
</template>

<script setup>
import { currentLocale as uiLocale } from '../i18n/index.js';

import { msg as tUi } from '../i18n/index.js';

import EmptyState from '../components/common/EmptyState.vue';
import { useRoute } from 'vue-router';
const route = useRoute();
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { usePullRefresh } from '../composables/usePullRefresh.js';
import { Bot, CheckCircle2, CircleAlert, CircleX, FileText, Hourglass, Info, Play, RefreshCw, Trash2, TriangleAlert } from 'lucide-vue-next';
import { api } from '../api/client.js';
import { useAgentConsole } from '../composables/useAgentConsole.js';
import { useToastStore } from '../stores/toast.js';
import BaseModal from '../components/common/BaseModal.vue';

const GRADE_LABELS = { healthy: '健康', attention: '需关注', degraded: '需处理', critical: '严重', incomplete: '信息不完整' };
// 与后端 inspection.js 的阈值一致:90 / 75 / 55
const GRADE_SCORE = { healthy: 90, attention: 75, degraded: 55, critical: 0 };

const toast = useToastStore();
const { openAgent, updateAgentContext, resetAgentContext } = useAgentConsole();

const loading = ref(false);
const running = ref(false);
const error = ref('');
const overview = ref(null);
const reports = ref([]);
const latest = ref(null);
const schedule = ref({ enabled: false, intervalHours: 24, lastRunAt: 0 });
const intervalHours = ref(24);
const detail = ref(null);
const detailLoading = ref(false);
const scheduleTargetId = ref('');
const scheduleSaving = ref(false);
let loadVersion = 0, detailVersion = 0, runVersion = 0, disposed = false;

const intervalOptions = [
  { value: 6, label: '每 6 小时' },
  { value: 12, label: '每 12 小时' },
  { value: 24, label: '每天' },
  { value: 48, label: '每 2 天' },
  { value: 168, label: '每周' },
];

function gradeBadgeClass(grade) {
  return {
    healthy: 'text-status-ok',
    attention: 'text-status-warn',
    degraded: 'text-status-warn',
    critical: 'text-status-error',
  }[grade] || 'text-surface-400';
}
function scoreTextClass(score) {
  if (score == null) return 'text-surface-400';
  return score >= GRADE_SCORE.healthy ? 'text-status-ok' : score >= GRADE_SCORE.attention ? 'text-status-warn' : 'text-status-error';
}
function tileClass(score) {
  const base = 'border';
  if (score == null) return `${base} border-surface-700 bg-surface-900 text-surface-300`;
  if (score >= GRADE_SCORE.healthy) return `${base} border-status-ok/40 bg-status-ok/10 text-status-ok`;
  if (score >= GRADE_SCORE.attention) return `${base} border-status-warn/40 bg-status-warn/10 text-status-warn`;
  return `${base} border-status-error/40 bg-status-error/10 text-status-error`;
}
function levelIcon(level) {
  return { critical: CircleX, warning: TriangleAlert, info: Info }[level] || CircleAlert;
}
function levelTextClass(level) {
  return { critical: 'text-status-error', warning: 'text-status-warn', info: 'text-surface-300' }[level] || '';
}
function levelBorderClass(level) {
  return {
    critical: 'border-status-error/50 bg-status-error/15',
    warning: 'border-status-warn/50 bg-status-warn/10',
    info: 'border-surface-800 bg-surface-950/40',
  }[level] || 'border-surface-800';
}
function sourceLabel(source) {
  return { manual: '手动', schedule: '自动', agent: 'Agent', cron: '定时' }[source] || source || '手动';
}
function predictionTitle(prediction) {
  if (prediction.metric === 'disk') {
    if (prediction.usedPercent != null) return `磁盘水位 ${prediction.usedPercent}%`;
    return '磁盘容量';
  }
  return prediction.metric;
}
function gradeLabel(grade) {
  return GRADE_LABELS[grade] || grade || '健康';
}

function detailSummary() {
  return reports.value.find((report) => String(report.id) === String(detail.value?.id)) || null;
}
function detailScore() {
  return detail.value?.report?.score ?? detailSummary()?.score ?? null;
}
function detailGradeLabel() {
  const grade = detail.value?.report?.grade ?? detailSummary()?.grade;
  return grade ? gradeLabel(grade) : '待获取';
}

function formatTime(value) {
  if (!value) return '—';
  const time = typeof value === 'string' ? (value.includes('T') ? new Date(value) : new Date(`${value.replace(' ', 'T')}Z`)) : new Date(Number(value));
  if (Number.isNaN(time.getTime())) return value;
  return time.toLocaleString(uiLocale(), { hour12: false });
}

async function load() {
  const version = ++loadVersion;
  loading.value = true; error.value = '';
  try {
    const [data, list] = await Promise.all([api.getInspectionOverview(20), api.listInspectionReports(100)]);
    if (disposed || version !== loadVersion) return;
    overview.value = data; latest.value = data.latest; reports.value = list.reports || [];
    schedule.value = { ...(data.schedule || { enabled: false, intervalHours: 24, lastRunAt: 0 }) };
    intervalHours.value = schedule.value.intervalHours || 24;
    scheduleTargetId.value = schedule.value.target?.hostId || data.currentTarget?.hostId || '';
  } catch (loadError) {
    if (!disposed && version === loadVersion) error.value = `加载巡检数据失败:${loadError.message}`;
  } finally { if (!disposed && version === loadVersion) loading.value = false; }
}

async function runNow() {
  if (running.value) return;
  const version = ++runVersion;
  running.value = true;
  error.value = '';
  try {
    const data = await api.runInspection(overview.value?.currentTarget?.hostId);
    if (disposed || version !== runVersion) return;
    toast.success(`巡检完成：${data.report?.summary || '请查看报告'}`);
    await load();
  } catch (runError) {
    if (disposed || version !== runVersion) return;
    error.value = `巡检失败:${runError.message}`;
    toast.error('巡检执行失败');
  } finally {
    if (!disposed && version === runVersion) running.value = false;
  }
}

async function saveSchedule(enabled) {
  if (scheduleSaving.value) return false;
  scheduleSaving.value = true;
  try {
    const target = overview.value?.targets?.find(item => item.hostId === scheduleTargetId.value);
    const data = await api.saveInspectionSchedule({ enabled, intervalHours: Number(intervalHours.value) || 24,
      ...(enabled && target ? { hostId: target.hostId, connectionRevision: target.connectionRevision } : {}) });
    if (disposed) return false;
    schedule.value = { ...(data.schedule || {}) };
    toast.success(enabled ? `已固定到「${schedule.value.target?.hostName || '所选节点'}」自动巡检` : '已关闭自动巡检');
    return true;
  } catch (scheduleError) {
    if (!disposed) error.value = `保存失败:${scheduleError.message}`;
    return false;
  } finally { scheduleSaving.value = false; }
}
async function toggleSchedule(event) {
  event.target.checked = schedule.value.enabled;
  await saveSchedule(!schedule.value.enabled);
}
async function saveScheduleTarget() { if (schedule.value.enabled) await saveSchedule(true); }

async function pruneReports() {
  try {
    const result = await api.pruneInspections(180);
    toast.success(`已清理 ${result.removed || 0} 条历史报告`);
    await load();
  } catch (pruneError) {
    toast.error(`清理失败：${pruneError.message}`);
  }
}

async function openDetail(id) {
  const version = ++detailVersion;
  detailLoading.value = true; detail.value = { id, report: null };
  try {
    const data = await api.getInspectionReport(id);
    if (disposed || version !== detailVersion) return;
    detail.value = data.report ? { id, report: data.report } : detail.value;
  } catch (detailError) {
    if (disposed || version !== detailVersion) return;
    toast.error(`读取报告失败：${detailError.message}`); detail.value = null;
  } finally { if (!disposed && version === detailVersion) detailLoading.value = false; }
}
function closeDetail() { detailVersion++; detail.value = null; detailLoading.value = false; }
function reportContext() { return detail.value?.report || latest.value; }
function reportScopeText(report = reportContext()) { return `报告目标：${report?.hostName || '历史报告未记录节点'}（hostId=${report?.hostId || '未知'}），采集时间：${report?.createdAt || '未知'}。请先核对目标节点和项目身份，缺失项保持未知。`; }

function buildAgentPrompt(item) {
  const summaryText = item?.detail ? `${item.title}\n${item.detail}` : (latest.value?.summary || '最近一次巡检');
  return `${reportScopeText()}\n请基于这份 AI 巡检的结论进行分析并给出处置建议:\n\n${summaryText}\n\n${item?.advice ? `系统建议:${item.advice}\n\n` : ''}请先做必要的只读诊断(如检查容器状态、日志、磁盘)确认后,再给出明确建议;需要执行变更时先列出计划并等我确认。`;
}
function handoffToAgent(item) {
  updateAgentContext({ page: 'AI 巡检中心', mode: 'inspection-fix', summary: '来自巡检报告的一条建议,请分析并给出处置', state: JSON.stringify({ hostId: reportContext()?.hostId, hostName: reportContext()?.hostName, reportId: reportContext()?.id, targetProjectId: item.target, title: item.title, detail: item.detail, advice: item.advice, tool: item.tool }) });
  openAgent();
  window.dispatchEvent(new CustomEvent('composeops:agent-prompt', { detail: { prompt: buildAgentPrompt(item) + (item.tool === 'volume.backup' ? '\n请先生成 type=volume-backup 的每日定时备份 cron 草案，说明作用范围与执行时间，经我确认后调用 cron.create；不要现在执行备份。' : '') } }));
}
function askAgent() {
  updateAgentContext({ page: 'AI 巡检中心', mode: 'inspection-review', summary: '请分析最新一次巡检结论' });
  openAgent();
  window.dispatchEvent(new CustomEvent('composeops:agent-prompt', { detail: { prompt: buildAgentPrompt() } }));
}
function askAgentForReport() {
  const report = detail.value?.report;
  const summaryText = report ? `#${detail.value.id} ${report.summary}${report.findings?.length ? `\n\n发现 ${report.findings.filter((item) => item.level === 'critical').length} 项严重、${report.findings.filter((item) => item.level === 'warning').length} 项需关注。` : ''}` : (latest.value?.summary || '最近一次巡检');
  updateAgentContext({ page: 'AI 巡检中心', mode: 'inspection-review', summary: '请分析这份巡检报告' });
  openAgent();
  window.dispatchEvent(new CustomEvent('composeops:agent-prompt', { detail: { prompt: `${reportScopeText(report)}\n请分析这份巡检报告并给出处置建议:\n\n${summaryText}` } }));
}

function handleHostChanged() { closeDetail(); runVersion++; running.value = false; void load(); }

usePullRefresh(load);
onMounted(() => {
  void load().then(() => { if (!disposed && route.query.report) void openDetail(route.query.report); });
  window.addEventListener('composeops:host-changed', handleHostChanged);
});
onBeforeUnmount(() => {
  disposed = true; loadVersion++; detailVersion++; runVersion++;
  window.removeEventListener('composeops:host-changed', handleHostChanged);
  resetAgentContext();
});
</script>

<style scoped>
@media (max-width: 640px) {
  .inspection-report-table, .inspection-report-table tbody { display: block; width: 100%; }
  .inspection-report-table thead { display: none; }
  .inspection-report-table tr { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); padding: 8px; border-bottom: 1px solid var(--line-subtle); }
  .inspection-report-table td { display: block; min-width: 0; max-width: none; border: 0; white-space: normal; overflow: visible; padding: 8px; }
  .inspection-report-table td::before { content: attr(data-label); display: block; margin-bottom: 5px; font-size: 11px; color: var(--text-soft); }
  .inspection-report-table td:nth-child(1), .inspection-report-table td:nth-child(4), .inspection-report-table td:nth-child(5) { grid-column: 1 / -1; }
}
</style>

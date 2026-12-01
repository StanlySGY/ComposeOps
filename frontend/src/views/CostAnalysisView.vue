<template>
  <div class="page-shell">
    <header class="page-header">
      <div><h1 class="page-title">{{ tUi("成本分析") }}</h1><p class="page-subtitle">{{ tUi("看清资源去向，发现可以释放的空间") }}</p></div>
      <div class="page-actions">
        <button class="btn-secondary" :disabled="loading" @click="refreshData"><RefreshCw class="h-4 w-4" :class="{ 'animate-spin': loading }" />{{ tUi("刷新") }}</button>
        <button class="btn-primary" :disabled="loading" @click="recordSnapshot"><Camera class="h-4 w-4" />{{ tUi("记录快照") }}</button>
      </div>
    </header>
    <div v-if="error" class="alert-error flex items-center justify-between gap-3" role="alert"><span>{{ tUi(error) }}</span><button class="btn-secondary btn-sm" :disabled="loading" @click="loadReport">{{ tUi("重试") }}</button></div>
    <Skeleton v-if="loading && !report" variant="cards" :rows="6" :label='tUi("成本数据加载中")' />
    <template v-if="report">
      <p v-if="report.summary.incomplete" class="alert-warning" role="status">{{ tUi("部分容器指标暂不可用，CPU 与内存合计仅包含已采集的数据。") }}</p>
      <section class="grid grid-cols-2 gap-3 xl:grid-cols-3" :aria-label='tUi("资源概况")'>
        <MetricTile :title='tUi("项目")' :value="report.summary.totalProjects" :icon="Boxes" :sub='tUi("当前节点已发现")' to="/services?from=cost" />
        <MetricTile :title='tUi("容器")' :value="report.summary.totalContainers" :sub="tUi(&quot;运行中 {0}&quot;, [report.summary.runningContainers])" :icon="Container" to="/services?from=cost" />
        <MetricTile :title='tUi("CPU 使用")' :value="`${numberValue(report.summary.totalCPUPercent).toFixed(1)}%`" :icon="Cpu" to="/monitor?from=cost" />
        <MetricTile :title='tUi("内存使用")' :value="formatSize(report.summary.totalMemoryMB)" :icon="MemoryStick" to="/monitor?from=cost" />
        <MetricTile :title='tUi("镜像占用")' :value="formatSize(report.summary.totalImagesMB)" :icon="Layers" to="/resources?tab=images&from=cost" />
        <MetricTile :title='tUi("潜在可回收")' :value="formatSize(report.summary.reclaimableMB)" :icon="HardDrive" tone="text-status-ok" :sub='tUi("估算 · 核对用途后清理")' to="/resources?from=cost" />
      </section>
      <section class="section-panel space-y-4">
        <div class="flex items-center justify-between"><h2 class="section-title">{{ tUi("优化建议") }}</h2><span class="count-badge">{{ tUi("{0} 项", [suggestions.length]) }}</span></div>
        <div v-if="suggestions.length" class="grid gap-3 lg:grid-cols-2">
          <article v-for="(suggestion, index) in suggestions" :key="index" class="panel-card space-y-3">
            <div class="flex flex-wrap items-center gap-2"><RiskBadge :risk="suggestion.severity" /><h3 class="text-sm font-medium text-surface-100">{{ tUi(suggestion.title) }}</h3></div>
            <p class="text-sm leading-6 text-surface-300">{{ tUi(suggestion.description) }}</p>
            <p class="text-muted">{{ tUi("建议：{0}", [tUi(suggestion.action)]) }}</p>
          </article>
        </div>
        <EmptyState v-else compact icon="CircleCheckBig" :title='tUi("当前没有优化建议")' :description='tUi("记录快照可以持续观察资源变化。")' :action-label='tUi("记录快照")' :action-disabled="loading" @action="recordSnapshot" />
      </section>
      <section class="section-panel space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2"><h2 class="section-title">{{ tUi("近 7 天资源趋势") }}</h2><span class="text-muted">{{ tUi("{0} 个快照 · 各图独立刻度", [report.trends?.length || 0]) }}</span></div>
        <div v-if="report.trends?.length > 1" class="grid gap-4 md:grid-cols-2">
          <figure v-for="series in trendSeries" :key="series.title" class="rounded-xl border border-surface-800 bg-surface-950/50 p-4" :aria-label="tUi(&quot;{0}，最新 {1}，峰值 {2}&quot;, [tUi(series.title), series.latest, series.peak])">
            <figcaption class="mb-4 flex items-center justify-between gap-3 text-sm"><span class="text-surface-300">{{ tUi(series.title) }}</span><span class="font-mono text-surface-100">{{ series.latest }}</span></figcaption>
            <SparklineChart :cpu="series.cpu" :mem="series.mem" :cpu-threshold="Infinity" :mem-threshold="Infinity" :width="600" :height="100" class="w-full" />
            <div class="mt-3 flex justify-between text-muted"><span>{{ trendStart }}</span><span>{{ tUi("峰值 {0}", [series.peak]) }}</span><span>{{ trendEnd }}</span></div>
          </figure>
        </div>
        <EmptyState v-else compact icon="History" :title='tUi("再记录一个快照，即可查看趋势")' :description='tUi("趋势来自真实资源快照，便于比较变更前后的资源占用。")' :action-label='tUi("记录快照")' :action-disabled="loading" @action="recordSnapshot" />
      </section>
      <div class="grid gap-5 xl:grid-cols-2">
        <section class="section-panel min-w-0 space-y-4">
          <h2 class="section-title">{{ tUi("项目资源排行") }}</h2>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>{{ tUi("项目") }}</th><th>{{ tUi("容器") }}</th><th>CPU</th><th>{{ tUi("内存") }}</th></tr></thead><tbody>
            <tr v-for="project in report.projects" :key="project.projectId"><td><router-link :to="deepLink('/services', { focus: project.projectId, from: 'cost' })" class="text-status-info hover:underline">{{ project.projectName }}</router-link></td><td>{{ project.runningCount }} / {{ project.containerCount }}</td><td>{{ numberValue(project.totalCPUPercent).toFixed(1) }}%</td><td class="whitespace-nowrap">{{ formatSize(project.totalMemoryMB) }}</td></tr>
            <tr v-if="!report.projects.length"><td colspan="4"><EmptyState compact icon="Boxes" :title='tUi("暂无项目数据")' :description='tUi("先纳管一个项目，便可查看其资源占用。")'><router-link to="/services?from=cost" class="btn-secondary btn-sm">{{ tUi("查看服务") }}</router-link></EmptyState></td></tr>
          </tbody></table></div>
        </section>
        <section class="section-panel min-w-0 space-y-4">
          <h2 class="section-title">{{ tUi("体积最大的 10 个镜像") }}</h2><p class="text-muted">{{ tUi("单个镜像体积包含共享层，不能直接求和作为磁盘占用。") }}</p>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>{{ tUi("镜像") }}</th><th>{{ tUi("大小") }}</th></tr></thead><tbody>
            <tr v-for="image in report.images.slice(0, 10)" :key="image.id"><td class="max-w-64 truncate" :title="image.tags?.[0] || image.id">{{ image.tags?.[0] || image.id }}</td><td class="whitespace-nowrap">{{ formatSize(image.sizeMB) }}</td></tr>
            <tr v-if="!report.images.length"><td colspan="2"><EmptyState compact :title='tUi("暂无镜像数据")' :description='tUi("可前往资源页检查当前节点的镜像。")'><router-link to="/resources?from=cost" class="btn-secondary btn-sm">{{ tUi("查看资源") }}</router-link></EmptyState></td></tr>
          </tbody></table></div>
        </section>
      </div>
      <section class="section-panel space-y-4">
        <div class="flex items-center justify-between gap-3"><h2 class="section-title">{{ tUi("存储分布") }}</h2><router-link to="/resources?from=cost" class="btn-ghost btn-sm">{{ tUi("管理存储") }}<ArrowUpRight class="h-4 w-4" /></router-link></div>
        <p class="text-muted">{{ tUi("各类资源可能共享底层数据，合计不等同于文件系统实际占用；可回收空间为估算。") }}</p>
        <div class="grid grid-cols-2 gap-3 xl:grid-cols-4"><MetricTile v-for="item in storageItems" :key="item.key" :title="tUi(item.label)" :value="formatSize(report.storage[item.key]?.sizeMB)" :sub="item.key === 'buildCache' ? tUi(&quot;可回收 {0}&quot;, [formatSize(report.storage[item.key]?.reclaimableMB)]) : tUi(&quot;{0} 使用中 / {1} 总数&quot;, [report.storage[item.key]?.active || 0, report.storage[item.key]?.total || 0])" /></div>
      </section>
    </template>
  </div>
</template>
<script setup>
import { currentLocale as uiLocale } from '../i18n/index.js';

import { msg as tUi } from '../i18n/index.js';

import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue';
import { ArrowUpRight, Boxes, Camera, Container, Cpu, HardDrive, Layers, MemoryStick, RefreshCw } from 'lucide-vue-next';
import { api } from '../api/client.js';
import { deepLink } from '../lib/deep-links.js';
import { usePullRefresh } from '../composables/usePullRefresh.js';
import { useToastStore } from '../stores/toast.js';
import MetricTile from '../components/common/MetricTile.vue';
import SparklineChart from '../components/common/SparklineChart.vue';
import Skeleton from '../components/common/Skeleton.vue';
import EmptyState from '../components/common/EmptyState.vue';
import RiskBadge from '../components/common/RiskBadge.vue';
const toast = useToastStore();
let active = true; let requestId = 0; let contextId = 0;
const loading = ref(false); const error = ref(''); const report = ref(null); const suggestions = ref([]);
const storageItems = [{ key: 'images', label: '镜像' }, { key: 'containers', label: '容器' }, { key: 'volumes', label: '卷' }, { key: 'buildCache', label: '构建缓存' }];
function numberValue(value) { return Number.isFinite(Number(value)) ? Number(value) : 0; }
function formatSize(mb) { return numberValue(mb) >= 1024 ? `${(numberValue(mb) / 1024).toFixed(1)} GB` : `${Math.round(numberValue(mb))} MB`; }
const trendSeries = computed(() => {
  const cpu = (report.value?.trends || []).map(item => numberValue(item.totalCPUPercent));
  const mem = (report.value?.trends || []).map(item => numberValue(item.totalMemoryMB));
  return [{ title: 'CPU 使用', cpu, mem: [], latest: `${(cpu.at(-1) || 0).toFixed(1)}%`, peak: `${Math.max(0, ...cpu).toFixed(1)}%` }, { title: '内存使用', cpu: [], mem, latest: formatSize(mem.at(-1)), peak: formatSize(Math.max(0, ...mem)) }];
});
function trendDate(item) { const date = new Date(item?.timestamp || item?.createdAt || item?.date || ''); return Number.isNaN(date.getTime()) ? '快照' : date.toLocaleDateString(uiLocale(), { month: '2-digit', day: '2-digit' }); }
const trendStart = computed(() => trendDate(report.value?.trends?.[0]));
const trendEnd = computed(() => trendDate(report.value?.trends?.at(-1)));
async function loadReport() {
  if (!active || loading.value) return false;
  const current = ++requestId;
  loading.value = true; error.value = '';
  try {
    const [data, advice, trends] = await Promise.all([api.getCostAnalysisReport(), api.getCostSuggestions(), api.getCostTrends()]);
    if (!active || current !== requestId) return false;
    report.value = { ...data, trends }; suggestions.value = Array.isArray(advice) ? advice : advice?.suggestions || []; return true;
  } catch (err) { if (active && current === requestId) error.value = err.message; return false; }
  finally { if (current === requestId) loading.value = false; }
}
async function refreshData() { if (await loadReport()) toast.success('数据已刷新'); }
async function recordSnapshot() {
  if (!active || loading.value) return;
  const context = contextId;
  loading.value = true;
  try { await api.recordCostSnapshot(); if (active && context === contextId) toast.success('成本快照已记录'); }
  catch (err) { if (active && context === contextId) toast.error(err); }
  finally { if (context === contextId) loading.value = false; }
  if (active && context === contextId) await loadReport();
}
function invalidateContext() { requestId += 1; contextId += 1; loading.value = false; }
function onHostChanged() { invalidateContext(); report.value = null; suggestions.value = []; error.value = ''; if (active) void loadReport(); }
usePullRefresh(loadReport, { keepAlive: true });
onMounted(() => { window.addEventListener('composeops:host-changed', onHostChanged); void loadReport(); });
let activatedOnce = false;
onActivated(() => { active = true; if (!activatedOnce) { activatedOnce = true; return; } void loadReport(); });
onDeactivated(() => { active = false; invalidateContext(); });
onBeforeUnmount(() => { active = false; invalidateContext(); window.removeEventListener('composeops:host-changed', onHostChanged); });
</script>

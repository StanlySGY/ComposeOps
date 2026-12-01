<template>
  <div class="page-shell">
    <div class="page-header">
      <div>
        <h1 class="page-title">{{ tUi("资产中心 (CMDB)") }}</h1>
        <p class="page-subtitle">{{ tUi("统一管理主机、项目、容器等资产及其依赖关系,作为知识图谱与事件中心的单一事实来源") }}</p>
      </div>
      <div class="page-actions">
        <button class="btn-secondary" :disabled="operationBusy" @click="sync"><RefreshCw class="w-4 h-4" :class="{ 'animate-spin': syncing }" />{{ syncing ? tUi("同步中…") : tUi("同步资产") }}</button>
        <button class="btn-secondary" :disabled="loading || operationBusy" @click="load"><RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" />{{ tUi("刷新") }}</button>
      </div>
    </div>

    <div class="tabs-segment" role="tablist" :aria-label='tUi("资产中心视图")' @keydown="handleTabKeydown">
      <button id="cmdb-tab-assets" data-tab="assets" :class="{ active: tab === 'assets' }" role="tab" aria-controls="cmdb-panel" :aria-selected="tab === 'assets'" :tabindex="tab === 'assets' ? 0 : -1" @click="setTab('assets')"><Server class="h-4 w-4" />{{ tUi("资产清单") }}</button>
      <button id="cmdb-tab-graph" data-tab="graph" :class="{ active: tab === 'graph' }" role="tab" aria-controls="cmdb-panel" :aria-selected="tab === 'graph'" :tabindex="tab === 'graph' ? 0 : -1" @click="setTab('graph')"><Waypoints class="h-4 w-4" />{{ tUi("知识图谱") }}</button>
    </div>

    <section id="cmdb-panel" role="tabpanel" :aria-labelledby="`cmdb-tab-${tab}`" tabindex="0">
    <template v-if="tab === 'assets'">
    <p v-if="error" class="alert-error" role="alert"><span class="min-w-0 flex-1">{{ tUi(error) }}<span v-if="cmdb.assets.length"> {{ tUi("· 以下保留上次读取的资产。") }}</span></span><button class="text-link shrink-0" :disabled="loading || operationBusy" @click="load">{{ tUi("重新读取资产") }}</button></p>
    <p v-if="loading" class="mb-3 text-muted" role="status">{{ tUi("正在读取资产与关系…") }}</p>

    <!-- 概览统计 -->
    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <div class="section-panel flex items-center gap-3">
        <span class="grid h-10 w-10 place-items-center rounded-xl border border-status-ok/30 bg-status-ok/10 text-status-ok"><Server class="w-5 h-5" /></span>
        <div><p class="text-2xl font-semibold text-surface-100">{{ hosts.length }}</p><p class="text-xs text-surface-400">{{ tUi("主机") }}</p></div>
      </div>
      <div class="section-panel flex items-center gap-3">
        <span class="grid h-10 w-10 place-items-center rounded-xl border border-sky-500/30 bg-sky-500/10 text-sky-300"><Boxes class="w-5 h-5" /></span>
        <div><p class="text-2xl font-semibold text-surface-100">{{ projects.length }}</p><p class="text-xs text-surface-400">{{ tUi("项目") }}</p></div>
      </div>
      <div class="section-panel flex items-center gap-3">
        <span class="grid h-10 w-10 place-items-center rounded-xl border border-violet-500/30 bg-violet-500/10 text-violet-300"><Container class="w-5 h-5" /></span>
        <div><p class="text-2xl font-semibold text-surface-100">{{ containers.length }}</p><p class="text-xs text-surface-400">{{ tUi("容器") }}</p></div>
      </div>
      <div class="section-panel flex items-center gap-3">
        <span class="grid h-10 w-10 place-items-center rounded-xl border border-status-warn/30 bg-status-warn/10 text-status-warn"><Waypoints class="w-5 h-5" /></span>
        <div><p class="text-2xl font-semibold text-surface-100">{{ relations.length }}</p><p class="text-xs text-surface-400">{{ tUi("依赖关系") }}</p></div>
      </div>
    </div>

    <!-- 资产列表 -->
    <section class="section-panel">
      <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div><h2 class="section-title">{{ tUi("资产清单") }}</h2><p class="mt-1 text-muted">{{ tUi("按类型过滤，查看资产状态与归属。当前展示最近同步的最多 500 项资产与 500 条关系。") }}</p></div>
        <div class="flex flex-wrap gap-2">
          <button v-for="k in kinds" :key="k.value" class="btn-secondary btn-sm" :class="{ 'border-accent! text-status-info!': kindFilter === k.value }" :aria-pressed="kindFilter === k.value" @click="kindFilter = k.value">{{ tUi(k.label) }}</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>{{ tUi("资产") }}</th><th>{{ tUi("类型") }}</th><th>{{ tUi("状态") }}</th><th>{{ tUi("环境") }}</th><th>{{ tUi("负责人") }}</th><th>{{ tUi("来源") }}</th><th></th></tr></thead>
          <tbody>
            <tr v-for="asset in filteredAssets" :key="asset.id" class="hover:bg-surface-800/25">
              <td class="max-w-xs break-all font-medium text-surface-100">{{ asset.displayName || asset.name }}<span class="ml-2 font-mono text-[10px] text-surface-400">{{ asset.id }}</span></td>
              <td><span class="count-badge" :class="kindTone(asset.kind)">{{ tUi(kindLabel(asset.kind)) }}</span></td>
              <td><span class="status-badge" :class="statusTone(asset.status)">{{ tUi(statusLabel(asset.status)) }}</span></td>
              <td class="text-xs text-surface-400">{{ asset.environment || '—' }}</td>
              <td class="text-xs text-surface-400">{{ asset.owner || '—' }}</td>
              <td class="text-xs text-surface-400">{{ tUi(sourceLabel(asset.source)) }}</td>
              <td><button class="icon-btn" :title="tUi(&quot;删除资产 {0}&quot;, [asset.displayName || asset.name])" :aria-label="tUi(&quot;删除资产 {0}&quot;, [asset.displayName || asset.name])" :disabled="operationBusy" @click="openRemove(asset)"><Trash2 class="w-4 h-4" /></button></td>
            </tr>
            <tr v-if="!loading && !error && !filteredAssets.length"><td colspan="7" class="py-8 text-center text-sm text-surface-400"><EmptyState v-if="cmdb.assets.length" compact icon="Search" :title='tUi("此类型下暂无资产")' :description='tUi("可切换到全部类型查看已有资产。")' :action-label='tUi("查看全部资产")' @action="kindFilter = ''" /><EmptyState v-else compact :title='tUi("暂无资产")' :description='tUi("同步当前 Docker 节点，建立资产与关系清单。")' :action-label='tUi("同步资产")' @action="sync" /></td></tr>
          </tbody>
        </table>
      </div>
    </section>
    </template>
    <KnowledgeGraphView v-else embedded />
    </section>
    <ConfirmDialog :show="!!deleteTarget" :title='tUi("删除资产")' :message="tUi(&quot;确认删除资产「{0}」？将移除台账记录及其关联关系，Docker 资源仍会保留，下次同步可能重新发现。&quot;, [deleteTarget?.displayName || deleteTarget?.name])" tone="danger" :busy="deleteBusy" :confirm-text="deleteBusy ? tUi(&quot;删除中…&quot;) : tUi(&quot;删除&quot;)" @confirm="confirmRemove" @cancel="!deleteBusy && (deleteTarget = null)"><p v-if="deleteError" role="alert" class="break-words text-xs text-status-error">{{ deleteError }}</p></ConfirmDialog>
  </div>
</template>

<script setup>
import { msg as tUi } from '../i18n/index.js';

import EmptyState from '../components/common/EmptyState.vue';
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { usePullRefresh } from '../composables/usePullRefresh.js';
import { useRoute, useRouter } from 'vue-router';
import { Boxes, Container, RefreshCw, Server, Trash2, Waypoints } from 'lucide-vue-next';
import { useCmdbStore } from '../stores/cmdb.js';
import { useToastStore } from '../stores/toast.js';
import KnowledgeGraphView from './KnowledgeGraphView.vue';
import ConfirmDialog from '../components/common/ConfirmDialog.vue';
import { handleTablistKeydown } from '../lib/tablist-keyboard.js';
import { onAuthEpochChange } from '../lib/auth-context.js';

const route = useRoute();
const router = useRouter();
const tab = ref(route.query.tab === 'graph' ? 'graph' : 'assets');
function handleTabKeydown(event) { handleTablistKeydown(event, setTab); }
function setTab(next) {
  tab.value = next;
  const query = { ...route.query };
  if (next === 'graph') query.tab = 'graph'; else delete query.tab;
  router.replace({ query });
}
watch([() => route.name, () => route.query.tab], ([name, value]) => {
  if (name === 'cmdb') tab.value = value === 'graph' ? 'graph' : 'assets';
});

const cmdb = useCmdbStore();
const toast = useToastStore();
const kindFilter = ref('');
const deleteTarget = ref(null);
const deleteBusy = ref(false);
const deleteError = ref('');
const operationBusy = computed(() => syncing.value || deleteBusy.value);
let active = true, contextVersion = 0;
const current = version => active && version === contextVersion;

const kinds = [
  { value: '', label: '全部' },
  { value: 'host', label: '主机' },
  { value: 'project', label: '项目' },
  { value: 'container', label: '容器' },
  { value: 'volume', label: '卷' },
  { value: 'network', label: '网络' },
];

const hosts = computed(() => cmdb.hosts);
const projects = computed(() => cmdb.projects);
const containers = computed(() => cmdb.containers);
const relations = computed(() => cmdb.relations);
const loading = computed(() => cmdb.loading);
const syncing = computed(() => cmdb.syncing);
const error = computed(() => cmdb.error);

const filteredAssets = computed(() => {
  if (!kindFilter.value) return cmdb.assets;
  return cmdb.assets.filter((a) => a.kind === kindFilter.value);
});

function kindLabel(kind) {
  return { host: '主机', project: '项目', container: '容器', volume: '卷', network: '网络', service: '服务' }[kind] || kind;
}
function kindTone(kind) {
  return { host: 'text-status-ok', project: 'text-sky-300', container: 'text-violet-300', volume: 'text-status-warn', network: 'text-status-error' }[kind] || 'text-surface-300';
}
function statusLabel(status) {
  return { online: '在线', offline: '离线', running: '运行中', stopped: '已停止', partial: '部分', unknown: '未知' }[status] || status;
}
function statusTone(status) {
  // 与 StatusBadge 语义对齐:stopped 是正常态用中性灰,offline(宿主不可达)才是异常红。
  if (['online', 'running'].includes(status)) return 'bg-status-ok/10 text-status-ok';
  if (status === 'stopped') return 'bg-surface-800/40 text-surface-400';
  if (status === 'offline') return 'bg-status-error/10 text-status-error';
  if (status === 'partial') return 'bg-status-warn/10 text-status-warn';
  return 'bg-surface-800 text-surface-400';
}
function sourceLabel(source) {
  return { manual: '手动', scanner: '扫描', docker: 'Docker' }[source] || source;
}

async function load() {
  if (active) await cmdb.loadTopology(true);
}
async function sync() {
  if (!active || operationBusy.value) return;
  const version = contextVersion;
  try {
    await cmdb.sync();
    if (current(version)) toast.success('资产与关系同步完成');
  } catch (e) {
    if (current(version)) toast.error(e);
  }
}
function openRemove(asset) {
  if (!active || operationBusy.value) return;
  deleteTarget.value = asset;
  deleteError.value = '';
}
async function confirmRemove() {
  const asset = deleteTarget.value;
  if (!active || !asset || operationBusy.value) return;
  const version = contextVersion;
  deleteBusy.value = true;
  deleteError.value = '';
  try {
    await cmdb.remove(asset.id);
    if (!current(version)) return;
    deleteTarget.value = null;
    toast.success('资产记录与关联关系已删除');
  } catch (e) {
    if (current(version)) deleteError.value = e.message || '删除失败，请重试';
  } finally {
    if (current(version)) deleteBusy.value = false;
  }
}
function invalidateContext() {
  ++contextVersion;
  deleteTarget.value = null;
  deleteBusy.value = false;
  deleteError.value = '';
}
function onHostChanged() { invalidateContext(); if (active) void load(); }
const stopAuthListener = onAuthEpochChange(invalidateContext);
watch(tab, invalidateContext);

// 只在资产清单响应下拉刷新；离开缓存页面后关闭 Teleport 弹窗并忽略迟到反馈。
usePullRefresh(load, { keepAlive: true, enabled: () => tab.value === 'assets' });
onMounted(() => { window.addEventListener('composeops:host-changed', onHostChanged); void load(); });
let activatedOnce = false;
onActivated(() => { active = true; if (activatedOnce) void load(); activatedOnce = true; });
onDeactivated(() => { active = false; invalidateContext(); });
onBeforeUnmount(() => {
  active = false; invalidateContext(); stopAuthListener();
  window.removeEventListener('composeops:host-changed', onHostChanged);
});

</script>

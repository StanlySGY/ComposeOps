<template>
  <section class="section-panel p-4 sm:p-5 min-w-0">
    <div class="flex flex-wrap justify-between gap-3"><h3 class="font-semibold">{{ tUi("关联故障分析") }}</h3><button class="btn-secondary btn-sm" :disabled="loading" @click="load">{{ loading ? tUi("正在关联…") : data ? tUi("刷新关联证据") : tUi("关联日志、指标与依赖") }}</button></div>
    <p class="mt-2 text-xs leading-6 text-surface-400">{{ tUi("在同节点、同应用范围内关联探针、日志、指标、变更与调用链。依赖原因是待验证假设，时间相关不等于因果。") }}</p>
    <p v-if="error" class="alert-error mt-3" role="alert">{{ tUi(error) }}</p>
    <template v-if="data">
      <p v-if="stale" class="mt-3 text-xs text-status-warn" role="status">{{ tUi("当前展示上次采集快照，尚未获得新的完整关联结果。") }}</p>
      <p class="mt-3 text-xs text-surface-400">{{ tUi("{0} / {1} · {2} 至 {3} · 采集 {4}", [data.scope.hostId, data.scope.projectId, time(data.start), time(data.end), time(data.collectedAt)]) }}</p>
      <ul v-if="data.gaps.length" class="mt-3 space-y-1 text-xs text-status-warn"><li v-for="gap in data.gaps" :key="gap">{{ gap }}</li></ul>
      <div class="mt-4"><h4 class="text-sm font-semibold">{{ tUi("当前依赖") }}</h4><p v-if="!data.dependencies.length" class="mt-2 text-xs text-surface-400">{{ tUi("未取得声明式依赖，不表示应用没有外部依赖。") }}</p><p v-for="edge in data.dependencies" :key="edge.source + ':' + edge.target" class="mt-2 text-xs">{{ edge.source }} → {{ edge.target }}</p></div>
      <article v-for="(hypothesis, i) in data.hypotheses" :key="i" class="mt-4 border-l-2 border-amber-500/60 pl-3"><p class="text-sm">{{ tUi("待验证假设：{0}", [hypothesis.claim]) }}</p><p class="mt-2 text-xs text-surface-400">{{ hypothesis.qualification }}</p><div class="mt-2 flex flex-wrap gap-2"><button v-for="id in hypothesis.evidenceIds" :key="id" class="text-link text-xs break-all text-left" @click="source = data.timeline.find(row => row.id === id)">{{ tUi("查看来源 {0}", [shortId(id)]) }}</button></div></article>
      <details v-if="data.traces.length" class="mt-4"><summary class="text-sm cursor-pointer">{{ tUi("关联请求（{0} 条 trace）", [data.traces.length]) }}</summary><div v-for="trace in data.traces" :key="trace.traceId" class="mt-3 text-xs"><p class="font-mono break-all">{{ trace.traceId }}</p><p class="mt-1 text-surface-400">{{ tUi("{0} · {1} 条记录；服务列表不表示调用顺序", [trace.services.join(' → '), trace.evidenceIds.length]) }}</p></div></details>
      <div class="mt-4 flex flex-wrap items-center justify-between gap-3"><h4 class="text-sm font-semibold">{{ tUi("关联时间线") }}</h4><label class="text-xs">{{ tUi("来源") }} <select v-model="kind" class="input ml-2"><option value="">{{ tUi("全部") }}</option><option v-for="item in kinds" :key="item" :value="item">{{ tUi(kindLabel(item)) }}</option></select></label></div>
      <ol class="mt-3 max-h-[32rem] space-y-4 overflow-auto"><li v-for="entry in timeline" :key="entry.id" class="border-l border-surface-700 pl-3"><p class="text-xs text-surface-400">{{ time(entry.at) }} · {{ entry.serviceName || tUi("应用") }} · {{ tUi(kindLabel(entry.kind)) }}</p><p class="mt-1 text-sm break-words">{{ entry.summary }}</p><button class="mt-1 text-link text-xs" @click="source = entry">{{ tUi("查看来源 {0}", [shortId(entry.id)]) }}</button></li></ol><p class="mt-3 text-xs leading-6 text-surface-400">{{ data.limitations }}</p>
    </template>
    <BaseModal :show="!!source" :title='tUi("关联来源证据")' @close="source = null"><template v-if="source"><p class="text-xs break-all">{{ source.id }} · {{ time(source.at) }}</p><p v-if="source.data?.timestampMeaning === 'collected_at'" class="mt-3 text-xs leading-6 text-surface-400">{{ tUi("这里的时间是采集时间，不是日志原始发生时间。") }}</p><p v-if="source.data?.truncated" class="mt-3 text-xs leading-6 text-status-warn">{{ tUi("日志已截断，仅展示脱敏后的最新尾部。") }}</p><pre class="mt-3 max-h-[60vh] overflow-auto whitespace-pre-wrap break-all text-xs">{{ JSON.stringify(source.data, null, 2) }}</pre></template></BaseModal>
  </section>
</template>
<script setup>
import { currentLocale as uiLocale } from '../i18n/index.js';

import { msg as tUi } from '../i18n/index.js';

import { ref, computed, onMounted, onActivated, onDeactivated, onBeforeUnmount, watch } from 'vue';
import { api } from '../api/client.js';
import BaseModal from './common/BaseModal.vue';
import { onAuthEpochChange } from '../lib/auth-context.js';
const props = defineProps({ incidentId: { type: String, required: true } });
const data = ref(null), source = ref(null), error = ref(''), loading = ref(false), kind = ref(''), stale = ref(false);
let active = false, epoch = 0, controller;
const time = value => value ? new Date(value).toLocaleString(uiLocale(), { hour12: false }) : '时间未知';
const shortId = id => id.length > 30 ? id.slice(0, 26) + '…' : id;
const kindLabel = value => ({ trace: '调用链', log: '遥测日志', logs: '故障日志', logs_snapshot: '当前日志快照', dependency: '依赖关系', metric: '资源指标', probe: '独立探针', change: '发布变更', incident: '关联故障', container: '容器状态', observation: '状态观测' })[value] || '其他证据';
const kinds = computed(() => [...new Set((data.value?.timeline || []).map(row => row.kind))]);
const timeline = computed(() => (data.value?.timeline || []).filter(row => !kind.value || row.kind === kind.value));
function validResult(value) {
  const strings = list => Array.isArray(list) && list.every(item => typeof item === 'string');
  const rows = (list, check) => Array.isArray(list) && list.every(item => item && typeof item === 'object' && check(item));
  return value && typeof value.scope?.hostId === 'string' && typeof value.scope?.projectId === 'string'
    && [value.start, value.end, value.collectedAt].every(Number.isFinite) && strings(value.gaps) && typeof value.limitations === 'string'
    && rows(value.dependencies, row => typeof row.source === 'string' && typeof row.target === 'string')
    && rows(value.timeline, row => typeof row.id === 'string' && typeof row.kind === 'string' && typeof row.summary === 'string')
    && rows(value.hypotheses, row => typeof row.claim === 'string' && typeof row.qualification === 'string' && strings(row.evidenceIds))
    && rows(value.traces, row => typeof row.traceId === 'string' && strings(row.services) && strings(row.evidenceIds));
}
async function load() {
  if (!active || loading.value) return; const current = ++epoch, id = props.incidentId; controller = new AbortController(); loading.value = true; source.value = null; stale.value = !!data.value;
  try { const value = await api.getIncidentCorrelation(id, controller.signal); if (active && current === epoch && id === props.incidentId) {
    if (!validResult(value)) throw new Error('关联结果不完整，请重新采集。');
    data.value = value; error.value = ''; stale.value = false;
    if (!kinds.value.includes(kind.value)) kind.value = '';
  } }
  catch (cause) { if (active && current === epoch) error.value = cause.message; }
  finally { if (current === epoch) loading.value = false; }
}
function clearContext() { controller?.abort(); epoch++; data.value = source.value = null; error.value = kind.value = ''; loading.value = stale.value = false; }
function stop() { active = false; clearContext(); }
watch(() => props.incidentId, clearContext);
const stopAuth = onAuthEpochChange(clearContext);
onMounted(() => { active = true; }); onActivated(() => { active = true; }); onDeactivated(stop); onBeforeUnmount(() => { stop(); stopAuth(); });
</script>

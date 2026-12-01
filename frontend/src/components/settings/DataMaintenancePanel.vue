<template>
  <AiRetentionPanel />
  <section class="space-y-3 border-t border-surface-800 pt-4">
    <h2 class="section-title">{{ tUi("指标保留与告警评估") }}</h2>
    <p class="text-sm text-muted">{{ tUi("原始指标保留 7 天，7–30 天压缩为 5 分钟粒度；超过 30 天的指标会删除。") }}</p>
    <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}</p>
    <p v-if="message" class="text-sm text-status-ok" role="status">{{ tUi(message) }}</p>
    <button class="btn-secondary" :disabled="busy" @click="previewRetention">{{ tUi("预览清理影响") }}</button>
    <p v-if="preview" class="text-sm text-surface-300">{{ tUi("将删除 {0} 条过期指标，压缩 {1} 条历史指标。", [preview.deleted30d, preview.compactedRows]) }}</p>
    <button v-if="preview" class="btn-secondary" :disabled="busy" @click="confirm = true">{{ tUi("执行保留策略") }}</button>
    <div class="flex flex-wrap items-center gap-2">
      <select v-model="containerId" class="input min-w-0 max-w-full w-auto" :aria-label='tUi("选择待评估容器")'><option value="">{{ tUi("选择容器") }}</option><option v-for="container in containers" :key="container.id" :value="container.id">{{ tUi(container.label) }}</option></select>
      <button class="btn-secondary" :disabled="!containerId || busy" @click="evaluate">{{ tUi("只读评估告警") }}</button>
    </div>
    <p v-if="evaluation" class="text-sm text-surface-300" role="status">{{ evaluation.count ? tUi("发现 {0} 条告警建议", [evaluation.count]) : tUi("当前没有触发告警") }}</p>
    <ul v-if="evaluation?.alerts?.length" class="space-y-2 text-sm text-muted"><li v-for="(alert, index) in evaluation.alerts" :key="index">{{ tUi(alert.message) }}</li></ul>
    <ConfirmDialog :show="confirm" :busy="busy" :title='tUi("执行指标保留策略")' :message="tUi(&quot;将删除约 {0} 条过期指标，并压缩历史指标。此操作无法撤销；执行时以最新数据为准。&quot;, [preview?.deleted30d || 0])" :confirm-text='tUi("执行清理")' tone="warning" @cancel="confirm = false" @confirm="apply" />
  </section>
</template>
<script setup>
import { msg as tUi } from '../../i18n/index.js';

import AiRetentionPanel from './AiRetentionPanel.vue';
import { computed, ref, watch } from 'vue';
import { api, metricsApi } from '../../api/client.js';
import { useServicesStore } from '../../stores/services.js';
import ConfirmDialog from '../common/ConfirmDialog.vue';
import { useMaintenancePanel, maintenanceError } from '../../composables/useMaintenancePanel.js';
const store = useServicesStore();
const preview = ref(null); const evaluation = ref(null); const confirm = ref(false); const containerId = ref('');
const error = ref(''), message = ref('');
const { busy, run } = useMaintenancePanel({ hostScoped: true,
  onActivate: () => { if (!store.projects.length) void store.refresh(); },
  onReset: () => { preview.value = evaluation.value = null; confirm.value = false; containerId.value = ''; error.value = message.value = ''; },
});
const containers = computed(() => store.projects.filter(p => p.managed).flatMap(p => p.containers.map(c => ({ id: c.id, label: `${p.projectName} / ${c.name}` }))));
watch(containerId, () => { evaluation.value = null; });
watch(containers, rows => { if (containerId.value && !rows.some(row => row.id === containerId.value)) containerId.value = ''; });
function work(fn, accept, write = false, relevant = () => true) {
  if (busy.value) return;
  error.value = message.value = '';
  return run(fn, result => { if (relevant()) accept(result); }, { write, onError: cause => { if (relevant()) error.value = maintenanceError(cause, write); } });
}
function previewRetention() {
  if (busy.value) return;
  preview.value = null; confirm.value = false;
  return work(signal => api.previewRetentionPolicy(signal), result => {
    if (!Number.isSafeInteger(result?.preview?.deleted30d) || !Number.isSafeInteger(result?.preview?.compactedRows)) throw new Error('清理预览响应不完整，请重新读取');
    preview.value = result.preview;
  });
}
function evaluate() {
  const target = containerId.value;
  if (!target || !containers.value.some(row => row.id === target)) return;
  evaluation.value = null;
  return work(signal => metricsApi.evaluateAlerts(target, signal), result => {
    if (!Number.isSafeInteger(result?.count) || !Array.isArray(result.alerts)) throw new Error('告警评估响应不完整，请重试');
    evaluation.value = result;
  }, false, () => containerId.value === target && containers.value.some(row => row.id === target));
}
function apply() {
  if (busy.value || !confirm.value || !preview.value) return;
  confirm.value = false; preview.value = null;
  return work(() => metricsApi.applyRetentionPolicy(), result => {
    if (!Number.isSafeInteger(result?.result?.deleted30d)) throw new Error('清理响应不完整，请重新预览并核对记录');
    message.value = `已清理 ${result.result.deleted30d} 条过期指标`;
  }, true);
}
</script>

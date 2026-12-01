<template>
  <DataLifecyclePanel />
  <section class="space-y-3 border-t border-surface-800 pt-4">
    <h2 class="section-title">{{ tUi("AI 历史保留") }}</h2>
    <p class="text-sm text-muted">{{ tUi("对话、用量、Agent 计划与执行记录共用此期限。启动后及每 6 小时清理一次；边界时刻的记录保留。") }}</p>
    <p v-if="error" class="text-sm text-red-400" role="alert">{{ tUi(error) }} <button class="btn-secondary" :disabled="busy" @click="load">{{ tUi("重新读取 AI 保留策略") }}</button></p>
    <p v-if="busy" class="text-sm text-muted" role="status">{{ tUi("正在处理 AI 保留策略…") }}</p>
    <div class="flex flex-wrap items-center gap-2">
      <label class="text-sm">{{ tUi("保留天数") }} <input v-model.number="days" class="input w-28" type="number" min="7" max="3650" :aria-label='tUi("AI 历史保留天数")' :disabled="busy || !ready" @input="preview = null; confirm = false" /></label>
      <button class="btn-secondary" :disabled="busy || !ready || !validDays" @click="save">{{ tUi("保存期限") }}</button>
      <button class="btn-secondary" :disabled="busy || !ready || days !== state.days" @click="load(true)">{{ tUi("预览 AI 清理") }}</button>
    </div>
    <p v-if="state" class="text-sm text-muted">{{ tUi("当前生效：{0} 天。{1}", [state.days, days !== state.days ? tUi("请先保存修改再预览。") : '']) }}</p>
    <div v-if="preview" class="space-y-2 text-sm" role="status">
      <p>{{ tUi("早于 {0}：对话 {1} 条，用量 {2} 条，计划 {3} 个，执行 {4} 条。", [new Date(preview.cutoff).toLocaleString(), preview.counts.history, preview.counts.usage, preview.counts.plans, preview.counts.executions]) }}</p>
      <button class="btn-secondary" :disabled="busy || !ready" @click="confirm = true">{{ tUi("清理过期 AI 历史") }}</button>
    </div>
    <p v-if="state?.lastResult" class="text-sm text-muted">{{ tUi("最近清理：{0}，按 {1} 天保留，删除对话 {2} 条、用量 {3} 条、计划 {4} 个、执行 {5} 条。", [new Date(state.lastResult.at).toLocaleString(), state.lastResult.days, state.lastResult.counts.history, state.lastResult.counts.usage, state.lastResult.counts.plans, state.lastResult.counts.executions]) }}</p>
    <p v-else-if="state" class="text-sm text-muted">{{ tUi("尚无清理记录。") }}</p>
    <ConfirmDialog :show="confirm" :busy="busy" :title='tUi("清理过期 AI 历史")' :message="tUi(&quot;按已保存的 {0} 天期限删除过期对话、用量和计划。此操作无法撤销，执行时以最新数据为准。&quot;, [state?.days])" :confirm-text='tUi("执行清理")' tone="warning" @cancel="confirm = false" @confirm="prune" />
  </section>
</template>
<script setup>
import { msg as tUi } from '../../i18n/index.js';

import DataLifecyclePanel from './DataLifecyclePanel.vue';
import { computed, ref } from 'vue';
import { api } from '../../api/client.js';
import ConfirmDialog from '../common/ConfirmDialog.vue';
import { useMaintenancePanel, maintenanceError } from '../../composables/useMaintenancePanel.js';
const state = ref(null); const preview = ref(null); const days = ref(90);
const ready = ref(false); const error = ref(''); const confirm = ref(false);
const { busy, run } = useMaintenancePanel({ onActivate: () => load(), onReset: () => { state.value = null; preview.value = null; ready.value = false; confirm.value = false; error.value = ''; days.value = 90; } });
const validDays = computed(() => Number.isInteger(days.value) && days.value >= 7 && days.value <= 3650);
function work(fn, { write = false, showPreview = false } = {}) {
  if (busy.value || (write && !ready.value)) return;
  ready.value = false; error.value = ''; preview.value = null; confirm.value = false;
  return run(fn, result => {
    if (!Number.isInteger(result?.days) || result.days < 7 || result.days > 3650 || !['history', 'usage', 'plans', 'executions'].every(key => Number.isSafeInteger(result.counts?.[key]) && result.counts[key] >= 0) || !Number.isFinite(Date.parse(result.cutoff))) throw new Error('AI 保留策略响应不完整，请重新读取');
    state.value = result; days.value = result.days; ready.value = true;
    if (showPreview) preview.value = result;
  }, { write, onError: cause => { error.value = maintenanceError(cause, write); } });
}
function load(showPreview = false) { return work(signal => api.getAiRetention(signal), { showPreview: showPreview === true }); }
function save() { if (!ready.value || !validDays.value) return; const value = days.value; return work(() => api.saveAiRetention(value), { write: true }); }
function prune() {
  if (!confirm.value || !ready.value || !preview.value || days.value !== state.value.days) return;
  const value = state.value.days;
  return work(() => api.pruneAiRetention(value), { write: true });
}
</script>

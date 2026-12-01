<template>
  <section class="settings-section space-y-4" aria-labelledby="data-lifecycle-title">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 id="data-lifecycle-title" class="section-title">{{ tUi("数据库容量与事件归档") }}</h2>
      <button class="btn-secondary" :disabled="busy" @click="load">{{ busy ? tUi("处理中…") : tUi("刷新容量") }}</button>
    </div>
    <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}</p>
    <p v-if="data && !ready" class="text-sm text-status-warn" role="status">{{ tUi("以下为上次读取的容量信息；重新读取成功后才能更改归档设置。") }}</p>
    <p v-if="!data && !error" class="text-sm text-muted" role="status">{{ tUi("正在读取容量…") }}</p>
    <template v-if="data">
      <dl class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div v-for="item in stats" :key="item.label" class="rounded-lg border border-surface-800 p-3">
          <dt class="text-xs text-muted">{{ tUi(item.label) }}</dt>
          <dd class="mt-1 text-lg font-semibold tabular-nums">{{ formatBytes(item.value) }}</dd>
        </div>
      </dl>
      <p v-for="warning in data.warnings" :key="warning" class="alert-warning">{{ warning }}</p>
      <p class="text-sm leading-6 text-muted">{{ tUi(data.note) }}</p>
      <p class="text-xs text-muted">{{ tUi("容量增长与磁盘阈值告警可在「应用可靠性 → 平台健康」查看。") }}</p>
      <div class="space-y-3 rounded-lg border border-surface-800 p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm font-medium">{{ tUi("加密事件归档") }}</h3>
          <span class="text-xs" :class="data.archiveStorage?.ready ? 'text-emerald-400' : 'text-amber-400'">{{ archiveState }}</span>
        </div>
        <p v-if="data.archiveStorage?.error" class="alert-warning">{{ tUi(data.archiveStorage.error) }}</p>
        <p v-if="data.archiveError" class="alert-warning">{{ tUi("最近归档提示：{0}", [data.archiveError]) }}</p>
        <dl v-if="data.archiveStorage?.ready" class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <div><dt class="text-xs text-muted">{{ data.archiveStorage.partial ? tUi("已扫描文件（部分）") : tUi("归档文件") }}</dt><dd class="mt-1">{{ tUi("{0} 份 · {1}", [data.archiveStorage.files, formatBytes(data.archiveStorage.bytes)]) }}</dd></div>
          <div><dt class="text-xs text-muted">{{ tUi("归档磁盘可用") }}</dt><dd class="mt-1">{{ formatBytes(data.archiveStorage.freeBytes) }}</dd></div>
          <div><dt class="text-xs text-muted">{{ tUi("容量采样时间") }}</dt><dd class="mt-1">{{ date(data.archiveStorage.sampledAt) }}</dd></div>
        </dl>
        <p v-if="data.archiveStorage?.partial" class="text-xs text-amber-400">{{ tUi("单次最多检查 {0} 项，以上为已扫描部分，不是目录总量。", [data.archiveStorage.limit]) }}</p>
        <p class="text-xs leading-5 text-muted">{{ tUi("每 6 小时处理 90 天前已完成任务的事件，每批最多 100 条、约 8 MiB。归档文件不会自动删除，请纳入备份和容量管理。") }}</p>
        <div class="flex flex-wrap gap-2">
          <button class="btn-secondary" :disabled="busy || !ready || (!data.archiveEnabled && !data.archiveStorage?.ready)" @click="toggle">{{ data.archiveEnabled ? tUi("暂停自动归档") : tUi("启用每 6 小时加密归档") }}</button>
          <button class="btn-secondary" :disabled="busy || !ready || !data.archiveEnabled || !data.archiveStorage?.ready" @click="archive">{{ tUi("归档一批已过期事件") }}</button>
        </div>
        <p v-if="!data.archiveConfigured" class="text-xs text-muted">{{ tUi("部署时配置独立归档目录和外置数据库密钥后可启用。未完成任务的证据始终保留。") }}</p>
        <p v-if="data.lastArchive" class="text-xs text-muted">{{ tUi("最近归档 {0} 条，已解密核对 · {1}", [data.lastArchive.archived, date(data.lastArchive.at)]) }}</p>
        <p v-if="message" class="text-sm text-emerald-400" role="status">{{ tUi(message) }}</p>
      </div>
    </template>
  </section>
</template>
<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { ref, computed } from 'vue';
import { api } from '../../api/client.js';
import { formatBytes } from '../../lib/metrics.js';
import { useMaintenancePanel, maintenanceError } from '../../composables/useMaintenancePanel.js';
const data = ref(null), ready = ref(false), error = ref(''), message = ref('');
const { busy, run } = useMaintenancePanel({ onActivate: () => load(), onReset: () => { data.value = null; ready.value = false; error.value = ''; message.value = ''; } });
const date = value => value ? new Date(value).toLocaleString() : '尚无记录';
const stats = computed(() => [{ label: '数据库文件', value: data.value.databaseBytes }, { label: 'WAL', value: data.value.walBytes }, { label: '可复用空页', value: data.value.reusableBytes }, { label: '磁盘可用', value: data.value.freeBytes }]);
const archiveState = computed(() => !data.value?.archiveConfigured ? '尚未配置' : !data.value.archiveStorage?.ready ? '配置需要处理' : data.value.archiveEnabled ? '自动归档已启用' : '已就绪，自动归档暂停');
function work(fn, write = false, successMessage = () => '') {
  if (busy.value || (write && !ready.value)) return;
  ready.value = false; error.value = ''; message.value = '';
  return run(fn, result => {
    if (!result || !Number.isFinite(result.databaseBytes) || typeof result.archiveEnabled !== 'boolean') throw new Error('容量响应不完整，请重新读取');
    const notice = successMessage(result);
    data.value = result; ready.value = true; message.value = notice;
  }, { write, onError: cause => { error.value = maintenanceError(cause, write); } });
}
const load = () => work(signal => api.getDataLifecycle(signal));
function toggle() {
  if (!ready.value || (!data.value.archiveEnabled && !data.value.archiveStorage?.ready)) return;
  const enabled = !data.value.archiveEnabled;
  return work(() => api.saveDataLifecycle(enabled), true, result => result.archiveEnabled ? '自动归档已启用。' : '自动归档已暂停，已有文件保留。');
}
function archive() {
  if (!ready.value || !data.value.archiveEnabled || !data.value.archiveStorage?.ready) return;
  return work(() => api.archiveRunEvents(), true, result => {
    if (!Number.isSafeInteger(result.result?.archived) || result.result.archived < 0) throw new Error('归档结果响应不完整，请重新读取并核对记录');
    return result.result.archived ? `已归档 ${result.result.archived} 条事件并完成解密核对。` : '本批没有符合条件的事件，源记录保持不变。';
  });
}
</script>

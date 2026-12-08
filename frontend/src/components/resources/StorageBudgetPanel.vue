<template>
  <section class="space-y-3 py-3" :aria-label="tUi('容量预留')">
    <p class="text-sm text-muted">{{ tUi('预留用于协调并发任务，不是磁盘硬配额。解除预留不代表文件删除或空间已释放。') }}</p>
    <p v-if="error" class="alert-error" role="alert">{{ error }}</p>
    <p v-if="!report" class="notice">{{ tUi('容量预留记录暂不可用') }}</p>
    <template v-else>
      <p v-if="report.partial" class="notice">{{ tUi('仅显示前 200 条记录；预算计算仍包含全部未解除预留。') }}</p>
      <p v-if="!report.reservations.length" class="notice">{{ tUi('暂无容量预留记录') }}</p>
      <article v-for="row in report.reservations" :key="row.id" class="section-panel p-4 space-y-2 budget-row">
        <div class="flex flex-wrap justify-between gap-2"><strong>{{ tUi(operations[row.operation] || row.operation) }}</strong><span>{{ tUi(states[row.state] || '未知') }}</span></div>
        <p class="text-xs text-muted break-all">{{ row.taskId }} · {{ formatDate(row.createdAt, { timeStyle: 'medium' }) }}</p>
        <div v-for="(entry, index) in row.entries" :key="index" class="text-sm break-all">
          <p>{{ tUi(entry.purpose) }} · {{ entry.sample.path }}</p>
          <p>{{ tUi('预计需求 {0} · 申请时实测可用 {1}', [bytes(entry.bytes), bytes(entry.sample.availableBytes)]) }}</p>
          <p class="text-xs text-muted">{{ tUi('文件系统') }} {{ entry.filesystem.slice(0, 12) }} · {{ formatDate(entry.sample.collectedAt, { timeStyle: 'medium' }) }}</p>
        </div>
        <p v-if="row.state === 'unknown'" class="text-sm text-status-warn">{{ tUi('执行结果待核对，预留继续占用；不会自动过期或重试。') }}</p>
        <p v-if="row.evidence?.reason" class="text-xs text-muted break-words">{{ row.evidence.reason }}</p>
        <button v-if="['held', 'unknown'].includes(row.state)" class="btn-secondary" :disabled="busy" @click="review = row; reason = ''; confirmed = false; error = ''">{{ tUi('人工核对预留') }}</button>
      </article>
    </template>
    <BaseModal :show="!!review" :title="tUi('人工核对预留')" :close-disabled="busy" @close="review = null">
      <form v-if="review" class="space-y-4" @submit.prevent="reconcile">
        <p class="text-sm break-all">{{ review.operation }} · {{ review.taskId }}</p>
        <p class="text-sm text-status-warn">{{ tUi('先在原节点确认相关执行器、构建进程和恢复写入已停止，并检查残留文件。仅解除预算，不删除数据、不重试原任务，也不将未知结果改为成功。') }}</p>
        <label class="block text-sm"><span>{{ tUi('实际检查结果与处理说明') }}</span><textarea v-model.trim="reason" class="input w-full mt-2" minlength="8" maxlength="500" rows="4" required :disabled="busy" /></label>
        <label class="flex gap-2 text-sm"><input v-model="confirmed" type="checkbox" required :disabled="busy" />{{ tUi('我已确认原任务的全部写入停止') }}</label>
        <button class="btn-primary" type="submit" :disabled="busy || !confirmed || reason.length < 8">{{ tUi('提交核对记录') }}</button>
      </form>
    </BaseModal>
  </section>
</template>
<script setup>
import { ref, onBeforeUnmount, onActivated, onDeactivated, watch } from 'vue';
import { msg as tUi, formatDate, formatBytes as bytes } from '../../i18n/index.js';
import { api } from '../../api/client.js';
import { onAuthEpochChange } from '../../lib/auth-context.js';
import BaseModal from '../common/BaseModal.vue';
const props = defineProps({ report: { type: Object, default: null }, hostId: { type: String, required: true } });
const emit = defineEmits(['refresh']);
const review = ref(null), reason = ref(''), confirmed = ref(false), busy = ref(false), error = ref('');
let active = true, generation = 0;
const invalidate = () => { generation++; review.value = null; reason.value = ''; confirmed.value = false; error.value = ''; busy.value = false; };
const unsubscribe = onAuthEpochChange(invalidate);
watch(() => props.hostId, invalidate);
onActivated(() => { active = true; });
onDeactivated(() => { active = false; invalidate(); });
onBeforeUnmount(() => { active = false; invalidate(); unsubscribe(); });
async function reconcile() {
  if (!active || busy.value || !review.value || !confirmed.value || reason.value.length < 8) return;
  const version = generation, hostId = props.hostId;
  const input = { id: review.value.id, hostId: review.value.hostId, reason: reason.value, confirmation: 'WRITERS_STOPPED_NO_REPLAY' };
  busy.value = true; error.value = '';
  try {
    await api.reconcileStorageReservation(input);
    if (active && generation === version && hostId === props.hostId) { review.value = null; emit('refresh'); }
  } catch (failure) {
    if (active && generation === version && hostId === props.hostId) error.value = failure.message;
  } finally { if (active && generation === version && hostId === props.hostId) busy.value = false; }
}
const states = { held: '已预留', unknown: '待人工核对', released: '预留已解除', reconciled: '人工核对后解除' };
const operations = { 'volume.backup': '卷备份', 'volume.restore': '卷恢复', 'volume.verify': '卷恢复演练',
  'backup.full': '完整应用备份', 'backup.restore': '完整应用恢复', 'source.deploy': '源码部署',
  'business.backup': '业务数据库备份', 'business.restore': '业务数据库恢复' };
</script>

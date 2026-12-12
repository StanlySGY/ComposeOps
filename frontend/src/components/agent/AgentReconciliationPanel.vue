<template>
  <div class="agent-recon-panel" :aria-label="tUi('状态对账')">
    <div class="agent-recon-toolbar">
      <button class="agent-recon-btn" @click="runReconcile" :disabled="running">
        {{ running ? tUi("对账中…") : tUi("执行对账") }}
      </button>
    </div>
    <div v-if="loading" class="agent-recon-loading">{{ tUi("加载中…") }}</div>
    <div v-else-if="!proposals.length" class="agent-recon-empty">{{ tUi("暂无漂移提案") }}</div>
    <div v-else class="agent-recon-list">
      <div v-for="(p, idx) in proposals" :key="idx" class="agent-recon-item" :class="'drift-' + p.drift_type">
        <div class="agent-recon-header">
          <span class="agent-recon-drift-badge">{{ driftLabel(p.drift_type) }}</span>
          <strong>{{ p.service_name || tUi("未知服务") }}</strong>
          <span class="agent-recon-status" :class="'status-' + p.status">{{ statusLabel(p.status) }}</span>
        </div>
        <p class="agent-recon-detail">{{ formatDetail(p.detail_json) }}</p>
        <span class="agent-recon-time">{{ p.created_at }}</span>
      </div>
    </div>

    <!-- Desired States Section -->
    <div class="agent-recon-desired">
      <h4>{{ tUi("期望状态") }}</h4>
      <div v-if="!desiredStates.length" class="agent-recon-empty-sm">{{ tUi("未定义期望状态") }}</div>
      <div v-else class="agent-recon-ds-list">
        <div v-for="(ds, idx) in desiredStates" :key="idx" class="agent-recon-ds-item">
          <strong>{{ ds.service_name }}</strong>
          <code>{{ ds.spec_json }}</code>
          <button class="agent-recon-remove" @click="removeDesiredState(ds)" :title="tUi('移除')">×</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, watch } from 'vue';
import { msg as tUi } from '../../i18n/index.js';
import { api } from '../../api/client.js';

const props = defineProps({ projectId: { type: [String, Number], required: true } });
const proposals = ref([]);
const desiredStates = ref([]);
const loading = ref(false);
const running = ref(false);

function driftLabel(t) {
  const map = { missing: tUi("缺失"), extra: tUi("多余"), different: tUi("差异"), healthy: tUi("健康") };
  return map[t] || t;
}
function statusLabel(s) {
  const map = { pending: tUi("待处理"), resolved: tUi("已解决"), skipped: tUi("已跳过") };
  return map[s] || s;
}
function formatDetail(json) {
  try { return JSON.stringify(JSON.parse(json), null, 0).slice(0, 120); } catch { return json || ''; }
}

async function loadProposals() {
  if (!props.projectId) return;
  loading.value = true;
  try {
    const { data } = await api.get(`/ai/agent/reconciliation/proposals/${props.projectId}`);
    proposals.value = data.proposals || [];
  } catch { proposals.value = []; }
  finally { loading.value = false; }
}

async function loadDesiredStates() {
  if (!props.projectId) return;
  try {
    const { data } = await api.get(`/ai/agent/reconciliation/desired-states/${props.projectId}`);
    desiredStates.value = data.desiredStates || [];
  } catch { desiredStates.value = []; }
}

async function runReconcile() {
  if (!props.projectId) return;
  running.value = true;
  try {
    await api.post(`/ai/agent/reconciliation/run/${props.projectId}`);
    await loadProposals();
  } catch { /* ignore */ }
  finally { running.value = false; }
}

async function removeDesiredState(ds) {
  try {
    await api.delete(`/ai/agent/reconciliation/desired-states/${props.projectId}/${ds.service_name}`);
    await loadDesiredStates();
  } catch { /* ignore */ }
}

onMounted(() => { loadProposals(); loadDesiredStates(); });
watch(() => props.projectId, () => { loadProposals(); loadDesiredStates(); });
defineExpose({ loadProposals, loadDesiredStates });
</script>

<style scoped>
.agent-recon-panel { font-size: 0.8125rem; }
.agent-recon-toolbar { margin-bottom: 0.75rem; }
.agent-recon-btn { padding: 0.375rem 0.75rem; border-radius: 0.375rem; border: 1px solid var(--accent, #10b981); background: transparent; color: var(--accent, #10b981); cursor: pointer; font-size: 0.75rem; }
.agent-recon-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.agent-recon-loading, .agent-recon-empty { padding: 1rem; color: var(--text-muted, #888); text-align: center; }
.agent-recon-list { display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 1rem; }
.agent-recon-item { padding: 0.625rem 0.75rem; border-radius: 0.5rem; border: 1px solid var(--border, #333); background: var(--surface, #1a1a2e); }
.agent-recon-item.drift-missing { border-left: 3px solid #ef4444; }
.agent-recon-item.drift-extra { border-left: 3px solid #f59e0b; }
.agent-recon-item.drift-different { border-left: 3px solid #3b82f6; }
.agent-recon-header { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.25rem; }
.agent-recon-drift-badge { font-size: 0.6875rem; padding: 0.125rem 0.375rem; border-radius: 0.25rem; background: #ffffff10; }
.agent-recon-status { margin-left: auto; font-size: 0.6875rem; }
.status-pending { color: #f59e0b; }
.status-resolved { color: #10b981; }
.agent-recon-detail { margin: 0; color: var(--text-secondary, #aaa); font-size: 0.75rem; word-break: break-all; }
.agent-recon-time { font-size: 0.625rem; color: var(--text-muted, #666); }
.agent-recon-desired h4 { margin: 0 0 0.5rem; font-size: 0.8125rem; }
.agent-recon-empty-sm { color: var(--text-muted, #888); font-size: 0.75rem; }
.agent-recon-ds-list { display: flex; flex-direction: column; gap: 0.375rem; }
.agent-recon-ds-item { display: flex; align-items: center; gap: 0.5rem; padding: 0.375rem 0.5rem; border-radius: 0.375rem; background: var(--surface, #1a1a2e); border: 1px solid var(--border, #333); }
.agent-recon-ds-item code { flex: 1; font-size: 0.6875rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agent-recon-remove { border: none; background: none; color: #ef4444; cursor: pointer; font-size: 1rem; line-height: 1; }
</style>

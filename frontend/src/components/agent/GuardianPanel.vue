<template>
  <div class="guardian-panel">
    <!-- Status bar -->
    <div class="guardian-status-bar">
      <div class="status-indicator" :class="statusClass">
        <span class="status-dot"></span>
        <span>{{ statusLabel }}</span>
      </div>
      <div class="status-actions">
        <button v-if="!session" class="btn-primary btn-sm" @click="startSession('observe')">{{ tUi("启动观察") }}</button>
        <button v-else class="btn-secondary btn-sm" @click="stopSession">{{ tUi("停止守护") }}</button>
      </div>
    </div>

    <!-- Stats row -->
    <div v-if="session" class="guardian-stats">
      <div class="stat-item">
        <span class="stat-value">{{ session.observations_count || 0 }}</span>
        <span class="stat-label">{{ tUi("观察") }}</span>
      </div>
      <div class="stat-item">
        <span class="stat-value">{{ session.actions_taken || 0 }}</span>
        <span class="stat-label">{{ tUi("动作") }}</span>
      </div>
      <div class="stat-item">
        <span class="stat-value">{{ session.alerts_generated || 0 }}</span>
        <span class="stat-label">{{ tUi("告警") }}</span>
      </div>
    </div>

    <!-- Mode selector -->
    <div v-if="session" class="guardian-mode">
      <label class="mode-label">{{ tUi("模式") }}:</label>
      <select :value="session.mode" @change="changeMode($event.target.value)" class="mode-select">
        <option value="observe">{{ tUi("仅观察") }}</option>
        <option value="suggest">{{ tUi("建议模式") }}</option>
        <option value="auto_low_risk">{{ tUi("自动低风险") }}</option>
      </select>
    </div>

    <!-- Actions timeline -->
    <div class="guardian-timeline">
      <div class="timeline-header">{{ tUi("最近动作") }}</div>
      <div v-if="actionsLoading" class="timeline-state">{{ tUi("加载中…") }}</div>
      <div v-else-if="!actions.length" class="timeline-state">{{ tUi("暂无守护动作记录") }}</div>
      <div v-else class="timeline-list">
        <div v-for="action in actions" :key="action.id" class="timeline-item" :class="'trigger-' + action.trigger_type">
          <div class="ti-header">
            <span class="ti-trigger">{{ triggerLabel(action.trigger_type) }}</span>
            <span v-if="action.service_name" class="ti-service">{{ action.service_name }}</span>
            <span class="ti-time">{{ formatTime(action.timestamp) }}</span>
          </div>
          <div v-if="action.observation" class="ti-observation">{{ action.observation }}</div>
          <div v-if="action.action" class="ti-action">
            <span class="ti-action-label">{{ tUi("动作") }}:</span> {{ action.action }}
            <span v-if="action.auto_executed" class="ti-auto-badge">{{ tUi("自动") }}</span>
          </div>
          <div class="ti-feedback">
            <button class="fb-btn" :class="{ active: action.user_feedback === 'accepted' }" @click="sendFeedback(action.id, 'accepted')">👍</button>
            <button class="fb-btn" :class="{ active: action.user_feedback === 'rejected' }" @click="sendFeedback(action.id, 'rejected')">👎</button>
            <button class="fb-btn" :class="{ active: action.user_feedback === 'ignored' }" @click="sendFeedback(action.id, 'ignored')">⏭️</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Baseline summary -->
    <div v-if="baselines.length" class="guardian-baselines">
      <div class="baseline-header">{{ tUi("基线概况") }}</div>
      <div class="baseline-list">
        <div v-for="b in baselines.slice(0, 10)" :key="b.id" class="baseline-item">
          <span class="bl-service">{{ b.project_id }}/{{ b.service_name }}</span>
          <span class="bl-metric">{{ b.metric }}</span>
          <span class="bl-stats">μ={{ fmtNum(b.mean_value) }} σ={{ fmtNum(b.std_value) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { msg as tUi } from '../../i18n/index.js';
import { api } from '../../api/client.js';

const session = ref(null);
const actions = ref([]);
const baselines = ref([]);
const actionsLoading = ref(false);
let pollTimer = null;

const statusClass = computed(() => {
  if (!session.value) return 'status-off';
  const m = session.value.mode;
  if (m === 'auto_low_risk') return 'status-auto';
  if (m === 'suggest') return 'status-suggest';
  return 'status-observe';
});

const statusLabel = computed(() => {
  if (!session.value) return tUi("未启动");
  const m = session.value.mode;
  if (m === 'auto_low_risk') return tUi("自动执行中");
  if (m === 'suggest') return tUi("建议模式");
  return tUi("观察中");
});

async function loadStatus() {
  try {
    const data = await api.guardianStatus();
    session.value = data.session || null;
    baselines.value = data.baselines || [];
  } catch { session.value = null; }
}

async function loadActions() {
  actionsLoading.value = true;
  try {
    const data = await api.guardianActions(30);
    actions.value = data.items || [];
  } catch { actions.value = []; }
  finally { actionsLoading.value = false; }
}

async function startSession(mode) {
  try {
    await api.guardianStart(mode);
    await loadStatus();
    startPolling();
  } catch (e) { console.error(e); }
}

async function stopSession() {
  // Guardian daemon stops when session ends; we just refresh
  stopPolling();
  await loadStatus();
}

async function changeMode(mode) {
  try {
    await api.guardianConfig({ mode });
    await loadStatus();
  } catch (e) { console.error(e); }
}

async function sendFeedback(actionId, feedback) {
  try {
    await api.guardianFeedback(actionId, feedback);
    const item = actions.value.find(a => a.id === actionId);
    if (item) item.user_feedback = feedback;
  } catch { /* ignore */ }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => { loadStatus(); loadActions(); }, 30000);
}
function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

function triggerLabel(type) {
  const map = { trend: '趋势', anomaly: '异常', threshold: '阈值', pattern_match: '模式匹配' };
  return map[type] || type;
}
function formatTime(ts) {
  if (!ts) return '';
  try { return new Date(ts).toLocaleTimeString(); } catch { return ts; }
}
function fmtNum(v) {
  if (v == null) return '—';
  return typeof v === 'number' ? v.toFixed(1) : String(v);
}

onMounted(() => { loadStatus(); loadActions(); startPolling(); });
onBeforeUnmount(stopPolling);
</script>

<style scoped>
.guardian-panel { padding: 12px; font-size: 13px; display: flex; flex-direction: column; gap: 12px; }

.guardian-status-bar { display: flex; align-items: center; justify-content: space-between; }
.status-indicator { display: flex; align-items: center; gap: 6px; font-weight: 500; }
.status-dot { width: 8px; height: 8px; border-radius: 50%; }
.status-off .status-dot { background: #6b7280; }
.status-observe .status-dot { background: #3b82f6; animation: pulse 2s infinite; }
.status-suggest .status-dot { background: #f59e0b; animation: pulse 1.5s infinite; }
.status-auto .status-dot { background: #10b981; animation: pulse 1s infinite; }
@keyframes pulse { 0%,100%{ opacity:1 } 50%{ opacity:0.4 } }

.guardian-stats { display: flex; gap: 16px; }
.stat-item { display: flex; flex-direction: column; align-items: center; }
.stat-value { font-size: 18px; font-weight: 700; color: var(--ui-text); }
.stat-label { font-size: 11px; color: var(--ui-muted); }

.guardian-mode { display: flex; align-items: center; gap: 8px; }
.mode-label { color: var(--ui-muted); font-size: 12px; }
.mode-select { padding: 4px 8px; background: var(--ui-bg, #1a1a2e); border: 1px solid rgba(var(--ui-ink-rgb), 0.15); border-radius: 4px; color: var(--ui-text); font-size: 12px; }

.guardian-timeline { }
.timeline-header { font-weight: 600; margin-bottom: 8px; color: var(--ui-text); }
.timeline-state { padding: 16px; text-align: center; color: var(--ui-muted); }
.timeline-list { display: flex; flex-direction: column; gap: 8px; max-height: 300px; overflow-y: auto; }
.timeline-item { padding: 8px 10px; background: rgba(var(--ui-ink-rgb), 0.04); border-radius: 6px; border-left: 3px solid #6b7280; }
.timeline-item.trigger-anomaly { border-left-color: #ef4444; }
.timeline-item.trigger-trend { border-left-color: #f59e0b; }
.timeline-item.trigger-threshold { border-left-color: #8b5cf6; }
.timeline-item.trigger-pattern_match { border-left-color: #10b981; }

.ti-header { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; font-size: 12px; }
.ti-trigger { padding: 1px 5px; border-radius: 3px; background: rgba(var(--ui-ink-rgb), 0.1); font-size: 11px; }
.ti-service { color: var(--accent, #10b981); font-weight: 500; }
.ti-time { margin-left: auto; color: var(--ui-muted); font-size: 11px; }
.ti-observation { font-size: 12px; color: var(--ui-muted); margin-bottom: 4px; line-height: 1.4; }
.ti-action { font-size: 12px; color: var(--ui-text); margin-bottom: 4px; }
.ti-action-label { color: var(--ui-muted); }
.ti-auto-badge { font-size: 10px; padding: 1px 4px; border-radius: 2px; background: rgba(16,185,129,0.15); color: #10b981; margin-left: 4px; }

.ti-feedback { display: flex; gap: 4px; }
.fb-btn { background: none; border: 1px solid rgba(var(--ui-ink-rgb), 0.1); border-radius: 4px; padding: 2px 6px; cursor: pointer; font-size: 12px; opacity: 0.6; }
.fb-btn:hover, .fb-btn.active { opacity: 1; border-color: var(--accent, #10b981); }

.guardian-baselines { }
.baseline-header { font-weight: 600; margin-bottom: 8px; color: var(--ui-text); }
.baseline-list { display: flex; flex-direction: column; gap: 4px; }
.baseline-item { display: flex; align-items: center; gap: 8px; font-size: 12px; padding: 4px 8px; background: rgba(var(--ui-ink-rgb), 0.03); border-radius: 4px; }
.bl-service { color: var(--ui-text); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bl-metric { color: var(--accent, #10b981); font-family: monospace; }
.bl-stats { color: var(--ui-muted); font-size: 11px; }
</style>

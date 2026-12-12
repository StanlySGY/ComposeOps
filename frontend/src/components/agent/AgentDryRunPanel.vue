<template>
  <div class="agent-dryrun-panel" :aria-label="tUi('预检验证结果')">
    <div v-if="loading" class="agent-dryrun-loading">{{ tUi("加载中…") }}</div>
    <div v-else-if="!results.length" class="agent-dryrun-empty">{{ tUi("暂无预检记录") }}</div>
    <div v-else class="agent-dryrun-list">
      <div v-for="(item, idx) in results" :key="idx" class="agent-dryrun-item" :class="'tone-' + item.result">
        <div class="agent-dryrun-header">
          <span class="agent-dryrun-badge" :class="'badge-' + item.result">{{ resultLabel(item.result) }}</span>
          <strong class="agent-dryrun-tool">{{ item.toolName || tUi("未知工具") }}</strong>
          <span class="agent-dryrun-time">{{ formatTime(item.timestamp) }}</span>
        </div>
        <p class="agent-dryrun-reason">{{ item.reason }}</p>
        <details v-if="item.details" class="agent-dryrun-details">
          <summary>{{ tUi("查看详情") }}</summary>
          <pre>{{ JSON.stringify(item.details, null, 2) }}</pre>
        </details>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { msg as tUi } from '../../i18n/index.js';
import { api } from '../../api/client.js';

const props = defineProps({ projectId: { type: [String, Number], default: null } });
const results = ref([]);
const loading = ref(false);

function resultLabel(r) {
  const map = { pass: tUi("通过"), warn: tUi("警告"), fail: tUi("失败"), skip: tUi("跳过") };
  return map[r] || r;
}
function formatTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString();
}

async function loadResults() {
  loading.value = true;
  try {
    // Fetch recent agent executions with dry-run results
    const { data } = await api.get('/ai/agent/executions', { params: { limit: 20, hasDryRun: true } });
    results.value = (data.executions || []).map(e => ({
      toolName: e.tool_name,
      result: e.dry_run_result,
      reason: e.dry_run_detail ? JSON.parse(e.dry_run_detail)?.reason : '',
      details: e.dry_run_detail ? JSON.parse(e.dry_run_detail) : null,
      timestamp: e.created_at,
    })).filter(e => e.result);
  } catch { results.value = []; }
  finally { loading.value = false; }
}

onMounted(loadResults);
defineExpose({ loadResults });
</script>

<style scoped>
.agent-dryrun-panel { font-size: 0.8125rem; }
.agent-dryrun-loading, .agent-dryrun-empty { padding: 1rem; color: var(--text-muted, #888); text-align: center; }
.agent-dryrun-list { display: flex; flex-direction: column; gap: 0.5rem; }
.agent-dryrun-item { padding: 0.625rem 0.75rem; border-radius: 0.5rem; border: 1px solid var(--border, #333); background: var(--surface, #1a1a2e); }
.agent-dryrun-item.tone-pass { border-left: 3px solid #10b981; }
.agent-dryrun-item.tone-warn { border-left: 3px solid #f59e0b; }
.agent-dryrun-item.tone-fail { border-left: 3px solid #ef4444; }
.agent-dryrun-item.tone-skip { border-left: 3px solid #6b7280; }
.agent-dryrun-header { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.25rem; }
.agent-dryrun-badge { font-size: 0.6875rem; padding: 0.125rem 0.375rem; border-radius: 0.25rem; font-weight: 600; text-transform: uppercase; }
.badge-pass { background: #10b98120; color: #10b981; }
.badge-warn { background: #f59e0b20; color: #f59e0b; }
.badge-fail { background: #ef444420; color: #ef4444; }
.badge-skip { background: #6b728020; color: #6b7280; }
.agent-dryrun-tool { font-size: 0.8125rem; }
.agent-dryrun-time { margin-left: auto; font-size: 0.6875rem; color: var(--text-muted, #888); }
.agent-dryrun-reason { margin: 0; color: var(--text-secondary, #aaa); line-height: 1.4; }
.agent-dryrun-details { margin-top: 0.375rem; }
.agent-dryrun-details summary { cursor: pointer; font-size: 0.75rem; color: var(--accent, #10b981); }
.agent-dryrun-details pre { margin-top: 0.25rem; padding: 0.5rem; background: var(--bg-deep, #111); border-radius: 0.25rem; font-size: 0.6875rem; overflow-x: auto; max-height: 200px; }
</style>

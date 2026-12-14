<template>
  <div class="knowledge-panel">
    <div class="knowledge-header">
      <span class="knowledge-title">{{ tUi("运维知识库") }}</span>
      <button class="text-xs text-emerald-400 hover:text-emerald-300" @click="showAddForm = true">{{ tUi("+ 新增") }}</button>
    </div>

    <!-- Add form -->
    <div v-if="showAddForm" class="knowledge-form">
      <input v-model="form.patternKey" :placeholder="tUi('模式标识 (如 oom_restart_nginx)')" class="kf-input" />
      <select v-model="form.problemType" class="kf-input">
        <option value="">{{ tUi('问题类型') }}</option>
        <option v-for="pt in problemTypes" :key="pt" :value="pt">{{ pt }}</option>
      </select>
      <input v-model="form.symptomsText" :placeholder="tUi('症状关键词 (逗号分隔)')" class="kf-input" />
      <textarea v-model="form.fixActionsText" :placeholder="tUi('修复步骤 (每行一步)')" class="kf-input kf-textarea" rows="3"></textarea>
      <div class="kf-actions">
        <button class="btn-primary btn-sm" :disabled="saving" @click="saveKnowledge">{{ saving ? tUi("保存中…") : tUi("保存") }}</button>
        <button class="btn-secondary btn-sm" @click="showAddForm = false">{{ tUi("取消") }}</button>
      </div>
    </div>

    <!-- Loading / Error / Empty -->
    <div v-if="loading" class="knowledge-state">{{ tUi("加载中…") }}</div>
    <div v-else-if="error" class="knowledge-state knowledge-error">{{ error }}</div>
    <div v-else-if="!items.length" class="knowledge-state">{{ tUi("暂无运维知识。AI 执行操作后会自动积累，也可手动添加。") }}</div>

    <!-- Knowledge list -->
    <div v-else class="knowledge-list">
      <div v-for="item in items" :key="item.id" class="knowledge-item">
        <div class="ki-header">
          <span class="ki-type-badge">{{ tUi(problemTypeLabel(item.problem_type)) }}</span>
          <span class="ki-pattern">{{ item.pattern_key }}</span>
          <button class="ki-delete" :title="tUi('删除')" @click="removeItem(item.id)">✕</button>
        </div>
        <div class="ki-stats">
          <span class="ki-rate" :class="rateClass(item)">{{ successRate(item) }}%</span>
          <span class="ki-counts">{{ tUi("成功 {0} / 失败 {1}", [item.success_count, item.failure_count]) }}</span>
          <span v-if="item.scope !== 'global'" class="ki-scope">{{ item.scope }}{{ item.scope_id ? ':' + item.scope_id : '' }}</span>
        </div>
        <div v-if="parseKeywords(item).length" class="ki-keywords">
          <span v-for="kw in parseKeywords(item)" :key="kw" class="kw-tag">{{ kw }}</span>
        </div>
        <div v-if="parseFixActions(item).length" class="ki-fixes">
          <div class="ki-section-label">{{ tUi("修复步骤") }}:</div>
          <ol class="ki-steps">
            <li v-for="(step, i) in parseFixActions(item).slice(-3)" :key="i">{{ stepLabel(step) }}</li>
          </ol>
        </div>
        <div class="ki-feedback">
          <button class="fb-btn fb-accept" :title="tUi('有效')" @click="feedback(item.id, true)">👍</button>
          <button class="fb-btn fb-reject" :title="tUi('无效')" @click="feedback(item.id, false)">👎</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { msg as tUi } from '../../i18n/index.js';
import { api } from '../../api/client.js';

const loading = ref(false);
const error = ref('');
const items = ref([]);
const showAddForm = ref(false);
const saving = ref(false);

const problemTypes = [
  'oom', 'crash', 'unhealthy', 'disk_full', 'slow_response',
  'service_restart', 'service_start', 'service_stop',
  'container_restart', 'container_cleanup',
  'memory_pressure', 'diagnostic_read', 'general_mutation',
];

const form = ref({ patternKey: '', problemType: '', symptomsText: '', fixActionsText: '' });

async function loadItems() {
  loading.value = true;
  error.value = '';
  try {
    const data = await api.listKnowledge(100);
    items.value = data.items || [];
  } catch (e) {
    error.value = e.message || tUi('加载失败');
  } finally {
    loading.value = false;
  }
}

async function saveKnowledge() {
  if (!form.value.patternKey || !form.value.problemType) return;
  saving.value = true;
  try {
    await api.createKnowledge({
      patternKey: form.value.patternKey,
      problemType: form.value.problemType,
      symptomKeywords: form.value.symptomsText.split(',').map(s => s.trim()).filter(Boolean),
      fixActions: form.value.fixActionsText.split('\n').map(s => s.trim()).filter(Boolean).map(s => ({ tool: 'manual', description: s })),
    });
    showAddForm.value = false;
    form.value = { patternKey: '', problemType: '', symptomsText: '', fixActionsText: '' };
    await loadItems();
  } catch (e) {
    error.value = e.message || tUi('保存失败');
  } finally {
    saving.value = false;
  }
}

async function feedback(id, accepted) {
  try {
    await api.knowledgeFeedback(id, accepted);
    const item = items.value.find(k => k.id === id);
    if (item) {
      if (accepted) item.success_count++;
      else item.failure_count++;
    }
  } catch { /* ignore */ }
}

async function removeItem(id) {
  try {
    await api.deleteKnowledge(id);
    items.value = items.value.filter(k => k.id !== id);
  } catch { /* ignore */ }
}

function parseKeywords(item) {
  try { return JSON.parse(item.symptom_keywords || '[]'); } catch { return []; }
}
function parseFixActions(item) {
  try { return JSON.parse(item.fix_actions || '[]'); } catch { return []; }
}
function successRate(item) {
  const total = item.success_count + item.failure_count;
  return total > 0 ? Math.round((item.success_count / total) * 100) : 50;
}
function rateClass(item) {
  const r = successRate(item);
  if (r >= 80) return 'rate-high';
  if (r >= 50) return 'rate-mid';
  return 'rate-low';
}
function problemTypeLabel(pt) {
  const map = {
    oom: 'OOM', crash: '崩溃', unhealthy: '不健康', disk_full: '磁盘满',
    slow_response: '响应慢', service_restart: '重启服务', service_start: '启动服务',
    service_stop: '停止服务', container_restart: '重启容器', container_cleanup: '清理容器',
    memory_pressure: '内存压力', diagnostic_read: '诊断读取', general_mutation: '通用变更',
  };
  return map[pt] || pt;
}
function stepLabel(step) {
  if (typeof step === 'string') return step;
  if (step.description) return step.description;
  if (step.tool) return step.tool + (step.params?.service ? ` (${step.params.service})` : '');
  return JSON.stringify(step);
}

onMounted(loadItems);
</script>

<style scoped>
.knowledge-panel { padding: 12px; font-size: 13px; }
.knowledge-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.knowledge-title { font-weight: 600; color: var(--ui-text); }
.knowledge-state { padding: 20px; text-align: center; color: var(--ui-muted); }
.knowledge-error { color: var(--danger); }

.knowledge-form { display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px; padding: 10px; background: rgba(var(--ui-ink-rgb), 0.05); border-radius: 6px; }
.kf-input { width: 100%; padding: 6px 8px; background: var(--ui-bg, #1a1a2e); border: 1px solid rgba(var(--ui-ink-rgb), 0.15); border-radius: 4px; color: var(--ui-text); font-size: 12px; }
.kf-textarea { resize: vertical; min-height: 60px; }
.kf-actions { display: flex; gap: 8px; }

.knowledge-list { display: flex; flex-direction: column; gap: 10px; }
.knowledge-item { padding: 10px; background: rgba(var(--ui-ink-rgb), 0.04); border-radius: 6px; border-left: 3px solid var(--accent, #10b981); }
.ki-header { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.ki-type-badge { font-size: 11px; padding: 2px 6px; border-radius: 3px; background: rgba(16,185,129,0.15); color: #10b981; font-weight: 500; }
.ki-pattern { font-family: monospace; font-size: 12px; color: var(--ui-text); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ki-delete { background: none; border: none; color: var(--ui-muted); cursor: pointer; font-size: 14px; padding: 0 4px; }
.ki-delete:hover { color: var(--danger); }

.ki-stats { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 12px; }
.ki-rate { font-weight: 600; padding: 1px 5px; border-radius: 3px; }
.rate-high { color: #10b981; background: rgba(16,185,129,0.1); }
.rate-mid { color: #f59e0b; background: rgba(245,158,11,0.1); }
.rate-low { color: #ef4444; background: rgba(239,68,68,0.1); }
.ki-counts { color: var(--ui-muted); }
.ki-scope { font-size: 11px; padding: 1px 5px; border-radius: 3px; background: rgba(var(--ui-ink-rgb), 0.08); color: var(--ui-muted); }

.ki-keywords { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 6px; }
.kw-tag { font-size: 11px; padding: 2px 6px; background: rgba(var(--ui-ink-rgb), 0.08); border-radius: 3px; color: var(--ui-muted); }

.ki-fixes { margin-bottom: 6px; }
.ki-section-label { font-size: 11px; color: var(--ui-muted); margin-bottom: 4px; }
.ki-steps { margin: 0; padding-left: 18px; font-size: 12px; color: var(--ui-text); }
.ki-steps li { margin-bottom: 2px; }

.ki-feedback { display: flex; gap: 6px; }
.fb-btn { background: none; border: 1px solid rgba(var(--ui-ink-rgb), 0.1); border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 14px; }
.fb-btn:hover { border-color: var(--accent, #10b981); }
</style>

<template>
  <div class="service-context-panel">
    <div v-if="loading" class="loading-state">{{ tUi("加载中...") }}</div>
    <div v-else-if="error" class="error-state">{{ error }}</div>
    <div v-else-if="!services.length" class="empty-state">{{ tUi("暂无服务元数据") }}</div>
    <div v-else class="service-list">
      <div v-for="svc in services" :key="svc.name" class="service-item">
        <div class="service-header">
          <span class="importance-icon">{{ {critical:'🔴',high:'🟠',normal:'🟢',low:'⚪'}[svc.importance] }}</span>
          <span class="service-name">{{ svc.name }}</span>
          <span class="importance-label">{{ tUi(svc.importance) }}</span>
        </div>
        <div v-if="svc.businessDesc" class="service-desc">{{ svc.businessDesc }}</div>
        <div v-if="svc.dependencies.length" class="service-deps">
          <span class="deps-label">{{ tUi("依赖") }}:</span>
          <span v-for="dep in svc.dependencies" :key="dep" class="dep-tag">{{ dep }}</span>
        </div>
        <div v-if="svc.dependents.length" class="service-deps">
          <span class="deps-label">{{ tUi("被依赖") }}:</span>
          <span v-for="dep in svc.dependents" :key="dep" class="dep-tag">{{ dep }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, watch } from 'vue';
import { msg as tUi } from '../../i18n/index.js';
import { api } from '../../api/client.js';

const props = defineProps({
  projectId: { type: String, required: true }
});

const loading = ref(false);
const error = ref('');
const services = ref([]);

async function loadServices() {
  if (!props.projectId) return;
  loading.value = true;
  error.value = '';
  try {
    const data = await api.getServiceMetadata(props.projectId);
    services.value = data.services || [];
  } catch (e) {
    error.value = e.message || tUi("加载失败");
  } finally {
    loading.value = false;
  }
}

onMounted(loadServices);
watch(() => props.projectId, loadServices);
</script>

<style scoped>
.service-context-panel {
  padding: 12px;
  font-size: 13px;
}
.loading-state, .error-state, .empty-state {
  padding: 20px;
  text-align: center;
  color: var(--ui-muted);
}
.error-state { color: var(--danger); }
.service-list { display: flex; flex-direction: column; gap: 12px; }
.service-item {
  padding: 10px;
  background: rgba(var(--ui-ink-rgb), 0.05);
  border-radius: 6px;
  border-left: 3px solid transparent;
}
.service-item:has(.importance-icon:text("🔴")) { border-left-color: #ef4444; }
.service-item:has(.importance-icon:text("🟠")) { border-left-color: #f97316; }
.service-item:has(.importance-icon:text("🟢")) { border-left-color: #22c55e; }
.service-item:has(.importance-icon:text("⚪")) { border-left-color: #9ca3af; }
.service-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.importance-icon { font-size: 14px; }
.service-name { font-weight: 600; color: var(--ui-text); }
.importance-label {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 3px;
  background: rgba(var(--ui-ink-rgb), 0.1);
  color: var(--ui-muted);
}
.service-desc {
  font-size: 12px;
  color: var(--ui-muted);
  margin-bottom: 6px;
  line-height: 1.4;
}
.service-deps {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
}
.deps-label { color: var(--ui-muted); }
.dep-tag {
  padding: 2px 6px;
  background: rgba(var(--ui-ink-rgb), 0.08);
  border-radius: 3px;
  font-size: 11px;
}
</style>

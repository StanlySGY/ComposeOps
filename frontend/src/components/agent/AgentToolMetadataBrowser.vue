<template>
  <div class="agent-tool-meta" :aria-label="tUi('工具元数据浏览器')">
    <div class="agent-tool-meta-search">
      <input v-model="searchQuery" type="text" :placeholder="tUi('搜索工具…')" class="agent-tool-meta-input" />
    </div>
    <div v-if="loading" class="agent-tool-meta-loading">{{ tUi("加载中…") }}</div>
    <div v-else class="agent-tool-meta-groups">
      <div v-for="(group, groupName) in filteredGroups" :key="groupName" class="agent-tool-meta-group">
        <h5 class="agent-tool-meta-group-title">{{ tUi(groupName) }} ({{ group.length }})</h5>
        <div class="agent-tool-meta-grid">
          <div v-for="tool in group" :key="tool.name" class="agent-tool-meta-card" @click="selectTool(tool)">
            <span class="agent-tool-meta-icon">{{ tool.icon || '🔧' }}</span>
            <div class="agent-tool-meta-info">
              <strong>{{ tool.name }}</strong>
              <span class="agent-tool-meta-tags">
                <em v-for="tag in (tool.tags || []).slice(0, 3)" :key="tag">{{ tag }}</em>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Detail drawer -->
    <div v-if="selected" class="agent-tool-meta-detail" @click.self="selected = null">
      <div class="agent-tool-meta-detail-content">
        <button class="agent-tool-meta-close" @click="selected = null">×</button>
        <h4>{{ selected.name }}</h4>
        <p v-if="selected.exampleUsage" class="agent-tool-meta-example">{{ tUi("示例") }}: {{ selected.exampleUsage }}</p>
        <div class="agent-tool-meta-fields">
          <div><strong>{{ tUi("图标") }}:</strong> {{ selected.icon }}</div>
          <div><strong>{{ tUi("标签") }}:</strong> {{ (selected.tags || []).join(', ') }}</div>
          <div v-if="selected.criticality"><strong>{{ tUi("关键性") }}:</strong> {{ selected.criticality }}</div>
          <div v-if="selected.docUrl"><strong>{{ tUi("文档") }}:</strong> {{ selected.docUrl }}</div>
        </div>
        <div v-if="relatedTools.length" class="agent-tool-meta-related">
          <strong>{{ tUi("相关工具") }}:</strong>
          <span v-for="r in relatedTools" :key="r.name" class="agent-tool-meta-related-item" @click="selectTool(r)">{{ r.name }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { msg as tUi } from '../../i18n/index.js';
import { api } from '../../api/client.js';

const tools = ref([]);
const grouped = ref({});
const loading = ref(false);
const searchQuery = ref('');
const selected = ref(null);
const relatedTools = ref([]);

const filteredGroups = computed(() => {
  if (!searchQuery.value) return grouped.value;
  const q = searchQuery.value.toLowerCase();
  const result = {};
  for (const [key, items] of Object.entries(grouped.value)) {
    const matched = items.filter(t => t.name.toLowerCase().includes(q) || (t.tags || []).some(tag => tag.includes(q)));
    if (matched.length) result[key] = matched;
  }
  return result;
});

async function loadTools() {
  loading.value = true;
  try {
    const { data } = await api.get('/ai/agent/tools/metadata');
    tools.value = data.tools || [];
    grouped.value = data.grouped || {};
  } catch { tools.value = []; grouped.value = {}; }
  finally { loading.value = false; }
}

async function selectTool(tool) {
  selected.value = tool;
  try {
    const { data } = await api.get(`/ai/agent/tools/metadata/${tool.name}`);
    relatedTools.value = data.relatedTools?.map(n => ({ name: n })) || [];
  } catch { relatedTools.value = []; }
}

onMounted(loadTools);
defineExpose({ loadTools });
</script>

<style scoped>
.agent-tool-meta { font-size: 0.8125rem; }
.agent-tool-meta-search { margin-bottom: 0.75rem; }
.agent-tool-meta-input { width: 100%; padding: 0.5rem 0.75rem; border-radius: 0.375rem; border: 1px solid var(--border, #333); background: var(--surface, #1a1a2e); color: var(--text, #eee); font-size: 0.8125rem; }
.agent-tool-meta-loading { padding: 1rem; color: var(--text-muted, #888); text-align: center; }
.agent-tool-meta-group { margin-bottom: 1rem; }
.agent-tool-meta-group-title { margin: 0 0 0.5rem; font-size: 0.75rem; color: var(--text-muted, #888); text-transform: uppercase; letter-spacing: 0.05em; }
.agent-tool-meta-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 0.5rem; }
.agent-tool-meta-card { display: flex; align-items: center; gap: 0.5rem; padding: 0.5rem 0.625rem; border-radius: 0.5rem; border: 1px solid var(--border, #333); background: var(--surface, #1a1a2e); cursor: pointer; transition: border-color 0.15s; }
.agent-tool-meta-card:hover { border-color: var(--accent, #10b981); }
.agent-tool-meta-icon { font-size: 1.25rem; }
.agent-tool-meta-info { display: flex; flex-direction: column; gap: 0.125rem; overflow: hidden; }
.agent-tool-meta-info strong { font-size: 0.75rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-tool-meta-tags { display: flex; gap: 0.25rem; flex-wrap: wrap; }
.agent-tool-meta-tags em { font-style: normal; font-size: 0.625rem; padding: 0.0625rem 0.25rem; border-radius: 0.1875rem; background: #ffffff10; color: var(--text-muted, #888); }
.agent-tool-meta-detail { position: fixed; inset: 0; z-index: 55; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,0.6); }
.agent-tool-meta-detail-content { position: relative; max-width: 480px; width: 90%; padding: 1.25rem; border-radius: 0.75rem; background: var(--surface, #1a1a2e); border: 1px solid var(--border, #333); }
.agent-tool-meta-close { position: absolute; top: 0.5rem; right: 0.75rem; border: none; background: none; color: var(--text-muted, #888); font-size: 1.25rem; cursor: pointer; }
.agent-tool-meta-example { margin: 0.5rem 0; padding: 0.5rem; border-radius: 0.375rem; background: #ffffff08; font-size: 0.75rem; color: var(--text-secondary, #aaa); }
.agent-tool-meta-fields { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.75rem; }
.agent-tool-meta-related { margin-top: 0.75rem; font-size: 0.75rem; }
.agent-tool-meta-related-item { display: inline-block; margin: 0.125rem 0.25rem; padding: 0.125rem 0.375rem; border-radius: 0.25rem; background: #ffffff10; cursor: pointer; }
.agent-tool-meta-related-item:hover { background: var(--accent, #10b98120); }
</style>

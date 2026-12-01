<template>
  <div class="aggregate-line group" :class="{ 'line-error': isError }">
    <span v-if="containerName" class="container-badge" :class="badgeClass">{{ containerName }}</span>
    <span v-if="ts" class="line-ts">{{ shortTs }}</span>
    <template v-if="jsonState !== null">
      <pre class="json-block" :class="{ open: jsonOpen }">{{ jsonText }}</pre>
      <button class="json-toggle" :aria-expanded="jsonOpen" :aria-label="tUi(&quot;{0} JSON 日志：{1}&quot;, [jsonOpen ? tUi(&quot;折叠&quot;) : tUi(&quot;展开&quot;), text.slice(0, 80)])" @click="toggleJson">{{ jsonOpen ? tUi("折叠") : tUi("展开") }}</button>
    </template>
    <template v-else>
      <span v-if="levelBadge" class="level-badge" :class="levelBadgeClass">{{ levelBadge }}</span>
      <!-- highlighted 先完整转义原始日志,仅插入固定 mark 标签后展示。 -->
      <!-- eslint-disable-next-line vue/no-v-html -->
      <span class="line-data" :class="levelClass" v-html="highlighted"></span>
    </template>
  </div>
</template>

<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { computed, ref } from 'vue';
import { hashColor } from '../../lib/log-colors.js';

// 单容器日志流的帧里没有 containerName,由调用方补一个 fallbackName,徽章颜色仍按名字哈希取色。
const props = defineProps({
  line: { type: Object, required: true },
  fallbackName: { type: String, default: '' },
  expanded: { type: Boolean, default: undefined },
});
const emit = defineEmits(['toggle-json']);
const localExpanded = ref(false);
const jsonOpen = computed(() => props.expanded ?? localExpanded.value);
function toggleJson() {
  localExpanded.value = !jsonOpen.value;
  emit('toggle-json', localExpanded.value);
}

const containerName = computed(() => props.line.containerName || props.fallbackName || '');
const badgeClass = computed(() => hashColor(containerName.value));

const text = computed(() => String(props.line.data || ''));
const level = computed(() => props.line.level || (/(error|exception|fatal|crash|panic|failed)/i.test(text.value) ? 'error' : /(warn|deprecat)/i.test(text.value) ? 'warn' : 'info'));
const isError = computed(() => level.value === 'error');
const levelClass = computed(() => {
  if (props.line.type === 'stderr' || level.value === 'error') return 'text-status-error';
  if (level.value === 'warn') return 'text-status-warn';
  return 'text-surface-200';
});
const levelBadge = computed(() => level.value === 'error' ? 'ERROR' : level.value === 'warn' ? 'WARN' : '');
const levelBadgeClass = computed(() => level.value === 'error' ? 'bg-status-error/15 text-status-error border-status-error/40' : 'bg-status-warn/15 text-status-warn border-status-warn/40');
const ts = computed(() => props.line.ts || null);
const shortTs = computed(() => {
  if (!ts.value) return '';
  // RFC3339 → HH:mm:ss
  return /T(\d{2}:\d{2}:\d{2})/.exec(ts.value)?.[1] || ts.value;
});

const jsonState = computed(() => {
  const trimmed = text.value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    JSON.parse(trimmed);
    return trimmed;
  } catch {
    return null;
  }
});
const jsonText = computed(() => {
  if (jsonState.value === null) return '';
  return jsonOpen.value
    ? JSON.stringify(JSON.parse(jsonState.value), null, 2)
    : jsonState.value.slice(0, 240);
});
const highlighted = computed(() => {
  // 简单关键字高亮(避免 XSS:仅替换缩放模式,用 innerHTML 但关键字为固定字符串)
  const escaped = text.value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return escaped.replace(/(error|exception|fatal|crash|panic|failed|warn|deprecat)/gi, '<mark class="log-mark">$1</mark>');
});
</script>

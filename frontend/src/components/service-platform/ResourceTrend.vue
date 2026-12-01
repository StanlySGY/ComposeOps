<template>
  <figure class="resource-trend">
    <figcaption>
      {{ label }}<span>{{ latest }}</span>
    </figcaption>
    <svg
      v-if="points.length > 1"
      viewBox="0 0 360 70"
      role="img"
      :aria-label="tUi(&quot;{0}最近趋势&quot;, [label])"
      preserveAspectRatio="none"
    >
      <path :d="line" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" />
    </svg>
    <p v-else>{{ tUi("等待有效采样") }}</p>
  </figure>
</template>
<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { computed } from 'vue';
const props = defineProps({
  values: { type: Array, default: () => [] },
  label: { type: String, required: true },
  format: { type: Function, default: (n) => String(n) },
});
const points = computed(() => props.values.filter(Number.isFinite));
const latest = computed(() => (points.value.length ? props.format(points.value.at(-1)) : '—'));
const line = computed(() => {
  const max = Math.max(...points.value, 1);
  return points.value
    .map((n, i) => `${i ? 'L' : 'M'}${(i / (points.value.length - 1)) * 360},${66 - (n / max) * 60}`)
    .join(' ');
});
</script>
<style scoped>
.resource-trend {
  border: 1px solid var(--line-subtle);
  border-radius: 8px;
  padding: 14px;
  margin: 14px 0;
  color: var(--color-status-ok);
}
figcaption {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-soft);
  margin-bottom: 12px;
}
svg {
  display: block;
  width: 100%;
  height: 70px;
}
p {
  font-size: 12px;
  padding: 12px 0;
  color: var(--text-soft);
}
</style>

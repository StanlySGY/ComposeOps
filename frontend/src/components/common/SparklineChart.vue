<template>
  <svg class="sparkline" :width="width" :height="height" :viewBox="`0 0 ${width} ${height}`" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient :id="cpuGradientId" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#6366f1" stop-opacity="0.9" />
        <stop offset="100%" stop-color="#6366f1" stop-opacity="0.05" />
      </linearGradient>
      <linearGradient :id="memGradientId" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--ok)" stop-opacity="0.9" />
        <stop offset="100%" stop-color="var(--ok)" stop-opacity="0.05" />
      </linearGradient>
    </defs>
    <template v-for="(segment, index) in cpuPaths" :key="`cpu-${index}`">
      <path :d="segment.area" :fill="`url(#${cpuGradientId})`" class="spark-area" />
      <path :d="segment.line" fill="none" :stroke="alertCpu ? 'var(--danger)' : 'var(--color-indigo-400)'" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
    </template>
    <template v-for="(segment, index) in memPaths" :key="`mem-${index}`">
      <path :d="segment.area" :fill="`url(#${memGradientId})`" class="spark-area" />
      <path :d="segment.line" fill="none" :stroke="alertMem ? 'var(--danger)' : 'var(--ok)'" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
    </template>
  </svg>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  cpu: { type: Array, default: () => [] },
  mem: { type: Array, default: () => [] },
  width: { type: Number, default: 72 },
  height: { type: Number, default: 22 },
  cpuThreshold: { type: Number, default: 85 },
  memThreshold: { type: Number, default: 90 },
});
const uid = Math.random().toString(36).slice(2, 8);
const cpuGradientId = `spark-cpu-${uid}`;
const memGradientId = `spark-mem-${uid}`;
const padX = 1;
const padY = 2;

const cpuPaths = computed(() => buildPaths(props.cpu));
const memPaths = computed(() => buildPaths(props.mem));
const valid = value => typeof value === 'number' && Number.isFinite(value);
const alertCpu = computed(() => props.cpu.some(v => valid(v) && v >= props.cpuThreshold));
const alertMem = computed(() => props.mem.some(v => valid(v) && v >= props.memThreshold));

function buildPaths(values) {
  if (!values || values.length < 2) return [];
  const width = props.width;
  const height = props.height;
  const known = values.filter(valid);
  const max = Math.max(...known, 1);
  const min = Math.min(...known, 0);
  const range = Math.max(max - min, 1);
  const segments = []; let points = [];
  const finish = () => { if (points.length >= 2) segments.push(points); points = []; };
  values.forEach((value, index) => {
    if (!valid(value)) { finish(); return; }
    const x = padX + (width - padX * 2) * (index / (values.length - 1));
    const y = height - padY - (height - padY * 2) * ((value - min) / range);
    points.push({ x: x.toFixed(1), y: y.toFixed(1) });
  });
  finish();
  return segments.map(segment => {
    const line = segment.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`).join(' ');
    return { line, area: `${line} L${segment.at(-1).x},${height - padY} L${segment[0].x},${height - padY} Z` };
  });
}
</script>

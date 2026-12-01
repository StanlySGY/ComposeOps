<template>
  <section class="section-panel p-4" :aria-label='tUi("AI 值守概况")'>
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div><h2 class="flex items-center gap-2 text-sm font-semibold"><ShieldCheck class="h-4 w-4 text-status-ok" />{{ tUi("AI 值守") }}</h2><p class="mt-1 text-xs text-surface-400">{{ tUi(summary) }}</p></div>
      <router-link to="/oncall?from=dashboard" class="btn-secondary btn-sm">{{ tUi("查看故障与恢复") }}<ArrowUpRight class="h-3.5 w-3.5" /></router-link>
    </div>
    <p v-if="failed && attention.length" class="mt-3 text-xs text-status-warn">{{ tUi("下列为上次读取的故障快照，最新状态尚未确认。") }}</p>
    <div v-if="attention.length" class="mt-3 grid gap-2 lg:grid-cols-3">
      <router-link v-for="item in attention" :key="item.id" :to="{ path: '/oncall', query: { incident: item.id, from: 'dashboard' } }" class="min-w-0 rounded-lg border border-surface-800 p-3 hover:bg-surface-800/40">
        <div class="flex justify-between gap-2 text-xs"><strong class="truncate">{{ item.projectName }}</strong><span class="shrink-0" :class="incidentStatusTone(item.status)">{{ tUi(incidentStatusLabel(item.status)) }}</span></div><p class="mt-1 truncate text-xs text-surface-400">{{ tUi(item.title) }}</p>
      </router-link>
    </div>
  </section>
</template>
<script setup>
import { msg as tUi } from '../i18n/index.js';

import { ref, computed, onMounted, onActivated, onDeactivated, onBeforeUnmount, nextTick } from 'vue';
import { ShieldCheck, ArrowUpRight } from 'lucide-vue-next';
import { api } from '../api/client.js';
import { incidentStatusLabel, incidentStatusTone } from '../lib/incidents.js';
import { onAuthEpochChange } from '../lib/auth-context.js';
const stats = ref({});
const incidents = ref([]), loading = ref(true), failed = ref(false), running = ref(false);
const last = ref({}), observedNow = ref(Date.now());
const open = computed(() => incidents.value.filter(item => !item.resolvedAt && !item.closedAt));
const attention = computed(() => open.value.slice(0, 3));
const fresh = computed(() => !last.value.error && !last.value.failures && observedNow.value - Date.parse(last.value.checkedAt) < 60000);
const summary = computed(() => loading.value ? '正在读取值守状态…' : failed.value ? '值守数据暂不可用，可进入工作台重试。'
  : !running.value ? '值守尚未运行，进入工作台查看状态。' : !fresh.value ? '观测已过期或不完整，进入工作台核对最近证据。'
    : `${stats.value.open ?? open.value.length} 个待处理故障 · ${stats.value.approvals ?? open.value.filter(item => item.status === 'awaiting_approval').length} 项等待审批 · ${stats.value.resolved ?? incidents.value.filter(item => item.resolvedAt).length} 项已验证恢复`);
let timer, active = false, controller, version = 0, pending = false;
async function load() {
  observedNow.value = Date.now();
  if (!active || pending) return;
  const current = ++version; controller?.abort(); controller = new AbortController();
  pending = true;
  try {
    const data = await api.getIncidents({ limit: 100 }, controller.signal);
    if (active && current === version) {
      if (!Array.isArray(data?.incidents) || data.incidents.some(item => !item || typeof item.id !== 'string' || typeof item.title !== 'string')) throw new Error('故障列表不完整');
      incidents.value = data.incidents; stats.value = data.stats || {}; failed.value = false; running.value = !!data.observer?.running; last.value = data.observer?.last || {};
    }
  } catch { if (active && current === version) failed.value = true; }
  finally { if (active && current === version) { loading.value = false; pending = false; } }
}
function start() { if (active) return; active = true; void load(); timer = setInterval(load, 15000); }
function clearContext() { version++; controller?.abort(); pending = false; incidents.value = []; stats.value = {}; last.value = {}; running.value = failed.value = false; loading.value = true; }
function stop() { active = false; clearInterval(timer); clearContext(); }
const stopAuth = onAuthEpochChange(() => { clearContext(); const current = version; void nextTick(() => { if (active && current === version) void load(); }); });
onMounted(start); onActivated(start); onDeactivated(stop); onBeforeUnmount(() => { stop(); stopAuth(); });
</script>

<template>
  <div class="relative host-switcher">
    <button ref="triggerRef" class="header-control host-switch" :title='tUi("切换 Docker 节点")' :aria-label="tUi('切换 Docker 节点') + '：' + (active?.name || tUi('选择节点'))" aria-describedby="active-host-status" :aria-expanded="open" :aria-controls="open ? 'docker-host-switcher-panel' : undefined" @click="toggle">
      <span class="header-status-dot" :data-state="active?.status || 'unknown'" aria-hidden="true"></span>
      <span class="host-name-short">{{ active?.type === 'local' ? tUi("本机") : (active?.name || tUi("节点")) }}</span>
      <span class="host-name">{{ active?.name || tUi("选择节点") }}</span>
      <ChevronDown class="header-chevron w-3 h-3" />
    </button>
    <span id="active-host-status" class="sr-only">{{ active?.name || tUi("未选择节点") }}，{{ active?.status === 'online' ? tUi("在线") : active?.status === 'offline' ? tUi("离线") : tUi("状态待确认") }}</span>
    <div v-if="open" class="fixed inset-0 z-[46]" @click="open = false"></div>
    <section v-if="open" id="docker-host-switcher-panel" class="host-dropdown z-[46]" role="group" aria-labelledby="docker-host-switcher-title">
      <header class="flex items-center justify-between border-b border-surface-800 px-3 py-2">
        <span id="docker-host-switcher-title" class="text-xs font-medium text-surface-300">{{ tUi("Docker 节点") }}</span>
        <button class="icon-btn" :title='tUi("刷新节点状态")' :aria-label='tUi("刷新节点状态")' :disabled="store.loading" @click="reload"><RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': store.loading }" /></button>
      </header>
      <div class="max-h-72 overflow-y-auto p-1.5">
        <template v-for="group in hostGroups" :key="group.id"><p class="px-3 pb-1 pt-3 text-xs text-muted">{{ tUi(group.label) }}</p>
        <button v-for="host in group.hosts" :key="host.id" class="host-item" :class="{ active: host.id === store.activeHostId }" :aria-current="host.id === store.activeHostId ? 'true' : undefined" @click="select(host)">
          <span class="w-2 h-2 rounded-full shrink-0" :class="host.status === 'online' ? 'bg-status-ok' : host.status === 'offline' ? 'bg-status-error' : 'bg-surface-500'"></span>
          <span class="min-w-0 flex-1 text-left">
            <strong class="block truncate text-sm font-medium text-surface-200">{{ host.name }}</strong>
            <small class="block truncate text-muted">{{ host.type === 'local' ? tUi("本机 Docker") : `${host.type.toUpperCase()} · ${host.host}:${host.port}` }}<template v-if="host.latencyMs"> · {{ host.latencyMs }}ms</template></small>
          </span>
          <CircleCheck v-if="host.id === store.activeHostId" class="w-4 h-4 shrink-0 text-status-ok" />
        </button>
        </template>
        <button class="host-item" @click="goManage">
          <Settings class="w-4 h-4 shrink-0 text-surface-400" />
          <span class="flex-1 text-left text-sm text-surface-300">{{ tUi("节点管理") }}</span>
        </button>
      </div>
    </section>
  </div>
</template>

<script setup>
import { hostSwitchLocation } from '../lib/deep-links.js';
import { msg as tUi } from '../i18n/index.js';

import { computed, onMounted, ref, watch } from 'vue';
import { useEscapeKey } from '../composables/useEscapeKey.js';
import { useRouter } from 'vue-router';
import { useHostsStore } from '../stores/hosts.js';
import { useToastStore } from '../stores/toast.js';
import { ChevronDown, CircleCheck, RefreshCw, Settings } from 'lucide-vue-next';

const store = useHostsStore();
const toast = useToastStore();
const router = useRouter();
const goManage = () => { open.value = false; router.push('/settings?tab=hosts'); };
const open = ref(false);
const triggerRef = ref(null);
let previousTriggerFocus = null;
watch(open, (isOpen) => {
  if (isOpen) {
    previousTriggerFocus = triggerRef.value || document.activeElement;
    return;
  }
  if (previousTriggerFocus?.isConnected) previousTriggerFocus.focus({ preventScroll: true });
  previousTriggerFocus = null;
});
const hostGroups = computed(() => [{ id: 'production', label: '生产组' }, { id: 'staging', label: '测试组' }, { id: 'edge', label: '边缘组' }].map(group => ({ ...group, hosts: store.hosts.filter(host => (host.group || 'production') === group.id) })).filter(group => group.hosts.length));
const active = computed(() => store.active);

async function toggle() {
  open.value = !open.value;
  if (open.value && !store.hosts.length) await reload();
}
async function reload() { await store.load().catch((e) => toast.error(e)); }
async function select(host) {
  if (host.id === store.activeHostId) { open.value = false; return; }
  try {
    await store.switchHost(host.id);
    const route = router.currentRoute.value;
    const location = hostSwitchLocation(route, host.id);
    if (location) await router.replace(location);
    toast.success(`已切换到节点 ${host.name},项目列表正在刷新`);
    open.value = false;
  } catch (e) {
    toast.error(e);
  }
}
useEscapeKey({ active: open, onClose: () => { open.value = false; }, layer: 'event' });
onMounted(() => { if (!store.hosts.length) void store.load(); });
</script>

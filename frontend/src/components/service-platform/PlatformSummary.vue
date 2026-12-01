<template>
  <section class="platform-overview section-panel">
    <header>
      <div>
        <h2>{{ tUi("统一服务运行") }}</h2>
        <p>{{ tUi("Docker、系统服务与主机进程") }}</p>
      </div>
      <router-link to="/service-platform" class="text-link">{{ tUi("全部服务 →") }}</router-link>
    </header>
    <div v-if="error" class="alert-error">{{ tUi(error) }}</div>
    <div class="summary-grid">
      <router-link v-for="item in items" :key="item.key" to="/service-platform"
        ><span>{{ tUi(item.label) }}</span
        ><strong>{{ data?.summary?.[item.key] ?? '—' }}</strong></router-link
      >
    </div>
    <div class="overview-lists">
      <div>
        <h3>{{ tUi("最近异常 / 待确认") }}</h3>
        <router-link v-for="s in attention" :key="s.id" :to="serviceLink(s)"
          ><span>{{ s.displayName }}</span
          ><small>{{ tUi(runtimeLabels[s.runtime]) }} · {{ tUi(statusLabels[s.status]) }}</small></router-link
        >
        <p v-if="!attention.length">{{ tUi("当前可见服务未发现异常") }}</p>
      </div>
      <div>
        <h3>{{ tUi("内存占用较高") }}</h3>
        <router-link v-for="s in resourceLeaders" :key="s.id" :to="serviceLink(s)"
          ><span>{{ s.displayName }}</span
          ><small>{{ bytes(s.resources.memoryBytes) }}</small></router-link
        >
      </div>
    </div>
    <footer>
      <span v-for="(r, i) in data?.runtimes || []" :key="i" :class="{ ready: r.status === 'ready' }"
        >● {{ tUi(runtimeLabels[r.runtime]) }} {{ r.scope === 'user' ? tUi("用户") : r.scope === 'system' ? tUi("系统") : '' }} ·
        {{ r.status === 'ready' ? tUi("已连接") : r.status === 'partial' ? tUi("部分可见") : tUi("未接入") }}</span
      >
    </footer>
  </section>
</template>
<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { computed } from 'vue';
import { useServicePlatform } from '../../composables/useServicePlatform.js';
import { runtimeLabels, statusLabels, bytes } from '../../lib/service-platform.js';
const { data, error } = useServicePlatform();
const items = [
  { key: 'total', label: '发现服务' },
  { key: 'managed', label: '已纳管' },
  { key: 'running', label: '运行中' },
  { key: 'attention', label: '需关注' },
];
const attention = computed(() =>
  (data.value?.services || []).filter((s) => ['failed', 'degraded', 'unknown'].includes(s.status)).slice(0, 4)
);
const resourceLeaders = computed(() =>
  (data.value?.services || [])
    .filter((s) => Number.isFinite(s.resources.memoryBytes))
    .sort((a, b) => b.resources.memoryBytes - a.resources.memoryBytes)
    .slice(0, 4)
);
const serviceLink = (s) => ({ path: '/service-platform', query: { service: s.id, hostId: s.hostId } });
</script>
<style scoped>
.overview-lists {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 24px;
  margin: 20px 0;
}
.overview-lists h3 {
  font-size: 12px;
  color: var(--text-soft);
  margin-bottom: 10px;
}
.overview-lists a {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  padding: 9px 0;
  border-bottom: 1px solid var(--line-subtle);
}
.overview-lists a span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.overview-lists small {
  white-space: nowrap;
  color: var(--text-soft);
}
@media (max-width: 600px) {
  .overview-lists {
    grid-template-columns: 1fr;
  }
}
.platform-overview {
  margin-bottom: 24px;
}
.platform-overview header {
  display: flex;
  justify-content: space-between;
  gap: 15px;
}
.platform-overview h2 {
  font-size: 16px;
  font-weight: 550;
}
.platform-overview p {
  font-size: 12px;
  color: var(--text-soft);
  margin-top: 5px;
}
.summary-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  margin: 22px 0;
  gap: 12px;
}
.summary-grid span {
  display: block;
  font-size: 11px;
  color: var(--text-soft);
}
.summary-grid strong {
  display: block;
  font-size: 28px;
  margin-top: 6px;
}
.platform-overview footer {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 10px;
  color: var(--text-soft);
}
.platform-overview .ready {
  color: var(--color-status-ok);
}
@media (max-width: 600px) {
  .summary-grid {
    grid-template-columns: 1fr 1fr;
  }
}
</style>

<template>
  <section class="section-panel p-4 sm:p-5 space-y-4" :aria-label="tUi('应用进度')">
    <div class="flex flex-wrap items-end gap-3">
      <label class="form-grid-label flex-1 min-w-0"><span>{{ tUi('选择应用与节点') }}</span><select class="input w-full" :value="selection" @change="select($event.target.value)"><option value="">{{ tUi('选择纳管应用') }}</option><option v-for="item in targets" :key="key(item)" :value="key(item)">{{ item.projectName }} · {{ item.hostId }}</option></select></label>
      <button class="btn-secondary" :disabled="loading" @click="reload">{{ tUi('刷新数据') }}</button>
    </div>
    <p v-if="error" class="alert-error" role="alert">{{ error }}</p>
    <p v-if="scope && !context && !error" class="text-sm text-surface-400" role="status">{{ tUi('正在核对应用范围…') }}</p>
    <template v-if="context && !error">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <p class="text-sm font-semibold break-all">{{ context.projectName }} · {{ context.hostId }}</p>
        <p class="text-xs text-surface-400">{{ tUi('最近读取') }}：<time :datetime="new Date(observedAt).toISOString()">{{ time(observedAt) }}</time> · {{ tUi('每 30 秒刷新') }}</p>
      </div>
      <p class="text-xs text-surface-400">{{ tUi('这里汇总当前配置与最近执行证据；待配置、读取失败和结果未知均保留。') }} {{ tUi('历史列表有数量限制，未读到记录不代表从未执行。') }}</p>
      <p v-if="stale" class="alert-error" role="status">{{ tUi('超过 60 秒未取得新数据，以下为上次读取的记录，请刷新核对。') }}</p>
      <p v-for="gap in gaps" :key="gap" class="text-sm text-status-warn" role="status">{{ tUi(gap) }}</p>
      <aside v-if="nextStep" class="rounded-lg border border-surface-600 bg-surface-800/50 p-4 flex flex-wrap items-center justify-between gap-3" :aria-label="tUi('建议先处理')">
        <div class="min-w-0"><p class="text-xs text-surface-400">{{ tUi('建议先处理') }}</p><p class="mt-1 text-sm break-words">{{ tUi(nextStep.title) }} · {{ tUi(nextStep.status) }}</p></div>
        <button v-if="nextStep.tone === 'unknown' && !nextStep.operationId" class="btn-secondary btn-sm" :disabled="loading" @click="reload">{{ tUi('重新读取证据') }}</button>
        <router-link v-else class="btn-secondary btn-sm" :to="location(nextStep)">{{ tUi(nextStep.operationId ? '核对原记录' : '前往核对与配置') }}</router-link>
      </aside>
      <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <article v-for="item in steps" :key="item.key" class="min-w-0 rounded-lg border border-surface-700 p-4 space-y-3" :aria-label="tUi(item.title)">
          <h3 class="font-semibold">{{ tUi(item.title) }}</h3><p class="text-sm" :class="tone(item)" role="status">{{ tUi(item.status) }}</p>
          <p v-if="item.coverage?.total" class="text-xs tabular-nums text-surface-300">{{ tUi(item.key === 'health' ? '{0} / {1} 个启用目标当前达标' : '{0} / {1} 个启用计划证据达标', [item.coverage.passed, item.coverage.total]) }}</p>
          <p class="text-xs leading-5 text-surface-400">{{ tUi(item.detail) }}</p>
          <p v-if="item.evidenceAt" class="text-xs text-surface-400">{{ tUi(item.key === 'backup' ? '备份快照时间' : '记录时间') }}：{{ time(item.evidenceAt) }}</p>
          <details v-if="item.evidence?.length" class="text-xs">
            <summary class="cursor-pointer text-link">{{ tUi('逐计划查看证据') }}</summary>
            <ul class="mt-3 space-y-3">
              <li v-for="entry in item.evidence" :key="entry.planId + ':' + (entry.operationId || '')" class="space-y-1 border-l-2 border-surface-600 pl-3 break-words">
                <p class="font-medium break-all">{{ entry.label }}<span v-if="entry.database"> / {{ entry.database }}</span> · {{ tUi('版本 {0}', [entry.version]) }}</p>
                <p :class="tone(entry)">{{ tUi(entry.status) }}</p>
                <p v-if="entry.outsideCurrentPlans" class="text-surface-400">{{ tUi('该计划已停用或未在当前列表中，未完成记录仍需核对。') }}</p>
                <p v-else-if="entry.recordVersion && entry.recordVersion !== entry.version" class="text-surface-400">{{ tUi('未完成记录来自版本 {0}', [entry.recordVersion]) }}</p>
                <p v-if="entry.evidenceAt" class="text-surface-400">{{ time(entry.evidenceAt) }}</p>
                <router-link v-if="entry.operationId" class="text-link inline-block" :to="location({ ...item, operationId: entry.operationId })">{{ tUi('核对原记录') }}</router-link>
              </li>
            </ul>
          </details>
          <router-link class="text-link text-sm" :to="location(item)">{{ tUi('查看与继续') }}</router-link>
        </article>
      </div>
      <div class="flex flex-wrap gap-3">
        <router-link class="btn-secondary btn-sm" :to="applicationLocation('onboarding', scope)">{{ tUi('接入向导') }}</router-link>
        <router-link class="btn-secondary btn-sm" :to="{ path: '/settings', query: { tab: 'notifications', from: 'reliability', returnTo: applicationReturn(scope) } }">{{ tUi('前往通知设置') }}</router-link>
        <button class="btn-secondary btn-sm" @click="askAgent">{{ tUi('交给 AI 分析与操作') }}</button>
      </div>
    </template>
  </section>
</template>
<script setup>
import { computed, ref, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue';
import { useRouter } from 'vue-router';
import { msg as tUi, currentLocale as uiLocale } from '../i18n/index.js';
import { api } from '../api/client.js';
import { applicationLocation, applicationReturn, matchesApplication } from '../lib/application-scope.js';
import { applicationJourney, nextApplicationStep } from '../lib/application-journey.js';
import { useAgentTaskPanel } from '../composables/useAgentTaskPanel.js';
import { useAgentConsole } from '../composables/useAgentConsole.js';
import { getAuthEpoch, onAuthEpochChange } from '../lib/auth-context.js';
const props = defineProps({ scope: { type: Object, default: null } });
const router = useRouter(), auth = ref(getAuthEpoch());
const targets = ref([]), context = ref(null), business = ref(null), releases = ref(null), gaps = ref([]), observedAt = ref(0);
const now = ref(Date.now());
const key = row => JSON.stringify([row.hostId, row.projectId]);
const selection = computed(() => props.scope ? key(props.scope) : '');
const steps = computed(() => applicationJourney(context.value, business.value, releases.value, now.value));
const nextStep = computed(() => nextApplicationStep(steps.value));
const stale = computed(() => observedAt.value && now.value - observedAt.value > 60000);
const time = value => new Date(value).toLocaleString(uiLocale(), { hour12: false });
const tone = item => ({ ok: 'text-status-ok', unknown: 'text-status-warn', warning: 'text-status-warn', running: 'text-sky-300', pending: 'text-surface-300' })[item.tone];
// Probe freshness and backup age must advance even while a refresh is pending.
let clock, active = false;
function tick() { now.value = Date.now(); }
function visibilityChanged() {
  clearInterval(clock);
  if (active && !document.hidden) { tick(); clock = setInterval(tick, 1000); }
}
function startClock() { if (active) return; active = true; document.addEventListener('visibilitychange', visibilityChanged); visibilityChanged(); }
function stopClock() { active = false; clearInterval(clock); document.removeEventListener('visibilitychange', visibilityChanged); }
onMounted(startClock); onActivated(startClock); onDeactivated(stopClock); onBeforeUnmount(stopClock);
const { openAgent } = useAgentConsole();
const stopAuth = onAuthEpochChange(value => { auth.value = value; });
onBeforeUnmount(stopAuth);
const { loading, error, reload } = useAgentTaskPanel({
  scope: () => auth.value + ':' + selection.value,
  interval: () => 30000,
  reset: () => { targets.value = []; context.value = business.value = releases.value = null; gaps.value = []; observedAt.value = 0; },
  read: async signal => {
    const scope = props.scope && { ...props.scope };
    const catalog = await api.getSreTargets(signal);
    signal.throwIfAborted();
    if (!Array.isArray(catalog?.targets)) throw new Error('项目目录响应不完整');
    if (!scope) return { targets: catalog.targets };
    if (!catalog.targets.some(row => matchesApplication(row, scope))) throw new Error('应用或节点不可用');
    const current = await api.getSreResource('onboarding/context?' + new URLSearchParams(scope), signal);
    signal.throwIfAborted();
    if (!matchesApplication(current, scope) || !Array.isArray(current.profiles) || !Array.isArray(current.recoveryPlans) || !current.notifications) throw new Error('应用范围响应不完整');
    const read = async (path, valid) => { const data = await api.getSreResource(path, signal); if (!valid(data)) throw new Error('记录响应不完整'); return data; };
    const results = await Promise.allSettled([
      read('business-recovery', value => Array.isArray(value?.backups) && Array.isArray(value?.runs)),
      read('releases', value => Array.isArray(value?.releases)),
      api.getSreProfiles(signal).then(value => { if (!Array.isArray(value?.profiles)) throw new Error('目标目录响应不完整'); return value.profiles; }),
    ]);
    current.profiles = current.profiles.map(profile => {
      const live = results[2].status === 'fulfilled' && results[2].value.find(row => row.id === profile.id && row.version === profile.version && matchesApplication(row, scope));
      return { ...profile, latest: live ? live.latest : null };
    });
    return { targets: catalog.targets, context: current, business: results[0].status === 'fulfilled' ? results[0].value : null,
      releases: results[1].status === 'fulfilled' ? results[1].value.releases : null,
      gaps: results.map((row, index) => row.status === 'rejected' ? ['业务恢复记录读取失败，请重新读取。', '发布记录读取失败，请重新读取。', '健康观测读取失败，请重新读取。'][index] : '').filter(Boolean) };
  },
  apply: value => { targets.value = value.targets; context.value = value.context || null; business.value = value.business || null; releases.value = value.releases || null; gaps.value = value.gaps || []; tick(); observedAt.value = now.value; },
});
function select(value) { const target = targets.value.find(row => key(row) === value); void router.push(applicationLocation('journey', target)); }
function location(item) { return applicationLocation(item.tab, props.scope, item.operationId ? { operationId: item.operationId } : {}); }
function askAgent() { if (context.value) openAgent({ page: '应用进度', hostId: context.value.hostId, projectId: context.value.projectId, projectName: context.value.projectName, serviceName: '', containerId: '', summary: context.value.projectName, state: JSON.stringify({ observedAt: observedAt.value, stale: !!stale.value, steps: steps.value, gaps: gaps.value }) }); }
</script>

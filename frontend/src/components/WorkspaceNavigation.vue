<template>
  <nav class="workspace-navigation" aria-label="页面导航" :aria-busy="loading">
    <div class="navigation-controls" role="group" aria-label="浏览历史">
      <button class="navigation-back" :disabled="!backTarget || loading" :aria-label="backLabel" :title="backLabel" @click="goBack">
        <ArrowLeft class="h-4 w-4" /><span>返回</span><span v-if="backTarget" class="navigation-back-name">{{ pageDetails(backTarget).label }}</span>
      </button>
      <button class="navigation-forward" :disabled="!forwardTarget || loading" :aria-label="forwardLabel" :title="forwardLabel" @click="router.forward()"><ArrowRight class="h-4 w-4" /></button>
    </div>
    <span class="navigation-divider" aria-hidden="true"></span>
    <ol class="navigation-breadcrumbs">
      <li class="navigation-home"><router-link to="/dashboard" aria-label="返回运维总览" title="运维总览"><House class="h-3.5 w-3.5" /></router-link><ChevronRight class="h-3 w-3" aria-hidden="true" /></li>
      <li v-if="parent && route.name !== 'dashboard'" class="navigation-parent"><router-link :to="parent.fullPath">{{ pageDetails(parent).label }}</router-link><ChevronRight class="h-3 w-3" aria-hidden="true" /></li>
      <li v-else-if="route.name !== 'dashboard'" class="navigation-parent"><span>{{ page.group }}</span><ChevronRight class="h-3 w-3" aria-hidden="true" /></li>
      <li class="navigation-current" aria-current="page" :title="page.label">{{ page.label }}</li>
    </ol>
    <ReturnLink :exclude-path="backTarget?.path" class="ml-auto hidden lg:block" />
    <span class="sr-only" role="status" aria-live="polite">{{ loading ? '正在打开页面' : page.label }}</span>
    <span v-if="loading" class="navigation-progress" aria-hidden="true"></span>
  </nav>
  <div v-if="navigationError" class="navigation-error" role="alert">
    <div class="min-w-0 flex-1">
      <p class="font-medium">未能打开「{{ navigationError.label }}」</p>
      <p class="mt-1 text-xs leading-5">页面加载失败。可重试打开，或在新标签页打开目标；未保存内容仍留在当前页面。</p>
    </div>
    <div class="navigation-error-actions">
      <button class="btn-secondary" :disabled="retrying || loading" @click="retryNavigation">{{ retrying ? '正在重试…' : '重试打开' }}</button>
      <a class="btn-ghost" :href="router.resolve(navigationError.fullPath).href" target="_blank" rel="noopener noreferrer">新标签页打开</a>
      <button class="btn-ghost" :disabled="retrying" @click="navigationError = null">关闭提示</button>
    </div>
  </div>
</template>

<script setup>
import ReturnLink from './common/ReturnLink.vue';
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowLeft, ArrowRight, ChevronRight, House } from 'lucide-vue-next';
import { fallbackTarget, historyTarget, pageDetails } from '../lib/navigation.js';

const route = useRoute();
const router = useRouter();
const state = shallowRef({ ...router.options.history.state });
const loading = ref(false);
let loadingTimer;
const navigationError = shallowRef(null);
const retrying = ref(false);
let latestDestination = null;
let disposed = false;
const page = computed(() => pageDetails(route));
const parent = computed(() => page.value.parent ? router.resolve({ name: page.value.parent }) : null);
const previous = computed(() => historyTarget(router, state.value.back, route));
const backTarget = computed(() => previous.value || fallbackTarget(router, route));
const forwardTarget = computed(() => historyTarget(router, state.value.forward, route));
const backLabel = computed(() => backTarget.value ? `返回${pageDetails(backTarget.value).label}` : '已在起始页');
const forwardLabel = computed(() => forwardTarget.value ? `前进到${pageDetails(forwardTarget.value).label}` : '没有可前进的页面');

function goBack() {
  if (previous.value) router.back();
  else if (backTarget.value) void router.replace(backTarget.value.fullPath);
}
function finishNavigation() {
  clearTimeout(loadingTimer);
  loading.value = false;
  state.value = { ...router.options.history.state };
}
async function retryNavigation() {
  if (!navigationError.value || retrying.value || loading.value) return;
  const target = navigationError.value.fullPath;
  retrying.value = true;
  try { await router.push(target); }
  catch { /* router.onError retains the recovery notice. */ }
  finally { if (!disposed) retrying.value = false; }
}
const removeBefore = router.beforeEach((to) => {
  latestDestination = to;
  clearTimeout(loadingTimer);
  loadingTimer = setTimeout(() => { loading.value = true; }, 180);
});
const removeAfter = router.afterEach((to, _from, failure) => {
  if (latestDestination && to !== latestDestination) return;
  finishNavigation();
  if (!failure) navigationError.value = null;
});
const removeError = router.onError((_error, to) => {
  // A rejected older import can arrive after another route has already opened.
  if (latestDestination && to !== latestDestination) return;
  finishNavigation();
  if (to?.fullPath) navigationError.value = { fullPath: to.fullPath, label: pageDetails(to).label };
});
watch(() => route.fullPath, () => {
  document.title = `${page.value.label} · ComposeOps`;
}, { immediate: true });
onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(loadingTimer);
  removeBefore(); removeAfter(); removeError();
});
</script>

<style scoped>
.workspace-navigation { position: relative; display: flex; min-height: 46px; flex-shrink: 0; align-items: center; gap: 14px; padding: 4px clamp(16px, 1.35vw, 28px); border-bottom: 1px solid rgba(148,163,184,.1); background: var(--panel-surface); font-size: 12px; color: var(--text-soft); }
.navigation-error { display: flex; flex-shrink: 0; flex-wrap: wrap; align-items: center; gap: 12px; padding: 12px clamp(16px, 1.35vw, 28px); border-bottom: 1px solid var(--line-strong); background: var(--panel-raised); color: var(--text-body); font-size: 13px; }
.navigation-error > div:first-child { flex-basis: 260px; }
.navigation-error-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.navigation-controls { display: flex; flex-shrink: 0; align-items: center; gap: 2px; }
.navigation-back, .navigation-forward { display: flex; min-height: 34px; align-items: center; justify-content: center; gap: 7px; padding: 5px 8px; border-radius: 7px; transition: background-color 140ms, color 140ms; }
.navigation-back:not(:disabled):hover, .navigation-forward:not(:disabled):hover { background: var(--panel-raised); color: var(--text-bright); }
.navigation-back:not(:disabled):hover svg { transform: translateX(-2px); }
.navigation-back svg { transition: transform 140ms; }
button:disabled { opacity: .35; cursor: default; }
.navigation-back-name { max-width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-body); }
.navigation-divider { height: 18px; width: 1px; flex-shrink: 0; background: var(--line-strong); }
.navigation-breadcrumbs { display: flex; min-width: 0; align-items: center; gap: 9px; }
.navigation-breadcrumbs li { display: flex; min-width: 0; align-items: center; gap: 9px; }
.navigation-breadcrumbs a { border-radius: 4px; white-space: nowrap; transition: color 140ms; }
.navigation-breadcrumbs a:hover { color: var(--ui-link); }
.navigation-current { display: block !important; color: var(--text-strong); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.navigation-progress { position: absolute; left: 0; bottom: -1px; height: 2px; width: 35%; background: #60a5fa; animation: navigation-loading 1.4s ease-in-out infinite; }
@keyframes navigation-loading { from { left: 0; width: 10%; } to { left: 65%; width: 35%; } }
@media (max-width: 767px) { .workspace-navigation { gap: 10px; padding-inline: 12px; min-height: 46px; } .navigation-back-name, .navigation-parent, .navigation-home { display: none !important; } .navigation-back, .navigation-forward { min-height: 38px; } .navigation-controls { gap: 0; } }
@media (prefers-reduced-motion: reduce) { *, .navigation-back svg { transition: none; animation: none; } .navigation-progress { width: 100%; opacity: .7; } }
</style>

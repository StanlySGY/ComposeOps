<template>
  <main v-if="!auth.ready || auth.connectionError" class="h-dvh grid place-items-center px-6 text-surface-400" aria-live="polite" :aria-busy="auth.checking">
    <div class="flex max-w-md flex-col items-center gap-4 text-center">
      <span v-if="auth.checking" class="loading-mark" aria-hidden="true"></span>
      <WifiOff v-else class="h-8 w-8 text-status-warn" aria-hidden="true" />
      <h1 class="text-lg font-semibold text-surface-100">{{ auth.connectionError ? tUi("暂时无法连接 ComposeOps") : tUi("正在连接 ComposeOps…") }}</h1>
      <template v-if="auth.connectionError">
        <p class="text-sm leading-6" role="alert">{{ tUi(auth.connectionError) }}</p>
        <button class="btn-primary" :disabled="auth.checking" @click="auth.check"><RefreshCw class="h-4 w-4" :class="{ 'animate-spin': auth.checking }" />{{ auth.checking ? tUi("正在重试…") : tUi("重新连接") }}</button>
      </template>
    </div>
  </main>
  <LoginView v-else-if="!auth.authenticated" />
  <TeamWorkspace v-else-if="!auth.isAdmin" :key="auth.principal?.id" />
  <div v-else class="h-dvh min-h-0 flex flex-col overflow-hidden relative">
    <button class="skip-link" @click="focusMainContent">{{ tUi("跳到主要内容") }}</button>
    <AppHeader @logout="auth.logout" @open-agent="openAgent" />
    <div class="flex min-h-0 flex-1 overflow-hidden pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0">
      <AppSidebar />
      <div class="app-workspace flex min-w-0 min-h-0 flex-1 flex-col">
      <WorkspaceNavigation />
      <main id="main-content" class="app-main flex-1 min-h-0 min-w-0 overflow-auto" tabindex="-1" @scroll.passive="onMainScroll" @touchstart.passive="onPullStart" @touchmove.passive="onPullMove" @touchend.passive="onPullEnd">
        <div class="pull-indicator" :style="{ transform: 'translateY(' + pullY + 'px)', opacity: pullY > 0 ? 1 : 0 }">
          <span v-if="refreshing" class="loading-mark"></span>
          <RefreshCw v-else class="w-4 h-4" :class="{ 'rotate-180': pullY >= pullThreshold }" />
        </div>
        <div class="content-outer mx-auto h-full min-h-full w-full">
          <div v-if="['ops-center', 'ops-tickets', 'maintenance-plan', 'workflows', 'cron'].includes(route.name)" class="route-prefix px-4 pt-4 sm:px-6"><TaskNavigation /></div>
          <router-view v-slot="{ Component }">
            <transition name="page-fade" mode="out-in" @after-enter="restoreRouteScroll">
              <keep-alive :include="keepAliveViews">
                <component :is="Component" />
              </keep-alive>
            </transition>
          </router-view>
        </div>
      </main>
      </div>
    </div>
    <div v-if="runtimeError" class="runtime-error-bar">
      <span class="min-w-0 flex-1 truncate">{{ tUi(runtimeError) }}</span>
      <button class="shrink-0 text-xs underline" @click="dismissError">{{ tUi("忽略并继续") }}</button>
      <button class="shrink-0 text-xs underline" @click="reloadApp">{{ tUi("重新加载") }}</button>
    </div>
    <ToastContainer />
    <CheatSheetModal :open="cheatSheet" @close="cheatSheet = false" />
    <AgentDrawer />
    <OnboardingGuide />
  </div>
</template>

<script setup>
import { msg as tUi } from './i18n/index.js';

import { onBeforeUnmount, onErrorCaptured, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import TaskNavigation from './components/common/TaskNavigation.vue';
import AppHeader from './components/AppHeader.vue';
import AppSidebar from './components/AppSidebar.vue';
import WorkspaceNavigation from './components/WorkspaceNavigation.vue';
import ToastContainer from './components/common/ToastContainer.vue';
import { RefreshCw, WifiOff } from 'lucide-vue-next';
import CheatSheetModal from './components/common/CheatSheetModal.vue';
import AgentDrawer from './components/AgentDrawer.vue';
import OnboardingGuide from './components/common/OnboardingGuide.vue';
import TeamWorkspace from './views/TeamWorkspace.vue';
import LoginView from './views/LoginView.vue';
import { useAuthStore } from './stores/auth.js';
import { useServicesStore } from './stores/services.js';
import { useToastStore } from './stores/toast.js';
import { useAgentConsole } from './composables/useAgentConsole.js';
import { notifyDataChanged } from './lib/data-changes.js';
import { usePullRefresh } from './composables/usePullRefresh.js';
import { preloadRouteChunks } from './router.js';

// keep-alive 白名单(SFC 文件名即组件名):
// 保住筛选、展开、输入与重组件状态；共享滚动容器的位置由下方按路由单独恢复。
// 服务/日志页虽然有实时流，但必须在 onDeactivated 中断开、onActivated 中恢复，不能让后台页面继续占用连接。
const keepAliveViews = [
  'ServicesView', 'LogsView', 'TopologyView',
  'ComposeView', 'AgentExecutionHistoryView',
  'SettingsView', 'MarketplaceView', 'GitOpsView', 'CostAnalysisView',
  'ResourcesView', 'CMDBView', 'WorkflowCenterView', 'AutonomousOpsView', 'ServicePlatformView',
];

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const servicesStore = useServicesStore();
const toast = useToastStore();
usePullRefresh(() => auth.authenticated && auth.isAdmin && servicesStore.refresh(true));
const { openAgent, startPageTracking, stopPageTracking } = useAgentConsole();
const cheatSheet = ref(false);
function focusMainContent() { document.getElementById('main-content')?.focus({ preventScroll: true }); }
/* ---- 下拉刷新(移动端触屏)与头部大标题收缩 ---- */
const pullY = ref(0);
const refreshing = ref(false);
const pullThreshold = 72;
let pullStartY = 0;
let pullArmed = false;

function onMainScroll(e) {
  const top = e.target.scrollTop;
  document.querySelector('.app-header')?.classList.toggle('scrolled', top > 28);
}

function onPullStart(e) {
  if (refreshing.value) return;
  const scroller = e.currentTarget;
  pullStartY = e.touches[0].clientY;
  pullArmed = scroller.scrollTop <= 0;
}

function onPullMove(e) {
  if (!pullArmed || refreshing.value || e.touches.length !== 1) return;
  const delta = e.touches[0].clientY - pullStartY;
  pullY.value = delta > 0 ? Math.min(delta * 0.4, 96) : 0;
}

function onPullEnd() {
  if (!pullArmed || refreshing.value) { pullY.value = 0; return; }
  if (pullY.value >= pullThreshold) {
    refreshing.value = true;
    pullY.value = 48;
    window.dispatchEvent(new CustomEvent('composeops:refresh'));
    setTimeout(() => {
      refreshing.value = false;
      pullY.value = 0;
    }, 900);
  } else {
    pullY.value = 0;
  }
}

const runtimeError = ref('');
// density 的读写只由 AppHeader 一处负责;这里仅在挂载时按已存偏好初始化 body 标记。
function applyDensity() {
  const value = localStorage.getItem('composeops:density') || 'comfortable';
  document.body.dataset.density = value;
  localStorage.setItem('composeops:density', value);
}
const expire = () => auth.expire();
const onProjectsChanged = () => notifyDataChanged({ source: 'projects' });
const refreshOnHostChange = () => { void servicesStore.refreshForHost(); };

// Keep the shared app scroller position per route while pages are cached.
const routeScrollPositions = new Map();
let pendingScrollRestoreRoute = null;
watch(() => route.fullPath, (currentPath, previousPath) => {
  const scroller = document.querySelector('.app-main');
  const previousName = router.resolve(previousPath).name;
  if (previousName && scroller) routeScrollPositions.set(previousName, scroller.scrollTop);
  pendingScrollRestoreRoute = router.resolve(currentPath).name;
});
function restoreRouteScroll() {
  const routeName = pendingScrollRestoreRoute || route.name;
  pendingScrollRestoreRoute = null;
  const scroller = document.querySelector('.app-main');
  if (!scroller) return;
  scroller.scrollTop = routeScrollPositions.get(routeName) || 0;
  document.querySelector('.app-header')?.classList.toggle('scrolled', scroller.scrollTop > 28);
}

function onGlobalKeydown(event) {
  if (event.key !== '?' || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  if (target?.tagName && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  if (target?.isContentEditable) return;
  event.preventDefault();
  cheatSheet.value = true;
}
function openCheatSheet() { cheatSheet.value = true; }
function dismissError() { runtimeError.value = ''; }
function onRuntimeError(event) { runtimeError.value = event?.detail?.message || '发生未知运行时错误'; }
function onOperationStarted(event) { const detail = event?.detail || {}; toast.success(`已提交${detail.projectName || ''} ${ACTION_LABELS[detail.action] || detail.action} 操作,可在操作中心查看进度`); }
const ACTION_LABELS = { up: '启动', stop: '停止', restart: '重启', pull: '拉取' };
function reloadApp() { window.location.reload(); }
onErrorCaptured((error) => {
  console.error('[ComposeOps] captured component error:', error?.stack || error?.message || error);
  runtimeError.value = `页面组件异常:${error?.message || error}`;
  return false; // 不阻止向上传播,但避免整页白屏
});
onMounted(() => {
  applyDensity();
  startPageTracking();
  window.addEventListener('composeops:runtime-error', onRuntimeError);
  window.addEventListener('composeops:operation-started', onOperationStarted);
  window.addEventListener('composeops:unauthorized', expire);
  window.addEventListener('composeops:host-changed', refreshOnHostChange);
  window.addEventListener('composeops:projects-changed', onProjectsChanged);
  window.addEventListener('keydown', onGlobalKeydown, { capture: true });
  window.addEventListener('composeops:open-cheatsheet', openCheatSheet);
  auth.check();
});
watch(() => auth.authenticated, authenticated => {
  if (!authenticated) return;
  const warm = () => { if (auth.authenticated) preloadRouteChunks(); };
  if ('requestIdleCallback' in window) requestIdleCallback(warm);
  else setTimeout(warm, 1500);
});
onBeforeUnmount(() => {
  stopPageTracking();
  window.removeEventListener('composeops:runtime-error', onRuntimeError);
  window.removeEventListener('composeops:operation-started', onOperationStarted);
  window.removeEventListener('composeops:unauthorized', expire);
  window.removeEventListener('composeops:host-changed', refreshOnHostChange);
  window.removeEventListener('composeops:projects-changed', onProjectsChanged);
  window.removeEventListener('keydown', onGlobalKeydown, { capture: true });
  window.removeEventListener('composeops:open-cheatsheet', openCheatSheet);
});
</script>

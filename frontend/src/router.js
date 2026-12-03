import { createRouter, createWebHashHistory } from 'vue-router';
import { useHostsStore } from './stores/hosts.js';
import { useToastStore } from './stores/toast.js';
import { createRoutePreloader } from './lib/route-preload.js';
import { onAuthEpochChange } from './lib/auth-context.js';
import { navigationRecovery } from './lib/navigation-recovery.js';

const routes = [
  { path: '/configuration', name: 'configuration', component: () => import('./views/ServicePlatformView.vue'), props: { configurationMode: true } },
  { path: '/service-platform', name: 'service-platform', component: () => import('./views/ServicePlatformView.vue') },
  { path: '/', redirect: '/dashboard' },
  { path: '/dashboard', name: 'dashboard', component: () => import('./views/DashboardView.vue') },
  { path: '/oncall', name: 'oncall', component: () => import('./views/OnCallView.vue') },
  { path: '/reliability', name: 'reliability', component: () => import('./views/ReliabilityView.vue') },
  { path: '/maintenance', name: 'maintenance', component: () => import('./views/MaintenanceView.vue') },
  { path: '/services', name: 'services', component: () => import('./views/ServicesView.vue') },
  { path: '/compose', name: 'compose', component: () => import('./views/ComposeView.vue') },
  { path: '/logs', name: 'logs', component: () => import('./views/LogsView.vue') },
  { path: '/shell', name: 'shell', component: () => import('./views/ShellView.vue') },
  { path: '/ai', redirect: '/agent' },
  { path: '/agent', name: 'agent', component: () => import('./views/AgentWorkflowView.vue') },
  { path: '/agent/history', name: 'agent-history', component: () => import('./views/AgentExecutionHistoryView.vue') },
  { path: '/monitor', name: 'monitor', component: () => import('./views/MonitorView.vue') },
  { path: '/inspection', name: 'inspection', component: () => import('./views/InspectionView.vue') },
  { path: '/resources', name: 'resources', component: () => import('./views/ResourcesView.vue') },
  { path: '/topology', name: 'topology', component: () => import('./views/TopologyView.vue') },
  { path: '/review', name: 'review', component: () => import('./views/ReleaseView.vue') },
  { path: '/ops-center', name: 'ops-center', component: () => import('./views/AutonomousOpsView.vue') },
  { path: '/tickets', name: 'ops-tickets', component: () => import('./views/OpsTicketsView.vue') },
  { path: '/maintenance-plan', name: 'maintenance-plan', component: () => import('./views/OperationsCenterView.vue') },
  { path: '/node-groups', name: 'node-groups', component: () => import('./views/NodeGroupView.vue') },
  { path: '/cmdb', name: 'cmdb', component: () => import('./views/CMDBView.vue') },
  { path: '/events', name: 'events', component: () => import('./views/EventCenterView.vue') },
  { path: '/workflows', name: 'workflows', component: () => import('./views/WorkflowCenterView.vue') },
  { path: '/blueprints', redirect: '/marketplace' },
  { path: '/cron', name: 'cron', component: () => import('./views/CronTasksView.vue') },
  { path: '/gitops', name: 'gitops', component: () => import('./views/GitOpsView.vue') },
  { path: '/cost', name: 'cost', component: () => import('./views/CostAnalysisView.vue') },
  { path: '/marketplace', name: 'marketplace', component: () => import('./views/MarketplaceView.vue') },
  { path: '/settings', name: 'settings', component: () => import('./views/SettingsView.vue') },
  // 旧入口重定向:转换→配置、历史指标→实时监控、变更与回滚→/review、知识图谱→资产中心、时间机器/记录→事件中心
  { path: '/converter', redirect: '/compose' },
  { path: '/metrics', redirect: '/monitor' },
  { path: '/rollback', redirect: to => ({ path: '/review', query: { ...to.query, tab: 'rollback' } }) },
  { path: '/knowledge', redirect: '/cmdb' },
  { path: '/timeline', redirect: '/events' },
  { path: '/operations', redirect: (to) => ({ path: '/events', query: { ...to.query, tab: 'operations' } }) },
  { path: '/:pathMatch(.*)*', redirect: '/services' },
];

const history = createWebHashHistory();
const router = createRouter({
  history,
  routes,
});
// Vue Router installs its history listener after the first lazy route settles.
// Preserve address-bar/back navigation while that initial import is pending.
// Replacing selects the new destination without adding another history entry.
const stopInitialHistory = history.listen(to => {
  void router.replace(to).catch(() => { /* navigationRecovery owns the notice. */ });
});
void router.isReady().then(stopInitialHistory, stopInitialHistory);
navigationRecovery(router);

/**
 * Warm the common workspaces serially during idle time. Heavy tools remain lazy.
 * Do not compete with navigation, hidden tabs or constrained connections.
 */
const routePreloader = createRoutePreloader({ routes, current: () => router.currentRoute.value.name });
onAuthEpochChange(() => routePreloader.cancel());
export const preloadRouteChunks = () => routePreloader.start();
export const cancelRoutePreload = () => routePreloader.cancel();

// Container alert links may target another node. Switch before loading the destination.
router.beforeEach(async (to) => {
  if (!to.query.hostId || !['/configuration', '/service-platform', '/dashboard', '/logs', '/services', '/shell', '/agent', '/resources', '/maintenance', '/review', '/compose'].includes(to.path)) return;
  if (to.path === '/dashboard' && to.query.hostId === 'all') return;
  const store = useHostsStore();
  const id = String(to.query.hostId);
  if (id === store.activeHostId && store.hosts.length) return;
  await store.load(true);
  if (id === store.activeHostId) return;
  if (!store.hosts.some(host => host.id === id)) { useToastStore().error('目标节点已移除，请返回来源页面核对'); return false; }
  try { await store.switchHost(id); }
  catch (error) { useToastStore().error(`无法切换到目标节点：${error.message}`); return false; }
});
export default router;

<template>
  <main class="h-dvh overflow-auto p-4 sm:p-8">
    <div class="mx-auto max-w-6xl space-y-5">
      <header class="flex flex-wrap items-center justify-between gap-3"><div><h1 class="page-title">{{ tUi("我的服务") }}</h1><p class="page-subtitle">{{ tUi("{0} · {1} · 仅展示管理员授权的项目", [auth.principal?.displayName, auth.principal?.role === 'operator' ? tUi("运维成员") : tUi("只读成员")]) }}</p></div><div class="flex flex-wrap gap-2"><LanguageSelect /><button class="btn-secondary" :disabled="loading || busy" @click="load">{{ tUi("刷新状态") }}</button><button class="btn-secondary" :disabled="busy" @click="togglePassword">{{ tUi("修改密码") }}</button><button class="btn-secondary" @click="auth.logout">{{ tUi("退出登录") }}</button></div></header>
      <form v-if="passwordOpen" class="panel p-4" @submit.prevent="changePassword"><fieldset class="grid gap-3 sm:grid-cols-3" :disabled="busy"><input v-model="password.currentPassword" type="password" autocomplete="current-password" class="input" :placeholder='tUi("当前密码")' :aria-label='tUi("当前密码")' required /><input v-model="password.nextPassword" type="password" autocomplete="new-password" class="input" :placeholder='tUi("新密码（至少 10 位）")' :aria-label='tUi("新密码")' minlength="10" maxlength="200" required /><button class="btn-primary" :disabled="busy">{{ passwordBusy ? tUi("保存中…") : tUi("保存新密码") }}</button></fieldset></form>
      <p v-if="loadError" class="alert-error" role="alert">{{ loadError }}</p><p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}</p><p v-if="message" class="alert-success" role="status">{{ tUi(message) }}</p>
      <p v-if="loading && !projects.length" class="text-muted" role="status">{{ tUi("正在读取授权项目…") }}</p>
      <p v-else-if="ready && !loadError && !projects.length && !unavailable.length" class="panel p-8 text-center text-muted">{{ tUi("暂无可访问的纳管项目。请联系管理员分配节点和项目权限。") }}</p>
      <p v-if="ready && !projects.length && unavailable.length" class="text-muted" role="status">{{ tUi("当前授权节点暂不可读，请恢复连接后刷新状态。") }}</p>
      <p v-for="node in unavailable" :key="node.hostId" class="alert-warning">{{ node.hostId }}：{{ tUi(node.message) }}</p>
      <section v-for="project in projects" :key="JSON.stringify([project.hostId, project.id])" class="panel overflow-hidden"><header class="border-b border-surface-700 p-4"><h2 class="font-semibold">{{ project.projectName }}</h2><p class="text-sm text-muted">{{ project.hostName }}<span v-if="project.groupName"> · {{ project.groupName }}</span></p></header>
        <div class="space-y-3 p-4 pl-6 sm:pl-9"><article v-for="container in project.containers" :key="container.id" class="flex flex-wrap items-center gap-3 rounded-lg border border-surface-700 p-3"><div class="min-w-0 flex-1"><h3 class="break-all font-medium">{{ container.service || container.name }}</h3><p class="break-all text-xs text-muted">{{ container.image }}</p><p class="mt-1 text-xs" :class="container.state === 'running' ? 'text-status-ok' : 'text-status-warn'">{{ container.status || container.state }}</p></div><div class="flex flex-wrap gap-2"><button class="btn-secondary" :disabled="!ready || loading || !!loadError" @click="showLogs(project, container)">{{ tUi("日志") }}</button><template v-if="auth.principal?.role === 'operator'"><button class="btn-secondary" :disabled="busy || !ready || loading || !!loadError" @click="requestAction(project, container, container.state === 'running' ? 'restart' : 'start')">{{ container.state === 'running' ? tUi("重启") : tUi("启动") }}</button><button v-if="container.state === 'running'" class="btn-danger" :disabled="busy || !ready || loading || !!loadError" @click="requestAction(project, container, 'stop')">{{ tUi("停止") }}</button></template></div></article></div>
      </section>
      <MemberAgentPanel :projects="ready && !loadError ? projects : []" :can-write="auth.principal?.role === 'operator'" />
      <BaseModal :show="!!logTarget" :title="logTarget ? tUi(&quot;{0} 日志&quot;, [logTarget.container.service || logTarget.container.name]) : tUi(&quot;日志&quot;)" size-class="max-w-4xl" @close="closeLogs"><div class="space-y-3 p-4"><button class="btn-secondary" :disabled="logsLoading" @click="reloadLogs">{{ tUi("重新读取日志") }}</button><p v-if="logsLoading" role="status" class="text-muted">{{ tUi("正在读取日志…") }}</p><p v-if="logsError" role="alert" class="alert-error">{{ logsError }}</p><p v-if="logsTruncated" role="status" class="text-status-warn text-xs">{{ tUi("日志已截断，仅展示最近内容。") }}</p><pre v-if="!logsLoading && !logsError" class="max-h-[65vh] overflow-auto whitespace-pre-wrap break-all text-xs">{{ logs || tUi('暂无日志') }}</pre></div></BaseModal>
      <ConfirmDialog :show="!!confirm" :title='tUi("确认容器操作")' :message="confirm ? tUi(&quot;对 {0} / {1} 的 {2} 执行{3}？&quot;, [confirm.project.hostName, confirm.project.projectName, confirm.container.service || confirm.container.name, tUi(actionLabel[confirm.action])]) : ''" :confirm-text="confirm ? actionLabel[confirm.action] : tUi(&quot;确认&quot;)" :busy="busy" @confirm="perform" @cancel="!actionBusy && (confirm = null)" />
    </div>
  </main>
</template>
<script setup>
import LanguageSelect from '../components/common/LanguageSelect.vue';
import { msg as tUi } from '../i18n/index.js';

import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue';
import { api } from '../api/client.js';
import { useAuthStore } from '../stores/auth.js';
import { onAuthEpochChange } from '../lib/auth-context.js';
import MemberAgentPanel from '../components/agent/MemberAgentPanel.vue';
import BaseModal from '../components/common/BaseModal.vue';
import ConfirmDialog from '../components/common/ConfirmDialog.vue';
const auth = useAuthStore(), projects = ref([]), unavailable = ref([]), loading = ref(false), ready = ref(false);
const actionBusy = ref(false), passwordBusy = ref(false), busy = computed(() => actionBusy.value || passwordBusy.value);
const loadError = ref(''), error = ref(''), message = ref(''), confirm = ref(null), logs = ref(''), logTarget = ref(null);
const logsLoading = ref(false), logsError = ref(''), logsTruncated = ref(false), passwordOpen = ref(false), password = ref({ currentPassword: '', nextPassword: '' });
const actionLabel = { start: '启动', stop: '停止', restart: '重启' };
let controller, logsController, timer, active = false, context = 0;
function currentTarget(target) {
  const project = projects.value.find(p => p.hostId === target.project.hostId && p.id === target.project.id);
  const container = project?.containers.find(c => c.id === target.container.id);
  return container ? { project, container } : null;
}
async function load() {
  if (!active) return;
  controller?.abort(); const current = controller = new AbortController(); loading.value = true;
  try {
    const result = await api.getTeamProjects(current.signal);
    if (!active || controller !== current) return;
    if (!Array.isArray(result?.projects) || !Array.isArray(result?.unavailable)) throw new Error('授权项目响应不完整，请重新读取');
    projects.value = result.projects; unavailable.value = result.unavailable; loadError.value = ''; ready.value = true;
    if (confirm.value && !actionBusy.value && !currentTarget(confirm.value)) confirm.value = null;
    if (logTarget.value && !currentTarget(logTarget.value)) closeLogs();
  } catch (cause) {
    if (active && controller === current && cause.name !== 'AbortError') { loadError.value = cause.message; ready.value = false; if (!actionBusy.value) confirm.value = null; }
  } finally { if (active && controller === current) loading.value = false; }
}
function closeLogs() {
  logsController?.abort(); logsController = null; logTarget.value = null; logs.value = ''; logsError.value = ''; logsLoading.value = false; logsTruncated.value = false;
}
async function showLogs(project, container) {
  if (!active) return;
  closeLogs(); const current = logsController = new AbortController();
  logTarget.value = { project, container }; logsLoading.value = true;
  try {
    const result = await api.getTeamLogs(project.hostId, project.id, container.id, current.signal);
    if (!active || logsController !== current) return;
    if (typeof result?.logs !== 'string') throw new Error('日志响应不完整，请重新读取');
    logs.value = result.logs; logsTruncated.value = !!result.truncated;
  } catch (cause) { if (active && logsController === current && cause.name !== 'AbortError') logsError.value = cause.message; }
  finally { if (active && logsController === current) logsLoading.value = false; }
}
function reloadLogs() { if (logTarget.value && !logsLoading.value) return showLogs(logTarget.value.project, logTarget.value.container); }
function requestAction(project, container, action) {
  if (!active || busy.value || !ready.value || loading.value || loadError.value || auth.principal?.role !== 'operator') return;
  confirm.value = { project, container, action }; error.value = ''; message.value = '';
}
async function perform() {
  if (!active || !confirm.value || busy.value) return;
  if (!ready.value || loading.value || loadError.value || auth.principal?.role !== 'operator' || !currentTarget(confirm.value)) {
    confirm.value = null; error.value = '目标或授权状态已变化，请刷新后重新确认'; return;
  }
  const { project, container, action } = confirm.value, owner = context;
  actionBusy.value = true; error.value = ''; message.value = '';
  try {
    const result = await api.teamContainerAction(project.hostId, project.id, container.id, action);
    if (!active || owner !== context) return;
    if (result?.ok === true) message.value = result.verification || '容器运行状态已核对';
    else error.value = result?.verification || '操作结果未确认，请核对状态和日志后再操作';
    confirm.value = null; await load();
  } catch (cause) {
    if (!active || owner !== context) return;
    error.value = cause.message; confirm.value = null;
    await load(); // Only reconcile the read model; never replay the action.
  } finally { actionBusy.value = false; }
}
function togglePassword() {
  if (busy.value) return;
  passwordOpen.value = !passwordOpen.value; password.value = { currentPassword: '', nextPassword: '' };
}
async function changePassword() {
  if (!active || busy.value) return;
  if (!password.value.currentPassword || password.value.nextPassword.length < 10) { error.value = '请填写当前密码和至少 10 位的新密码'; return; }
  const owner = context, payload = { ...password.value }; passwordBusy.value = true; error.value = ''; message.value = '';
  try {
    await api.changePassword(payload);
    if (!active || owner !== context) return;
    password.value = { currentPassword: '', nextPassword: '' }; passwordOpen.value = false; message.value = '密码已更新';
  } catch (cause) { if (active && owner === context) error.value = cause.message; }
  finally { passwordBusy.value = false; }
}
function clearContext() {
  ++context; controller?.abort(); controller = null; closeLogs(); confirm.value = null;
  projects.value = []; unavailable.value = []; ready.value = false; loading.value = false;
  error.value = ''; loadError.value = ''; message.value = ''; passwordOpen.value = false; password.value = { currentPassword: '', nextPassword: '' };
}
function resume() {
  if (active) return; active = true; void load();
  timer = setInterval(() => { if (!document.hidden && !loading.value && !busy.value) void load(); }, 15000);
}
function pause() { active = false; clearInterval(timer); timer = null; clearContext(); }
const stopAuth = onAuthEpochChange((_epoch, { identityChanged }) => {
  if (!identityChanged) return;
  clearContext(); const owner = context;
  void nextTick(() => { if (active && owner === context) void load(); });
});
onMounted(resume); onActivated(resume); onDeactivated(pause);
onBeforeUnmount(() => { pause(); stopAuth(); });
</script>

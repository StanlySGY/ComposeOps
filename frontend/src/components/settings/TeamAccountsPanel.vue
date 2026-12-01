<template>
  <section class="settings-section space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3"><div><h2 class="section-title">{{ tUi("成员与项目权限") }}</h2><p class="mt-1 text-sm text-muted">{{ tUi("分组用于整理服务；访问权限按节点和项目单独授予。变更权限或密码后，成员需要重新登录。") }}</p></div><div class="flex gap-2"><button class="btn-secondary" :disabled="loading || busy" @click="load">{{ tUi("重新读取成员") }}</button><button class="btn-primary" :disabled="busy" @click="edit()">{{ tUi("添加成员") }}</button></div></div>
    <p v-if="error" role="alert" class="alert-error">{{ tUi(error) }}</p><p v-if="message" role="status" class="alert-success">{{ tUi(message) }}</p>
    <p v-if="loading" role="status" class="text-muted">{{ tUi("正在读取成员…") }}</p>
    <p v-else-if="ready && !error && !accounts.length" class="empty-state">{{ tUi("还没有成员。现有管理员仍使用 admin 账号登录。") }}</p>
    <div v-for="account in accounts" :key="account.id" class="panel flex flex-wrap items-center justify-between gap-3 p-4"><div><strong>{{ account.displayName }}</strong><p class="text-sm text-muted">{{ tUi("{0} · {1} · {2} · {3} 个项目", [account.username, labels[account.role], account.enabled ? tUi("已启用") : tUi("已停用"), account.grants.length]) }}</p></div><button class="btn-secondary" :disabled="busy" @click="edit(account)">{{ tUi("编辑权限") }}</button></div>
    <BaseModal :show="!!draft" :title="draft?.id ? tUi(&quot;编辑成员权限&quot;) : tUi(&quot;添加成员&quot;)" size-class="max-w-2xl" :close-disabled="busy" @close="closeEditor()">
      <form v-if="draft" class="space-y-4 p-4" @submit.prevent="save">
        <fieldset class="min-w-0 space-y-4" :disabled="busy || saveBlocked">
        <label class="block text-sm">{{ tUi("账号") }}<input v-model="draft.username" class="input mt-1 w-full" autocomplete="off" required pattern="[a-z][a-z0-9._-]{2,39}" maxlength="40" /></label>
        <label class="block text-sm">{{ tUi("显示名称") }}<input v-model="draft.displayName" class="input mt-1 w-full" maxlength="80" /></label>
        <label class="block text-sm">{{ draft.id ? tUi("重置密码（留空保留）") : tUi("初始密码") }}<input v-model="draft.password" class="input mt-1 w-full" type="password" autocomplete="new-password" :required="!draft.id" minlength="10" maxlength="200" /></label>
        <label class="block text-sm">{{ tUi("角色") }}<select v-model="draft.role" class="input mt-1 w-full"><option value="viewer">{{ tUi("只读成员：状态与日志") }}</option><option value="operator">{{ tUi("运维成员：状态、日志与容器启停") }}</option><option value="admin">{{ tUi("管理员：全部项目与系统配置") }}</option></select></label>
        <label class="flex items-center gap-2"><input v-model="draft.enabled" type="checkbox" />{{ tUi("启用账号") }}</label>
        <fieldset v-if="draft.role !== 'admin'" :disabled="catalogLoading" class="rounded-xl border border-surface-700 p-3"><legend class="px-1 text-sm">{{ tUi("授权项目") }}</legend>
          <p v-if="catalogLoading" role="status" class="text-muted text-sm">{{ tUi("正在读取项目目录…") }}</p>
          <p v-if="catalogError" role="status" class="text-status-warn text-sm">{{ catalogError }} <button type="button" class="underline" :disabled="busy" @click="loadCatalog">{{ tUi("重试项目目录") }}</button></p>
          <p class="mb-2 text-xs text-muted">{{ tUi("新项目默认不授权；离线节点已有授权会保留，可手动移除。") }}</p>
          <div class="max-h-56 space-y-2 overflow-auto"><label v-for="project in options" :key="key(project)" class="flex gap-2 text-sm"><input v-model="selected" type="checkbox" :value="key(project)" /><span class="break-all">{{ tUi(project.label) }}</span></label></div>
        </fieldset>
        </fieldset>
        <p v-if="formError" role="alert" class="alert-error">{{ formError }}</p>
        <div class="flex flex-wrap justify-end gap-2"><button type="button" class="btn-secondary" :disabled="busy" @click="closeEditor()">{{ tUi("取消") }}</button><button v-if="saveBlocked" type="button" class="btn-primary" @click="verifyMembers">{{ tUi("关闭并核对成员") }}</button><button v-else class="btn-primary" :disabled="busy || catalogLoading">{{ busy ? tUi("保存中…") : tUi("保存成员与权限") }}</button></div>
      </form>
    </BaseModal>
  </section>
</template>
<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue';
import BaseModal from '../common/BaseModal.vue';
import { api } from '../../api/client.js';
import { onAuthEpochChange } from '../../lib/auth-context.js';
const labels = { admin: '管理员', operator: '运维成员', viewer: '只读成员' };
const accounts = ref([]), catalog = ref([]), loading = ref(false), ready = ref(false), busy = ref(false);
const error = ref(''), message = ref(''), catalogError = ref(''), catalogLoading = ref(false), formError = ref('');
const draft = ref(null), selected = ref([]), saveBlocked = ref(false);
let active = false, context = 0, listVersion = 0, editVersion = 0;
let listController = null, catalogController = null;
const key = project => JSON.stringify([project.hostId, project.projectId || project.id]);
const options = computed(() => {
  const rows = catalog.value.map(project => ({ hostId: project.hostId, projectId: project.id, label: `${project.hostName || project.hostId} / ${project.projectName}` }));
  const retained = [...(draft.value?.grants || []), ...selected.value.map(value => {
    const [hostId, projectId] = JSON.parse(value); return { hostId, projectId };
  })];
  for (const grant of retained) if (!rows.some(row => key(row) === key(grant))) rows.push({ ...grant, label: `${grant.hostId} / ${grant.projectId}（暂不可达或已移除）` });
  return rows;
});
async function load() {
  if (!active) return;
  const version = ++listVersion;
  listController?.abort(); const controller = listController = new AbortController();
  loading.value = true; ready.value = false; error.value = ''; accounts.value = [];
  try {
    const result = await api.getTeamAccounts(controller.signal);
    if (!active || version !== listVersion) return;
    if (!Array.isArray(result?.accounts)) throw new Error('成员列表响应不完整，请重新读取');
    accounts.value = result.accounts; ready.value = true;
  } catch (cause) { if (active && version === listVersion) error.value = cause.message; }
  finally { if (version === listVersion) { loading.value = false; listController = null; } }
}
function closeEditor(force = false) {
  if (busy.value && !force) return;
  ++editVersion; catalogController?.abort(); catalogController = null;
  draft.value = null; selected.value = []; catalog.value = []; catalogLoading.value = false;
  catalogError.value = ''; formError.value = ''; saveBlocked.value = false;
}
function edit(account) {
  if (!active || busy.value) return;
  closeEditor(); message.value = '';
  selected.value = (account?.grants || []).map(key);
  draft.value = account ? { ...account, password: '', grants: [...account.grants] } : { username: '', displayName: '', password: '', role: 'viewer', enabled: true, grants: [] };
  void loadCatalog();
}
async function loadCatalog() {
  if (!active || !draft.value || busy.value) return;
  const version = ++editVersion;
  catalogController?.abort(); const controller = catalogController = new AbortController();
  catalogLoading.value = true; catalogError.value = ''; catalog.value = [];
  try {
    const result = await api.getTeamCatalog(controller.signal);
    if (!active || version !== editVersion) return;
    if (!Array.isArray(result?.projects)) throw new Error('项目目录响应不完整；已有授权仍然保留');
    catalog.value = result.projects.filter(p => p.managed);
    catalogError.value = result.complete ? '' : '部分节点不可达；已有授权仍然保留。';
  } catch (cause) { if (active && version === editVersion) catalogError.value = cause.message; }
  finally { if (version === editVersion) { catalogLoading.value = false; catalogController = null; } }
}
async function verifyMembers() { closeEditor(); await load(); }
async function save() {
  if (!active || busy.value || !draft.value || catalogLoading.value || saveBlocked.value) return;
  const owner = context, editor = editVersion;
  const current = () => active && owner === context && editor === editVersion;
  const grants = draft.value.role === 'admin' ? [] : selected.value.map(value => { const [hostId, projectId] = JSON.parse(value); return { hostId, projectId }; });
  const { id, revision, username, displayName, password, role, enabled } = draft.value;
  busy.value = true; formError.value = ''; message.value = '';
  try {
    await api.saveTeamAccount({ ...(id ? { id, revision } : {}), username, displayName, ...(password ? { password } : {}), role, enabled, grants });
    if (!current()) return;
    closeEditor(true); message.value = '成员权限已保存；该成员的旧登录会话已失效。'; await load();
  } catch (cause) {
    if (!current()) return;
    if (cause.status === 409) {
      saveBlocked.value = true; formError.value = `${cause.message}。请关闭并重新读取成员后编辑。`;
    } else if (![400, 403, 404, 422, 429].includes(cause.status)) {
      saveBlocked.value = true; formError.value = `保存结果未确认：${cause.message}。请先核对成员状态，不要重复提交。`;
    } else formError.value = cause.message;
  } finally { busy.value = false; }
}
function clearContext() {
  ++context; ++listVersion; listController?.abort(); listController = null;
  closeEditor(true); accounts.value = []; ready.value = false; loading.value = false; error.value = ''; message.value = '';
}
function resume() { if (active) return; active = true; void load(); }
function pause() { active = false; clearContext(); }
const stopAuth = onAuthEpochChange(() => {
  clearContext(); const owner = context;
  void nextTick(() => { if (active && owner === context) void load(); });
});
onMounted(resume); onActivated(resume); onDeactivated(pause);
onBeforeUnmount(() => { pause(); stopAuth(); });
</script>

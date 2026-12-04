<template>
  <div class="space-y-4 min-w-0">
    <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}<button class="text-link ml-2" :disabled="busy || loading" @click="load">{{ tUi("重新读取") }}</button></p>
    <p v-if="loading" class="text-sm text-muted" role="status">{{ tUi("正在读取遥测凭据与项目范围…") }}</p>
    <p v-else-if="loaded && !ready" class="text-sm text-status-warn" role="status">{{ tUi("以下为上次读取的凭据；重新读取并核对后才能继续操作。") }}</p>
    <p v-if="notice" class="text-sm text-status-ok" role="status">{{ tUi(notice) }}</p>
    <section class="section-panel p-4"><div class="flex flex-wrap justify-between gap-3"><h2 class="font-semibold">{{ tUi("应用日志与链路接入") }}</h2><button class="btn-primary" :disabled="busy || !ready || !targets.length" @click="open">{{ tUi("创建接入凭据") }}</button></div><p class="mt-3 text-sm leading-6 text-surface-400">{{ tUi("接收 OTLP HTTP JSON 格式日志和 trace，支持 gzip。每份凭据绑定一个节点、一个应用和选定服务，服务名来自 resource 的 service.name。凭据只允许写入遥测，不能读取应用数据或执行运维。") }}</p><p class="mt-3 break-all font-mono text-xs">{{ endpoint }}/v1/logs<br />{{ endpoint }}/v1/traces</p><p class="mt-3 text-xs text-surface-400">{{ tUi("最多 200 条 / 批、1 MiB / 请求、2000 条 / 分钟 / 凭据。保留最多 7 天，每应用 2 万条、全平台 20 万条；容量超限优先清理旧记录。") }}</p><p class="mt-2 text-xs text-surface-400">{{ tUi("应用需要自行启用 OpenTelemetry 日志/链路导出；创建凭据不会修改应用。只支持 JSON，不接收 protobuf、gRPC 或指标协议。") }}</p></section>
    <p v-if="ready && !credentials.length" class="text-sm text-surface-400">{{ tUi("暂无接入凭据。") }}</p>
    <section v-for="credential in credentials" :key="credential.id" class="section-panel p-4"><div class="flex flex-wrap justify-between gap-2"><h3 class="font-semibold">{{ credential.name }}</h3><span class="text-xs" :class="credential.enabled ? 'text-status-ok' : 'text-surface-400'">{{ credential.enabled ? tUi("已启用") : tUi("已停用") }}</span></div><p class="mt-3 break-all text-sm">{{ credential.hostId }} / {{ credential.projectId }}</p><p class="mt-2 text-xs text-surface-400">{{ tUi("允许服务：{0}", [credential.services.join('、')]) }}</p><button v-if="credential.enabled" class="btn-secondary btn-sm mt-3" :disabled="busy || !ready" @click="revoke(credential)">{{ tUi("停用该凭据") }}</button></section>
    <BaseModal :show="!!draft" :title='tUi("创建范围受限的遥测凭据")' :close-disabled="busy" @close="closeDraft"><form v-if="draft" class="space-y-4" @submit.prevent="create"><p v-if="formError" class="alert-error" role="alert">{{ formError }}</p><fieldset :disabled="busy || !ready || createBlocked" class="space-y-4"><label class="form-grid-label"><span>{{ tUi("凭据名称") }}</span><input v-model.trim="draft.name" class="input w-full" maxlength="100" required /></label><label class="form-grid-label"><span>{{ tUi("节点与应用") }}</span><select v-model="targetKey" class="input w-full" required @change="draft.services = []"><option value="" disabled>{{ tUi("选择纳管应用") }}</option><option v-for="target in targets" :key="target.hostId + ':' + target.projectId" :value="target.hostId + ':' + target.projectId">{{ target.projectName }} · {{ target.hostId }}</option></select></label><fieldset class="space-y-2"><legend class="mb-2 text-sm">{{ tUi("允许接入的服务") }}</legend><label v-for="service in selected?.services || []" :key="service" class="flex gap-2 text-sm"><input v-model="draft.services" type="checkbox" :value="service" />{{ service }}</label></fieldset></fieldset><button v-if="createBlocked" type="button" class="btn-primary" @click="verify">{{ tUi("关闭并核对凭据") }}</button><button v-else class="btn-primary" :disabled="busy || !ready || !draft.services.length">{{ tUi("创建凭据") }}</button></form></BaseModal>
    <BaseModal :show="!!token" :title='tUi("遥测凭据（仅显示一次）")' @close="token = ''"><p class="text-sm leading-6">{{ tUi("保存到应用的安全凭据配置中。请求头使用 Authorization: Bearer 后接凭据；不要放入 URL 或公开日志。关闭后无法再次查看。") }}</p><textarea :value="token" class="input w-full mt-3 font-mono text-xs" rows="3" readonly :aria-label='tUi("遥测接入凭据")' /><p class="mt-3 text-xs text-surface-400">{{ tUi("常用导出配置：endpoint={0}，protocol=http/json。不同语言导出器支持情况不同，详见 docs/public/INCIDENT_CORRELATION.md。", [endpoint]) }}</p></BaseModal>
  </div>
</template>
<script setup>
import { msg as tUi } from '../i18n/index.js';

import { ref, computed, nextTick, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue';
import { matchesApplication } from '../lib/application-scope.js';
const props = defineProps({ scope: { type: Object, default: null } });
import { api } from '../api/client.js';
import BaseModal from './common/BaseModal.vue';
import { onAuthEpochChange } from '../lib/auth-context.js';
import { maintenanceError } from '../composables/useMaintenancePanel.js';
const credentials = ref([]), targets = ref([]), error = ref(''), notice = ref(''), formError = ref(''), draft = ref(null), targetKey = ref(''), token = ref(''), busy = ref(false), loaded = ref(false), ready = ref(false), loading = ref(false), createBlocked = ref(false);
const endpoint = window.location.origin + '/otlp';
const selected = computed(() => targets.value.find(row => row.hostId + ':' + row.projectId === targetKey.value));
let active = false, disposed = false, epoch = 0, controller;
async function load() {
  if (!active || loading.value || busy.value) return; const current = ++epoch; loading.value = true; ready.value = false; controller = new AbortController();
  try {
    const [state, projects] = await Promise.all([api.getSreResource('telemetry/credentials', controller.signal), api.getSreTargets(controller.signal)]);
    if (active && current === epoch) {
      if (!Array.isArray(state?.credentials) || !Array.isArray(projects?.targets)) throw new Error('凭据或项目目录响应不完整，请重新读取');
      credentials.value = state.credentials.filter(row => matchesApplication(row, props.scope)); targets.value = projects.targets.filter(row => matchesApplication(row, props.scope)); loaded.value = true; ready.value = true; error.value = '';
    }
  }
  catch (cause) { if (active && current === epoch) error.value = cause.message; }
  finally { if (current === epoch) loading.value = false; }
}
function closeDraft() { if (busy.value) return; draft.value = null; targetKey.value = ''; formError.value = ''; createBlocked.value = false; }
function open() { if (!active || busy.value || !ready.value) return; draft.value = { name: '', services: [] }; targetKey.value = ''; formError.value = ''; createBlocked.value = false; notice.value = ''; }
function verify() { closeDraft(); return load(); }
async function act(work, complete) {
  if (!active || busy.value || !ready.value) return; controller?.abort(); loading.value = false; const current = ++epoch; busy.value = true; formError.value = ''; error.value = ''; notice.value = '';
  let refresh = false;
  try { const result = await work(); if (active && current === epoch) { complete(result); refresh = true; } }
  catch (cause) { if (active && current === epoch) {
    const uncertain = ![400, 403, 404, 422, 429].includes(cause?.status);
    if (uncertain) ready.value = false;
    if (draft.value) { createBlocked.value = uncertain; formError.value = maintenanceError(cause, true) + (uncertain ? ' 若出现新凭据但未取得密钥，请先停用该凭据再重新创建。' : ''); }
    else error.value = maintenanceError(cause, true);
  } }
  finally { busy.value = false; if (active && (refresh || current !== epoch)) void load(); }
}
function create() {
  if (!selected.value || !draft.value || createBlocked.value || !draft.value.services.length) return;
  const target = selected.value, payload = { name: draft.value.name, services: [...draft.value.services], hostId: target.hostId, projectId: target.projectId };
  if (payload.services.some(service => !target.services.includes(service))) return;
  return act(() => api.sreOperation('telemetry/credentials', payload), result => {
    if (typeof result?.token !== 'string' || !result.token) throw new Error('未收到一次性凭据，请先核对是否已创建');
    draft.value = null; token.value = result.token; notice.value = '接入凭据已创建。';
  });
}
function revoke(credential) { return act(() => api.sreOperation('telemetry/credentials/' + encodeURIComponent(credential.id), {}, 'DELETE'), result => {
  if (result?.revoked !== true) throw new Error('停用结果响应不完整');
  notice.value = '凭据已停用，新的遥测写入将被拒绝。';
}); }
function start() { if (active || disposed) return; active = true; void load(); }
function clearContext() { controller?.abort(); epoch++; loading.value = ready.value = loaded.value = false; token.value = ''; draft.value = null; targetKey.value = ''; credentials.value = []; targets.value = []; error.value = notice.value = formError.value = ''; createBlocked.value = false; }
function stop() { active = false; clearContext(); }
const stopAuth = onAuthEpochChange(() => { clearContext(); const owner = epoch; void nextTick(() => { if (active && owner === epoch) void load(); }); });
onMounted(start); onActivated(start); onDeactivated(stop); onBeforeUnmount(() => { disposed = true; stop(); stopAuth(); });
</script>

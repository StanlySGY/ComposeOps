<template>
  <div class="page-shell reliability-view">
    <div class="page-header"><div><div class="eyebrow">{{ tUi("目标 · 观测 · 授权 · 效果") }}</div><h1 class="page-title">{{ tUi("应用可靠性") }}</h1><p class="page-subtitle">{{ tUi("为应用定义可用性目标，用持续证据约束自动处置。") }}</p></div><div class="flex flex-wrap gap-2"><router-link :to="applicationLocation('onboarding', scope)" class="btn-primary">{{ tUi("应用接入向导") }}</router-link><router-link to="/oncall?from=reliability" class="btn-secondary">{{ tUi("故障工作台") }}</router-link><button class="btn-primary" :disabled="busy || !ready || writeBlocked" @click="edit()">{{ tUi("添加应用目标") }}</button></div></div>
    <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}<button class="text-link ml-2" :disabled="busy || loading" @click="verify">{{ tUi("刷新数据") }}</button></p>
    <p v-if="loaded && !ready" class="text-sm text-status-warn" role="status">{{ tUi("当前为上次读取的目标；重新读取并核对后才能继续操作。") }}</p>
    <p v-if="notice" class="text-sm text-status-ok" role="status">{{ tUi(notice) }}</p>
    <nav class="flex flex-wrap gap-2" :aria-label='tUi("可靠性功能")'><button v-for="item in tabs" :key="item.key" class="btn-secondary" :class="{ 'border-emerald-500 text-emerald-300': tab === item.key }" :aria-current="tab === item.key ? 'page' : undefined" @click="router.replace(applicationLocation(item.key, scope))">{{ tUi(item.label) }}</button></nav>
    <div v-if="scope" class="flex flex-wrap items-center gap-3 text-sm" role="status"><span class="min-w-0 break-all" :title="scope.projectId">{{ tUi('当前应用范围') }}：{{ scopeName }} · {{ scope.hostId }}</span><router-link class="text-link" :to="applicationLocation('journey', scope)">{{ tUi('查看应用进度') }}</router-link><router-link class="text-link" :to="applicationLocation(tab)">{{ tUi('查看全部应用') }}</router-link><span v-if="['platform', 'evaluations', 'reports'].includes(tab)" class="text-surface-400">{{ tUi('此页展示平台全局信息') }}</span></div>
    <ApplicationJourney v-if="tab === 'journey'" :scope="scope" />
    <ApplicationOnboarding :key="panelKey" :scope="scope" :operation-id="operationId" v-else-if="tab === 'onboarding'" />
    <ReliabilityReleases :key="panelKey" :scope="scope" :operation-id="operationId" v-else-if="tab === 'releases'" :profiles="visibleProfiles" />
    <ReliabilityBusiness :key="panelKey" :scope="scope" :operation-id="operationId" v-else-if="tab === 'business'" />
    <ReliabilityTelemetry :key="panelKey" :scope="scope" v-else-if="tab === 'telemetry'" />
    <ReliabilityEvaluations v-else-if="tab === 'evaluations'" />
    <ReliabilityHealth v-else-if="['platform', 'alerts'].includes(tab)" :key="panelKey" :scope="scope" :tab="tab" :profiles="visibleProfiles" />
    <ReliabilityOperations :key="panelKey" :scope="scope" :operation-id="operationId" v-else-if="tab !== 'targets'" :tab="tab" :profiles="visibleProfiles" />
    <template v-else>
    <section v-if="!scope" class="section-panel p-4" :aria-label='tUi("最近 30 天处置效果")'>
      <h2 class="text-sm font-semibold">{{ tUi("最近 30 天处置效果") }}</h2>
      <div class="mt-3 grid grid-cols-2 gap-4 lg:grid-cols-4"><div v-for="item in metrics" :key="item.label"><p class="text-xs text-surface-400">{{ tUi(item.label) }}</p><strong class="mt-1 block text-xl tabular-nums">{{ item.value }}</strong></div></div>
      <p class="mt-3 text-xs leading-5 text-surface-400">{{ tUi("{0} 个恢复样本 · 自动派发 {1} 次 · 人工派发 {2} 次 · 结果未知 {3} 次。恢复率包含当前未恢复事件；命令完成不等于恢复。", [insights.recoverySamples ?? 0, insights.automaticDispatches ?? 0, insights.manualDispatches ?? 0, insights.effectOutcomes?.outcome_unknown ?? 0]) }}</p>
    </section>
    <div v-if="loading && !loaded" class="p-6 text-surface-400">{{ tUi("正在读取可靠性目标…") }}</div>
    <EmptyState v-else-if="ready && !visibleProfiles.length" icon="Activity" :title='tUi("添加第一个应用目标")' :description='tUi("选择已纳管的服务和健康检查地址，先观察，再决定是否授权自动修复。")' />
    <div class="grid gap-4 xl:grid-cols-2">
      <section v-for="profile in visibleProfiles" :key="profile.id" class="section-panel min-w-0 p-4 sm:p-5" :aria-label="profile.projectName + ' / ' + profile.serviceName">
        <div class="flex flex-wrap items-start justify-between gap-2"><div class="min-w-0"><p class="text-xs text-surface-400">{{ tUi("{0} · 版本 {1}", [profile.hostId, profile.version]) }}</p><h2 class="mt-1 break-words text-lg font-semibold">{{ profile.projectName }} / {{ profile.serviceName }}</h2><router-link class="text-link text-xs" :to="applicationLocation('journey', profile)">{{ tUi("查看应用进度") }}</router-link></div><span class="status-badge" :class="probeTone(profile)">{{ tUi(probeLabel(profile)) }}</span></div>
        <p class="mt-3 break-all font-mono text-xs text-surface-400">{{ profile.config.url }}</p>
        <p class="mt-2 text-xs text-surface-400">{{ tUi("目标 {0}% · {1} 天窗口 · HTTP {2} · {3} ms 内响应", [profile.config.targetPercent, profile.config.windowDays, profile.config.expectedStatus, profile.config.maxLatencyMs]) }}</p>
        <dl class="mt-4 grid grid-cols-2 gap-3 text-sm"><div><dt class="text-xs text-surface-400">{{ tUi("已观测可用率") }}</dt><dd class="mt-1">{{ percent(profile.statistics.observedAvailabilityPercent) }}</dd></div><div><dt class="text-xs text-surface-400">{{ tUi("观测覆盖率") }}</dt><dd class="mt-1">{{ percent(profile.statistics.coveragePercent) }}</dd></div><div><dt class="text-xs text-surface-400">{{ tUi("剩余错误预算（含缺测）") }}</dt><dd class="mt-1" :class="profile.statistics.budgetRemainingMs < 0 ? 'text-status-warn' : 'text-status-ok'">{{ duration(profile.statistics.budgetRemainingMs) }}</dd></div><div><dt class="text-xs text-surface-400">{{ tUi("最近观测") }}</dt><dd class="mt-1">{{ time(profile.latest?.at) }}</dd></div></dl>
        <p class="mt-3 text-xs leading-5 text-surface-400">{{ tUi("缺测 {0} · {1} 个样本。覆盖率不足时，已观测可用率不能代表整个窗口。", [duration(profile.statistics.unknownMs), profile.statistics.samples]) }}</p>
        <p v-if="profile.latest?.reason" class="mt-2 text-xs text-status-warn">{{ profile.latest.reason }}</p>
        <div class="mt-4 border-t border-surface-800 pt-4"><div class="flex flex-wrap items-center justify-between gap-2"><h3 class="text-sm font-semibold">{{ tUi("有界自动修复") }}</h3><span class="text-xs" :class="policyActive(profile) ? 'text-status-ok' : 'text-surface-400'">{{ tUi(policyLabel(profile)) }}</span></div><p class="mt-2 text-xs leading-5 text-surface-400">{{ tUi("仅对持续探针失败的单副本服务重启一次；每个故障最多一次，结果不明时停止。多副本服务保留人工处置。") }}</p><p v-if="profile.policy" class="mt-2 text-xs text-surface-400">{{ tUi("每 24 小时最多 {0} 次 · 冷却 {1} · 授权至 {2}", [profile.policy.maxDaily, duration(profile.policy.cooldownMs), time(profile.policy.expiresAt)]) }}</p></div>
        <div class="mt-4 flex flex-wrap gap-2"><button class="btn-secondary btn-sm" @click="askAgent(profile)">{{ tUi("交给 AI 分析与操作") }}</button><button class="btn-secondary btn-sm" :disabled="busy || !ready || writeBlocked" @click="edit(profile)">{{ tUi("编辑目标") }}</button><button class="btn-secondary btn-sm" :disabled="busy || !ready || writeBlocked || !profile.enabled" @click="authorize(profile)">{{ tUi("审阅自动授权") }}</button><button v-if="profile.policy?.enabled" class="btn-secondary btn-sm" :disabled="busy || !ready || writeBlocked" @click="disablePolicy(profile)">{{ tUi("停止自动处置") }}</button><button v-if="profile.enabled" class="btn-secondary btn-sm" :disabled="busy || !ready || writeBlocked" @click="pause(profile)">{{ tUi("暂停探针与授权") }}</button><button class="btn-secondary btn-sm" :disabled="busy || !ready || writeBlocked" @click="archiveTarget = profile">{{ tUi("归档目标") }}</button></div>
      </section>
    </div>
    </template>
    <BaseModal :show="!!draft" :title="draft?.id ? tUi(&quot;编辑应用可靠性目标&quot;) : tUi(&quot;添加应用可靠性目标&quot;)" :close-disabled="busy" size-class="max-w-xl" @close="closeEditors">
      <form v-if="draft" class="space-y-4" @submit.prevent="save"><p v-if="formError" class="alert-error" role="alert">{{ formError }}</p><fieldset :disabled="busy || !ready || writeBlocked || (!draft.id && !targetsReady)" class="space-y-4">
        <p v-if="draft.id" class="text-sm">{{ draft.projectName }} / {{ draft.serviceName }} · {{ draft.hostId }}<span class="mt-1 block text-xs text-status-warn">{{ tUi("保存后开始新的观测窗口，已有自动授权会停用，需要重新审阅。") }}</span></p>
        <template v-else><label class="form-grid-label"><span>{{ tUi("纳管项目") }}</span><select v-model="targetKey" class="input w-full" required @change="chooseProject"><option value="" disabled>{{ tUi("选择项目与节点") }}</option><option v-for="target in targets" :key="target.hostId + ':' + target.projectId" :value="target.hostId + ':' + target.projectId">{{ target.projectName }} · {{ target.hostId }}</option></select></label><label class="form-grid-label"><span>{{ tUi("Compose 服务") }}</span><select v-model="draft.serviceName" class="input w-full" required><option v-for="service in selectedTarget?.services || []" :key="service" :value="service">{{ service }}</option></select></label></template>
        <label class="form-grid-label"><span>{{ tUi("HTTP 健康检查地址") }}</span><input v-model="draft.config.url" class="input w-full" type="url" placeholder="https://app.example/health" required /><span class="text-xs text-surface-400">{{ tUi("从 ComposeOps 所在网络访问；不跟随跳转，不支持凭据或查询参数。") }}</span></label>
        <div class="grid grid-cols-2 gap-3"><label class="form-grid-label"><span>{{ tUi("预期状态码") }}</span><input v-model.number="draft.config.expectedStatus" class="input w-full" type="number" min="100" max="599" required /></label><label class="form-grid-label"><span>{{ tUi("响应延迟目标（ms）") }}</span><input v-model.number="draft.config.maxLatencyMs" class="input w-full" type="number" min="50" max="10000" required /></label><label class="form-grid-label"><span>{{ tUi("请求超时（ms）") }}</span><input v-model.number="draft.config.timeoutMs" class="input w-full" type="number" min="200" max="10000" required /></label><label class="form-grid-label"><span>{{ tUi("连续失败触发次数") }}</span><input v-model.number="draft.config.failureThreshold" class="input w-full" type="number" min="2" max="10" required /></label><label class="form-grid-label"><span>{{ tUi("可用率目标（%）") }}</span><input v-model.number="draft.config.targetPercent" class="input w-full" type="number" min="90" max="100" step="0.01" required /></label><label class="form-grid-label"><span>{{ tUi("统计窗口（天）") }}</span><input v-model.number="draft.config.windowDays" class="input w-full" type="number" min="1" max="30" required /></label></div>
        <label class="flex items-center gap-2 text-sm"><input v-model="draft.enabled" type="checkbox" />{{ tUi("启用只读探针（每 30 秒）") }}</label>
        </fieldset><div class="flex justify-end gap-2"><button class="btn-secondary" type="button" :disabled="busy" @click="closeEditors">{{ tUi("取消") }}</button><button v-if="writeBlocked || !ready" class="btn-primary" type="button" :disabled="busy || loading" @click="verify">{{ tUi("关闭并核对目标") }}</button><button v-else class="btn-primary" type="submit" :disabled="busy || (!draft.id && !targetsReady)">{{ busy ? tUi("保存中…") : tUi("保存目标") }}</button></div></form>
    </BaseModal>
    <BaseModal :show="!!policyDraft && !confirmPolicy" :title='tUi("审阅应用自动修复授权")' :close-disabled="busy" size-class="max-w-xl" @close="policyDraft = null">
      <form v-if="policyDraft" class="space-y-4" @submit.prevent="reviewPolicy"><fieldset class="space-y-4" :disabled="busy || !ready || writeBlocked"><p class="text-sm font-semibold">{{ tUi("{0} / {1} · {2} · 目标版本 {3}", [policyDraft.profile.projectName, policyDraft.profile.serviceName, policyDraft.profile.hostId, policyDraft.profile.version]) }}</p><p class="text-xs leading-6 text-surface-400">{{ tUi("授权 container-restart-v1 流程在持续故障时自动执行，无需逐次点击批准。重启会造成短暂中断；拒绝策略、版本和身份检查仍然生效。") }}</p><div class="grid grid-cols-2 gap-3"><label class="form-grid-label"><span>{{ tUi("有效天数") }}</span><input v-model.number="policyDraft.days" class="input w-full" type="number" min="1" max="30" required /></label><label class="form-grid-label"><span>{{ tUi("每 24 小时最多次数") }}</span><input v-model.number="policyDraft.maxDaily" class="input w-full" type="number" min="1" max="10" required /></label><label class="form-grid-label"><span>{{ tUi("冷却分钟数") }}</span><input v-model.number="policyDraft.cooldownMinutes" class="input w-full" type="number" min="5" max="1440" required /></label><label class="form-grid-label"><span>{{ tUi("维护暂停小时数") }}</span><input v-model.number="policyDraft.maintenanceHours" class="input w-full" type="number" min="0" max="720" required /></label></div><div class="flex justify-end gap-2"><button type="button" class="btn-secondary" @click="policyDraft = null">{{ tUi("取消") }}</button><button type="submit" class="btn-primary">{{ tUi("核对并继续") }}</button></div></fieldset></form>
    </BaseModal>
    <ConfirmDialog :show="!!archiveTarget" :title='tUi("归档应用目标")' :confirm-text='tUi("确认归档")' tone="warning" :busy="busy" :message="archiveTarget ? `${archiveTarget.projectName} / ${archiveTarget.serviceName}` : ''" @cancel="archiveTarget = null" @confirm="archive"><p class="text-sm">{{ tUi("停止探针与自动授权，关闭旧版本故障。历史证据保留，归档不代表恢复。") }}</p></ConfirmDialog>
    <ConfirmDialog :show="confirmPolicy" :title='tUi("启用有界自动重启")' :confirm-text='tUi("确认授权")' :busy="busy" tone="warning" :message="policyDraft ? `${policyDraft.profile.projectName} / ${policyDraft.profile.serviceName} · ${policyDraft.profile.hostId}` : ''" @cancel="confirmPolicy = false" @confirm="savePolicy"><p class="text-sm leading-6">{{ tUi("每 24 小时最多 {0} 次，冷却 {1} 分钟，有效 {2} 天。仅对已审阅的目标版本 {3} 授权，可随时停止。", [policyDraft?.maxDaily, policyDraft?.cooldownMinutes, policyDraft?.days, policyDraft?.profile.version]) }}</p><p v-if="formError" class="alert-error" role="alert">{{ formError }}</p></ConfirmDialog>
  </div>
</template>
<script setup>
import { currentLocale as uiLocale } from '../i18n/index.js';

import { msg as tUi } from '../i18n/index.js';

import { useAgentConsole } from '../composables/useAgentConsole.js';
const { openAgent } = useAgentConsole();
function askAgent(profile) {
  openAgent({ page: '应用可靠性', hostId: profile.hostId, projectId: profile.projectId, projectName: profile.projectName, serviceName: profile.serviceName, containerId: '',
    summary: `健康目标：${profile.projectName} / ${profile.serviceName}`,
    state: JSON.stringify({ resource: { type: 'sre-profile', id: profile.id, version: profile.version }, hostId: profile.hostId, projectId: profile.projectId, serviceName: profile.serviceName, enabled: profile.enabled }) });
}

import { computed, ref, nextTick, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ReliabilityOperations from '../components/ReliabilityOperations.vue';
import ReliabilityHealth from '../components/ReliabilityHealth.vue';
import ReliabilityEvaluations from '../components/ReliabilityEvaluations.vue';
import ReliabilityTelemetry from '../components/ReliabilityTelemetry.vue';
import ReliabilityBusiness from '../components/ReliabilityBusiness.vue';
import ReliabilityReleases from '../components/ReliabilityReleases.vue';
import ApplicationJourney from '../components/ApplicationJourney.vue';
import { applicationScope, applicationLocation, matchesApplication } from '../lib/application-scope.js';
import { useAgentPageContext } from '../composables/useAgentPageContext.js';
import ApplicationOnboarding from '../components/ApplicationOnboarding.vue';
import { api } from '../api/client.js';
import { onAuthEpochChange } from '../lib/auth-context.js';
import { maintenanceError } from '../composables/useMaintenancePanel.js';
import BaseModal from '../components/common/BaseModal.vue';
import ConfirmDialog from '../components/common/ConfirmDialog.vue';
import EmptyState from '../components/common/EmptyState.vue';
const route = useRoute(), router = useRouter();
const tabs = [{ key: 'journey', label: '应用进度' }, { key: 'onboarding', label: '接入向导' }, { key: 'targets', label: '应用目标' }, { key: 'releases', label: '应用发布' }, { key: 'changes', label: '单服务变更' }, { key: 'business', label: '业务恢复' }, { key: 'recovery', label: '恢复演练' }, { key: 'alerts', label: '可靠性告警' }, { key: 'platform', label: '平台健康' }, { key: 'telemetry', label: '遥测接入' }, { key: 'evaluations', label: '诊断评测' }, { key: 'reports', label: '效果复盘' }];
const tab = computed(() => tabs.some(item => item.key === route.query.tab) ? route.query.tab : 'targets');
const operationId = computed(() => typeof route.query.operationId === 'string' ? route.query.operationId : '');
const scope = computed(() => applicationScope(route.query));
const identity = ref(0);
const panelKey = computed(() => JSON.stringify([identity.value, tab.value, scope.value]));
const visibleProfiles = computed(() => profiles.value.filter(row => matchesApplication(row, scope.value)));
const scopeName = computed(() => visibleProfiles.value[0]?.projectName || scope.value?.projectId || '');
const archiveTarget = ref(null);
const profiles = ref([]), targets = ref([]), insights = ref({}), error = ref(''), notice = ref(''), formError = ref('');
const ready = ref(false), targetsReady = ref(false), writeBlocked = ref(false);
const loading = ref(false), loaded = ref(false), busy = ref(false), draft = ref(null), policyDraft = ref(null), confirmPolicy = ref(false), targetKey = ref(''), checkedNow = ref(Date.now());
let active = false, disposed = false, version = 0, contextVersion = 0, timer, controller, targetsController;
const selectedTarget = computed(() => targets.value.find(target => target.hostId + ':' + target.projectId === targetKey.value));
const percent = value => value == null ? tUi('暂无数据') : Number(value).toFixed(2) + '%';
const duration = value => value == null ? tUi('暂无数据') : (value < 0 ? '超支 ' : '') + (Math.abs(value) / 60000).toFixed(1) + ' 分钟';
const time = value => value ? new Date(value).toLocaleString(uiLocale(), { hour12: false }) : tUi('暂无数据');
const metrics = computed(() => [{ label: '故障事件', value: insights.value.incidents ?? '—' }, { label: '已验证恢复', value: insights.value.resolved ?? '—' }, { label: '恢复时间中位数', value: duration(insights.value.medianRecoveryMs) }, { label: '重复故障目标', value: insights.value.recurringTargets ?? '—' }]);
const fresh = profile => profile.latest && checkedNow.value - profile.latest.at <= 60000;
const probeLabel = profile => !profile.enabled ? '已暂停' : !fresh(profile) || profile.latest.outcome === 'unknown' ? '观测不足' : profile.latest.outcome === 'good' ? '探针达标' : '探针未达标';
const probeTone = profile => profile.enabled && fresh(profile) && profile.latest.outcome === 'good' ? 'text-status-ok' : 'text-status-warn';
const policyActive = profile => profile.enabled && profile.policy?.enabled && profile.policy.profileVersion === profile.version && profile.policy.expiresAt > checkedNow.value && profile.policy.maintenanceUntil <= checkedNow.value;
const policyLabel = profile => !profile.policy?.enabled ? '未授权自动处置' : profile.policy.maintenanceUntil > checkedNow.value ? '维护暂停中' : policyActive(profile) ? '预授权生效' : '授权已失效';
async function load() {
  if (!active || loading.value || busy.value || writeBlocked.value) return;
  checkedNow.value = Date.now();
  const current = ++version; controller = new AbortController(); loading.value = true;
  try {
    const result = await api.getSreProfiles(controller.signal);
    if (!active || current !== version) return;
    if (!Array.isArray(result?.profiles)) throw new Error('目标目录响应不完整，请重新读取');
    const reviewed = policyDraft.value?.profile || (draft.value?.id ? draft.value : archiveTarget.value);
    if (reviewed) {
      const live = result.profiles.find(row => row.id === reviewed.id);
      if (!live || live.version !== reviewed.version || (live.policy?.version || 0) !== (reviewed.policy?.version || 0)) {
        closeEditors(); notice.value = '目标或授权版本已变化，请重新审阅。';
      }
    }
    profiles.value = result.profiles; insights.value = result.insights || {}; error.value = ''; loaded.value = ready.value = true;
  } catch (cause) { if (active && current === version) {
    ready.value = false; error.value = cause.message || '可靠性数据读取失败';
    confirmPolicy.value = false; policyDraft.value = archiveTarget.value = null;
  } }
  finally { if (current === version) loading.value = false; }
}
function closeEditors() {
  if (busy.value) return;
  clearEditors();
}
function clearEditors() {
  targetsController?.abort(); draft.value = policyDraft.value = archiveTarget.value = null; confirmPolicy.value = false;
  targetKey.value = ''; targets.value = []; targetsReady.value = false; formError.value = '';
}
function verify() { if (busy.value) return; closeEditors(); writeBlocked.value = false; ready.value = false; return load(); }
function chooseProject() { if (draft.value && selectedTarget.value) Object.assign(draft.value, { hostId: selectedTarget.value.hostId, projectId: selectedTarget.value.projectId, projectName: selectedTarget.value.projectName, serviceName: selectedTarget.value.services[0] || '' }); }
async function edit(profile) {
  if (!active || busy.value || !ready.value || writeBlocked.value) return;
  closeEditors(); notice.value = '';
  draft.value = profile ? JSON.parse(JSON.stringify(profile)) : { enabled: true, config: { url: '', expectedStatus: 200, timeoutMs: 3000, maxLatencyMs: 1000, targetPercent: 99.9, windowDays: 7, failureThreshold: 3 } };
  if (!profile) {
    const current = draft.value, context = contextVersion;
    targetsController = new AbortController();
    try {
      const result = await api.getSreTargets(targetsController.signal);
      if (!active || context !== contextVersion || draft.value !== current) return;
      if (!Array.isArray(result?.targets)) throw new Error('项目目录响应不完整');
      targets.value = result.targets.filter(row => matchesApplication(row, scope.value)); targetsReady.value = true;
      if (scope.value && targets.value.length === 1) { targetKey.value = targets.value[0].hostId + ':' + targets.value[0].projectId; chooseProject(); }
    } catch (cause) { if (active && context === contextVersion && draft.value === current) formError.value = cause.message || '项目读取失败'; }
  }
}
async function mutate(action, message, done = () => {}) {
  if (!active || busy.value || !ready.value || writeBlocked.value) return;
  const context = contextVersion; controller?.abort(); version++; loading.value = false;
  busy.value = true; formError.value = ''; error.value = ''; notice.value = ''; let refresh = false;
  try {
    const result = await action();
    if (active && context === contextVersion) {
      if (!result?.profile?.id && !result?.policy?.id) throw new Error('操作响应不完整');
      done(); notice.value = message; refresh = true;
    }
  } catch (cause) {
    if (active && context === contextVersion) {
      const retryableInput = [400, 422, 429].includes(cause?.status);
      if (!retryableInput) {
        ready.value = false; writeBlocked.value = true;
        confirmPolicy.value = false; policyDraft.value = archiveTarget.value = null;
      }
      formError.value = maintenanceError(cause, true) + (!retryableInput && [403, 404, 409].includes(cause?.status) ? ' 请刷新数据并重新审阅。' : '');
      error.value = formError.value;
    }
  } finally {
    busy.value = false;
    if (active && (refresh || context !== contextVersion)) void load();
  }
}
function save() {
  if (!draft.value || (!draft.value.id && (!targetsReady.value || !selectedTarget.value?.services.includes(draft.value.serviceName)))) return;
  const value = JSON.parse(JSON.stringify(draft.value));
  return mutate(() => api.saveSreProfile(value), '应用目标已保存，自动授权需要独立确认。', () => { draft.value = null; });
}
function archive() { if (!archiveTarget.value) return; const id = archiveTarget.value.id; return mutate(() => api.archiveSreProfile(id), '应用目标已归档，历史证据保留。', () => { archiveTarget.value = null; }); }
function pause(profile) { return mutate(() => api.pauseSreProfile(profile.id), '已暂停探针并撤销自动处置授权。'); }
function authorize(profile) {
  if (!active || busy.value || !ready.value || writeBlocked.value || !profile.enabled) return;
  closeEditors(); policyDraft.value = { profile: JSON.parse(JSON.stringify(profile)), days: 7, maxDaily: profile.policy?.maxDaily || 1, cooldownMinutes: (profile.policy?.cooldownMs || 3600000) / 60000, maintenanceHours: 0 };
}
function reviewPolicy() { if (active && ready.value && !busy.value && !writeBlocked.value && policyDraft.value) confirmPolicy.value = true; }
function disablePolicy(profile) { return mutate(() => api.saveSreAutonomy(profile.id, { version: profile.policy.version, enabled: false }), '自动处置已停止。'); }
function savePolicy() { const value = policyDraft.value, now = Date.now(); if (!value || !confirmPolicy.value) return;
  const id = value.profile.id, payload = { version: value.profile.policy?.version || 0, profileVersion: value.profile.version, enabled: true, confirm: 'ENABLE_AUTONOMY', expiresAt: now + value.days * 86400000,
    cooldownMs: value.cooldownMinutes * 60000, maxDaily: value.maxDaily, maintenanceUntil: value.maintenanceHours ? now + value.maintenanceHours * 3600000 : 0 };
  return mutate(() => api.saveSreAutonomy(id, payload), '应用自动处置授权已保存。', () => { confirmPolicy.value = false; policyDraft.value = null; }); }
function clearContext() {
  controller?.abort(); targetsController?.abort(); version++; contextVersion++; loading.value = ready.value = loaded.value = targetsReady.value = writeBlocked.value = false;
  draft.value = policyDraft.value = archiveTarget.value = null; confirmPolicy.value = false; targetKey.value = '';
  profiles.value = []; targets.value = []; insights.value = {}; error.value = notice.value = formError.value = '';
}
function start() { if (active || disposed) return; active = true; void load(); timer = setInterval(() => void load(), 15000); }
function stop() { active = false; clearInterval(timer); clearContext(); }
const stopAuth = onAuthEpochChange(() => { identity.value++; clearContext(); const context = contextVersion; void nextTick(() => { if (active && context === contextVersion) void load(); }); });
watch(() => JSON.stringify([tab.value, scope.value]), () => { clearEditors(); if (busy.value) { contextVersion++; ready.value = false; } });
useAgentPageContext(() => ({ page: '应用可靠性', ...(scope.value || {}), summary: tabs.find(item => item.key === tab.value)?.label, state: JSON.stringify({ tab: tab.value, hostId: scope.value?.hostId, projectId: scope.value?.projectId }) }));
onMounted(start); onActivated(start); onDeactivated(stop); onBeforeUnmount(() => { disposed = true; stop(); stopAuth(); });
</script>

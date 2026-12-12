<template>
  <article :id="`project-${project.id}`" :data-project-id="project.id" :data-project-name="project.projectName" :data-host-id="project.hostId || undefined" class="card service-project-card" :class="{ 'project-attention': attention, 'ring-1 ring-accent': focused, 'is-expanded': expanded }">
    <header class="service-project-card__header">
      <input type="checkbox" class="accent-accent" :checked="selected" :disabled="!project.managed || busy" :aria-label="tUi(&quot;选择 {0}&quot;, [project.projectName])" @change="$emit('toggle-select')" />
      <button class="icon-btn" :title="project.favorite ? tUi(&quot;取消收藏&quot;) : tUi(&quot;收藏项目&quot;)" :aria-label="project.favorite ? tUi(&quot;取消收藏&quot;) : tUi(&quot;收藏项目&quot;)" :aria-pressed="!!project.favorite" :disabled="favoriteSaving" @click="toggleFavorite(project)"><Star class="w-4 h-4" :class="project.favorite ? 'fill-amber-400 text-status-warn' : ''" /></button>
      <button class="service-project-card__toggle" :aria-expanded="expanded" :aria-controls="`project-detail-${project.id}`" @click="$emit('toggle-expand')">
        <span class="project-avatar" aria-hidden="true"><Boxes :size="19" /></span>
        <span class="project-identity"><strong>{{ project.projectName }}</strong><span>{{ project.note || project.owner || tUi("Compose 项目") }}</span></span>
        <span class="project-health-summary"><StatusBadge :status="project.status" :health="project.containers.some(container => container.health === 'unhealthy') ? 'unhealthy' : ''" /><span v-if="project.status !== 'running' || project.operationalIntent === 'maintenance' || project.operationalIntent === 'stopped'" class="text-xs text-muted">{{ tUi(attentionSummary.label) }}</span><span class="project-container-count">{{ tUi("{0}/{1} 容器运行", [runningCount, project.containers.length]) }}</span></span>
        <span class="project-mode">{{ project.managed ? (project.editable ? 'Compose' : tUi("容器模式")) : tUi("未纳管") }}</span>
        <span class="project-path" :title="project.workingDir">{{ project.workingDir }}</span>
        <ChevronDown class="w-4 h-4 text-surface-400 shrink-0 transition-transform" :class="{ 'rotate-180': expanded }" />
      </button>
      <WebUiLauncher v-if="webuiLinks.length" :links="webuiLinks" class="hidden lg:inline-flex" @configure="webuiService = $event; webuiOpen = true" />
      <ImageUpdatePanel :project="project" compact @result="updateInfo = $event" @open="$emit('upgrade')" />
      <button class="icon-btn hidden sm:inline-flex" :title='tUi("编辑备注")' :aria-label='tUi("编辑备注")' @click="editNote"><Pencil class="w-4 h-4" /></button>
    </header>
    <nav v-if="!expanded" class="flex flex-wrap items-center gap-1 border-t border-surface-800/50 px-3 py-2" :aria-label="tUi(&quot;{0} 快捷操作&quot;, [project.projectName])">
      <CapabilityLink v-for="action in quickActions" :key="action.label" class="btn-ghost btn-sm gap-1.5" :disabled="!project.managed || action.disabled" :reason="!project.managed ? tUi(&quot;项目尚未纳管&quot;) : tUi(&quot;容器运行后才能打开终端&quot;)" :to="action.to"><component :is="action.icon" class="h-3.5 w-3.5" />{{ tUi(action.label) }}</CapabilityLink>
      <span class="ml-auto text-xs text-muted">{{ tUi("{0} 个容器", [project.containers.length]) }}</span>
    </nav>

    <div v-if="webuiLinks.length" class="px-3 pb-2 lg:hidden"><WebUiLauncher :links="webuiLinks" @configure="webuiService = $event; webuiOpen = true" /></div>
    <div v-if="expanded" :id="`project-detail-${project.id}`" class="project-detail">
      <div class="flex flex-wrap items-center gap-2 px-3 py-2 text-xs"><label :for="`intent-${project.id}`">{{ tUi("运行意图") }}</label><select :id="`intent-${project.id}`" class="input max-w-44" v-model="intentDraft" :disabled="intentSaving" @change="saveIntent($event.target.value)"><option v-for="(label, value) in operationalIntentLabels" :key="value" :value="value">{{ label }}</option></select><span class="text-muted">{{ tUi("仅标注预期，不启停容器；异常证据仍提示。") }}</span><span v-if="intentSaving" role="status">{{ tUi("保存中…") }}</span></div>
      <div v-if="attention" class="project-attention-summary"><AlertTriangle :size="16" /><span><strong>{{ tUi(attentionSummary.label) }}</strong> · {{ attentionSummary.detail }}</span><span class="hidden md:inline text-muted ml-auto">{{ tUi("先查看日志定位原因，再决定是否重启") }}</span></div>
      <router-link v-if="project.managed" class="text-link text-xs px-3" :to="{ path: '/reliability', query: { tab: 'journey', hostId: project.hostId || 'local', projectId: project.id } }">{{ tUi('查看应用进度') }}</router-link>
      <div class="project-actions" role="group" :aria-label="tUi(&quot;{0} 项目操作&quot;, [project.projectName])">
        <CapabilityLink v-if="project.containers.length !== 1" class="btn-primary" :disabled="!project.managed" :reason='tUi("纳管项目后可查看日志")' :to="toolLocation('logs', attentionContainer?.id)"><ScrollText :size="16" />{{ attention ? tUi("查看异常日志") : tUi("项目日志") }}</CapabilityLink>
        <CapabilityLink class="btn-secondary" :disabled="!project.editable" :reason='tUi("需要可访问的 Compose 目录")' :to="toolLocation('compose')"><FileCode2 :size="16" />{{ tUi("配置") }}</CapabilityLink>
        <CapabilityLink class="btn-secondary" :disabled="!project.editable" :reason='tUi("需要可访问的 Compose 目录")' :to="toolLocation('review')"><FileCode2 :size="16" />{{ tUi("评审") }}</CapabilityLink>
        <CapabilityLink class="btn-ghost" :disabled="!project.managed" :reason='tUi("项目尚未纳管")' :to="{ ...toolLocation('review'), query: { ...toolLocation('review').query, tab: 'rollback' } }"><History :size="16" />{{ tUi("回滚") }}</CapabilityLink>
        <button class="btn-ghost" :disabled="!project.editable || locked" @click="$emit('env')"><KeyRound :size="16" />{{ tUi("环境变量") }}</button>
        <button class="btn-ghost" :disabled="!project.managed || locked" @click="$emit('activity')"><History :size="16" />{{ tUi("活动") }}</button>
        <span v-if="actionRunning" class="text-xs text-muted" role="status"><LoaderCircle class="inline w-3.5 h-3.5 animate-spin" />{{ tUi("正在执行…") }}</span>
        <ActionDisclosure class="ml-auto">
          <button :disabled="!project.managed || locked" @click="trigger('up')"><Play :size="15" />{{ project.editable ? tUi("应用配置 / 启动") : tUi("启动容器") }}</button>
          <button :disabled="!project.managed || locked" @click="trigger('restart')"><RotateCw :size="15" />{{ tUi("重启项目") }}</button>
          <button :disabled="!project.editable || locked" @click="trigger('pull')"><Download :size="15" />{{ tUi("拉取镜像") }}</button>
          <button :disabled="!project.editable || locked" @click="trigger('source-deploy')"><GitBranch :size="15" />{{ tUi("拉取源码并重建") }}</button>
          <button v-if="updateInfo?.hasUpdate" :disabled="!project.editable || locked" @click="$emit('upgrade')"><Sparkles :size="15" />{{ tUi("升级镜像") }}</button>
          <button :disabled="!project.managed || locked" @click="trigger('ps')"><ListTree :size="15" />{{ tUi("查看详细状态") }}</button>
          <button v-if="dbContainers.length" :disabled="!project.managed || locked" @click="$emit('db-dump')"><Database :size="15" />{{ tUi("备份数据库") }}</button>
          <button @click="webuiService = ''; webuiOpen = true"><Globe :size="15" />{{ tUi("访问入口") }}</button>
          <button @click="editNote"><Pencil :size="15" />{{ tUi("编辑备注") }}</button>
          <hr />
          <button class="text-status-error" :disabled="!project.managed || locked" @click="trigger('stop')"><Square :size="15" />{{ tUi("停止项目") }}</button>
        </ActionDisclosure>
      </div>
      <div v-if="!project.managed" class="alert-warning flex flex-wrap items-center gap-2"><span class="flex-1">{{ tUi("项目尚未纳管。纳管后可操作容器、查看日志与终端。") }}</span><router-link class="btn-secondary" :to="`/settings?tab=mounts&projectId=${project.id}`"><FolderCog :size="16" />{{ tUi("项目纳管") }}</router-link></div>
      <div v-else-if="!project.editable" class="project-capability-note"><FolderCog :size="15" /><span>{{ project.mountState === 'remote_api_only' ? tUi("此节点仅提供 Docker API。可管理容器，配置编辑需要 SSH 访问。") : tUi("当前管理已有容器。挂载 Compose 目录后可编辑并应用配置。") }}</span><router-link v-if="project.mountState !== 'remote_api_only'" :to="`/settings?tab=mounts&projectId=${project.id}`">{{ tUi("设置挂载") }}</router-link></div>

      <div class="project-container-table" :aria-label='tUi("Compose 服务列表")'>
        <div class="service-list-heading"><div><span class="service-list-eyebrow">{{ tUi("工作负载") }}</span><strong>{{ tUi("服务与容器") }}</strong><span>{{ tUi("服务级操作作用于该服务的全部副本；容器级操作只作用于单个容器") }}</span></div><div class="service-list-tools"><span class="service-total">{{ tUi("{0} 个服务 · {1} 个容器", [serviceGroups.length, project.containers.length]) }}</span><button v-if="serviceGroups.length > 1" class="service-view-toggle" @click="toggleAllServiceGroups">{{ allServicesCollapsed ? tUi("全部展开") : tUi("全部折叠") }}</button></div></div>
        <section v-for="group in serviceGroups" :key="group.name" :data-service-name="group.name" class="service-group" :class="{ 'service-group--attention': group.attention, 'resource-focused': focused && route.query.service === group.name }">
          <header class="service-group__header">
            <button class="service-group__summary" :aria-expanded="!isServiceCollapsed(group.name)" :aria-controls="'service-containers-' + project.id + '-' + group.name" @click="toggleServiceGroup(group.name)">
              <span class="service-group__glyph"><Boxes :size="17" /></span>
              <span class="service-group__identity"><strong>{{ group.name }}</strong><small>{{ tUi("{0} 个副本", [group.containers.length]) }}</small></span>
              <span class="service-group__health" :class="group.attention ? 'is-warning' : group.runningCount === group.containers.length ? 'is-healthy' : 'is-neutral'" :title="group.unhealthyCount ? tUi(&quot;{0} 个容器健康检查异常&quot;, [group.unhealthyCount]) : ''"><i></i>{{ tUi("{0}/{1} 运行", [group.runningCount, group.containers.length]) }}<span v-if="group.unhealthyCount">{{ tUi("· {0} 异常", [group.unhealthyCount]) }}</span></span>
              <ChevronDown :size="16" class="service-group__chevron" :class="{ 'is-collapsed': isServiceCollapsed(group.name) }" />
            </button>
            <div v-if="group.name !== '未标记服务'" class="service-group__actions" role="group" :aria-label="group.name + tUi(&quot; 服务级操作（作用于全部副本）&quot;)">
              <router-link class="service-action" :to="projectServiceLocation(project, group.name)">{{ tUi("服务详情") }}</router-link>
              <span class="service-action-scope">{{ tUi("服务级") }}</span>
              <button class="service-action" :disabled="locked || !project.managed" :title='tUi("启动此服务的全部容器副本")' @click="runServiceAction(group.name, 'start')"><Play :size="13" /><span>{{ tUi("启动") }}</span></button>
              <button class="service-action" :disabled="locked || !project.managed" :title='tUi("重启此服务的全部容器副本")' @click="runServiceAction(group.name, 'restart')"><RotateCw :size="13" /><span>{{ tUi("重启") }}</span></button>
              <button class="service-action service-action--danger" :disabled="locked || !project.managed" :title='tUi("停止此服务的全部容器副本")' @click="runServiceAction(group.name, 'stop')"><Square :size="12" /><span>{{ tUi("停止") }}</span></button>
            </div>
          </header>
          <div v-if="!isServiceCollapsed(group.name)" :id="'service-containers-' + project.id + '-' + group.name" class="service-group__body">
            <div v-for="container in group.containers" :key="container.id" class="project-container-row" :class="{ 'resource-focused': focused && route.query.containerId === container.id }" :data-container="container.id" :data-container-id="container.id">
              <div class="project-container-identity"><Box :size="17" class="container-glyph" /><div class="min-w-0"><strong>{{ container.name }}</strong><span :title="container.image">{{ container.image }}</span><ContainerPorts :container="container" :links="webuiLinks.filter(link => link.containerId === container.id)" /></div></div>
              <div class="project-container-state"><StatusBadge :status="container.state" :health="container.health" /><span v-if="metrics[container.id]" class="container-resource">CPU {{ metrics[container.id].cpu == null ? '—' : `${metrics[container.id].cpu.toFixed(1)}%` }} <i></i> {{ tUi("内存 {0}", [metrics[container.id].memUsageMB == null ? '—' : `${metrics[container.id].memUsageMB.toFixed(0)} MB`]) }}</span><span v-else-if="project.managed && container.state === 'running'" class="container-resource text-muted">{{ statsError || tUi("等待指标采样…") }}</span><SparklineChart v-if="metrics[container.id]?.history?.length >= 2" :cpu="metrics[container.id].history.map(p => p.cpuPercent)" :mem="metrics[container.id].history.map(p => p.memPercent)" class="hidden lg:block" /><span v-if="containerStateHint(container)" class="container-state-hint">{{ containerStateHint(container) }}</span></div>
              <div class="project-container-actions" role="group" :aria-label="container.name + tUi(&quot; 容器级操作&quot;)">
                <span class="container-action-scope">{{ tUi("容器级") }}</span>
                <CapabilityLink :disabled="!project.managed" :reason='tUi("项目尚未纳管")' :to="toolLocation('logs', container.id)" class="container-action" :aria-label='tUi("实时日志")'><ScrollText :size="15" /><span>{{ tUi("日志") }}</span></CapabilityLink>
                <CapabilityLink :disabled="!project.managed || container.state !== 'running'" :reason="!project.managed ? tUi(&quot;项目尚未纳管&quot;) : tUi(&quot;容器运行后才能打开终端&quot;)" :to="toolLocation('shell', container.id)" class="container-action" :aria-label='tUi("容器终端")'><TerminalSquare :size="15" /><span>{{ tUi("终端") }}</span></CapabilityLink>
                <CapabilityLink :disabled="!project.managed" :reason='tUi("项目尚未纳管")' :to="{ ...toolLocation('agent', container.id), query: { ...toolLocation('agent', container.id).query, diagnose: '1' } }" class="container-action" :aria-label='tUi("AI 诊断")'><Bot :size="15" /><span>{{ tUi("诊断") }}</span></CapabilityLink>
              </div>
            </div>
          </div>
        </section>
        <p v-if="!project.containers.length" class="service-empty-state"><Boxes :size="20" /><strong>{{ tUi("还没有运行中的容器") }}</strong><span>{{ tUi("应用 Compose 配置后，服务和容器副本会显示在这里。") }}</span></p>
      </div>
      <footer class="project-detail-footer">
        <span class="truncate" :title="project.workingDir"><FolderOpen :size="13" />{{ project.workingDir || tUi("未提供工作目录") }}</span>
        <span v-if="dependencyText" class="truncate" :title="tUi(dependencyText)"><GitBranch :size="13" />{{ tUi(dependencyText) }}</span>
        <span v-if="imageState === 'updated'" class="text-status-warn">{{ tUi("镜像待应用") }}</span><span v-else-if="imageState === 'failed'" class="text-status-error">{{ tUi("镜像检查失败") }}</span>
      </footer>
    </div>
  </article>
  <ConfirmDialog :show="!!pendingAction" :title="confirmationTitle" :message="tUi(confirmationMessage)" tone="warning" :confirm-text="confirmationTitle" @confirm="confirmAction" @cancel="pendingAction = ''" />
  <ConfirmDialog :show="!!pendingServiceAction" :title="tUi(&quot;确认{0}服务&quot;, [pendingServiceAction?.action === 'stop' ? tUi(&quot;停止&quot;) : tUi(&quot;重启&quot;)])" :message="tUi(serviceConfirmationMessage)" tone="warning" :confirm-text="pendingServiceAction?.action === 'stop' ? tUi(&quot;停止服务&quot;) : tUi(&quot;重启服务&quot;)" @confirm="confirmServiceAction" @cancel="pendingServiceAction = null" />
  <ProjectWebUiModal v-if="webuiOpen" :project="project" :initial-service="webuiService" @close="webuiOpen = false" @saved="loadWebUi" />
  <BaseModal :show="noteOpen" :title='tUi("编辑项目备注")' :close-disabled="noteSaving" size-class="max-w-lg" @close="noteOpen = false">
    <form id="project-note-form" class="space-y-3" @submit.prevent="saveNote">
      <label class="block text-sm">{{ project.projectName }}<textarea v-model="noteDraft" :aria-label='tUi("项目备注")' class="input mt-2 min-h-28 w-full resize-y" maxlength="500" :placeholder='tUi("记录用途、负责人或操作提醒")' :disabled="noteSaving"></textarea></label>
      <div class="text-right text-xs text-muted">{{ noteDraft.length }} / 500</div><p v-if="noteError" class="alert-error" role="alert">{{ noteError }}</p>
    </form>
    <template #footer><button class="btn-secondary" :disabled="noteSaving" @click="noteOpen = false">{{ tUi("取消") }}</button><button class="btn-primary" form="project-note-form" type="submit" :disabled="noteSaving">{{ noteSaving ? tUi("保存中…") : tUi("保存备注") }}</button></template>
  </BaseModal>
</template>

<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { AlertTriangle, Bot, Box, Boxes, ChevronDown, Database, Download, FileCode2, FolderCog, FolderOpen, GitBranch, Globe, History, KeyRound, ListTree, LoaderCircle, Pencil, Play, RotateCw, ScrollText, Sparkles, Square, Star, TerminalSquare } from 'lucide-vue-next';
import ImageUpdatePanel from './ImageUpdatePanel.vue';
import StatusBadge from '../common/StatusBadge.vue';
import SparklineChart from '../common/SparklineChart.vue';
import WebUiLauncher from './WebUiLauncher.vue';
import ContainerPorts from './ContainerPorts.vue';
import ProjectWebUiModal from './ProjectWebUiModal.vue';
import ActionDisclosure from '../common/ActionDisclosure.vue';
import CapabilityLink from '../common/CapabilityLink.vue';
import BaseModal from '../common/BaseModal.vue';
import { useRoute } from 'vue-router';
import { projectAttention, needsAttention, operationalIntentLabels } from '../../lib/project-health.js';
import { projectToolLocation, projectServiceLocation } from '../../lib/project-navigation.js';
import { api, streamProjectStats } from '../../api/client.js';
import ConfirmDialog from '../common/ConfirmDialog.vue';
import { useToastStore } from '../../stores/toast.js';
import { getAuthEpoch, onAuthEpochChange } from '../../lib/auth-context.js';

const props = defineProps({
  project: { type: Object, required: true },
  expanded: Boolean,
  selected: Boolean,
  focused: Boolean,
  busy: Boolean,
  actionRunning: { type: String, default: '' },
  lastResults: { type: Array, default: () => [] },
});
const emit = defineEmits(['toggle-expand', 'toggle-select', 'action', 'activity', 'env', 'db-dump', 'upgrade', 'refresh', 'note-saved', 'agent-scope']);
const route = useRoute();
const pendingAction = ref('');
const pendingServiceAction = ref(null);
const serviceActionRunning = ref(false);
const collapsedServiceGroups = ref(new Set());
const intentSaving = ref(false);
const intentDraft = ref('unknown');
watch(() => props.project.operationalIntent, value => { intentDraft.value = value || 'unknown'; }, { immediate: true });
async function saveIntent(operationalIntent) {
  if (!cardActive || intentSaving.value) return;
  const context = mutationContext();
  intentSaving.value = true;
  try {
    const saved = await api.saveProjectPreference(context.projectId, { operationalIntent });
    if (context.current()) { const project = props.project; project.operationalIntent = saved.operationalIntent; emit('refresh'); }
  }
  catch (error) { if (context.current()) toast.error(`运行意图保存失败：${error.message}`); }
  finally { if (context.current()) { intentSaving.value = false; intentDraft.value = props.project.operationalIntent || 'unknown'; } }
}
const noteOpen = ref(false);
const noteDraft = ref('');
const noteError = ref('');
const noteSaving = ref(false);
const runningCount = computed(() => props.project.containers.filter(c => c.state === 'running').length);
const serviceGroups = computed(() => {
  const groups = new Map();
  for (const container of props.project.containers) {
    const name = container.service || '未标记服务';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(container);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, containers]) => ({
    name,
    containers,
    runningCount: containers.filter(item => item.state === 'running').length,
    unhealthyCount: containers.filter(item => item.health === 'unhealthy').length,
    attention: needsAttention({ operationalIntent: props.project.operationalIntent, containers, status: containers.every(item => item.state === 'running') ? 'running' : containers.some(item => item.state === 'running') ? 'partial' : 'stopped' }),
  }));
});
watch([() => props.focused, () => route.query.service, () => route.query.containerId, () => props.expanded], () => {
  if (!props.focused || !props.expanded) return;
  const service = String(route.query.service || props.project.containers.find(c => c.id === route.query.containerId)?.service || '');
  const next = new Set(collapsedServiceGroups.value); next.delete(service); collapsedServiceGroups.value = next;
}, { immediate: true, flush: 'sync' });
function isServiceCollapsed(name) { return collapsedServiceGroups.value.has(name); }
watch(() => {
  const groups = props.expanded ? serviceGroups.value.filter(group => !isServiceCollapsed(group.name)) : [];
  const containers = groups.flatMap(group => group.containers);
  return { hostId: props.project.hostId || '', projectId: props.project.id, serviceName: groups.length === 1 && groups[0].name !== '未标记服务' ? groups[0].name : '', containerId: containers.length === 1 ? containers[0].id : '' };
}, value => emit('agent-scope', value), { immediate: true, flush: 'sync' });
const allServicesCollapsed = computed(() => serviceGroups.value.length > 0 && serviceGroups.value.every(group => isServiceCollapsed(group.name)));
function toggleAllServiceGroups() {
  collapsedServiceGroups.value = allServicesCollapsed.value
    ? new Set()
    : new Set(serviceGroups.value.map(group => group.name));
}
function toggleServiceGroup(name) {
  const next = new Set(collapsedServiceGroups.value);
  if (next.has(name)) next.delete(name); else next.add(name);
  collapsedServiceGroups.value = next;
}
const serviceConfirmationMessage = computed(() => {
  const item = pendingServiceAction.value;
  if (!item) return '';
  return item.action === 'stop'
    ? `将停止 Compose 服务「${item.service}」的全部 ${item.count} 个容器副本。容器和数据卷会保留，但服务将不可访问。`
    : `将重启 Compose 服务「${item.service}」的全部 ${item.count} 个容器副本，期间服务会短暂中断。`;
});
async function runServiceAction(service, action) {
  if (!cardActive || locked.value || !props.project.managed) return;
  const group = serviceGroups.value.find(item => item.name === service);
  if (!group) return;
  if (action === 'start') {
    await executeServiceAction(service, action);
    return;
  }
  pendingServiceAction.value = { service, action, count: group.containers.length };
}
async function confirmServiceAction() {
  const item = pendingServiceAction.value;
  pendingServiceAction.value = null;
  if (item) await executeServiceAction(item.service, item.action);
}
async function executeServiceAction(service, action) {
  if (!cardActive || locked.value || !props.project.managed || !serviceGroups.value.some(group => group.name === service)) return;
  const context = mutationContext();
  serviceActionRunning.value = true;
  try {
    await api.runComposeServiceAction(context.projectId, service, action);
    if (!context.current()) return;
    toast.success(`服务 ${service} 已${action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启'}`);
    emit('refresh');
  } catch (error) {
    if (context.current()) toast.error(`服务操作失败：${error.message}`);
  } finally { if (context.current()) serviceActionRunning.value = false; }
}
const attentionSummary = computed(() => projectAttention(props.project));
const attentionContainer = computed(() => props.project.containers.find(c => c.state !== 'running') || props.project.containers.find(c => c.health === 'unhealthy'));
function toolLocation(name, containerId = '') { return projectToolLocation(name, props.project, containerId, { from: 'services', returnTo: route.fullPath }); }
const confirmationTitle = computed(() => ({ up: '应用配置', restart: '重启项目', stop: '停止项目', 'source-deploy': '拉取源码并重建' })[pendingAction.value] || '确认操作');
const confirmationMessage = computed(() => {
  const name = props.project.projectName;
  if (pendingAction.value === 'up') return `将对 ${name} 执行 Docker Compose up。新增服务会被创建，配置变化的容器可能重建。执行后请确认容器状态。`;
  if (pendingAction.value === 'restart') return `确认重启 ${name}？服务会短暂中断。重启不会应用 Compose 文件中的配置变更。`;
  if (pendingAction.value === 'source-deploy') return `将先检查 ${name} 的 Git 工作区与远端跟踪分支，再执行 git pull --ff-only、docker compose config --quiet 和 docker compose up -d --build。存在任何未提交/未跟踪文件、分支分叉或配置错误都会停止。构建可能中断服务；此操作不自动回滚数据库、数据卷或应用数据。`;
  return `确认停止 ${name} 中的容器？服务将不可访问，容器和数据会保留。`;
});
const favoriteSaving = ref(false);
const toast = useToastStore();
const quickActions = computed(() => [
  { label: '聚合日志', icon: ScrollText, to: toolLocation('logs') },
  { label: '终端', disabled: !props.project.containers.some(c => c.state === 'running'), icon: TerminalSquare, to: toolLocation('shell', props.project.containers.find(c => c.state === 'running')?.id) },
  { label: 'AI 诊断', icon: Bot, to: { ...toolLocation('agent'), query: { ...toolLocation('agent').query, diagnose: '1' } } },
]);

const metrics = ref({});
const statsError = ref('');
const updateInfo = ref(null);
const webuiLinks = ref([]);
const webuiOpen = ref(false), webuiService = ref('');
let webuiController, dependencyController;
const dependencyMap = ref(new Map());
let statsAbort = null;
let cardActive = true;
let mutationGeneration = 0;
function mutationContext() {
  const generation = mutationGeneration, projectId = props.project.id, hostId = props.project.hostId, authEpoch = getAuthEpoch();
  return { projectId, current: () => cardActive && generation === mutationGeneration && projectId === props.project.id
    && hostId === props.project.hostId && authEpoch === getAuthEpoch() };
}
function invalidateMutations(preserveReads = false) {
  mutationGeneration++;
  cancelCardReads(preserveReads !== true);
  pendingAction.value = ''; pendingServiceAction.value = null;
  serviceActionRunning.value = false; intentSaving.value = false; favoriteSaving.value = false; noteSaving.value = false;
  noteOpen.value = false; noteDraft.value = ''; noteError.value = '';
  intentDraft.value = props.project.operationalIntent || 'unknown';
}
function invalidateCardContext() {
  invalidateMutations();
  closeStats();
}
const stopAuthListener = onAuthEpochChange((_epoch, { identityChanged }) => {
  invalidateCardContext();
  if (!identityChanged && cardActive) {
    void loadWebUi();
    void loadDependencies();
    void openStats();
  }
});
window.addEventListener('composeops:host-changed', invalidateCardContext);
watch([() => props.project.id, () => props.project.hostId, () => props.project.managed, () => props.project.editable], () => {
  invalidateMutations();
  if (cardActive) { void loadWebUi(); void loadDependencies(); }
}, { flush: 'sync' });

watch(() => props.expanded, () => { void loadDependencies(); });
watch([() => props.expanded, () => props.project.id, () => props.project.hostId, () => props.project.managed,
  () => props.project.containers.filter(c => c.state === 'running').map(c => c.id).sort().join('\0')], () => { void openStats(); });
onMounted(() => { loadWebUi(); if (props.expanded) { loadDependencies(); openStats(); } });
let activatedBefore = false;
onActivated(() => {
  cardActive = true;
  if (!activatedBefore) { activatedBefore = true; return; }
  void loadWebUi(true);
  void loadDependencies(true);
  if (props.expanded) openStats();
});
// Preserve rendered height for scroll restoration while cancelling pending reads.
onDeactivated(() => { cardActive = false; invalidateMutations(true); closeStats(); webuiOpen.value = false; });
onBeforeUnmount(() => {
  cardActive = false; invalidateMutations(); closeStats(); stopAuthListener();
  window.removeEventListener('composeops:host-changed', invalidateCardContext);
});
function cancelCardReads(clear = true) {
  webuiController?.abort();
  dependencyController?.abort();
  webuiController = null;
  dependencyController = null;
  if (clear) {
    webuiLinks.value = [];
    dependencyMap.value = new Map();
  }
}
async function loadWebUi(preserveResults = false) {
  webuiController?.abort();
  webuiController = null;
  if (preserveResults !== true) webuiLinks.value = [];
  if (!cardActive || !props.project.managed) return;
  const controller = webuiController = new AbortController();
  const context = mutationContext();
  try {
    const data = await api.getProjectWebUi(context.projectId, controller.signal);
    if (controller.signal.aborted || webuiController !== controller || !context.current()) return;
    webuiLinks.value = (data?.links || []).flatMap((entry) => entry.ports.map((port) => ({ ...port, containerId: entry.containerId, containerName: entry.containerName, serviceName: entry.serviceName, source: entry.source })));
  } catch {
    if (webuiController === controller) webuiLinks.value = []; // 检测失败静默
  } finally {
    if (webuiController === controller) webuiController = null;
  }
}

async function loadDependencies(preserveResults = false) {
  dependencyController?.abort();
  dependencyController = null;
  if (preserveResults !== true) dependencyMap.value = new Map();
  if (!cardActive || !props.expanded || !props.project.editable) return;
  const controller = dependencyController = new AbortController();
  const context = mutationContext();
  const current = () => !controller.signal.aborted && dependencyController === controller && context.current();
  try {
    const file = await api.getComposeFile(context.projectId, 0, true, controller.signal);
    if (!current()) return;
    const yaml = await import('yaml');
    if (!current()) return;
    const doc = yaml.parse(file.content || '');
    const map = new Map();
    if (doc?.services && typeof doc.services === 'object') {
      for (const [name, service] of Object.entries(doc.services)) {
        const raw = service?.depends_on;
        if (!raw) continue;
        const deps = Array.isArray(raw) ? raw : typeof raw === 'object' ? Object.keys(raw) : String(raw).split(',');
        map.set(name, deps);
      }
    }
    dependencyMap.value = map;
  } catch {
    if (current()) dependencyMap.value = new Map(); // 静默失败
  } finally {
    if (dependencyController === controller) dependencyController = null;
  }
}

async function openStats() {
  closeStats();
  if (!cardActive || !props.expanded || !props.project.managed || !props.project.containers.some((c) => c.state === 'running')) return;
  const controller = new AbortController();
  statsAbort = controller;
  try {
    await streamProjectStats(props.project.id, (frame) => {
      if (!cardActive || statsAbort !== controller || controller.signal.aborted) return;
      if (frame.type === 'stats') { statsError.value = ''; applyStats(frame.data || []); }
      else if (frame.type === 'error') { statsError.value = frame.code === 'stale' ? '指标更新延迟，等待新采样' : '指标暂不可用，正在重连'; metrics.value = {}; }
    }, controller.signal, 2500);
  } catch {
    // fetch abort 或网络错误:静默降级,不打断卡片交互
  }
}
function applyStats(rows) {
  const next = {};
  for (const row of rows) {
    const prev = metrics.value[row.containerId] || { history: [] };
    const cpu = row.cpuReady === false ? null : numberValue(row.cpuPercent);
    const mem = row.memReady === false ? null : numberValue(row.memPercent);
    const history = [...prev.history, { cpuPercent: cpu, memPercent: mem }].slice(-26);
    next[row.containerId] = { cpu, mem, memUsageMB: row.memReady === false ? null : numberValue(row.memUsageMB), history };
  }
  metrics.value = next;
}
function numberValue(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null; }
function closeStats() {
  if (statsAbort) {
    try { statsAbort.abort(); } catch {
      // 流已结束时 abort 可能抛错,清理本地引用仍然必须继续。
    }
    statsAbort = null;
  }
  metrics.value = {};
  statsError.value = '';
}

const locked = computed(() => props.busy || !!props.actionRunning || serviceActionRunning.value);
const dbContainers = computed(() => props.project.containers.filter((c) => /(postgres|postgis|mysql|mariadb|redis|valkey|mongo)/i.test(c.image)));
const attention = computed(() => needsAttention(props.project));
const dependencyText = computed(() => {
  const entries = [...dependencyMap.value.entries()]
    .filter(([, deps]) => deps && deps.length)
    .map(([name, deps]) => `${name} → ${deps.join(', ')}`);
  return entries.slice(0, 3).join(' · ');
});
const imageState = computed(() => {
  const matches = props.lastResults.filter((result) => props.project.containers.some((container) => container.image === result.image));
  if (matches.some((result) => result.status === 'updated' && props.project.containers.some((container) => container.image === result.image && container.imageId !== result.after))) return 'updated';
  if (matches.some((result) => result.status === 'failed')) return 'failed';
  return matches.length ? 'current' : '';
});

function trigger(action) {
  if (!cardActive || !props.project.managed || locked.value) return;
  if (['pull', 'source-deploy'].includes(action) && !props.project.editable) return;
  if (['stop', 'restart', 'source-deploy'].includes(action) || (action === 'up' && props.project.editable)) { pendingAction.value = action; return; }
  emit('action', action);
}
function confirmAction() { const action = pendingAction.value; pendingAction.value = ''; if (cardActive && !locked.value && props.project.managed && (!['pull', 'source-deploy'].includes(action) || props.project.editable) && action) emit('action', action); }
async function toggleFavorite(project) {
  if (!cardActive || favoriteSaving.value) return;
  const context = mutationContext();
  favoriteSaving.value = true;
  const favorite = !project.favorite;
  try {
    await api.saveProjectPreference(context.projectId, { favorite });
    if (!context.current()) return;
    const currentProject = props.project; currentProject.favorite = favorite;
    emit('refresh');
  } catch (error) {
    if (context.current()) toast.error(`收藏未保存：${error.message}`);
  } finally { if (context.current()) favoriteSaving.value = false; }
}
function editNote() { noteDraft.value = props.project.note || ''; noteError.value = ''; noteOpen.value = true; }
async function saveNote() {
  if (!cardActive || noteSaving.value) return;
  const context = mutationContext();
  noteSaving.value = true;
  noteError.value = '';
  const note = noteDraft.value.slice(0, 500);
  try {
    await api.saveProjectPreference(context.projectId, { note });
    if (!context.current()) return;
    emit('note-saved', note);
    noteOpen.value = false;
    toast.success('项目备注已保存');
    emit('refresh');
  } catch (error) { if (context.current()) noteError.value = `备注未保存：${error.message}`; }
  finally { if (context.current()) noteSaving.value = false; }
}
function timeAgo(ts) {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - Number(ts));
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时`;
  const days = Math.floor(hours / 24);
  return `${days} 天`;
}
function containerStateHint(container) {
  if (container.state !== 'running' && container.stoppedAt) return `${timeAgo(container.stoppedAt)}前停止`;
  if (container.state === 'running' && container.startedAt) return `${timeAgo(container.startedAt)}前启动`;
  return '';
}
</script>

<style scoped>
.resource-focused { outline: 1px solid var(--color-link); outline-offset:-1px; background: color-mix(in srgb,var(--color-link) 8%,var(--panel-surface)); }
.service-project-card { border-radius: 13px; }
.service-group__health.is-neutral { color: var(--color-surface-400); }
.service-group__health.is-neutral i { background: var(--color-surface-400); }
.service-project-card.is-expanded { border-color: color-mix(in srgb, var(--color-link) 26%, var(--line-subtle)); }
.project-avatar { display: grid; place-items: center; width: 38px; height: 40px; flex-shrink: 0; color: var(--color-link); border: 1px solid rgba(147,186,255,.14); border-radius: 10px; background: linear-gradient(140deg, rgba(147,186,255,.1), rgba(147,186,255,.025)); }
.project-quick-actions { background: rgba(0,0,0,.08); padding-inline: 18px; }
.project-quick-actions a { transition: color 140ms, background-color 140ms; }
.service-project-card__header { display: flex; align-items: center; gap: 6px; padding: 4px 12px; min-height: 78px; }
.service-project-card__toggle { display: flex; flex: 1; align-self: stretch; align-items: center; min-width: 0; gap: 18px; padding: 8px 6px; text-align: left; background: transparent !important; }
.project-identity { min-width: 0; flex: 1; }
.project-identity strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 600; }
.project-identity > span { display: block; margin-top: 5px; color: var(--color-surface-400); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.project-health-summary { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
.project-container-count { color: var(--color-surface-400); font-size: 11px; font-variant-numeric: tabular-nums; }
.project-mode { color: var(--color-surface-400); border: 1px solid var(--line-subtle); border-radius: 5px; padding: 2px 5px; font-size: 10px; white-space: nowrap; }
.project-path { width: 22%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-surface-500); font-size: 11px; }
.project-detail { padding: 0 18px; border-top: 1px solid var(--line-subtle); }
.project-attention-summary { display: flex; align-items: center; gap: 8px; padding: 14px 0 0; color: #f4c575; font-size: 12px; }
.project-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 16px 0; }
.project-capability-note { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 12px; color: var(--color-surface-400); padding-bottom: 12px; }
.project-capability-note a { color: var(--link-color); }
.project-container-table { padding: 2px 0 14px; border-top: 1px solid var(--line-subtle); }
.service-list-heading { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 16px 2px 12px; }
.service-list-heading > div { display: grid; gap: 3px; }
.service-list-heading strong { font-size: 13px; font-weight: 650; color: var(--color-surface-100); }
.service-list-heading > div > span:last-child { font-size: 11px; color: var(--color-surface-500); }
.service-list-eyebrow { font-size: 9px; font-weight: 700; letter-spacing: .13em; color: var(--color-surface-500); }
.service-list-tools { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.service-view-toggle { min-height: 30px; padding: 0 9px; border: 1px solid var(--line-subtle); border-radius: 7px; color: var(--color-surface-300); font-size: 10px; transition: background 120ms, border-color 120ms; }
.service-view-toggle:hover { background: var(--panel-raised); border-color: color-mix(in srgb, var(--color-link) 28%, var(--line-subtle)); }
.service-total { flex-shrink: 0; padding: 5px 9px; border: 1px solid var(--line-subtle); border-radius: 999px; color: var(--color-surface-400); font-size: 10px; font-variant-numeric: tabular-nums; }
.service-group { overflow: hidden; margin-top: 10px; border: 1px solid var(--line-subtle); border-radius: 11px; background: color-mix(in srgb, var(--panel-raised) 42%, transparent); transition: border-color 150ms, background 150ms; }
.service-group:hover { border-color: color-mix(in srgb, var(--color-link) 25%, var(--line-subtle)); }
.service-group--attention { border-left: 3px solid color-mix(in srgb, #e6a84f 72%, transparent); }
.service-group__header { display: flex; align-items: center; justify-content: space-between; gap: 14px; min-height: 66px; padding: 10px 12px; background: linear-gradient(100deg, color-mix(in srgb, var(--color-link) 7%, var(--panel-raised)), var(--panel-raised) 68%); }
.service-group__summary { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; text-align: left; background: transparent !important; }
.service-group__glyph { display: grid; place-items: center; width: 34px; height: 34px; flex-shrink: 0; border-radius: 9px; color: var(--color-link); background: color-mix(in srgb, var(--color-link) 12%, transparent); border: 1px solid color-mix(in srgb, var(--color-link) 18%, transparent); }
.service-group__identity { display: grid; gap: 3px; min-width: 0; }
.service-group__identity strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-surface-100); font-size: 12px; font-weight: 650; }
.service-group__identity small { color: var(--color-surface-500); font-size: 10px; }
.service-group__health { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; padding: 4px 8px; border-radius: 999px; font-size: 10px; font-variant-numeric: tabular-nums; }
.service-group__health i, .container-resource i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.service-group__health.is-healthy { color: #63d5a0; background: rgba(54,190,128,.09); }
.service-group__health.is-warning { color: #e9b35d; background: rgba(225,165,69,.1); }
.service-group__chevron { flex-shrink: 0; color: var(--color-surface-500); transition: transform 150ms; }
.service-group__chevron.is-collapsed { transform: rotate(-90deg); }
.service-group__actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; padding-left: 12px; border-left: 1px solid var(--line-subtle); }
.service-action-scope, .container-action-scope { color: var(--color-surface-500); font-size: 9px; white-space: nowrap; }
.service-action { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 32px; padding: 0 9px; border: 1px solid transparent; border-radius: 7px; color: var(--color-surface-300); font-size: 10px; transition: background 120ms, border-color 120ms, color 120ms; }
.service-action:hover:not(:disabled) { background: var(--panel); border-color: var(--line-subtle); color: var(--color-surface-50); }
.service-action--danger { color: #e58a8a; }
.service-action--danger:hover:not(:disabled) { color: #ffaaaa; background: rgba(220,75,75,.1); border-color: rgba(220,75,75,.2); }
.service-action:disabled { opacity: .4; cursor: not-allowed; }
.service-group__body { padding: 0 12px 5px; }
.project-container-row { display: grid; grid-template-columns: minmax(220px, 1.4fr) minmax(150px, .8fr) minmax(190px, auto); gap: 18px; align-items: center; padding: 13px 3px; border-top: 1px solid color-mix(in srgb, var(--line-subtle) 72%, transparent); }
.project-container-identity { display: flex; align-items: center; gap: 10px; min-width: 0; }
.container-glyph { flex-shrink: 0; color: var(--color-surface-500); }
.project-container-identity strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-surface-200); font-family: var(--font-mono); font-size: 11px; font-weight: 550; }
.project-container-identity span, .project-container-identity small { display: block; margin-top: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-surface-500); font-size: 10px; }
.project-container-state { display: flex; align-items: flex-start; flex-direction: column; gap: 5px; min-width: 0; }
.container-resource { display: inline-flex; align-items: center; gap: 6px; color: var(--color-surface-400); font-family: var(--font-mono); font-size: 10px; }
.container-resource i { width: 3px; height: 3px; color: var(--color-surface-500); }
.container-state-hint { color: var(--color-surface-500); font-size: 9px; }
.project-container-actions { display: flex; align-items: center; justify-content: flex-end; gap: 3px; }
.container-action { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 34px; padding: 6px 8px; border: 1px solid transparent; border-radius: 7px; color: var(--color-surface-400); font-size: 10px; transition: background 120ms, color 120ms, border-color 120ms; }
a.container-action:hover { border-color: var(--line-subtle); background: var(--panel-raised); color: var(--color-surface-50); }
.service-empty-state { display: grid; justify-items: center; gap: 7px; padding: 28px 12px; border: 1px dashed var(--line-subtle); border-radius: 10px; color: var(--color-surface-500); text-align: center; }
.service-empty-state strong { color: var(--color-surface-300); font-size: 12px; }
.service-empty-state span { font-size: 10px; }
.project-detail-footer { display: flex; gap: 16px; padding: 12px 0; border-top: 1px solid var(--line-subtle); font-size: 10px; color: var(--color-surface-500); }
.project-detail-footer span { display: inline-flex; align-items: center; gap: 6px; }
@media (max-width: 1100px) {
  .project-path { display: none; }
  .project-container-row { grid-template-columns: minmax(180px, 1fr) minmax(130px, .8fr) auto; gap: 10px; }
  .container-action-scope { display: none; }
}
@media (max-width: 760px) {
  .service-group__header { align-items: flex-start; flex-direction: column; gap: 9px; }
  .service-group__summary { width: 100%; }
  .service-group__actions { width: 100%; padding: 8px 0 0; border-left: 0; border-top: 1px solid var(--line-subtle); }
  .service-action-scope { margin-right: auto; }
  .project-container-row { grid-template-columns: minmax(0, 1fr) auto; gap: 10px; }
  .project-container-state { align-items: flex-end; }
  .project-container-actions { grid-column: 1 / -1; justify-content: flex-start; padding-top: 8px; border-top: 1px dashed var(--line-subtle); }
  .container-action-scope { display: inline; margin-right: auto; }
}
@media (max-width: 639px) {
  .service-project-card__header { min-height: 76px; padding-inline: 8px; gap: 2px; }
  .service-project-card__toggle { gap: 8px; }
  .project-avatar { display: none; }
  .project-identity strong { font-size: 13px; }
  .project-health-summary { flex-direction: column; align-items: flex-end; }
  .project-mode { display: none; }
  .project-detail { padding: 0 12px; }
  .project-actions { gap: 6px; }
  .project-actions > .btn-ghost { font-size: 11px; padding-inline: 6px; }
  .service-list-heading { align-items: flex-start; flex-direction: column; }
  .service-list-tools { width: 100%; justify-content: space-between; }
  .service-total { font-size: 9px; }
  .service-group__header { padding: 10px; }
  .service-group__body { padding-inline: 9px; }
  .project-container-row { padding: 12px 0; }
  .project-container-identity strong { max-width: 48vw; }
  .project-container-actions { gap: 5px; }
  .container-action { flex: 1; min-height: 40px; padding-inline: 5px; background: var(--panel-raised); }
  .container-action-scope { font-size: 8px; }
  .project-detail-footer { flex-direction: column; gap: 8px; }
}

.importance-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  font-size: 12px;
  margin-left: 4px;
  cursor: help;
}
.importance-critical { background: rgba(239,68,68,0.2); }
.importance-high { background: rgba(249,115,22,0.2); }
.importance-normal { background: rgba(34,197,94,0.2); }
.importance-low { background: rgba(156,163,175,0.2); }
</style>

<template>
  <div :class="embedded ? '' : 'page-shell'" :aria-busy="loading || busy">
    <div v-if="!embedded" class="page-header">
      <div>
        <h1 class="page-title">{{ tUi("自动回滚中心") }}</h1>
        <p class="page-subtitle">{{ tUi("统一管理 Compose 配置、数据卷、镜像升级与 GitOps 的回滚恢复") }}</p>
      </div>
      <div class="page-actions">
        <select v-model="selectedProjectId" class="input sm:w-56" :aria-label='tUi("选择项目")' :disabled="busy" @change="loadProject">
          <option value="">{{ tUi("全部项目") }}</option>
          <option v-for="p in store.projects" :key="p.id" :value="p.id">{{ p.projectName }}</option>
        </select>
        <button class="btn-secondary" :disabled="loading || busy" @click="load"><RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" />{{ tUi("刷新") }}</button>
      </div>
    </div>
    <!-- embedded 模式(变更与回滚页 tab)没有页头,单独保留选择项目的工具条 -->
    <div v-else class="mb-3 flex flex-wrap items-center justify-end gap-2">
      <select v-model="selectedProjectId" class="input sm:w-56" :aria-label='tUi("选择项目")' :disabled="busy" @change="loadProject">
        <option value="">{{ tUi("全部项目") }}</option>
        <option v-for="p in store.projects" :key="p.id" :value="p.id">{{ p.projectName }}</option>
      </select>
      <button class="btn-secondary" :disabled="loading || busy" @click="load"><RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" />{{ tUi("刷新") }}</button>
    </div>

    <p v-if="loading" class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ tUi("正在加载回滚中心数据") }}</p>
    <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}</p>
    <div v-if="feedback" ref="feedbackEl" class="section-panel space-y-3 text-sm" role="status" tabindex="-1">
      <p>{{ feedback.text }}</p>
      <p v-if="feedback.notificationWarning" class="mt-2 text-sm text-status-warn">{{ feedback.notificationWarning }}</p>
      <router-link v-if="feedback.projectId" class="btn-primary btn-sm inline-flex" :to="{ path: '/services', query: { focus: feedback.projectId, from: 'review' } }">{{ tUi("检查并应用配置") }}</router-link>
    </div>

    <div v-if="selectedProject" class="section-panel mb-4 space-y-2 text-sm">
      <p>{{ tUi("目标节点：{0} · 项目：{1}", [selectedProject.hostName || selectedProject.hostId || 'local', selectedProject.projectName]) }}</p>
      <ol class="list-decimal pl-5 text-xs text-muted"><li v-for="file in selectedProject.composeFiles" :key="file" class="break-all">{{ file }}</li></ol>
    </div>
    <!-- 摘要统计 -->
    <div class="metric-grid">
      <MetricTile :title='tUi("Compose 备份")' :value="composeBackups.length" :sub='tUi("配置版本")' :icon="FileCode2" tone="text-blue-300" />
      <MetricTile :title='tUi("数据卷备份")' :value="volumeBackups.length" :sub='tUi("持久化数据")' :icon="HardDrive" tone="text-violet-300" />
      <MetricTile :title='tUi("GitOps 仓库")' :value="gitopsRepos.length" :sub='tUi("代码版本")' :icon="GitBranch" tone="text-status-ok" />
      <MetricTile :title='tUi("可回滚项目")' :value="rollbackableProjectCount" :sub='tUi("有升级备份")' :icon="RotateCcw" tone="text-status-warn" />
    </div>

    <!-- Compose 配置备份 -->
    <section class="section-panel">
      <div class="mb-4"><h2 class="section-title">{{ tUi("Compose 配置备份") }}</h2><p class="mt-1 text-muted">{{ tUi("选择一个历史文件版本恢复；要让运行中的服务使用它，请随后评审并发布") }}</p></div>
      <p v-if="loadErrors.compose" class="alert-error" role="alert">{{ loadErrors.compose }}</p>
      <EmptyState v-else-if="!loading && !composeBackups.length" compact :title='tUi("暂无 Compose 配置备份")' :description='tUi("保存配置时会自动保留旧版本。")'><router-link to="/compose?from=review" class="btn-secondary btn-sm">{{ tUi("查看配置") }}</router-link></EmptyState>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead><tr><th>{{ tUi("项目") }}</th><th>{{ tUi("原因") }}</th><th>{{ tUi("文件") }}</th><th>{{ tUi("时间") }}</th><th class="text-right">{{ tUi("操作") }}</th></tr></thead>
          <tbody>
            <tr v-for="backup in composeBackups" :key="backup.id" class="hover:bg-surface-800/25">
              <td class="font-medium text-surface-100">{{ backup.projectName || backup.projectId }}</td>
              <td><span class="count-badge" :class="backup.reason === 'upgrade' || backup.reason?.startsWith('upgrade:') ? 'text-status-warn' : 'text-sky-300'">{{ tUi(reasonLabel(backup.reason)) }}</span></td>
              <td class="max-w-56 truncate font-mono text-xs text-surface-400" :title="backup.filePath">{{ backup.filePath }}</td>
              <td class="whitespace-nowrap font-mono text-xs text-surface-400">{{ formatTime(backup.createdAt) }}</td>
              <td class="text-right">
                <button class="btn-secondary btn-sm" :disabled="busy" @click="restoreCompose(backup)"><RotateCcw class="h-3.5 w-3.5" />{{ tUi("恢复") }}</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 数据卷备份 -->
    <section class="section-panel">
      <div class="mb-4"><h2 class="section-title">{{ tUi("数据卷备份") }}</h2><p class="mt-1 text-muted">{{ tUi("命名卷的 tar 备份,可恢复到指定时间点") }}</p></div>
      <p v-if="loadErrors.volume" class="alert-error" role="alert">{{ loadErrors.volume }}</p>
      <EmptyState v-else-if="!loading && !volumeBackups.length" compact :title='tUi("暂无数据卷备份")' :description='tUi("先为命名卷创建备份，再进行恢复或演练。")'><router-link to="/resources?tab=backups&from=review" class="btn-secondary btn-sm">{{ tUi("创建卷备份") }}</router-link></EmptyState>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead><tr><th>{{ tUi("项目") }}</th><th>{{ tUi("卷") }}</th><th>{{ tUi("大小") }}</th><th>{{ tUi("时间") }}</th><th class="text-right">{{ tUi("操作") }}</th></tr></thead>
          <tbody>
            <tr v-for="backup in volumeBackups" :key="backup.id" class="hover:bg-surface-800/25">
              <td class="font-medium text-surface-100">{{ backup.projectName }}</td>
              <td class="font-mono text-xs text-violet-300">{{ backup.volume }}</td>
              <td class="font-mono text-xs text-surface-400">{{ formatBytes(backup.bytes) }}</td>
              <td class="whitespace-nowrap font-mono text-xs text-surface-400">{{ formatTime(backup.createdAt) }}</td>
              <td class="text-right">
                <button class="btn-secondary btn-sm" :disabled="busy" @click="restoreVolume(backup)"><RotateCcw class="h-3.5 w-3.5" />{{ tUi("恢复") }}</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- GitOps 回滚 -->
    <section class="section-panel">
      <div class="mb-4"><h2 class="section-title">{{ tUi("GitOps 回滚") }}</h2><p class="mt-1 text-muted">{{ tUi("将 GitOps 仓库工作区回滚到指定提交") }}</p></div>
      <p v-if="loadErrors.gitops" class="alert-error" role="alert">{{ loadErrors.gitops }}</p>
      <EmptyState v-else-if="!loading && !gitopsRepos.length" compact :title='tUi("暂无 GitOps 仓库")' :description='tUi("连接仓库后即可查看提交和恢复历史。")'><router-link to="/gitops?from=review" class="btn-secondary btn-sm">{{ tUi("添加仓库") }}</router-link></EmptyState>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead><tr><th>{{ tUi("仓库") }}</th><th>{{ tUi("分支") }}</th><th>{{ tUi("最后同步") }}</th><th class="text-right">{{ tUi("操作") }}</th></tr></thead>
          <tbody>
            <tr v-for="repo in gitopsRepos" :key="repo.id" class="hover:bg-surface-800/25">
              <td class="font-medium text-surface-100">{{ repo.name }}</td>
              <td class="font-mono text-xs text-surface-400">{{ repo.branch || 'main' }}</td>
              <td class="whitespace-nowrap font-mono text-xs text-surface-400">{{ repo.lastSync ? formatTime(repo.lastSync) : '—' }}</td>
              <td class="text-right">
                <button class="btn-secondary btn-sm" :disabled="busy" @click="openGitopsHistory(repo)"><History class="h-3.5 w-3.5" />{{ tUi("历史") }}</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 镜像升级回滚 -->
    <section class="section-panel">
      <div class="mb-4"><h2 class="section-title">{{ tUi("升级配置恢复") }}</h2><p class="mt-1 text-muted">{{ tUi("仅展示有升级前 Compose 备份且当前非运行状态的项目；恢复配置并重建容器，不保证回退已拉取的镜像版本") }}</p></div>
      <EmptyState v-if="!rollbackableProjectCount" compact :title='tUi("当前没有可恢复的升级配置")' :description='tUi("完成升级并生成备份后，异常项目会出现在这里。")'><router-link to="/services?from=review" class="btn-secondary btn-sm">{{ tUi("查看服务") }}</router-link></EmptyState>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead><tr><th>{{ tUi("项目") }}</th><th>{{ tUi("状态") }}</th><th class="text-right">{{ tUi("操作") }}</th></tr></thead>
          <tbody>
            <tr v-for="project in rollbackableProjects" :key="project.id" class="hover:bg-surface-800/25">
              <td class="font-medium text-surface-100">{{ project.projectName }}</td>
              <td><span class="status-badge" :class="project.status === 'running' ? 'bg-status-ok/10 text-status-ok' : project.status === 'stopped' ? 'bg-surface-800/40 text-surface-400' : project.status === 'partial' ? 'bg-status-warn/10 text-status-warn' : 'bg-status-error/10 text-status-error'">{{ project.status === 'running' ? tUi("运行中") : project.status === 'stopped' ? tUi("已停止") : project.status === 'partial' ? tUi("部分异常") : tUi("异常") }}</span></td>
              <td class="text-right">
                <button class="btn-secondary btn-sm" :disabled="busy" @click="rollbackUpgrade(project)"><RotateCcw class="h-3.5 w-3.5" />{{ tUi("恢复升级前配置") }}</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- GitOps 历史弹窗 -->
    <BaseModal :show="showGitopsHistory" :title="tUi(&quot;提交历史 · {0}&quot;, [currentGitopsRepo?.name || ''])" size-class="max-w-[calc(100vw-2rem)] sm:max-w-2xl flex max-h-[80vh] flex-col" body-class="flex-1 overflow-auto p-4 space-y-2" :close-disabled="busy" @close="closeGitopsHistory">
      <p v-if="historyLoading" role="status" aria-live="polite" class="text-sm text-surface-400">{{ tUi("正在读取提交历史…") }}</p>
      <p v-if="historyError" class="alert-error" role="alert">{{ historyError }}<button class="text-link ml-2" @click="openGitopsHistory(currentGitopsRepo)">{{ tUi("重试") }}</button></p>
      <EmptyState v-if="!historyLoading && !historyError && !gitopsCommits.length" compact :title='tUi("暂无提交历史")' :description='tUi("关闭弹窗后检查仓库连接与同步状态。")' :action-label='tUi("关闭历史")' @action="closeGitopsHistory" />
      <div v-for="commit in gitopsCommits" :key="commit.hash" class="flex items-start gap-3 rounded-xl border border-surface-800 bg-surface-950/40 p-3">
        <code class="shrink-0 rounded-sm bg-surface-800 px-2 py-0.5 font-mono text-xs text-sky-300">{{ commit.hash.substring(0, 7) }}</code>
        <div class="min-w-0 flex-1">
          <p class="text-sm text-surface-200 break-words">{{ tUi(commit.message) }}</p>
          <p class="mt-0.5 text-xs text-surface-400">{{ commit.author }} · {{ commit.date }}</p>
        </div>
        <button v-if="commit.hash !== currentGitopsRepo?.lastCommit" class="btn-secondary btn-sm" :disabled="busy" @click="rollbackGitops(commit.hash)"><RotateCcw class="h-3.5 w-3.5" />{{ tUi("回滚") }}</button>
        <span v-else class="count-badge text-status-ok">{{ tUi("当前") }}</span>
      </div>
      <template #footer>
        <button class="btn-secondary" :disabled="busy" @click="closeGitopsHistory">{{ tUi("关闭") }}</button>
      </template>
    </BaseModal>

    <!-- 回滚输出抽屉 -->
    <BaseModal :show="output.open" :title="tUi(output.title)" size-class="max-w-[calc(100vw-2rem)] sm:max-w-2xl flex max-h-[80vh] flex-col" body-class="flex min-h-0 flex-1 flex-col p-0" @close="output.open = false">
      <template #header-actions>
        <span v-if="output.open" role="status" aria-live="polite" aria-atomic="true" class="count-badge" :class="output.running ? 'text-sky-300' : output.status === 'failed' ? 'text-status-error' : output.status === 'cancelled' || output.status === 'unknown' ? 'text-status-warn' : 'text-status-ok'">{{ output.running ? tUi("回滚执行中") : output.status === 'failed' ? tUi("回滚失败") : output.status === 'cancelled' ? tUi("回滚已中断") : output.status === 'unknown' ? tUi("回滚结果未确认") : output.reviewLocation ? tUi("配置已恢复，待发布") : tUi("回滚完成") }}</span>
      </template>
      <pre class="terminal-output max-h-[70vh] min-h-48 flex-1 overflow-auto p-4" role="region" :aria-label='tUi("回滚执行输出")' tabindex="0" aria-live="off" :aria-busy="output.running">{{ output.text || '等待输出...' }}</pre>
      <template #footer>
        <router-link v-if="output.reviewLocation && output.status === 'completed'" :to="output.reviewLocation" class="btn-primary" @click="output.open = false">{{ tUi("评审并发布此配置") }}</router-link>
        <button class="btn-secondary" @click="output.open = false">{{ tUi("关闭") }}</button>
      </template>
    </BaseModal>

    <ConfirmDialog :show="!!confirmTarget" :title="tUi(confirmTarget?.title)" :message="tUi(confirmTarget?.message)" :tone="confirmTarget?.tone || 'warning'" :busy="busy" :confirm-text="busy ? tUi(&quot;执行中…&quot;) : (confirmTarget?.confirmText ? tUi(confirmTarget.confirmText) : tUi(&quot;确认&quot;))" @confirm="confirmAction" @cancel="!busy && cancelConfirmation()"><p v-if="confirmError" class="text-status-error text-xs" role="alert">{{ tUi("{0}。目标已保留，请核对实际状态后重试。", [confirmError]) }}</p></ConfirmDialog>
  </div>
</template>

<script setup>
import { currentLocale as uiLocale } from '../i18n/index.js';

import { msg as tUi } from '../i18n/index.js';

import MetricTile from '../components/common/MetricTile.vue';
import EmptyState from '../components/common/EmptyState.vue';
// embedded 模式供 ReleaseView 的 tab 复用,隐藏独立页头
const props = defineProps({ embedded: { type: Boolean, default: false }, projectId: { type: String, default: '' } });
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { usePullRefresh } from '../composables/usePullRefresh.js';
import { FileCode2, GitBranch, HardDrive, History, RefreshCw, RotateCcw } from 'lucide-vue-next';
import { api } from '../api/client.js';
import { gitopsNotificationWarning } from '../lib/gitops-result.js';
import { appendOperationOutput, boundOperationOutput } from '../lib/operation-feedback.js';
import { getRollbackableProjects } from '../lib/rollback-projects.js';
import { useServicesStore } from '../stores/services.js';
import ConfirmDialog from '../components/common/ConfirmDialog.vue';
import BaseModal from '../components/common/BaseModal.vue';
import { onAuthEpochChange } from '../lib/auth-context.js';

const emit = defineEmits(['busy', 'project-change']);
const store = useServicesStore();
const selectedProjectId = ref(props.projectId);
const selectedProject = computed(() => store.projects.find(p => p.id === selectedProjectId.value));
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const composeBackups = ref([]);
const volumeBackups = ref([]);
const gitopsRepos = ref([]);
const showGitopsHistory = ref(false);
const currentGitopsRepo = ref(null);
const gitopsCommits = ref([]);
const historyLoading = ref(false), historyError = ref(''), confirmError = ref('');
const feedback = ref(null), feedbackEl = ref(null);
let historyController, contextVersion = 0;
const currentContext = version => active && !disposed && version === contextVersion;
const output = ref({ open: false, text: '', title: '', running: false, status: 'completed' });
const loadErrors = ref({ compose: '', volume: '', gitops: '' });
let loadRequestId = 0;
const confirmTarget = ref(null);
let pendingAction = null;
let rollbackController = null;
let active = true;
let disposed = false;
let needsReload = false;
let mountedReady = false;
let historyVersion = 0;
watch(busy, value => emit('busy', value), { flush: 'sync' });
function cancelConfirmation() { pendingAction = null; confirmTarget.value = null; confirmError.value = ''; }


const rollbackableProjects = computed(() => getRollbackableProjects(store.projects, composeBackups.value));
const rollbackableProjectCount = computed(() => rollbackableProjects.value.length);

function reasonLabel(reason) {
  if (reason === 'upgrade' || reason?.startsWith('upgrade:')) return '升级';
  return { save: '保存', restore: '恢复', 'env.apply': '环境变量' }[reason] || reason;
}
function formatTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(uiLocale(), { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}
function formatBytes(value = 0) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = Number(value) || 0, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

async function load() {
  if (!active || disposed || busy.value) return;
  needsReload = false;
  cancelConfirmation(); closeGitopsHistory();
  const requestId = ++loadRequestId;
  const requestedProjectId = selectedProjectId.value;
  loading.value = true;
  error.value = '';
  loadErrors.value = { compose: '', volume: '', gitops: '' };
  composeBackups.value = [];
  volumeBackups.value = [];
  gitopsRepos.value = [];
  if (requestedProjectId && !store.projects.some(project => project.id === requestedProjectId)) {
    error.value = '当前节点找不到此项目，请重新选择。'; loading.value = false; return;
  }
  try {
    const [volumeData, gitopsData] = await Promise.allSettled([
      api.getVolumeBackups(requestedProjectId),
      api.getGitOpsRepos(),
    ]);
    if (requestId !== loadRequestId) return;
    if (volumeData.status === 'fulfilled') volumeBackups.value = volumeData.value.backups || [];
    else loadErrors.value.volume = `数据卷备份加载失败：${volumeData.reason?.message || '未知错误'}`;
    if (gitopsData.status === 'fulfilled') gitopsRepos.value = gitopsData.value?.repositories || [];
    else loadErrors.value.gitops = `GitOps 仓库加载失败：${gitopsData.reason?.message || '未知错误'}`;
    await loadComposeBackups(requestId, requestedProjectId);
  } catch (e) {
    if (requestId === loadRequestId) error.value = e.message || '加载失败';
  } finally {
    if (requestId === loadRequestId) loading.value = false;
  }
}
async function loadComposeBackups(requestId = loadRequestId, requestedProjectId = selectedProjectId.value) {
  const projects = (requestedProjectId
    ? store.projects.filter((p) => p.id === requestedProjectId)
    : store.projects
  ).filter((project) => project.managed);
  const results = await Promise.allSettled(projects.map((p) => api.getBackups(p.id)));
  if (requestId !== loadRequestId) return;
  const backups = [];
  const failures = [];
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') {
      for (const backup of result.value.backups || []) {
        const project = store.projects.find((p) => p.id === backup.projectId);
        backups.push({ ...backup, projectName: project?.projectName || backup.projectId });
      }
    } else {
      failures.push(projects[index]?.projectName || projects[index]?.id || '未知项目');
    }
  }
  composeBackups.value = backups.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  loadErrors.value = {
    ...loadErrors.value,
    compose: failures.length ? `部分 Compose 配置备份加载失败：${failures.join('、')}` : '',
  };
}
async function loadProject() {
  emit('project-change', selectedProjectId.value, selectedProject.value?.hostId);
  await load();
}

watch(() => props.projectId, id => {
  if (id === selectedProjectId.value) return;
  if (busy.value) { emit('project-change', selectedProjectId.value, selectedProject.value?.hostId); return; }
  cancelConfirmation(); loadRequestId++; historyVersion++; showGitopsHistory.value = false;
  selectedProjectId.value = id; needsReload = true;
  if (mountedReady && active) void load();
});

function restoreCompose(backup) {
  const project = store.projects.find(item => item.id === backup.projectId);
  if (!project?.managed || !project.editable || busy.value) return;
  confirmTarget.value = {
    title: '恢复 Compose 配置',
    message: `节点「${project.hostName || project.hostId || '当前节点'}」，文件「${backup.filePath}」：确认将项目「${backup.projectName}」的配置恢复到 ${formatTime(backup.createdAt)} 的版本？本次只恢复所选文件，运行中的容器不会重建；随后可评审并发布该配置。`,
    tone: 'warning',
    confirmText: '恢复配置',
  };
  pendingAction = () => doRestoreCompose(backup);
}
async function doRestoreCompose(backup) {
  const context = contextVersion;
  busy.value = true;
  output.value = { open: true, text: '', title: `恢复配置 · ${backup.projectName}`, running: true, status: 'running' };
  try {
    const result = await api.restoreBackup(backup.projectId, backup.id);
    if (!currentContext(context)) return;
    if (result?.ok !== true) throw new Error('未收到配置恢复成功确认，请核对文件后重试');
    output.value.text = `已恢复所选备份：${backup.filePath}（${formatTime(backup.createdAt)}）。\n运行中的容器保持当前配置。请点击“评审并发布此配置”检查完整文件组，再确认发布。`;
    const project = store.projects.find(item => item.id === backup.projectId);
    output.value.reviewLocation = { path: '/review', query: { projectId: backup.projectId, ...(project?.hostId ? { hostId: project.hostId } : {}) } };
    output.value.status = 'completed';
    try { await store.refresh(true); } catch (refreshError) { if (currentContext(context)) output.value.text += `\n[恢复已完成，但刷新项目状态失败] ${refreshError.message}`; }
  } catch (e) {
    if (!currentContext(context)) return;
    output.value.status = e.name === 'AbortError' ? 'cancelled' : 'failed';
    output.value.text += `\n[失败] ${e.message}`;
  } finally {
    if (currentContext(context)) { busy.value = false; output.value.running = false; }
  }
}

function restoreVolume(backup) {
  confirmTarget.value = {
    title: '恢复数据卷',
    message: `确认将卷「${backup.volume}」完整恢复到 ${formatTime(backup.createdAt)} 的快照?此操作会替换卷内全部内容，备份中不存在的文件也会被删除。恢复中途失败时系统会尝试补偿原数据；若补偿也失败，会保留应急备份记录供再次恢复。建议先停止正在写入的容器。`,
    tone: 'danger',
    confirmText: '恢复卷',
  };
  pendingAction = () => doRestoreVolume(backup);
}
async function doRestoreVolume(backup) {
  const context = contextVersion;
  busy.value = true;
  output.value = { open: true, text: '', title: `恢复卷 · ${backup.volume}`, running: true, status: 'running' };
  try {
    const result = await api.restoreVolumeBackup(backup.id);
    if (!currentContext(context)) return;
    output.value.status = 'completed';
    output.value.text += result?.message || '数据卷恢复完成\n';
  } catch (e) {
    if (!currentContext(context)) return;
    output.value.status = 'failed';
    output.value.text += `\n[失败] ${e.message}`;
  } finally {
    if (currentContext(context)) { busy.value = false; output.value.running = false; }
  }
}

function closeGitopsHistory() {
  if (busy.value) return;
  historyVersion++; historyController?.abort(); historyController = null;
  showGitopsHistory.value = false; historyLoading.value = false; historyError.value = '';
  gitopsCommits.value = []; currentGitopsRepo.value = null;
}
async function openGitopsHistory(repo) {
  if (!active || disposed || busy.value || !repo) return;
  cancelConfirmation(); historyController?.abort();
  const controller = historyController = new AbortController();
  const version = ++historyVersion, context = contextVersion;
  currentGitopsRepo.value = { ...repo }; gitopsCommits.value = [];
  historyError.value = ''; historyLoading.value = true; showGitopsHistory.value = true;
  try {
    const data = await api.getGitOpsHistory(repo.id, 50, controller.signal);
    if (!currentContext(context) || version !== historyVersion || !showGitopsHistory.value) return;
    gitopsCommits.value = data.commits || [];
  } catch (e) {
    if (currentContext(context) && version === historyVersion) historyError.value = e.message || '历史读取失败';
  } finally {
    if (version === historyVersion) historyLoading.value = false;
    if (historyController === controller) historyController = null;
  }
}
function rollbackGitops(commitHash) {
  if (!active || disposed || busy.value || !currentGitopsRepo.value) return;
  const repo = { ...currentGitopsRepo.value };
  confirmError.value = '';
  confirmTarget.value = {
    title: '回滚 GitOps 仓库',
    message: `确认将仓库「${repo.name}」回滚到提交 ${commitHash.substring(0, 7)}？这会更新工作区文件，不会应用到容器。之后手动或自动同步会恢复配置分支版本。`,
    tone: 'warning', confirmText: '确认回滚', keepOpen: true,
  };
  pendingAction = () => doRollbackGitops(repo, commitHash);
}
async function doRollbackGitops(repo, commitHash) {
  const context = contextVersion;
  busy.value = true; confirmError.value = ''; feedback.value = null;
  try {
    const result = await api.rollbackGitOpsRepo(repo.id, commitHash);
    if (!currentContext(context)) return;
    if (result?.ok !== true) throw new Error('未收到回滚成功确认');
    gitopsRepos.value = gitopsRepos.value.map(item => item.id === repo.id ? { ...item, lastCommit: commitHash, status: 'rolled_back' } : item);
    showGitopsHistory.value = false; cancelConfirmation(); needsReload = true;
    feedback.value = { text: `「${repo.name}」工作区已回滚到 ${commitHash.slice(0, 7)}；运行中的容器尚未应用此配置。`, projectId: repo.projectId, notificationWarning: gitopsNotificationWarning(result.notification) };
    await nextTick(); if (currentContext(context)) feedbackEl.value?.focus();
  } catch (e) {
    if (currentContext(context)) confirmError.value = e.message || '回滚失败';
  } finally {
    if (currentContext(context)) { busy.value = false; if (needsReload) void load(); }
  }
}

function rollbackUpgrade(project) {
  confirmTarget.value = {
    title: '恢复升级前配置',
    message: '确认将项目「' + project.projectName + '」恢复到最近一次升级前的 Compose 配置并重建容器？注意：这不会保证回退已经拉取的镜像版本。',
    tone: 'warning',
    confirmText: '恢复配置',
  };
  pendingAction = () => doRollbackUpgrade(project);
}
async function doRollbackUpgrade(project) {
  const context = contextVersion;
  busy.value = true;
  output.value = { open: true, text: '', title: '恢复升级前配置 · ' + project.projectName, running: true, status: 'running' };
  rollbackController?.abort();
  const controller = rollbackController = new AbortController();
  try {
    let exitCode = null;
    let streamReportedError = false, confirmed = false, outcomeUnknown = false;
    await api.streamRollback(project.id, (frame) => {
      if (!currentContext(context)) return;
      if (frame.type === 'stdout' || frame.type === 'stderr') output.value.text = appendOperationOutput(output.value.text, frame.data);
      else if (frame.type === 'error') { streamReportedError = true; output.value.text += `\n[错误] ${frame.data}`; }
      else if (frame.type === 'exit' && Number.isInteger(frame.data?.code)) { exitCode = frame.data.code; output.value.text += `\n[退出码 ${frame.data.code}]`; }
      else if (frame.type === 'result') {
        outcomeUnknown ||= frame.data?.outcomeUnknown === true;
        confirmed = !outcomeUnknown && frame.data?.ok === true;
        if (frame.data?.ok === false || outcomeUnknown) { streamReportedError = true; output.value.text += `\n[${outcomeUnknown ? '结果未确认' : '失败'}] ${frame.data.message || '配置恢复未成功完成'}`; }
      }
      output.value.text = boundOperationOutput(output.value.text);
    }, controller.signal);
    if (!currentContext(context)) return;
    if (outcomeUnknown) { output.value.status = 'unknown'; return; }
    if (streamReportedError || exitCode !== 0 || !confirmed) {
      output.value.status = streamReportedError || (exitCode !== null && exitCode !== 0) ? 'failed' : 'unknown';
      if (output.value.status === 'unknown') output.value.text += exitCode === null
        ? '\n[未收到 Compose 退出码，回滚结果未确认]' : '\n[未收到成功终帧，回滚结果未确认]';
      return;
    }
    output.value.status = 'completed';
    try { await store.refresh(true); } catch (refreshError) { if (currentContext(context)) output.value.text += `\n[恢复已完成，但刷新项目状态失败] ${refreshError.message}`; }
  } catch (e) {
    if (!currentContext(context)) return;
    output.value.status = e.name === 'AbortError' ? 'cancelled' : 'failed';
    if (e.name !== 'AbortError') output.value.text += `\n[失败] ${e.message}`;
  } finally {
    if (rollbackController === controller) rollbackController = null;
    if (currentContext(context)) { busy.value = false; output.value.running = false; }
  }
}

function confirmAction() {
  if (!active || disposed || busy.value) return;
  const action = pendingAction;
  if (!confirmTarget.value?.keepOpen) cancelConfirmation();
  if (action) void action();
}

function deactivate() {
  if (busy.value) needsReload = true;
  contextVersion++; busy.value = false; feedback.value = null;
  closeGitopsHistory();
  active = false;
  rollbackController?.abort();
  loadRequestId += 1;
  historyVersion += 1;
  if (loading.value || !mountedReady) needsReload = true;
  loading.value = false;
  cancelConfirmation();
  showGitopsHistory.value = false;
  output.value.open = false;
}
function onHostChanged() {
  contextVersion++; busy.value = false; feedback.value = null;
  closeGitopsHistory();
  rollbackController?.abort();
  output.value.open = false;
  loadRequestId += 1;
  historyVersion += 1;
  cancelConfirmation();
  selectedProjectId.value = '';
  emit('project-change', '');
  composeBackups.value = [];
  volumeBackups.value = [];
  gitopsRepos.value = [];
  showGitopsHistory.value = false;
  needsReload = true;
  if (active && !busy.value) void load();
}
const stopAuthListener = onAuthEpochChange((_epoch, { identityChanged = true } = {}) => {
  const wasActive = active;
  deactivate();
  if (!identityChanged) {
    active = wasActive; needsReload = true;
    if (active && mountedReady) void load();
    return;
  }
  composeBackups.value = []; volumeBackups.value = []; gitopsRepos.value = []; error.value = '';
  loadErrors.value = { compose: '', volume: '', gitops: '' }; selectedProjectId.value = '';
});
onActivated(() => { active = true; if (mountedReady && needsReload && !loading.value) void load(); });
onDeactivated(deactivate);
onBeforeUnmount(() => {
  disposed = true;
  stopAuthListener();
  deactivate();
  rollbackController?.abort();
  window.removeEventListener('composeops:host-changed', onHostChanged);
  emit('busy', false);
});
usePullRefresh(load, { keepAlive: true, enabled: () => !busy.value });
onMounted(async () => {
  window.addEventListener('composeops:host-changed', onHostChanged);
  await store.refresh(false);
  mountedReady = true;
  needsReload = true;
  if (!disposed && active) await load();
});
</script>

<template>
  <div class="page-shell" :aria-busy="loading">
    <div class="page-header">
      <div>
        <h1 class="page-title">{{ tUi("定时运维计划") }}</h1>
        <p class="page-subtitle">{{ tUi("为指定项目安排命名卷备份与镜像拉取，按需添加节点巡检") }}</p>
      </div>
      <div class="page-actions">
        <button class="btn-secondary" :disabled="loading" @click="load"><RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" />{{ tUi("刷新") }}</button>
      </div>
    </div>

    <p v-if="loading" class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ tUi("正在加载运维任务中心") }}</p>
    <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}</p>

    <!-- 独立计划生成器 -->
    <section class="section-panel">
      <div class="mb-4"><h2 class="section-title">{{ tUi("生成运维计划") }}</h2><p class="mt-1 text-muted">{{ tUi("选择目标项目和执行时间，生成当前系统实际支持的定时任务") }}</p></div>
      <div class="grid gap-4 lg:grid-cols-3">
        <div class="lg:col-span-1 space-y-3">
          <div>
            <label class="block text-sm font-medium text-surface-300">{{ tUi("目标项目") }}</label>
            <select :disabled="creating" v-model="targetProjectId" class="input mt-1.5 w-full" :aria-label='tUi("目标项目")'>
              <option value="">{{ tUi("选择项目") }}</option>
              <option v-for="p in eligibleProjects" :key="p.id" :value="p.id">{{ p.projectName }} · {{ p.hostName || p.hostId }}</option>
            </select>
          </div>
          <div>
            <label class="block text-sm font-medium text-surface-300">{{ tUi("执行时间") }}</label>
            <select :disabled="creating" v-model="scheduleCron" class="input mt-1.5 w-full" :aria-label='tUi("执行时间")'>
              <option value="0 3 * * *">{{ tUi("每天 03:00") }}</option>
              <option value="0 4 * * 0">{{ tUi("每周日 04:00") }}</option>
              <option value="0 2 1 * *">{{ tUi("每月 1 日 02:00") }}</option>
            </select>
          </div>
          <div class="rounded-xl border border-surface-800 bg-surface-950/40 p-3">
            <div class="flex items-center justify-between">
              <span class="text-sm text-surface-300">{{ tUi("自动巡检") }}</span>
              <label class="toggle-label"><input :disabled="creating" v-model="enableInspection" type="checkbox" :aria-label='tUi("自动巡检")' /></label>
            </div>
            <p class="mt-1 text-xs text-surface-400">{{ tUi("独立巡检所选项目所在节点，覆盖该节点全部容器") }}</p>
          </div>
          <button class="btn-primary w-full" :disabled="!targetProject || !targetNode || generating || creating || loading" @click="generateFlow">
            <Sparkles class="w-4 h-4" :class="{ 'animate-pulse': generating }" />{{ generating ? tUi("生成中...") : tUi("预览定时计划") }}
          </button>
        </div>

        <!-- 已确认范围预览 -->
        <div class="lg:col-span-2">
          <EmptyState v-if="!flowSteps.length" icon="Bot" :title='tUi("选择项目后生成计划")' :description='tUi("系统会先列出实际创建的定时任务，确认后再保存。")' />
          <div v-else class="space-y-2">
            <p class="text-sm text-surface-300 break-words" data-testid="plan-scope">{{ flowPlan.projectName }} · {{ flowPlan.hostName }} · {{ tUi(flowPlan.scheduleLabel) }}（{{ flowPlan.timezone }}）</p>
            <div v-for="(step, idx) in flowSteps" :key="idx" class="flex items-start gap-3 rounded-xl border border-surface-800 bg-surface-950/40 p-3">
              <span class="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border font-mono text-xs" :class="step.tone === 'danger' ? 'border-status-error/40 text-status-error' : step.tone === 'warning' ? 'border-status-warn/40 text-status-warn' : 'border-status-ok/40 text-status-ok'">{{ idx + 1 }}</span>
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium text-surface-100">{{ tUi(step.title) }}</p>
                <p class="mt-0.5 text-xs text-surface-400">{{ step.description }}</p>
              </div>
              <span class="shrink-0 rounded-sm px-2 py-0.5 text-[10px] font-semibold" :class="step.tone === 'danger' ? 'bg-status-error/15 text-status-error' : step.tone === 'warning' ? 'bg-status-warn/15 text-status-warn' : 'bg-status-ok/15 text-status-ok'">{{ step.tag }}</span>
            </div>
            <div class="rounded-lg border border-status-warn/20 bg-status-warn/5 px-3 py-2 text-xs text-status-warn/80"> {{ tUi("每项任务独立按同一周期触发，不保证先后顺序；某项失败不会阻止其它任务。命名卷在线归档不保证数据库一致性，重要数据应使用数据库备份。拉取镜像不会部署或重建服务。") }} </div>
            <div class="flex gap-2 pt-1">
              <button class="btn-primary flex-1" :disabled="creating || loading" @click="createFlowJobs"><Rocket class="w-4 h-4" :class="{ 'animate-pulse': creating }" />{{ creating ? tUi("创建中...") : tUi("创建定时任务") }}</button>
              <button class="btn-secondary" :disabled="creating" @click="clearPlan">{{ tUi("清空") }}</button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 持久化 Agent 后台任务 -->
    <section class="section-panel">
      <div class="mb-4 flex items-center justify-between gap-3">
        <div><h2 class="section-title">{{ tUi("Agent 后台任务") }}</h2><p class="mt-1 text-muted">{{ tUi("任务独立于聊天连接运行；中断后结果不确定的任务需要先核对 Docker 实际状态") }}</p></div>
        <button class="btn-secondary btn-sm" :disabled="taskLoading" @click="loadAgentTasks()"><RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': taskLoading }" />{{ tUi("刷新任务") }}</button>
      </div>
      <p v-if="agentTaskError" class="alert-error" role="alert">{{ agentTaskError }}</p>
      <EmptyState v-if="!agentTasks.length && !agentTaskError" compact :title='tUi("暂无后台任务")' :description='tUi("从 AI 助手发起后台操作，可在这里跟踪进度。")'><router-link to="/agent?from=maintenance-plan" class="btn-secondary btn-sm">{{ tUi("打开 AI 助手") }}</router-link></EmptyState>
      <div v-else-if="agentTasks.length" class="table-wrap agent-background-table-wrap">
        <table class="data-table">
          <thead><tr><th>{{ tUi("任务") }}</th><th>{{ tUi("项目") }}</th><th>{{ tUi("状态") }}</th><th>{{ tUi("开始时间") }}</th><th>{{ tUi("操作") }}</th></tr></thead>
          <tbody>
            <template v-for="task in agentTasks" :key="task.id">
              <tr class="hover:bg-surface-800/25" :class="{ 'is-expanded': expandedTaskId === task.id }">
                <td :data-label='tUi("任务")'><div class="font-medium text-surface-100">{{ tUi(task.label) }}</div><div class="mt-0.5 font-mono text-[10px] text-surface-400">{{ task.id }}</div></td>
                <td :data-label='tUi("项目")' class="max-w-48 truncate text-xs text-surface-400" :title="task.projectId || ''">{{ task.projectId || tUi("全局任务") }}</td>
                <td :data-label='tUi("状态")'><span class="status-badge" :class="agentTaskTone(task.status)">{{ tUi(agentTaskStatusLabel(task.status)) }}</span><p v-if="task.error" class="mt-1 max-w-64 text-xs text-status-warn">{{ tUi(task.error) }}</p></td>
                <td :data-label='tUi("开始时间")' class="whitespace-nowrap font-mono text-xs text-surface-400">{{ formatTime(task.startedAt || task.createdAt) }}</td>
                <td :data-label='tUi("操作")'><div class="flex flex-wrap gap-1">
                  <button class="btn-secondary btn-sm" :aria-expanded="expandedTaskId === task.id" :aria-controls="`task-output-${task.id}`" @click="toggleTaskOutput(task)"><FileText class="h-3.5 w-3.5" />{{ expandedTaskId === task.id ? tUi("收起") : tUi("输出") }}</button>
                  <button v-if="['queued', 'running'].includes(task.status)" class="btn-secondary btn-sm" @click="stopTarget = task"><Square class="h-3.5 w-3.5" />{{ tUi("停止") }}</button>
                </div></td>
              </tr>
              <tr v-if="expandedTaskId === task.id" :key="task.id + '-output'" :id="`task-output-${task.id}`" class="task-output-row">
                <td colspan="5" class="bg-surface-950/40">
                  <p v-if="taskDetails[task.id]?.error" class="mb-2 text-xs text-status-warn">{{ tUi(taskDetails[task.id].error) }}</p>
                  <pre class="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-surface-800 bg-black/20 p-3 font-mono text-xs text-surface-300">{{ taskDetails[task.id]?.output || '暂无任务输出' }}</pre>
                  <p v-if="taskDetails[task.id]?.status === 'outcome_unknown'" class="mt-2 text-xs text-status-warn">{{ tUi("该任务没有可证明的最终结果。请先检查目标容器/项目状态，不要直接重放原操作。") }}</p>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 现有定时任务 -->
    <section class="section-panel">
      <div class="mb-4 flex items-center justify-between">
        <div><h2 class="section-title">{{ tUi("现有定时任务") }}</h2><p class="mt-1 text-muted">{{ tUi("当前已配置的自动运维任务") }}</p></div>
        <router-link to="/cron" class="text-xs text-status-ok hover:text-status-ok">{{ tUi("管理全部 →") }}</router-link>
      </div>
      <p v-if="loading && !loadErrors.jobs" class="rounded-xl border border-surface-800 bg-surface-950/40 p-4 text-sm text-surface-400">{{ tUi("正在加载定时任务…") }}</p>
      <p v-else-if="loadErrors.jobs" class="alert-error" role="alert">{{ loadErrors.jobs }}</p>
      <EmptyState v-else-if="!jobs.length" compact :title='tUi("暂无定时任务")' :description='tUi("可通过上方流程生成，或在定时任务页创建。")'><router-link to="/cron?from=maintenance-plan" class="btn-secondary btn-sm">{{ tUi("创建定时任务") }}</router-link></EmptyState>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead><tr><th>{{ tUi("任务") }}</th><th>{{ tUi("类型") }}</th><th>Cron</th><th>{{ tUi("状态") }}</th><th>{{ tUi("最近执行") }}</th></tr></thead>
          <tbody>
            <tr v-for="job in jobs" :key="job.id" class="hover:bg-surface-800/25">
              <td class="font-medium text-surface-100">{{ job.name }}<p class="mt-1 text-xs text-muted">{{ job.scope === 'project' ? (job.target?.hostName + tUi(" · 仅 ") + job.target?.projectName) : job.scope === 'host' ? job.target?.hostName || tUi("待确认节点") : tUi("全部节点的纳管项目") }}</p></td>
              <td><span class="count-badge text-sky-300">{{ tUi(jobTypeLabel(job.type)) }}</span></td>
              <td class="font-mono text-xs text-surface-400">{{ job.cron }}</td>
              <td><span class="status-badge" :class="job.enabled ? 'bg-status-ok/10 text-status-ok' : 'bg-surface-800 text-surface-400'">{{ job.enabled ? tUi("启用") : tUi("停用") }}</span></td>
              <td class="whitespace-nowrap font-mono text-xs text-surface-400">{{ job.lastRunAt ? formatTime(job.lastRunAt) : '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- AI 主动巡检 -->
    <section class="section-panel">
      <div class="mb-4 flex items-center justify-between">
        <div class="flex items-center gap-2"><h2 class="section-title">{{ tUi("AI 主动巡检") }}</h2><Bot class="h-4 w-4 text-status-ok" /></div>
        <!-- 巡检开关/间隔的唯一入口在 AI 巡检页,这里只展示当前状态,避免两处控件互相打架 -->
        <div class="text-xs text-surface-400"> {{ tUi("自动巡检{0},在", [inspectionEnabled ? tUi("已开启 · {0}", [tUi(inspectionScheduleLabel)]) : tUi("已关闭")]) }} <router-link to="/inspection" class="text-status-info hover:underline">{{ tUi("AI 巡检页") }}</router-link>{{ tUi("调整") }} </div>
      </div>
      <p v-if="loading && !loadErrors.inspection" class="rounded-xl border border-surface-800 bg-surface-950/40 p-4 text-sm text-surface-400">{{ tUi("正在加载巡检状态…") }}</p>
      <p v-else-if="loadErrors.inspection" class="alert-error" role="alert">{{ loadErrors.inspection }}</p>
      <div v-else-if="latestInspection" class="rounded-xl border border-surface-800 bg-surface-950/40 p-4">
        <div class="flex flex-wrap items-center gap-3">
          <span class="grid h-12 w-12 shrink-0 place-items-center rounded-xl border font-mono text-lg font-semibold" :class="inspectionTileClass">{{ latestInspection.score ?? '—' }}</span>
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium text-surface-100">{{ tUi("{0} · 最近巡检:{1}", [latestInspection.hostName || tUi("历史报告未记录节点"), tUi(inspectionGradeLabel)]) }}</p>
            <p class="mt-0.5 text-sm text-surface-300">{{ latestInspection.summary }}</p>
            <p class="mt-0.5 text-xs text-surface-400">{{ formatTime(latestInspection.createdAt) }}</p>
          </div>
          <router-link to="/inspection" class="btn-secondary btn-sm">{{ tUi("查看报告") }}</router-link>
        </div>
      </div>
      <EmptyState v-else-if="!loading" compact :title='tUi("暂无巡检报告")' :description='tUi("运行一次巡检，了解当前项目的健康状态。")'><router-link to="/inspection?from=maintenance-plan" class="btn-secondary btn-sm">{{ tUi("前往巡检") }}</router-link></EmptyState>
    </section>
    <ConfirmDialog :show="!!stopTarget" :title='tUi("停止后台任务")' :message="tUi('确认向任务「' + (stopTarget?.label || '') + '」发送停止请求？若执行方式无法确认进程已终止，任务会标记为结果待核对。')" tone="warning" :confirm-text='tUi("发送停止请求")' @confirm="confirmStopTask" @cancel="stopTarget = null" />
  </div>
</template>

<script setup>
import { currentLocale as uiLocale } from '../i18n/index.js';

import { msg as tUi } from '../i18n/index.js';

import EmptyState from '../components/common/EmptyState.vue';
import { computed, onActivated, onDeactivated, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { usePullRefresh } from '../composables/usePullRefresh.js';
import { Bot, FileText, RefreshCw, Rocket, Sparkles, Square } from 'lucide-vue-next';
import ConfirmDialog from '../components/common/ConfirmDialog.vue';
import { api } from '../api/client.js';
import { useServicesStore } from '../stores/services.js';

const store = useServicesStore();
const loading = ref(false);
const generating = ref(false);
const creating = ref(false);
const error = ref('');
const loadErrors = ref({ jobs: '', inspection: '' });
const targetProjectId = ref('');
const scheduleCron = ref('0 3 * * *');
const enableInspection = ref(true);
const flowPlan = ref(null);
const flowSteps = computed(() => flowPlan.value?.steps || []);
const targets = ref([]);
const timezone = ref('服务器时区');
const eligibleProjects = computed(() => store.projects.filter(project => project.managed && project.editable));
const jobs = ref([]);
const inspectionEnabled = ref(false);
const inspectionInterval = ref(24);
const latestInspection = ref(null);
const agentTasks = ref([]);
const taskDetails = ref({});
const expandedTaskId = ref('');
const taskLoading = ref(false);
const agentTaskError = ref('');
const stopTarget = ref(null);
let taskPollTimer = null, active = false, disposed = false, taskEpoch = 0;

const targetProject = computed(() => eligibleProjects.value.find((p) => p.id === targetProjectId.value));
const targetNode = computed(() => targets.value.find(target => target.hostId === targetProject.value?.hostId));
function clearPlan() { flowPlan.value = null; }
watch([targetProjectId, scheduleCron, enableInspection, () => JSON.stringify(targetNode.value), () => !!targetProject.value], clearPlan, { flush: 'sync' });

function jobTypeLabel(type) {
  return { 'db-backup': '数据库备份', 'prune-safe': '安全清理', 'prune-all': '深度清理', 'images-check': '镜像检查', 'pull-images': '拉取镜像', 'volume-backup': '数据卷备份', inspection: 'AI 巡检' }[type] || type;
}
function agentTaskStatusLabel(status) {
  return { queued: '等待执行', running: '执行中', stopping: '正在停止', completed: '已完成', failed: '失败', stopped: '已取消', outcome_unknown: '结果待核对' }[status] || status;
}
function agentTaskTone(status) {
  if (status === 'completed') return 'bg-status-ok/10 text-status-ok';
  if (status === 'failed' || status === 'outcome_unknown') return 'bg-status-warn/10 text-status-warn';
  if (status === 'running' || status === 'stopping') return 'bg-sky-500/10 text-sky-300';
  return 'bg-surface-800 text-surface-400';
}
async function loadAgentTasks() {
  if (!active || taskLoading.value) return;
  const epoch = taskEpoch;
  taskLoading.value = true;
  try {
    const data = await api.getAgentTasks(50);
    if (!active || epoch !== taskEpoch) return;
    agentTasks.value = data.tasks || [];
    agentTaskError.value = '';
  } catch (e) {
    if (active && epoch === taskEpoch) agentTaskError.value = '后台任务加载失败：' + (e.message || '未知错误');
  } finally {
    if (epoch === taskEpoch) taskLoading.value = false;
  }
}
async function toggleTaskOutput(task) {
  if (expandedTaskId.value === task.id) { expandedTaskId.value = ''; return; }
  expandedTaskId.value = task.id;
  try {
    const data = await api.getAgentTask(task.id, 0);
    taskDetails.value = { ...taskDetails.value, [task.id]: data.task || {} };
  } catch (e) {
    taskDetails.value = { ...taskDetails.value, [task.id]: { error: e.message || '读取任务失败' } };
  }
}
async function confirmStopTask() {
  const task = stopTarget.value;
  stopTarget.value = null;
  if (!task) return;
  try {
    await api.stopAgentTask(task.id);
    await loadAgentTasks();
  } catch (e) {
    agentTaskError.value = '停止请求失败：' + (e.message || '未知错误');
  }
}
function formatTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(uiLocale(), { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

const inspectionGradeLabel = computed(() => {
  const grade = latestInspection.value?.grade;
  return { healthy: '健康', attention: '需关注', degraded: '需处理', critical: '严重', incomplete: '信息不完整' }[grade] || '状态未知';
});
const inspectionTileClass = computed(() => {
  const score = latestInspection.value?.score;
  if (score == null) return 'border-surface-700 bg-surface-900 text-surface-300';
  if (score >= 90) return 'border-status-ok/40 bg-status-ok/10 text-status-ok';
  if (score >= 70) return 'border-status-warn/40 bg-status-warn/10 text-status-warn';
  return 'border-status-error/40 bg-status-error/10 text-status-error';
});

const inspectionScheduleLabel = computed(() => (
  { 6: '每 6 小时', 12: '每 12 小时', 24: '每天', 168: '每周' }[inspectionInterval.value] || `每 ${inspectionInterval.value} 小时`
));

function generateFlow() {
  if (!targetProject.value || !targetNode.value || creating.value) return;
  error.value = '';
  const project = targetProject.value, node = targetNode.value;
  const common = { hostId: node.hostId, connectionRevision: node.connectionRevision, cron: scheduleCron.value, enabled: true };
  const steps = [
    { title: '备份项目命名卷', description: `仅归档「${project.projectName}」的命名卷，保留最近 20 份`, tag: '项目', tone: 'success',
      request: { ...common, scope: 'project', projectId: project.id, name: `${project.projectName} 数据卷备份`, type: 'volume-backup' } },
    { title: '拉取项目镜像', description: `仅为「${project.projectName}」执行 compose pull，不重建服务`, tag: '项目', tone: 'success',
      request: { ...common, scope: 'project', projectId: project.id, name: `${project.projectName} 拉取镜像`, type: 'pull-images' } },
  ];
  if (enableInspection.value) steps.push({ title: '节点只读巡检', description: `独立巡检「${node.hostName}」全部容器和资源并留存报告`, tag: '节点', tone: 'warning',
    request: { ...common, name: `${node.hostName} AI 巡检`, type: 'inspection' } });
  flowPlan.value = { projectName: project.projectName, hostName: node.hostName, timezone: timezone.value,
    scheduleLabel: { '0 3 * * *': '每天 03:00', '0 4 * * 0': '每周日 04:00', '0 2 1 * *': '每月 1 日 02:00' }[scheduleCron.value], steps };
}

async function createFlowJobs() {
  if (!flowPlan.value || creating.value) return;
  const plan = structuredClone(flowPlan.value.steps.map(step => ({ ...step.request })));
  creating.value = true;
  error.value = '';
  const created = [];
  try {
    // Each request is the exact previewed scope. Creation itself is not an atomic batch.
    for (const request of plan) created.push(await api.createCronJob(request));
    clearPlan();
    await load();
  } catch (e) {
    clearPlan();
    await load();
    error.value = created.length
      ? `任务仅部分创建：已创建 ${created.length}/${plan.length} 项，后续创建失败（${e.message}）。请先核对现有定时任务，再手动补齐未创建项；不要直接重试整组计划，以免重复创建。`
      : `创建结果未确认：${e.message}。请核对现有任务后再创建，避免重复保存。`;
  } finally { creating.value = false; }
}

async function load() {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  loadErrors.value = { jobs: '', inspection: '' };
  try {
    const [jobData, inspectionData, taskData] = await Promise.allSettled([
      api.listCronJobs(),
      api.getInspectionOverview(1),
      api.getAgentTasks(50),
    ]);
    if (jobData.status === 'fulfilled') { jobs.value = jobData.value.jobs || []; targets.value = jobData.value.targets || []; timezone.value = jobData.value.timezone || '服务器时区'; }
    else loadErrors.value.jobs = `定时任务加载失败：${jobData.reason?.message || '未知错误'}`;
    if (taskData.status === 'fulfilled') { agentTasks.value = taskData.value.tasks || []; agentTaskError.value = ''; }
    else agentTaskError.value = '后台任务加载失败：' + (taskData.reason?.message || '未知错误');

    if (inspectionData.status === 'fulfilled') {
      latestInspection.value = inspectionData.value.latest || null;
      const schedule = inspectionData.value.schedule;
      if (schedule) {
        inspectionEnabled.value = !!schedule.enabled;
        inspectionInterval.value = schedule.intervalHours || 24;
      }
    } else {
      loadErrors.value.inspection = `AI 巡检状态加载失败：${inspectionData.reason?.message || '未知错误'}`;
    }
  } catch (e) {
    error.value = e.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

usePullRefresh(load);
function startPolling() {
  if (active || disposed) return;
  active = true;
  taskPollTimer = setInterval(() => { void loadAgentTasks(); }, 10000);
}
function stopPolling() { active = false; taskEpoch++; taskLoading.value = false; clearInterval(taskPollTimer); taskPollTimer = null; }
onMounted(async () => { startPolling(); await store.refresh(false); if (!disposed) await load(); });
onActivated(startPolling);
onDeactivated(stopPolling);
onBeforeUnmount(() => { disposed = true; stopPolling(); });
</script>

<style scoped>
@media (max-width: 639px) {
  .agent-background-table-wrap { border: 0; background: transparent; box-shadow: none; overflow: visible; }
  .agent-background-table-wrap table, .agent-background-table-wrap tbody { display: block; width: 100%; min-width: 0; }
  .agent-background-table-wrap thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .agent-background-table-wrap tr { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; padding: 12px; margin-top: 12px; border: 1px solid var(--color-surface-700); border-radius: 12px; background: var(--color-surface-900); }
  .agent-background-table-wrap td { display: block; min-width: 0; max-width: none; height: auto; padding: 0; border: 0; white-space: normal; overflow: visible; }
  .agent-background-table-wrap td:nth-child(-n+3) { grid-column: 1 / -1; }
  .agent-background-table-wrap td[data-label]::before { content: attr(data-label); display: block; margin-bottom: 4px; color: var(--color-surface-400); font-size: 11px; }
  .agent-background-table-wrap td p { max-width: none; white-space: normal; overflow-wrap: anywhere; }
  .agent-background-table-wrap tr.is-expanded { border-bottom: 0; border-radius: 12px 12px 0 0; }
  .agent-background-table-wrap tr.task-output-row { display: block; margin-top: 0; border-top: 0; border-radius: 0 0 12px 12px; }
  .agent-background-table-wrap pre { max-width: 100%; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
}
</style>

<template>
  <section class="storage-center" :data-host-id="hosts.activeHostId || 'local'" data-resource-type="storage">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-sm text-muted">
        {{ tUi('资源清单先显示，容量分析随后更新；每次清理前重新核对目标。') }}
      </p>
      <div class="flex flex-wrap gap-2">
        <router-link v-if="!scoped" class="btn-secondary" :to="{ path: '/maintenance', query: { hostId: hosts.activeHostId || 'local', tab: 'backups', from: 'resources' } }">{{ tUi('完整备份与自动保留') }}</router-link>
        <button class="btn-secondary" @click="diagnose">{{ tUi('AI 分析空间') }}</button
        ><button class="btn-primary" :disabled="loading || busy" @click="load">
          {{ tUi(loading ? '正在扫描…' : '扫描存储') }}
        </button>
      </div>
    </div>
    <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}</p>
    <p v-if="loading" class="text-sm text-muted" role="status">
      {{ tUi('正在读取资源引用与有界目录分析；不会删除任何数据。') }}
    </p>
    <p v-if="analyzing && !scoped" class="notice" role="status">
      {{ tUi('正在分析目录与容器可写层，资源清单已可使用。') }}
    </p>
    <p v-if="data?.usage?.status === 'failed'" class="notice" role="alert">{{ tUi(data.usage.message || "容量采集失败，请重新扫描") }}</p>
    <p v-if="analysisError" class="notice" role="alert">{{ tUi(analysisError) }}</p>
    <template v-if="data">
      <p v-if="scoped" class="notice">
        {{ tUi('仅显示与当前服务或项目有明确关联的挂载。清理操作请进入存储管理中心审阅。') }}
        <router-link class="text-link" :to="{ path: '/resources', query: { tab: 'overview', hostId: hosts.activeHostId || 'local' } }">{{
          tUi('打开存储管理')
        }}</router-link>
      </p>
      <template v-if="!scoped">
        <div class="storage-capacity">
          <article v-for="disk in (showMounts ? disks : disks.slice(0, 1))" :key="disk.mountId || disk.mountpoint" class="capacity-row">
            <div>
              <strong>{{ disk.mountpoint }}</strong
              ><span>{{ disk.fsType || disk.fstype || disk.source }}</span>
            </div>
            <div v-if="disk.usagePercent !== null" class="capacity-track">
              <span :style="{ width: disk.usagePercent + '%' }"></span>
            </div>
            <small v-else>{{ tUi('未知') }}</small>
            <p>{{ tUi('已用 {0} · 可用 {1} · 总计 {2}', [bytes(disk.used), bytes(disk.free), bytes(disk.total)]) }}</p>
            <small v-if="Number.isFinite(disk.total) && Number.isFinite(disk.used) && Number.isFinite(disk.free) && disk.total > disk.used + disk.free" class="text-xs text-muted">
              {{ tUi('系统保留 {0}', [bytes(disk.total - disk.used - disk.free)]) }}
            </small>
          </article>
          <p v-if="!disks.length" class="notice">{{ tUi('主机容量尚未接入；不以面板容器的根盘代替宿主磁盘。') }}</p>
        </div>
        <button v-if="disks.length > 1" class="text-link text-xs" @click="showMounts = !showMounts">{{ tUi(showMounts ? '收起挂载点' : '查看全部 {0} 个挂载点', [disks.length]) }}</button>
        <p class="text-xs text-muted">{{ tUi('挂载可能共用同一设备，容量不能直接累加。') }}</p>
        <details class="storage-provenance">
          <summary>{{ tUi('数据来源与采集范围') }} · {{ data.hostName || data.hostId }} · {{ formatDate(data.scannedAt, {timeStyle:'medium'}) }}</summary>
          <div v-for="source in data.sources || []" :key="source.kind" class="storage-source-row">
            <strong>{{ tUi(sourceLabels[source.kind] || source.kind) }}</strong>
            <span>{{ tUi(source.complete ? '范围内完整' : '部分或不可用') }}</span>
            <span>{{ source.source }} · {{ source.hostId }} · {{ formatDate(source.collectedAt, {timeStyle:'medium'}) }}</span>
            <small>{{ tUi(scopeLabels[source.scope] || source.scope) }}</small>
          </div>
          <p>{{ tUi('应用日志、数据库和业务数据可能包含在挂载与目录中；未确认的归属和容量保持未知，不重复累加。') }}</p>
        </details>
        <div class="storage-totals">
          <div v-for="metric in storageMetrics" :key="metric.key">
            <span>{{ tUi(metric.label) }}</span><strong>{{ metric.state === 'ready' ? bytes(metric.bytes) : tUi(storageStateLabel(metric.state)) }}</strong>
            <small>{{ tUi(metric.note) }}</small>
            <small v-if="metric.state === 'partial'">{{ tUi('已统计 {0}，其余容量未知', [bytes(metric.knownBytes)]) }}</small>
          </div>
          <div>
            <span>{{ tUi('卷备份') }}</span
            ><strong>{{ bytes(data.backupBytes) }}</strong
            ><small>{{ tUi('最近 {0} 份备份，受保护（最多 500 份）', [data.backups.length]) }}</small>
          </div>
          <div>
            <span>{{ tUi('挂载与应用数据') }}</span
            ><strong>{{ data.paths.length }}</strong
            ><small>{{ tUi('按服务核对数据归属') }}</small>
          </div>
        </div>
      </template>
      <nav v-if="!scoped" class="tabs-segment" :aria-label="tUi('存储分析视图')">
        <button v-for="item in views" :key="item.key" :class="{ active: view === item.key }" :aria-pressed="view === item.key" @click="setView(item.key)">
          {{ tUi(item.label) }}
        </button>
      </nav>
      <div v-if="!scoped && view === 'recommendations'">
        <div class="flex items-center justify-between gap-3 py-3">
          <p class="text-xs text-muted">{{ tUi('建议只是待审阅对象；未引用的数据卷不会自动删除。') }}</p>
          <button class="btn-secondary" :disabled="!selected.length || selected.length > 100 || busy" @click="preview">
            {{ tUi('预览清理 {0} 项', [selected.length]) }}
          </button>
        </div>
        <div class="storage-list">
          <article v-for="row in recommendations" :key="row.kind + row.id" class="storage-item">
            <input
              type="checkbox"
              :value="row.kind + ':' + row.id"
              v-model="selected"
              :disabled="busy"
              :aria-label="tUi('选择 {0}', [row.name])"
            />
            <div class="min-w-0 flex-1">
              <strong class="break-all">{{ row.name }}</strong>
              <p>{{ tUi(row.risk.reason) }}</p>
              <small
                >{{ tUi({ safe: '可推荐', confirm: '需要确认', high: '高风险' }[row.risk.level]) }} ·
                {{ tUi(row.kind === 'volume' ? '数据卷' : row.kind === 'network' ? '网络' : '镜像') }}</small
              >
            </div>
            <span class="text-right text-xs">{{ bytes(row.resourceBytes) }}<small class="block text-muted">{{ tUi("实际可释放空间待执行核验") }}</small></span>
          </article>
        </div>
        <p v-if="(data.recommendations || []).length > 200" class="notice">
          {{ tUi('显示前 200 项；请分批审阅，每次最多选择 100 项。') }}
        </p>
        <p v-if="!recommendations.length" class="notice">{{ tUi('没有符合当前筛选的 Docker 资源清理建议。') }}</p>
        <HostHousekeepingPanel v-if="data.hostId === 'local'" :report="data.native?.housekeeping" :loading="analyzing" />
      </div>
      <ContainerLogPolicyPanel v-else-if="!scoped && view === 'logging'" :report="data.logPolicies" :loading="analyzing" />
      <StorageBudgetPanel v-else-if="!scoped && view === 'budget'" :key="data.hostId + ':' + data.revision" :report="data.capacityBudget" :host-id="data.hostId" @refresh="load" />
      <div v-else-if="scoped || view === 'associations'" class="storage-list">
        <article v-for="row in paths" :key="row.type + row.path" class="storage-item">
          <div class="min-w-0 flex-1">
            <strong class="break-all">{{ row.name || row.path }}</strong>
            <p class="break-all">{{ row.path }} · {{ tUi('持久数据，禁止自动清理') }}</p>
            <div class="flex flex-wrap gap-2 mt-2">
              <router-link
                v-for="owner in row.associations"
                :key="owner.containerId + owner.target"
                class="text-link"
                :to="ownerLink(owner)"
                >{{ owner.projectName ? owner.projectName + ' / ' : '' }}{{ owner.service || owner.name }} →
                {{ owner.target }}</router-link
              >
            </div>
          </div>
          <span class="text-right text-xs">{{ bytes(row.bytes) }}<small class="block text-muted">{{ tUi(row.measurementState === 'ready' ? '范围内完整' : storageStateLabel(row.measurementState)) }}</small><small v-if="row.collectedAt" class="block text-muted">{{ formatDate(row.collectedAt, {timeStyle:'medium'}) }}</small></span>
        </article>
        <p v-if="data.native?.docker && data.native.docker.engineId !== data.engineId" class="notice">{{ tUi('宿主与当前 Docker Engine 身份不一致，目录容量不关联到服务。') }}</p>
        <p v-if="!paths.length" class="notice">{{ tUi('没有可见的服务挂载。') }}</p>
      </div>
      <div v-else-if="view === 'directories'" class="storage-list">
        <article v-if="data.native?.releaseBackups" class="storage-item">
          <div>
            <strong>{{ tUi('ComposeOps 发版备份') }}</strong>
            <p v-if="!data.native.releaseBackups.complete">{{ tUi('部分统计') }}</p>
            <p>{{ tUi('数据库快照 {0} 份 · {1}', [data.native.releaseBackups.database.count, bytes(data.native.releaseBackups.database.bytes)]) }}</p>
            <p>{{ tUi('完整卷归档 {0} 份 · {1}', [data.native.releaseBackups.volume.count, bytes(data.native.releaseBackups.volume.bytes)]) }}</p>
            <details v-if="data.native.releaseBackups.days.length">
              <summary class="text-link">{{ tUi('按日期查看现存备份') }}</summary>
              <p v-for="day in data.native.releaseBackups.days" :key="day.day">{{ day.day }} · {{ tUi('{0} 份', [day.count]) }} · {{ bytes(day.bytes) }}</p>
            </details>
          </div>
        </article>
        <details v-if="largestWritable.length" class="notice">
          <summary class="text-link">{{ tUi('容器可写层占用排行') }}</summary>
          <p v-for="item in largestWritable" :key="item.containerId">{{ item.name }} · {{ item.state }} · {{ bytes(item.writableBytes) }}</p>
        </details>
        <p v-if="data.native?.docker?.dockerRoot" class="notice">{{ tUi('Docker 数据目录') }} · {{ data.native.docker.dockerRoot }}<br />{{ tUi('目录与 Docker 分类可能重叠，不应累加。日志仅统计当前文件，不包含轮转归档。') }}</p>
        <article v-for="log in storageLogs" :key="log.containerId" class="storage-item"><div><strong>{{ log.name || log.containerId.slice(0,12) }}</strong><p>{{ tUi('容器日志') }} · {{ log.driver }} · {{ tUi('持久数据，禁止自动清理') }}</p></div><span>{{ log.state === 'ready' ? bytes(log.bytes) : tUi(storageStateLabel(log.state)) }}</span></article>
        <p v-if="data.native?.docker" class="text-xs text-muted">{{ tUi('本次检查 {0} / {1} 个容器日志；未覆盖部分保持未知。', [data.native.docker.logs?.length || 0, data.native.docker.containerCount || 0]) }}</p>
        <p v-if="data.native.status !== 'ready'" class="notice">{{ tUi(data.native.reason) }}</p>
        <article v-for="directory in data.native.directories || []" :key="directory.path" class="storage-item">
          <div class="min-w-0 flex-1">
            <strong>{{ directory.path }}</strong>
            <p>
              {{
                tUi(
                  directory.status !== 'ready'
                    ? '无读取权限或目录不存在'
                    : directory.truncated
                      ? '部分统计：达到扫描上限或包含不可读目录'
                      : '有界扫描完成'
                )
              }}
            </p>
            <p v-if="directory.limits" class="text-xs text-muted">{{ tUi('已扫描 {0} 项 · {1} ms · 最深 {2} 层 · 上限 {3} 项 / {4} ms', [directory.entries, directory.durationMs, directory.limits.maxDepth, directory.limits.maxEntries, directory.limits.maxMs]) }}</p>
            <p v-if="directory.hardlinkedBytes > 0" class="text-xs text-muted">{{ tUi('其中 {0} 文件块存在硬链接；删除单一路径不一定释放对应空间。', [bytes(directory.hardlinkedBytes)]) }}</p>
            <details v-if="directory.topDirectories?.length">
              <summary class="text-link">{{ tUi('一级目录占用') }}</summary>
              <p v-if="directory.truncated" class="text-xs text-muted">{{ tUi('目录统计为部分结果，可能低于实际占用；不会自动清理。') }}</p>
              <p v-for="item in directory.topDirectories" :key="item.path" class="break-all">
                {{ item.name === '.' ? tUi('根目录文件') : item.name }} · {{ bytes(item.bytes) }} · {{ tUi('{0} 个文件', [item.files]) }}
              </p>
              <p v-if="directory.topDirectoriesOmittedBytes > 0" class="text-xs text-muted">{{ tUi('其余已扫描项') }} · {{ bytes(directory.topDirectoriesOmittedBytes) }}</p>
              <p class="text-xs text-muted">{{ tUi('仅显示占用最大的 20 个一级目录；目录统计仅表示此扫描根目录，不与 Docker 分类或其它根目录相加。') }}</p>
            </details>
            <details v-if="directory.largest?.length">
              <summary class="text-link">{{ tUi('查看大文件') }}</summary>
              <p v-for="file in directory.largest" :key="file.path" class="break-all">
                {{ file.path }} · {{ bytes(file.bytes) }}
              </p>
            </details>
          </div>
          <span>{{ bytes(directory.bytes) }}</span>
        </article>
      </div>
      <div v-else class="storage-list">
        <article v-for="run in history" :key="run.requestId" class="storage-item">
          <div class="min-w-0 flex-1">
            <strong>{{
              tUi(
                {
                  succeeded: '目标移除已验证',
                  failed: '清理未完成',
                  unverified: '待验证',
                  outcome_unknown: '结果待核对',
                  reconciled_unknown: '已人工核对',
                }[run.status] || run.status
              )
            }}</strong>
            <details v-if="run.results.length || run.remaining?.length" class="mt-2">
              <summary>{{ tUi('逐项执行结果') }}</summary>
              <p v-for="item in run.results" :key="item.kind + item.id" class="break-all">{{ item.id }} · {{ tUi('删除请求已返回') }}</p>
              <p v-for="item in run.remaining || []" :key="item.kind + item.id" class="break-all">{{ item.id }} · {{ tUi(item.dispatched ? '已派发，结果待核对' : '尚未派发') }}</p>
            </details>
            <p>{{ formatDate(run.startedAt, { dateStyle: 'short', timeStyle: 'medium' }) }} · {{ run.requestId }}</p>
            <p>
              {{ tUi('已移除 {0} / {1} 项', [run.results.length, run.targets.length]) }} ·
              {{ tUi('主机根盘可用空间变化 {0}', [spaceChange(run.observedFreedBytes)]) }}
            </p>
            <p v-if="run.measurementNote">{{ tUi(run.measurementNote) }}</p>
            <p v-if="run.verificationNote">{{ tUi(run.verificationNote) }}</p>
            <p v-if="run.error">{{ tUi(run.error) }}</p>
            <button
              v-if="['outcome_unknown', 'unverified'].includes(run.status)"
              class="text-link"
              @click="reconcileReason = ''; reconcileRun = run"
            >
              {{ tUi('人工核对') }}
            </button>
          </div>
        </article>
        <p v-if="!history.length" class="notice">{{ tUi('暂无清理历史。') }}</p>
      </div>
    </template>
    <ConfirmDialog
      :show="!!plan"
      :title="tUi('确认清理范围')"
      :message="
        tUi('节点 {0}，共 {1} 项；此操作不可撤销。共享层与并发写入会影响实际释放空间。', [
          plan?.hostId,
          plan?.targets.length,
        ])
      "
      :confirm-text="tUi('执行清理')"
      tone="danger"
      :busy="busy"
      @cancel="plan = null"
      @confirm="execute"
    >
      <p v-if="plan" class="text-xs text-muted">{{ tUi('预览有效期至 {0}', [formatDate(plan.expiresAt, {timeStyle:'medium'})]) }}</p>
      <p v-if="busy && executionProgress" role="status">{{ tUi('正在清理 {0} / {1} 项；结果以最终核验为准。', [executionProgress.completed, executionProgress.total]) }}</p>
      <ul class="space-y-2 text-xs max-h-48 overflow-auto">
        <li v-for="target in plan?.targets || []" :key="target.id" class="break-all">
          <strong>{{ target.name }}</strong> · {{ bytes(target.estimatedBytes) }} · {{ tUi(target.risk.reason) }}
          <p>{{ tUi(target.ownership === 'known' ? '归属已确认' : '归属未知，不会自动清理') }} · {{ tUi(target.persistentData ? '涉及持久化数据' : '运行时资源') }}</p>
          <p>{{ tUi(target.affectsRunningServices ? '影响运行中服务' : '当前无运行中服务引用，执行前将再次核对') }}</p>
          <p>{{ tUi(target.backup?.status === 'recorded_unverified' ? '存在登记备份，尚未验证可恢复性' : '没有已验证的可用备份') }}</p>
          <p v-for="owner in target.associations || []" :key="owner.containerId">{{ owner.projectName || owner.name }} / {{ owner.service }}</p>
        </li>
      </ul>
      <label v-if="plan?.highRisk" class="form-grid-label mt-4"
        ><span>{{ tUi('逐行输入需要删除的数据卷名称') }}</span
        ><textarea v-model="volumeConfirmation" class="input" :aria-label="tUi('数据卷删除确认')"></textarea>
      </label>
    </ConfirmDialog>
    <ConfirmDialog
      :show="!!reconcileRun"
      :title="tUi('人工核对未知清理')"
      :message="tUi('先重新扫描并核对原目标。此操作只保存核对记录，不会重放删除，也不把未知改成成功。')"
      tone="warning"
      :busy="busy"
      :confirm-disabled="reconcileReason.trim().length < 8"
      @cancel="reconcileRun = null"
      @confirm="reconcile"
    >
      <label class="form-grid-label"
        ><span>{{ tUi('核对说明（至少 8 个字符）') }}</span
        ><input v-model="reconcileReason" class="input" maxlength="500"
      /></label>
    </ConfirmDialog>
  </section>
</template>
<script setup>
import { computed, onMounted, onBeforeUnmount, onActivated, onDeactivated, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api/client.js';
import { useHostsStore } from '../../stores/hosts.js';
import { onAuthEpochChange } from '../../lib/auth-context.js';
import { useAgentConsole } from '../../composables/useAgentConsole.js';
import { msg as tUi, formatDate, formatBytes as bytes } from '../../i18n/index.js';
import ConfirmDialog from '../common/ConfirmDialog.vue';
import HostHousekeepingPanel from './HostHousekeepingPanel.vue';
import ContainerLogPolicyPanel from './ContainerLogPolicyPanel.vue';
import StorageBudgetPanel from './StorageBudgetPanel.vue';
const props = defineProps({ serviceId: String, projectName: String, containerIds: { type: Array, default: () => [] } });
const scoped = computed(() => !!(props.serviceId || props.projectName));
const hosts = useHostsStore(),
  route = useRoute(),
  router = useRouter(),
  { openAgent } = useAgentConsole();
const showMounts = ref(false), executionProgress = ref(null);
const sourceLabels = {host:'宿主文件系统',docker:'Docker 资源清单',backups:'备份登记', 'docker-usage':'Docker 用量', directories:'目录分析', 'container-logging':'容器日志策略'};
const scopeLabels = {'visible-host-mounts':'宿主可见挂载点（最多 64 个）','all-containers-images-volumes-networks':'含停止容器的镜像、卷与网络','latest-500-registered-volume-backups':'最近 500 份登记卷备份','disk-usage-and-writable-layers':'Engine 磁盘统计与容器可写层','fixed-roots-bounded':'固定目录，有时间、深度和条目上限','bounded-container-log-config':'现有容器日志配置，最多 200 个、总计 8 秒'};
const analyzing = ref(false),
  analysisError = ref('');
const data = ref(null),
  error = ref(''),
  loading = ref(false),
  busy = ref(false),
  selected = ref([]),
  plan = ref(null),
  volumeConfirmation = ref(''),
  history = ref([]),
  view = ref(normalizeView(route.query.view)),
  reconcileRun = ref(null),
  reconcileReason = ref('');
const views = [
  { key: 'recommendations', label: '清理建议' },
  { key: 'associations', label: '服务与挂载' },
  { key: 'directories', label: '目录与大文件' },
  { key: 'logging', label: '日志增长风险' },
  { key: 'budget', label: '容量预留' },
  { key: 'history', label: '清理历史' },
];
function normalizeView(value) {
  return ['recommendations', 'associations', 'directories', 'logging', 'budget', 'history'].includes(value) ? value : 'recommendations';
}
function setView(value) {
  view.value = normalizeView(value);
  if (route.name === 'resources' && !scoped.value) void router.push({ query: { ...route.query, view: view.value } });
}
function syncView() {
  if (active && route.name === 'resources' && !scoped.value) view.value = normalizeView(route.query.view);
}
watch(() => route.query.view, syncView);
let generation = 0,
  active = true,
  controller,
  request = null;
function capacityPercent({ percent, used, free }) {
  if (Number.isFinite(percent) && percent >= 0 && percent <= 100) return percent;
  if (![used, free].every(value => Number.isFinite(value) && value >= 0) || used + free === 0) return null;
  return Math.ceil(100 * used / (used + free));
}
const disks = computed(() => {
  const native = data.value?.native;
  const mounts = native?.disks?.filter(disk => !disk.volatile) || [];
  const rows = mounts.length ? mounts : native?.rootDisk ? [native.rootDisk] : data.value?.disks?.disks || [];
  return rows.map(disk => ({ ...disk, usagePercent: capacityPercent(disk) }))
    .sort((a, b) => Number(b.mountpoint === '/') - Number(a.mountpoint === '/'));
});
function storageStateLabel(state) { return ({ pending: '分析中', failed: '采集失败', unsupported: '不支持', partial: '部分统计', unknown: '未知' })[state] || '未知'; }
function spaceChange(value) {
  if (!Number.isFinite(value)) return tUi('未测量');
  return value === 0 ? tUi('无变化') : tUi(value > 0 ? '增加 {0}' : '减少 {0}', [bytes(Math.abs(value))]);
}
const storageMetrics = computed(() => [
  {key:'volumes',label:'Docker 数据卷',note:'持久数据，禁止自动清理'},
  {key:'buildCache',label:'构建缓存',note:'Engine 范围统计，清理前须审阅'},
  {key:'images',label:'镜像',note:'包含共享层，不等于可释放空间'},
  {key:'containers',label:'容器可写层',note:'包括已停止容器，不能自动清空'},
].map(metric => {
  const section=data.value?.usage?.value?.[metric.key];
  const status=data.value?.usage?.status;
  let state=status === 'pending' || analyzing.value && !section ? 'pending' : status === 'failed' || status === 'unavailable' ? 'failed' : section?.state || (Number.isFinite(section?.total) ? 'ready' : 'unknown');
  if (metric.key === 'containers' && data.value?.containerState === 'ready') return {...metric, state:'ready', bytes:data.value.containers.reduce((n,c)=>n+c.writableBytes,0)};
  return {...metric,state,bytes:section?.total,knownBytes:section?.knownBytes};
}));
const largestWritable = computed(() => (data.value?.containers || []).filter(row => row.writableBytes > 0).sort((a,b) => b.writableBytes - a.writableBytes).slice(0, 10));
const storageLogs = computed(() => data.value?.engineId && data.value?.native?.docker?.engineId === data.value.engineId ? (data.value.native.docker.logs || []).map(log => ({...log,name:data.value.containers.find(c=>c.containerId===log.containerId)?.name})) : []);
const recommendations = computed(() => (data.value?.recommendations || []).slice(0, 200));
const paths = computed(() =>
  (data.value?.paths || []).filter(
    (row) => !scoped.value || row.associations.some((owner) => props.serviceId ? props.containerIds.includes(owner.containerId) : owner.projectName === props.projectName)
  )
);
const ownerLink = (owner) => ({
  path: '/services',
  query: {
    hostId: hosts.activeHostId,
    service: owner.service,
    containerId: owner.containerId,
    from: 'resources',
    q: owner.projectName || owner.name,
  },
});
async function load(preserveError = false) {
  if (!active || loading.value) return;
  const epoch = ++generation;
  controller?.abort();
  controller = new AbortController();
  loading.value = true;
  if (preserveError !== true) error.value = '';
  try {
    const result = await api.getStorageOverview(hosts.activeHostId || 'local', controller.signal);
    if (epoch === generation && active) {
      data.value = result;
      void analyze(result, epoch);
      const records = await api.getStorageCleanupHistory(controller.signal, result.hostId);
      if (epoch === generation && active) history.value = records.operations.filter((x) => x.hostId === result.hostId);
    }
  } catch (e) {
    if (epoch === generation && e.name !== 'AbortError') error.value = e.message;
  } finally {
    if (epoch === generation) loading.value = false;
  }
}
async function analyze(snapshot, epoch) {
  analyzing.value = true;
  analysisError.value = '';
  try {
    const result = await api.getStorageAnalysis(snapshot.hostId, controller.signal);
    if (epoch !== generation || !active) return;
    if (result.revision !== snapshot.revision || result.hostId !== snapshot.hostId) throw Error('存储采样节点已变化');
    const logPolicies = result.logPolicies?.status === 'failed' ? result.logPolicies
      : snapshot.engineId && result.logPolicies?.engineId === snapshot.engineId ? result.logPolicies
      : { status: 'failed', complete: false, reason: result.logPolicies ? 'snapshot_mismatch' : 'unavailable', rows: [] };
    data.value = {
      ...data.value,
      usage: result.usage,
      sources: [...(data.value.sources || []).filter(s=>!['docker-usage','directories','container-logging'].includes(s.kind)), ...(result.sources || []).map(source => source.kind === 'container-logging' ? { ...source, status: logPolicies.status, complete: logPolicies.complete } : source)],
      logPolicies,
      native: {
        ...result.native,
        disks: result.native?.disks?.length ? result.native.disks : snapshot.native?.disks,
        rootDisk: result.native?.rootDisk ?? snapshot.native?.rootDisk,
      },
      containers: result.containers || data.value.containers,
      containerState: result.containerState,
      paths: data.value.paths.map(row => {
        const measurement = row.type === 'volume' ? result.volumes?.find(v=>v.name===row.name) : snapshot.engineId && result.native?.docker?.engineId === snapshot.engineId ? result.native.docker.bindMounts?.find(m=>m.path===row.path) : null;
        return {...row,bytes:measurement?.bytes ?? null,measurementState:measurement?.state || (Number.isFinite(measurement?.bytes)?'ready':'unknown'),collectedAt:measurement?.collectedAt || result.collectedAt};
      }),
    };
  } catch (e) {
    if (epoch === generation && e.name !== 'AbortError')
      { analysisError.value = '详细存储分析未完成，资源归属清单仍可使用；请重新扫描。'; if (data.value) data.value = { ...data.value, usage: { status: 'failed' }, containerState: 'failed' }; }
  } finally {
    if (epoch === generation) analyzing.value = false;
  }
}
async function preview() {
  if (scoped.value || busy.value || loading.value) return;
  const epoch = generation;
  busy.value = true;
  error.value = '';
  try {
    const targets = recommendations.value
      .filter((r) => selected.value.includes(r.kind + ':' + r.id))
      .map(({ kind, id, identity }) => ({ kind, id, identity }));
    const value = await api.previewStorageCleanup({
      hostId: data.value.hostId,
      revision: data.value.revision,
      scanVersion: data.value.scanVersion,
      scannedAt: data.value.scannedAt,
      targets,
    });
    if (epoch === generation && active) {
      plan.value = value;
      volumeConfirmation.value = '';
      request = {
        requestId: crypto.randomUUID(),
        planId: value.id,
        fingerprint: value.fingerprint,
        confirm: 'CLEAN_SELECTED_RESOURCES',
      };
    }
  } catch (e) {
    if (epoch === generation) error.value = e.message;
  } finally {
    if (epoch === generation) busy.value = false;
  }
}
async function execute() {
  if (!request || busy.value || scoped.value) return;
  const epoch = generation;
  const execution = activeExecution = {};
  busy.value = true;
  error.value = '';
  executionProgress.value = {completed:0, total:plan.value?.targets.length || 0};
  let polling = false;
  const timer = progressTimer = setInterval(async () => {
    if (polling || epoch !== generation || !active) return;
    polling = true;
    try {
      const records = await api.getStorageCleanupHistory(controller.signal, data.value.hostId);
      if (epoch !== generation || !active) return;
      const run = records.operations.find(item=>item.requestId === request?.requestId);
      if (run?.progress) executionProgress.value = run.progress;
    } catch { /* Keep the submitted operation pending; never retry execution. */ }
    finally { polling = false; }
  }, 1500);
  try {
    const result = await api.executeStorageCleanup({ ...request, volumeConfirmation: volumeConfirmation.value });
    if (epoch === generation && active) {
      plan.value = null;
      request = null;
      selected.value = [];
      setView('history');
      if (result.status !== 'succeeded') error.value = result.error || '清理结果需要核对';
      await load(true);
      if (activeExecution === execution) window.dispatchEvent(new CustomEvent('composeops:storage-changed'));
    }
  } catch (e) {
    if (epoch === generation) {
      plan.value = null;
      error.value = '请求结果未确认，请先查询清理历史，不要重复提交。';
      setView('history');
      await load(true);
    }
  } finally {
    clearInterval(timer);
    if (activeExecution === execution) { activeExecution = null; executionProgress.value = null; busy.value = false; }
  }
}
async function reconcile() {
  if (busy.value || !reconcileRun.value || reconcileReason.value.trim().length < 8) return;
  const epoch = generation;
  busy.value = true;
  error.value = '';
  try {
    await api.reconcileStorageCleanup({
      requestId: reconcileRun.value.requestId,
      confirmation: 'REVIEWED_NO_REPLAY',
      reason: reconcileReason.value,
    });
    if (epoch === generation) {
      reconcileRun.value = null;
      busy.value = false;
      await load();
    }
  } catch (e) {
    if (epoch === generation) error.value = e.message;
  } finally {
    if (epoch === generation) busy.value = false;
  }
}
function diagnose() {
  openAgent({
    hostId: hosts.activeHostId || 'local',
    serviceId: props.serviceId || '',
    resource: 'storage',
    page: '存储管理',
    summary: '分析当前节点存储容量、资源归属与清理建议。先只读分析，不自动删除数据。',
  });
}
let progressTimer = null, activeExecution = null;
function invalidate(clear = false) {
  clearInterval(progressTimer);
  progressTimer = null;
  activeExecution = null;
  generation++;
  executionProgress.value = null;
  analyzing.value = false;
  analysisError.value = '';
  controller?.abort();
  loading.value = false;
  busy.value = false;
  plan.value = null;
  request = null;
  selected.value = [];
  reconcileRun.value = null;
  reconcileReason.value = '';
  volumeConfirmation.value = '';
  if (clear) {
    data.value = null;
    history.value = [];
    error.value = '';
  }
}
watch(
  () => hosts.activeHostId,
  () => {
    invalidate(true);
    if (active) void load();
  }
);
const off = onAuthEpochChange(() => invalidate(true));
watch(
  () => route.query.serviceId,
  () => {
    selected.value = [];
  }
);
onMounted(load);
onActivated(() => {
  active = true;
  syncView();
  if (!data.value) void load();
});
onDeactivated(() => {
  active = false;
  invalidate(true);
});
onBeforeUnmount(() => {
  active = false;
  invalidate();
  off();
});
</script>
<style scoped>
.storage-provenance { margin-block: 12px; font-size: 12px; color: var(--text-muted); }
.storage-provenance summary { cursor: pointer; padding-block: 8px; }
.storage-source-row { display: flex; flex-wrap: wrap; gap: 6px 16px; padding: 8px 0; border-bottom: 1px solid var(--line-subtle); }
.storage-source-row small { width: 100%; }
.storage-center {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 18px;
}
.storage-capacity {
  display: grid;
  gap: 12px;
}
.capacity-row {
  display: grid;
  grid-template-columns: minmax(100px, 1fr) minmax(120px, 2fr) minmax(240px, 2fr);
  gap: 16px;
  align-items: center;
}
.capacity-row > div:first-child {
  display: flex;
  flex-direction: column;
}
.capacity-row span,
.capacity-row p {
  font-size: 12px;
  color: var(--text-soft);
}
.capacity-track {
  height: 8px;
  background: var(--panel-raised);
  border-radius: 4px;
  overflow: hidden;
}
.capacity-track span {
  display: block;
  height: 100%;
  background: var(--color-status-ok);
}
.storage-totals {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 18px;
  padding-block: 12px;
  border-block: 1px solid var(--line-subtle);
}
.storage-totals > div {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.storage-totals strong {
  font-size: 22px;
}
.storage-totals span,
.storage-totals small {
  font-size: 12px;
  color: var(--text-soft);
}
.storage-list {
  display: flex;
  flex-direction: column;
}
.storage-item {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 15px 0;
  border-bottom: 1px solid var(--line-subtle);
  font-size: 13px;
}
.storage-item p,
.storage-item small {
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-soft);
  margin-top: 4px;
}
.storage-item input {
  margin-top: 4px;
}
.storage-item > span {
  white-space: nowrap;
}
.storage-item strong {
  font-weight: 500;
}
@media (max-width: 800px) {
  .capacity-row {
    grid-template-columns: 1fr;
  }
  .storage-totals {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .storage-center {
    padding: 12px;
  }
  .tabs-segment {
    overflow-x: auto;
    max-width: 100%;
  }
}
</style>

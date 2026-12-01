<template>
  <section class="storage-center" :data-host-id="hosts.activeHostId || 'local'" data-resource-type="storage">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-sm text-muted">
        {{ tUi('资源清单先显示，容量分析随后更新；每次清理前重新核对目标。') }}
      </p>
      <div class="flex gap-2">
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
    <p v-if="analysisError" class="notice" role="alert">{{ tUi(analysisError) }}</p>
    <template v-if="data">
      <p v-if="scoped" class="notice">
        {{ tUi('仅显示与当前服务或项目有明确关联的挂载。清理操作请进入存储管理中心审阅。') }}
        <router-link class="text-link" :to="{ path: '/resources', query: { tab: 'overview' } }">{{
          tUi('打开存储管理')
        }}</router-link>
      </p>
      <template v-if="!scoped">
        <div class="storage-capacity">
          <article v-for="disk in disks" :key="disk.mountpoint" class="capacity-row">
            <div>
              <strong>{{ disk.mountpoint }}</strong
              ><span>{{ disk.fsType || disk.fstype || disk.source }}</span>
            </div>
            <div class="capacity-track">
              <span
                :style="{ width: Math.min(100, disk.total ? (disk.used / disk.total) * 100 : disk.percent || 0) + '%' }"
              ></span>
            </div>
            <p>{{ tUi('已用 {0} · 可用 {1} · 总计 {2}', [bytes(disk.used), bytes(disk.free), bytes(disk.total)]) }}</p>
          </article>
          <p v-if="!disks.length" class="notice">{{ tUi('主机容量尚未接入；不以面板容器的根盘代替宿主磁盘。') }}</p>
        </div>
        <div class="storage-totals">
          <div><span>{{ tUi('Docker 数据卷') }}</span><strong>{{ bytes(data.usage?.value?.volumes?.total) }}</strong><small>{{ tUi('持久数据，禁止自动清理') }}</small></div>
          <div><span>{{ tUi('构建缓存') }}</span><strong>{{ bytes(data.usage?.value?.buildCache?.total) }}</strong><router-link to="/settings?tab=maintenance" class="text-link">{{ tUi('审阅缓存清理') }}</router-link></div>
          <div>
            <span>{{ tUi('镜像') }}</span
            ><strong>{{ bytes(data.images.reduce((n, r) => n + (r.size || 0), 0)) }}</strong
            ><small>{{ tUi('包含共享层，不等于可释放空间') }}</small>
          </div>
          <div>
            <span>{{ tUi('容器可写层') }}</span
            ><strong>{{
              bytes(
                data.containers.length && data.containers.every((r) => Number.isFinite(r.writableBytes))
                  ? data.containers.reduce((n, r) => n + r.writableBytes, 0)
                  : null
              )
            }}</strong
            ><small>{{ tUi('包括已停止容器，不能自动清空') }}</small>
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
        <button v-for="item in views" :key="item.key" :class="{ active: view === item.key }" @click="view = item.key">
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
            <span>{{ bytes(row.estimatedBytes) }}</span>
          </article>
        </div>
        <p v-if="(data.recommendations || []).length > 200" class="notice">
          {{ tUi('显示前 200 项；请分批审阅，每次最多选择 100 项。') }}
        </p>
        <p v-if="!recommendations.length" class="empty-state">{{ tUi('没有符合当前筛选的清理建议。') }}</p>
      </div>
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
          <span>{{ bytes(row.bytes) }}</span>
        </article>
        <p v-if="!paths.length" class="notice">{{ tUi('没有可见的服务挂载。') }}</p>
      </div>
      <div v-else-if="view === 'directories'" class="storage-list">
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
                  succeeded: '清理已验证',
                  failed: '清理未完成',
                  unverified: '待验证',
                  outcome_unknown: '结果待核对',
                  reconciled_unknown: '已人工核对',
                }[run.status] || run.status
              )
            }}</strong>
            <p>{{ formatDate(run.startedAt, { dateStyle: 'short', timeStyle: 'medium' }) }} · {{ run.requestId }}</p>
            <p>
              {{ tUi('已移除 {0} / {1} 项', [run.results.length, run.targets.length]) }} ·
              {{ tUi('主机根盘可用空间变化 {0}', [bytes(run.observedFreedBytes)]) }}
            </p>
            <p v-if="run.measurementNote">{{ tUi(run.measurementNote) }}</p>
            <p v-if="run.error">{{ tUi(run.error) }}</p>
            <button
              v-if="['outcome_unknown', 'unverified'].includes(run.status)"
              class="text-link"
              @click="reconcileRun = run"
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
      <ul class="space-y-2 text-xs max-h-48 overflow-auto">
        <li v-for="target in plan?.targets || []" :key="target.id" class="break-all">
          {{ target.name }} · {{ bytes(target.estimatedBytes) }} · {{ tUi(target.risk.reason) }}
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
      @cancel="reconcileRun = null"
      @confirm="reconcile"
    >
      <label class="form-grid-label"
        ><span>{{ tUi('核对说明（至少 8 个字符）') }}</span
        ><input v-model="reconcileReason" class="input"
      /></label>
    </ConfirmDialog>
  </section>
</template>
<script setup>
import { computed, onMounted, onBeforeUnmount, onActivated, onDeactivated, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api/client.js';
import { useHostsStore } from '../../stores/hosts.js';
import { onAuthEpochChange } from '../../lib/auth-context.js';
import { useAgentConsole } from '../../composables/useAgentConsole.js';
import { msg as tUi, formatDate, formatNumber } from '../../i18n/index.js';
import ConfirmDialog from '../common/ConfirmDialog.vue';
const props = defineProps({ serviceId: String, projectName: String, containerIds: { type: Array, default: () => [] } });
const scoped = computed(() => !!(props.serviceId || props.projectName));
const hosts = useHostsStore(),
  route = useRoute(),
  { openAgent } = useAgentConsole();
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
  view = ref(route.query.view === 'directories' ? 'directories' : 'recommendations'),
  reconcileRun = ref(null),
  reconcileReason = ref('');
const views = [
  { key: 'recommendations', label: '清理建议' },
  { key: 'associations', label: '服务与挂载' },
  { key: 'directories', label: '目录与大文件' },
  { key: 'history', label: '清理历史' },
];
let generation = 0,
  active = true,
  controller,
  request = null;
const bytes = (n) => {
  if (!Number.isFinite(n)) return '—';
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log(Math.max(1, Math.abs(n))) / Math.log(1024))));
  return formatNumber(n / 1024 ** unit, { maximumFractionDigits: 1 }) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit];
};
const disks = computed(() =>
  data.value?.disks?.disks?.length
    ? data.value.disks.disks
    : data.value?.native.rootDisk
      ? [data.value.native.rootDisk]
      : []
);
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
      const records = await api.getStorageCleanupHistory(controller.signal);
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
    if (epoch !== generation || !active || result.revision !== snapshot.revision) return;
    data.value = {
      ...data.value,
      usage: result.usage,
      native: result.native,
      containers: result.containers || data.value.containers,
      paths: data.value.paths.map(row => ({ ...row, bytes: row.type === 'volume' ? result.volumes?.find(v => v.name === row.name)?.bytes ?? row.bytes : row.bytes })),
    };
  } catch (e) {
    if (epoch === generation && e.name !== 'AbortError')
      analysisError.value = '详细存储分析未完成，资源归属清单仍可使用；请重新扫描。';
  } finally {
    if (epoch === generation) analyzing.value = false;
  }
}
async function preview() {
  if (scoped.value) return;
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
  busy.value = true;
  error.value = '';
  try {
    const result = await api.executeStorageCleanup({ ...request, volumeConfirmation: volumeConfirmation.value });
    if (epoch === generation && active) {
      plan.value = null;
      request = null;
      selected.value = [];
      view.value = 'history';
      if (result.status !== 'succeeded') error.value = result.error || '清理结果需要核对';
      await load(true);
      window.dispatchEvent(new CustomEvent('composeops:storage-changed'));
    }
  } catch (e) {
    if (epoch === generation) {
      plan.value = null;
      error.value = '请求结果未确认，请先查询清理历史，不要重复提交。';
      view.value = 'history';
      await load(true);
    }
  } finally {
    if (active) busy.value = false;
  }
}
async function reconcile() {
  if (!reconcileRun.value || reconcileReason.value.trim().length < 8) return;
  const epoch = generation;
  try {
    await api.reconcileStorageCleanup({
      requestId: reconcileRun.value.requestId,
      confirmation: 'REVIEWED_NO_REPLAY',
      reason: reconcileReason.value,
    });
    if (epoch === generation) {
      reconcileRun.value = null;
      await load();
    }
  } catch (e) {
    if (epoch === generation) error.value = e.message;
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
function invalidate(clear = false) {
  generation++;
  analyzing.value = false;
  analysisError.value = '';
  controller?.abort();
  loading.value = false;
  busy.value = false;
  plan.value = null;
  request = null;
  selected.value = [];
  reconcileRun.value = null;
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
  if (!data.value) void load();
});
onDeactivated(() => {
  active = false;
  invalidate();
});
onBeforeUnmount(() => {
  active = false;
  invalidate();
  off();
});
</script>
<style scoped>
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

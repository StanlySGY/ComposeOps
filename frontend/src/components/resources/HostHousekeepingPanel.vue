<template>
  <section class="host-housekeeping" :aria-label="tUi('宿主缓存与系统清理')">
    <div class="housekeeping-heading">
      <div>
        <h3>{{ tUi('宿主缓存与系统清理') }}</h3>
        <p>{{ tUi('先核对用途和占用，再由管理员在目标宿主终端执行命令。执行后重新扫描，核对目标与剩余空间。') }}</p>
      </div>
      <span v-if="report?.collectedAt" class="text-xs text-muted">{{ formatDate(report.collectedAt, { timeStyle: 'medium' }) }}</span>
    </div>
    <p v-if="loading && !report" class="notice" role="status">{{ tUi('正在读取宿主缓存、日志和设备引用。') }}</p>
    <p v-else-if="!report || report.status === 'unavailable'" class="notice">{{ tUi('宿主清理盘点尚未接入或暂不可用，请更新宿主连接器后重新扫描。') }}</p>
    <template v-else>
      <div class="housekeeping-metrics">
        <article v-for="metric in metrics" :key="metric.id">
          <strong>{{ tUi(metric.label) }}</strong>
          <span>{{ metric.data?.status === 'ready' && Number.isFinite(metric.data.bytes) ? bytes(metric.data.bytes) : tUi(stateLabel(metric.data?.status)) }}</span>
          <small v-if="Number.isInteger(metric.data?.count)">{{ tUi('{0} 项', [metric.data.count]) }}</small>
          <small v-if="metric.data?.status === 'partial' && Number.isFinite(metric.data.knownBytes)">{{ tUi('已统计 {0}，其余容量未知', [bytes(metric.data.knownBytes)]) }}</small>
          <small v-if="metric.data?.hardlinkedBytes > 0">{{ tUi('其中 {0} 存在硬链接，不能直接计作可释放量', [bytes(metric.data.hardlinkedBytes)]) }}</small>
          <p>{{ tUi(metric.note) }}</p>
        </article>
      </div>
      <p class="notice">{{ tUi(report.measurementNote) }}</p>
      <details v-if="report.snap?.rows?.length" class="housekeeping-details">
        <summary>{{ tUi('查看已禁用的 Snap 修订') }} · {{ report.snap.rows.length }}</summary>
        <p v-for="row in report.snap.rows" :key="row.name + ':' + row.revision">{{ row.name }} · {{ row.revision }} · {{ bytes(row.allocatedBytes) }}</p>
      </details>
      <div v-if="report.deletedLoops?.rows?.length" class="housekeeping-retained" role="status">
        <strong>{{ tUi('文件已删除，设备仍在引用') }}</strong>
        <p>{{ tUi('这些 loop 设备仍引用已删除的文件，空间可能尚未回收。请核对相关应用的使用情况；设备容量不等于可释放空间。') }}</p>
        <p v-for="row in report.deletedLoops.rows" :key="row.device" class="break-all">{{ row.device }} → {{ row.backingFile }}</p>
      </div>
      <p v-if="report.deletedLoops?.complete !== true" class="notice">{{ tUi('删除文件的设备引用仅完成部分检查，不能据此判断空间已全部回收。') }}</p>
      <p class="text-xs text-muted">{{ tUi('设备检查仅覆盖 loop 引用；其他进程打开的已删除文件和无权限读取的共享缓存尚未覆盖。') }}</p>
      <details v-for="command in report.commands || []" :key="command.id" class="housekeeping-command">
        <summary>{{ tUi(command.title) }} <small>{{ tUi('需要管理员权限') }}</small></summary>
        <p>{{ tUi(command.consequence) }}</p>
        <p class="text-xs text-muted">{{ tUi('在当前节点的 Bash 终端执行，密码只在终端输入。复制命令不会执行清理。') }}</p>
        <pre tabindex="0" :aria-label="tUi('{0}命令', [tUi(command.title)])"><code>{{ command.script }}</code></pre>
        <button class="btn-secondary" :disabled="!!copying" @click="copy(command)">{{ tUi(copied === command.id ? '已复制' : '复制命令') }}</button>
      </details>
      <p v-if="copyError" class="alert-error" role="alert">{{ tUi(copyError) }}</p>
      <p class="text-xs text-muted">{{ tUi(report.protectedNote) }}</p>
    </template>
  </section>
</template>

<script setup>
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { msg as tUi, formatDate, formatBytes as bytes } from '../../i18n/index.js';
import { copyText } from '../../lib/clipboard.js';
const props = defineProps({ report: { type: Object, default: null }, loading: Boolean });
const copied = ref(''), copying = ref(''), copyError = ref('');
let generation = 0;
const metrics = computed(() => [
  { id: 'snap', label: '旧 Snap 修订', data: props.report?.snap, note: '仅统计已禁用修订，当前版本保留。' },
  { id: 'snap-cache', label: 'Snap 共享缓存', data: props.report?.snapCache, note: '可能与在用修订共享文件块；只读盘点，不提供删除命令。' },
  { id: 'apt', label: 'APT 安装包缓存', data: props.report?.apt, note: '仅统计顶层 .deb 下载包，不包含 partial 下载目录或已安装软件。' },
  { id: 'journal', label: 'journal 日志', data: props.report?.journal, note: '包含近期与活动日志，不能将全部占用当作可清理量。' },
]);
function stateLabel(state) { return ({ partial: '部分统计', unsupported: '未安装或未接入', permission_denied: '权限不足', timeout: '采集超时', unavailable: '暂不可用' })[state] || '未知'; }
function reset() { generation++; copied.value = ''; copying.value = ''; copyError.value = ''; }
watch(() => props.report, reset);
onBeforeUnmount(reset);
async function copy(command) {
  const epoch = generation;
  copied.value = ''; copying.value = command.id; copyError.value = '';
  try {
    await copyText(command.script);
    if (epoch === generation) copied.value = command.id;
  } catch {
    if (epoch === generation) copyError.value = '浏览器未允许复制，请选中上方命令手动复制。';
  } finally { if (epoch === generation) copying.value = ''; }
}
</script>

<style scoped>
.host-housekeeping { display: grid; gap: 12px; padding-block: 16px; border-top: 1px solid var(--line-subtle); min-width: 0; }
.housekeeping-heading { display: flex; flex-wrap: wrap; align-items: start; justify-content: space-between; gap: 10px; }
h3 { font-size: 14px; font-weight: 600; }
p, small { color: var(--text-muted); font-size: 12px; line-height: 1.7; }
.housekeeping-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.housekeeping-metrics article { display: flex; flex-direction: column; gap: 6px; padding: 12px; border: 1px solid var(--line-subtle); border-radius: 8px; }
.housekeeping-metrics strong { font-size: 12px; }
.housekeeping-metrics span { font-size: 18px; }
summary { cursor: pointer; font-size: 13px; padding-block: 8px; }
summary small { margin-inline-start: 8px; }
.housekeeping-command, .housekeeping-details, .housekeeping-retained { border: 1px solid var(--line-subtle); border-radius: 8px; padding: 10px 12px; min-width: 0; }
.housekeeping-retained strong { color: var(--accent); font-size: 13px; }
pre { max-height: 280px; overflow: auto; white-space: pre; background: var(--bg-base); padding: 12px; margin-block: 10px; font-size: 12px; border-radius: 6px; }
@media (max-width: 1100px) { .housekeeping-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 640px) { .housekeeping-metrics { grid-template-columns: minmax(0, 1fr); } }
</style>

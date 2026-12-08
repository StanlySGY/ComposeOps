<template>
  <section class="log-policies" :aria-label="tUi('日志增长风险')">
    <div class="policy-heading">
      <div>
        <h3>{{ tUi('容器日志增长风险') }}</h3>
        <p>{{ tUi('检查现有容器的日志驱动与轮转配置，包含已停止容器。配置不代表实际占用或可释放空间。') }}</p>
      </div>
      <span v-if="report?.collectedAt" class="text-xs text-muted">{{ formatDate(report.collectedAt, { timeStyle: 'medium' }) }}</span>
    </div>
    <p v-if="loading && !report" class="notice" role="status">{{ tUi('正在检查容器日志配置…') }}</p>
    <p v-else-if="!usable" class="notice" role="status">{{ tUi(reasonLabel(report?.reason)) }}</p>
    <template v-else>
      <div class="policy-counts">
        <div v-for="item in states" :key="item.key" :data-log-state="item.key">
          <strong>{{ counts[item.key] }}</strong><span>{{ tUi(item.label) }}</span>
        </div>
      </div>
      <p class="text-xs text-muted">{{ tUi('已读取配置 {0} / {1} 个容器；未纳入 {2} 个。', [report.inspectedCount, report.listedCount, report.omittedCount]) }}</p>
      <p v-if="!report.complete" class="notice" role="status">{{ tUi('本次检查不完整，未覆盖和检查失败的容器仍需核对。') }}</p>
      <label class="policy-filter">{{ tUi('筛选日志策略') }}
        <select v-model="filter" class="input">
          <option value="all">{{ tUi('全部状态') }}</option>
          <option v-for="item in states" :key="item.key" :value="item.key">{{ tUi(item.label) }}</option>
        </select>
      </label>
      <div class="policy-list">
        <article v-for="row in rows" :key="row.containerId" class="policy-row" :data-log-state="row.state">
          <div class="min-w-0">
            <strong class="break-all">{{ row.name || row.containerId.slice(0, 12) }}</strong>
            <p class="break-all">{{ row.projectName }}<span v-if="row.service"> / {{ row.service }}</span> · {{ row.driver }} · {{ row.containerState }}</p>
            <p v-if="row.state === 'rotating'">{{ tUi('轮转阈值 {0} · 保留 {1} 个文件', [row.maxSize, row.maxFiles]) }}<span v-if="row.sizeDefault || row.filesDefault"> · {{ tUi('含驱动默认值') }}</span></p>
            <p v-else>{{ tUi(reasonLabel(row.reason)) }}</p>
          </div>
          <span class="policy-state" :class="{ warning: row.state === 'unbounded' || row.state === 'unknown' }">{{ tUi(stateLabel(row.state)) }}</span>
        </article>
      </div>
      <p v-if="!report.listedCount" class="notice">{{ tUi('本次清单没有容器。') }}</p>
      <p v-else-if="!rows.length" class="notice">{{ tUi('当前筛选没有匹配项，其他状态或未覆盖部分仍需核对。') }}</p>
    </template>
    <details class="policy-guide" :open="counts.unbounded > 0">
      <summary>{{ tUi('如何限制日志增长') }}</summary>
      <p>{{ tUi('将以下片段合并到目标 Compose 服务的 logging 配置，按业务需要调整阈值与文件数。已有 logging 配置需先核对兼容性。') }}</p>
      <pre tabindex="0" :aria-label="tUi('日志轮转配置示例')"><code>{{ example }}</code></pre>
      <button class="btn-secondary" :disabled="copying" @click="copy">{{ tUi(copied ? '已复制' : '复制配置示例') }}</button>
      <p v-if="copyError" role="alert">{{ tUi('复制失败，请选中配置手动复制。') }}</p>
      <p>{{ tUi('保存后需在计划维护时重建对应容器，单纯重启或修改 Docker 默认配置不会更新已有容器。重建后重新扫描确认。') }}</p>
      <p>{{ tUi('轮转可能移除较早日志，先保存需要留存的证据。不要直接删除或截断 Docker 管理的日志文件。外部日志驱动还需检查接收端保留策略与本地缓存。') }}</p>
    </details>
  </section>
</template>

<script setup>
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { msg as tUi, formatDate } from '../../i18n/index.js';
import { copyText } from '../../lib/clipboard.js';
const props = defineProps({ report: { type: Object, default: null }, loading: Boolean });
const filter = ref('all'), copied = ref(false), copying = ref(false), copyError = ref(false);
const states = [
  { key: 'unbounded', label: '未设轮转上限' }, { key: 'rotating', label: '已设置轮转' },
  { key: 'external', label: '外部日志策略' }, { key: 'disabled', label: '日志已禁用' }, { key: 'unknown', label: '待核对' },
];
const usable = computed(() => ['ready', 'partial'].includes(props.report?.status));
const counts = computed(() => Object.fromEntries(states.map(item => [item.key, usable.value ? (props.report.rows || []).filter(row => row.state === item.key).length : 0])));
const rows = computed(() => usable.value ? (props.report.rows || []).filter(row => filter.value === 'all' || row.state === filter.value) : []);
const stateLabel = state => states.find(item => item.key === state)?.label || '待核对';
function reasonLabel(reason) {
  return ({
    rotation_missing: '未设置日志文件大小上限，日志可能持续增长。',
    separate_retention: '保留策略由日志驱动、接收端及本地缓存决定，尚未验证。',
    logging_disabled: '容器标准输出日志未由 Docker 保存。',
    missing_config: '日志配置缺失，无法判断。', invalid_config: '日志参数无法确认，需核对实际配置。',
    scan_limit: '达到扫描时限，配置未知。', container_gone: '容器已移除，请重新扫描。',
    inspect_failed: '容器配置读取失败，请检查权限与节点连接。', identity_mismatch: '容器身份不一致，请重新扫描。',
    inventory_unavailable: '容器清单或引擎信息读取失败，请重新扫描。', invalid_inventory: '容器清单不完整或身份无效，请重新扫描。',
    engine_changed: '扫描期间 Docker Engine 已变化，请重新扫描。', engine_unverified: '无法复核 Docker Engine 身份，请重新扫描。',
    snapshot_mismatch: '日志配置与当前 Docker Engine 身份不一致，请重新扫描。',
  })[reason] || '日志配置检查暂不可用，请重新扫描。';
}
const example = 'logging:\n  driver: json-file\n  options:\n    max-size: "10m"\n    max-file: "3"\n';
let generation = 0;
function reset() { generation++; filter.value = 'all'; copied.value = false; copying.value = false; copyError.value = false; }
watch(() => props.report, reset);
onBeforeUnmount(reset);
async function copy() {
  const epoch = generation;
  copying.value = true; copied.value = false; copyError.value = false;
  try { await copyText(example); if (epoch === generation) copied.value = true; }
  catch { if (epoch === generation) copyError.value = true; }
  finally { if (epoch === generation) copying.value = false; }
}
</script>

<style scoped>
.log-policies { display: grid; gap: 14px; min-width: 0; }
.policy-heading { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; }
h3 { font-size: 14px; font-weight: 600; }
p { font-size: 12px; line-height: 1.7; color: var(--text-muted); }
.policy-counts { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; }
.policy-counts > div { display: grid; gap: 6px; padding: 12px; border: 1px solid var(--line-subtle); border-radius: 8px; }
.policy-counts strong { font-size: 22px; }
.policy-counts span, .policy-filter { font-size: 12px; color: var(--text-muted); }
.policy-filter { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.policy-filter select { width: auto; }
.policy-row { display: flex; justify-content: space-between; gap: 16px; padding-block: 14px; border-bottom: 1px solid var(--line-subtle); font-size: 13px; }
.policy-state { flex-shrink: 0; font-size: 12px; }
.warning { color: var(--accent); }
.policy-guide { min-width: 0; padding: 12px; border: 1px solid var(--line-subtle); border-radius: 8px; }
summary { cursor: pointer; font-size: 13px; padding-block: 4px; }
pre { max-width: 100%; overflow: auto; background: var(--bg-base); padding: 12px; margin-block: 10px; font-size: 12px; border-radius: 6px; }
@media (max-width: 700px) { .policy-counts { grid-template-columns: repeat(2, minmax(0, 1fr)); } .policy-row { flex-direction: column; gap: 6px; } }
</style>

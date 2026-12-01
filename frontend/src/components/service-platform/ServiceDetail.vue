<template>
  <section
    class="service-detail"
    aria-label="服务详情"
    :data-unified-service-id="service.id"
    :data-runtime="service.runtime"
    :data-host-id="service.hostId"
  >
    <header class="detail-heading">
      <div>
        <p class="eyebrow">{{ runtimeLabels[service.runtime] }} · {{ categoryLabels[service.category] || '服务' }}</p>
        <h2>{{ service.displayName || service.name }}</h2>
        <p>
          <span :class="['state', stateTone(service.status)]">{{ statusLabels[service.status] }}</span
          ><span v-if="service.pid"> · PID {{ service.pid }}</span>
        </p>
      </div>
      <button class="icon-btn" aria-label="关闭服务详情" @click="$emit('close')">×</button>
    </header>
    <p class="management-note">{{ service.metadata.managementReason }}</p>
    <div class="detail-actions">
      <button
        v-for="action in actions"
        :key="action.key"
        class="btn-secondary btn-sm"
        :disabled="busy || uncertain"
        @click="ask(action.key)"
      >
        {{ action.label }}</button
      ><button class="btn-primary btn-sm" @click="diagnose">AI 诊断</button
      ><button v-if="canEnroll" class="btn-secondary btn-sm" :disabled="busy" @click="ask('enroll')">纳入管理</button
      ><button
        v-if="service.capabilities.register && service.runtime === 'process'"
        class="btn-secondary btn-sm"
        @click="$emit('register', service)"
      >
        登记启动定义
      </button>
    </div>
    <p v-if="error" class="alert-error" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <p v-if="uncertain" class="alert-error">
      请求结果待核对，已锁定重复提交。<button class="text-link" @click="refreshOperations">查询原请求</button
      ><button class="text-link" @click="reconcileOpen = true">人工核对</button>
    </p>
    <div v-if="reconcileOpen" class="detail-body">
      <p>核对原服务状态后填写说明。关闭未知回执不会重放操作，也不会将它记为成功。</p>
      <label class="field-label"
        >核对结果<input v-model="reconcileReason" class="input" placeholder="至少 8 个字符" /></label
      ><label class="field-label"
        >确认文本<input v-model="reconcileConfirmation" class="input" placeholder="输入：已人工核对，不重放" /></label
      ><button class="btn-secondary" :disabled="busy" @click="reconcile">保存人工核对</button>
    </div>
    <nav class="detail-tabs" role="tablist" aria-label="服务详情标签" @keydown="moveTab">
      <button
        v-for="t in tabs"
        :id="`service-tab-${t.key}`"
        :key="t.key"
        role="tab"
        :aria-selected="tab === t.key"
        :tabindex="tab === t.key ? 0 : -1"
        aria-controls="service-detail-panel"
        :class="{ active: tab === t.key }"
        @click="tab = t.key"
      >
        {{ t.label }}
      </button>
    </nav>
    <div
      id="service-detail-panel"
      class="detail-body"
      role="tabpanel"
      :aria-labelledby="`service-tab-${tab}`"
      tabindex="0"
    >
      <template v-if="tab === 'overview'"
        ><dl class="facts">
          <dt>运行时标识</dt>
          <dd>{{ service.runtimeId }}</dd>
          <dt>最近启动</dt>
          <dd>{{ service.startedAt ? formatTimestamp(service.startedAt) : '由运行时详情提供' }}</dd>
          <dt>归属</dt>
          <dd>
            {{
              service.projectName ||
              (service.runtime === 'docker'
                ? '独立容器'
                : service.metadata.scope === 'user'
                  ? '用户服务'
                  : service.metadata.scope === 'system'
                    ? '系统服务'
                    : '待识别进程')
            }}
          </dd>
          <dt>健康</dt>
          <dd>
            {{
              { healthy: '健康', unhealthy: '异常', unknown: '未配置或未知' }[service.health.status] ||
              service.health.status
            }}
            · {{ service.health.description }}
          </dd>
          <dt>发现依据</dt>
          <dd>
            {{ sourceLabels[service.source] || service.source }} ·
            {{ service.confidence === 'unclassified' ? '归属待识别' : '已核对原生标识' }}
          </dd>
        </dl>
        <div class="resource-pair">
          <div>
            <span>CPU</span><strong>{{ cpu(service.resources.cpuPercent) }}</strong>
          </div>
          <div>
            <span>内存</span><strong>{{ bytes(service.resources.memoryBytes) }}</strong>
          </div>
        </div>
        <label class="field-label"
          >自定义分组<input v-model="group" class="input" maxlength="100" placeholder="例如：我的应用" /></label
        ><button class="btn-secondary btn-sm" :disabled="busy" @click="saveGroup">保存分组</button></template
      >
      <template v-if="tab === 'logs'"
        ><div class="log-toolbar">
          <input v-model="logSearch" class="input" placeholder="过滤当前日志" aria-label="过滤日志" /><label
            ><input v-model="follow" type="checkbox" />自动刷新</label
          ><button class="btn-secondary btn-sm" :disabled="!service.capabilities.logs || logLoading" @click="loadLogs">
            刷新
          </button>
        </div>
        <p v-if="!service.capabilities.logs" class="empty">
          此运行时没有可用日志来源。登记的服务可通过 journal 查看日志。
        </p>
        <pre v-else class="log-output" tabindex="0">{{ filteredLogs || (logLoading ? '读取中…' : '暂无日志') }}</pre>
        <small>有界日志快照，最多 128 KB；自动刷新不会执行服务操作。</small></template
      >
      <template v-if="tab === 'monitor'"
        ><div class="resource-pair">
          <div>
            <span>CPU</span><strong>{{ cpu(service.resources.cpuPercent) }}</strong>
          </div>
          <div>
            <span>内存</span><strong>{{ bytes(service.resources.memoryBytes) }}</strong>
          </div>
        </div>
        <ResourceTrend :values="cpuHistory" label="CPU 趋势" :format="cpu" /><ResourceTrend
          :values="memoryHistory"
          label="内存趋势"
          :format="bytes"
        />
        <div v-if="service.hostId === 'local' && healthPorts.length" class="health-config">
          <h3>业务健康检查</h3>
          <label class="field-label"
            >检查方式<select v-model="healthType" class="input">
              <option value="">使用运行时默认检查</option>
              <option value="tcp">TCP 连接</option>
              <option value="http">HTTP 成功响应</option>
            </select></label
          ><label v-if="healthType" class="field-label"
            >检查端口<select v-model.number="healthPort" class="input">
              <option v-for="port in healthPorts" :key="port" :value="port">本机端口 {{ port }}</option>
            </select></label
          ><label v-if="healthType === 'http'" class="field-label"
            >请求路径<input v-model="healthPath" class="input" placeholder="/health" /></label
          ><button class="btn-secondary btn-sm" :disabled="busy" @click="saveHealth">保存检查</button>
          <p>每 30 秒从宿主检查本机端口；不跟随重定向。检查失败会提示降级。</p>
        </div>
        <p class="management-note">CPU 按单核 100% 计量；未知指标显示“—”，不作零值处理。</p></template
      >
      <template v-if="tab === 'network'"
        ><table class="detail-table">
          <thead>
            <tr>
              <th>协议</th>
              <th>监听地址</th>
              <th>端口</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(p, i) in service.ports" :key="i">
              <td>{{ p.protocol }}</td>
              <td>{{ p.address || '运行时内部' }}</td>
              <td>{{ p.port }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="!service.ports.length" class="empty">未发现监听端口，或当前采集身份不可见。</p>
        <template v-if="service.metadata.network">
          <h3 class="network-heading">宿主网络快照</h3>
          <p class="empty" v-if="service.metadata.network.status === 'unavailable'">当前无法读取网络接口和路由。</p>
          <p class="network-note" v-else>用于 VPN 诊断；以下是宿主可见信息，不代表全部由此服务创建。</p>
          <dl class="facts">
            <template v-for="network in service.metadata.network.interfaces || []" :key="network.ifindex">
              <dt>{{ network.ifname }}</dt>
              <dd>
                {{ network.operstate === 'UP' ? '已启用' : network.operstate === 'DOWN' ? '已停用' : '状态待确认' }} ·
                {{ network.addr_info?.map((address) => address.local).join('、') || '未配置地址' }}
              </dd>
            </template>
          </dl>
          <ul class="dependency-list">
            <li v-for="(route, index) in service.metadata.network.routes || []" :key="index">
              {{ route.dst === 'default' ? '默认路由' : route.dst }} → {{ route.gateway || '直连'
              }}<span>接口 {{ route.dev || '未提供' }}</span>
            </li>
          </ul>
        </template></template
      >
      <ServiceConfiguration v-if="tab === 'config'" :service="service" @register="$emit('register', $event)" />
      <template v-if="tab === 'dependencies'"
        ><ul v-if="service.dependencies.length" class="dependency-list">
          <li v-for="(d, i) in service.dependencies" :key="i">
            <strong>{{ d.name }}</strong
            ><span
              >{{ d.type === 'declared' ? '明确声明' : '观察关联' }} ·
              {{ relationshipLabels[d.relationship] || d.relationship }}</span
            >
          </li>
        </ul>
        <p v-else class="empty">没有已确认的依赖；不会将名称相似或端口重合视为确定依赖。</p></template
      >
      <template v-if="tab === 'operations'"
        ><button class="btn-secondary btn-sm" @click="refreshOperations">刷新记录</button>
        <ol class="operation-list">
          <li v-for="o in operations" :key="o.requestId">
            <strong
              >{{ operationLabels[o.action] || o.action }} · {{ operationStatusLabels[o.status] || o.status }}</strong
            ><time>{{ formatTimestamp(o.startedAt) }}</time>
            <p>{{ o.error }}</p>
            <code>{{ o.requestId }}</code>
          </li>
        </ol>
        <p v-if="!operations.length" class="empty">暂无操作记录</p></template
      >
    </div>
    <ConfirmDialog
      :show="!!pending"
      :title="pending === 'enroll' ? '确认纳管服务' : `确认${actionLabel(pending)}`"
      :message="`对象：${reviewed?.displayName || service.name}（${runtimeLabels[reviewed?.runtime || service.runtime]}）。${pending === 'enroll' ? '纳管后允许经确认的生命周期操作。' : '此操作可能中断服务；将核对当前身份与执行后的状态。'}`"
      confirm-text="确认执行"
      :busy="busy"
      @cancel="pending = ''"
      @confirm="execute"
    />
  </section>
</template>
<script setup>
import { computed, ref, watch, onBeforeUnmount, onDeactivated, onActivated } from 'vue';
import { readReceipt, saveReceipt, finishReceipt, clearServiceReceipts } from '../../lib/service-operation-receipt.js';
import { onAuthEpochChange, getAuthEpoch } from '../../lib/auth-context.js';
import { servicePlatformApi } from '../../api/service-platform.js';
import {
  runtimeLabels,
  statusLabels,
  bytes,
  cpu,
  stateTone,
  operationLabels,
  operationStatusLabels,
  categoryLabels,
} from '../../lib/service-platform.js';
import { useAgentConsole } from '../../composables/useAgentConsole.js';
import ConfirmDialog from '../common/ConfirmDialog.vue';
import ServiceConfiguration from './ServiceConfiguration.vue';
import { formatTimestamp } from '../../lib/date-time.js';
import { sourceLabels, relationshipLabels } from '../../lib/service-configuration.js';
import ResourceTrend from './ResourceTrend.vue';
const props = defineProps({
    service: { type: Object, required: true },
    initialTab: { type: String, default: 'overview' },
  }),
  emit = defineEmits(['close', 'refresh', 'register']);
const tab = ref('overview'),
  pending = ref(''),
  busy = ref(false),
  error = ref(''),
  notice = ref(''),
  group = ref(props.service.group || ''),
  logs = ref(''),
  logSearch = ref(''),
  follow = ref(true),
  logLoading = ref(false),
  operations = ref([]),
  uncertain = ref(false);
const { openAgent } = useAgentConsole();
let timer = null,
  generation = 0,
  controller = null,
  receipt = null,
  active = true;
const reviewed = ref(null),
  reconcileOpen = ref(false),
  reconcileReason = ref(''),
  reconcileConfirmation = ref(''),
  healthType = ref(props.service.healthCheck?.type || ''),
  healthPort = ref(props.service.healthCheck?.port || props.service.ports[0]?.port || 0),
  healthPath = ref(props.service.healthCheck?.path || '/');
const healthPorts = computed(() => [
  ...new Set(props.service.ports.filter((p) => props.service.runtime !== 'docker' || p.published).map((p) => p.port)),
]);
const tabs = [
  { key: 'overview', label: '概览' },
  { key: 'logs', label: '日志' },
  { key: 'monitor', label: '监控' },
  { key: 'network', label: '网络' },
  { key: 'config', label: '配置' },
  { key: 'dependencies', label: '依赖' },
  { key: 'operations', label: '操作' },
];
const actionLabel = (key) => ({ start: '启动', stop: '停止', restart: '重启' })[key] || key;
const actions = computed(() =>
  ['start', 'stop', 'restart']
    .filter((k) => props.service.capabilities[k])
    .map((key) => ({ key, label: actionLabel(key) }))
);
const canEnroll = computed(
  () =>
    !props.service.managed &&
    !props.service.metadata.protected &&
    (props.service.runtime === 'systemd' ||
      (props.service.runtime === 'docker' && props.service.category === 'container'))
);
const memoryHistory = computed(() => (props.service.history || []).map((x) => x.memoryBytes));
const cpuHistory = computed(() => (props.service.history || []).map((x) => x.cpuPercent).filter(Number.isFinite));
const filteredLogs = computed(() =>
  logSearch.value
    ? logs.value
        .split('\n')
        .filter((x) => x.toLowerCase().includes(logSearch.value.toLowerCase()))
        .join('\n')
    : logs.value
);
function moveTab(event) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const index = tabs.findIndex((t) => t.key === tab.value);
  tab.value =
    tabs[
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
    ].key;
  event.currentTarget.querySelector(`#service-tab-${tab.value}`)?.focus();
}
function diagnose() {
  openAgent({
    page: '服务详情',
    serviceId: props.service.id,
    runtime: props.service.runtime,
    hostId: props.service.hostId,
    summary: `服务 ${props.service.displayName}，运行时 ${props.service.runtime}，状态 ${props.service.status}`,
    state: JSON.stringify({
      serviceId: props.service.id,
      runtime: props.service.runtime,
      status: props.service.status,
      capabilities: props.service.capabilities,
    }),
  });
}
function ask(action) {
  if (busy.value || uncertain.value) return;
  reviewed.value = JSON.parse(JSON.stringify(props.service));
  pending.value = action;
  error.value = '';
}
async function execute() {
  const target = reviewed.value,
    action = pending.value,
    epoch = generation,
    auth = getAuthEpoch();
  if (!target || busy.value || uncertain.value || !active) return;
  busy.value = true;
  error.value = '';
  try {
    if (action === 'enroll') {
      if (target.runtime === 'systemd') await servicePlatformApi.enroll(target.id, target.hostId);
      else
        await servicePlatformApi.preferences({ id: target.id, hostId: target.hostId, managed: true, confirmed: true });
    } else {
      receipt = {
        id: target.id,
        hostId: target.hostId,
        action,
        requestId: crypto.randomUUID(),
        expectedFingerprint: target.fingerprint,
        confirmed: true,
      };
      saveReceipt(target, receipt);
      const result = await servicePlatformApi.operate(receipt);
      if (epoch !== generation || auth !== getAuthEpoch()) return;
      uncertain.value = result.status === 'outcome_unknown';
      notice.value = result.verified
        ? '操作完成，运行状态验收通过'
        : `操作记录：${operationStatusLabels[result.status] || result.status}，请核对实际状态`;
      if (!uncertain.value) finishReceipt(target);
    }
    if (epoch === generation) {
      pending.value = '';
      emit('refresh');
      await refreshOperations();
    }
  } catch (e) {
    if (epoch === generation) {
      error.value = e.message;
      if (action !== 'enroll') {
        uncertain.value = true;
        notice.value = '已保留原请求编号，不会自动重试。';
      }
    }
  } finally {
    if (epoch === generation) busy.value = false;
  }
}
async function savePreference(changes) {
  if (busy.value || !active) return;
  const epoch = generation;
  busy.value = true;
  try {
    await servicePlatformApi.preferences({ id: props.service.id, hostId: props.service.hostId, ...changes });
    if (epoch === generation) {
      emit('refresh');
      notice.value = '设置已保存';
    }
  } catch (e) {
    if (epoch === generation) error.value = e.message;
  } finally {
    if (epoch === generation) busy.value = false;
  }
}
function saveGroup() {
  return savePreference({ group: group.value });
}
function saveHealth() {
  return savePreference({
    healthCheck: healthType.value ? { type: healthType.value, port: healthPort.value, path: healthPath.value } : null,
  });
}
async function reconcile() {
  if (!receipt) return;
  if (busy.value || !active) return;
  const epoch = generation;
  busy.value = true;
  try {
    await servicePlatformApi.reconcile({
      ...receipt,
      reason: reconcileReason.value,
      confirmation: reconcileConfirmation.value,
    });
    if (epoch === generation) {
      finishReceipt(props.service);
      uncertain.value = false;
      reconcileOpen.value = false;
      await refreshOperations();
    }
  } catch (e) {
    if (epoch === generation) error.value = e.message;
  } finally {
    if (epoch === generation) busy.value = false;
  }
}
async function refreshOperations() {
  const epoch = generation;
  try {
    const r = await servicePlatformApi.operations(props.service.id);
    if (epoch !== generation) return;
    operations.value = r.operations;
    const saved = operations.value.find(
      (x) =>
        x.requestId === receipt?.requestId &&
        x.id === receipt?.id &&
        x.hostId === receipt?.hostId &&
        x.action === receipt?.action
    );
    if (saved && saved.status !== 'outcome_unknown') {
      uncertain.value = false;
      finishReceipt(props.service);
    }
  } catch (e) {
    if (epoch === generation) error.value = e.message;
  }
}
async function loadLogs() {
  if (!active || document.hidden || !props.service.capabilities.logs || logLoading.value) return;
  const epoch = generation;
  controller?.abort();
  controller = new AbortController();
  logLoading.value = true;
  try {
    const result = await servicePlatformApi.logs(props.service.id, props.service.hostId, controller.signal);
    if (epoch === generation) logs.value = result.text;
  } catch (e) {
    if (epoch === generation && e.name !== 'AbortError') error.value = e.message;
  } finally {
    if (epoch === generation) logLoading.value = false;
  }
}
function stop() {
  active = false;
  generation++;
  pending.value = '';
  controller?.abort();
  clearInterval(timer);
  logLoading.value = false;
}
watch(
  () => props.service.id,
  () => {
    stop();
    active = true;
    tab.value = tabs.some((t) => t.key === props.initialTab) ? props.initialTab : 'overview';
    healthType.value = props.service.healthCheck?.type || '';
    healthPort.value = props.service.healthCheck?.port || props.service.ports[0]?.port || 0;
    healthPath.value = props.service.healthCheck?.path || '/';
    reconcileOpen.value = false;
    reconcileReason.value = '';
    reconcileConfirmation.value = '';
    logSearch.value = '';
    logs.value = '';
    operations.value = [];
    error.value = '';
    notice.value = '';
    busy.value = false;
    group.value = props.service.group || '';
    receipt = readReceipt(props.service);
    uncertain.value = !!receipt;
    void refreshOperations();
  },
  { immediate: true }
);
function syncLogPolling() {
  clearInterval(timer);
  if (!active || document.hidden) {
    controller?.abort();
    return;
  }
  if (tab.value === 'logs') {
    void loadLogs();
    if (follow.value) timer = setInterval(loadLogs, 5000);
  }
  if (tab.value === 'operations') void refreshOperations();
}
watch([tab, follow], syncLogPolling);
document.addEventListener('visibilitychange', syncLogPolling);
const off = onAuthEpochChange(() => {
  stop();
  clearServiceReceipts();
  logs.value = '';
  operations.value = [];
});
onBeforeUnmount(() => {
  stop();
  off();
  document.removeEventListener('visibilitychange', syncLogPolling);
});
onDeactivated(stop);
onActivated(() => {
  active = true;
  syncLogPolling();
});
</script>
<style scoped>
.health-config {
  display: grid;
  gap: 10px;
  font-size: 12px;
  line-height: 1.7;
}
.network-heading {
  margin: 20px 0 8px;
  font-size: 13px;
  font-weight: 600;
}
.network-note {
  margin-bottom: 16px;
  color: var(--text-soft);
  font-size: 12px;
  line-height: 1.8;
}
.service-detail {
  scroll-margin-top: 20px;
  border: 1px solid var(--line-subtle);
  border-radius: 14px;
  background: var(--panel-surface);
  min-width: 0;
  overflow: hidden;
}
.detail-heading {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding: 24px 24px 8px;
  gap: 12px;
}
.detail-heading h2 {
  font-size: 22px;
  overflow-wrap: anywhere;
  margin: 6px 0;
}
.eyebrow {
  font-size: 11px;
  color: var(--text-soft);
  letter-spacing: 0.05em;
}
.detail-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 24px 20px;
}
.management-note {
  font-size: 12px;
  color: var(--text-soft);
  line-height: 1.6;
  margin: 12px 24px;
}
.detail-tabs {
  display: flex;
  overflow-x: auto;
  border-block: 1px solid var(--line-subtle);
  padding: 0 12px;
  gap: 4px;
}
.detail-tabs button {
  padding: 14px 12px;
  white-space: nowrap;
  font-size: 13px;
  border-bottom: 2px solid transparent;
}
.detail-tabs .active {
  border-color: var(--color-status-ok);
  color: var(--text-strong);
}
.detail-body {
  padding: 24px;
}
.facts {
  display: grid;
  grid-template-columns: 105px minmax(0, 1fr);
  gap: 14px;
  font-size: 12px;
  line-height: 1.6;
}
.facts dt {
  color: var(--text-soft);
}
.facts dd {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.resource-pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin: 24px 0;
}
.resource-pair > div {
  padding: 16px;
  border: 1px solid var(--line-subtle);
  border-radius: 10px;
}
.resource-pair span {
  display: block;
  color: var(--text-soft);
  font-size: 12px;
}
.resource-pair strong {
  font-size: 23px;
  line-height: 1.8;
}
.field-label {
  display: grid;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  margin-bottom: 12px;
}
.field-label .input {
  width: 100%;
  min-width: 0;
}
.state {
  font-size: 12px;
}
.ok {
  color: var(--color-status-ok);
}
.warn {
  color: var(--color-status-warn);
}
.muted {
  color: var(--text-soft);
}
.empty {
  padding: 30px 0;
  color: var(--text-soft);
  font-size: 13px;
  line-height: 1.8;
}
.log-toolbar {
  display: flex;
  gap: 10px;
  align-items: center;
  font-size: 12px;
}
.log-toolbar input.input {
  min-width: 80px;
}
.log-toolbar label {
  white-space: nowrap;
}
.log-output {
  height: 400px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--bg-base);
  padding: 14px;
  margin: 12px 0;
  font-size: 12px;
}
.detail-table {
  width: 100%;
  font-size: 12px;
}
.detail-table th,
.detail-table td {
  padding: 12px 4px;
  text-align: left;
  border-bottom: 1px solid var(--line-subtle);
  overflow-wrap: anywhere;
}
.dependency-list li,
.operation-list li {
  padding: 14px 0;
  border-bottom: 1px solid var(--line-subtle);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.dependency-list span,
.operation-list time {
  display: block;
  color: var(--text-soft);
  margin-top: 5px;
}
.notice,
.alert-error {
  margin: 12px 24px;
  font-size: 12px;
}
.notice {
  color: var(--color-status-ok);
}
@media (max-width: 600px) {
  .detail-heading,
  .detail-body {
    padding: 16px;
  }
  .detail-actions {
    padding: 8px 16px 16px;
  }
  .facts {
    grid-template-columns: 80px minmax(0, 1fr);
  }
  .detail-tabs button {
    padding: 13px 10px;
  }
  .log-toolbar {
    flex-wrap: wrap;
  }
  .log-output {
    height: 320px;
  }
}
</style>

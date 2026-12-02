<template>
  <main class="page-shell service-platform" :class="{ 'configuration-mode': configurationMode }">
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ configurationMode ? tUi("配置中心") : tUi("全部服务") }}</h1>
        <p class="page-subtitle">
          {{ configurationMode ? tUi("按服务查看配置来源、启动定义与可用入口。") : tUi("发现、观察与管理本机服务。") }}
        </p>
      </div>
      <div class="page-actions">
        <router-link :to="configurationMode ? '/compose' : '/services'" class="btn-secondary">{{
          configurationMode ? tUi("Compose 文件") : tUi("Compose 工作台")
        }}</router-link
        ><button class="btn-primary" @click="openRegistration()">{{ tUi("登记服务") }}</button
        ><button class="btn-secondary" :disabled="loading" @click="refresh">{{ tUi("刷新") }}</button>
      </div>
    </header>
    <div v-if="error || detailError" class="alert-error" role="alert">{{ tUi(error || detailError) }}</div>
    <div v-if="!configurationMode" class="platform-summary">
      <button
        v-for="s in summaryCards"
        :key="s.key"
        :class="{ selected: status === s.filter }"
        :aria-pressed="mode === 'services' && status === s.filter"
        @click="mode = 'services'; status = s.filter"
      >
        <span>{{ tUi(s.label) }}</span
        ><strong>{{ data?.summary?.[s.key] ?? '—' }}</strong
        ><small>{{ tUi(s.hint) }}</small>
      </button>
    </div>
    <section class="runtime-strip" :aria-label='tUi("运行时连接状态")'>
      <button
        v-for="(r, i) in data?.runtimes || []"
        :key="r.runtime + String(i)"
        :class="{ offline: r.status !== 'ready' }"
        :aria-expanded="showRuntimes"
        @click="showRuntimes = !showRuntimes"
      >
        <span class="runtime-dot"></span>{{ tUi(runtimeLabels[r.runtime] || r.runtime)
        }}<small v-if="r.scope">{{ tUi(scopeLabels[r.scope] || r.scope) }}</small
        ><span>{{ r.status === 'ready' ? tUi("已连接") : r.status === 'partial' ? tUi("部分可见") : tUi("未接入") }}</span>
      </button>
    </section>
    <section v-if="showRuntimes" class="runtime-help section-panel">
      <h2>{{ tUi("运行时接入") }}</h2>
      <p>{{ tUi("Docker 使用已配置节点。宿主连接器在 Linux 本机运行，通过私有 Unix socket 提供 systemd、进程与端口快照。") }}</p>
      <p> {{ tUi("系统级与用户级服务分别发现；权限不足会保留错误。PM2 仅连接已运行的 daemon；Supervisor 需要宿主配置。OpenVPN 由其原生管理器持有，默认只读。") }} </p>
      <dl>
        <template v-for="(r, i) in data?.runtimes || []" :key="i"
          ><dt>{{ tUi(runtimeLabels[r.runtime]) }} {{ tUi(scopeLabels[r.scope] || r.scope) }}</dt>
          <dd>
            {{ r.reason || (r.unreadable ? tUi("{0} 个对象暂不可读，已显示可见部分", [r.unreadable]) : tUi("连接正常")) }}
          </dd></template
        >
      </dl>
      <p>{{ tUi("接入步骤见项目文档") }} <code>docs/public/SERVICE_PLATFORM.md</code>{{ tUi("。远程 Docker 节点不会混入本机进程。") }}</p>
    </section>
    <p v-if="configurationMode" class="configuration-note"> {{ tUi("选择服务查看原生配置。尚未启动的 Compose 项目也可通过右上角“Compose 文件”打开。") }} </p>
    <div v-if="!configurationMode" class="platform-mode">
      <button :class="{ active: mode === 'services' }" @click="mode = 'services'">{{ tUi("服务目录") }}</button
      ><button :class="{ active: mode === 'ports' }" @click="mode = 'ports'">{{ tUi("端口与网络") }}</button
      ><button
        :class="{ active: mode === 'operations' }"
        @click="
          mode = 'operations';
          loadOperations();
        "
      > {{ tUi("操作记录") }} </button>
    </div>
    <template v-if="mode === 'services'">
      <div class="platform-filters">
        <input
          v-model="search"
          class="input"
          type="search"
          :placeholder='tUi("搜索服务、项目、PID 或端口…")'
          :aria-label='tUi("搜索服务")'
        /><select v-model="runtime" class="input" :aria-label='tUi("运行时筛选")'>
          <option value="">{{ tUi("全部运行时") }}</option>
          <option v-for="(label, key) in runtimeOptions" :key="key" :value="key">{{ tUi(label) }}</option></select
        ><select v-model="status" class="input" :aria-label='tUi("状态筛选")'>
          <option value="">{{ tUi("全部状态") }}</option>
          <option value="attention">{{ tUi("需要关注") }}</option>
          <option v-for="(label, key) in statusLabels" :key="key" :value="key">{{ tUi(label) }}</option></select
        ><select v-model="group" class="input" :aria-label='tUi("分组筛选")'>
          <option value="">{{ tUi("全部分组") }}</option>
          <option v-for="g in groups" :key="g">{{ g }}</option></select
        ><select v-model="sort" class="input" :aria-label='tUi("排序")'>
          <option value="favorite">{{ tUi('收藏优先') }}</option>
          <option value="name">{{ tUi("名称排序") }}</option>
          <option value="cpu">{{ tUi("CPU 优先") }}</option>
          <option value="memory">{{ tUi("内存优先") }}</option>
          <option value="attention">{{ tUi("异常优先") }}</option></select
        ><button class="btn-secondary" @click="layout = layout === 'table' ? 'cards' : 'table'">
          {{ layout === 'table' ? tUi("卡片视图") : tUi("表格视图") }}
        </button>
      </div>
      <div v-if="!configurationMode && selected.size" class="selection-bar">
        <span>{{ tUi("已选择 {0} 项", [selected.size]) }}</span
        ><button
          v-for="a in ['start', 'stop', 'restart']"
          :key="a"
          class="btn-secondary btn-sm"
          :disabled="!canBatch(a) || batchBusy || batchUnknown"
          @click="askBatch(a)"
        >
          {{ { start: tUi("启动"), stop: tUi("停止"), restart: tUi("重启") }[a] }}</button
        ><button class="text-link" @click="selected = new Set()">{{ tUi("取消选择") }}</button>
      </div>
      <p v-if="batchNotice" class="notice" role="status">{{ tUi(batchNotice) }}</p>
      <div :class="['platform-workspace', { 'with-detail': !!detail }]">
        <section class="service-directory" :aria-label='tUi("服务列表")'>
          <div class="directory-caption">
            <span>{{ tUi("{0} 个服务 · {1} 个已纳管", [filtered.length, filtered.filter(s => s.managed).length]) }}</span
            ><span v-if="data?.sampledAt">{{ tUi("{0} 更新", [new Date(data.sampledAt).toLocaleTimeString()]) }}</span>
          </div>
          <div v-if="layout === 'table'" class="service-table-wrap">
            <table class="service-table">
              <thead>
                <tr>
                  <th v-if="!configurationMode">
                    <input
                      type="checkbox"
                      :aria-label='tUi("选择当前页服务")'
                      :checked="pageRows.length > 0 && pageRows.every((s) => selected.has(s.id))"
                      @change="selectPage($event.target.checked)"
                    />
                  </th>
                  <th>{{ tUi("服务 / 归属") }}</th>
                  <th>{{ tUi("运行时") }}</th>
                  <th>{{ tUi("状态") }}</th>
                  <template v-if="configurationMode"
                    ><th>{{ tUi("配置来源") }}</th>
                    <th>{{ tUi("可用入口") }}</th></template
                  >
                  <template v-else
                    ><th>CPU</th>
                    <th>{{ tUi("内存") }}</th>
                    <th>{{ tUi("端口") }}</th>
                    <th>{{ tUi("启动时间") }}</th><th>{{ tUi("管理能力") }}</th></template
                  >
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in pageRows" :key="s.id" :class="{ current: detail?.id === s.id }">
                  <td v-if="!configurationMode">
                    <input
                      type="checkbox"
                      :aria-label="tUi(&quot;选择 {0}&quot;, [s.displayName])"
                      :checked="selected.has(s.id)"
                      @change="toggleSelect(s.id)"
                    />
                  </td>
                  <td>
                    <button class="favorite-toggle" :disabled="pendingFavorites.has(s.id)" :aria-label="tUi(s.favorite ? '取消收藏 {0}' : '收藏 {0}', [s.displayName])" :aria-pressed="s.favorite === true" @click="toggleFavorite(s)">{{ s.favorite ? '★' : '☆' }}</button>
                    <button class="service-title" @click="selectService(s.id)">{{ s.displayName }}</button
                    ><small>{{
                      s.projectName ||
                      s.group ||
                      (s.category === 'container'
                        ? tUi("独立容器")
                        : s.metadata.scope === 'user'
                          ? tUi("用户服务")
                          : s.metadata.scope === 'system'
                            ? tUi("系统服务")
                            : s.confidence === 'unclassified'
                              ? tUi("待识别进程")
                              : '')
                    }}</small>
                  </td>
                  <td>
                    <span class="runtime-badge">{{ tUi(runtimeLabels[s.runtime]) }}</span>
                  </td>
                  <td>
                    <span :class="['state', stateTone(s.status)]">{{ tUi(statusLabels[s.status]) }}</span>
                  </td>
                  <template v-if="configurationMode"
                    ><td>{{ tUi(configurationAccess(s).source) }}</td>
                    <td>
                      <button class="text-link" @click="selectService(s.id)">{{ tUi(configurationAccess(s).label) }}</button>
                    </td></template
                  >
                  <template v-else
                    ><td>{{ cpu(s.resources.cpuPercent) }}</td>
                    <td>{{ bytes(s.resources.memoryBytes) }}</td>
                    <td>
                      {{
                        s.ports
                          .map((p) => p.port)
                          .slice(0, 3)
                          .join(', ') || '—'
                      }}
                    </td>
                    <td>{{ formatStarted(s.startedAt) }}</td><td><span class="management-capability">{{ availableActions(s).map(a => tUi(a)).join(' · ') || tUi(s.metadata.protected ? '受保护' : '仅观察') }}</span><small>{{ s.hostId }}<template v-if="s.autostart"> · {{ tUi(s.autostart.enabled ? '开机启动' : '手动启动') }}</template></small></td></template
                  >
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="service-cards">
            <article v-for="s in pageRows" :key="s.id">
              <div>
                <input
                  v-if="!configurationMode"
                  type="checkbox"
                  :aria-label="tUi(&quot;选择 {0}&quot;, [s.displayName])"
                  :checked="selected.has(s.id)"
                  @change="toggleSelect(s.id)"
                /><span class="runtime-badge">{{ tUi(runtimeLabels[s.runtime]) }}</span
                ><span :class="['state', stateTone(s.status)]">{{ tUi(statusLabels[s.status]) }}</span>
              </div>
              <button class="favorite-toggle" :disabled="pendingFavorites.has(s.id)" :aria-label="tUi(s.favorite ? '取消收藏 {0}' : '收藏 {0}', [s.displayName])" :aria-pressed="s.favorite === true" @click="toggleFavorite(s)">{{ s.favorite ? '★' : '☆' }}</button>
                    <button class="service-title" @click="selectService(s.id)">{{ s.displayName }}</button>
              <p>{{ s.projectName || s.group || tUi("独立服务") }}</p>
              <footer v-if="configurationMode">
                <span>{{ tUi(configurationAccess(s).source) }}</span
                ><span>{{ tUi(configurationAccess(s).label) }}</span>
              </footer>
              <template v-else>
                <p class="management-capability">{{ availableActions(s).map(a => tUi(a)).join(' · ') || tUi(s.metadata.protected ? '受保护' : '仅观察') }}</p>
                <p class="text-xs text-surface-400">{{ s.hostId }}<template v-if="s.autostart"> · {{ tUi(s.autostart.enabled ? '开机启动' : '手动启动') }}</template></p>
                <footer><span>CPU {{ cpu(s.resources.cpuPercent) }}</span><span>{{ bytes(s.resources.memoryBytes) }}</span><span>{{ tUi('端口') }} {{ s.ports.slice(0, 3).map(p => p.port).join(', ') || '—' }}</span></footer>
              </template>
            </article>
          </div>
          <p v-if="!filtered.length && !error" class="platform-empty" role="status">
            {{ loading ? tUi("正在发现服务…") : hasFilters ? tUi("没有匹配的服务") : tUi("当前节点尚未发现服务") }}
            <button v-if="hasFilters && !loading" class="text-link" @click="clearFilters">{{ tUi("清除筛选") }}</button>
          </p>
          <footer v-if="pages > 1" class="pagination">
            <button class="btn-secondary btn-sm" :disabled="page === 1" @click="page--">{{ tUi("上一页") }}</button
            ><span>{{ page }} / {{ pages }}</span
            ><button class="btn-secondary btn-sm" :disabled="page >= pages" @click="page++">{{ tUi("下一页") }}</button>
          </footer>
        </section>
        <ServiceDetail
          v-if="detail"
          :key="detail.id + (configurationMode ? 'config' : 'overview')"
          :service="detail"
          :initial-tab="configurationMode ? 'config' : 'overview'"
          @close="closeDetail"
          @refresh="refresh"
          @register="openRegistration"
        />
      </div>
    </template>
    <section v-else-if="mode === 'ports'" class="section-panel">
      <div class="platform-filters">
        <input v-model="portSearch" class="input" :placeholder='tUi("搜索端口或地址，例如 8080")' :aria-label='tUi("搜索端口")' />
      </div>
      <div class="service-table-wrap">
        <table class="service-table">
          <thead>
            <tr>
              <th>{{ tUi("端口") }}</th>
              <th>{{ tUi("协议") }}</th>
              <th>{{ tUi("监听地址") }}</th>
              <th>{{ tUi("服务归属") }}</th>
              <th>{{ tUi("状态") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(p, i) in portRows" :key="i">
              <td>{{ p.port }}</td>
              <td>{{ p.protocol }}</td>
              <td>{{ p.address }}</td>
              <td>
                <button
                  v-for="id in p.services"
                  :key="id"
                  class="text-link"
                  @click="
                    mode = 'services';
                    selectService(id);
                  "
                >
                  {{ serviceName(id) }}</button
                ><span v-if="!p.services?.length">{{ tUi("权限受限或归属待识别") }}</span>
              </td>
              <td>
                {{
                  { LISTEN: tUi("监听中"), UNCONN: tUi("等待数据") }[p.state] ||
                  p.state ||
                  (p.published ? tUi("Docker 发布") : tUi("容器内部"))
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!portRows.length && !error" class="platform-empty" role="status">
        {{ loading ? tUi("正在发现服务…") : portSearch ? tUi("没有匹配的端口") : tUi("当前节点尚未发现端口") }}
        <button v-if="portSearch && !loading" class="text-link" @click="portSearch = ''">{{ tUi("清除筛选") }}</button>
      </p>
      <p class="management-note">{{ tUi("相同端口可能属于不同地址、协议或容器网络；不会仅按端口数字误报冲突。") }}</p>
    </section>
    <section v-else class="section-panel">
      <ul class="platform-operations">
        <li v-for="o in operations" :key="o.requestId">
          <button
            class="text-link"
            @click="
              mode = 'services';
              selectService(o.id);
            "
          >
            {{ o.serviceName || o.id }}</button
          ><span>{{ tUi(operationLabels[o.action] || o.action) }} · {{ tUi(operationStatusLabels[o.status] || o.status) }}</span
          ><time>{{ formatTimestamp(o.startedAt) }}</time>
          <p>{{ tUi(o.error) }}</p>
        </li>
      </ul>
      <p v-if="!operations.length" class="platform-empty">{{ tUi("暂无操作记录") }}</p>
    </section>
    <ConfirmDialog
      :show="!!batchAction"
      :title='tUi("确认批量操作")'
      :message="tUi(&quot;对 {0} 个固定服务执行{1}。按顺序执行，每项分别核对身份和状态，遇到失败停止。&quot;, [batchTargets.length, { start: tUi(&quot;启动&quot;), stop: tUi(&quot;停止&quot;), restart: tUi(&quot;重启&quot;) }[batchAction] || ''])"
      :busy="batchBusy"
      @cancel="batchAction = ''"
      @confirm="runBatch"
    />
    <BaseModal
      :show="registration"
      :title='tUi("登记受管理服务")'
      size-class="sm:max-w-2xl flex flex-col !overflow-hidden"
      body-class="min-h-0 overflow-y-auto p-5 sm:p-6"
      :close-disabled="registerBusy"
      @close="closeRegistration"
    >
      <form id="service-registration-form" class="registration-form" data-private @submit.prevent="registerDefinition">
        <p class="registration-intro">{{ tUi("保存为用户级 systemd 服务。保存后不会立即启动；当前进程不会被停止或接管。") }}</p>
        <fieldset :disabled="registerBusy" class="registration-fields">
          <label class="registration-field"
            ><span>{{ tUi("启动定义模板") }}</span
            ><select v-model="template" class="input" @change="applyTemplate">
              <option value="custom">{{ tUi("自定义程序") }}</option>
              <option value="node">{{ tUi("Node.js 服务") }}</option>
              <option value="python">{{ tUi("Python HTTP 服务") }}</option>
            </select></label
          >
          <label class="registration-field"
            ><span>{{ tUi("服务名称") }} <small>{{ tUi("必填") }}</small></span
            ><input v-model="definition.name" class="input" maxlength="100" required :placeholder='tUi("例如：内部 API 服务")'
          /></label>
          <label class="registration-field"
            ><span>{{ tUi("可执行文件与参数") }} <small>{{ tUi("必填 · JSON 数组") }}</small></span
            ><textarea
              v-model="definition.argv"
              class="input font-mono"
              rows="3"
              required
              spellcheck="false"
              aria-describedby="registration-argv-hint"
              placeholder='["/usr/bin/node", "/opt/app/server.js"]'
            ></textarea>
          </label>
          <p id="registration-argv-hint" class="field-hint"> {{ tUi("第一项为可执行文件的绝对路径，之后每项是一个参数，无需填写 Shell 命令。") }} </p>
          <label class="registration-field"
            ><span>{{ tUi("工作目录") }} <small>{{ tUi("必填") }}</small></span
            ><input v-model="definition.cwd" class="input" required placeholder="/opt/app"
          /></label>
          <label class="registration-field"
            ><span>{{ tUi("环境变量") }} <small>{{ tUi("可选 · JSON 对象") }}</small></span
            ><input
              v-model="definition.environment"
              type="password"
              class="input font-mono"
              autocomplete="new-password"
              aria-describedby="registration-env-hint"
              placeholder="{}"
          /></label>
          <p id="registration-env-hint" class="field-hint"> {{ tUi("名称与值均用双引号，例如 {\"APP_ENV\":\"production\"}。输入内容按敏感信息处理。") }} </p>
          <label class="registration-checkbox"
            ><input v-model="definition.restart" type="checkbox" /><span>{{ tUi("失败时由 systemd 自动重启") }}</span></label
          >
        </fieldset>
        <p v-if="registerError" class="alert-error" role="alert">{{ registerError }}</p>
      </form>
      <template #footer
        ><button class="btn-secondary" :disabled="registerBusy" @click="closeRegistration">{{ tUi("取消") }}</button
        ><button type="submit" form="service-registration-form" class="btn-primary" :disabled="registerBusy">
          {{ registerBusy ? tUi("正在保存…") : tUi("保存启动定义") }}
        </button></template
      >
    </BaseModal>
  </main>
</template>
<script setup>
import { currentLocale as uiLocale } from '../i18n/index.js';

import { msg as tUi } from '../i18n/index.js';

import { computed, ref, watch, onBeforeUnmount, onDeactivated, onActivated } from 'vue';
import { resolveProjectService } from '../lib/project-navigation.js';
import { readReceipt, saveReceipt, finishReceipt, clearServiceReceipts } from '../lib/service-operation-receipt.js';
import { getAuthEpoch, onAuthEpochChange } from '../lib/auth-context.js';
import { useRoute, useRouter } from 'vue-router';
import { useServicePlatform } from '../composables/useServicePlatform.js';
import { servicePlatformApi } from '../api/service-platform.js';
import {
  runtimeLabels,
  statusLabels,
  bytes,
  cpu,
  stateTone,
  operationLabels,
  operationStatusLabels,
} from '../lib/service-platform.js';
import { configurationAccess, scopeLabels, parseServiceDefinition } from '../lib/service-configuration.js';
import { formatTimestamp } from '../lib/date-time.js';
import ServiceDetail from '../components/service-platform/ServiceDetail.vue';
import ConfirmDialog from '../components/common/ConfirmDialog.vue';
import BaseModal from '../components/common/BaseModal.vue';
const props = defineProps({ configurationMode: { type: Boolean, default: false } });
const { data, error, loading, load, hosts } = useServicePlatform(),
  route = useRoute(),
  router = useRouter();
const search = ref(''),
  runtime = ref(''),
  status = ref(''),
  group = ref(''),
  sort = ref('name'),
  layout = ref('table'),
  page = ref(1),
  showRuntimes = ref(false),
  mode = ref('services'),
  portSearch = ref(''),
  selected = ref(new Set()),
  detail = ref(null),
  detailError = ref(''),
  operations = ref([]);
watch(
  () => props.configurationMode,
  () => {
    mode.value = 'services';
    selected.value = new Set();
    batchNotice.value = '';
    batchAction.value = '';
    closeRegistration();
  }
);
const runtimeOptions = Object.fromEntries(Object.entries(runtimeLabels).filter(([k]) => k !== 'host'));
const summaryCards = [
  { key: 'total', label: '全部服务', filter: '', hint: '各运行时去重后的服务' },
  { key: 'running', label: '运行中', filter: 'running', hint: '运行状态已确认' },
  { key: 'stopped', label: '已停止', filter: 'stopped', hint: '由原生管理器记录' },
  { key: 'attention', label: '需要关注', filter: 'attention', hint: '故障、异常或未知' },
];
const groups = computed(() => [...new Set((data.value?.services || []).map((s) => s.group).filter(Boolean))].sort());
const hasFilters = computed(() => !!(search.value || runtime.value || status.value || group.value));
function clearFilters() {
  search.value = '';
  runtime.value = '';
  status.value = '';
  group.value = '';
}
const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  return (data.value?.services || [])
    .filter(
      (s) =>
        (!runtime.value || runtime.value === s.runtime) &&
        (!status.value ||
          (status.value === 'attention'
            ? ['failed', 'degraded', 'unknown'].includes(s.status)
            : s.status === status.value)) &&
        (!group.value || s.group === group.value) &&
        (!q ||
          [s.name, s.displayName, s.projectName, s.pid, ...s.ports.map((p) => p.port)]
            .join(' ')
            .toLowerCase()
            .includes(q))
    )
    .sort((a, b) =>
      sort.value === 'favorite' ? Number(b.favorite) - Number(a.favorite) || a.displayName.localeCompare(b.displayName) : sort.value === 'cpu'
        ? (b.resources.cpuPercent ?? -1) - (a.resources.cpuPercent ?? -1)
        : sort.value === 'memory'
          ? (b.resources.memoryBytes ?? -1) - (a.resources.memoryBytes ?? -1)
          : sort.value === 'attention'
            ? Number(['failed', 'degraded'].includes(b.status)) - Number(['failed', 'degraded'].includes(a.status))
            : a.displayName.localeCompare(b.displayName)
    );
});
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / 40))),
  pageRows = computed(() => filtered.value.slice((page.value - 1) * 40, page.value * 40));
const portRows = computed(() =>
  (data.value?.ports || []).filter((p) => `${p.port} ${p.address}`.includes(portSearch.value)).slice(0, 500)
);
const serviceName = (id) => data.value?.services.find((s) => s.id === id)?.displayName || id;
const formatStarted = (s) =>
  s && !Number.isNaN(Date.parse(s))
    ? new Date(s).toLocaleString(uiLocale(), { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '—';
watch([search, runtime, status, group, sort], () => {
  page.value = 1;
});
watch(pages, (n) => {
  page.value = Math.min(page.value, n);
});
let detailGeneration = 0,
  detailController;
let viewActive = true;
const availableActions = s => Object.entries({ start: '启动', stop: '停止', restart: '重启', pause: '暂停', resume: '恢复', reload: '重载配置' }).filter(([key]) => s.capabilities[key]).map(([, label]) => label);
const pendingFavorites = ref(new Set());
async function toggleFavorite(service) {
  if (!viewActive || pendingFavorites.value.has(service.id)) return;
  const epoch = actionGeneration;
  pendingFavorites.value.add(service.id);
  const hostId = hosts.activeHostId || 'local';
  try {
    await servicePlatformApi.preferences({ id: service.id, hostId, favorite: !service.favorite });
    if (epoch === actionGeneration) await load();
  } catch (error) {
    if (epoch === actionGeneration) detailError.value = error.message;
  } finally {
    if (epoch === actionGeneration) pendingFavorites.value.delete(service.id);
  }
}
async function selectService(id) {
  if (!viewActive || (route.query.hostId && route.query.hostId !== (hosts.activeHostId || 'local'))) return;
  const epoch = ++detailGeneration;
  detailController?.abort();
  detailController = new AbortController();
  detailError.value = '';
  try {
    const s = await servicePlatformApi.detail(id, hosts.activeHostId || 'local', detailController.signal);
    if (epoch === detailGeneration) {
      detail.value = s;
      if (route.query.service !== id) await router.replace({ query: { ...route.query, service: id } });
    }
  } catch (e) {
    if (epoch === detailGeneration && e.name !== 'AbortError') {
      detail.value = null;
      detailError.value = e.message;
    }
  }
}
function closeDetail() {
  detailGeneration++;
  detailController?.abort();
  detail.value = null;
  const q = { ...route.query };
  delete q.service;
  delete q.composeService;
  delete q.containerId;
  delete q.projectId;
  router.replace({ query: q });
}
async function refresh() {
  await load();
  if (detail.value) await selectService(detail.value.id);
}
watch(
  () => route.query.service,
  (id) => {
    if (!viewActive) return;
    if (id && detail.value?.id !== id) void selectService(String(id));
    else if (!id) {
      detailGeneration++;
      detailController?.abort();
      detail.value = null;
    }
  },
  { immediate: true }
);
watch(
  [() => data.value, () => route.query.composeService, () => route.query.containerId, () => route.query.projectId],
  () => {
    if (!viewActive || route.query.service || !data.value) return;
    const match = resolveProjectService(data.value.services || [], route.query, hosts.activeHostId || 'local');
    if (match) void selectService(match.id);
    else if (route.query.composeService || route.query.containerId) detailError.value = '未找到对应服务，请刷新服务目录后重试。';
  },
  { immediate: true }
);
watch(
  () => data.value?.sampledAt,
  () => {
    if (detail.value) {
      const fresh = data.value.services.find((s) => s.id === detail.value.id);
      if (fresh) {
        detail.value = { ...detail.value, ...fresh, metadata: { ...detail.value.metadata, ...fresh.metadata } };
        void selectService(detail.value.id);
      } else {
        detail.value = null;
        detailError.value = '服务已退出或不再可见，请刷新后核对。';
      }
    }
  }
);
watch(
  () => hosts.activeHostId,
  () => {
    stop();
    detail.value = null;
    selected.value = new Set();
    batchAction.value = '';
    registration.value = false;
  },
  { flush: 'sync' }
);
function toggleSelect(id) {
  const next = new Set(selected.value);
  next.has(id) ? next.delete(id) : next.add(id);
  selected.value = next;
}
function selectPage(yes) {
  const next = new Set(selected.value);
  pageRows.value.forEach((s) => (yes ? next.add(s.id) : next.delete(s.id)));
  selected.value = next;
}
const batchTargets = ref([]);
let actionGeneration = 0;
const batchAction = ref(''),
  batchBusy = ref(false),
  batchUnknown = ref(false),
  batchNotice = ref('');
const canBatch = (action) =>
  [...selected.value].every((id) => data.value?.services.find((s) => s.id === id)?.capabilities[action]);
function askBatch(action) {
  batchTargets.value = [...selected.value]
    .map((id) => data.value.services.find((s) => s.id === id))
    .map((s) => JSON.parse(JSON.stringify(s)));
  batchAction.value = action;
}
async function runBatch() {
  const targets = batchTargets.value,
    action = batchAction.value,
    epoch = actionGeneration,
    auth = getAuthEpoch();
  if (batchBusy.value) return;
  batchBusy.value = true;
  let done = 0;
  const current = () => epoch === actionGeneration && auth === getAuthEpoch();
  try {
    for (const s of targets) {
      if (!current()) return;
      if (readReceipt(s)) throw Error(`${s.displayName} 有待核对原请求，请进入详情查询`);
      const payload = {
        id: s.id,
        hostId: s.hostId,
        action,
        requestId: crypto.randomUUID(),
        expectedFingerprint: s.fingerprint,
        confirmed: true,
      };
      saveReceipt(s, payload);
      const r = await servicePlatformApi.operate(payload);
      if (!current()) return;
      if (r.status === 'outcome_unknown') throw Error(`${s.displayName}：结果未知，请进入详情核对`);
      finishReceipt(s);
      if (r.status !== 'succeeded') throw Error(`${s.displayName}：${operationStatusLabels[r.status] || r.status}`);
      done++;
    }
    if (current()) batchNotice.value = `${done} 个服务已完成验收`;
  } catch (e) {
    if (current()) {
      batchNotice.value = `已完成 ${done} 项；后续已停止。${e.message}`;
      batchUnknown.value = true;
    }
  } finally {
    if (current()) {
      batchBusy.value = false;
      batchAction.value = '';
      void refresh();
    }
  }
}
async function loadOperations() {
  const epoch = actionGeneration;
  try {
    const r = await servicePlatformApi.operations();
    if (epoch === actionGeneration) operations.value = r.operations;
  } catch (e) {
    if (epoch === actionGeneration) detailError.value = e.message;
  }
}
const template = ref('custom');
function applyTemplate() {
  if (template.value === 'node') definition.value.argv = JSON.stringify(['/usr/bin/node', '/opt/app/server.js']);
  if (template.value === 'python')
    definition.value.argv = JSON.stringify(['/usr/bin/python3', '-m', 'http.server', '8080', '--bind', '127.0.0.1']);
}
const registration = ref(false),
  registerBusy = ref(false),
  registerError = ref(''),
  definition = ref({});
function openRegistration(s) {
  if ((hosts.activeHostId || 'local') !== 'local') {
    detailError.value = '启动定义需要切换到本机节点';
    return;
  }
  template.value = 'custom';
  registrationGeneration++;
  definition.value = {
    name: s?.name || '',
    argv: JSON.stringify([s?.metadata.executable || '/usr/bin/node']),
    cwd: s?.metadata.cwd || '',
    environment: '{}',
    restart: false,
    observedId: s?.runtime === 'process' ? s.runtimeId : undefined,
  };
  registerError.value = '';
  registration.value = true;
}
let registrationGeneration = 0;
function closeRegistration() {
  if (registerBusy.value) return;
  registration.value = false;
  definition.value = {};
  registerError.value = '';
  registrationGeneration++;
}
async function registerDefinition() {
  if (registerBusy.value || !registration.value) return;
  registerError.value = '';
  let payload;
  try {
    payload = parseServiceDefinition(definition.value);
  } catch (error) {
    registerError.value = error.message;
    return;
  }
  const epoch = actionGeneration,
    formEpoch = registrationGeneration;
  const current = () => epoch === actionGeneration && formEpoch === registrationGeneration;
  registerBusy.value = true;
  try {
    const r = await servicePlatformApi.register({
      ...payload,
      hostId: 'local',
      confirmed: true,
    });
    if (!current()) return;
    registration.value = false;
    definition.value = {};
    batchNotice.value = r.warning || r.message || '启动定义已保存；服务尚未启动。';
    void refresh();
  } catch (e) {
    if (current()) registerError.value = e.message;
  } finally {
    if (current()) registerBusy.value = false;
  }
}
function stop() {
  detailGeneration++;
  actionGeneration++;
  pendingFavorites.value.clear();
  detailError.value = '';
  detailController?.abort();
  batchBusy.value = false;
  registerBusy.value = false;
  registration.value = false;
  definition.value = {};
  registrationGeneration++;
}
const off = onAuthEpochChange(() => {
  stop();
  detail.value = null;
  operations.value = [];
  selected.value = new Set();
  registration.value = false;
  definition.value = {};
  clearServiceReceipts();
});
onBeforeUnmount(() => {
  stop();
  off();
});
onDeactivated(() => { viewActive = false; stop(); });
onActivated(() => {
  viewActive = true;
  if (route.query.service) void selectService(String(route.query.service));
});
</script>
<style scoped>
.favorite-toggle { min-height: 32px; min-width: 32px; color: var(--color-status-warn); margin-right: 4px; }
.management-capability { display: block; max-width: 180px; font-size: 11px; line-height: 1.6; white-space: normal; }
.service-platform {
  gap: 14px;
}
.service-platform .platform-summary {
  margin: 4px 0 0;
}
.service-platform .runtime-strip {
  margin-bottom: 0;
}
.service-platform .platform-mode {
  margin: 0;
}
.service-platform .platform-filters {
  margin-bottom: 0;
}
.service-platform .platform-summary button {
  padding: 16px;
}
.service-platform .platform-summary strong {
  font-size: 27px;
  line-height: 1.5;
}

.platform-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 24px 0 16px;
}
.platform-summary button {
  border: 1px solid var(--line-subtle);
  background: var(--panel-surface);
  border-radius: 12px;
  padding: 20px;
  text-align: left;
}
.platform-summary button.selected {
  border-color: var(--color-status-ok);
}
.platform-summary span,
.platform-summary small {
  display: block;
  color: var(--text-soft);
  font-size: 12px;
}
.platform-summary strong {
  display: block;
  font-size: 30px;
  line-height: 1.7;
  font-weight: 550;
}
.platform-summary small {
  font-size: 11px;
}
.runtime-strip {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 24px;
}
.runtime-strip button {
  display: flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--line-subtle);
  border-radius: 7px;
  padding: 8px 10px;
  font-size: 11px;
}
.runtime-strip button > span:last-child {
  color: var(--text-soft);
}
.runtime-dot {
  width: 5px;
  height: 5px;
  background: var(--color-status-ok);
  border-radius: 50%;
}
.offline .runtime-dot {
  background: var(--text-soft);
}
.runtime-help {
  font-size: 12px;
  line-height: 1.8;
  margin-bottom: 20px;
}
.runtime-help h2 {
  font-size: 16px;
}
.runtime-help p {
  margin: 12px 0;
  color: var(--text-soft);
}
.runtime-help dl {
  display: grid;
  grid-template-columns: 150px 1fr;
  gap: 10px;
}
.runtime-help dd {
  overflow-wrap: anywhere;
}
.platform-mode {
  display: flex;
  gap: 20px;
  border-bottom: 1px solid var(--line-subtle);
  margin: 12px 0 20px;
}
.platform-mode button {
  padding: 12px 0;
  font-size: 13px;
  border-bottom: 2px solid transparent;
}
.platform-mode .active {
  border-color: var(--color-status-ok);
}
.platform-filters {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}
.platform-filters input {
  flex: 1;
  min-width: 220px;
}
.platform-filters select {
  width: auto;
  max-width: 180px;
}
.platform-workspace {
  display: grid;
  gap: 20px;
  align-items: start;
}
.platform-workspace.with-detail {
  grid-template-columns: minmax(0, 1fr) minmax(350px, 42%);
}
.service-directory {
  border: 1px solid var(--line-subtle);
  border-radius: 12px;
  min-width: 0;
  overflow: hidden;
}
.directory-caption {
  display: flex;
  justify-content: space-between;
  padding: 14px 18px;
  font-size: 11px;
  color: var(--text-soft);
  gap: 8px;
}
.service-table-wrap {
  overflow: auto;
}
.service-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  white-space: nowrap;
}
.service-table th,
.service-table td {
  padding: 14px 16px;
  text-align: left;
  border-bottom: 1px solid var(--line-subtle);
}
.service-table th {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-soft);
  background: var(--panel-surface);
}
.service-table tr.current {
  background: rgba(16, 185, 129, 0.06);
}
.service-table small {
  display: block;
  color: var(--text-soft);
  margin-top: 4px;
  max-width: 230px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.service-title {
  text-align: left;
  font-size: 13px;
  font-weight: 550;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  display: block;
}
.configuration-mode .with-detail .service-title {
  max-width: 180px;
}
.service-title:hover {
  color: var(--color-status-ok);
}
.runtime-badge {
  padding: 4px 6px;
  background: var(--panel-surface);
  border: 1px solid var(--line-subtle);
  border-radius: 5px;
  font-size: 10px;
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
.pagination {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 18px;
  padding: 16px;
  font-size: 12px;
}
.service-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px;
  padding: 16px;
}
.service-cards article {
  border: 1px solid var(--line-subtle);
  border-radius: 10px;
  padding: 16px;
}
.service-cards article > div {
  display: flex;
  gap: 10px;
  align-items: center;
  font-size: 11px;
  margin-bottom: 18px;
}
.service-cards .service-title {
  white-space: normal;
  overflow-wrap: anywhere;
}
.service-cards p {
  font-size: 11px;
  color: var(--text-soft);
  margin: 8px 0 20px;
}
.service-cards footer {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
}
.platform-empty {
  padding: 50px 20px;
  text-align: center;
  color: var(--text-soft);
  font-size: 13px;
}
.selection-bar {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 12px 16px;
  background: var(--panel-surface);
  border-radius: 9px;
  font-size: 12px;
  margin-bottom: 16px;
}
.notice,
.management-note {
  font-size: 12px;
  color: var(--text-soft);
  margin: 12px 0;
  line-height: 1.7;
}
.registration-form,
.registration-fields {
  display: grid;
  gap: 18px;
  min-width: 0;
  font-size: 13px;
}
.registration-field {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.registration-field .input {
  width: 100%;
  min-width: 0;
}
.registration-field small {
  margin-left: 8px;
  color: var(--text-soft);
  font-weight: normal;
}
.registration-intro {
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--bg-base);
  color: var(--text-soft);
  line-height: 1.8;
}
.registration-checkbox {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  line-height: 1.6;
}
.registration-checkbox input {
  margin-top: 4px;
  flex-shrink: 0;
}
.registration-form .field-hint {
  color: var(--text-soft);
  font-size: 12px;
  line-height: 1.7;
  margin-top: -10px;
}
.configuration-note {
  font-size: 12px;
  color: var(--text-soft);
  line-height: 1.8;
}
.platform-operations li {
  padding: 18px 0;
  border-bottom: 1px solid var(--line-subtle);
  display: flex;
  gap: 20px;
  flex-wrap: wrap;
  font-size: 12px;
}
.platform-operations p {
  width: 100%;
  color: var(--color-status-warn);
}
@media (max-width: 1200px) {
  .platform-workspace.with-detail {
    grid-template-columns: 1fr;
  }
  .platform-workspace.with-detail .service-detail {
    grid-row: 1;
  }
}
@media (max-width: 640px) {
  .platform-summary {
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .platform-summary button {
    padding: 14px;
  }
  .platform-summary strong {
    font-size: 26px;
  }
  .platform-filters {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .platform-filters input {
    grid-column: 1/-1;
    min-width: 0;
  }
  .platform-filters select {
    max-width: 100%;
    width: 100%;
  }
  .platform-summary small {
    display: none;
  }
  .runtime-help dl {
    grid-template-columns: 1fr;
  }
  .runtime-help dd {
    margin-bottom: 8px;
  }
  .service-table th,
  .service-table td {
    padding: 12px;
  }
  .selection-bar {
    flex-wrap: wrap;
  }
  .service-cards {
    grid-template-columns: 1fr;
  }
  .platform-mode {
    gap: 20px;
  }
  .directory-caption {
    flex-wrap: wrap;
  }
}
</style>

<template>
  <section class="service-configuration" :aria-label='tUi("服务配置")'>
    <div class="configuration-intro">
      <div>
        <h3>{{ tUi(access.source) }}</h3>
        <span>{{ tUi(access.label) }}</span>
      </div>
      <p>{{ tUi(access.hint) }}</p>
      <router-link
        v-if="service.projectId"
        class="btn-secondary btn-sm"
        :to="{ path: '/compose', query: { projectId: service.projectId, hostId: service.hostId, service: service.metadata.service || service.name, returnTo: projectReturnTo } }"
        >{{ tUi("打开 Compose 配置") }}</router-link
      >
      <button
        v-if="service.runtime === 'process' && service.capabilities.register"
        class="btn-primary btn-sm"
        @click="$emit('register', service)"
      > {{ tUi("登记启动定义") }} </button>
    </div>
    <dl v-if="fields.length" class="configuration-facts">
      <template v-for="field in fields" :key="field.label"
        ><dt>{{ tUi(field.label) }}</dt>
        <dd>{{ field.localized ? tUi(field.value) : field.value }}</dd></template
      >
    </dl>
    <section v-if="service.metadata.definition" class="configuration-section">
      <h4>{{ tUi("启动定义") }}</h4>
      <dl class="configuration-facts">
        <template v-for="field in definitionFields" :key="field.label"
          ><dt>{{ tUi(field.label) }}</dt>
          <dd>{{ field.localized ? tUi(field.value) : field.value }}</dd></template
        >
      </dl>
    </section>
    <section v-for="container in service.metadata.details || []" :key="container.id" class="configuration-section">
      <h4>{{ container.name?.replace(/^\//, '') || tUi("容器") }}</h4>
      <dl class="configuration-facts">
        <dt>{{ tUi("镜像") }}</dt>
        <dd>{{ container.image }}</dd>
        <dt>{{ tUi("网络") }}</dt>
        <dd>{{ container.networks?.join('、') || tUi("未提供") }}</dd>
        <dt>{{ tUi("环境变量名称") }}</dt>
        <dd>{{ container.environmentKeys?.join('、') || tUi("未设置") }}</dd>
      </dl>
      <ul v-if="container.mounts?.length" class="configuration-mounts" :aria-label='tUi("容器挂载")'>
        <li v-for="(mount, index) in container.mounts" :key="index">
          <span
            >{{ mount.type === 'volume' ? tUi("数据卷") : mount.type === 'bind' ? tUi("目录挂载") : mount.type }} ·
            {{ mount.readOnly ? tUi("只读") : tUi("可读写") }}</span
          ><code>{{ mount.source }}</code
          ><span
            >{{ tUi("挂载至") }} <code>{{ mount.target }}</code></span
          >
        </li>
      </ul>
    </section>
    <p class="configuration-privacy">{{ tUi("环境变量值和敏感命令参数已隐藏。未采集到的信息不会当作空配置。") }}</p>
  </section>
</template>
<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { computed } from 'vue';
import { configurationAccess, scopeLabels } from '../../lib/service-configuration.js';
const props = defineProps({ service: { type: Object, required: true } });
defineEmits(['register']);
const projectReturnTo = computed(() => '/services?' + new URLSearchParams({hostId:props.service.hostId,service:props.service.metadata.service || props.service.name}).toString());
const access = computed(() => configurationAccess(props.service));
const fieldLabels = {
  scope: '服务范围',
  unit: '单元名称',
  unitFile: '单元文件',
  configPath: '配置文件',
  device: '网络设备',
  restartPolicy: '重启策略',
  cwd: '工作目录',
  command: '脱敏命令',
  executable: '可执行文件',
  ppid: '父进程 PID',
  uid: '运行用户 UID',
  image: '镜像',
  application: '应用识别',
};
const policies = {
  no: '不自动重启',
  always: '总是重启',
  'on-failure': '失败时重启',
  'on-abnormal': '异常时重启',
  'unless-stopped': '除手动停止外自动重启',
};
const fields = computed(() =>
  Object.entries(fieldLabels)
    .filter(
      ([key]) =>
        props.service.metadata[key] !== undefined &&
        props.service.metadata[key] !== null &&
        props.service.metadata[key] !== ''
    )
    .map(([key, label]) => ({
      label,
      localized: ['scope','restartPolicy'].includes(key),
      value:
        key === 'scope'
          ? scopeLabels[props.service.metadata[key]] || props.service.metadata[key]
          : key === 'restartPolicy'
            ? policies[props.service.metadata[key]] || props.service.metadata[key]
            : props.service.metadata[key],
    }))
);
const definitionFields = computed(() => {
  const d = props.service.metadata.definition;
  return d
    ? [
        { label: '服务名称', value: d.name },
        { label: '可执行文件', value: d.executable },
        { label: '参数数量', value: d.argumentCount },
        { label: '工作目录', value: d.cwd },
        { label: '失败时重启', localized: true, value: d.restart ? '开启' : '关闭' },
        { label: '环境变量名称', value: d.environmentKeys?.join('、') || '未设置' },
      ]
    : [];
});
</script>
<style scoped>
.service-configuration {
  display: grid;
  gap: 22px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.8;
}
.configuration-intro {
  padding: 16px;
  background: var(--bg-base);
  border: 1px solid var(--line-subtle);
  border-radius: 10px;
}
.configuration-intro > div {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  justify-content: space-between;
}
.configuration-intro h3,
.configuration-section h4 {
  font-weight: 600;
  font-size: 13px;
}
.configuration-intro span,
.configuration-intro p,
.configuration-privacy,
dt {
  color: var(--text-soft);
}
.configuration-intro p {
  margin: 8px 0 12px;
}
.configuration-facts {
  display: grid;
  grid-template-columns: 100px minmax(0, 1fr);
  gap: 12px 16px;
}
.configuration-facts dd,
code {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.configuration-section h4 {
  margin-bottom: 14px;
  overflow-wrap: anywhere;
}
.configuration-mounts {
  display: grid;
  gap: 10px;
  margin-top: 16px;
}
.configuration-mounts li {
  display: grid;
  gap: 4px;
  padding: 12px;
  border: 1px solid var(--line-subtle);
  border-radius: 8px;
}
@media (max-width: 600px) {
  .configuration-facts {
    grid-template-columns: 82px minmax(0, 1fr);
    gap: 12px;
  }
}
</style>

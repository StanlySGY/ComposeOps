export const scopeLabels = { user: '用户级', system: '系统级', host: '本机' };
export const sourceLabels = {
  'docker-api': 'Docker 引擎',
  docker: 'Docker 引擎',
  systemd: '系统服务管理器',
  process: '进程信息',
  proc: '进程信息',
  '/proc': '进程信息',
  pm2: 'PM2 进程管理器',
  supervisor: 'Supervisor 进程管理器',
  openvpn3: 'OpenVPN 3 会话',
};
export const relationshipLabels = { requires: '依赖服务', depends_on: '启动依赖', parent: '父进程' };

export function configurationAccess(service) {
  if (service.projectId)
    return {
      source: 'Compose 文件',
      label: service.capabilities.configure ? '进入文件编辑器' : '查看项目配置',
      hint: '在 Compose 编辑器中查看文件、环境变量与变更。能否保存取决于项目挂载和节点权限。',
    };
  if (service.metadata.definition)
    return {
      source: '已登记启动定义',
      label: '查看启动定义',
      hint: '已登记为用户级系统服务；本页展示脱敏定义，修改请使用原生 unit 文件。',
    };
  if (service.runtime === 'systemd')
    return {
      source: 'systemd 单元文件',
      label: '查看原生配置',
      hint: '展示 unit 文件位置与运行策略。修改使用宿主机的 systemd 配置入口，本页只读。',
    };
  if (service.runtime === 'process')
    return {
      source: '进程运行信息',
      label: service.capabilities.register ? '可登记启动定义' : '仅观察',
      hint: '已发现进程不等于已有启动定义。登记需要明确填写参数，不会接管或重启当前进程。',
    };
  return {
    source: service.runtime === 'docker' ? '容器创建配置' : '原生运行时配置',
    label: '只读查看',
    hint: '保留原生管理器的配置方式；当前入口只展示可读取的运行信息。',
  };
}

export function parseServiceDefinition(definition) {
  const name = String(definition.name || '').trim(),
    cwd = String(definition.cwd || '').trim();
  if (!name) throw new Error('请填写服务名称');
  let argv, environment;
  try {
    argv = JSON.parse(definition.argv);
  } catch {
    throw new Error('启动参数格式有误，请填写 JSON 字符串数组，例如 ["/usr/bin/node", "/opt/app/server.js"]');
  }
  if (
    !Array.isArray(argv) ||
    !argv.length ||
    argv.some((value) => typeof value !== 'string' || /[\0\r\n]/.test(value)) ||
    !argv[0].startsWith('/')
  )
    throw new Error('启动参数必须是字符串数组，第一项必须是可执行文件的绝对路径');
  if (!cwd.startsWith('/') || /[\0\r\n]/.test(cwd)) throw new Error('请填写工作目录的绝对路径，例如 /opt/app');
  try {
    environment = JSON.parse(definition.environment || '{}');
  } catch {
    throw new Error('环境变量格式有误，请填写 JSON 对象，例如 {"APP_ENV":"production"}');
  }
  if (
    !environment ||
    Array.isArray(environment) ||
    typeof environment !== 'object' ||
    Object.entries(environment).some(
      ([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string'
    )
  )
    throw new Error('环境变量须为名称与字符串值组成的 JSON 对象');
  return { ...definition, name, cwd, argv, environment };
}

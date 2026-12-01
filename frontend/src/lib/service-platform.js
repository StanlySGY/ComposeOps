export const runtimeLabels = {
  docker: 'Docker',
  systemd: 'Systemd',
  process: '普通进程',
  pm2: 'PM2',
  supervisor: 'Supervisor',
  host: '宿主连接器',
  openvpn3: 'OpenVPN 3',
};
export const statusLabels = {
  running: '运行中',
  stopped: '已停止',
  paused: '已暂停',
  failed: '故障',
  degraded: '异常',
  unknown: '待确认',
  transitioning: '切换中',
};
export const bytes = (n) =>
  Number.isFinite(n) ? (n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(1) + ' GB' : (n / 1024 ** 2).toFixed(1) + ' MB') : '—';
export const cpu = (n) => (Number.isFinite(n) ? n.toFixed(1) + '%' : '—');
export const stateTone = (s) => (s === 'running' ? 'ok' : ['failed', 'degraded'].includes(s) ? 'warn' : 'muted');

export const operationLabels = { start: '启动', stop: '停止', restart: '重启', pause: '暂停', resume: '恢复', reload: '重载配置', enable: '启用开机启动', disable: '关闭开机启动' };
export const lifecycleActions = Object.keys(operationLabels);
export const operationStatusLabels = {
  succeeded: '验收通过',
  failed: '失败',
  unverified: '未通过验收',
  outcome_unknown: '结果待核对',
  reconciled_unknown: '已人工核对',
  closed_not_dispatched: '已关闭，未派发',
};
export const categoryLabels = {
  compose: 'Compose 服务',
  container: '独立容器',
  service: '原生服务',
  process: '普通进程',
  vpn: 'VPN 会话',
};

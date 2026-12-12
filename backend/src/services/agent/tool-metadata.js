/**
 * Tool Metadata Enhancement
 * 
 * 为工具注册表扩展丰富元数据：icon、docUrl、exampleUsage、relatedTools、tags
 * 支持前端工具选择器展示分组+搜索+收藏，以及 MCP server 作为外部 toolset provider。
 * 
 * 参考: HolmesGPT Toolset Plugin Architecture (50+ toolsets, dynamic discovery)
 */

/** 工具元数据注册表 — 覆盖全部 114 个已注册工具 */
const TOOL_METADATA = {
  // === Compose 操作 ===
  'compose.up': {
    icon: 'play-circle',
    docUrl: '/docs/tools/compose-up',
    exampleUsage: '启动 nginx 和 postgres 服务',
    relatedTools: ['compose.stop', 'compose.restart', 'compose.ps'],
    tags: ['写操作', 'compose', '生命周期'],
    criticality: 'medium',
  },
  'compose.stop': {
    icon: 'square',
    docUrl: '/docs/tools/compose-stop',
    exampleUsage: '停止名为 web 的服务',
    relatedTools: ['compose.up', 'compose.restart'],
    tags: ['写操作', 'compose', '生命周期'],
    criticality: 'medium',
  },
  'compose.restart': {
    icon: 'refresh-cw',
    docUrl: '/docs/tools/compose-restart',
    exampleUsage: '重启所有服务并验证健康检查',
    relatedTools: ['compose.up', 'compose.stop', 'compose.ps'],
    tags: ['写操作', 'compose', '生命周期'],
    criticality: 'medium',
  },
  'compose.pull': {
    icon: 'download',
    docUrl: '/docs/tools/compose-pull',
    exampleUsage: '拉取最新镜像并重启服务',
    relatedTools: ['compose.up', 'compose.restart'],
    tags: ['写操作', 'compose', '镜像'],
    criticality: 'medium',
  },
  'compose.ps': {
    icon: 'list',
    docUrl: '/docs/tools/compose-ps',
    exampleUsage: '查看当前运行中的容器状态',
    relatedTools: ['compose.up', 'compose.stop'],
    tags: ['查询', 'compose', '只读'],
  },
  'compose.logs': {
    icon: 'file-text',
    docUrl: '/docs/tools/compose-logs',
    exampleUsage: '查看 web 服务最近 200 行日志',
    relatedTools: ['compose.ps', 'diagnostic.probe'],
    tags: ['查询', '日志', '只读'],
  },
  'compose.scale': {
    icon: 'maximize',
    docUrl: '/docs/tools/compose-scale',
    exampleUsage: '将 web 服务扩展到 3 个副本',
    relatedTools: ['compose.up', 'compose.stop'],
    tags: ['写操作', 'compose', '扩缩容'],
    criticality: 'medium',
  },
  'compose.exec': {
    icon: 'terminal',
    docUrl: '/docs/tools/compose-exec',
    exampleUsage: '在 postgres 容器中执行 psql 命令',
    relatedTools: ['compose.ps', 'diagnostic.probe'],
    tags: ['写操作', 'compose', '调试'],
    criticality: 'high',
  },
  'compose.generate': {
    icon: 'sparkles',
    docUrl: '/docs/tools/compose-generate',
    exampleUsage: '根据描述生成 Compose YAML 配置',
    relatedTools: ['config.preview', 'config.validate'],
    tags: ['写操作', 'compose', '生成'],
    criticality: 'low',
  },
  // === 服务与容器 ===
  'service.discover': {
    icon: 'search',
    docUrl: '/docs/tools/service-discover',
    exampleUsage: '发现局域网中的服务端口',
    relatedTools: ['service.inspect', 'project.discover'],
    tags: ['查询', '服务发现', '只读'],
  },
  'service.inspect': {
    icon: 'eye',
    docUrl: '/docs/tools/service-inspect',
    exampleUsage: '检查 nginx 容器的详细配置',
    relatedTools: ['service.logs', 'diagnostic.probe'],
    tags: ['查询', '服务', '只读'],
  },
  'service.logs': {
    icon: 'file-text',
    docUrl: '/docs/tools/service-logs',
    exampleUsage: '查看容器最近 500 行日志',
    relatedTools: ['compose.logs', 'diagnostic.probe'],
    tags: ['查询', '日志', '只读'],
  },
  'service.operations': {
    icon: 'settings',
    docUrl: '/docs/tools/service-operations',
    exampleUsage: '获取服务可用操作列表',
    relatedTools: ['service.operate'],
    tags: ['查询', '服务', '只读'],
  },
  'service.operate': {
    icon: 'play-circle',
    docUrl: '/docs/tools/service-operate',
    exampleUsage: '对容器执行重启操作',
    relatedTools: ['service.operations', 'compose.restart'],
    tags: ['写操作', '服务', '生命周期'],
    criticality: 'medium',
  },
  // === 节点与项目管理 ===
  'host.list': {
    icon: 'server',
    docUrl: '/docs/tools/host-list',
    exampleUsage: '列出所有已配置的 Docker 节点',
    relatedTools: ['host.ping', 'project.discover'],
    tags: ['查询', '节点', '只读'],
  },
  'host.ping': {
    icon: 'wifi',
    docUrl: '/docs/tools/host-ping',
    exampleUsage: '检查本地 Docker 节点连通性',
    relatedTools: ['host.list'],
    tags: ['查询', '节点', '只读'],
  },
  'host.save': {
    icon: 'save',
    docUrl: '/docs/tools/host-save',
    exampleUsage: '添加新的远程 SSH 节点',
    relatedTools: ['host.list', 'host.delete'],
    tags: ['写操作', '节点', '管理'],
    criticality: 'medium',
  },
  'host.delete': {
    icon: 'trash-2',
    docUrl: '/docs/tools/host-delete',
    exampleUsage: '删除已废弃的节点配置',
    relatedTools: ['host.list', 'host.save'],
    tags: ['写操作', '节点', '管理'],
    criticality: 'high',
  },
  'project.discover': {
    icon: 'compass',
    docUrl: '/docs/tools/project-discover',
    exampleUsage: '扫描本地目录发现 Compose 项目',
    relatedTools: ['project.manage', 'compose.ps'],
    tags: ['查询', '项目', '只读'],
  },
  'project.manage': {
    icon: 'folder-cog',
    docUrl: '/docs/tools/project-manage',
    exampleUsage: '注册新项目到管理列表',
    relatedTools: ['project.discover', 'host.list'],
    tags: ['写操作', '项目', '管理'],
    criticality: 'medium',
  },
  'group.list': {
    icon: 'layers',
    docUrl: '/docs/tools/group-list',
    exampleUsage: '列出所有节点分组',
    relatedTools: ['group.save', 'group.delete'],
    tags: ['查询', '分组', '只读'],
  },
  'group.save': {
    icon: 'save',
    docUrl: '/docs/tools/group-save',
    exampleUsage: '创建新的节点分组',
    relatedTools: ['group.list', 'group.assign'],
    tags: ['写操作', '分组', '管理'],
    criticality: 'low',
  },
  'group.delete': {
    icon: 'trash-2',
    docUrl: '/docs/tools/group-delete',
    exampleUsage: '删除不再使用的分组',
    relatedTools: ['group.list', 'group.save'],
    tags: ['写操作', '分组', '管理'],
    criticality: 'medium',
  },
  'group.assign': {
    icon: 'link',
    docUrl: '/docs/tools/group-assign',
    exampleUsage: '将节点分配到指定分组',
    relatedTools: ['group.list', 'group.save'],
    tags: ['写操作', '分组', '管理'],
    criticality: 'low',
  },
  // === SRE 可靠性 ===
  'sre.context': {
    icon: 'clipboard-list',
    docUrl: '/docs/tools/sre-context',
    exampleUsage: '获取当前 SRE 工作上下文',
    relatedTools: ['sre.profile.save', 'sre.change.review'],
    tags: ['查询', 'SRE', '只读'],
  },
  'sre.profile.save': {
    icon: 'save',
    docUrl: '/docs/tools/sre-profile-save',
    exampleUsage: '保存应用可靠性画像',
    relatedTools: ['sre.context', 'sre.onboarding.save'],
    tags: ['写操作', 'SRE', '配置'],
    criticality: 'low',
  },
  'sre.profile.pause': {
    icon: 'pause-circle',
    docUrl: '/docs/tools/sre-profile-pause',
    exampleUsage: '暂停可靠性画像采集',
    relatedTools: ['sre.profile.save'],
    tags: ['写操作', 'SRE', '控制'],
    criticality: 'low',
  },
  'sre.onboarding.save': {
    icon: 'save',
    docUrl: '/docs/tools/sre-onboarding-save',
    exampleUsage: '保存应用接入配置草稿',
    relatedTools: ['sre.onboarding.apply', 'sre.context'],
    tags: ['写操作', 'SRE', '配置'],
    criticality: 'low',
  },
  'sre.onboarding.apply': {
    icon: 'check-circle',
    docUrl: '/docs/tools/sre-onboarding-apply',
    exampleUsage: '应用接入配置到目标项目',
    relatedTools: ['sre.onboarding.save', 'sre.change.apply'],
    tags: ['写操作', 'SRE', '部署'],
    criticality: 'medium',
  },
  'sre.change.review': {
    icon: 'file-search',
    docUrl: '/docs/tools/sre-change-review',
    exampleUsage: '审查变更计划的风险项',
    relatedTools: ['sre.change.apply', 'sre.release.review'],
    tags: ['查询', 'SRE', '审批'],
  },
  'sre.release.review': {
    icon: 'package-check',
    docUrl: '/docs/tools/sre-release-review',
    exampleUsage: '审查多服务发布方案',
    relatedTools: ['sre.release.apply', 'sre.change.review'],
    tags: ['查询', 'SRE', '审批'],
  },
  'sre.change.apply': {
    icon: 'play-circle',
    docUrl: '/docs/tools/sre-change-apply',
    exampleUsage: '执行已审批的变更',
    relatedTools: ['sre.change.review', 'sre.change.cancel'],
    tags: ['写操作', 'SRE', '部署'],
    criticality: 'high',
  },
  'sre.release.apply': {
    icon: 'rocket',
    docUrl: '/docs/tools/sre-release-apply',
    exampleUsage: '执行多服务发布流程',
    relatedTools: ['sre.release.review', 'sre.business.backup'],
    tags: ['写操作', 'SRE', '发布'],
    criticality: 'critical',
  },
  'sre.change.cancel': {
    icon: 'x-circle',
    docUrl: '/docs/tools/sre-change-cancel',
    exampleUsage: '取消进行中的变更',
    relatedTools: ['sre.change.apply'],
    tags: ['写操作', 'SRE', '控制'],
    criticality: 'medium',
  },
  'sre.business.candidates': {
    icon: 'database',
    docUrl: '/docs/tools/sre-business-candidates',
    exampleUsage: '列出可备份的业务数据库',
    relatedTools: ['sre.business.backup', 'sre.business.plan'],
    tags: ['查询', 'SRE', '备份'],
  },
  'sre.business.plan': {
    icon: 'file-text',
    docUrl: '/docs/tools/sre-business-plan',
    exampleUsage: '制定业务恢复演练计划',
    relatedTools: ['sre.business.backup', 'sre.business.restore'],
    tags: ['写操作', 'SRE', '备份'],
    criticality: 'medium',
  },
  'sre.business.pause': {
    icon: 'pause-circle',
    docUrl: '/docs/tools/sre-business-pause',
    exampleUsage: '暂停业务恢复演练',
    relatedTools: ['sre.business.plan'],
    tags: ['写操作', 'SRE', '控制'],
    criticality: 'low',
  },
  'sre.business.backup': {
    icon: 'hard-drive',
    docUrl: '/docs/tools/sre-business-backup',
    exampleUsage: '执行业务数据库备份',
    relatedTools: ['sre.business.restore', 'backup.trigger'],
    tags: ['写操作', 'SRE', '备份'],
    criticality: 'high',
  },
  'sre.business.restore': {
    icon: 'rotate-ccw',
    docUrl: '/docs/tools/sre-business-restore',
    exampleUsage: '从备份恢复业务数据库',
    relatedTools: ['sre.business.backup', 'sre.business.plan'],
    tags: ['写操作', 'SRE', '恢复'],
    criticality: 'critical',
  },
  'sre.operation': {
    icon: 'activity',
    docUrl: '/docs/tools/sre-operation',
    exampleUsage: '执行 SRE 运维操作',
    relatedTools: ['sre.context', 'sre.change.apply'],
    tags: ['写操作', 'SRE', '运维'],
    criticality: 'high',
  },
  'sre.business.list': {
    icon: 'list',
    docUrl: '/docs/tools/sre-business-list',
    exampleUsage: '列出所有业务恢复记录',
    relatedTools: ['sre.business.candidates'],
    tags: ['查询', 'SRE', '只读'],
  },
  // === 配置管理 ===
  'config.inspect': {
    icon: 'search',
    docUrl: '/docs/tools/config-inspect',
    exampleUsage: '检查项目的 Compose 配置内容',
    relatedTools: ['config.preview', 'config.validate'],
    tags: ['查询', '配置', '只读'],
  },
  'config.preview': {
    icon: 'eye',
    docUrl: '/docs/tools/config-preview',
    exampleUsage: '预览配置变更的 diff',
    relatedTools: ['config.propose', 'config.edit'],
    tags: ['查询', '配置', '只读'],
  },
  'config.validate': {
    icon: 'check-circle',
    docUrl: '/docs/tools/config-validate',
    exampleUsage: '验证 Compose 配置语法正确性',
    relatedTools: ['config.inspect', 'config.propose'],
    tags: ['查询', '配置', '只读'],
  },
  'config.propose': {
    icon: 'file-plus',
    docUrl: '/docs/tools/config-propose',
    exampleUsage: '提交配置变更提案',
    relatedTools: ['config.edit', 'config.preview'],
    tags: ['写操作', '配置', '审批'],
    criticality: 'medium',
  },
  'config.edit': {
    icon: 'edit',
    docUrl: '/docs/tools/config-edit',
    exampleUsage: '直接编辑项目配置文件',
    relatedTools: ['config.preview', 'config.rollback'],
    tags: ['写操作', '配置', '编辑'],
    criticality: 'high',
  },
  'config.rollback': {
    icon: 'rotate-ccw',
    docUrl: '/docs/tools/config-rollback',
    exampleUsage: '回滚到上一个配置版本',
    relatedTools: ['config.edit', 'config.diff'],
    tags: ['写操作', '配置', '恢复'],
    criticality: 'high',
  },
  'config.diff': {
    icon: 'git-compare',
    docUrl: '/docs/tools/config-diff',
    exampleUsage: '比较当前与历史配置的差异',
    relatedTools: ['config.inspect', 'config.rollback'],
    tags: ['查询', '配置', '只读'],
  },
  'environment.get': {
    icon: 'key',
    docUrl: '/docs/tools/environment-get',
    exampleUsage: '获取项目环境变量列表',
    relatedTools: ['environment.set', 'config.inspect'],
    tags: ['查询', '配置', '只读'],
  },
  'environment.set': {
    icon: 'save',
    docUrl: '/docs/tools/environment-set',
    exampleUsage: '设置或修改环境变量值',
    relatedTools: ['environment.get', 'config.edit'],
    tags: ['写操作', '配置', '编辑'],
    criticality: 'high',
  },
  'volume.mount': {
    icon: 'hard-drive',
    docUrl: '/docs/tools/volume-mount',
    exampleUsage: '为服务挂载新的数据卷',
    relatedTools: ['volume.backup', 'config.inspect'],
    tags: ['写操作', '存储', '配置'],
    criticality: 'medium',
  },
  // === 诊断与安全 ===
  'diagnostic.probe': {
    icon: 'stethoscope',
    docUrl: '/docs/tools/diagnostic-probe',
    exampleUsage: '检查容器的磁盘使用率和网络连接',
    relatedTools: ['logs.tail', 'containers.inspect'],
    tags: ['诊断', '只读', '安全'],
  },
  'diagnostic.analyze': {
    icon: 'bar-chart-2',
    docUrl: '/docs/tools/diagnostic-analyze',
    exampleUsage: '分析诊断结果并给出建议',
    relatedTools: ['diagnostic.probe', 'event.diagnose'],
    tags: ['查询', '诊断', '只读'],
  },
  'network.inspect': {
    icon: 'globe',
    docUrl: '/docs/tools/network-inspect',
    exampleUsage: '检查 Docker 网络配置和连通性',
    relatedTools: ['diagnostic.probe', 'service.inspect'],
    tags: ['查询', '网络', '只读'],
  },
  'security.audit': {
    icon: 'shield',
    docUrl: '/docs/tools/security-audit',
    exampleUsage: '审计项目安全配置和权限',
    relatedTools: ['diagnostic.probe', 'config.inspect'],
    tags: ['查询', '安全', '只读'],
  },
  // === 维护与监控 ===
  'server.inspect': {
    icon: 'monitor',
    docUrl: '/docs/tools/server-inspect',
    exampleUsage: '检查服务器系统信息和资源使用',
    relatedTools: ['maintenance.clean', 'metrics.query'],
    tags: ['查询', '维护', '只读'],
  },
  'server.command': {
    icon: 'terminal',
    docUrl: '/docs/tools/server-command',
    exampleUsage: '在服务器上执行诊断命令',
    relatedTools: ['server.inspect', 'diagnostic.probe'],
    tags: ['写操作', '维护', '调试'],
    criticality: 'high',
  },
  'alert.create': {
    icon: 'bell-plus',
    docUrl: '/docs/tools/alert-create',
    exampleUsage: '创建新的告警规则',
    relatedTools: ['alert.list', 'alert.delete'],
    tags: ['写操作', '告警', '配置'],
    criticality: 'medium',
  },
  'maintenance.inspect': {
    icon: 'search',
    docUrl: '/docs/tools/maintenance-inspect',
    exampleUsage: '检查可清理的磁盘资源',
    relatedTools: ['maintenance.clean', 'server.inspect'],
    tags: ['查询', '维护', '只读'],
  },
  'maintenance.clean': {
    icon: 'trash-2',
    docUrl: '/docs/tools/maintenance-clean',
    exampleUsage: '清理 Docker 悬空镜像和容器',
    relatedTools: ['maintenance.inspect', 'maintenance.update'],
    tags: ['写操作', '维护', '清理'],
    criticality: 'medium',
  },
  'maintenance.update': {
    icon: 'refresh-cw',
    docUrl: '/docs/tools/maintenance-update',
    exampleUsage: '更新系统包和 Docker 版本',
    relatedTools: ['maintenance.clean', 'server.inspect'],
    tags: ['写操作', '维护', '更新'],
    criticality: 'high',
  },
  'metrics.query': {
    icon: 'trending-up',
    docUrl: '/docs/tools/metrics-query',
    exampleUsage: '查询容器资源使用指标',
    relatedTools: ['server.inspect', 'alert.list'],
    tags: ['查询', '监控', '只读'],
  },
  'alert.configure': {
    icon: 'settings',
    docUrl: '/docs/tools/alert-configure',
    exampleUsage: '配置告警通知渠道',
    relatedTools: ['alert.create', 'alert.list'],
    tags: ['写操作', '告警', '配置'],
    criticality: 'medium',
  },
  'alert.list': {
    icon: 'bell',
    docUrl: '/docs/tools/alert-list',
    exampleUsage: '列出所有告警规则和触发记录',
    relatedTools: ['alert.create', 'alert.delete'],
    tags: ['查询', '告警', '只读'],
  },
  'alert.delete': {
    icon: 'trash-2',
    docUrl: '/docs/tools/alert-delete',
    exampleUsage: '删除不再需要的告警规则',
    relatedTools: ['alert.list', 'alert.create'],
    tags: ['写操作', '告警', '管理'],
    criticality: 'medium',
  },
  'backup.trigger': {
    icon: 'hard-drive',
    docUrl: '/docs/tools/backup-trigger',
    exampleUsage: '触发 opsdash-data 卷的即时备份',
    relatedTools: ['backup.list', 'backup.restore'],
    tags: ['写操作', '备份', '存储'],
    criticality: 'medium',
  },
  'notification.test': {
    icon: 'send',
    docUrl: '/docs/tools/notification-test',
    exampleUsage: '发送测试通知验证渠道配置',
    relatedTools: ['alert.configure'],
    tags: ['查询', '告警', '只读'],
  },
  'performance.baseline': {
    icon: 'activity',
    docUrl: '/docs/tools/performance-baseline',
    exampleUsage: '采集系统性能基线数据',
    relatedTools: ['metrics.query', 'server.inspect'],
    tags: ['查询', '监控', '只读'],
  },
  // === 定时任务 ===
  'cron.create': {
    icon: 'clock',
    docUrl: '/docs/tools/cron-create',
    exampleUsage: '创建每天凌晨2点的数据库备份任务',
    relatedTools: ['cron.edit', 'cron.delete', 'cron.list'],
    tags: ['写操作', '定时', '自动化'],
    criticality: 'medium',
  },
  'cron.list': {
    icon: 'list',
    docUrl: '/docs/tools/cron-list',
    exampleUsage: '列出所有定时任务及其状态',
    relatedTools: ['cron.create', 'cron.edit'],
    tags: ['查询', '定时', '只读'],
  },
  'cron.edit': {
    icon: 'edit',
    docUrl: '/docs/tools/cron-edit',
    exampleUsage: '修改备份任务的执行时间为每天3点',
    relatedTools: ['cron.create', 'cron.delete'],
    tags: ['写操作', '定时', '自动化'],
    criticality: 'medium',
  },
  'cron.delete': {
    icon: 'trash-2',
    docUrl: '/docs/tools/cron-delete',
    exampleUsage: '删除不再需要的定时任务',
    relatedTools: ['cron.list', 'cron.create'],
    tags: ['写操作', '定时', '管理'],
    criticality: 'medium',
  },
  'cron.reconcile': {
    icon: 'check-circle',
    docUrl: '/docs/tools/cron-reconcile',
    exampleUsage: '核对并修复 cron 执行状态',
    relatedTools: ['cron.list', 'cron.edit'],
    tags: ['写操作', '定时', '维护'],
    criticality: 'high',
  },
  // === 存储与卷 ===
  'volume.backup': {
    icon: 'hard-drive',
    docUrl: '/docs/tools/volume-backup',
    exampleUsage: '备份指定 Docker 命名卷',
    relatedTools: ['volume.restore', 'backup.trigger'],
    tags: ['写操作', '存储', '备份'],
    criticality: 'high',
  },
  'volume.restore': {
    icon: 'rotate-ccw',
    docUrl: '/docs/tools/volume-restore',
    exampleUsage: '从备份归档恢复数据卷',
    relatedTools: ['volume.backup', 'volume.verify'],
    tags: ['写操作', '存储', '恢复'],
    criticality: 'critical',
  },
  'volume.verify': {
    icon: 'check-circle',
    docUrl: '/docs/tools/volume-verify',
    exampleUsage: '验证备份归档的完整性',
    relatedTools: ['volume.backup', 'volume.restore'],
    tags: ['查询', '存储', '只读'],
  },
  'volume.list_backups': {
    icon: 'list',
    docUrl: '/docs/tools/volume-list-backups',
    exampleUsage: '列出所有可用卷备份',
    relatedTools: ['volume.backup', 'volume.restore'],
    tags: ['查询', '存储', '只读'],
  },
  'storage.analyze': {
    icon: 'hard-drive',
    docUrl: '/docs/tools/storage-analyze',
    exampleUsage: '分析磁盘使用情况和容量预算',
    relatedTools: ['server.inspect', 'maintenance.clean'],
    tags: ['查询', '存储', '只读'],
  },
  // === 事件管理 ===
  'event.list': {
    icon: 'list',
    docUrl: '/docs/tools/event-list',
    exampleUsage: '列出系统事件和告警记录',
    relatedTools: ['event.update', 'event.diagnose'],
    tags: ['查询', '事件', '只读'],
  },
  'event.update': {
    icon: 'edit',
    docUrl: '/docs/tools/event-update',
    exampleUsage: '更新事件处理状态',
    relatedTools: ['event.list', 'event.diagnose'],
    tags: ['写操作', '事件', '管理'],
    criticality: 'low',
  },
  'event.diagnose': {
    icon: 'stethoscope',
    docUrl: '/docs/tools/event-diagnose',
    exampleUsage: '对异常事件进行根因分析',
    relatedTools: ['event.list', 'diagnostic.analyze'],
    tags: ['查询', '事件', '诊断'],
  },
  // === 上下文与联网 ===
  'project.list_managed': {
    icon: 'folder-open',
    docUrl: '/docs/tools/project-list-managed',
    exampleUsage: '列出所有已纳管的项目',
    relatedTools: ['project.detail', 'compose.ps'],
    tags: ['查询', '项目', '只读'],
  },
  'web.search': {
    icon: 'globe',
    docUrl: '/docs/tools/web-search',
    exampleUsage: '搜索 Docker Compose 最佳实践',
    relatedTools: ['web.open'],
    tags: ['联网', '搜索', '只读'],
  },
  'web.open': {
    icon: 'external-link',
    docUrl: '/docs/tools/web-open',
    exampleUsage: '在浏览器中打开指定 URL',
    relatedTools: ['web.search'],
    tags: ['联网', '浏览', '只读'],
  },
  'web.interact': {
    icon: 'mouse-pointer',
    docUrl: '/docs/tools/web-interact',
    exampleUsage: '与网页进行交互操作',
    relatedTools: ['web.open', 'web.search'],
    tags: ['联网', '交互', '写操作'],
    criticality: 'medium',
  },
  // === 应用市场 ===
  'app.list': {
    icon: 'shopping-bag',
    docUrl: '/docs/tools/app-list',
    exampleUsage: '列出已安装的应用模板',
    relatedTools: ['app.deploy', 'app.discover'],
    tags: ['查询', '应用', '只读'],
  },
  'app.deploy': {
    icon: 'download-cloud',
    docUrl: '/docs/tools/app-deploy',
    exampleUsage: '从模板部署新应用',
    relatedTools: ['app.list', 'compose.up'],
    tags: ['写操作', '应用', '部署'],
    criticality: 'high',
  },
  'app.discover': {
    icon: 'search',
    docUrl: '/docs/tools/app-discover',
    exampleUsage: '在市场中搜索应用模板',
    relatedTools: ['app.deploy', 'web.search'],
    tags: ['查询', '应用', '只读'],
  },
  'app.save': {
    icon: 'save',
    docUrl: '/docs/tools/app-save',
    exampleUsage: '保存自定义应用模板',
    relatedTools: ['app.list', 'app.update'],
    tags: ['写操作', '应用', '管理'],
    criticality: 'medium',
  },
  'app.update': {
    icon: 'edit',
    docUrl: '/docs/tools/app-update',
    exampleUsage: '更新已安装应用的配置',
    relatedTools: ['app.save', 'compose.restart'],
    tags: ['写操作', '应用', '管理'],
    criticality: 'medium',
  },
  'app.remove': {
    icon: 'trash-2',
    docUrl: '/docs/tools/app-remove',
    exampleUsage: '卸载并清理应用资源',
    relatedTools: ['app.list', 'compose.down'],
    tags: ['写操作', '应用', '管理'],
    criticality: 'high',
  },
  // === 记忆系统 ===
  'memory.search': {
    icon: 'brain',
    docUrl: '/docs/tools/memory-search',
    exampleUsage: '回忆之前关于 nginx 配置的经验',
    relatedTools: ['memory.save', 'memory.delete'],
    tags: ['记忆', '召回', '只读'],
  },
  'memory.save': {
    icon: 'save',
    docUrl: '/docs/tools/memory-save',
    exampleUsage: '保存新的运维经验到长期记忆',
    relatedTools: ['memory.search', 'memory.delete'],
    tags: ['写操作', '记忆', '管理'],
    criticality: 'low',
  },
  'memory.delete': {
    icon: 'trash-2',
    docUrl: '/docs/tools/memory-delete',
    exampleUsage: '删除过时的记忆条目',
    relatedTools: ['memory.search', 'memory.save'],
    tags: ['写操作', '记忆', '管理'],
    criticality: 'low',
  },
  'memory.sleep': {
    icon: 'moon',
    docUrl: '/docs/tools/memory-sleep',
    exampleUsage: '执行记忆衰减和清理',
    relatedTools: ['memory.search', 'memory.save'],
    tags: ['写操作', '记忆', '维护'],
    criticality: 'low',
  },
  // === 巡检与监控 ===
  'inspection.run': {
    icon: 'play-circle',
    docUrl: '/docs/tools/inspection-run',
    exampleUsage: '立即运行一次全面巡检',
    relatedTools: ['inspection.status', 'inspection.report'],
    tags: ['写操作', '巡检', '自动化'],
    criticality: 'medium',
  },
  'inspection.status': {
    icon: 'activity',
    docUrl: '/docs/tools/inspection-status',
    exampleUsage: '查看当前巡检任务状态',
    relatedTools: ['inspection.run', 'inspection.report'],
    tags: ['查询', '巡检', '只读'],
  },
  'inspection.schedule': {
    icon: 'clock',
    docUrl: '/docs/tools/inspection-schedule',
    exampleUsage: '配置定时巡检计划',
    relatedTools: ['inspection.run', 'cron.create'],
    tags: ['写操作', '巡检', '自动化'],
    criticality: 'medium',
  },
  'inspection.report': {
    icon: 'file-text',
    docUrl: '/docs/tools/inspection-report',
    exampleUsage: '生成并查看巡检报告',
    relatedTools: ['inspection.run', 'inspection.status'],
    tags: ['查询', '巡检', '只读'],
  },
  // === GitOps ===
  'gitops.drift': {
    icon: 'git-compare',
    docUrl: '/docs/tools/gitops-drift',
    exampleUsage: '检查 Git 仓库与运行态的漂移',
    relatedTools: ['gitops.sync', 'gitops.history'],
    tags: ['查询', 'GitOps', '只读'],
  },
  'gitops.list': {
    icon: 'list',
    docUrl: '/docs/tools/gitops-list',
    exampleUsage: '列出所有 GitOps 同步配置',
    relatedTools: ['gitops.drift', 'gitops.sync'],
    tags: ['查询', 'GitOps', '只读'],
  },
  'gitops.sync': {
    icon: 'refresh-cw',
    docUrl: '/docs/tools/gitops-sync',
    exampleUsage: '从 Git 仓库同步最新配置',
    relatedTools: ['gitops.drift', 'gitops.rollback'],
    tags: ['写操作', 'GitOps', '部署'],
    criticality: 'high',
  },
  'gitops.rollback': {
    icon: 'rotate-ccw',
    docUrl: '/docs/tools/gitops-rollback',
    exampleUsage: '回滚到上一个 Git 版本',
    relatedTools: ['gitops.sync', 'gitops.history'],
    tags: ['写操作', 'GitOps', '恢复'],
    criticality: 'critical',
  },
  'gitops.history': {
    icon: 'clock',
    docUrl: '/docs/tools/gitops-history',
    exampleUsage: '查看 GitOps 同步历史',
    relatedTools: ['gitops.list', 'gitops.drift'],
    tags: ['查询', 'GitOps', '只读'],
  },
  // === 后台任务 ===
  'task.list': {
    icon: 'list',
    docUrl: '/docs/tools/task-list',
    exampleUsage: '列出所有后台任务',
    relatedTools: ['task.output', 'task.stop'],
    tags: ['查询', '任务', '只读'],
  },
  'task.output': {
    icon: 'file-text',
    docUrl: '/docs/tools/task-output',
    exampleUsage: '查看后台任务的输出日志',
    relatedTools: ['task.list', 'task.stop'],
    tags: ['查询', '任务', '只读'],
  },
  'task.stop': {
    icon: 'square',
    docUrl: '/docs/tools/task-stop',
    exampleUsage: '停止正在运行的后台任务',
    relatedTools: ['task.list', 'task.output'],
    tags: ['写操作', '任务', '控制'],
    criticality: 'medium',
  },
  // === 技能系统 ===
  'skill.list': {
    icon: 'book-open',
    docUrl: '/docs/tools/skill-list',
    exampleUsage: '列出可用的 Agent 技能',
    relatedTools: ['skill.use'],
    tags: ['查询', '技能', '只读'],
  },
  'skill.use': {
    icon: 'zap',
    docUrl: '/docs/tools/skill-use',
    exampleUsage: '调用指定技能执行任务',
    relatedTools: ['skill.list'],
    tags: ['写操作', '技能', '自动化'],
    criticality: 'medium',
  },
  // === 数据库 ===
  'database.probe': {
    icon: 'database',
    docUrl: '/docs/tools/database-probe',
    exampleUsage: '探测数据库连接和基本信息',
    relatedTools: ['diagnostic.probe', 'service.inspect'],
    tags: ['查询', '数据库', '只读'],
  },
  // === UI 展示 ===
  'ui.present': {
    icon: 'monitor',
    docUrl: '/docs/tools/ui-present',
    exampleUsage: '向前端展示结构化 UI 组件',
    relatedTools: [],
    tags: ['写操作', 'UI', '展示'],
    criticality: 'low',
  },
  // === Runbook ===
  'runbook.create': {
    icon: 'file-plus',
    docUrl: '/docs/tools/runbook-create',
    exampleUsage: '创建标准运维操作手册',
    relatedTools: ['runbook.list', 'runbook.use'],
    tags: ['写操作', 'Runbook', '自动化'],
    criticality: 'medium',
  },
  'runbook.list': {
    icon: 'list',
    docUrl: '/docs/tools/runbook-list',
    exampleUsage: '列出所有可用的 Runbook',
    relatedTools: ['runbook.use', 'runbook.create'],
    tags: ['查询', 'Runbook', '只读'],
  },
  'runbook.use': {
    icon: 'play-circle',
    docUrl: '/docs/tools/runbook-use',
    exampleUsage: '执行指定 Runbook 流程',
    relatedTools: ['runbook.list', 'runbook.create'],
    tags: ['写操作', 'Runbook', '自动化'],
    criticality: 'high',
  },
};

/**
 * ToolMetadataRegistry — 工具元数据管理器
 */
export class ToolMetadataRegistry {
  /**
   * 获取工具的完整元数据
   */
  static get(toolName) {
    return TOOL_METADATA[toolName] || null;
  }
  
  /**
   * 批量获取多个工具的元数据
   */
  static getBatch(toolNames) {
    const result = {};
    for (const name of toolNames) {
      if (TOOL_METADATA[name]) result[name] = TOOL_METADATA[name];
    }
    return result;
  }  
  
  /**
   * 按标签搜索工具
   */
  static searchByTag(tag) {
    return Object.entries(TOOL_METADATA)
      .filter(([, meta]) => meta.tags?.includes(tag))
      .map(([name, meta]) => ({ name, ...meta }));
  }
  
  /**
   * 获取相关工具推荐
   */
  static getRelated(toolName) {
    const meta = TOOL_METADATA[toolName];
    if (!meta?.relatedTools) return [];
    return meta.relatedTools
      .filter(r => TOOL_METADATA[r])
      .map(r => ({ name: r, ...TOOL_METADATA[r] }));
  }
  
  /**
   * 注册或更新工具元数据
   */
  static register(toolName, metadata) {
    TOOL_METADATA[toolName] = { ...TOOL_METADATA[toolName], ...metadata };
  }
  
  /**
   * 获取所有已注册元数据的工具列表（供前端选择器使用）
   */
  static getAll() {
    return Object.entries(TOOL_METADATA).map(([name, meta]) => ({ name, ...meta }));
  }
  
  /**
   * 获取按分类分组的工具列表
   */
  static getGrouped() {
    const groups = {};
    for (const [name, meta] of Object.entries(TOOL_METADATA)) {
      const category = meta.tags?.find(t => ['查询', '写操作', '诊断', '日志', '记忆', '联网', '定时', '备份', '存储'].includes(t)) || '其他';
      if (!groups[category]) groups[category] = [];
      groups[category].push({ name, ...meta });
    }
    return groups;
  }
}

export default ToolMetadataRegistry;

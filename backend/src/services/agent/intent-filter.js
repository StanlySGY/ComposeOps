/**
 * 意图过滤：按用户消息缩小模型可见工具目录。
 * 从 engine.js 拆出，纯逻辑无副作用。
 * executeTool 的服务端权限、策略和审批始终是最终边界。
 */
import { isReadOnlyTool } from './tool-capabilities.js';
import { roleAllowed } from './role-router.js';

const TOOL_INTENTS = [
  { id: 'management', pattern: /(节点|服务器|纳管|分组|归组|接入|主机|host|group)/i, names: /^(host|project|group)\./ },
  { id: 'reliability', pattern: /(可靠|发布|上线|健康目标|接入|恢复|演练|灾备|备份|验收|回退|sre)/i, names: /^sre\./ },
  { id: 'compose', pattern: /(docker|compose|容器|服务|启动|停止|重启|部署|发布|扩容|缩容|镜像|健康检查)/i, names: /^(compose|metrics|diagnostic|server|network)/ },
  { id: 'config', pattern: /(配置|环境变量|env|yaml|compose 文件|配置文件|参数修改)/i, names: /^(config|environment)/ },
  { id: 'storage', pattern: /(存储|数据卷|卷|volume|备份|恢复|挂载|磁盘)/i, names: /^(volume|backup|database)/ },
  { id: 'database', pattern: /(数据库|mysql|postgres|postgresql|redis|sqlite|sql|数据表)/i, names: /^(database|diagnostic)/ },
  { id: 'network', pattern: /(网络|端口|dns|域名|连通|访问失败|证书|https|反向代理)/i, names: /^(network|diagnostic|server)/ },
  { id: 'alerts', pattern: /(告警|报警|巡检|监控|指标|cpu|内存|性能|故障|异常|日志|排查|诊断)/i, names: /^(alert|event|inspection|metrics|diagnostic|compose|server)/ },
  { id: 'maintenance', pattern: /(清理|维护|定时|计划任务|cron|任务队列|后台任务)/i, names: /^(maintenance|cron|task|inspection)/ },
  { id: 'apps', pattern: /(应用市场|安装应用|创建应用|部署应用|模板)/i, names: /^(app|project)/ },
  { id: 'gitops', pattern: /(git|仓库|版本控制|漂移|同步配置)/i, names: /^(gitops|config)/ },
];
const MUTATION_ACTIONS = [
  { pattern: /纳管|归组|分组|接入|添加节点|修改节点|移除节点|保存|重命名|置顶/, tool: /^(host\.(save|delete)|project\.manage|group\.(save|assign|delete))$/ },
  { pattern: /可靠|发布|上线|健康目标|接入|恢复|演练|灾备|备份|回退|暂停|取消发布/, tool: /^sre\./ },
  { pattern: /重启/, tool: /restart/ },
  { pattern: /停止(?!任务)/, tool: /compose\.stop$/ },
  { pattern: /启动|部署|发布|创建应用|安装应用/, tool: /compose\.up|app\.deploy/ },
  { pattern: /更新|升级/, tool: /compose\.pull|maintenance\.update|app\.deploy/ },
  { pattern: /修改|编辑|写入|替换|变更配置/, tool: /config\.(edit|propose)|environment\.set/ },
  { pattern: /删除|移除/, tool: /\.delete$|memory\.delete/ },
  { pattern: /清理/, tool: /maintenance\.clean/ },
  { pattern: /恢复|回滚/, tool: /volume\.restore|config\.rollback/ },
  { pattern: /备份|导出/, tool: /backup\.trigger|volume\.backup/ },
  { pattern: /扩容|缩容/, tool: /compose\.scale/ },
  { pattern: /挂载/, tool: /volume\.mount/ },
  { pattern: /执行命令|运行命令/, tool: /server\.command|compose\.exec/ },
  { pattern: /创建定时任务/, tool: /cron\.create/ },
  { pattern: /创建告警|配置告警/, tool: /alert\.(create|configure)/ },
  { pattern: /测试通知|发送通知/, tool: /notification\.test/ },
];

/** 意图过滤只缩小模型可见工具目录；executeTool 的服务端权限、策略和审批始终是最终边界。 */
export function selectAgentTools(tools, role, userMessage = '', context = {}) {
  const roleTools = tools.filter((tool) => roleAllowed(role, tool.name));
  if (!['planner', 'executor'].includes(role)) return roleTools;
  const text = String(userMessage || '');
  const matched = TOOL_INTENTS.filter((intent) => intent.pattern.test(text));
  const serviceMutation = /(启动|停止|重启|暂停|恢复运行|重载|开机启动|\b(?:start|stop|restart|pause|resume|reload|enable|disable)\b)/i.test(text);
  const mutationIntent = serviceMutation || MUTATION_ACTIONS.some((action) => action.pattern.test(text)) || /(取消|终止|停止任务)/i.test(text);
  const selected = new Set([
    'storage.analyze', 'service.discover', 'service.inspect', 'service.logs', 'service.operations',
    'host.list', 'group.list', 'project.list_managed', 'memory.search', 'skill.list', 'task.list', 'task.output', 'event.list', 'ui.present',
    'web.search', 'web.open', 'compose.ps', 'compose.logs', 'server.inspect', 'maintenance.inspect', 'metrics.query',
    'diagnostic.probe', 'diagnostic.analyze', 'network.inspect', 'config.validate', 'config.preview',
  ]);
  for (const intent of matched) {
    for (const tool of roleTools) {
      if (intent.names.test(tool.name) && isReadOnlyTool(tool)) selected.add(tool.name);
    }
  }
  if (mutationIntent) {
    if (serviceMutation) selected.add('service.operate');
    for (const tool of roleTools) {
      if (MUTATION_ACTIONS.some((action) => action.pattern.test(text) && action.tool.test(tool.name))) selected.add(tool.name);
    }
    if (/(取消|终止|停止任务)/i.test(text)) selected.add('task.stop');
  }
  if (/(联网|搜索|最新|官方文档|版本|兼容性|外部资料|网页)/i.test(text) || context.forceWebSearch === true) {
    selected.add('web.search'); selected.add('web.open');
  }
  if (/(点击|填写|选择表单|网页交互|浏览器操作|操作网页|勾选)/i.test(text)) selected.add('web.interact');
  if (context.webSearchEnabled === false) { selected.delete('web.search'); selected.delete('web.open'); }
  return roleTools.filter((tool) => selected.has(tool.name));
}

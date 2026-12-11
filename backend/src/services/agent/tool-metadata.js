/**
 * Tool Metadata Enhancement
 * 
 * 为工具注册表扩展丰富元数据：icon、docUrl、exampleUsage、relatedTools、tags
 * 支持前端工具选择器展示分组+搜索+收藏，以及 MCP server 作为外部 toolset provider。
 * 
 * 参考: HolmesGPT Toolset Plugin Architecture (50+ toolsets, dynamic discovery)
 */

/** 工具元数据注册表 */
const TOOL_METADATA = {
  // === 上下文与资料 ===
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
  'memory.search': {
    icon: 'brain',
    docUrl: '/docs/tools/memory-search',
    exampleUsage: '回忆之前关于 nginx 配置的经验',
    relatedTools: ['memory.save', 'memory.delete'],
    tags: ['记忆', '召回', '只读'],
  },
  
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
  
  // === 定时任务 ===
  'cron.create': {
    icon: 'clock',
    docUrl: '/docs/tools/cron-create',
    exampleUsage: '创建每天凌晨2点的数据库备份任务',
    relatedTools: ['cron.edit', 'cron.delete', 'cron.list'],
    tags: ['写操作', '定时', '自动化'],
    criticality: 'medium',
  },
  'cron.edit': {
    icon: 'edit',
    docUrl: '/docs/tools/cron-edit',
    exampleUsage: '修改备份任务的执行时间为每天3点',
    relatedTools: ['cron.create', 'cron.delete'],
    tags: ['写操作', '定时', '自动化'],
    criticality: 'medium',
  },
  
  // === 备份与恢复 ===
  'backup.trigger': {
    icon: 'hard-drive',
    docUrl: '/docs/tools/backup-trigger',
    exampleUsage: '触发 opsdash-data 卷的即时备份',
    relatedTools: ['backup.list', 'backup.restore'],
    tags: ['写操作', '备份', '存储'],
    criticality: 'medium',
  },
  
  // === 诊断与分析 ===
  'diagnostic.probe': {
    icon: 'stethoscope',
    docUrl: '/docs/tools/diagnostic-probe',
    exampleUsage: '检查容器的磁盘使用率和网络连接',
    relatedTools: ['logs.tail', 'containers.inspect'],
    tags: ['诊断', '只读', '安全'],
  },
  'logs.tail': {
    icon: 'file-text',
    docUrl: '/docs/tools/logs-tail',
    exampleUsage: '查看最近100行错误日志',
    relatedTools: ['diagnostic.probe', 'containers.inspect'],
    tags: ['日志', '只读', '诊断'],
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
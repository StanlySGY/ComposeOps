/**
 * 工具分类与编排系统
 * 
 * 解决原有扁平化工具注册的问题，提供：
 * 1. 分层工具分类（lifecycle/config/diagnostic/maintenance）
 * 2. 工具依赖关系定义
 * 3. 前置/后置条件检查
 * 4. 宏工具（多步骤组合）
 */

import { findProject } from './scanner.js';
import { getProjectDocker } from './docker-hosts.js';
import { toolResultFailure } from './agent/tool-outcomes.js';

/** 工具分类定义 */
export const TOOL_CATEGORIES = {
  context: {
    label: '上下文与资料',
    description: '发现已纳管项目、搜索网页并阅读公开来源',
    icon: 'globe',
    risk: 'low',
    tools: ['project.list_managed', 'web.search', 'web.open', 'app.list', 'skill.list', 'skill.use']
  },
  memory: {
    label: '长期记忆',
    description: '读取、保存和删除用户明确授权的偏好与环境事实',
    icon: 'brain',
    risk: 'low',
    tools: ['memory.search', 'memory.save', 'memory.delete', 'memory.sleep']
  },
  lifecycle: {
    label: '生命周期管理',
    description: '容器和服务的启停、重启、扩缩容',
    icon: 'power',
    risk: 'medium',
    tools: ['compose.up', 'compose.stop', 'compose.restart', 'compose.pull', 'compose.scale']
  },
  task: {
    label: '后台任务',
    description: '查看、等待与终止转入后台的长操作(compose 构建拉取等)',
    icon: 'timer',
    risk: 'low',
    tools: ['task.list', 'task.output', 'task.stop']
  },
  config: {
    label: '配置管理',
    description: 'Compose 配置文件的编辑、校验、回滚',
    icon: 'file-edit',
    risk: 'high',
    tools: ['config.inspect', 'config.propose', 'config.edit', 'config.validate', 'config.preview', 'config.rollback', 'config.diff'],
    requires: ['lifecycle.stopped'] // 约束：修改配置前需要先停止服务
  },
  diagnostic: {
    label: '诊断分析',
    description: '日志查看、资源监控、健康检查',
    icon: 'stethoscope',
    risk: 'low',
    tools: ['diagnostic.probe', 'diagnostic.analyze', 'database.probe', 'compose.logs', 'compose.ps', 'metrics.query', 'network.inspect', 'server.inspect', 'server.command']
  },
  maintenance: {
    label: '运维维护',
    description: '清理、备份、更新、告警',
    icon: 'wrench',
    risk: 'high',
    tools: ['maintenance.inspect', 'maintenance.clean', 'maintenance.update', 'backup.trigger', 'alert.create', 'cron.create', 'cron.list', 'app.deploy']
  },
  security: {
    label: '安全审计',
    description: '安全扫描、权限检查、合规审计',
    icon: 'shield',
    risk: 'low',
    tools: ['security.audit', 'environment.get']
  },
  advanced: {
    label: '高级操作',
    description: '环境变量、卷挂载、网络配置',
    icon: 'settings',
    risk: 'high',
    tools: ['environment.set', 'volume.mount', 'compose.exec', 'performance.baseline']
  }
};

/** 工具依赖关系 */
export const TOOL_DEPENDENCIES = {
  'compose.scale': {
    requires: ['compose.up'], // 必须先启动服务才能扩缩容
    conflicts: ['compose.stop'] // 不能在停止状态下扩容
  },
  'config.edit': {
    recommends: ['config.validate'], // 建议先校验
    before: ['compose.stop'], // 编辑前建议先停止服务
    after: ['config.validate'] // 编辑后必须校验
  },
  'compose.up': {
    before: ['config.validate'], // 启动前必须校验配置
    after: ['diagnostic.probe'] // 启动后建议健康检查
  }
};

/**
 * 前置条件检查器
 */
export class PreconditionChecker {
  /**
   * 检查工具是否可以执行
   * @param {string} toolName - 工具名
   * @param {object} params - 参数
   * @param {object} context - 上下文
   * @returns {Promise<{allowed: boolean, reason?: string}>}
   */
  static async check(toolName, params, context) {
    const checks = PRECONDITIONS[toolName];
    if (!checks) return { allowed: true };

    for (const condition of checks) {
      try {
        const result = await condition.check(params, context);
        if (!result) {
          return { allowed: false, reason: condition.errorMessage };
        }
      } catch (error) {
        return { allowed: false, reason: `前置检查失败: ${error.message}` };
      }
    }

    return { allowed: true };
  }
}

/**
 * 后置条件验证器
 */
export class PostconditionValidator {
  /**
   * 验证工具执行后的结果
   * @param {string} toolName - 工具名
   * @param {object} params - 参数
   * @param {object} result - 执行结果
   * @param {object} context - 上下文
   * @returns {Promise<{valid: boolean, reason?: string}>}
   */
  static async validate(toolName, params, result, context, { readOnly = false } = {}) {
    // A query can successfully report that an earlier operation is unknown.
    const failure = readOnly ? null : toolResultFailure(result);
    if (failure) return { valid: false, ...failure };
    // 后台任务(compose.up/pull background=true)尚未产生最终效果,
    // 此刻的容器状态不代表动作结果,客观验收改由任务完成后的通知环节承担。
    if (result && typeof result === 'object' && result.background === true) return { valid: true, status: 'pending' };
    if (toolName === 'config.edit') {
      const { verifyConfigEdit } = await import('./agent/config-edit-verification.js');
      return verifyConfigEdit(params, result, context);
    }
    const checks = POSTCONDITIONS[toolName];
    if (!checks) return { valid: true, status: 'not_configured', reason: '此工具未配置独立后置验收；返回成功仅表示调用完成。' };

    for (const condition of checks) {
      try {
        const isValid = await condition.check(params, result, context);
        if (!isValid) {
          return { valid: false, reason: condition.errorMessage };
        }
      } catch (error) {
        return { valid: false, reason: `后置验证失败: ${error.message}` };
      }
    }

    return { valid: true };
  }
}

function requestedServicesRunning(containers, services) {
  const running = containers.filter(container => container.State === 'running');
  return services?.length
    ? services.every(service => running.some(container => container.Labels?.['com.docker.compose.service'] === service))
    : running.length > 0;
}

/** 前置条件定义 */
const PRECONDITIONS = {
  'compose.scale': [
    {
      check: async (params, context) => {
        if (!params.service) return false;
        const project = context.project || await findProject(context.projectId);
        if (!project) return false;
        
        // 检查服务是否存在且运行中
        const docker = getProjectDocker(project);
        const containers = await docker.listContainers({
          filters: { label: [`com.docker.compose.project=${project.projectName}`] }
        });
        
        const serviceContainers = containers.filter(c => 
          c.Labels['com.docker.compose.service'] === params.service
        );
        
        return serviceContainers.length > 0 && serviceContainers.some(c => c.State === 'running');
      },
      errorMessage: '服务未运行，无法扩缩容。请先使用 compose.up 启动服务。'
    }
  ],
  'config.edit': [
    {
      check: async (params, context) => {
        // 建议：配置修改前服务应处于停止状态
        const project = context.project || await findProject(context.projectId);
        if (!project) return true; // 项目不存在时跳过检查
        
        const docker = getProjectDocker(project);
        const containers = await docker.listContainers({
          filters: { label: [`com.docker.compose.project=${project.projectName}`] }
        });
        
        const runningCount = containers.filter(c => c.State === 'running').length;
        
        // 警告而非阻止
        if (runningCount > 0) {
          context.warnings = context.warnings || [];
          context.warnings.push(`有 ${runningCount} 个容器正在运行，配置修改后需要重启服务才能生效`);
        }
        return true;
      },
      errorMessage: null // 仅警告，不阻止
    }
  ],
  'volume.mount': [
    {
      check: async (params, context) => {
        if (!params.source) return false;
        
        // 安全检查：路径必须在项目目录内
        const project = context.project || await findProject(context.projectId);
        if (!project) return false;
        
        const { resolve, relative } = await import('path');
        const projectRoot = project.workingDir || project.path;
        if (!projectRoot || !String(params.source).startsWith('/')) return false;
        const absHostPath = resolve(projectRoot, params.source);
        const relPath = relative(projectRoot, absHostPath);
        
        // 不允许 .. 跳出项目目录
        return !relPath.startsWith('..') && !relPath.startsWith('/');
      },
      errorMessage: '挂载路径必须在项目目录内，不允许访问项目外的文件系统'
    }
  ]
};

/** 后置条件定义 */
const POSTCONDITIONS = {
  'notification.test': [
    {
      check: async (_params, result) => result?.ok === true && result.status === 'sent'
        && Array.isArray(result.results) && result.results.length > 0
        && result.results.every(item => item.ok === true && !item.partial && !item.outcomeUnknown),
      errorMessage: '未获得全部渠道接收确认，请核对逐渠道回执；不要自动重发，以免重复通知',
    },
  ],
  'compose.scale': [
    {
      check: async (params, result, context) => {
        if (params.replicas === undefined || params.replicas === null) return true;
        
        // 验证实际副本数是否符合预期
        const project = context.project || await findProject(context.projectId);
        if (!project) return false;
        
        const docker = getProjectDocker(project);
        const containers = await docker.listContainers({
          filters: { 
            label: [
              `com.docker.compose.project=${project.projectName}`,
              `com.docker.compose.service=${params.service}`
            ]
          }
        });
        
        const runningCount = containers.filter(c => c.State === 'running').length;
        return runningCount === params.replicas;
      },
      errorMessage: '扩缩容后实际副本数与预期不符，请检查容器状态'
    }
  ],
  // runGate:重启后客观验收,不让 Agent 自证"修好了"
  'compose.restart': [
    {
      check: async (params, result, context) => {
        const project = context.project || await findProject(context.projectId);
        if (!project) return false;
        const docker = getProjectDocker(project);
        const containers = await docker.listContainers({
          filters: { label: [`com.docker.compose.project=${project.projectName}`] }
        });
        return requestedServicesRunning(containers, params.services);
      },
      errorMessage: '重启后未检测到运行中的容器,请检查日志确认是否启动失败'
    }
  ],
  'compose.up': [
    {
      check: async (params, result, context) => {
        // 验证容器是否成功启动
        const project = context.project || await findProject(context.projectId);
        if (!project) return false;
        
        const docker = getProjectDocker(project);
        const containers = await docker.listContainers({
          filters: { label: [`com.docker.compose.project=${project.projectName}`] }
        });
        
        // 指定服务必须逐项有运行证据，不能由其他服务代替。
        return requestedServicesRunning(containers, params.services);
      },
      errorMessage: '服务启动后未检测到运行中的容器，请检查配置和日志'
    }
,
  {
    toolName: 'compose.stop',
    check: async (params, result, context) => {
      if (!result.success) return true; // stop failed = no postcondition to verify
      const project = context.project || await findProject(context.projectId);
      if (!project) return true;
      const docker = getProjectDocker(project);
      const containerId = params.containerId;
      if (!containerId) return true;
      try {
        const info = await docker.getContainer(containerId).inspect();
        return !info.State.Running;
      } catch { return true; } // container gone = stopped
    },
    errorMessage: '容器停止后仍在运行，请检查日志'
  },
  {
    toolName: 'compose.pull',
    check: async (params, result, context) => {
      if (!result.success) return true;
      // Verify image exists locally after pull
      const imageRef = params.image || params.service;
      if (!imageRef) return true;
      try {
        const project = context.project || await findProject(context.projectId);
        if (!project) return true;
        const docker = getProjectDocker(project);
        await docker.getImage(imageRef).inspect();
        return true;
      } catch { return false; }
    },
    errorMessage: '镜像拉取后未找到本地副本，请检查镜像名称和网络连接'
  },
  {
    toolName: 'cron.create',
    check: async (params, result, _context) => {
      if (!result.success) return true;
      const { getCronJobs } = await import('../../lib/db.js');
      const jobs = getCronJobs();
      return jobs.some(j => j.id === result.result?.id || j.name === params.name);
    },
    errorMessage: '定时任务创建后未在列表中找到，请检查配置'
  },
  {
    toolName: 'cron.edit',
    check: async (params, result, _context) => {
      if (!result.success) return true;
      const { getCronJobs } = await import('../../lib/db.js');
      const jobs = getCronJobs();
      const job = jobs.find(j => j.id === params.id);
      return !!job;
    },
    errorMessage: '定时任务编辑后未找到对应记录，请检查 ID'
  },
  {
    toolName: 'alert.create',
    check: async (params, result, _context) => {
      if (!result.success) return true;
      const { getAlertEvents } = await import('../../lib/db.js');
      try {
        const events = getAlertEvents({ limit: 5 });
        return events.length > 0;
      } catch { return true; }
    },
    errorMessage: '告警规则创建后查询失败，请检查配置'
  },
  {
    toolName: 'backup.trigger',
    check: async (params, result, _context) => {
      if (!result.success) return true;
      const { getVolumeBackups } = await import('../../lib/db.js');
      try {
        const backups = getVolumeBackups({ limit: 3 });
        return backups.length > 0;
      } catch { return true; }
    },
    errorMessage: '备份触发后未找到记录，请检查存储配置'
  }
  ]
};

/**
 * 宏工具：预定义的多步骤操作组合
 */
export const MACRO_TOOLS = {
  'macro.safe_restart': {
    name: 'macro.safe_restart',
    description: '安全重启：备份配置 → 停止服务 → 验证配置 → 启动服务 → 健康检查',
    category: 'lifecycle',
    risk: 'high',
    requiredPermission: 'managed',
    requiresProject: true,
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID' },
        healthCheck: { type: 'boolean', description: '是否执行健康检查', default: true }
      }
    },
    steps: [
      { tool: 'backup.trigger', params: (ctx) => ({ projectId: ctx.projectId }) },
      { tool: 'compose.stop', params: (ctx) => ({ projectId: ctx.projectId }) },
      { tool: 'config.validate', params: (ctx) => ({ projectId: ctx.projectId }) },
      { tool: 'compose.up', params: (ctx) => ({ projectId: ctx.projectId }) },
      { tool: 'diagnostic.probe', params: (ctx) => ({ projectId: ctx.projectId, containerId: ctx.containerId, command: 'ps aux' }), condition: (ctx) => ctx.healthCheck !== false && !!ctx.containerId }
    ]
  },
  'macro.config_update': {
    name: 'macro.config_update',
    description: '安全配置更新：备份 → 校验 → 编辑 → 再次校验 → 重启',
    category: 'config',
    risk: 'high',
    requiredPermission: 'editable',
    requiresProject: true,
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID' },
        path: { type: 'string', description: 'YAML 点路径' },
        value: { type: 'string', description: '新值' },
        action: { type: 'string', enum: ['set', 'unset', 'append'], description: '编辑动作' }
      },
      required: ['path', 'action']
    },
    steps: [
      { tool: 'backup.trigger', params: (ctx) => ({ projectId: ctx.projectId }) },
      { tool: 'config.validate', params: (ctx) => ({ projectId: ctx.projectId }) },
      { tool: 'config.edit', params: (ctx) => ({ projectId: ctx.projectId, path: ctx.path, value: ctx.value, action: ctx.action }) },
      { tool: 'config.validate', params: (ctx) => ({ projectId: ctx.projectId }) },
      { tool: 'compose.restart', params: (ctx) => ({ projectId: ctx.projectId }) }
    ]
  },
  'macro.emergency_rollback': {
    name: 'macro.emergency_rollback',
    description: '应急回滚：停止服务 → 回滚配置 → 重新启动',
    category: 'maintenance',
    risk: 'critical',
    requiredPermission: 'editable',
    requiresProject: true,
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID' }
      }
    },
    steps: [
      { tool: 'compose.stop', params: (ctx) => ({ projectId: ctx.projectId }) },
      { tool: 'config.rollback', params: (ctx) => ({ projectId: ctx.projectId }) },
      { tool: 'compose.up', params: (ctx) => ({ projectId: ctx.projectId }) },
      { tool: 'compose.logs', params: (ctx) => ({ projectId: ctx.projectId, tail: 50 }) }
    ]
  },
  'macro.full_cleanup': {
    name: 'macro.full_cleanup',
    description: '在已预览节点清理悬空镜像、可选未引用匿名卷和未使用网络，含未纳管资源；保留容器与命名卷。先调用maintenance.inspect',
    category: 'maintenance',
    risk: 'critical',
    requiredPermission: 'admin',
    requiresProject: false,
    parameters: {
      type: 'object',
      properties: {
        expectedHostId: { type: 'string', description: 'maintenance.inspect返回的hostId' },
        hostRevision: { type: 'string', description: 'maintenance.inspect返回的hostRevision' },
        includeVolumes: { type: 'boolean', description: '是否删除未引用匿名卷的数据（不可撤销）', default: false }
      },
      required: ['expectedHostId', 'hostRevision']
    },
    steps: [
      { tool: 'maintenance.clean', params: ctx => ({ scope: 'images', expectedHostId: ctx.expectedHostId, hostRevision: ctx.hostRevision }) },
      { tool: 'maintenance.clean', params: ctx => ({ scope: 'volumes', expectedHostId: ctx.expectedHostId, hostRevision: ctx.hostRevision }), condition: (ctx) => ctx.includeVolumes === true },
      { tool: 'maintenance.clean', params: ctx => ({ scope: 'networks', expectedHostId: ctx.expectedHostId, hostRevision: ctx.hostRevision }) }
    ]
  }
};

/**
 * 展开宏工具为实际步骤
 * @param {string} macroName - 宏工具名
 * @param {object} params - 参数
 * @returns {Array<{tool: string, params: object}>}
 */
export function expandMacro(macroName, params) {
  const macro = MACRO_TOOLS[macroName];
  if (!macro) {
    throw new Error(`未知的宏工具: ${macroName}`);
  }

  const steps = [];
  for (const step of macro.steps) {
    // 检查条件
    if (step.condition && !step.condition(params)) {
      continue;
    }

    // 解析动态参数
    const stepParams = typeof step.params === 'function'
      ? step.params(params)
      : { ...step.params, projectId: params.projectId };

    steps.push({
      tool: step.tool,
      params: stepParams
    });
  }

  return steps;
}

/**
 * 获取工具所属分类
 * @param {string} toolName - 工具名
 * @returns {string|null}
 */
export function getToolCategory(toolName) {
  for (const [categoryName, category] of Object.entries(TOOL_CATEGORIES)) {
    if (category.tools.includes(toolName)) {
      return categoryName;
    }
  }
  return null;
}

/**
 * 获取分类下的所有工具
 * @param {string} categoryName - 分类名
 * @returns {Array<string>}
 */
export function getToolsByCategory(categoryName) {
  const category = TOOL_CATEGORIES[categoryName];
  return category ? category.tools : [];
}

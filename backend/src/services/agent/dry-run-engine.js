/**
 * Dry-Run 预执行验证引擎
 * 
 * 在写操作实际执行前进行沙箱/模拟验证，比对预期结果后再决定是否真正执行。
 * 不可逆操作必须有行为基线才能自动通过。
 * 
 * 参考: Nova AI Ops, Scutum Risk-Bounded Remediation, MASA EC-2.7a
 */

import { findProject } from '../scanner.js';
import { getProjectDocker } from '../docker-hosts.js';
import { isReadOnlyTool } from './tool-capabilities.js';

/** Dry-run 结果类型 */
export const DRY_RUN_RESULT = {
  PASS: 'pass',           // 预检通过，可安全执行
  WARN: 'warn',           // 有警告但可继续（需用户确认）
  FAIL: 'fail',           // 预检失败，阻止执行
  SKIP: 'skip',           // 不需要 dry-run（只读工具或已验证基线）
};

/** 工具 dry-run 检查器定义 */
const DRY_RUN_CHECKS = {
  'compose.up': async (params, context) => {
    const project = context.project || await findProject(context.projectId);
    if (!project) return { result: DRY_RUN_RESULT.FAIL, reason: '项目未找到' };
    
    const docker = getProjectDocker(project);
    const services = params.services || [];
    const issues = [];
    
    // 检查镜像是否存在或可拉取
    for (const svc of services) {
      try {
        const composeConfig = project.composeConfig;
        const image = composeConfig?.services?.[svc]?.image;
        if (image) {
          await docker.getImage(image).inspect();
        }
      } catch {
        issues.push(`服务 ${svc} 的镜像可能不存在，需要拉取`);
      }
    }
    
    // 检查端口冲突
    try {
      const containers = await docker.listContainers({ all: true });
      for (const svc of services) {
        const composeConfig = project.composeConfig;
        const ports = composeConfig?.services?.[svc]?.ports || [];
        for (const portMapping of ports) {
          const hostPort = String(portMapping).split(':')[0];
          const conflict = containers.find(c => 
            c.Ports?.some(p => p.PublicPort === parseInt(hostPort)) &&
            c.State === 'running'
          );
          if (conflict) issues.push(`端口 ${hostPort} 已被容器 ${conflict.Names[0]} 占用`);
        }
      }
    } catch { /* ignore port check errors */ }
    
    if (issues.length > 0) return { result: DRY_RUN_RESULT.WARN, reason: issues.join('; ') };
    return { result: DRY_RUN_RESULT.PASS, reason: '所有服务预检通过' };
  },

  'compose.stop': async (params, context) => {
    const project = context.project || await findProject(context.projectId);
    if (!project) return { result: DRY_RUN_RESULT.FAIL, reason: '项目未找到' };
    
    const docker = getProjectDocker(project);
    const containerId = params.containerId;
    if (!containerId) return { result: DRY_RUN_RESULT.SKIP, reason: '无容器 ID，跳过' };
    
    try {
      const info = await docker.getContainer(containerId).inspect();
      if (!info.State.Running) return { result: DRY_RUN_RESULT.WARN, reason: '容器已停止，无需操作' };
      
      // 检查是否为唯一副本
      const projectName = project.projectName;
      const allContainers = await docker.listContainers({
        filters: { label: [`com.docker.compose.project=${projectName}`] }
      });
      const runningSameService = allContainers.filter(c => 
        c.State === 'running' && 
        c.Labels?.['com.docker.compose.service'] === info.Config?.Labels?.['com.docker.compose.service']
      );
      
      if (runningSameService.length <= 1) {
        return { result: DRY_RUN_RESULT.WARN, reason: `这是该服务的最后一个运行副本，停止后将不可用` };
      }
    } catch (err) {
      return { result: DRY_RUN_RESULT.FAIL, reason: `容器检查失败: ${err.message}` };
    }
    
    return { result: DRY_RUN_RESULT.PASS, reason: '容器存在且有多副本冗余' };
  },

  'compose.restart': async (params, context) => {
    const project = context.project || await findProject(context.projectId);
    if (!project) return { result: DRY_RUN_RESULT.FAIL, reason: '项目未找到' };
    
    const docker = getProjectDocker(project);
    const services = params.services || [];
    const warnings = [];
    
    for (const svc of services) {
      const containers = await docker.listContainers({
        filters: {
          label: [
            `com.docker.compose.project=${project.projectName}`,
            `com.docker.compose.service=${svc}`
          ]
        }
      });
      
      const running = containers.filter(c => c.State === 'running');
      if (running.length === 0) warnings.push(`服务 ${svc} 当前未运行`);
    }
    
    if (warnings.length > 0) return { result: DRY_RUN_RESULT.WARN, reason: warnings.join('; ') };
    return { result: DRY_RUN_RESULT.PASS, reason: '所有目标服务正在运行' };
  },

  'backup.trigger': async (params, _context) => {
    const volumeName = params.volumeName || params.volume;
    if (!volumeName) return { result: DRY_RUN_RESULT.FAIL, reason: '未指定卷名' };
    
    // 检查 storage-budget 是否允许
    try {
      const { checkStorageBudget } = await import('../../lib/storage-budget.js');
      const budgetCheck = await checkStorageBudget({ type: 'volume-backup', volumeName });
      if (!budgetCheck.allowed) {
        return { result: DRY_RUN_RESULT.FAIL, reason: `存储预算不足: ${budgetCheck.reason}` };
      }
    } catch { /* budget check optional */ }
    
    return { result: DRY_RUN_RESULT.PASS, reason: '卷备份预检通过' };
  },

  'cron.create': async (params, _context) => {
    const schedule = params.schedule || params.cronExpression;
    if (!schedule) return { result: DRY_RUN_RESULT.FAIL, reason: '未提供调度表达式' };
    
    // 验证 cron 表达式格式（简单检查）
    const parts = schedule.trim().split(/\s+/);
    if (parts.length < 5) return { result: DRY_RUN_RESULT.FAIL, reason: 'Cron 表达式格式无效' };
    
    // 检查是否与现有任务冲突
    try {
      const { getCronJobs } = await import('../../lib/db.js');
      const jobs = getCronJobs();
      const sameSchedule = jobs.find(j => j.schedule === schedule && j.enabled);
      if (sameSchedule) return { result: DRY_RUN_RESULT.WARN, reason: `已有相同调度的任务: ${sameSchedule.name}` };
    } catch { /* db check optional */ }
    
    return { result: DRY_RUN_RESULT.PASS, reason: '调度配置预检通过' };
  },
};

/**
 * DryRunEngine — 执行前预检验证
 */
export class DryRunEngine {
  /**
   * 对指定工具执行 dry-run 检查
   * @param {string} toolName - 工具名称
   * @param {object} params - 工具参数
   * @param {object} context - 执行上下文
   * @returns {{ result: string, reason: string, details?: object }}
   */
  static async validate(toolName, params = {}, context = {}) {
    // 只读工具跳过 dry-run
    if (isReadOnlyTool({ name: toolName })) {
      return { result: DRY_RUN_RESULT.SKIP, reason: '只读工具无需预检' };
    }
    
    const checker = DRY_RUN_CHECKS[toolName];
    if (!checker) {
      // 未定义检查器的写工具默认跳过（渐进式覆盖）
      return { result: DRY_RUN_RESULT.SKIP, reason: `工具 ${toolName} 暂无 dry-run 检查器` };
    }
    
    try {
      const outcome = await checker(params, context);
      return {
        ...outcome,
        toolName,
        timestamp: Date.now(),
      };
    } catch (error) {
      return {
        result: DRY_RUN_RESULT.FAIL,
        reason: `Dry-run 执行异常: ${error.message}`,
        toolName,
        timestamp: Date.now(),
      };
    }
  }
  
  /**
   * 判断是否应该强制执行 dry-run（高风险/首次执行）
   */
  static shouldForce(toolName, context = {}) {
    const highRiskTools = new Set([
      'compose.down', 'compose.rm', 'volume.remove',
      'backup.restore', 'database.drop',
    ]);
    if (highRiskTools.has(toolName)) return true;
    
    // 生产环境标签强制 dry-run
    const envLabel = context.project?.environment || context.environment;
    if (envLabel === 'production' || envLabel === 'prod') return true;
    
    return false;
  }
  
  /**
   * 获取所有已注册 dry-run 检查器的工具列表
   */
  static getCoveredTools() {
    return Object.keys(DRY_RUN_CHECKS);
  }
}

export default DryRunEngine;
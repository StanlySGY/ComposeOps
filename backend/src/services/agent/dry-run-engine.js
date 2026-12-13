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

  // === Compose Pull: check image availability and disk space ===
  'compose.pull': async (params, context) => {
    const project = context.project || await findProject(context.projectId);
    if (!project) return { result: DRY_RUN_RESULT.FAIL, reason: '项目未找到' };

    const docker = getProjectDocker(project);
    const services = params.services || [];
    const warnings = [];

    // Check disk space before pulling
    try {
      const df = await docker.df();
      const imagesUsed = df.Images || [];
      const totalSize = imagesUsed.reduce((sum, img) => sum + (img.Size || 0), 0);
      if (totalSize > 50 * 1024 * 1024 * 1024) { // >50GB
        warnings.push(`本地镜像总量已达 ${(totalSize / 1024 / 1024 / 1024).toFixed(1)}GB，拉取新镜像前建议清理`);
      }
    } catch { /* df check optional */ }

    // Check if any target images already exist (will be updated)
    for (const svc of services) {
      try {
        const composeConfig = project.composeConfig;
        const image = composeConfig?.services?.[svc]?.image;
        if (image) {
          await docker.getImage(image).inspect();
          warnings.push(`服务 ${svc} 镜像 ${image} 已存在，将更新为最新版本`);
        }
      } catch { /* image doesn't exist yet — normal for first pull */ }
    }

    if (warnings.length > 0) return { result: DRY_RUN_RESULT.WARN, reason: warnings.join('; ') };
    return { result: DRY_RUN_RESULT.PASS, reason: '镜像拉取预检通过' };
  },

  // === Compose Scale: check resource availability ===
  'compose.scale': async (params, context) => {
    const project = context.project || await findProject(context.projectId);
    if (!project) return { result: DRY_RUN_RESULT.FAIL, reason: '项目未找到' };

    const docker = getProjectDocker(project);
    const service = params.service || params.services?.[0];
    const replicas = params.replicas || params.scale;

    if (!service) return { result: DRY_RUN_RESULT.FAIL, reason: '未指定目标服务' };
    if (replicas !== undefined && replicas < 0) return { result: DRY_RUN_RESULT.FAIL, reason: '副本数不能为负' };

    // Check current running state
    try {
      const containers = await docker.listContainers({
        filters: {
          label: [
            `com.docker.compose.project=${project.projectName}`,
            `com.docker.compose.service=${service}`
          ]
        }
      });
      const _running = containers.filter(c => c.State === 'running');

      if (replicas !== undefined && replicas > 5) {
        return { result: DRY_RUN_RESULT.WARN, reason: `目标副本数 ${replicas} 较大，请确认资源充足` };
      }

      // Check system resources
      const info = await docker.info();
      const memTotal = info.MemTotal || 0;
      const memUsed = memTotal - (info.MemFree || 0);
      if (memTotal > 0 && memUsed / memTotal > 0.9) {
        return { result: DRY_RUN_RESULT.WARN, reason: `主机内存使用率超过 90%，扩容可能导致 OOM` };
      }
    } catch (err) {
      return { result: DRY_RUN_RESULT.FAIL, reason: `扩缩容预检失败: ${err.message}` };
    }

    return { result: DRY_RUN_RESULT.PASS, reason: '扩缩容预检通过' };
  },

  // === Compose Exec: validate command safety ===
  'compose.exec': async (params, context) => {
    const project = context.project || await findProject(context.projectId);
    if (!project) return { result: DRY_RUN_RESULT.FAIL, reason: '项目未找到' };

    const cmd = params.command || params.cmd;
    if (!cmd) return { result: DRY_RUN_RESULT.FAIL, reason: '未提供执行命令' };

    // Dangerous command patterns
    const dangerousPatterns = [
      /\brm\s+-rf?\s+\//i,
      /\bmkfs\b/i,
      /\bdd\s+.*of=\/dev\//i,
      /:\(\)\{.*\|.*&\.*\};\s*:/,  // fork bomb
      /\bchmod\s+777\s+\//i,
      /\biptables\s+-F\b/i,
    ];

    for (const pattern of dangerousPatterns) {
      if (pattern.test(cmd)) {
        return { result: DRY_RUN_RESULT.FAIL, reason: `命令包含危险模式，已阻止执行` };
      }
    }

    // Check if target service is running
    const service = params.service;
    if (service) {
      try {
        const docker = getProjectDocker(project);
        const containers = await docker.listContainers({
          filters: {
            label: [
              `com.docker.compose.project=${project.projectName}`,
              `com.docker.compose.service=${service}`
            ]
          }
        });
        const running = containers.filter(c => c.State === 'running');
        if (running.length === 0) {
          return { result: DRY_RUN_RESULT.WARN, reason: `服务 ${service} 当前未运行，exec 可能失败` };
        }
      } catch { /* docker check optional */ }
    }

    return { result: DRY_RUN_RESULT.PASS, reason: '命令安全检查通过' };
  },

  // === Compose Generate: validate generated YAML structure ===
  'compose.generate': async (params, context) => {
    const description = params.description || params.prompt;
    if (!description) return { result: DRY_RUN_RESULT.FAIL, reason: '未提供生成描述' };

    // Basic sanity checks on the description
    if (description.length < 5) return { result: DRY_RUN_RESULT.WARN, reason: '描述过短，可能生成不完整的配置' };
    if (description.length > 5000) return { result: DRY_RUN_RESULT.WARN, reason: '描述过长，建议精简以提高生成质量' };

    // Check if target project already exists (might overwrite)
    const projectId = context.projectId;
    if (projectId) {
      try {
        const project = await findProject(projectId);
        if (project?.composeConfig) {
          return { result: DRY_RUN_RESULT.WARN, reason: '目标项目已有 Compose 配置，生成将覆盖现有内容' };
        }
      } catch { /* project check optional */ }
    }

    return { result: DRY_RUN_RESULT.PASS, reason: '生成参数预检通过' };
  },

  // === GitOps Sync: check repo connectivity and branch validity ===
  'gitops.sync': async (params, _context) => {
    const repoUrl = params.repo || params.repository;
    const _branch = params.branch || 'main';

    if (!repoUrl) return { result: DRY_RUN_RESULT.FAIL, reason: '未指定 Git 仓库地址' };

    // Basic URL format validation
    const validPatterns = [
      /^https?:\/\/.+\.git$/,
      /^git@.+:.+\/.+\.git$/,
      /^https?:\/\/github\.com\/[^/]+\/[^/]+$/,
      /^https?:\/\/gitlab\.com\/[^/]+\/[^/]+$/,
    ];
    const isValid = validPatterns.some(p => p.test(repoUrl));
    if (!isValid) return { result: DRY_RUN_RESULT.WARN, reason: '仓库地址格式可能不正确' };

    // Check if there are pending changes that might conflict
    try {
      const { getGitopsConfigs } = await import('../../lib/db.js');
      const configs = getGitopsConfigs();
      const activeConfig = configs.find(c => c.enabled);
      if (activeConfig?.lastSyncAt) {
        const lastSync = new Date(activeConfig.lastSyncAt);
        const hoursSinceSync = (Date.now() - lastSync.getTime()) / 3600000;
        if (hoursSinceSync < 1) {
          return { result: DRY_RUN_RESULT.WARN, reason: `距离上次同步仅 ${Math.round(hoursSinceSync * 60)} 分钟，频繁同步可能导致冲突` };
        }
      }
    } catch { /* db check optional */ }

    return { result: DRY_RUN_RESULT.PASS, reason: 'GitOps 同步预检通过' };
  },

  // === GitOps Rollback: verify rollback target exists ===
  'gitops.rollback': async (params, _context) => {
    const targetRef = params.ref || params.commit || params.version;
    if (!targetRef) return { result: DRY_RUN_RESULT.FAIL, reason: '未指定回滚目标版本' };

    // Check if rollback history exists
    try {
      const { getGitopsHistory } = await import('../../lib/db.js');
      const history = getGitopsHistory(params.projectId);
      if (!history || history.length === 0) {
        return { result: DRY_RUN_RESULT.FAIL, reason: '没有可用的回滚历史记录' };
      }

      // Verify the target ref exists in history
      const targetExists = history.some(h => 
        h.commit === targetRef || h.ref === targetRef || h.version === targetRef
      );
      if (!targetExists) {
        return { result: DRY_RUN_RESULT.WARN, reason: `回滚目标 ${targetRef} 不在历史记录中，可能是外部引用` };
      }
    } catch { /* db check optional */ }

    return { result: DRY_RUN_RESULT.PASS, reason: '回滚目标验证通过' };
  },

  // === Maintenance Clean: estimate reclaimable space ===
  'maintenance.clean': async (params, context) => {
    const docker = getProjectDocker(context.project || await findProject('local'));
    const issues = [];

    try {
      // Check dangling images
      const images = await docker.listImages({ filters: { dangling: { true: {} } } });
      const danglingCount = images.length;
      if (danglingCount > 0) {
        issues.push(`发现 ${danglingCount} 个悬空镜像可清理`);
      }

      // Check stopped containers
      const containers = await docker.listContainers({ all: true, filters: { status: ['exited'] } });
      if (containers.length > 0) {
        issues.push(`发现 ${containers.length} 个已停止容器可清理`);
      }

      // Check unused networks
      const networks = await docker.listNetworks({ filters: { dangling: { true: {} } } });
      if (networks && networks.length > 0) {
        issues.push(`发现 ${networks.length} 个未使用网络可清理`);
      }

      // Warn if cleaning would remove recently used resources
      const recentContainers = await docker.listContainers({ 
        all: true, 
        filters: { status: ['exited'], since: String(Math.floor(Date.now() / 1000) - 3600) }
      });
      if (recentContainers.length > containers.length * 0.5 && containers.length > 5) {
        issues.push('超过半数已停止容器在 1 小时内创建，建议先检查是否需要保留');
      }
    } catch (err) {
      return { result: DRY_RUN_RESULT.FAIL, reason: `清理预检失败: ${err.message}` };
    }

    if (issues.length === 0) return { result: DRY_RUN_RESULT.PASS, reason: '没有可清理的资源' };
    return { result: DRY_RUN_RESULT.WARN, reason: issues.join('; ') };
  },

  // === Maintenance Update: check system state before update ===
  'maintenance.update': async (params, context) => {
    const warnings = [];

    try {
      const docker = getProjectDocker(context.project || await findProject('local'));
      const info = await docker.info();

      // Check if Docker daemon is healthy
      if (info.ServerVersion && parseFloat(info.ServerVersion) < 20) {
        warnings.push(`Docker 版本 ${info.ServerVersion} 较旧，更新前建议备份数据`);
      }

      // Check running containers count
      const containers = await docker.listContainers({ filters: { status: ['running'] } });
      if (containers.length > 20) {
        warnings.push(`当前有 ${containers.length} 个运行中容器，系统更新期间可能受影响`);
      }

      // Check disk space for update packages
      const df = await docker.df();
      const driverStatus = df.DriverStatus || [];
      const poolAvailable = driverStatus.find(s => s[0] === 'Pool ID');
      if (poolAvailable) {
        warnings.push('建议使用 --dry-run 模式先预览更新内容');
      }
    } catch (err) {
      return { result: DRY_RUN_RESULT.FAIL, reason: `更新预检失败: ${err.message}` };
    }

    if (warnings.length > 0) return { result: DRY_RUN_RESULT.WARN, reason: warnings.join('; ') };
    return { result: DRY_RUN_RESULT.PASS, reason: '系统更新预检通过' };
  },

  // === Volume Restore: verify backup integrity and target availability ===
  'volume.restore': async (params, context) => {
    const volumeName = params.volumeName || params.volume;
    const backupPath = params.backupPath || params.archive;

    if (!volumeName) return { result: DRY_RUN_RESULT.FAIL, reason: '未指定目标卷名' };
    if (!backupPath) return { result: DRY_RUN_RESULT.FAIL, reason: '未指定备份归档路径' };

    const issues = [];

    // Check if backup file exists and is readable
    try {
      const fs = await import('node:fs');
      if (!fs.existsSync(backupPath)) {
        return { result: DRY_RUN_RESULT.FAIL, reason: `备份文件不存在: ${backupPath}` };
      }
      const stat = fs.statSync(backupPath);
      if (stat.size === 0) {
        return { result: DRY_RUN_RESULT.FAIL, reason: '备份文件大小为 0，可能已损坏' };
      }
      if (stat.size < 1024) {
        issues.push(`备份文件仅 ${stat.size} 字节，异常偏小`);
      }
    } catch (err) {
      return { result: DRY_RUN_RESULT.FAIL, reason: `备份文件检查失败: ${err.message}` };
    }

    // Check if target volume exists or needs creation
    try {
      const docker = getProjectDocker(context.project || await findProject('local'));
      const volumes = await docker.listVolumes();
      const existingVol = volumes.Volumes?.find(v => v.Name === volumeName);
      if (existingVol) {
        issues.push(`目标卷 ${volumeName} 已存在，恢复将覆盖现有数据`);
      }
    } catch { /* docker check optional */ }

    // Check storage budget
    try {
      const { checkStorageBudget } = await import('../../lib/storage-budget.js');
      const budgetCheck = await checkStorageBudget({ type: 'volume-restore', volumeName });
      if (!budgetCheck.allowed) {
        return { result: DRY_RUN_RESULT.FAIL, reason: `存储预算不足: ${budgetCheck.reason}` };
      }
    } catch { /* budget check optional */ }

    if (issues.length > 0) return { result: DRY_RUN_RESULT.WARN, reason: issues.join('; ') };
    return { result: DRY_RUN_RESULT.PASS, reason: '卷恢复预检通过' };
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
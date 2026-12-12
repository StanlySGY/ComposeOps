/**
 * Desired State Reconciliation Engine
 * 
 * 声明式状态管理：用户定义期望状态，引擎持续观察实际状态，
 * 计算 drift Δ，自动或审批后执行修正动作。
 * 
 * 参考: Fractal Cloud, ClusterPilot, K8s Context Reconciliation Loop
 */

import db from '../../lib/db.js';
import { findProject } from '../scanner.js';
import { getProjectDocker } from '../docker-hosts.js';

/** Drift 类型 */
export const DRIFT_TYPE = {
  MISSING: 'missing',         // 期望存在但实际不存在
  EXTRA: 'extra',             // 实际存在但期望没有
  DIFFERENT: 'different',     // 两者都存在但属性不同
  HEALTHY: 'healthy',         // 无漂移
};

/** 协调动作类型 */
export const RECONCILE_ACTION = {
  AUTO_FIX: 'auto_fix',           // 自动修正
  PROPOSE: 'propose',             // 提出建议等待确认
  ALERT_ONLY: 'alert_only',       // 仅告警不行动
  SKIP: 'skip',                   // 跳过（已手动处理）
};

/**
 * ReconciliationEngine — 声明式状态协调器
 */
export class ReconciliationEngine {
  /**
   * 对指定项目执行一轮 reconciliation
   * @param {string} projectId - 项目 ID
   * @param {object} options - { autoFix: boolean, onDrift: function }
   * @returns {{ drifts: Array, reconciled: number, proposed: number }}
   */
  static async reconcile(projectId, options = {}) {
    const project = await findProject(projectId);
    if (!project) return { drifts: [], reconciled: 0, proposed: 0 };
    
    // 1. 读取期望状态
    const desiredStates = this.getDesiredStates(projectId);
    if (desiredStates.length === 0) return { drifts: [], reconciled: 0, proposed: 0 };
    
    // 2. 观察实际状态
    const docker = getProjectDocker(project);
    const observedState = await this.observeActualState(docker, project);
    
    // 3. 计算 drift
    const drifts = [];
    for (const desired of desiredStates) {
      const actual = observedState[desired.service_name];
      const drift = this.computeDrift(desired, actual);
      
      if (drift.type !== DRIFT_TYPE.HEALTHY) {
        drift.projectId = projectId;
        drift.desiredState = desired;
        drift.observedState = actual;
        drifts.push(drift);
        
        // 回调通知
        options.onDrift?.(drift);
      }
    }
    
    // 4. 执行或提议修正
    let reconciled = 0, proposed = 0;
    for (const drift of drifts) {
      const action = this.determineAction(drift, options.autoFix);
      
      if (action === RECONCILE_ACTION.AUTO_FIX) {
        await this.applyFix(drift, docker, project);
        reconciled++;
      } else if (action === RECONCILE_ACTION.PROPOSE) {
        proposed++;
        // 持久化为待审批建议
        this.saveProposal(projectId, drift);
      }
      // ALERT_ONLY 和 SKIP 不需要额外操作
    }
    
    // 5. 更新 reconciliation 时间戳
    this.updateReconciledAt(projectId);
    
    return { drifts, reconciled, proposed };
  }
  
  /**
   * 获取项目的期望状态列表
   */
  static getDesiredStates(projectId) {
    try {
      const rows = db.prepare(
        'SELECT * FROM desired_states WHERE project_id = ? AND enabled = 1'
      ).all(projectId);
      return rows.map(r => ({ ...r, spec: JSON.parse(r.spec_json || '{}') }));
    } catch {
      return []; // 表不存在时优雅降级
    }
  }
  
  /**
   * 保存期望状态
   */
  static saveDesiredState(projectId, serviceName, spec) {
    try {
      db.prepare(`
        INSERT INTO desired_states (project_id, service_name, spec_json, enabled, created_at, updated_at)
        VALUES (?, ?, ?, 1, datetime('now'), datetime('now'))
        ON CONFLICT(project_id, service_name) DO UPDATE SET
          spec_json = excluded.spec_json,
          updated_at = datetime('now')
      `).run(projectId, serviceName, JSON.stringify(spec));
    } catch (err) {
      console.error('[reconciliation] saveDesiredState failed:', err.message);
    }
  }
  
  /**
   * 删除期望状态
   */
  static removeDesiredState(projectId, serviceName) {
    try {
      db.prepare('DELETE FROM desired_states WHERE project_id = ? AND service_name = ?')
        .run(projectId, serviceName);
    } catch { /* ignore */ }
  }
  
  /**
   * 观察实际容器状态
   */
  static async observeActualState(docker, project) {
    const state = {};
    try {
      const containers = await docker.listContainers({
        filters: { label: [`com.docker.compose.project=${project.projectName}`] }
      });
      
      for (const c of containers) {
        const svc = c.Labels?.['com.docker.compose.service'];
        if (!svc) continue;
        
        if (!state[svc]) state[svc] = { replicas: 0, running: 0, images: new Set(), healthIssues: [], restartCount: 0, ports: [] };
        state[svc].replicas++;
        if (c.State === 'running') state[svc].running++;
        if (c.Image) state[svc].images.add(c.Image);

        // Deep inspect for running containers: health status, restart count, port bindings
        if (c.State === 'running' && c.Id) {
          try {
            const info = await docker.getContainer(c.Id).inspect();
            
            // Health check status
            const health = info.State?.Health?.Status;
            if (health && health !== 'healthy') {
              state[svc].healthIssues.push(`${c.Names[0]}: ${health}`);
            }
            
            // Restart count (indicates crash loop)
            const restarts = info.RestartCount || 0;
            state[svc].restartCount += restarts;
            if (restarts > 5) {
              state[svc].healthIssues.push(`${c.Names[0]}: 重启 ${restarts} 次（疑似崩溃循环）`);
            }
            
            // Port bindings for drift detection
            const portBindings = info.HostConfig?.PortBindings || info.NetworkSettings?.Ports || {};
            for (const [containerPort, hostBindings] of Object.entries(portBindings)) {
              if (Array.isArray(hostBindings)) {
                for (const binding of hostBindings) {
                  state[svc].ports.push(`${binding.HostPort}:${containerPort}`);
                }
              }
            }
          } catch { /* inspect failure is non-fatal */ }
        }
      }
      
      // Convert Sets to arrays for serialization
      for (const svc of Object.keys(state)) {
        state[svc].images = [...state[svc].images];
      }
    } catch (err) {
      console.error('[reconciliation] observeActualState failed:', err.message);
    }
    return state;
  }
  
  /**
   * 计算期望 vs 实际的 drift
   */
  static computeDrift(desired, actual) {
    const spec = desired.spec || {};
    
    if (!actual) {
      return { type: DRIFT_TYPE.MISSING, service: desired.service_name, detail: '服务不存在' };
    }
    
    const issues = [];
    
    // 检查副本数
    if (spec.replicas !== undefined && actual.running < spec.replicas) {
      issues.push(`副本不足: 期望 ${spec.replicas}, 实际运行 ${actual.running}`);
    }
    
    // 检查镜像版本
    if (spec.image && actual.images?.length > 0) {
      const hasCorrectImage = actual.images.some(img => img.includes(spec.image));
      if (!hasCorrectImage) issues.push(`镜像不匹配: 期望 ${spec.image}, 实际 ${actual.images.join(', ')}`);
    }
    
    // 检查健康状态
    if (spec.requireRunning && actual.running === 0) {
      issues.push('服务未运行');
    }
    
    // 检查容器健康检查结果
    if (actual.healthIssues?.length > 0) {
      for (const hi of actual.healthIssues) {
        issues.push(`健康异常: ${hi}`);
      }
    }
    
    // 检查崩溃循环（重启次数过多）
    if (actual.restartCount > 10) {
      issues.push(`疑似崩溃循环: 累计重启 ${actual.restartCount} 次`);
    }
    
    // 检查端口漂移
    if (spec.ports && actual.ports?.length > 0) {
      const expectedPorts = Array.isArray(spec.ports) ? spec.ports : [spec.ports];
      for (const ep of expectedPorts) {
        const hasPort = actual.ports.some(ap => ap.includes(String(ep)));
        if (!hasPort) issues.push(`端口 ${ep} 未在运行容器中绑定`);
      }
    }
    
    if (issues.length === 0) {
      return { type: DRIFT_TYPE.HEALTHY, service: desired.service_name };
    }
    
    return { type: DRIFT_TYPE.DIFFERENT, service: desired.service_name, issues };
  }
  
  /**
   * 决定协调动作
   */
  static determineAction(drift, autoFixEnabled) {
    if (!autoFixEnabled) return RECONCILE_ACTION.PROPOSE;
    
    // MISSING + 简单修复 → auto_fix
    if (drift.type === DRIFT_TYPE.MISSING) return RECONCILE_ACTION.AUTO_FIX;
    
    // DIFFERENT + 副本不足 → auto_fix (scale up)
    if (drift.type === DRIFT_TYPE.DIFFERENT && drift.issues?.some(i => i.includes('副本不足'))) {
      return RECONCILE_ACTION.AUTO_FIX;
    }
    
    // 其他情况 → propose
    return RECONCILE_ACTION.PROPOSE;
  }
  
  /**
   * 应用自动修正
   */
  static async applyFix(drift, docker, project) {
    const service = drift.service;
    const spec = drift.desiredState?.spec || {};
    
    console.log(`[reconciliation] Applying auto-fix for ${service}: ${drift.type}`);
    
    try {
      if (drift.type === DRIFT_TYPE.MISSING) {
        // Service missing entirely — attempt to start it via compose
        console.log(`[reconciliation] Service ${service} is missing, attempting restart`);
        
        // Use dockerode to find and start stopped containers for this service
        const containers = await docker.listContainers({
          all: true,
          filters: {
            label: [
              `com.docker.compose.project=${project.projectName}`,
              `com.docker.compose.service=${service}`
            ]
          }
        });
        
        const stoppedContainers = containers.filter(c => c.State !== 'running');
        if (stoppedContainers.length > 0) {
          for (const c of stoppedContainers) {
            try {
              await docker.getContainer(c.Id).start();
              console.log(`[reconciliation] Started container ${c.Names[0]}`);
            } catch (startErr) {
              console.error(`[reconciliation] Failed to start ${c.Names[0]}:`, startErr.message);
            }
          }
        } else {
          // No containers exist at all — cannot auto-fix without compose config
          console.warn(`[reconciliation] No containers found for ${service}, manual intervention required`);
          this.saveProposal(project.projectId || drift.projectId, {
            ...drift,
            detail: '服务容器不存在，需要手动执行 compose up',
          });
        }
        
      } else if (drift.type === DRIFT_TYPE.DIFFERENT) {
        const issues = drift.issues || [];
        
        // Handle replica deficit — scale up
        const replicaIssue = issues.find(i => i.includes('副本不足'));
        if (replicaIssue && spec.replicas) {
          console.log(`[reconciliation] Scaling ${service} to ${spec.replicas} replicas`);
          
          // Count current running containers
          const containers = await docker.listContainers({
            filters: {
              label: [
                `com.docker.compose.project=${project.projectName}`,
                `com.docker.compose.service=${service}`
              ]
            }
          });
          const running = containers.filter(c => c.State === 'running');
          const deficit = spec.replicas - running.length;
          
          if (deficit > 0) {
            // Start stopped containers to fill the gap
            const stopped = containers.filter(c => c.State !== 'running').slice(0, deficit);
            for (const c of stopped) {
              try {
                await docker.getContainer(c.Id).start();
                console.log(`[reconciliation] Started ${c.Names[0]} to fill replica gap`);
              } catch (startErr) {
                console.error(`[reconciliation] Failed to scale up ${service}:`, startErr.message);
              }
            }
          }
        }
        
        // Handle image mismatch — log warning, do NOT auto-pull (too dangerous)
        const imageIssue = issues.find(i => i.includes('镜像不匹配'));
        if (imageIssue) {
          console.warn(`[reconciliation] Image drift detected for ${service}, proposing manual update`);
          this.saveProposal(project.projectId || drift.projectId, {
            ...drift,
            detail: `镜像版本不一致，建议执行 compose pull && compose up -d ${service}`,
          });
        }
        
        // Handle health issues — restart unhealthy containers
        const healthIssue = issues.find(i => i.includes('健康异常'));
        if (healthIssue) {
          console.log(`[reconciliation] Health issue detected for ${service}, attempting container restart`);
          
          const containers = await docker.listContainers({
            filters: {
              label: [
                `com.docker.compose.project=${project.projectName}`,
                `com.docker.compose.service=${service}`
              ]
            }
          });
          
          for (const c of containers) {
            if (c.State === 'running') {
              try {
                const info = await docker.getContainer(c.Id).inspect();
                const health = info.State?.Health?.Status;
                if (health && health !== 'healthy') {
                  await docker.getContainer(c.Id).restart({ t: 10 }); // 10s grace period
                  console.log(`[reconciliation] Restarted unhealthy container ${c.Names[0]}`);
                }
              } catch { /* restart failure is non-fatal */ }
            }
          }
        }
      }
      
      // Record the fix attempt in audit trail
      this.recordFixAttempt(project.projectId || drift.projectId, service, drift.type, 'applied');
      
    } catch (err) {
      console.error(`[reconciliation] applyFix failed for ${service}:`, err.message);
      this.recordFixAttempt(project.projectId || drift.projectId, service, drift.type, 'failed', err.message);
    }
  }
  
  /**
   * Record fix attempt for audit trail
   */
  static recordFixAttempt(projectId, service, driftType, status, error) {
    try {
      db.prepare(`
        INSERT INTO reconciliation_proposals (project_id, service_name, drift_type, detail, status, created_at)
        VALUES (?, ?, ?, ?, ?, datetime('now'))
      `).run(projectId, service, driftType, error || `Auto-fix ${status}`, status === 'applied' ? 'resolved' : 'pending');
    } catch { /* table may not exist */ }
  }
  
  /**
   * 保存修正建议到数据库
   */
  static saveProposal(projectId, drift) {
    try {
      db.prepare(`
        INSERT INTO reconciliation_proposals (project_id, service_name, drift_type, detail, status, created_at)
        VALUES (?, ?, ?, ?, 'pending', datetime('now'))
      `).run(projectId, drift.service, drift.type, JSON.stringify(drift.issues || drift.detail));
    } catch { /* table may not exist yet */ }
  }
  
  /**
   * 更新 reconciliation 时间戳
   */
  static updateReconciledAt(projectId) {
    try {
      db.prepare(`
        UPDATE desired_states SET reconciled_at = datetime('now') WHERE project_id = ?
      `).run(projectId);
    } catch { /* ignore */ }
  }
  
  /**
   * 获取项目漂移摘要（供前端仪表盘使用）
   */
  static getDriftSummary(projectId) {
    try {
      const desiredStates = this.getDesiredStates(projectId);
      if (desiredStates.length === 0) return { total: 0, healthy: 0, drifted: 0, lastReconciled: null };
      
      // Count pending proposals as proxy for current drift
      const proposals = db.prepare(
        "SELECT COUNT(*) as cnt FROM reconciliation_proposals WHERE project_id = ? AND status = 'pending'"
      ).get(projectId);
      
      const resolved = db.prepare(
        "SELECT COUNT(*) as cnt FROM reconciliation_proposals WHERE project_id = ? AND status = 'resolved'"
      ).get(projectId);
      
      const lastReconciled = db.prepare(
        "SELECT MAX(reconciled_at) as ts FROM desired_states WHERE project_id = ?"
      ).get(projectId)?.ts || null;
      
      return {
        total: desiredStates.length,
        healthy: Math.max(0, desiredStates.length - (proposals?.cnt || 0)),
        drifted: proposals?.cnt || 0,
        resolved: resolved?.cnt || 0,
        lastReconciled,
      };
    } catch {
      return { total: 0, healthy: 0, drifted: 0, lastReconciled: null };
    }
  }

  /**
   * 获取待审批的修正建议
   */
  static getPendingProposals(projectId) {
    try {
      return db.prepare(
        'SELECT * FROM reconciliation_proposals WHERE project_id = ? AND status = ? ORDER BY created_at DESC'
      ).all(projectId, 'pending');
    } catch {
      return [];
    }
  }
}

export default ReconciliationEngine;
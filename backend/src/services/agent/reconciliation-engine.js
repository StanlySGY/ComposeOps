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
        
        if (!state[svc]) state[svc] = { replicas: 0, running: 0, images: new Set() };
        state[svc].replicas++;
        if (c.State === 'running') state[svc].running++;
        if (c.Image) state[svc].images.add(c.Image);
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
  static async applyFix(drift, _docker, _project) {
    // v1: 仅记录修正意图，实际修复由后续版本实现
    // 避免在 reconciliation loop 中直接执行危险操作
    console.log(`[reconciliation] Auto-fix proposed for ${drift.service}: ${drift.type}`);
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
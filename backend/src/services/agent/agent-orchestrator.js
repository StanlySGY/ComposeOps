// agent-orchestrator.js — 多 Agent 协作编排:角色注册 + handoff + 并行调查 + 汇总
/**
 * @experimental — 此模块尚未集成到生产运行时，仅由测试覆盖。
 * 未来版本可能通过路由或引擎自动接入。
 */
import { randomBytes } from 'node:crypto';

/** Built-in specialized agent roles */
export const AGENT_ROLES = {
  diagnostician: { label: '诊断专家', description: '分析容器状态、日志、错误模式' },
  security_auditor: { label: '安全审计员', description: '检查配置安全、端口暴露、密钥泄露' },
  performance_analyst: { label: '性能分析师', description: '分析资源使用、瓶颈、优化建议' },
  deployment_coordinator: { label: '部署协调员', description: '管理发布流程、回滚、验证' },
  network_troubleshooter: { label: '网络排查员', description: '诊断容器间通信、DNS、代理问题' },
};

/** Handoff status values */
const HANDOFF_STATUS = { PENDING: 'pending', ACCEPTED: 'accepted', REJECTED: 'rejected', EXPIRED: 'expired' };

export class AgentOrchestrator {
  constructor() {
    /** @type {Map<string, object>} handoffId -> { from, to, context, status } */
    this.activeHandoffs = new Map();
    /** @type {Map<string, object>} sessionId -> { agents: [], findings: [] } */
    this.collaborationSessions = new Map();
    /** @type {Map<string, object>} roleId -> config */
    this.registeredRoles = new Map(Object.entries(AGENT_ROLES));
  }

  // ─── Role management ─────────────────────────────────────────────────

  /**
   * Register a specialized agent role.
   * @param {string} roleId - Unique role identifier
   * @param {{ label: string, description?: string, prompt?: string, tools?: string[] }} config
   * @returns {{ ok: boolean, error?: string }}
   */
  registerRole(roleId, config = {}) {
    if (!roleId || typeof roleId !== 'string') return { ok: false, error: '角色 ID 无效' };
    if (!config.label) return { ok: false, error: '角色缺少 label' };

    this.registeredRoles.set(roleId, {
      id: roleId,
      label: config.label,
      description: config.description || '',
      prompt: config.prompt || `你是${config.label}。${config.description || ''}`,
      tools: Array.isArray(config.tools) ? config.tools : [],
      createdAt: Date.now(),
    });
    return { ok: true };
  }

  /**
   * List all available roles.
   * @returns {Array<object>}
   */
  listRoles() {
    return Array.from(this.registeredRoles.values());
  }

  /**
   * Get a specific role by ID.
   * @param {string} roleId
   * @returns {object|null}
   */
  getRole(roleId) {
    return this.registeredRoles.get(roleId) || null;
  }

  // ─── Handoff management ──────────────────────────────────────────────

  /**
   * Initiate a handoff from one agent to another specialized role.
   * Creates a handoff record and optionally triggers the target agent.
   * @param {{ agentId?: string, sessionId?: string }} fromAgent - Source agent info
   * @param {string} toRole - Target role ID
   * @param {object} context - Handoff context (issue description, findings so far)
   * @returns {Promise<{ ok: boolean, handoffId?: string, error?: string }>}
   */
  async initiateHandoff(fromAgent, toRole, context = {}) {
    // Validate target role exists
    const role = this.registeredRoles.get(toRole);
    if (!role) return { ok: false, error: `目标角色不存在: ${toRole}` };

    const handoffId = `hof_${randomBytes(8).toString('hex')}`;
    const record = {
      id: handoffId,
      from: fromAgent || {},
      toRole,
      context,
      status: HANDOFF_STATUS.PENDING,
      createdAt: Date.now(),
      expiresAt: Date.now() + 300000, // 5 minute expiry
      notes: null,
    };

    this.activeHandoffs.set(handoffId, record);

    // Auto-expire old handoffs
    this._cleanupExpiredHandoffs();

    return { ok: true, handoffId };
  }

  /**
   * Complete a handoff (accept or reject).
   * @param {string} handoffId
   * @param {boolean} accepted - Whether the target agent accepts
   * @param {string} [notes] - Optional notes from the accepting/rejecting agent
   * @returns {{ ok: boolean, error?: string }}
   */
  async completeHandoff(handoffId, accepted, notes = '') {
    const record = this.activeHandoffs.get(handoffId);
    if (!record) return { ok: false, error: '交接记录不存在' };
    if (record.status !== HANDOFF_STATUS.PENDING) {
      return { ok: false, error: `交接已${record.status === HANDOFF_STATUS.ACCEPTED ? '接受' : '拒绝'}` };
    }

    record.status = accepted ? HANDOFF_STATUS.ACCEPTED : HANDOFF_STATUS.REJECTED;
    record.notes = notes;
    record.completedAt = Date.now();

    return { ok: true };
  }

  /**
   * Get handoff status.
   * @param {string} handoffId
   * @returns {object|null}
   */
  getHandoff(handoffId) {
    return this.activeHandoffs.get(handoffId) || null;
  }

  // ─── Parallel investigation ──────────────────────────────────────────

  /**
   * Run parallel investigation: multiple agents investigate the same issue.
   * Spawns agent executions with different role prompts and collects results.
   * @param {{ description: string, projectIds?: (number|string)[], severity?: string }} issue
   * @param {(number|string)[]} projectIds - Projects to investigate
   * @returns {Promise<{ ok: boolean, findings?: Array<object>, error?: string }>}
   */
  async parallelInvestigate(issue, projectIds = []) {
    if (!issue || !issue.description) return { ok: false, error: '问题描述不能为空' };

    const roles = Array.from(this.registeredRoles.keys());
    const findings = [];

    // Build investigation tasks for each role
    const tasks = roles.map(roleId => {
      const role = this.registeredRoles.get(roleId);
      return {
        roleId,
        roleLabel: role.label,
        prompt: `${role.prompt}\n\n调查问题: ${issue.description}\n项目: ${projectIds.join(', ') || '未指定'}`,
        projectIds,
      };
    });

    // Execute investigations (in production, these would call the agent engine)
    // For now, we structure the results for downstream processing
    for (const task of tasks) {
      findings.push({
        roleId: task.roleId,
        roleLabel: task.roleLabel,
        status: 'pending',
        result: null,
        prompt: task.prompt,
      });
    }

    // In a real implementation, we would execute these in parallel via the agent engine.
    // The orchestrator provides the structure; actual execution is delegated to the caller
    // or triggered via the agent's execute-stream endpoint.

    return { ok: true, findings };
  }

  /**
   * Merge findings from multiple agents into a unified report.
   * Deduplicates and ranks by severity.
   * @param {Array<object>} findings - Array of finding objects from different agents
   * @returns {{ merged: Array<object>, summary: object }}
   */
  mergeFindings(findings) {
    if (!Array.isArray(findings)) return { merged: [], summary: { total: 0, bySeverity: {} } };

    // Deduplicate by normalized content
    const seen = new Set();
    const merged = [];

    for (const finding of findings) {
      if (!finding || !finding.result) continue;

      // Normalize result text for dedup comparison
      const text = typeof finding.result === 'string' ? finding.result : JSON.stringify(finding.result);
      const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim().substring(0, 200);

      if (seen.has(normalized)) continue;
      seen.add(normalized);

      merged.push({
        ...finding,
        severity: finding.severity || this._inferSeverity(text),
        rank: 0, // will be set after sorting
      });
    }

    // Sort by severity (critical > high > medium > low)
    const severityOrder = { critical: 0, high: 1, medium: 2, low: 3 };
    merged.sort((a, b) => (severityOrder[a.severity] ?? 4) - (severityOrder[b.severity] ?? 4));

    // Assign ranks
    merged.forEach((f, i) => { f.rank = i + 1; });

    // Build summary
    const bySeverity = {};
    for (const f of merged) {
      bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
    }

    return {
      merged,
      summary: {
        total: merged.length,
        bySeverity,
        agentsContributed: findings.filter(f => f.result).length,
        duplicatesRemoved: findings.length - merged.length,
      },
    };
  }

  // ─── Session management ──────────────────────────────────────────────

  /**
   * Create a collaboration session with multiple agent roles.
   * @param {string} sessionId - Unique session identifier
   * @param {string[]} agentRoles - Role IDs participating in this session
   * @returns {{ ok: boolean, error?: string }}
   */
  createSession(sessionId, agentRoles = []) {
    if (!sessionId || typeof sessionId !== 'string') return { ok: false, error: '会话 ID 无效' };

    // Validate all roles exist
    const invalidRoles = agentRoles.filter(r => !this.registeredRoles.has(r));
    if (invalidRoles.length > 0) {
      return { ok: false, error: `未知角色: ${invalidRoles.join(', ')}` };
    }

    this.collaborationSessions.set(sessionId, {
      id: sessionId,
      agents: agentRoles,
      findings: [],
      status: 'active',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    return { ok: true };
  }

  /**
   * Add a finding to a collaboration session.
   * @param {string} sessionId
   * @param {object} finding
   * @returns {{ ok: boolean, error?: string }}
   */
  addSessionFinding(sessionId, finding) {
    const session = this.collaborationSessions.get(sessionId);
    if (!session) return { ok: false, error: '会话不存在' };
    if (session.status !== 'active') return { ok: false, error: '会话已结束' };

    session.findings.push({ ...finding, addedAt: Date.now() });
    session.updatedAt = Date.now();
    return { ok: true };
  }

  /**
   * Get session status.
   * @param {string} sessionId
   * @returns {{ ok: boolean, session?: object, error?: string }}
   */
  getSessionStatus(sessionId) {
    const session = this.collaborationSessions.get(sessionId);
    if (!session) return { ok: false, error: '会话不存在' };

    return {
      ok: true,
      session: {
        id: session.id,
        agents: session.agents,
        findingsCount: session.findings.length,
        status: session.status,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      },
    };
  }

  /**
   * End a collaboration session.
   * @param {string} sessionId
   * @returns {{ ok: boolean }}
   */
  endSession(sessionId) {
    const session = this.collaborationSessions.get(sessionId);
    if (session) {
      session.status = 'ended';
      session.updatedAt = Date.now();
    }
    return { ok: true };
  }

  // ─── Status ──────────────────────────────────────────────────────────

  /**
   * Get overall orchestration status.
   * @returns {{ roles: number, activeHandoffs: number, sessions: number }}
   */
  getStatus() {
    const activeSessions = Array.from(this.collaborationSessions.values())
      .filter(s => s.status === 'active').length;

    return {
      roles: this.registeredRoles.size,
      activeHandoffs: Array.from(this.activeHandoffs.values())
        .filter(h => h.status === HANDOFF_STATUS.PENDING).length,
      sessions: activeSessions,
      totalSessions: this.collaborationSessions.size,
    };
  }

  /**
   * Reset orchestrator state (useful for testing).
   */
  reset() {
    this.activeHandoffs.clear();
    this.collaborationSessions.clear();
    this.registeredRoles = new Map(Object.entries(AGENT_ROLES));
  }

  // ─── Private helpers ─────────────────────────────────────────────────

  /** @private */
  _cleanupExpiredHandoffs() {
    const now = Date.now();
    for (const [_id, record] of this.activeHandoffs) {
      if (record.status === HANDOFF_STATUS.PENDING && record.expiresAt < now) {
        record.status = HANDOFF_STATUS.EXPIRED;
      }
    }
  }

  /**
   * Infer severity from finding text using keyword matching.
   * @private
   */
  _inferSeverity(text) {
    const lower = (text || '').toLowerCase();
    if (/critical|严重|崩溃|crash|oom|不可用/.test(lower)) return 'critical';
    if (/high|高危|错误|error|失败|fail/.test(lower)) return 'high';
    if (/medium|中等|警告|warning|异常/.test(lower)) return 'medium';
    return 'low';
  }
}

/** Singleton orchestrator instance */
export const orchestrator = new AgentOrchestrator();

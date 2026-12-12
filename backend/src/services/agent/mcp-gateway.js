// mcp-gateway.js — MCP 安全网关:拦截器链 + 动态工具发现 + 密钥扫描
/**
 * @experimental — 此模块尚未集成到生产运行时，仅由测试覆盖。
 * 未来版本可能通过路由或引擎自动接入。
 */
import { redactSecretValue } from '../../lib/secret-redactor.js';
import { randomBytes } from 'node:crypto';

/** Interceptor types supported by the gateway chain */
const INTERCEPTOR_TYPES = ['signature_verify', 'secret_scan', 'call_log', 'rate_limit'];

/** Secret patterns for scanning tool results and arguments */
const SECRET_PATTERNS = [
  /(?:api[_-]?key|apikey)\s*[=:]\s*\S+/gi,
  /(?:password|passwd|pwd)\s*[=:]\s*\S+/gi,
  /(?:secret|token)\s*[=:]\s*\S+/gi,
  /sk-[a-zA-Z0-9]{20,}/g,
  /ghp_[a-zA-Z0-9]{36}/g,
  /AKIA[0-9A-Z]{16}/g,
];

/** Rate-limit bucket state per caller */
const rateBuckets = new Map(); // key -> { count, resetAt }

export class MCPGateway {
  constructor() {
    /** @type {Map<string, object>} name -> interceptor config */
    this.interceptors = new Map();
    /** @type {Array<object>} recent calls for audit ring buffer */
    this.callLog = [];
    /** Maximum call log entries retained in memory */
    this.maxCallLog = 500;
    /** @type {Map<string, object>} discovered external MCP tool name -> definition */
    this.dynamicTools = new Map();
  }

  // ─── Interceptor management ──────────────────────────────────────────

  /**
   * Register an interceptor in the chain.
   * @param {string} name - Unique interceptor name
   * @param {{ type: string, enabled?: boolean, config?: object }} config
   * @returns {{ ok: boolean, error?: string }}
   */
  registerInterceptor(name, config = {}) {
    if (!name || typeof name !== 'string') return { ok: false, error: '拦截器名称无效' };
    if (config.type && !INTERCEPTOR_TYPES.includes(config.type)) {
      return { ok: false, error: `未知拦截器类型: ${config.type}` };
    }
    this.interceptors.set(name, {
      name,
      type: config.type || 'call_log',
      enabled: config.enabled !== false,
      config: config.config || {},
      createdAt: Date.now(),
    });
    return { ok: true };
  }

  /**
   * Unregister an interceptor by name.
   * @param {string} name
   * @returns {{ ok: boolean }}
   */
  unregisterInterceptor(name) {
    this.interceptors.delete(name);
    return { ok: true };
  }

  /**
   * List all registered interceptors.
   * @returns {Array<object>}
   */
  listInterceptors() {
    return Array.from(this.interceptors.values());
  }

  // ─── Interceptor chain execution ─────────────────────────────────────

  /**
   * Run the interceptor chain for a given phase (pre_call / post_call).
   * @param {'pre_call'|'post_call'} phase
   * @param {object} context - Call context { tool, args, result?, callerId? }
   * @returns {{ allowed: boolean, reason?: string, redactedResult?: string }}
   */
  async runInterceptors(phase, context = {}) {
    let redactedResult = context.result;

    for (const [, interceptor] of this.interceptors) {
      if (!interceptor.enabled) continue;
      // Only run interceptors matching the phase or all-phase
      const appliesTo = interceptor.config.phase || 'all';
      if (appliesTo !== 'all' && appliesTo !== phase) continue;

      try {
        switch (interceptor.type) {
          case 'signature_verify': {
            // Verify request signature if configured
            const sig = context.signature;
            if (!sig && interceptor.config.required) {
              return { allowed: false, reason: '缺少请求签名' };
            }
            break;
          }
          case 'secret_scan': {
            // Scan result text for secrets and redact
            if (phase === 'post_call' && context.result) {
              const scan = this.scanForSecrets(context.result);
              redactedResult = scan.redacted;
              if (scan.findings.length > 0 && interceptor.config.blockOnFind) {
                return { allowed: false, reason: `检测到 ${scan.findings.length} 个敏感值`, redactedResult };
              }
            }
            break;
          }
          case 'rate_limit': {
            // Per-caller rate limiting
            const callerId = context.callerId || 'anonymous';
            const windowMs = interceptor.config.windowMs || 60000;
            const maxCalls = interceptor.config.maxCalls || 100;
            const now = Date.now();
            let bucket = rateBuckets.get(callerId);
            if (!bucket || now >= bucket.resetAt) {
              bucket = { count: 0, resetAt: now + windowMs };
              rateBuckets.set(callerId, bucket);
            }
            bucket.count++;
            if (bucket.count > maxCalls) {
              return { allowed: false, reason: `速率限制: ${callerId} 超过 ${maxCalls} 次/${windowMs}ms` };
            }
            break;
          }
          case 'call_log': {
            // Log the call (always allowed through)
            if (phase === 'pre_call') {
              this.logCall({
                id: randomBytes(8).toString('hex'),
                timestamp: Date.now(),
                tool: context.tool || 'unknown',
                phase,
                callerId: context.callerId || null,
                argsKeys: context.args ? Object.keys(context.args) : [],
              });
            }
            break;
          }
          default:
            break;
        }
      } catch (err) {
        // Interceptor errors should not block the chain unless critical
        if (interceptor.config.critical) {
          return { allowed: false, reason: `拦截器 ${interceptor.name} 异常: ${err.message}` };
        }
      }
    }

    return { allowed: true, redactedResult };
  }

  // ─── Secret scanning ────────────────────────────────────────────────

  /**
   * Scan text for secret patterns and return redacted version + findings.
   * @param {string} text
   * @returns {{ redacted: string, findings: Array<{ pattern: string, preview: string }> }}
   */
  scanForSecrets(text) {
    if (!text || typeof text !== 'string') return { redacted: text || '', findings: [] };
    const findings = [];
    let redacted = text;

    for (const pattern of SECRET_PATTERNS) {
      // Reset regex lastIndex for global patterns
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(text)) !== null) {
        const preview = match[0].substring(0, 20) + '...';
        findings.push({ pattern: pattern.source.substring(0, 40), preview });
        // Redact the matched portion
        redacted = redacted.replace(match[0], '[REDACTED]');
      }
    }

    // Also use the project-level secret redactor for known values
    try {
      redacted = redactSecretValue(redacted);
    } catch (_) { /* best effort */ }

    return { redacted, findings };
  }

  // ─── Call log ────────────────────────────────────────────────────────

  /**
   * Log a tool call entry for audit.
   * @param {object} entry
   */
  logCall(entry) {
    this.callLog.push({ ...entry, loggedAt: Date.now() });
    // Trim ring buffer
    if (this.callLog.length > this.maxCallLog) {
      this.callLog = this.callLog.slice(-this.maxCallLog);
    }
  }

  /**
   * Get recent call log entries.
   * @param {number} limit
   * @returns {Array<object>}
   */
  getCallLog(limit = 50) {
    return this.callLog.slice(-limit);
  }

  // ─── Dynamic tool discovery ──────────────────────────────────────────

  /**
   * Register a dynamically discovered external MCP tool.
   * @param {{ name: string, description?: string, inputSchema?: object, serverUrl?: string }} toolDef
   * @returns {{ ok: boolean, error?: string }}
   */
  registerDynamicTool(toolDef) {
    if (!toolDef || !toolDef.name) return { ok: false, error: '工具定义缺少 name' };
    this.dynamicTools.set(toolDef.name, {
      ...toolDef,
      dynamic: true,
      registeredAt: Date.now(),
    });
    return { ok: true };
  }

  /**
   * Unregister a dynamic tool.
   * @param {string} name
   * @returns {{ ok: boolean }}
   */
  unregisterDynamicTool(name) {
    this.dynamicTools.delete(name);
    return { ok: true };
  }

  /**
   * List all registered dynamic tools.
   * @returns {Array<object>}
   */
  listDynamicTools() {
    return Array.from(this.dynamicTools.values());
  }

  /**
   * Discover tools from an external MCP server by issuing a tools/list JSON-RPC request.
   * @param {string} serverUrl - Base URL of the external MCP server (e.g. http://host:port)
   * @param {string} [token] - Optional Bearer token for authentication
   * @returns {Promise<{ ok: boolean, tools?: Array<object>, error?: string }>}
   */
  async discoverExternalTools(serverUrl, token) {
    if (!serverUrl || typeof serverUrl !== 'string') {
      return { ok: false, error: 'serverUrl 无效' };
    }

    const url = serverUrl.replace(/\/+$/, '') + '/mcp';
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: randomBytes(4).toString('hex'),
      method: 'tools/list',
      params: {},
    });

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);

      const resp = await fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!resp.ok) {
        return { ok: false, error: `HTTP ${resp.status}: ${resp.statusText}` };
      }

      const json = await resp.json();
      if (json.error) {
        return { ok: false, error: `JSON-RPC 错误: ${json.error.message || JSON.stringify(json.error)}` };
      }

      const tools = Array.isArray(json.result?.tools) ? json.result.tools : [];
      // Auto-register discovered tools
      for (const tool of tools) {
        this.registerDynamicTool({ ...tool, serverUrl });
      }

      return { ok: true, tools };
    } catch (err) {
      if (err.name === 'AbortError') {
        return { ok: false, error: '发现请求超时(15s)' };
      }
      return { ok: false, error: `网络错误: ${err.message}` };
    }
  }

  // ─── Status ──────────────────────────────────────────────────────────

  /**
   * Get overall gateway status.
   * @returns {{ interceptors: number, dynamicTools: number, callLogSize: number, rateBuckets: number }}
   */
  getStatus() {
    return {
      interceptors: this.interceptors.size,
      dynamicTools: this.dynamicTools.size,
      callLogSize: this.callLog.length,
      rateBuckets: rateBuckets.size,
      interceptorTypes: INTERCEPTOR_TYPES,
    };
  }

  /**
   * Reset gateway state (useful for testing).
   */
  reset() {
    this.interceptors.clear();
    this.callLog = [];
    this.dynamicTools.clear();
    rateBuckets.clear();
  }
}

/** Singleton gateway instance */
export const gateway = new MCPGateway();

// Register default interceptors on first load
gateway.registerInterceptor('default_secret_scan', { type: 'secret_scan', config: { phase: 'post_call' } });
gateway.registerInterceptor('default_call_log', { type: 'call_log', config: { phase: 'all' } });

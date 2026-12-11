/**
 * Multi-Model Router + Fallback Chain
 * 
 * 不同任务用不同模型，主模型超时/限流时按优先级降级到备用模型。
 * 支持 circuit breaker、cost telemetry、per-profile budget。
 * 
 * 参考: Harbor Multi-Model AI Architectures, Oronts AI Orchestration, Socratopia Ch.17
 */

import { callOpenAI, getAiConfig } from '../ai.js';
import { recordAgentAuditEvent } from '../../lib/db.js';

/** 模型路由 Profile 定义 */
const MODEL_PROFILES = {
  investigation: {
    label: '调查诊断',
    primary: null,       // null = 使用全局默认配置
    fallback: [],
    maxCostPerCall: 0.05,
    timeoutMs: 60000,
    description: '复杂推理、根因分析、多步骤规划',
  },
  simple_query: {
    label: '简单查询',
    primary: null,
    fallback: [],
    maxCostPerCall: 0.01,
    timeoutMs: 15000,
    description: '列表查询、状态检查、简单问答',
  },
  plan_generation: {
    label: '计划生成',
    primary: null,
    fallback: [],
    maxCostPerCall: 0.10,
    timeoutMs: 90000,
    description: '结构化执行计划、风险评估、回滚方案',
  },
  reflection: {
    label: '反思总结',
    primary: null,
    fallback: [],
    maxCostPerCall: 0.02,
    timeoutMs: 30000,
    description: '事后复盘、经验提取、模式识别',
  },
};

/** Circuit breaker 状态 */
const circuitBreakers = new Map();
const CIRCUIT_BREAKER_THRESHOLD = 3;   // 连续失败次数触发熔断
const CIRCUIT_RESET_TIMEOUT = 60000;    // 熔断重置时间 (ms)

/** Cost telemetry 累计器 */
const costTelemetry = {
  totalCalls: 0,
  totalCost: 0,
  byProfile: {},
};

/**
 * 获取 circuit breaker 状态
 */
function getCircuitState(profileName) {
  if (!circuitBreakers.has(profileName)) {
    circuitBreakers.set(profileName, { failures: 0, lastFailure: 0, open: false, openedAt: 0 });
  }
  return circuitBreakers.get(profileName);
}

/**
 * 记录成功调用，重置 circuit breaker
 */
function recordSuccess(profileName) {
  const cb = getCircuitState(profileName);
  cb.failures = 0;
  cb.open = false;
}

/**
 * 记录失败调用，可能触发熔断
 */
function recordFailure(profileName) {
  const cb = getCircuitState(profileName);
  cb.failures++;
  cb.lastFailure = Date.now();
  if (cb.failures >= CIRCUIT_BREAKER_THRESHOLD) {
    cb.open = true;
    cb.openedAt = Date.now();
  }
}

/**
 * 检查 circuit breaker 是否允许请求通过
 */
function isCircuitOpen(profileName) {
  const cb = getCircuitState(profileName);
  if (!cb.open) return false;
  
  // 超时后自动半开（允许一次试探）
  if (Date.now() - cb.openedAt > CIRCUIT_RESET_TIMEOUT) {
    cb.open = false;
    cb.failures = 0;
    return false;
  }
  return true;
}

/**
 * 更新 cost telemetry
 */
function updateCostTelemetry(profileName, cost) {
  costTelemetry.totalCalls++;
  costTelemetry.totalCost += cost || 0;
  
  if (!costTelemetry.byProfile[profileName]) {
    costTelemetry.byProfile[profileName] = { calls: 0, cost: 0 };
  }
  costTelemetry.byProfile[profileName].calls++;
  costTelemetry.byProfile[profileName].cost += cost || 0;
}

/**
 * ModelRouter — 多模型路由与降级链
 */
export class ModelRouter {
  /**
   * 根据任务 profile 选择合适的模型并调用
   * @param {string} profileName - 路由 profile 名称
   * @param {object} options - callOpenAI 兼容参数
   * @param {function} [onEvent] - SSE 事件回调
   * @returns {Promise<object>} LLM 响应
   */
  static async route(profileName, options = {}, onEvent = null) {
    const profile = MODEL_PROFILES[profileName];
    if (!profile) {
      // 未知 profile，直接使用默认配置
      return callOpenAI(options);
    }
    
    // 检查 circuit breaker
    if (isCircuitOpen(profileName)) {
      onEvent?.({ type: 'model_fallback', reason: `Circuit breaker open for ${profileName}`, profile });
      
      // 尝试 fallback 链
      for (const fallback of profile.fallback) {
        try {
          const result = await callOpenAI({ ...options, model: fallback.model });
          recordSuccess(profileName);
          updateCostTelemetry(profileName, result?.usage?.cost);
          return result;
        } catch { /* try next fallback */ }
      }
      
      // 所有 fallback 都失败，使用默认配置重试一次
      try {
        const result = await callOpenAI(options);
        recordSuccess(profileName);
        updateCostTelemetry(profileName, result?.usage?.cost);
        return result;
      } catch (error) {
        recordFailure(profileName);
        throw error;
      }
    }
    
    // 正常路径：尝试 primary → fallbacks → default
    const candidates = [
      profile.primary ? { ...options, model: profile.primary } : options,
      ...profile.fallback.map(f => ({ ...options, model: f.model })),
      options, // 最终兜底：全局默认
    ];
    
    let lastError;
    for (let i = 0; i < candidates.length; i++) {
      try {
        const candidate = candidates[i];
        const isFallback = i > 0;
        
        if (isFallback) {
          onEvent?.({ 
            type: 'model_fallback', 
            attempt: i, 
            model: candidate.model || 'default',
            profile: profile.label,
          });
        }
        
        const result = await callOpenAI(candidate);
        recordSuccess(profileName);
        updateCostTelemetry(profileName, result?.usage?.cost);
        
        // 记录路由决策审计
        if (i > 0) {
          recordAgentAuditEvent({
            eventType: 'model_routed',
            actor: 'model-router',
            toolName: profileName,
            decision: `fallback_to_${candidate.model || 'default'}`,
            reason: `Primary failed after ${i} attempt(s)`,
            details: { profile, attempt: i, candidates: candidates.length },
          });
        }
        
        return result;
      } catch (error) {
        lastError = error;
        // 区分可重试错误和致命错误
        if (isFatalError(error)) {
          recordFailure(profileName);
          throw error;
        }
        // 继续下一个 candidate
      }
    }
    
    recordFailure(profileName);
    throw lastError;
  }
  
  /**
   * 获取所有可用的路由 profiles
   */
  static getProfiles() {
    return Object.entries(MODEL_PROFILES).map(([key, val]) => ({
      name: key,
      ...val,
      circuitState: getCircuitState(key),
    }));
  }
  
  /**
   * 获取 cost telemetry 快照
   */
  static getCostTelemetry() {
    return { ...costTelemetry };
  }
  
  /**
   * 重置指定 profile 的 circuit breaker
   */
  static resetCircuit(profileName) {
    circuitBreakers.delete(profileName);
  }
  
  /**
   * 动态注册或更新路由 profile
   */
  static registerProfile(name, config) {
    MODEL_PROFILES[name] = { ...MODEL_PROFILES[name], ...config };
  }
}

/**
 * 判断是否为不可重试的致命错误
 */
function isFatalError(error) {
  const msg = (error?.message || '').toLowerCase();
  return msg.includes('unauthorized') 
    || msg.includes('forbidden') 
    || msg.includes('invalid_api_key')
    || msg.includes('model_not_found');
}

export default ModelRouter;
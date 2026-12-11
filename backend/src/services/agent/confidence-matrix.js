/**
 * Confidence × Criticality 双轴决策矩阵
 * 
 * 置信度和关键性是正交的两个维度：
 * - confidence: LLM 对自身判断的校准分数 (0-1)，基于证据充分性、历史相似度等
 * - criticality: 由系统属性决定（环境标签、影响范围），非 Agent 自评
 * 
 * 单一阈值是危险的。高置信度 + 低关键性 = 自动执行；
 * 低置信度 + 高关键性 = 必须人工审批。
 * 
 * 参考: Zof.ai, Scutum Risk-Bounded Remediation, JIDMIS L1 SRE
 */

/** 决策动作类型 */
export const DECISION_ACTION = {
  AUTO_EXECUTE: 'auto_execute',         // 自动执行，无需确认
  DRY_RUN_THEN_ASK: 'dry_run_then_ask', // 先 dry-run，展示结果后请求确认
  REQUIRE_APPROVAL: 'require_approval',  // 强制人工审批
  SUGGEST_ONLY: 'suggest_only',          // 仅建议，不执行
};

/** 关键性等级 */
export const CRITICALITY_LEVEL = {
  LOW: 'low',        // 开发/测试环境，可回滚
  MEDIUM: 'medium',  // staging 环境或单服务影响
  HIGH: 'high',      // 生产环境、多服务、不可逆操作
};

/** 置信度阈值 */
const CONFIDENCE_THRESHOLDS = {
  HIGH: 0.85,    // ≥ 0.85 视为高置信
  LOW: 0.50,     // < 0.50 视为低置信
};

/**
 * 工具关键性映射表
 * criticality 由系统属性决定，不由 LLM 自评
 */
const TOOL_CRITICALITY = {
  // === 高风险（生产/不可逆）===
  'compose.down': CRITICALITY_LEVEL.HIGH,
  'compose.rm': CRITICALITY_LEVEL.HIGH,
  'volume.remove': CRITICALITY_LEVEL.HIGH,
  'backup.restore': CRITICALITY_LEVEL.HIGH,
  'database.drop': CRITICALITY_LEVEL.HIGH,
  'container.remove': CRITICALITY_LEVEL.HIGH,
  
  // === 中风险（写操作，可部分回滚）===
  'compose.stop': CRITICALITY_LEVEL.MEDIUM,
  'compose.restart': CRITICALITY_LEVEL.MEDIUM,
  'compose.up': CRITICALITY_LEVEL.MEDIUM,
  'compose.pull': CRITICALITY_LEVEL.MEDIUM,
  'cron.create': CRITICALITY_LEVEL.MEDIUM,
  'cron.edit': CRITICALITY_LEVEL.MEDIUM,
  'cron.delete': CRITICALITY_LEVEL.MEDIUM,
  'alert.create': CRITICALITY_LEVEL.MEDIUM,
  'backup.trigger': CRITICALITY_LEVEL.MEDIUM,
  
  // === 低风险（只读/查询）===
  // 未列出的工具默认为 LOW
};

/**
 * 计算决策矩阵结果
 * @param {object} params
 * @param {string} params.toolName - 工具名称
 * @param {number} params.confidence - LLM 自评置信度 (0-1)，默认 0.7
 * @param {string} [params.environment] - 环境标签 (production/staging/dev)
 * @param {boolean} [params.isProduction] - 是否生产环境
 * @param {number} [params.affectedServices] - 受影响服务数量
 * @param {boolean} [params.isIrreversible] - 是否不可逆操作
 * @returns {{ action: string, criticality: string, confidenceTier: string, reason: string }}
 */
export function evaluateDecisionMatrix({
  toolName,
  confidence = 0.7,
  environment,
  isProduction = false,
  affectedServices = 1,
  isIrreversible = false,
} = {}) {
  // 1. 计算 criticality（系统属性，非 LLM 自评）
  let criticality = TOOL_CRITICALITY[toolName] || CRITICALITY_LEVEL.LOW;
  
  // 环境升级：生产环境自动提升一级
  if ((isProduction || environment === 'production' || environment === 'prod') 
      && criticality !== CRITICALITY_LEVEL.HIGH) {
    criticality = criticality === CRITICALITY_LEVEL.LOW 
      ? CRITICALITY_LEVEL.MEDIUM 
      : CRITICALITY_LEVEL.HIGH;
  }
  
  // 多服务影响升级
  if (affectedServices > 3 && criticality === CRITICALITY_LEVEL.LOW) {
    criticality = CRITICALITY_LEVEL.MEDIUM;
  }
  
  // 不可逆操作强制 HIGH
  if (isIrreversible) criticality = CRITICALITY_LEVEL.HIGH;
  
  // 2. 计算 confidence tier
  const confidenceTier = confidence >= CONFIDENCE_THRESHOLDS.HIGH 
    ? 'high' 
    : confidence < CONFIDENCE_THRESHOLDS.LOW 
      ? 'low' 
      : 'medium';
  
  // 3. 决策矩阵查表
  let action, reason;
  
  if (criticality === CRITICALITY_LEVEL.HIGH) {
    if (confidenceTier === 'high') {
      action = DECISION_ACTION.DRY_RUN_THEN_ASK;
      reason = '高关键性+高置信度：先 dry-run 验证再请求确认';
    } else {
      action = DECISION_ACTION.REQUIRE_APPROVAL;
      reason = '高关键性：无论置信度如何都必须人工审批';
    }
  } else if (criticality === CRITICALITY_LEVEL.MEDIUM) {
    if (confidenceTier === 'high') {
      action = DECISION_ACTION.AUTO_EXECUTE;
      reason = '中关键性+高置信度：自动执行';
    } else if (confidenceTier === 'medium') {
      action = DECISION_ACTION.DRY_RUN_THEN_ASK;
      reason = '中关键性+中等置信度：dry-run 后确认';
    } else {
      action = DECISION_ACTION.REQUIRE_APPROVAL;
      reason = '中关键性+低置信度：需要人工审批';
    }
  } else {
    // LOW criticality
    if (confidenceTier === 'low') {
      action = DECISION_ACTION.SUGGEST_ONLY;
      reason = '低关键性+低置信度：仅提供建议';
    } else {
      action = DECISION_ACTION.AUTO_EXECUTE;
      reason = '低关键性：自动执行';
    }
  }
  
  return {
    action,
    criticality,
    confidenceTier,
    confidenceScore: confidence,
    reason,
    toolName,
  };
}

/**
 * 从 LLM 响应中提取结构化置信度评分
 * @param {string} llmResponse - LLM 原始文本响应
 * @returns {{ confidence: number, evidence: string[] } | null}
 */
export function extractConfidenceFromLLM(llmResponse) {
  if (!llmResponse) return null;
  
  // 尝试匹配 JSON 格式的置信度声明
  const jsonMatch = llmResponse.match(/\{\s*"confidence"\s*:\s*([\d.]+)\s*,\s*"evidence"\s*:\s*\[([^\]]*)\]\s*\}/);
  if (jsonMatch) {
    const confidence = parseFloat(jsonMatch[1]);
    const evidence = jsonMatch[2].split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    if (!isNaN(confidence) && confidence >= 0 && confidence <= 1) {
      return { confidence, evidence };
    }
  }
  
  // 尝试匹配简单格式: "confidence: 0.85" 或 "置信度: 85%"
  const simpleMatch = llmResponse.match(/(?:confidence|置信度)[：:\s]*([\d.]+)\s*%?/i);
  if (simpleMatch) {
    let confidence = parseFloat(simpleMatch[1]);
    if (confidence > 1) confidence /= 100; // 处理百分比格式
    if (!isNaN(confidence) && confidence >= 0 && confidence <= 1) {
      return { confidence, evidence: [] };
    }
  }
  
  return null;
}

/**
 * 获取工具的默认关键性等级
 */
export function getToolCriticality(toolName) {
  return TOOL_CRITICALITY[toolName] || CRITICALITY_LEVEL.LOW;
}

/**
 * 获取决策矩阵的完整配置（供前端/审计使用）
 */
export function getDecisionMatrixConfig() {
  return {
    thresholds: CONFIDENCE_THRESHOLDS,
    toolCriticality: TOOL_CRITICALITY,
    actions: DECISION_ACTION,
    levels: CRITICALITY_LEVEL,
  };
}
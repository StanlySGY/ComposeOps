/**
 * @experimental — 此模块尚未集成到生产运行时，仅由测试覆盖。
 * 未来版本可能通过路由或引擎自动接入。
 */
/**
 * DAG 工作流引擎 — 将 Agent 计划编译为有向无环图,支持并行步骤执行。
 *
 * 核心能力:
 *  1. compileDAG(plan) — 从 LLM 生成的计划中提取步骤依赖关系,构建 DAG
 *  2. topologicalSort(dag) — 拓扑排序确定执行顺序
 *  3. executeDAG(dag, executor) — 按层并行执行无依赖步骤
 *  4. detectCycles(dag) — 检测循环依赖并报告
 *  5. getExecutionLayers(dag) — 返回可并行的层级分组
 *
 * 设计原则:
 *  - 编译时完全确定拓扑,运行时只按层派发
 *  - 上游失败自动跳过下游(标记为 SKIPPED)
 *  - 无依赖步骤并行执行(利用 Promise.allSettled)
 *  - 循环依赖检测,发现环则拒绝执行并报告
 */

/**
 * @typedef {Object} DAGNode
 * @property {string} id — 步骤唯一标识
 * @property {string} action — 动作描述
 * @property {string} tool — 工具名
 * @property {string} risk — low|medium|high
 * @property {string[]} dependsOn — 依赖的步骤 ID 列表
 * @property {Object} [params] — 工具参数
 */

/**
 * @typedef {Object} DAG
 * @property {Map<string, DAGNode>} nodes — id -> node
 * @property {Map<string, string[]>} edges — id -> [dependent ids]
 * @property {string[]} roots — 无依赖的根节点
 * @property {string[][]} layers — 拓扑层级(每层可并行)
 */

/**
 * 从 LLM 计划生成 DAG。
 * 计划格式: { goal, steps: [{ action, tool, risk, depends_on?: [step indices] }], risks, rollback }
 * @param {Object} plan — LLM 生成的计划对象
 * @returns {DAG}
 */
export function compileDAG(plan) {
  const steps = Array.isArray(plan?.steps) ? plan.steps : [];
  const nodes = new Map();
  const edges = new Map();

  // 创建节点
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const id = step.id || `step_${i}`;
    nodes.set(id, {
      id,
      action: String(step.action || ''),
      tool: String(step.tool || ''),
      risk: String(step.risk || 'medium'),
      dependsOn: Array.isArray(step.depends_on) ? step.depends_on.map(d => {
        // 支持数字索引或字符串 ID
        if (typeof d === 'number' && steps[d]) return steps[d].id || `step_${d}`;
        return String(d);
      }) : [],
      params: step.params || null,
    });
    edges.set(id, []);
  }

  // 构建边(反向:依赖 -> 被依赖)
  const roots = [];
  for (const [id, node] of nodes) {
    if (node.dependsOn.length === 0) {
      roots.push(id);
    }
    for (const dep of node.dependsOn) {
      if (nodes.has(dep)) {
        edges.get(dep).push(id);
      }
    }
  }

  // 检测循环
  const cycles = detectCycles(nodes, edges);
  if (cycles.length > 0) {
    throw new Error(`DAG 包含循环依赖: ${cycles.map(c => c.join(' → ')).join('; ')}`);
  }

  // 计算拓扑层级
  const layers = getExecutionLayers(nodes, edges);

  return { nodes, edges, roots, layers };
}

/**
 * 检测 DAG 中的循环依赖(Kahn's algorithm)。
 * @param {Map<string, DAGNode>} nodes
 * @param {Map<string, string[]>} edges
 * @returns {string[][]} 检测到的环列表
 */
export function detectCycles(nodes, edges) {
  const inDegree = new Map();
  for (const id of nodes.keys()) inDegree.set(id, 0);

  for (const [, deps] of edges) {
    for (const dep of deps) {
      if (inDegree.has(dep)) inDegree.set(dep, inDegree.get(dep) + 1);
    }
  }

  const queue = [];
  for (const [id, deg] of inDegree) {
    if (deg === 0) queue.push(id);
  }

  let visited = 0;
  while (queue.length > 0) {
    const id = queue.shift();
    visited++;
    for (const dep of (edges.get(id) || [])) {
      const newDeg = inDegree.get(dep) - 1;
      inDegree.set(dep, newDeg);
      if (newDeg === 0) queue.push(dep);
    }
  }

  // 未访问的节点说明在环中
  const cycles = [];
  if (visited < nodes.size) {
    // Kahn's algorithm: unvisited nodes are in cycles
    const visitedSet = new Set();
    const q2 = [];
    for (const [id, deg] of inDegree) {
      if (deg === 0) q2.push(id);
    }
    while (q2.length > 0) {
      const id = q2.shift();
      visitedSet.add(id);
      for (const dep of (edges.get(id) || [])) {
        const nd = inDegree.get(dep) - 1;
        inDegree.set(dep, nd);
        if (nd === 0) q2.push(dep);
      }
    }
    const cycleNodes = [...nodes.keys()].filter(id => !visitedSet.has(id));
    if (cycleNodes.length > 0) {
      cycles.push(cycleNodes);
    }
  }

  return cycles;
}

/**
 * 计算拓扑层级 — 每层内的节点可以并行执行。
 * @param {Map<string, DAGNode>} nodes
 * @param {Map<string, string[]>} edges
 * @returns {string[][]}
 */
export function getExecutionLayers(nodes, edges) {
  const inDegree = new Map();
  for (const id of nodes.keys()) inDegree.set(id, 0);

  for (const [, deps] of edges) {
    for (const dep of deps) {
      if (inDegree.has(dep)) inDegree.set(dep, inDegree.get(dep) + 1);
    }
  }

  const layers = [];
  let currentLayer = [...nodes.keys()].filter(id => inDegree.get(id) === 0);
  const processed = new Set();

  while (currentLayer.length > 0) {
    layers.push([...currentLayer]);
    const nextLayer = [];
    for (const id of currentLayer) {
      processed.add(id);
      for (const dep of (edges.get(id) || [])) {
        if (!processed.has(dep)) {
          const newDeg = inDegree.get(dep) - 1;
          inDegree.set(dep, newDeg);
          if (newDeg === 0) nextLayer.push(dep);
        }
      }
    }
    currentLayer = nextLayer;
  }

  return layers;
}

/**
 * 拓扑排序(线性顺序)。
 * @param {DAG} dag
 * @returns {string[]}
 */
export function topologicalSort(dag) {
  const result = [];
  for (const layer of dag.layers) {
    result.push(...layer);
  }
  return result;
}

/**
 * DAG 执行器 — 按层并行执行步骤。
 * @param {DAG} dag
 * @param {Object} options
 * @param {Function} options.executeStep — async (node: DAGNode) => { success, result, error }
 * @param {Function} [options.onLayerStart] — (layerIndex, nodeIds) => void
 * @param {Function} [options.onStepComplete] — (nodeId, outcome) => void
 * @param {AbortSignal} [options.signal] — 取消信号
 * @returns {Promise<Object>} { results: Map, failedSteps: string[], skippedSteps: string[] }
 */
export async function executeDAG(dag, options = {}) {
  const { executeStep, onLayerStart, onStepComplete, signal } = options;
  if (typeof executeStep !== 'function') {
    throw new Error('executeStep 必须是函数');
  }

  const results = new Map();
  const failedSteps = [];
  const skippedSteps = [];

  for (let layerIdx = 0; layerIdx < dag.layers.length; layerIdx++) {
    if (signal?.aborted) {
      // 标记剩余所有步骤为 SKIPPED
      for (const layer of dag.layers.slice(layerIdx)) {
        for (const id of layer) {
          skippedSteps.push(id);
          results.set(id, { status: 'SKIPPED', reason: 'aborted' });
        }
      }
      break;
    }

    const layer = dag.layers[layerIdx];
    onLayerStart?.(layerIdx, layer);

    // 检查是否有上游失败
    const blockedByFailure = layer.filter(id => {
      const node = dag.nodes.get(id);
      return node.dependsOn.some(dep => {
        const depResult = results.get(dep);
        return depResult && depResult.status === 'FAILED';
      });
    });

    // 分离可执行和被阻塞的步骤
    const executable = layer.filter(id => !blockedByFailure.includes(id));
    const blocked = blockedByFailure;

    for (const id of blocked) {
      skippedSteps.push(id);
      results.set(id, { status: 'SKIPPED', reason: 'upstream_failure' });
      onStepComplete?.(id, { status: 'SKIPPED', reason: 'upstream_failure' });
    }

    if (executable.length === 0) continue;

    // 并行执行当前层
    const promises = executable.map(async (id) => {
      const node = dag.nodes.get(id);
      try {
        const outcome = await executeStep(node);
        results.set(id, { status: outcome.success ? 'COMPLETED' : 'FAILED', ...outcome });
        if (!outcome.success) failedSteps.push(id);
        onStepComplete?.(id, { status: outcome.success ? 'COMPLETED' : 'FAILED', ...outcome });
        return { id, success: outcome.success };
      } catch (error) {
        results.set(id, { status: 'FAILED', error: error.message });
        failedSteps.push(id);
        onStepComplete?.(id, { status: 'FAILED', error: error.message });
        return { id, success: false };
      }
    });

    await Promise.allSettled(promises);
  }

  return { results, failedSteps, skippedSteps, totalSteps: dag.nodes.size };
}

/**
 * 从 DAG 生成人类可读的执行计划描述。
 * @param {DAG} dag
 * @returns {string}
 */
export function describeDAG(dag) {
  const lines = [`执行计划(${dag.nodes.size} 步, ${dag.layers.length} 层):`];
  for (let i = 0; i < dag.layers.length; i++) {
    const layer = dag.layers[i];
    const parallel = layer.length > 1 ? ' [并行]' : '';
    lines.push(`  第 ${i + 1} 层${parallel}:`);
    for (const id of layer) {
      const node = dag.nodes.get(id);
      const deps = node.dependsOn.length > 0 ? ` (依赖: ${node.dependsOn.join(', ')})` : '';
      lines.push(`    - ${id}: ${node.action} [${node.risk}]${deps}`);
    }
  }
  return lines.join('\n');
}

/**
 * 验证计划是否适合 DAG 执行。
 * @param {Object} plan
 * @returns {{ valid: boolean, reason?: string, dag?: DAG }}
 */
export function validatePlanForDAG(plan) {
  if (!plan || typeof plan !== 'object') return { valid: false, reason: '计划为空' };
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) return { valid: false, reason: '无步骤' };
  if (plan.skip === true) return { valid: false, reason: '计划标记为 skip' };

  try {
    const dag = compileDAG(plan);
    return { valid: true, dag };
  } catch (error) {
    return { valid: false, reason: error.message };
  }
}

export default {
  compileDAG,
  detectCycles,
  getExecutionLayers,
  topologicalSort,
  executeDAG,
  describeDAG,
  validatePlanForDAG,
};

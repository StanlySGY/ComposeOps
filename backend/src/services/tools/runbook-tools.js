/**
 * Runbook 域工具注册(runbook.create / runbook.list / runbook.use)。
 * 让 Agent 可以创建、列出和执行运维手册（Runbook），将常见操作流程固化。
 */
import { randomUUID } from 'node:crypto';

// In-memory runbook store (persisted via settings table)
const RUNBOOK_SETTING_KEY = 'agent.runbooks';

function loadRunbooks() {
  try {
    const { getSetting } = require('../../lib/db.js');
    const raw = getSetting(RUNBOOK_SETTING_KEY, '[]');
    return JSON.parse(raw);
  } catch { return []; }
}

function saveRunbooks(runbooks) {
  const { setSetting } = require('../../lib/db.js');
  setSetting(RUNBOOK_SETTING_KEY, JSON.stringify(runbooks));
}

export function registerRunbookTools(agent) {
  agent
    .registerTool('runbook.create', {
      description: '创建运维手册（Runbook）：将常见操作流程固化为可重复使用的步骤模板。每个 Runbook 包含名称、描述和有序步骤列表',
      category: 'maintenance',
      requiredPermission: 'admin',
      confirmationRequired: true,
      requiresProject: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 200, description: 'Runbook 名称' },
          description: { type: 'string', maxLength: 1000, description: '适用场景描述' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '步骤标题' },
                tool: { type: 'string', description: '建议使用的工具名（如 compose.restart、diagnostic.probe）' },
                detail: { type: 'string', description: '操作说明' },
              },
            },
            description: '有序步骤列表',
          },
          tags: { type: 'array', items: { type: 'string' }, description: '标签（如 emergency、maintenance）' },
        },
        required: ['name', 'steps'],
      },
      execute: async (params) => {
        const runbooks = loadRunbooks();
        const runbook = {
          id: randomUUID(),
          name: params.name,
          description: params.description || '',
          steps: params.steps,
          tags: params.tags || [],
          createdAt: new Date().toISOString(),
          usageCount: 0,
        };
        runbooks.push(runbook);
        saveRunbooks(runbooks);
        return { ok: true, runbook };
      },
    })
    .registerTool('runbook.list', {
      description: '列出所有已创建的运维手册（Runbook），可按标签过滤',
      category: 'maintenance',
      requiredPermission: 'readonly',
      confirmationRequired: false,
      requiresProject: false,
      parameters: {
        type: 'object',
        properties: {
          tag: { type: 'string', description: '按标签过滤（可选）' },
        },
      },
      execute: async (params) => {
        let runbooks = loadRunbooks();
        if (params.tag) runbooks = runbooks.filter(r => r.tags?.includes(params.tag));
        return { runbooks: runbooks.map(r => ({ id: r.id, name: r.name, description: r.description, stepCount: r.steps.length, tags: r.tags, usageCount: r.usageCount, createdAt: r.createdAt })) };
      },
    })
    .registerTool('runbook.use', {
      description: '加载指定 Runbook 的完整步骤列表，按顺序执行。Agent 应逐步执行每个步骤并在每步完成后确认结果',
      category: 'maintenance',
      requiredPermission: 'admin',
      confirmationRequired: true,
      requiresProject: false,
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Runbook ID（runbook.list 返回）' },
        },
        required: ['id'],
      },
      execute: async (params) => {
        const runbooks = loadRunbooks();
        const runbook = runbooks.find(r => r.id === params.id);
        if (!runbook) throw Object.assign(new Error('Runbook 不存在'), { statusCode: 404 });
        runbook.usageCount = (runbook.usageCount || 0) + 1;
        saveRunbooks(runbooks);
        return {
          runbook: { id: runbook.id, name: runbook.name, description: runbook.description },
          steps: runbook.steps,
          note: '请按顺序执行以上步骤。每步完成后确认结果再进入下一步；任何步骤失败应停止并报告。',
        };
      },
    });
  return agent;
}

// Phase 3: Runbook executable steps with tool binding
// When a runbook step has "tool" and "params" fields, it can be executed
// via the agent's tool registry instead of just being displayed as text.
export function isExecutableStep(step) {
  return step && typeof step === 'object' && step.tool && typeof step.tool === 'string';
}

export function formatRunbookStep(step, index) {
  if (isExecutableStep(step)) {
    return `步骤 ${index + 1}: [可执行] ${step.description || step.tool}\n  工具: ${step.tool}\n  参数: ${JSON.stringify(step.params || {})}`;
  }
  return `步骤 ${index + 1}: ${typeof step === 'string' ? step : step.description || JSON.stringify(step)}`;
}

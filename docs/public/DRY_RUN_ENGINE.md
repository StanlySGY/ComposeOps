# Dry-Run Engine（预检引擎）

## 概述

Dry-Run Engine 在执行写操作前进行预检验证，提前发现可能导致失败或危险的问题。它是 Agent 安全执行链路的第一道防线。

## 工作原理

1. **工具注册**：每个写操作工具可注册 dry-run 检查函数
2. **执行前调用**：`engine.js` 在 `executeScopedTool()` 中，对标记为写操作的 tool 先调用 `DryRunEngine.preCheck(toolName, params)`
3. **结果分类**：
   - `PASS` — 预检通过，正常执行
   - `WARN` — 有风险但可继续，记录到 thoughts 并继续执行
   - `FAIL` — 严重问题，阻止执行并返回错误
   - `SKIP` — 未注册检查的写工具默认跳过（渐进式覆盖）

## API

| 端点 | 方法 | 说明 |
|------|------|------|
| `/ai/agent/executions?hasDryRun=true` | GET | 查询有预检结果的执行记录 |

## 数据模型

Migration v43 在 `agent_executions` 表新增：
- `dry_run_result` — 预检结果 (pass/warn/fail/skip)
- `dry_run_detail` — JSON 详情，包含 reason 和检查项

## 配置

```js
// dry-run-engine.js
DryRunEngine.register('compose.up', async (params) => {
  // 返回 { result: 'pass'|'warn'|'fail', reason: string, details?: object }
});
```

## 前端集成

`AgentDryRunPanel.vue` 在 Agent 工作台的检查面板中展示最近的预检记录，按结果类型着色。

## 设计原则

- **渐进式**：未注册的工具默认 SKIP，不阻断执行
- **非阻塞**：预检引擎错误被 catch，不影响主流程
- **可观测**：所有预检结果持久化到数据库，支持审计回溯

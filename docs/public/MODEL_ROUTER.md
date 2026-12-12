# Multi-Model Router（多模型路由器）

## 概述

根据任务类型智能路由到不同的 LLM 模型/配置，支持成本优化、故障切换和熔断保护。

## 路由 Profile

| Profile | 用途 | 默认策略 |
|---------|------|----------|
| `plan_generation` | Plan 步骤的计划生成 | 低成本快速模型 |
| `investigation` | 主 Tool Loop 的调查推理 | 高质量推理模型 |
| `reflection` | 执行后反思与记忆提取 | 低成本摘要模型 |

## 熔断器模式

- 连续 3 次失败触发 60 秒冷却期
- 冷却期内自动 fallback 到默认 `callOpenAI`
- 冷却期后自动尝试恢复

## API

| 端点 | 方法 | 说明 |
|------|------|------|
| `/ai/agent/model-router/profiles` | GET | 列出所有路由 profile |
| `/ai/agent/model-router/telemetry` | GET | 成本遥测数据 |
| `/ai/agent/model-router/reset/:profileName` | POST | 重置指定 profile 的熔断器 |

## 集成点

`engine.js` 中：
- Plan 步骤使用 `ModelRouter.route('plan_generation', ...)`
- 主 Tool Loop 使用 `ModelRouter.route('investigation', ...)`

未配置 profile 特定模型时，自动 fallback 到默认 `callOpenAI`——完全向后兼容。

## 遥测

每次路由调用记录：profile、选中模型、token 用量、延迟、是否 fallback。通过 telemetry API 查询累计成本。

## 设计原则

- **透明降级**：任何路由失败都回退到默认模型，不中断执行
- **可观测**：完整的调用链遥测
- **渐进采用**：不配置 = 使用默认行为

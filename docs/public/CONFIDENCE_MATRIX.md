# Confidence × Criticality Matrix（置信度×关键性矩阵）

## 概述

用两个正交轴替代单一 riskLevel 评估：
- **Confidence（置信度）**：LLM 对自身决策的自信程度 (0–1)
- **Criticality（关键性）**：操作对系统的影响程度 (low/medium/high/critical)

## 决策矩阵

| Confidence \ Criticality | Low | Medium | High | Critical |
|---------------------------|-----|--------|------|----------|
| ≥ 0.8                     | EXECUTE | EXECUTE | EXECUTE | EXECUTE |
| 0.5–0.8                   | EXECUTE | EXECUTE | APPROVE | APPROVE |
| < 0.5                     | SUGGEST_ONLY | SUGGEST_ONLY | APPROVE | BLOCK |

## 决策结果

- **EXECUTE** — 直接执行
- **APPROVE** — 需要人工确认（设置 `_forceApproval` 标记）
- **SUGGEST_ONLY** — 仅返回建议，不执行操作
- **BLOCK** — 阻止执行

## API

| 端点 | 方法 | 说明 |
|------|------|------|
| `/ai/agent/decision-matrix/config` | GET | 获取当前矩阵配置 |

## 数据模型

Migration v43 在 `agent_executions` 表新增：
- `confidence_score` — LLM 自评置信度
- `criticality_level` — 系统评估的关键性等级

## 集成点

`engine.js` 的 `executeScopedTool()` 在 dry-run 之后、实际执行之前调用矩阵评估。评估结果通过 `executionContext._forceApproval` 与现有审批门协作。

## 设计原则

- **正交分离**：置信度和关键性独立计算，避免单一维度的误判
- **保守优先**：低置信度 + 高关键性 = 阻止执行
- **可配置**：阈值可通过 `getDecisionMatrixConfig()` 调整

# Desired State Reconciliation（期望状态对账）

## 概述

声明式运维的核心组件：用户定义服务的"期望状态"，系统持续检测实际状态与期望的偏差（drift），生成修复提案。

## 工作原理

1. **定义期望**：通过 API 或 Agent 保存项目的服务期望状态（副本数、镜像版本、环境变量等）
2. **检测漂移**：`ReconciliationEngine.reconcile(projectId)` 对比期望与实际
3. **生成提案**：发现偏差时创建 `reconciliation_proposals` 记录
4. **人工审核**：v1 为 observe-only，提案需人工确认后执行

## 漂移类型

| 类型 | 说明 |
|------|------|
| `missing` | 期望中存在但实际缺失的服务/配置 |
| `extra` | 实际中存在但期望中未定义的服务 |
| `different` | 双方都有但配置不同（副本数、镜像等） |
| `healthy` | 完全匹配，无漂移 |

## API

| 端点 | 方法 | 说明 |
|------|------|------|
| `/ai/agent/reconciliation/desired-states/:projectId` | GET | 列出期望状态 |
| `/ai/agent/reconciliation/desired-states` | POST | 保存期望状态 |
| `/ai/agent/reconciliation/desired-states/:projectId/:serviceName` | DELETE | 移除期望状态 |
| `/ai/agent/reconciliation/proposals/:projectId` | GET | 列出待处理提案 |
| `/ai/agent/reconciliation/run/:projectId` | POST | 触发对账 |

## 数据模型

Migration v43 新增：
- `desired_states` — 项目级服务期望状态 (project_id, service_name, spec_json)
- `reconciliation_proposals` — 漂移提案 (project_id, drift_type, detail_json, status)

## 自动触发

`engine.js` 在成功执行写操作后自动调用 `ReconciliationEngine.reconcile()`，检测操作是否引入新的漂移。此调用为非阻塞 try/catch。

## 前端集成

`AgentReconciliationPanel.vue` 提供：
- 一键对账按钮
- 漂移提案列表（按类型着色）
- 期望状态管理（查看/移除）

## 设计原则

- **v1 observe-only**：`applyFix` 只记录意图，不直接执行危险操作
- **非侵入**：对账失败不影响主操作流程
- **声明式**：用户描述"应该是什么样"，系统负责找出差异

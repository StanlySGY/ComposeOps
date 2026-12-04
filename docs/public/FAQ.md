# ComposeOps FAQ

## ComposeOps 适合谁？
面向个人服务器、自托管、Homelab，以及同一信任边界内希望通过 AI 辅助运维 Docker Compose 服务的小团队。

## 为什么不直接使用 Dockge？
Dockge 专注于 Compose 管理。ComposeOps 在此基础上增加了 AI Agent、审批门、长期记忆、工作流、备份与运维自动化能力。

## 为什么不直接使用 Portainer？
Portainer 更偏向通用容器管理平台。ComposeOps 更聚焦个人服务器与 Docker Compose 场景，并强调 AI 运维体验。

## AI 会直接执行危险操作吗？
不会。高风险操作需要通过 Approval Gate 明确确认后才会执行。

## 是否支持多节点？
支持 Local、TCP、SSH Docker Host 管理。

## 是否支持离线使用？
基础运维功能可以。AI 能力取决于所配置的模型服务。

## 是否适合作为企业多租户平台？
不适合不可信租户共享宿主的场景。ComposeOps 支持 admin/operator/viewer 及节点、项目授权，但这属于应用层权限，不提供内核或 Docker 多租户隔离。具体见 [成员权限](TEAM_ACCESS.md) 和 [运维手册的支持范围](OPERATIONS_HANDBOOK.md#支持范围与上线条件)。

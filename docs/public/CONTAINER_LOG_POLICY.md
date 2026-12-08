# 容器日志增长风险

入口：**存储管理 → 日志增长风险**，可直接进入 `/#/resources?tab=overview&view=logging`。

扫描读取当前节点已有容器（包含停止容器）的 `HostConfig.LogConfig`，显示日志驱动、配置、检查时间与覆盖范围。它通过 Docker API 工作，本机、TCP 和 SSH 节点沿用各自连接，不要求安装宿主目录连接器。

## 如何理解结果

| 状态 | 判定 | 下一步 |
| --- | --- | --- |
| 未设轮转上限 | `json-file` 未设置 `max-size`，或明确为 `-1`；仅设置 `max-file` 不能限制增长 | 审阅配置建议，在维护窗口重建对应容器后再扫描 |
| 已设置轮转 | `json-file` / `local` 存在可确认的正数大小阈值与文件数 | 核对保留时长是否符合业务需要；这里不是实际占用或硬磁盘配额 |
| 外部日志策略 | journald、syslog、fluentd 或其他驱动 | 分别检查驱动、接收端保留与本地缓存；此状态不等于安全或无本地占用 |
| 日志已禁用 | `none` 驱动 | Docker 不保存标准输出日志；应用仍可能写挂载目录或容器文件 |
| 待核对 | 检查失败、容器消失、身份不符、缺失/无法验证的参数或扫描超时 | 修复连接或权限后重新扫描，不能当作已设置轮转 |

`local` 默认显示 `20m` / 5 个文件，`json-file` 未指定文件数时显示 1。涉及默认值的行有单独说明。压缩、单条大日志、缓存和应用自行写入均可能影响占用，不能用阈值乘文件数推断可释放空间。

配置来源是**已有容器**，不是当前 Docker daemon 的默认配置。更改 daemon 默认值不会更新旧容器，普通 restart 也不会让旧容器采用新的创建配置。

## 配置建议

页面可复制下面的片段，合并到目标 Compose 服务内，保留该服务的其他配置。根据审计和故障排查需要调整阈值与保留数量；已有其他日志驱动的服务先检查兼容性。

```yaml
logging:
  driver: json-file
  options:
    max-size: "10m"
    max-file: "3"
```

保存所需的历史日志，在计划维护时重建对应容器，完成健康检查后再次扫描。页面只复制配置，不修改 Compose、重建容器或截断日志。不要直接删除 Docker 管理的日志文件；轮转本身也可能移除较早证据。

## 覆盖范围与身份

- 每次最多检查 200 个容器、并发 4 个、单请求最长 1.5 秒，整个日志配置检查最长 8 秒；预留时间复核 Engine 身份。整体存储分析还包含其他独立采集，可能等待更久。
- 保留清单容器数、成功读取数、未纳入数和五类状态计数。空清单只有在成功读取并复核引擎后才显示没有容器；失败不会显示成功的 0。
- 扫描前后 Engine 身份变化或无法复核时丢弃配置行。合并存储概览时再次核对 Engine 与连接版本，来源状态同步标记失败。
- 节点、账号变化及页面失活会取消前端读取并丢弃迟到响应，返回页面重新采集。扫描没有定时器轮询或写操作。
- 通过既有管理员存储 API 和 `storage.analyze` 提供相同结果；成员 Agent 不增加全局访问能力。不会返回 inspect 原文、环境变量或上游原始错误。
- 此功能检查轮转配置，尚不测量实际增长速率、不设置容量告警，也不修改已有日志保留策略。

## 验证

```bash
node --test --test-concurrency=1 backend/test/container-log-policy.test.js backend/test/storage-log-policy.test.js
npm test --workspace frontend -- tests/ContainerLogPolicyPanel.spec.js tests/StorageCenterPanel.spec.js
npm run build:preview --workspace frontend
npm run test:preview --workspace frontend -- container-log-policy.e2e.js --project desktop --project mobile
```

测试涵盖真实 Dockerode HTTP 请求超时取消、部分清单、异常参数、引擎变化、API 鉴权、Agent 来源一致性、迟到响应、KeepAlive 生命周期、复制 YAML 和中英文界面。浏览器离线示例包含五种状态；它不代表真实节点采样。

判定依据：[Docker 日志配置](https://docs.docker.com/engine/logging/configure/)、[json-file 驱动](https://docs.docker.com/engine/logging/drivers/json-file/)、[local 驱动](https://docs.docker.com/engine/logging/drivers/local/)。调研与后续工作见[相关项目与技术调研](../reviews/2026-12-08-operations-research.md)。

# 性能基线的采样边界（2026-11-29）

## 缺陷与行为

`performance.baseline` 与通知工具一样声明无需项目，但使用 `managed` 权限而没有 projectId 参数，导致全局调用被拒。原逐容器串行读取没有超时，也没有节点身份、缺失覆盖率和取消后的落库保护。

- 使用管理员全局工具权限，采样范围仍严格限于该节点已纳管项目的运行容器。
- 单次固定 Docker 客户端与连接版本，最多 4 路采样、200 个容器、15 秒总采集预算，单容器 5 秒。未采样和失败数量都明确返回。
- 取消信号沿单次 Tool Loop 的 executionContext 传入；没有共享实例状态。用户停止或节点连接配置变化时取消等待与底层请求，迟到结果不能写成成功基线。切换界面当前节点不改变已经发起任务的节点归属。
- 保存 `complete / partial / unavailable / empty`、采样起止时间、节点和容器 ID，以及缺失/不可用/省略数量。缺失值保持 null，真实零保留。
- 结果说明这只是瞬时资源快照，I/O 是累计字节，不等同于健康判定或持续性能验证。工具成功表示这份快照已记录，不代表所有指标完整。

## 官方资料

重新查询 Dockerode 官方资料。Context7 返回较旧的 v4.0.10 README，没有回答取消细节；实际安装版本为 dockerode 5.0.1 / docker-modem 5.0.7。因此直接读取并保存 [docker-modem v5.0.7 官方源码](https://github.com/apocas/docker-modem/blob/v5.0.7/lib/modem.js)，确认 `abortSignal` 传入 Node HTTP 的 `signal`，再用真实 loopback Docker HTTP 连接测试验证取消行为，未凭旧版文档推断。

## 验证记录

- 新基线 5 项全部失败，涉及权限、无限等待、取消、状态和身份缺失。
- 首次修复后 4 通过、1 失败：测试在并发正常样本完成微任务前直接推进了虚拟时间，导致它也超时。显式等待已调度微任务后验证容器超时，未放宽产品超时。
- 扩展相关后端测试 43 通过；真实 HTTP 取消、交错基线、现有两条交错宏审计隔离、持久故障及 MCP 等相关测试 47 通过。
- Tool Loop 新测试首次使用空渠道列表，按产品语义确实关闭了全部渠道，未进入采样；修正为显式隔离 fixture 渠道，不使用真实模型或密钥。
- 最终性能基线 13 项全部通过，含真实 Tool Loop 停止、HTTP 连接关闭和大节点上限；定向 ESLint 与 diff 检查通过。

证据：`/home/sgy/.local/state/composeops/daytime-20261129/performance-baseline-*`；官方源码快照为 `docker-modem-5.0.7-current.js`。
本轮没有部署、没有更改生产数据或节点连接。

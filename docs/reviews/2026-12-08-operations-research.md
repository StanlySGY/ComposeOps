# 运维项目与技术调研：从清理空间到控制持续增长

调研日期：2026-12-08。承接上一会话的项目改进工作，使用项目官方仓库、官方文档和 Docker 实现资料核对能力。以下是设计借鉴与 ComposeOps 的差距分析，不是其他项目的排名，也不以功能数量代替稳定性验收。

本轮落地：**容器日志增长风险检查**。原存储中心已有资源清理回执与部分日志占用，缺少对已有容器轮转配置的逐项判断。现在存储页面、管理员 API 与 Agent 统一返回五类状态、扫描范围和失败原因，并提供只复制、不自动应用的 Compose 配置建议。

## 借鉴对象与实际采用方式

| 项目 / 一手资料 | 核实到的做法 | 对 ComposeOps 的具体启发与边界 |
| --- | --- | --- |
| [Dockge](https://github.com/louislam/dockge) | 围绕磁盘上的 Compose 文件管理 stack，显示拉取/启动的实时进度 | 保持文件与实际运行状态可追溯。日志建议合并到原服务配置，应用后检查新容器，而不把“配置保存”当作生效 |
| [Beszel](https://beszel.dev/guide/what-is-beszel) | Hub/Agent 分工，容器 CPU/内存/网络历史与指标告警，宿主磁盘健康等信息 | 容量、增长趋势、硬件健康应是不同证据。本轮只交付配置风险；增长速率需要后续连续采样，不能从一次配置推断 |
| [Komodo](https://github.com/moghtech/komodo) | 多服务器构建和部署工具，仓库链接 periphery 接入和各项部署视图 | 后续加强变更范围与执行证据的集中展示。保留现有节点身份、项目锁和未知结果不重放机制，不另建第二套执行队列 |
| [Uptime Kuma](https://github.com/louislam/uptime-kuma) | 多种服务监测、通知和状态页 | 应让用户验证“监测实际触发、告警实际收到”。本机自测不能证明整机失联仍能通知，独立监测部署继续作为后续验收 |
| [Gatus](https://github.com/TwiN/gatus) | 使用状态码、响应耗时、证书到期、正文等条件判断服务健康 | 把关键应用验收从单纯 running 扩展到用户可理解的业务条件。按现有应用目标与探针扩展，避免仅因容器启动就判恢复成功 |
| [Healthchecks](https://healthchecks.io/docs/) | 每项定时任务独立 schedule 和 grace time；支持 start、success、failure 信号与运行超时 | 优先补逐计划漏跑及超长运行判断。不能用某个任务刚成功掩盖另一个任务漏跑；未知执行记录不因此自动重试 |
| [Backrest](https://github.com/garethgeorge/backrest) | restic 的 Web 界面，计划备份、快照浏览/文件恢复以及仓库 check、forget、prune 等维护 | 将“最近成功备份”“保留决策”“仓库健康”“恢复验证”分别展示。可评估适配现有外部仓库，但不在本轮引入备份依赖或替换既有归档格式 |
| [restic 保留策略](https://restic.readthedocs.io/en/stable/060_forget.html) | forget 移除快照引用、prune 回收无引用数据；提供 dry-run；整理数据自身需要临时空间 | 清理预览与释放空间证据继续分离。下一项容量预算要计算备份/恢复/整理的并发工作空间，不能等盘满再依赖清理自救 |
| [Dozzle](https://github.com/amir20/dozzle) | 以实时日志为中心，提供搜索、多日志分屏和容器指标；并非离线历史日志仓库 | 日志入口应说明可见时间范围与保留边界。当前配置检查不承诺完整历史，更不把 Docker 日志当作可随意删除的临时缓存 |
| [Cockpit Journal](https://docs.cockpit-project.org/cockpit-guide/latest/guide/feature-journal.html) | 通过 journalctl 访问 systemd journal，在服务、存储等上下文中使用日志 | 宿主服务日志应保留原生来源与权限边界，不能强行套用容器日志策略。journald 在本轮明确标为需要另行核对保留策略 |

这些是流程与交互借鉴；本轮未复制这些项目的实现代码、引入新运行依赖或安装第三方服务。

## 本轮技术依据

1. [Docker 日志配置](https://docs.docker.com/engine/logging/configure/)说明 `json-file` 为默认驱动，并提示默认不轮转可能耗尽磁盘；`local` 驱动有内置轮转。daemon 默认值变更只影响新建容器，因此采集已有容器的 `HostConfig.LogConfig`。
2. [json-file 文档](https://docs.docker.com/engine/logging/drivers/json-file/)说明 `max-file` 与 `max-size` 的关联和字符串选项要求。不能只看到文件数就判定存在增长上限，也不能直接操作 Docker 日志文件。
3. [local 文档](https://docs.docker.com/engine/logging/drivers/local/)提供默认大小和文件数。本轮显示配置值与默认值标记，不把参数乘积当作硬配额或实际占用。
4. [Moby jsonfilelog](https://github.com/moby/moby/blob/master/daemon/logger/jsonfilelog/jsonfilelog.go)、[Moby local](https://github.com/moby/moby/blob/master/daemon/logger/local/local.go) 与 [go-units](https://github.com/docker/go-units/blob/master/size.go)用于交叉核对参数处理；缺失、异常、低于 1 字节或溢出的参数保留未知。分支源码会变动，资料快照仅证明本次核对内容，不代表对所有 Engine 版本的兼容承诺。

交付说明与复现命令见[容器日志增长风险](../public/CONTAINER_LOG_POLICY.md)。

## 后续优先级与完成条件

| 顺序 | 工作 | 完成标准 |
| --- | --- | --- |
| 本轮已实现 | 现有容器日志增长风险 | 五种状态、有限扫描、节点/引擎绑定、页面与 Agent 一致、配置复制、迟到响应隔离；通过相关自动化和浏览器验收 |
| 后续已落地首版 | [跨任务磁盘容量预算](../public/STORAGE_CAPACITY_BUDGET.md) | 指定备份/源码部署/恢复入口按实际文件系统原子预留；失败与重启保留未知预留、管理员留证核对。其他写入入口与共享存储仍待适配 |
| P1 | 逐计划漏跑与超时 | 按计划时区、宽限期、预期运行时间独立计算；覆盖夏令时、重启、停用、时间回拨、迟到成功与未知执行状态 |
| P1 | 异机监测与通知验收 | 从另一台获授权机器实际验证面板、节点失联和通知接收，保留测试时间、目标身份与送达证据 |
| P2 | 连续增长与日志保留观测 | 固定节点、文件系统和容器身份采样；重建、轮转、截断和采样缺口不能误算增长；阈值告警与本次静态配置风险分开展示 |
| P2 | 宿主硬件与原生服务诊断 | 区分无权限、不支持、未接入；控制输出和执行时限，不扩大宿主连接器到任意 Shell |

本轮未把这些待办标为已完成，未执行真实日志轮转、生产容器重建或长时稳定性观察。

## 资料与验证记录

原会话已保存的资料继续复用，本次对缺失与重定向的源做补查。Beszel 的旧 raw README 地址返回 404，改查官方指南；Komodo README 大小写地址改为 `readme.md`；Cockpit 原地址是 HTML 跳转页，已继续读取新文档站，未把跳转页当作实质证据。

外置原始资料位于 `/home/sgy/.local/state/composeops/research-20261208/`。`sources.json` 保留前次失败记录，`sources-resume.json` 记录本次补查结果。页面内容与分支源码均会变化，评估以保存内容和本轮实现为准，不宣称已核实各项目的最新版本或 Star 排名。

本轮测试日志、只读真实 Docker 采样、桌面/手机浏览器证据与源码指纹保存在 `/home/sgy/.local/state/composeops/log-policy-20261208-bIGezA/`；最终结果见其中 `REPORT.md`。

# 产品整合发布记录 — 2026-12-01

2026-12-01 16:59（Asia/Shanghai）本机生产面板发布完成，运行代码 `32a21ba90158e2e2a49dd62ce62d1263fc316b82`，镜像 `sha256:e7a16967e2946e5a09dbe9cc27d85cfc0d3c1f88890ab5fbf1f4f1d31d5f64f7`。GitHub `main` 已包含该实现。随后文档提交只补充真实发布证据，镜像不因文档变化重复构建。

## 来源与部署

- 当前开发区：`/home/sgy/workspace/ComposeOps-next-phase-20261201`，已切换到 `main`。
- 生产源码：`/home/sgy/workspace/ComposeOps-production`，保持 detached 发版引用；发布前 `e5c384619b3241262dacc14d216bcc908310cb4a`。
- 原 `/home/sgy/workspace/ComposeOps` 保留历史计划分支和原有 stash，没有用复制目录、reset 或重新应用旧 stash 覆盖。
- 标准 Dockerfile 构建，OCI revision 与代码一致；只重建 `opsdash`，六份 overlay 全部保留。生产数据卷、外置密钥、业务备份密钥、宿主指标、审计归档、连接器 socket 等七个挂载，以及 `0.0.0.0:28765:3001` 均逐项校验。
- 宿主连接器 immutable release 从 `4b9d75e4716f762b` 更新为 `011fe6c0bc1e91d7`；配置 SHA256 未变。没有增加 sudo/polkit 权限，没有启停业务 systemd unit。

## 备份与回滚准备

- 加密数据库 `integrity_check=ok`，停面板后只读挂载原卷制作冷备；冷备 `5,269,893,120` 字节，SHA256 `5abd31f01e8d923bc02d7846b1aa27188d5c019bff644d62f738cc62f768c573`。
- 文件位于私有目录 `/home/sgy/.local/state/composeops/deploy-next-phase-20261201`；数据库保持加密，没有把数据库、密钥或会话凭据提交到 Git。
- 旧镜像 `composeops:rollback-next-phase-20261201`、连接器旧 release / unit / 配置备份保留。部署脚本有连接器与面板配套回滚分支，失败时恢复旧引用和旧镜像，使用相同六份 overlay；不删除/重建卷。
- 本轮无 schema 迁移。回滚优先恢复代码/镜像及连接器；恢复整份数据库会覆盖发布后的写入，需另行判断。没有为了验收再次中断生产执行回滚演练。

## 实际生产检查

- `opsdash` healthy，RestartCount=0，无 OOM；revision 与构建标签一致。
- 七个挂载和端口保留，密钥验证通过，数据库 schema 不变；设置、会话内容、记忆、项目偏好和操作历史计数未减少。宿主指标新鲜，审计归档可读。
- 统一服务快照：Docker 84、systemd 271、普通进程 209 个实体，数量会随主机变化。
- 存储总览返回宿主容量及 128 条挂载关联；深度分析返回 Docker 用量与原生目录结果。生产数据卷受保护。未对生产数据执行清理。
- 认证、Agent 预算、成员、分组、项目、数据生命周期、基础监控、统一服务、存储接口返回 200；相关未登录接口返回 401。
- 10 页 × 中英 × 桌面/手机=40 次生产浏览器检查：无整页横向溢出，顶部控件全部可点击。语言即时切换、重载保持偏好、详情服务/主机上下文存在。
- 等待存储深度分析结束后另行截图检查，卷/构建缓存/可写层数据均显示。完整页面图片包含实际业务名称，保留私有目录；仓库保存 SHA256 与脱敏统计。
- 两个任务临时生产会话已精确撤销，旧凭据复测均为 401；只关闭本轮预览与浏览器，删除临时模型凭据副本。

## 必须保留的验收缺口

较早的快照包含 91 个非面板/非预热容器；发布后 83 个仍存在且 ID、启动时间、状态一致，8 个随机名称对象已不存在。Docker 保留事件与生产历史中未找到其生命周期证据，不能证明消失时间，也不能计为“未受影响”。第一次严格比较因此失败，原始失败记录保留；后续明确记录 `baselineContainersAbsentUnverified=8`，没有改写为全通过。

部署只停止/重建面板和自身冷备辅助容器，并更新宿主连接器；没有执行 prune、remove-orphans 或批量业务启停。该证据缺口仍保留。后续应在正式切换前重新拍摄含标签/用途的即时容器清单，并持续保存事件。

真实 Docker/systemd/进程写操作、PID 保护、空卷清理、AI 审批重启来自隔离夹具；生产本轮做只读验证，不能将夹具操作说成业务服务操作。PM2/Supervisor/OpenVPN3 未安装、bind 全量目录大小、长期日志空间趋势等边界仍见[验收总报告](COMPOSEOPS-NEXT-PHASE-ACCEPTANCE.md)。

公开证据：[生产核对](evidence/next-phase-20261201/production-deployment.json)、[生产页面](evidence/next-phase-20261201/production-browser.json)、[日志和截图指纹](evidence/next-phase-20261201/production-evidence-hashes.json)。

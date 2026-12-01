# 第二轮精修交接与发布准备

日期：2026-12-01（Asia/Shanghai）。权威开发区 `/home/sgy/workspace/ComposeOps-next-phase-20261201`、main；起点 `3eca804e235b2cbd824b12fc20d61d9f71cb95c2`。本轮不是已部署报告。

## 当前版本

- 生产源码 `/home/sgy/workspace/ComposeOps-production`：detached `3eca804`，工作区干净。
- 运行镜像：`sha256:ac7965fa31577332c33f22a85aac4b8da05ca3f9a8ed9895bd2ba2985aa0a5bf`；OCI revision `8ff3006fcef2c3db397150571a47afccec80cd01`，镜像创建 `2026-12-01T18:35:35.642243182+08:00`。本轮末只读检查 healthy、RestartCount=0。
- 本轮候选代码未部署；不会为对齐文档revision而重启生产。原工作区/分支/stash未修改。

## 已落实的边界

- Schema固定快照+许可+哈希，Worker不用外部GitHub；保留CSP。升级按 `frontend/src/schemas/README.md` 审核固定commit，不能构建时追master。
- v38增量迁移：`event_dispositions`、`event_disposition_history`、`task_review_notes`及索引。原始事件/任务和审计不删。归档仅settled元数据，活动事件保留。
- 未知任务人工核对绑定原记录指纹、强确认串与实际操作者，只补证据，不改执行状态、不解除执行器锁、不重放。
- SRE恢复关联须匹配原故障、节点、项目、资源和sre来源。已确认事件可接受真实恢复；显式重新打开/人工关闭保留用户意图。历史42条investigating不能凭时间久就标恢复。
- 宿主连接器新增固定Engine只读盘点，路径来自Engine、扫描预算与完整性显式返回；不接收任意浏览器目录，不做宿主递归删除。已有进程/网络关键服务边界不变。

## 发布时执行，不在本轮执行

1. 再核对生产镜像、revision、连接器、数据库schema、七个挂载、端口及现有六份Compose配置来源，拍摄即时容器ID/启动时间快照。不要套用旧机器地址或旧分支。
2. 制作新的加密数据库/配置/连接器备份并校验SHA256和可读性。旧备份不是未来发布瞬间的备份；本轮生产只读，因此没有为了“准备”停面板冷备。
3. 固定候选提交构建并标注OCI revision；生产工作区只推进经审核的提交，不能复制覆盖整个目录。不修改外置数据库和业务备份密钥、不改 `0.0.0.0:28765:3001`、不删除 `composeops_opsdash-data`。
4. 使用现有全部overlay及外置环境；更新宿主连接器immutable release，保留配置和权限。连接器变更包括 `scripts/service-host/docker-storage.mjs`；仅更新容器不足以获得新Bind/日志数据。
5. 只部署面板/连接器。数据库v38自动事务迁移后检查schema和原事件/任务/审计计数；迁移失败停止，不删库重建。
6. 生产仅只读复测Schema、事件计数/过滤、Compose来源、Storage详细统计、双语双尺寸、CSP/网络、权限。未知任务不做自动重放；生产服务和清理操作不作验收夹具。
7. 失败优先回退固定旧镜像和连接器引用、保留同一overlay/卷。不要自动整库覆盖以免丢失发布后的审计；v38降级兼容性未在生产演练，涉及恢复DB时另行核对数据时间点。

## 验收与遗留

- [实施和修复记录](COMPOSEOPS-PRODUCTION-POLISH-2026-12-01.md)
- [32入口浏览器清单](COMPOSEOPS-PRODUCTION-POLISH-BROWSER.md)
- [64份性能对照](COMPOSEOPS-PRODUCTION-POLISH-PERFORMANCE.md)
- [公开证据](evidence/production-polish-20261201/README.md)

私有证据目录：`~/.local/state/composeops/production-polish-20261201/`。全幅截图包含业务名、路径等，不能批量提交；公开摘要只选允许字段和安全裁剪。

未解决：生产42条旧故障与9条未知任务逐项人工核实；候选生产发版后验收；未安装PM2/Supervisor/OpenVPN3实机生命周期；全部宿主目录与轮转日志完整盘点；长期性能P95及所有业务状态交互。以上不以Mock、旧验收或截图数量填充为通过。

## 本轮最终检查

完整前端1542通过，后端1839通过/1显式集成项跳过，Lint零错误/6既有warning，Build通过。专用生产会话已撤销且401，临时7端口均关闭；候选未部署。证据见 `docs/evidence/production-polish-20261201/test-results.json` 和 `cleanup.json`。

## Git交付记录

候选代码提交 `c3647a7ca266c6470fcc0eb2c32a104e4fafbc28` 已推送 `origin/main`，推送后本地与远端差异0/0、工作区干净。后续文档提交仅记录此结果，不改变构建代码。生产最终检查 healthy、RestartCount=0、仍为8ff3006；本轮候选未部署。

# 累计改动的独立镜像验收（2026-11-29）

候选 `composeops:overnight-acceptance-20261129` 构建自 `35f88ff929d3b557c4da931c9742d67dfcbb58f2`，镜像清单 ID 为 `sha256:7b6126d495af064ba4ccbd485fcb6a325e45b78592d6c5493c8d1030bbdb8f2b`。它包含此前数据库指标清理、资产同步及图谱生命周期等累计改动，不包含后续成员权限面板和成员工作台提交。

## 独立实际验收

- 全新安装、登录、重启后配置持久化。
- 从保留的旧基线 `sha256:2ab16de25aa309b9ab17a9ca333bfc799141c90f34861b1267f393b3ce8e1018` 升级，旧数据仍可读取。
- 在线备份、在新卷恢复、前端资源可访问；使用升级前快照在另一新卷回退到基线。
- Redis/PostgreSQL 独立服务：正常、停止不可用、恢复后正常，数据保留。
- 独立命名卷 tar 备份及恢复，内容和 SHA256 一致。
- 明文 SQLite 迁移为加密库，加密快照使用外置临时密钥恢复到新卷。

`scripts/image-smoke.mjs` 的升级和全新安装两条路径均以退出码 0 完成。构建使用已有 host 网络和区域 npm/apt 镜像配置，没有改动 Dockerfile；约 20 分钟耗于 apt 下载，后端依赖安装随后完成。

测试创建的 smoke、数据库服务与卷备份容器/卷已清理。生产 `opsdash` 健康、重启计数仍为 0；原工作区 3 个已修改文件和 1 个未跟踪文件保持原状。没有把该候选部署到生产，不能据此声称线上锁竞争已解决。

证据位于 `~/.local/state/composeops/overnight-20261128/cumulative-image-{build,upgrade-smoke,fresh-smoke}.log`。较早候选的网络构建失败记录仍保留在原证据目录。

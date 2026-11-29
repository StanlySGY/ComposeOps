# 日间累计验证记录

2026-11-29，Asia/Shanghai。验证基线为 `67bab6d563c66c391b1da78f747cdb33b85174d5`，原工作区修改保持原样；以下均为隔离测试，没有部署到生产。

## 累计检查

- 后端全量：1511 通过、1 跳过、0 失败，426.99 秒；使用独立临时数据库、串行测试，执行期间固定源码。
- 前端全量：1437 通过；正式构建通过。前端源码自此检查后未修改。
- 运行时依赖审计：`npm audit --omit=dev` 未报告漏洞。此结果不包括开发依赖。
- GitHub CI `46214943782` 最终 success：测试/lint/构建、amd64 安装升级恢复、ARM64 安装恢复、Chromium/WebKit 桌面与手机四配置浏览器全部通过。此 CI 对应 `67bab6d`，不覆盖后续提交。

前一次后端累计检查有一项异步扫描时序失败，原日志 `backend-cumulative.log` 和不改代码的成功复跑 `project-stats-unchanged-rerun.log` 均保留。随后把固定 event-loop 等待改为实际采样启动信号，保留原取消与迟到写入断言。本次累计通过结果不覆盖或抹除先前失败。

## 候选镜像

镜像标签：`composeops:daytime-candidate-20261129`。

不可变 ID：`sha256:449276490aa0c4f977ea444e9cc234ce81e468b2943840e019af5d76d55ce0c8`。

revision 标签：`67bab6d563c66c391b1da78f747cdb33b85174d5`。后续提交不在这个镜像内。

`scripts/image-smoke.mjs` 的新装与升级两条路径全部通过：

- Redis/PostgreSQL 的真实 Agent 健康探测、停止故障、恢复和重启持久化。
- 命名卷 tar 备份、独立卷恢复、SHA-256 与内容比对。
- 首次安装、鉴权、重启后的设置持久化及前端构建资产。
- 在线数据库备份、新卷恢复、明文到加密迁移、外置密钥下的加密备份与恢复。
- 从当前生产镜像 `sha256:2ab16de25aa309b9ab17a9ca333bfc799141c90f34861b1267f393b3ce8e1018` 升级，保留设置与鉴权。
- 使用升级前快照恢复到新卷，再以旧镜像启动验证回退；未用旧镜像打开升级后的数据库。

测试脚本只清理自身随机标记的容器、卷及临时目录。生产 `opsdash` 仍保持原镜像、原启动时间 `2026-11-28T06:19:32.621450634Z` 和健康状态。

## 证据

仓库外目录：`/home/sgy/.local/state/composeops/daytime-20261129/`。

- `backend-cumulative-final.log`、`frontend-cumulative.log`、`production-build.log`
- `runtime-audit.json`
- `candidate-image-build.log`、`candidate-image-inspect.json`
- `candidate-fresh-smoke.log`、`candidate-upgrade-smoke.log`
- `ci-67bab6d.json`、`ci-67bab6d-latest.json`、`ci-67bab6d-completion.json`（最终状态）

24 小时线上只读健康观察仍须等实际时长结束。已出现的健康超时和数据库写锁证据保留；候选镜像通过不能证明尚未部署的修复已消除线上问题。

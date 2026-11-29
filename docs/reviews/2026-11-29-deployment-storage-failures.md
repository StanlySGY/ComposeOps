# 部署任务存储故障与观察一致性

## 复现

在隔离 SQLite 上注入写入故障：开始状态和结束状态写入失败，原调度闭包均产生未捕获的 Promise 拒绝并退出进程。结束故障发生前，执行器已产生副作用。日志/阶段保存异常和事件订阅者抛错也会打断操作流程。

正式回归测试的旧基线 3 项全部失败。前端新增基线也确认：结束保存失败时仍显示「任务已保存」，且底部提示可以新建项目，与未知结果不一致。

## 改动

- 任务创建与目标身份一起提交；开始状态、最终结果与项目项各自用事务提交，避免部分状态已成功、其他状态仍在运行。
- 开始保存失败不启动执行器。输出/阶段保存故障和同步、异步订阅者异常不影响已经开始的命令。
- 最终保存失败只显示结果未知，保留脱敏的实际观察结果、输出和固定警告；详情、列表、SSE 和 WebSocket 使用同一观察快照，不把它伪装成持久成功。
- 进程内运行/未保存记录合计最多 100 项，满时拒绝创建。存储恢复后的新请求只尝试补存终态证据，不重放操作，不把未知结果改成成功。服务重启仍按原持久开始记录标记中断。
- stdout/stderr 分别使用现有分片脱敏器，先脱敏再保留最近 20000 字符。阶段和结果在记录前脱敏；拒绝超过 256 KiB 的结构化结果，以未知状态要求核对。
- 结果未知时锁定原 Compose 草稿，不给出重做入口；任务详情区分尚未保存的观察值，并将项目计数称为「已处理」。

## 验收与证据

证据目录位于仓库外 `/home/sgy/.local/state/composeops/daytime-20261129/`。

- `deployment-storage-{start,finish}-baseline.log` 与 `deployment-storage-{start,finish}-fixed.log`：旧版本退出；新版本进程存活，开始故障副作用为 0、结束故障副作用为 1。
- `deployment-storage-regression-baseline.log`：正式回归旧基线 3 项失败。
- `deployment-storage-integration.log`：部署、源码部署、路由、WebSocket 生命周期等 70 项通过。
- `deployment-storage-ui-baseline.log`：旧提示基线失败；`deployment-storage-ui-tests.log`：前端关联 26 项通过。
- `deployment-storage-e2e.log`：Chromium/WebKit 桌面和手机 4 项通过，手机额外检查 320px；截图保留于 `deployment-storage-e2e/`，人工检查了 WebKit 手机截图。
- `deployment-storage-lint-full.log`：无错误，6 条既有测试组件警告；正式和预览构建均通过。
- 前端全量 1457 项 / 175 个文件通过，`full-frontend-deployment-storage.log`。后端全量 1665 项通过、1 项跳过、0 失败，`full-backend-deployment-storage.log`。本轮不部署、不重启生产。

SQLite 官方事务文档指出，存储空间和 I/O 故障可能回滚语句或事务，COMMIT 也可能失败；因此开始和结算必须按事务整体处理，不能由命令已返回推断记录已持久保存。官方原文保存为 `sqlite-transactions-official.html`。Web 检索接口本次没有返回正文，原文通过 HTTPS 读取，未据搜索摘要推断行为。

## 边界

进程内观察值不能替代数据库证据，进程退出会丢失未保存的补充信息。此处没有业务回滚、未知操作重放或自动判定成功。旧版 24 小时观察的失败结论保持不变，本轮单测和浏览器测试不替代新版本的长时间观察。

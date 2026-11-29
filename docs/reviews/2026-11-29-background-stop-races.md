# 后台任务停止竞态与证据修复

四项旧基线全部失败：创建后立即停止仍调用执行器；异步准备后才到达的进程句柄没有补发终止；`kill()` 返回 false 仍报告 killed；发送信号抛错会穿透接口，且记录已经进入 stopping。失败日志保留，不涉及真实项目或生产容器。

修改范围：

- 运行闭包前检查停止意图，未开始的操作不调用执行器，落 stopped 与 `cancelledBeforeStart`，不伪造命令退出码。
- 先保存停止意图，再发信号；晚到的进程句柄补发。只有 `kill()` 返回 true 才报告发送成功，返回 false/抛错使用固定提示，继续等待实际结算。
- 已开始操作即使进程退出仍是 outcome_unknown，停止不是业务回滚。保留执行器最后返回的输出，输出等待同时覆盖 stopping。
- 延迟 SIGKILL 由任务持有并在结算时清理；升级前检查任务状态、句柄、exitCode 与 signalCode，避免对已由信号退出但 exitCode 仍为 null 的进程再次发信号。
- 执行前已取消的事件中心记录显示已取消，不再显示结果待核对。

官方资料：Node.js 22 `child_process` 文档的 `subprocess.kill()` 明确 boolean 表示信号调用结果，`killed` 不等于进程已终止；信号退出需要考虑 `signalCode`。Web 搜索无返回、Context7 连接失败后，直接获取 Node 官方 JSON 原文到证据目录 `node22-child-process-official.json`（来源 `https://nodejs.org/docs/latest-v22.x/api/child_process.json`）。没有引入新依赖或更换运行时。

验证：9 项新停止场景与原后台任务/存储故障共 25 项通过，包含真实 Node 子进程的终止回归；覆盖晚到句柄、false/抛错、开始前取消、停止等待、末次输出、延迟升级、已退出后禁止升级。定向 ESLint、语法与 diff 检查通过。进一步连同 Agent 持久任务/HTTP/流式/看门狗/Compose 工具回归共 63 项通过，见 `background-stop-integration.log`。

证据根 `/home/sgy/.local/state/composeops/daytime-20261129/`，基线 `background-stop-races-baseline.log`、修复 `background-stop-races-extended.log`。此项未改变前端，沿用同轮已验收的后台任务待核对展示；未部署或重启生产。

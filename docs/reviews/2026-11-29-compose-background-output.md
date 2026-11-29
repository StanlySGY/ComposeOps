# Compose 后台日志正文恢复

后台管理器的输出回调接收一个正文参数；Compose 执行器使用 `(stream, chunk)`。直接传递回调让原任务输出只剩 `stdout` / `stderr`，进度、服务名称与真实错误全部丢失，Agent 完成通知也无法解释失败原因。

在 Compose 工具调用后台管理器的边界显式转接正文，保持通用后台接口不变。新增测试通过注册后的 `compose.up` 工具走真实项目动作和后台存储链路，仅 Docker 客户端使用隔离替身；分别验证成功进度、失败详情、任务查询与原会话通知。

两项旧基线均失败，输出分别确认为 `stdout`、`stderr`；修复后连同 Compose 工具、后台停止与存储故障回归共 34 项通过，定向 ESLint 通过。证据位于 `/home/sgy/.local/state/composeops/daytime-20261129/compose-background-output-{baseline,fixed}.log`。未执行生产 Docker 操作或部署。

# ComposeOps 质量冲刺测试记录

## 本轮实际执行

| 命令/范围 | 结果 |
|---|---|
| `npm run test:preview --workspace=frontend -- --project=desktop --project=mobile` | 783 passed，5 skipped，0 failed |
| `npm test --workspace=frontend` | 184 files / 1543 tests passed |
| `npm test --workspace=backend` | 1839 passed / 1 skipped / 0 failed |
| `npm run test:service-platform` | 20 passed，0 failed |
| `npm run service-platform:acceptance` | passed，exit code 0；隔离 Linux/Docker fixture 验收 |
| `npm run lint --workspace=frontend` | 0 errors、6 warnings |
| `npm run lint --workspace=backend` | 通过；0 warnings/errors 输出 |
| Preview build | passed |
| `git diff --check` | passed |

## 服务平台隔离验收覆盖

- systemd system/user 发现、用户 unit restart/reload/enable/disable 与状态后置条件。
- scope 普通进程发现、端口归属、systemd/cgroup 去重、pidfd 精确停止与 PID 身份变化拒绝。
- journal 日志脱敏、HTTP 健康检查、服务登记不接管原进程、重复启动拒绝。
- 实际临时 Docker standalone 容器与 Compose 项目分组、restart/pause/resume/stop/start、日志脱敏。
- 临时数据卷扫描、删除预览、强确认、删除结果核验与幂等。
- 验收脚本结束后检查 fixture systemd unit、容器和数据卷，无残留。

## 说明与限制

- E2E 针对离线预览应用；预览服务与存储数据是 fixtures。
- 定向 Vitest 的 Vue Router “No match found” stderr 来自测试组件未配置目标路由；断言通过，不应误报为生产错误。
- ESLint 的 6 条 warning 是既有测试文件的 `vue/one-component-per-file` 规则，无 error。
- 5 个 E2E skipped 项保持跳过，不能计入通过数。
- 服务平台 acceptance 不操作生产服务或真实 VPN；PM2/Supervisor/OpenVPN 3 真实运行时没有在生产验证。
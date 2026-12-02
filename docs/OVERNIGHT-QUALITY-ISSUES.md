# ComposeOps 质量冲刺问题台账

更新：2026-12-02（本轮继续验收）

| ID | 优先级 | 关注点 | 本轮结论 | 证据/限制 |
|---|---|---|---|---|
| OQ-001 | P1 | Agent durable run 恢复、未知副作用与重复写入 | 定向审查通过，未发现新缺陷 | `agent-durable-runs.test.js`、`cron-restart-recovery.test.js` |
| OQ-002 | P1 | Docker 存储容量来源、部分扫描、unknown 与真实零 | 定向审查通过，未发现新缺陷 | `docker-storage-summary.test.js`、`host-docker-storage.test.js`；真实生产宿主目录扫描未做 |
| OQ-003 | P1 | 节点切换、迟到请求、KeepAlive/隐藏页轮询 | 定向审查通过，未发现新缺陷 | hosts races、monitor refresh、KeepAlive、Agent history lifecycle 测试 |
| OQ-004 | P2 | 预览环境 API fixture 与真实后端差异 | 已补齐本轮测试所需 fixture | fixture 是离线示例，不能作为真实业务/生产数据 |
| OQ-005 | P2 | 移动端 YAML/Compose 配置搜索 | 已修复导航搜索词并更新 E2E 断言 | 全量 desktop/mobile E2E 通过 |
| OQ-006 | P1 | 统一服务平台运行时能力是否真实可用 | 本地 Linux/Docker 隔离验收通过 | 20 项专项测试 + `service-platform:acceptance`；不代表生产已接入 |
| OQ-007 | P1 | 生产宿主连接器与新版本部署边界 | socket 与服务已核实可用；发布仍待定 | 容器内 `/snapshot` HTTP 200；systemd/进程 runtime ready；生产镜像仍是旧 revision |

## 运行时结论

- Docker Compose 与独立 Docker：真实临时容器/Compose 夹具通过。
- systemd system/user：真实临时用户 unit 的发现、授权操作、日志脱敏与后置状态核验通过。
- 普通进程：隔离 scope 发现与 pidfd 精确停止通过；身份变化拒绝信号。
- PM2：代码只连接已运行 daemon 的 RPC；生产主机未发现 pm2 CLI，未做真实 daemon 验证。
- Supervisor：依赖宿主显式配置的 supervisorctl；生产主机未发现 supervisorctl，未验证。
- OpenVPN 3：解析器与只读能力测试通过；生产主机未发现 openvpn3 CLI。生产现有 OpenVPN systemd unit 仅做观察，没有控制。

## 遗留

- 生产已登录浏览器只读抽查了部分页面，未完成逐路由完整交互验收。
- 生产宿主连接器 socket、user service 和容器挂载已确认存在且可响应；但本分支未部署，不能将生产旧版本行为归因于本分支。
- 真实生产目录全盘扫描、生产业务恢复演练、PM2/Supervisor/OpenVPN 3 真实运行时验证尚未完成。
- 未提交、未推送、未合并、未部署。
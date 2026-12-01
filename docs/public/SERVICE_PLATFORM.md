# ComposeOps 2.0 · 统一服务运行平台

ComposeOps 保留现有 Compose、备份、可靠性、成员工作台和 Agent 功能，新增“全部服务”工作台。它统一发现和操作体验，同时保留原生运行时边界。

## 服务与能力

- Docker Compose 按项目 + service 聚合副本；独立容器是一个服务，不再额外包一层同名“独立容器”。Compose 原有配置管理入口保持可用。
- systemd 分别发现系统和当前宿主用户的 unit；状态、journal、MainPID、cgroup、资源与 Requires 依赖来自原生管理器。模板 unit 不当作运行实例；原生管理器列出的未安装依赖单独计为 absent，不误报为权限不足。
- 普通进程只发现有用户命令行的进程，排除内核线程。Docker、systemd、PM2 和 OpenVPN 3 归属明确的进程不会重复作为独立服务。未知归属明确标为“待识别进程”。
- 进程身份包含启动 boot ID、PID 和 start ticks。只有明确允许的同用户进程才提供停止；使用 Linux pidfd，不降级为数字 PID kill，不批量杀进程树。
- 手动进程没有启动定义时不能启动或重启。登记会生成当前用户的 systemd unit，保存可执行文件、参数数组、目录、环境和重启策略；不会停止或接管原进程。原进程仍存在时拒绝重复启动。
- OpenVPN 的 systemd、Docker、普通进程来源保留；OpenVPN 3 使用原生 sessions-list 会话路径识别。VPN、网络管理器、SSH 和面板本身默认保护，不通过此入口切断连接。
- PM2 通过已安装 PM2 的 RPC 客户端依赖直接连接已有 socket，不调用可能启动 daemon 的 CLI 查询。Supervisor 只使用宿主明确配置的 supervisorctl。未安装或无权访问时显示未接入。

前端按钮来自每个服务的 capabilities。发现、纳管与可写权限是三件不同的事；systemd 系统服务即使纳管，普通宿主用户无权操作时仍会收到原生权限拒绝，不使用 sudo 或修改 polkit。

## 安装宿主连接器

要求 Linux、Node 22+、systemctl/journalctl、iproute2（ss）、Python 3.9+ 且支持 pidfd。Docker 面板只需要额外挂载私有 socket 目录，不挂载宿主 `/proc`、D-Bus 或 `/`，不增加 privileged 权限。

在希望管理服务的普通宿主用户下运行：

```sh
npm run service-host:install
systemctl --user status composeops-service-host.service
```

安装器复制当前版本到 `~/.local/lib/composeops-service-host/releases/`，切换 current，生成用户 unit，并启动连接器。现有配置不会覆盖。配置为 `~/.config/composeops/service-host.json`（0600），状态为 `~/.local/state/composeops/service-host/`（0700），socket 0600。用户需要在登出后持续运行时，可由机器管理员配置 user lingering。

Docker 部署在已有配置文件之外再加入 `docker-compose.service-host.yml`：

```sh
export COMPOSEOPS_SERVICE_HOST_SOCKET_DIR="$HOME/.local/state/composeops/service-host/socket"
# 保留本机已使用的全部加密、指标、归档 overlay，再追加服务连接器 overlay。
docker compose -f docker-compose.yml -f docker-compose.service-host.yml up -d opsdash
```

上面是新装的最简示意；现有加密部署必须保留数据库/业务密钥、原数据卷及全部 overlay。原生启动后端时设置 `COMPOSEOPS_SERVICE_HOST_SOCKET` 为 socket 绝对路径即可。

配置示例（路径按本机实际调整）：

```json
{
  "socketPath": "/home/user/.local/state/composeops/service-host/socket/service-host.sock",
  "stateDir": "/home/user/.local/state/composeops/service-host",
  "allowedUnits": ["user:my-app.service"],
  "allowEnrollment": true,
  "allowProcessStop": true,
  "allowRegistration": true,
  "pm2Home": "/home/user/.pm2",
  "pm2ModuleRoot": "/path/to/installed/pm2",
  "allowedPm2": ["my-node-app"],
  "supervisorConfig": "/home/user/.config/supervisor/supervisord.conf",
  "allowedSupervisor": ["my-worker"]
}
```

配置变更后重启 `composeops-service-host.service`。系统级 unit 与当前用户 unit 都可观察；其他用户的 user manager 不会被冒充为当前用户。远程 Docker 节点不混入本机进程，本版本尚不提供远程宿主连接器。

## 工作台与 AI

“全部服务”提供搜索、状态/运行时/分组筛选、资源排序、分页、表格/卡片与批量选择。端口视图区分本机监听与容器内部端口，不把不同协议、地址或网络中的同一端口误报为冲突。

统一详情有概览、日志、监控、网络、配置、依赖、操作。日志为最多 128 KB 的脱敏快照，查看日志时每 5 秒更新，可暂停和过滤；没有日志来源的手动进程不显示虚假的实时日志。PM2 日志超过有界读取上限时提示使用原生日志轮转。

服务发现每 15 秒更新，资源趋势最多保留内存中的最近 120 个点；重启后重新采样，不冒充历史数据库。CPU 单核为 100%，无权限或未采样时显示“—”。Docker 的长期历史与现有总览能力保持原样。

可为已发现的本机监听/发布端口配置 HTTP 2xx 或 TCP 检查，宿主每 30 秒最多检查一次，3 秒超时，不跟随重定向；失败时显示降级。检查只验证指定端口，不代表完整业务恢复。任意 Shell/自定义脚本健康检查未通过通用接口开放，已有 Docker HEALTHCHECK 与可靠性业务检查继续使用原有入口。

从服务详情打开 AI，服务 ID、节点与运行时自动传入；后端重新读取真实服务信息，不信任浏览器拼出的状态。`service.discover/inspect/logs/operations` 提供只读工具；`service.operate` 经过现有硬审批、权限、策略和审计，再走同一操作网关。全局提问可先发现服务，不强绑定旧 Compose 项目。

## 操作回执

每次操作固定服务身份指纹、节点、动作与 UUID。派发前持久保存回执；相同请求只返回原记录，不重放。服务锁和请求锁防止交错派发；身份或状态变化要求重新审阅。批量操作保存逐项原请求，失败、节点/账号变化或页面离开后停止后续派发。

超时、断线或副作用后异常记为 `outcome_unknown`，新操作被阻止。详情中的“查询原请求”不会重发；人工核对需填写说明和固定确认串，只将状态记为核对完成，不改写成功。未到达后端的请求可保存未派发关闭记录，迟到请求仍不能执行。该核对能力不给 Agent。

原生操作后检查实际状态；`succeeded` 代表运行状态验收，不代表业务恢复通过。一次性 systemd unit 的 active/exited 仍保留原生子状态。

## 扩展与验收

`backend/src/services/service-platform` 是领域与操作入口；`scripts/service-host` 分离 systemd、process、PM2/Supervisor、OpenVPN 3 和健康检查。新增运行时应实现 discover/inspect/action/logs，保持能力真实性、身份指纹、数据脱敏和未知结果语义。

```sh
npm run test:service-platform
npm test --workspace frontend
DB_PATH=/tmp/composeops-test.db npm test --workspace backend
npm run service-platform:acceptance
npm run lint
npm run build
```

真实验收仅创建随机命名的用户 unit、scope 进程和 Docker/Compose 夹具，结束清理，绝不操作现有 VPN。验收记录与本次部署证据见 `docs/reviews/2026-12-01-service-platform.md`。OpenVPN 3 未安装时只能验证官方输出解析和保护策略，不能声称完成真实 VPN 连通测试。

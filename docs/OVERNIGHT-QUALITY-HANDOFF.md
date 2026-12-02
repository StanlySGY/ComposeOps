# ComposeOps 质量冲刺交接

状态：隔离预览质量门与本地 Linux/Docker 隔离夹具验收通过；生产登录态只读抽查已完成部分页面。仍非生产发布验收，不代表所有宿主运行时已在生产接入。

## 工作区与安全边界

- 工作区：`/home/sgy/workspace/ComposeOps-next-phase-20261201`
- 分支：`codex/overnight-quality-20261201`，HEAD：`0623d59674a13160d9772b39f66be1a66b173ebf`
- 当前工作树：11 个已修改跟踪文件、6 个未跟踪质量交接文档；未提交、未推送、未合并、未部署。
- 生产只读复核：`/health` 返回 `status: ok`；容器 `opsdash` running/healthy，RestartCount=0，镜像 `stanly1997/opsdash:latest`，revision label `8ff3006fcef2c3db397150571a47afccec80cd01`。本轮通过已登录浏览器抽查总览、节点、服务平台、监控/日志/存储等页面，未发现 JS Console Error；不是逐路由完整验收。未执行生产写入、重启或部署。
- 预览 fixture 的服务、存储样本均为虚构示例数据，不是生产指标。

## 本轮已验证

- Playwright 桌面 + 移动端全量预览 E2E：783 passed、5 skipped、0 failed。
- 前端全量 Vitest：1543 passed（184 files）；后端全量测试：1839 passed、1 skipped。
- 前端 ESLint：0 errors、6 warnings（既有测试文件 Vue 多组件规则）；后端 ESLint 通过。
- 预览构建通过；`git diff --check` 通过。
- 后端服务平台专项测试：20 passed、0 failed，覆盖 API 鉴权/Origin、回执幂等、未知副作用保护、Compose/独立容器归并、systemd 权限、进程身份、端口、健康检查、OpenVPN 3 解析与只读能力。
- `npm run service-platform:acceptance` 在本地 Linux/Docker 隔离夹具通过：systemd system/user 发现、scope 进程去重、journal 脱敏、systemd 操作后置条件、HTTP 健康检查、用户级定义登记但不接管旧进程、pidfd 精确停止、真实 Compose 分组与独立 Docker 容器生命周期、Docker 日志脱敏、数据卷预览/强确认/删除核验/幂等。退出码 0；验收脚本结束后检查未发现残留 fixture unit/container/volume。
- 宿主连接器实现位于 `scripts/service-host/`，通过私有 Unix socket 与后端通信；不是面板容器直接挂载宿主 `/proc` 或 D-Bus。生产容器已核实 socket 环境变量配置、相关宿主挂载存在，`composeops-service-host.service` 为 active/enabled；容器内直接请求 `/snapshot` 返回 HTTP 200。真实快照为 systemd system 179、user 92、普通进程 129（均 ready），PM2/Supervisor/OpenVPN 3 runtime 为 unavailable。

## 运行时支持边界

| 运行时 | 代码/隔离验收结论 | 生产主机观察 |
|---|---|---|
| Docker Compose / 独立 Docker | 已实现并通过真实临时容器夹具验收 | 生产节点 Docker 已连接；本分支未部署 |
| systemd system/user | 已实现发现、精确授权操作、日志和状态核验；隔离验收通过 | 生产快照 179/92 项，均 ready；两个 OpenVPN unit running 且 protected，stop/restart 均 false |
| 普通进程 | boot ID + PID + start ticks 身份校验；pidfd 停止；隔离验收通过 | 生产快照发现 129 项，runtime ready；未对生产进程执行控制 |
| PM2 | 通过已运行 daemon RPC 连接；无 daemon 时不启动 | 生产 socket 快照明确 unavailable：PM2 RPC socket 不存在 |
| Supervisor | 仅使用宿主显式配置的 supervisorctl | 生产 socket 快照明确 unavailable：未配置 Supervisor 路径 |
| OpenVPN 3 | 有原生 session 输出解析与默认只读保护 | 生产 socket 快照明确 unavailable；现有 OpenVPN 仅由 systemd 发现并保护 |

## 尚未验证 / 不得误报

- 生产登录态浏览器不是逐路由截图和全交互验收；本分支也未部署到生产，不能用生产旧版本页面结果证明新代码已上线。
- 当前生产宿主连接器已确认配置且可响应；但当前生产镜像 revision 仍旧，不能据此证明本分支的 UI/后端改动已上线。远程 Docker 节点的宿主运行时连接器当前不支持。
- 未完成真实生产宿主目录全盘扫描、生产业务恢复演练、PM2/Supervisor/OpenVPN 3 真实服务验收。
- 没有提交、推送、合并或部署。

## 下一步

先完成变更审查与最终全链路复验，再制定保留现有数据卷、加密配置和全部 overlay 的受控部署步骤；随后再决定是否发布。任何生产写操作、重启、清理、恢复或部署均需单独明确授权。
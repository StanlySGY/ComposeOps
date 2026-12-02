# ComposeOps 质量冲刺交接

状态：隔离预览质量门与本地 Linux/Docker 隔离夹具验收通过；生产登录态只读抽查已完成部分页面。仍非生产发布验收，不代表所有宿主运行时已在生产接入。

## 2026-12-02 工作区整理

日常开发路径为 `/home/sgy/workspace/ComposeOps`，已切到 `codex/overnight-quality-20261201`。提交 `91a6736` 保存了原独立工作树的 11 个修改文件和 6 份交接文档。生产面板及宿主指标服务引用 `/home/sgy/workspace/ComposeOps-production`。

7 份历史工作树已逐份压缩，与原目录比对后退役。另一个工作树及两份评审材料已迁到 `~/.local/state/composeops/workspace-archive-20261202/`。其中两份长期观察快照的依赖链接已随工作树迁移。个人归档中的 `manifest.jsonl` 记录原路径、归档位置、提交及压缩包 SHA-256。

## 2026-12-02 修复与复验

- 存储回执在事务中占用请求 ID、保存执行证据和节点标记。并发节点复用 ID 会得到冲突。清理后的验收和人工核对绑定原 Docker Engine，历史记录可从原计划补取 Engine 身份。
- 按节点筛选后再限制最近 500 份备份及 100 条清理记录。文件系统容量优先展示根挂载点，按可用块计算占用比例，保留快速扫描取得的容量，并区分未知与零。
- 服务收藏在切换节点或账号时丢弃迟到结果。离线预览支持从列表进入服务详情、查看对应日志及切换收藏。
- PM2 与 Supervisor 按原生状态显示操作。PM2 启动前再次核对状态。独立 PM2 7.1.2 和 Supervisor 4.2.5 临时守护进程均完成发现、日志脱敏、启停和重启，运行中再次启动被拒，原 PID 保持一致。验收结束后已关闭专用守护进程。
- 前端全量 1547 项通过。最终代码提交 `7a1031a` 的后端全量共 1846 项，默认运行 1845 项通过、1 项跳过。跳过的 Docker 卷备份 API 集成项已单独启用并通过，覆盖创建、验证、下载、恢复和删除。桌面和移动端六组预览回归 98 项通过、4 项跳过。生产与预览构建通过，Lint 有 6 条既有测试告警。生产面板的镜像修订为 `8ff3006`。
- 发布前还需按部署交接核对加密备份、生产 overlay 和连接器版本。历史未知任务需逐项核对原始证据。OpenVPN 3 原生会话及生产业务恢复演练仍待具备对应环境时验证。

## 上一轮验收现场

- 当时的工作区：`/home/sgy/workspace/ComposeOps-next-phase-20261201`
- 分支：`codex/overnight-quality-20261201`，HEAD：`0623d59674a13160d9772b39f66be1a66b173ebf`
- 归档前的工作树：11 个已修改跟踪文件、6 个未跟踪质量交接文档；未提交、未推送、未合并、未部署。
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
- 上一轮结束时，变更仍在本地工作树。

## 下一步

先完成变更审查与最终全链路复验，再制定保留现有数据卷、加密配置和全部 overlay 的受控部署步骤；随后再决定是否发布。任何生产写操作、重启、清理、恢复或部署均需单独明确授权。
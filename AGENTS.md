# ComposeOps 环境与操作备忘

支持管理员和受限成员的 Docker Compose 运维台(工作区名 `ComposeOps`,镜像/容器有时沿用旧名 `OpsDash`)。所有 UI 文案为中文,暗色工业风 + emerald 状态色系。

## 基本状态
- Monorepo:`frontend/`(Vue 3 + Vite + Pinia + Tailwind + lucide-vue-next + Monaco + xterm)与 `backend/`(Fastify + Node.js `node:sqlite` 默认明文存储/可选 `better-sqlite3-multiple-ciphers` 静态加密 + dockerode + ssh2)。
- 前端 hash router(`/services /compose /logs /shell /ai /monitor /operations /settings`);后端 REST 前缀 `/api/v1`。
- 向量/弹层 z-index 阶梯:`z-0` 内容 → `z-40` Tab/Sidebar → `z-45` Header → `z-[46]` Header 项目/节点下拉 → `z-50` EventCenter → `z-[51]` 抽屉面板 → `z-[55]` Modal 背板 → `z-[60]` Cmd+K → `z-[70]` Toast。
- 弹层 Esc 统一由 `frontend/src/composables/useEscapeKey.js` 管理(modal > drawer > event > command,`lockBody` 计数锁滚动)。
- 端口映射 `0.0.0.0:28765:3001` 为用户明确配置,勿改。
- 敏感识别正则:`/(SECRET|TOKEN|PASSWORD|PASSWD|\bPASS\b|(?:API|PRIVATE|ACCESS|SECRET|AUTH|SIGNING)[_-]?KEY)/i`。
- 镜像必须保持字节一致:`backend/src/lib/dotenv.js` ⇄ `frontend/src/lib/dotenv.js`;`backend/src/lib/agent-protocol-core.js` ⇄ `frontend/src/lib/agent-protocol-core.js`(改一处就同步另一处,两侧 sync 测试会比对字节兜底)。

## 持久任务与成员（v35–36）
- v35 `agent_runs/events/effects` 保存目标、审批与副作用证据；新前端 `durable: true`，断线继续。重启只标中断/未知，续跑前刷新关联执行器记录、重置审批，不重放未知写入。只读能力统一由 `agent/tool-capabilities.js` 的 `isReadOnlyTool` 判断，显式布尔声明优先，旧工具仅按审核过的查询清单兼容；没有声明的新工具默认视为写入。风险低或免确认不等于只读。MCP 目录、注解和 Agent 副作用路径共享该分类。
- v36 独立账号 admin/operator/viewer，按节点+项目授权；全局 API/WS 默认仅管理员，成员专用 `/team/*` 有二次资源鉴权。分组不是 ACL，成员不得进入全局 Agent/Shell/任意 Compose 编辑。成员专用 `/team/agent/runs` 使用 MemberAgent 独立工具表，只能访问固定授权项目；每次调用、审批、恢复均复核账号版本与节点连接版本。禁止把成员任务交给全局 OperationsAgent。
- 登录兼容原 admin；权限/密码变更撤销会话与存量 WS。任务发起者被降权/停用时终止后续执行。`/health` 未登录仅存活信息。
- `compose.up/stop/restart` 指定 services 只控制相应已有容器，不修改整个项目意图。显式服务不能被页面 containerId 覆盖，日志按 service 标签精确匹配。

## AI Agent
- AI 助手已**单页化**到 `/agent`(原 `/ai` 页面已删除并重定向):会话、日志挂载(LogContextPicker → execute-stream `attachedLogs`)、确认门、长期记忆都在这一页;`/ai/chat` 与 `/ai/exec` 路由已删,`/ai/diagnose` 仍供日志页诊断弹窗使用。
- 执行路径收敛为 Tool Loop 单通道:`POST /ai/agent/execute-stream`(SSE)+ `POST /ai/agent/approve` 确认门;早期 plan/execute/confirm/feedback/export 等规划管线端点已删除,勿再引用。
- 会话历史单一通道:后端从 DB 读,前端不回传 `history`;token 分片由后端发射层保证干净,前端**原样追加,禁止逐分片清洗**(会吃掉分片边界空白,导致 Markdown 表格/代码块粘连)。
- 前端聊天逻辑在 `frontend/src/composables/useAgentChat.js`(工作台与全局抽屉共用);页面上下文采集在 `useAgentConsole.js`(抽屉关闭时不做快照)。
- 新增能力:数据卷备份(命名卷 tar,`ops/storage/volume-*` + cron 类型 `volume-backup`,目录 `backup.volume_dir`,每卷留 20 份);GitOps webhook(`POST /gitops/webhook/:id`,token=`gitops.webhook_token`,未配置即关闭,auth 豁免);市场 AI 找应用(`POST /marketplace/templates/ai-discover`,只出草稿,入库走 custom 模板);env 文件族(`GET /projects/:id/env/files`,支持 `*.env`/`.env.example`);Agent 聊天 token 120ms 节流 + 滚动跟随(`atBottom`)。
- Agent 并发隔离：OperationsAgent 是进程级共享单例，executeWithLoop 的 planId、RunawayGuard 等运行态上下文必须作为单次执行局部值，通过 executeTool 的 executionContext 参数显式向宏步骤传递；严禁写入实例级临时属性(例如 _loopAudit)，否则并发会话可能串写审计归属或互相清理状态。新增共享 Agent 并发测试时必须覆盖两条交错执行的宏任务。
- Agent 引擎外围能力(借鉴 EnsoCode,全部不侵入 Tool Loop 主循环):`agent/runaway-guard.js` 死循环检测(相同动作/结果/错误族/轮询四条 streak,命中在工具结果前注入 system-reminder,每轮至多一次);`agent/approval-gate.js` 会话级审批门(模式 ask/allow_writes/full,critical 永远确认;`remember=call|tool` 记本会话,按 工具+projectId/containerId 指纹)。迁移 v17 新增 `agent/policy-store.js` 持久化策略组/规则和 `agent_audit_events`：deny-first、精确工具名/项目 ID/参数子集匹配；allow 只能免除低/中风险独立工具确认，不能绕过 critical、宏或工具元数据要求的硬确认；审批弹窗编辑参数后重新评估风险与 deny 规则。受全局会话鉴权和 Origin 校验保护的策略组/规则 CRUD 与审计查询 API 已开放，设置页新增 Agent 策略面板。每次工具调用共享 execution ID，审计记录发起者、策略决策/原因、审批、执行结果、后置检查、脱敏参数指纹；plan 被清理时不会级联删除审计。确认门 UI 有"本会话不再询问(同参数)"按钮;`POST /ai/agent/approval-mode` 切换模式。工具结果回喂 LLM 前经 `truncateToolResult` 截断(24K 保首尾);`compose.restart` 有 runGate 后置验收(重启后必须检测到运行容器);Transcript 双视图:`ai_sessions.compacted_before_id`(迁移 v10)分界,模型只读分界后的 `getAiActiveHistory`,渲染仍读全量 `getAiHistory`。
- Agent 增强二批(借鉴 EnsoCode/OneSSH):**值级脱敏** `lib/secret-redactor.js`——工具结果/挂载日志/页面状态/用户消息先收割敏感值(KEY=VALUE 且键名命中敏感正则),出站文本统一 `redactSecrets`(已知值 + sk-/ghp_/xox/AKIA/Bearer 静态形态 → `[REDACTED]`);**后台任务** `agent/background-tasks.js`——`compose.up/pull` 支持 `background: true` 立即返回 taskId(后台路径超时放宽 15 分钟),`task.list/output/stop` 三工具,完成后同会话下一轮 LLM 调用前搭车注入 `<background-task-update>`(pre-call drain,无送达黑洞;compose 模式可真杀子进程,workspace 模式断流伪停止,containers 模式只标记);**静默轮次恢复**——模型空轮(无文本无工具)剔掉后 system 追加一次性 nudge 重跑,第二次静默按失败收场;**会话压缩** `agent/compaction.js`——确定性事实抽取为种子的固定格式摘要(模型失败回退纯事实),`POST /ai/agent/compact` 推进分界并落 `compact_summary`,引擎每轮把摘要注入 system,工作台会话菜单有"压缩历史"按钮;**记忆 OneSSH 式**——`listAiMemories` 按 importance×veracity 权重×72h 半衰期 recency 加权召回,`recordAiMemoryRecall` 只在 memory.search 显式检索时计数(被动注入不计数,防 recall_count 通胀),`sleepAiMemories` 去重/衰减(30 天未用 ×0.9)/清理(90 天未召回低价值),`memory.save` 支持 importance/veracity。
- 路由层:`router.js` 的 `preloadRouteChunks()` 在空闲时预取全部 chunk;App.vue 对需要连续上下文的页面做 keep-alive,包括服务/日志/拓扑与重编辑页面。服务/日志页在 `onDeactivated` 中暂停 WebSocket/SSE/轮询,并在 `onActivated` 恢复;ServiceProjectCard 的容器指标订阅也必须配对释放/恢复。新增实时/定时页面时不得只加入缓存白名单,必须实现并测试激活/失活资源生命周期。共享 `.app-main` 滚动位置按路由名保存和恢复;服务/拓扑进入日志时传入 `from` 来源,日志查询变化只更新当前日志上下文,离开日志页或无查询参数的导航不得误清空上下文。页面切换走 `page-fade` 过渡。

## 部署结果

- 自定义 Compose 与源码部署通过 `deployment-outcomes.js` 保存固定的次要历史/最终缓存警告，不能覆盖主命令结果或原始异常；授权、项目登记、命令与主任务结果保存不得因此容错。warnings 需要保留在创建窗口、任务详情和输出中。
- 拉取/启动变更阶段缺失退出码或超时/终止（124、137、143）标为 outcomeUnknown 并停止后续执行；只读校验错误显式标为非未知，不得推断启动已发生。SSH 无退出状态、Docker 仍运行时保留 null，不能用 1 或 0 代替；SSE 也保留未知退出码。

## 批量请求回执

- 新批量请求使用 UUID requestId + expectedHostId，固定任务 ID 为 batch-UUID。有序去重项目列表、动作、节点共同绑定请求指纹；同请求只返回原任务，参数冲突拒绝。不得因为 queued、interrupted 或节点已切换而再次派发。
- 前端在派发前保存会话内查询信息，网络失败和 404 只能查询原任务。页面失活、节点/账号变化和用户关闭抽屉后，迟到响应不得重开抽屉或覆盖新操作。
- 手工关闭未接收请求必须走 POST /jobs/receipts/close，原请求参数 + confirmed=true；已有任务只读返回，缺失任务原子保存未执行终态。原请求扫描后必须再查询关闭记录，阻止迟到执行。不能靠删除本地提示、删库或重发新 UUID 解锁；关闭记录与请求指纹不得随日志留存清理。
- 源码部署同样使用固定 `source-UUID`、项目/节点指纹与派发前会话存储；入口 `POST /projects/:id/source-deploy`，关闭入口 `POST /projects/:id/source-deploy/receipt/close`。已有 queued/interrupted 记录只返回不重放；扫描前后、排队后与每条 Git/Compose 命令前复核节点连接版本。前端必须核对任务类型、项目/节点/请求标识及单项目条目后才解除未知状态；普通代理 404/5xx 不能当作未执行证据。关闭入口仅管理员可用，不给 Agent 自动核对能力。
- 本地 workspace 源码更新的 Git 命令必须使用项目目录数值 UID:GID，避免 helper root 把宿主文件与 Git 元数据变成 root 所有。所有者读取失败时停止，不降级 root，不递归 chown 真实项目；Compose 仍使用原执行身份，SSH 保持配置的登录账号。真实隔离验收见 `scripts/source-deployment-integration.mjs`。

## 定时任务恢复

- 每个计划保存 IANA timezone、graceMinutes 与 maxRuntimeMinutes；DST 空档跳过、重复分钟只执行较早一次。scheduleThroughAt 只向前推进，迟到合并一次，不重放未知任务。运行超时只告警，迟到完成保留 timing 证据；平台采样独立观察，专用外部监测包含 cron 告警。规则见 `docs/public/CRON_MONITORING.md`。

- Cron 执行必须先持久保存 `pendingRun` 和运行历史，再调用执行器。未完成记录在重启后标为 `outcome_unknown` 并停用；开始/恢复保存失败时不能调度。不得自动重放未知副作用。
- 人工核对只走管理员 `POST /cron/:id/reconcile`，精确运行 ID + 固定确认串 + 说明；保存成功才解除，仍保持停用，历史不改成成功。Agent 不开放自动核对。编辑/启用/手动执行/删除都必须检查未核对状态；旧历史滚出 200 条窗口时仍保留任务上的 pending 证据。

- 环境变量弹窗的保存/恢复回执同时归属项目、节点、账号及本次页面激活；失活后不能续发 apply。写入结果未确认时保留草稿，重新读取磁盘版本前禁止再次保存；节点变化允许复制原草稿但禁用写入，账号变化清空草稿。普通服务 SSE 观察取消不等于服务器任务取消，旧 finally 不得清理新操作状态。

## AI SRE 第二轮（v25–28）

- 卷备份结果由实际归档/恢复/删除及主记录决定；次要操作历史、事件记录与旧备份留存失败使用 `volume-backup-outcomes.js` 的固定脱敏 warnings，不能诱导重复恢复或删除。隔离演练必须先确认临时卷清理，再保存验证证据；主证据或清理失败仍报错。UI、Agent、定时任务历史和 SRE 演练证据均须保留 warnings；不能把此容错扩展到授权、主操作或未知结果重放。
- `/reliability` 包含接入向导、应用目标、应用发布、单服务变更、业务恢复、卷恢复演练、可靠性告警、平台健康、遥测接入、诊断评测、效果复盘。新增页面轮询均须配对处理激活/失活。
- 业务恢复只读源数据库，以原生 dump 和独立网络/新卷/无挂载应用验证 SQL+HTTP；不能将卷归档或 SELECT 1 当作业务恢复通过。每次演练固定备份 SHA、目标身份和配置版本，清理前复核 Engine 与资源标签，未知结果禁止自动重放。
- 多服务发布使用 `application-release-v1` 和现有持久队列/项目锁；绑定完整配置、全部镜像及兼容声明，依赖顺序更新、逐项验收、失败停止，反序回退必须预先授权。禁止把多服务记录交给单服务审批或执行。
- v25 平台心跳/告警，v26 结构化诊断与范围遥测，v27 业务备份/恢复，v28 可恢复接入草稿。`/healthz/platform/` 只接受专用监测凭据；`/otlp/v1/logs|traces` 使用节点/项目/服务范围凭据，均不接受普通会话作为替代。
- 独立监测脚本 `scripts/platform-checker.mjs` 不读 DB、不访问 Docker；生产应由单实例 systemd 管理，凭据/状态位于仓库外。同宿主检查不能覆盖整机断电。诊断评测低分或失败必须保留，不要修改故障标准来美化通过率。
- 可复现验收：`scripts/business-recovery-drill.mjs`、`scripts/release-acceptance.mjs`、`scripts/platform-checker-acceptance.mjs`；模型评测需显式调用且仅发送脱敏测试数据。详细边界见 `docs/public/AI_SRE.md` 链接的各模块文档。

## 有界诊断与日志

- `diagnostic.probe` 的命令与参数都必须经过 `assertReadonlyExecutable`；禁止把命令名白名单视为参数安全保证。hostname/date 只开放查询，ss 不得 kill/dump/events，tail/free/netstat 不开放持续模式。
- 只读 exec 默认 15 秒、原始输出最多 1 MiB，期限覆盖 create/start/stream/inspect；未知退出状态不能冒充成功。取消或超时只关闭读取，不能声称已经终止容器内进程，也不得自动重放。
- 非 TTY 输出严格分离 stdout/stderr；完整双通道先共用秘密发现，再各自脱敏截断。Docker 日志快照最多 8 MiB，有限 follow=false，错误 HTTP 正文同样有界；超限不返回部分证据。真实隔离验收见 `scripts/readonly-probe-acceptance.mjs` 与 `scripts/member-log-acceptance.mjs`。

## 常用命令
- 仓库已迁移 npm workspaces:**安装只在根目录 `npm install`**,lockfile 只有根上一份(`package-lock.json`),workspace 包内不再有独立 lockfile——别再生成,否则 CI/Docker 构建又会错位
- 前端构建: `npm run build`(根执行;零 Warning;`chunkSizeWarningLimit: 3000`)
- 前端单测: `npm test --workspace frontend` 或 `cd frontend && npx vitest run`
- 后端单测: `DB_PATH=/tmp/x.db npm test --workspace backend`(必须 `--test-concurrency=1`,并发会多进程抢同一 DB 偶发失败)
- 后端语法: `node --check <file>`
- 完整启动: `node backend/src/index.js`(`SERVE_FRONTEND=1 PORT=3001 ENABLE_SHELL=1`)
- SQLite 默认使用 Node 22 内置 `node:sqlite`；配置 `DB_ENCRYPTION_KEY` 或 `DB_ENCRYPTION_KEY_FILE` 后，`backend/src/lib/sqlite.js` 使用 `better-sqlite3-multiple-ciphers` 处理静态加密。该原生依赖由 Docker 构建阶段的编译工具链构建；密钥必须保存在数据库卷和项目目录之外。新装默认仍可使用明文数据库，启用步骤见 `docs/public/DATABASE_ENCRYPTION.md`。
- 跨域嵌入(iframe/Cloud Run 等)用 `EMBED_MODE=1` 显式开启;默认严格 CSP + SameSite=Lax

## 多节点 Docker 宿主
- `backend/src/services/docker-hosts.js` 管理 Local/TCP/SSH 节点;活跃节点通过 `setSetting('docker.active_host')` 持久化。
- SSH 节点在远端主机上读写 Compose/env(`mountState=remote_ssh`,`composeMode=workspace`,不在远端拉起本机镜像)。仅有 Docker API 的 TCP 节点仍是容器控制模式(`mountState=remote_api_only`,`editable=false`)。`compose-runner` 通过 `DOCKER_HOST` 在子进程内切换节点。
- 切换节点后前端广播 `composeops:host-changed`,各页面监听触发刷新。

## WSL Docker HTTP 代理桥接
- WSL 本机 HTTP 代理当前监听地址为 127.0.0.1:7897。Docker 容器不能把自己的 127.0.0.1 当成 WSL 主机。
- 用户级 systemd 服务 composeops-proxy-bridge.service 负责 TCP 转发：仅绑定 ComposeOps Docker 网桥地址 172.18.0.1:7898，上游是 WSL 本机 127.0.0.1:7897。不要改为监听 0.0.0.0，也不要发布代理端口到 LAN 或公网。
- 用户级服务脚本位于 /home/sgy/.local/libexec/composeops-proxy-bridge.mjs，unit 位于 /home/sgy/.config/systemd/user/composeops-proxy-bridge.service。
- 仓库 .env 中 COMPOSEOPS_HTTP_PROXY 和 COMPOSEOPS_HTTPS_PROXY 指向网桥，COMPOSEOPS_NODE_USE_ENV_PROXY=1 启用 Node 22 内置 fetch 的环境代理支持，COMPOSEOPS_NO_PROXY 保留本机与内网直连。
- 检查用户服务可运行 systemctl --user status composeops-proxy-bridge.service；检查监听可运行 ss -ltnp 并确认只出现 172.18.0.1:7898。
- 若 composeops_default 网桥网关变化，需要同步修改用户级 unit 的监听地址与 .env 代理地址。验证容器能成功获取 Docker Hub token 和 manifest 后，才把远端镜像探测判为通过。
- 任何 Compose 重建仍必须同时使用 docker-compose.yml 与 docker-compose.encrypted.yml，并设置外置数据库密钥文件路径；当前生产还使用 docker-compose.business-encrypted.yml、docker-compose.metrics.yml 与 docker-compose.archive.yml。归档目录环境变量 COMPOSEOPS_AGENT_ARCHIVE_DIR 固定为仓库外 /home/sgy/.local/state/composeops/agent-event-archive（0700），部署时必须保留该挂载；严禁删除或重建 composeops_opsdash-data。

## Git 操作经验
- 本机日常开发目录为 `~/workspace/ComposeOps`，生产部署引用 `~/workspace/ComposeOps-production`。临时 worktree 优先放在 `~/.local/state/composeops/worktrees/`。结束时核对未提交文件、忽略文件和外部路径引用，再决定保留或归档。
- 沙箱内 `.git` 只读:commit 需 `sandbox_permissions=require_escalated`,`prefix_rule:["git","commit","-m"]` 已批准。
- `git push origin main` HTTPS 在沙箱握手失败;直接提升权限走已批准 `["git","push"]` 即可成功;SSH 地址 `git@github.com:StanlySGY/ComposeOps.git` 沙箱内 DNS 解析失败,需同样提升权限。
- 提交信息用中文结构话术(标题 + `-` 分节)。

## 服务器部署经验(100.86.191.116:28765)

- 面板另有公网入口(2026-12-10 配置):`https://sgy-xiaoxinpro-14-arh5r.tail798dad.ts.net:8443/`(Tailscale Funnel)。链路:Funnel 8443 → 127.0.0.1:8443 → socat 转发 systemd 用户服务 `panel-port-forward.service` → 28765。原因:家庭网络为 4G 随身 WiFi(移动 CGNAT),Tailscale 打洞不可行。家庭局域网 IP 为 DHCP(当前 192.168.0.197,路由器 192.168.0.1,admin/admin, cellular WAN)。另有 Cloudflare Tunnel SSH 入口 `ssh-home.sgyyyds.qzz.io`(隧道 xiaoxin-ssh/7975edb0,用户服务 `cloudflared-ssh.service`,客户端用 `cloudflared access tcp --hostname` 做 ProxyCommand);注意 `ssh.sgyyyds.qzz.io` 已被旧 EdgeSSH 应用占用勿用,且 cloudflared CLI 对 `xiaoxin-ssh` 这类名字会模糊匹配到 xiaoxin-linux,操作隧道一律用 UUID。
- 面板容器 `opsdash` 的镜像**自带代码**(/app),仓库没有 bind 进容器;发版 = 在服务器上用仓库重建镜像,不能改容器内文件。
- 发版流程:沙箱 `git bundle create /tmp/x.bundle main ^<服务器HEAD>` → `python3 -m http.server 8899` → 通过面板 Web Shell(`ws://host/ws/exec`,注意**没有** `/api/v1` 前缀;二进制帧=终端输出,文本帧=控制 JSON)起 detached helper 容器(直接用 `stanly1997/opsdash:latest`,内含 git/docker/compose):`docker run -d --name codeployN -v /home/sgy/workspace/ComposeOps:/home/sgy/workspace/ComposeOps -v /tmp:/hosttmp -v /var/run/docker.sock:/var/run/docker.sock -w <同路径> stanly1997/opsdash:latest sh -c '... curl bundle && git fetch && git merge --ff-only && docker compose build && docker compose up -d --force-recreate'`,日志写到 /hosttmp 便于轮询,完事删 helper。
- 网络:沙箱 LAN IP(192.168.0.102)对服务器**不可达**,用沙箱 tailscale IP(100.108.186.126);curl 一律 `--noproxy '*'`。面板 WS 路由前缀是 `/ws`(带 cookie 即鉴权)。
- 面板重启后会自动为纳管项目预热 workspace 容器(sleep 3600 + 项目目录 bind),是正常机制,别当垃圾清掉。

## Stitch MCP(Google 设计生成,用户级配置)
- 配置在 `~/.zcode/cli/config.json` → `mcp.servers.stitch`(http 型,URL `https://stitch.googleapis.com/mcp`,头 `X-Goog-Api-Key`,密钥在用户配置里,**严禁**写进仓库文件;新会话才生效)。
- 沙箱内直连超时,**必须走代理**才能通;也可用 curl 直接打 JSON-RPC(tools/call)。工具 schema 要点:`create_project` 参数是 `title`(不是 name);`generate_screen_from_text` 要 `projectId`+`prompt`,桌面设计传 `deviceType: "DESKTOP"`,生成一次要几分钟、占免费额度(350/月)。

## CodeGraph

Use CodeGraph to understand or locate code BEFORE grep/find or reading files, when the repo is indexed (a `.codegraph/` directory exists at the repo root).

**Indexing lifecycle (handle this first):**
- If there is no `.codegraph/` directory at the repo root → run `codegraph init [path]` to initialize the project and build the initial index.
- If `.codegraph/` exists but may be out of date → run `codegraph status [path]` to check index freshness:
  - Run `codegraph sync [path]` for incremental updates since the last index (fast, preferred).
  - Run `codegraph index [path]` to rebuild the full index from scratch when a full rebuild is needed.
- If indexing is not possible (CLI missing, user declined), fall back to grep/reading files.

**Querying:**
- **MCP tool** (when available): `codegraph_explore` answers most code questions in one call — the relevant symbols' verbatim source plus the call paths between them, including dynamic-dispatch hops grep can't follow. Name a file or symbol in the query to read its current line-numbered source. If it is listed but deferred, load it by name via tool search.
- **Shell** (always works): `codegraph explore "<symbol names or question>"` prints the same output.

**Other useful commands:** `codegraph query` (symbol search), `codegraph node` (one symbol's source + caller/callee trail), `codegraph callers` / `codegraph callees` / `codegraph impact` (dependency analysis), `codegraph files` (project structure).

## Agent 预算与长期维护（v37）
- 宿主清理盘点 `scripts/service-host/housekeeping.mjs` 只读，复制管理员命令不自动执行；Snap 同时兼容 `disabled`/`已禁用`，只生成本次精确修订的脚本并执行前复核。目录硬链接占用、删除文件的 loop 引用与实际空间净变化分开，权限/截断不归零。根盘差值必须同挂载 ID、设备、来源、文件系统与挂载根，且第二次完整采样更新；未知或负差值不能伪造释放成功。新连接器模块须加入 install.mjs 打包清单。详见 `docs/public/HOST_CLEANUP.md`。
- 技能激活按名字定向读取，不能通过 readAllSkills 预读全部正文。技能文件 96 KiB、YAML 头 8 KiB、正文 20000 字符；使用受限读取器与 Linux 目录句柄固定路径，不跟随符号链接或硬链接。目录发现最多枚举每根 2048 项、尝试 256 份文件，保留内置目录预算；部分结果必须返回 partial，不得据此断言技能不存在。详见 `docs/public/AGENT_SKILLS.md`。
- 发版备份保留使用宿主脚本 `scripts/release-retention.mjs`，先生成一小时有效的精确清单再 apply；默认保留最近两份和七天内备份，`.retain` 固定保留。只处理带匹配成功凭据的 `deploy-*/database-before.tar`，删除前核验保留副本 SHA-256；不清理业务卷、回滚镜像或完整卷归档。详见 `docs/public/RELEASE_RETENTION.md`。发版成功后应执行预览并处理容量，不再无限累积完整数据库快照。
- Agent 可通过运行内 `tool.search` 按需加载已有工具，目录先按角色与联网开关过滤；成员执行器不开放全局搜索。发现状态为单次执行局部闭包，不注册到全局/MCP，不绕过策略、审批或项目权限。每次最多 5 项，每轮任务最多追加 12 项 / 24000 UTF-8 字节定义。
- 预算结算只接受非负安全整数；分量不完整、非法或缺失 usage 保留预留，重复 settle 不重复退款，总量与分量冲突时取较大值。
- 请求预算在每次渠道调用前预留；无 usage/失败尝试保守计账。任务恢复继承 checkpoint.budget，trace 更新不得覆盖预算。模型回喂禁止包含 thoughts 全量轨迹。
- 未完成/结果未知任务的历史不参与 AI 定期清理。已完成任务过期事件只能在外置目录加密归档、fsync、解密核对后删除精确行；不能清理任务结果/副作用证据来缩小数据库。
- 归档启用前校验外置密钥、仓库/数据库外目录及 0700 权限；批次最多 100 条、约 8 MiB，单条超过 4 MiB 留源并提示离线处理。目录容量异步采样、30 秒缓存、最多检查 1000 项，部分扫描必须明示；共享采样失败不得导致并发 GET 变成 500。
- `scripts/agent-long-observation.mjs --hours=24 --output=/outside/path --health=http://127.0.0.1:28765/health`：合成模型隔离负载与线上只读存活观察。未跑满实际时间不得记录 passed。
- AgentRunsPanel、MemberAgentPanel、AgentOperationsPanel 共用 `useAgentTaskPanel` 管理读取与操作归属。轮询代次与操作代次必须分离；会话/成员项目范围变化和 KeepAlive 失活均丢弃迟到结果，详情关闭后不得再打开或读取其他任务。信号只取消读取，不取消/重放已提交写操作；操作错误不得被轮询成功抹掉。隐藏标签页暂停列表请求，返回立即刷新，进行中/等待后台结果 3 秒、静止任务 30 秒刷新。

## 磁盘容量预留（v40）

- `storage-budget.js` 持久账本按目标宿主 machine-id、fsid、类型合并同盘需求；事务先取写锁再核算，采样期间账本变化必须重新采样。不能按路径/节点别名拆分共享余量，也不能用面板根盘代替远端空间。
- 指定卷/完整/业务备份恢复及源码部署已接入；这是准入估计，不是文件系统硬配额。源目录和归档采样不完整、文件系统不支持、数字非法或身份变化均阻止新写入。详见 `docs/public/STORAGE_CAPACITY_BUDGET.md` 的覆盖边界。
- 已开始的失败、重启及未知结果保留预留；不能按 TTL、任务列表缺失或请求结束自动归还。管理员核对仅走 `/ops/storage/reservations/reconcile`，原 Engine + 固定确认串 + 说明，运行中任务不能解除，不给 Agent 自动核对能力。解除额度不等于真实空间释放，`measuredReleasedBytes` 保持 null。

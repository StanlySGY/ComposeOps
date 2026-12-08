# 跨任务磁盘容量预留

更新：2026-12-08。存储管理 → **容量预留** 显示任务预计需求、申请时可用空间、文件系统分组、执行状态及人工核对记录。点击“扫描存储”更新；页面失活、节点或账号变化后丢弃迟到响应。

## 已接入的入口

| 入口 | 预算目标与估计 |
| --- | --- |
| 命名卷备份 | 实测源目录逻辑大小 × 1.2 + 16 MiB，预留到实际归档文件系统 |
| 卷隔离演练 | 完整读取 gzip 解压流长度，按 × 1.2 + 16 MiB 预留临时卷空间 |
| 卷覆盖恢复 | 同时预留原卷安全归档与目标解包空间；同盘合并计算 |
| 完整应用备份 | 重新扫描源数据，使用既有镜像/可写层估计，并单独预留 Docker 临时镜像；独立执行器写入前复核挂载身份 |
| 完整应用恢复 | 从认证清单的未压缩加密产物大小估计解密、解包和镜像导入需求；目标目录与 Docker 存储分别预留 |
| 源码部署 | 默认构建工作空间 4 GiB、Git 更新 512 MiB；服务端设置 `storage.source_build_bytes.<projectId>` 可指定构建预计需求，必须是至少 256 MiB 的安全整数 |
| 业务数据库备份/恢复 | 备份与认证副本各按 2.1 GiB 预留；隔离数据库恢复按 8 GiB 预计需求预留。远程数据库恢复与面板本地副本属于同一笔原子申请 |

管理员页面、Agent、定时任务复用上述服务入口。普通 Compose 启停/拉取、任意 Shell、外部构建器、平台数据库快照、事件归档和宿主外部进程尚未纳入，不能据此宣称整块磁盘已受配额保护。

## 身份与并发边界

- 使用目标 Docker 宿主的 `/etc/machine-id`、文件系统 ID、类型分组。不同 bind 路径或节点连接别名指向同一宿主文件系统时共享预算；目录 inode、设备号和采样路径保留为核对证据。
- 当前支持 Linux ext 系列和 XFS。本机已真实验证 ext4。Btrfs 子卷、网络/FUSE、overlay、跨主机共享存储及自定义存储驱动需要单独适配；无法确认时阻止写入，不冒用面板根盘。
- 采样使用节点上已存在的 `busybox:1.36`，固定只读挂载、无网络、30 秒总期限。镜像缺失会提示准备，容量检查不自动拉取镜像。源目录和归档无法完整读取时停止，不能用部分统计通过。
- 数据库 v40 保存预留、任务归属与核对回执。事务首先取得 SQLite 写锁，再计算全部未解除预留；多目标要么一起成功，要么全部失败。
- 每个文件系统按 `实测可用 − 全部未解除预留 − 256 MiB 安全余量` 判断。多个路径取最小可用值，需求相加。预留已部分落盘时仍保守扣除全额，可能提前拒绝任务。
- 采样与入账之间的账本版本必须一致。期间任何申请或解除都会要求重新采样，最多四次；防止“取到写入前余量，等另一个任务解除后再重复消费”。采样不能超过 30 秒，未来时间、缺失值、负数、非整数和溢出全部拒绝。
- 本机制协调一个 ComposeOps 数据库中的任务。独立安装的另一套面板没有共享账本。DockerRootDir 作为默认本地构建/镜像存储目标；独立 containerd 根目录、远程 BuildKit、额外存储池和卷插件不在已验证范围内。部署前应核对实际布局。

这些值是准入估计，不是写入硬上限。在线源数据可能增长；Docker 构建、数据库索引/WAL 和应用写入可能超过估计。现有卷归档写入时的空间限制仍保留。容量不足不会触发自动删除旧备份、业务卷或未知数据。

## 中断与人工核对

开始写入后失败、未知退出状态、节点变化和持久化异常都保留预留。面板重启后前一进程的未解除预留显示“待人工核对”，没有超时自动释放。完整备份执行器必须实际停止、退出成功且身份匹配后才解除；最终结果已保存但释放前崩溃可能留下保守预留。

管理员在原节点核对执行器、构建进程、恢复写入及残留文件后，填写至少 8 字说明并确认“全部写入停止”。服务会再次核对 Engine；活跃任务、尚在运行的已知独立执行器不能解除。断线后可能遗留的远程命令仍需人工核对，不能仅凭请求结束判断已停止。

接口：`GET /api/v1/ops/storage/reservations?hostId=...`、`POST /api/v1/ops/storage/reservations/reconcile`。后者要求原 `id`、归属 `hostId`、`confirmation: WRITERS_STOPPED_NO_REPLAY`、`reason`，仅管理员可用，未开放为 Agent 自动工具。

“已解除”或“人工核对后解除”只归还预算额度。记录中的 `measuredReleasedBytes` 保持 `null`，原任务结果不改成成功，不删除文件，也不重放写入。列表最多展示 200 条并标明部分结果；预算计算仍包含全部未解除记录。跨节点业务恢复记录在涉及的两个节点均可查看。

## 验证

```sh
DB_PATH=/tmp/composeops-capacity-test.db node --test --test-concurrency=1 \
  backend/test/storage-budget.test.js backend/test/storage-budget-api.test.js
npm test --workspace frontend -- StorageBudgetPanel StorageCenterPanel
node scripts/volume-backup-service-integration.mjs
COMPOSEOPS_DOCKER_ACCEPTANCE=1 node scripts/source-deployment-integration.mjs
```

前两条使用隔离数据库/模拟 UI；后两条创建唯一临时 Docker/Git 资源并清理。完整备份验收使用 `scripts/fork-improvements-acceptance.mjs` 和包含当前 worker 代码的专用镜像；不能拿生产镜像内旧 worker 的结果证明当前代码。业务恢复演练另见 `scripts/business-recovery-drill.mjs`。

本次外置证据：`/home/sgy/.local/state/composeops/capacity-budget-20261208/`。保留初次测试失败及修正后的结果，最终检查结论见该目录 `REPORT.md`。未部署生产，也不构成远程节点、所有文件系统或长期压力验收。

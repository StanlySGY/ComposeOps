# 宿主缓存与系统清理

存储管理 → 清理建议同时显示 Docker 资源建议与本机宿主清理盘点。宿主连接器只读检查 Snap 旧修订、APT 安装包、journal 占用及已删除文件的 loop 引用。管理员可以查看、复制限定范围的 Bash 命令，在目标宿主终端执行，然后重新扫描核验。

若要检查容器日志是否可能持续增长，进入[日志增长风险](CONTAINER_LOG_POLICY.md)。该视图读取 Docker 容器的实际轮转配置，独立于宿主日志目录占用统计。

新能力需要更新宿主连接器。连接器安装命令为 `npm run service-host:install`，使用管理服务的普通宿主用户执行。该命令更新并重启连接器；它不为面板提供 sudo 或任意 shell 执行能力。

## 本轮支持的范围

| 项目 | 盘点与操作 | 保留边界 |
|---|---|---|
| Snap | 识别英文 `disabled` 和中文 `已禁用`；复制的脚本只包含本次已审阅的修订，执行前重新核对仍处于禁用状态 | 当前版本保留；不用 `--purge`、`--terminate` 或强制卸载 |
| Snap 共享缓存 | 单独统计顶层普通文件、按 inode 去重，显示权限不足与共享硬链接 | 只读，不提供缓存删除命令 |
| APT | 统计缓存目录顶层 `.deb` 文件块，管理员通过 `apt-get clean` 清理下载包 | 已安装软件保留，不运行 `autoremove` |
| journal | 显示活动与归档文件的范围内占用；通过 `journalctl --vacuum-time=14d` 清理到期归档 | 近期和活动日志保留；没有到期归档时可释放 0 字节 |
| 压缩系统日志 | 只提供 `/var/log` 顶层 `syslog.*.gz` 与 `kern.log.*.gz` 超过 14 天的清理命令 | 不截断活动日志，不清理业务应用日志 |
| 删除文件引用 | 扫描 `/sys/block/loop*/loop/backing_file`，列出仍被 loop 设备引用的删除文件 | 不关闭用户应用、不解除设备挂载 |

命令仅以文本提供，复制不会执行。sudo 密码只在宿主终端输入。Snap 名称和修订先进行严格字符校验，异常、截断或无法识别的清单不生成 Snap 删除脚本；脚本不会自动纳入扫描后新出现的旧版本。

数据库、WAL、业务数据卷、停止应用、回滚镜像、活动 Python/UV 环境、浏览器登录资料均不属于这里的清理对象。发布备份继续使用[独立的保留机制](RELEASE_RETENTION.md)，不能根据文件日期或大小直接归为垃圾。

## 两种独立结果

1. **目标移除已验证**：重新检查完整的 Docker 资源清单，确认精确目标已消失。清单有警告、标为部分结果或缺失目标类型时保留待核对；原回执不重放删除。
2. **宿主可用空间净变化**：同一根文件系统的前后采样之差，可以增加、无变化或减少。

空间差值只接受具有相同挂载 ID、设备、来源、文件系统类型和挂载根的两次完整样本。第二次采样时间必须更新。信息缺失、权限不足、文件系统更换或缓存样本不能生成释放量。

硬链接、共享镜像层、包管理缓存、仍然打开的文件和 loop 引用都会影响回收。期间的并发写入也会抵消释放量。目录文件块占用或 Snap 安装包大小不能代替实际净变化。目录扫描单独标注包含硬链接的文件块，且按 inode 去重，避免把重复路径相加。

本次 loop 检查并非全系统打开文件扫描；没有 loop 记录不能证明空间已全部回收。Snap 共享缓存无权限时明确显示权限不足；旧修订为 0 不代表共享缓存为空。其他进程打开的删除文件仍可能无法检查，应保留未知状态。

## 采集限制

- Snap 命令最长 3 秒、输出最多 256 KiB，最多解析 256 个修订；同时设置 `LC_ALL` 与 `LANGUAGE`，并兼容已知中英文输出。
- APT 与 Snap 共享缓存目录分别最多枚举 2048 项、500 ms，不跟随文件或根目录符号链接。
- loop 检查最多枚举 256 项、1000 ms；单条路径读取有大小上限。
- journal 沿用目录扫描的设备、深度、条目与时间限制，权限错误和范围截断明确显示为未知或部分统计。
- 目前只面向本机宿主连接器；远程节点和单服务存储视图不提供本机清理命令。

## 可复现验证

```bash
node --test --test-concurrency=1 backend/test/host-housekeeping.test.js backend/test/storage-space-measurement.test.js
npm test --workspace frontend -- tests/HostHousekeepingPanel.spec.js tests/StorageCenterPanel.spec.js
node scripts/host-housekeeping-acceptance.mjs --output=/outside/new-housekeeping-evidence
node scripts/host-connector-package-acceptance.mjs --output=/outside/new-connector-evidence
node scripts/storage-receipt-acceptance.mjs --output=/outside/new-storage-receipt-evidence
```

测试用临时目录和替身命令验证中英文识别、精确修订范围、活动修订跳过、Shell 注入拒绝、权限与截断、硬链接去重、删除文件引用及有符号空间差值。它们不会清理真实宿主缓存或停止生产服务。

连接器打包验收把安装目录隔离到临时路径，以替身拦截全部 systemctl 调用，启动独立 Unix socket 验证只读接口。它会读取真实宿主元数据，不会安装或重启真实连接器；验收后删除临时实例。

清理回执验收仅创建并移除一个唯一标记的临时 Docker 网络，使用独立数据库，注入不完整的后置清单验证防重放与人工核对语义；不使用全局 prune，不操作业务容器或数据卷。

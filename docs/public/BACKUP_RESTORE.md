# ComposeOps 数据库备份与恢复

适用 1.5.0+，默认容器名 `opsdash`、数据库 `/app/backend/data/opsdash.db`。自定义 DB_PATH 时相应调整路径。备份包含管理员、会话、渠道密钥和历史，应按凭据文件保管；设置页 JSON 导出不能替代它。

版本升级和回退顺序见 [升级与回退](UPGRADE.md)。已启用加密时，每条 Compose 命令都必须带原有加密 overlay 和外置密钥配置，详见 [加密备份与恢复](DATABASE_ENCRYPTION.md#4-加密备份与恢复)。

## 在线备份

应用运行时可执行；使用 SQLite 在线备份 API，包含尚未 checkpoint 的 WAL 提交。不要直接复制运行中的 opsdash.db。

```bash
snapshot="opsdash-$(date +%Y%m%d-%H%M%S).db"
docker exec opsdash node scripts/database-backup.js --output "data/snapshots/$snapshot"
mkdir -p backups
chmod 700 backups
docker cp "opsdash:/app/backend/data/snapshots/$snapshot" "backups/$snapshot"
chmod 600 "backups/$snapshot"
docker exec opsdash node scripts/database-backup.js --verify "data/snapshots/$snapshot"
```

输出路径已存在时拒绝覆盖。请将备份加密复制到另一台设备，按自己的保留策略清理旧快照；CLI 不自动清理。完整性检查只证明 SQLite 结构可读，不证明外部业务数据可恢复。

## 恢复（需要停机）

先用上面的命令为当前状态另做一份备份。以下命令在安装清单所在目录执行，使用相同 Compose 项目名和已有数据卷。不要执行 `down -v`，不要在运行中的数据库上覆盖文件。

将选定快照复制到容器数据目录的暂存文件，并先校验：

```bash
docker cp backups/SELECTED.db opsdash:/app/backend/data/restore-candidate.db
docker exec opsdash node scripts/database-backup.js --verify data/restore-candidate.db
docker compose stop opsdash
```

服务停止后，用同一版本镜像的一次性容器校验、替换数据库并删除旧 WAL/SHM：

```bash
docker compose run --rm --no-deps --entrypoint node opsdash scripts/database-backup.js --verify data/restore-candidate.db
docker compose run --rm --no-deps --entrypoint node opsdash -e "const f=require('fs');f.copyFileSync('data/restore-candidate.db','data/opsdash.db');f.chmodSync('data/opsdash.db',0o600);for(const x of ['data/opsdash.db-wal','data/opsdash.db-shm'])f.rmSync(x,{force:true})"
docker compose up -d --no-build --wait opsdash
```

重新登录，检查渠道配置、项目授权和历史。恢复会回到备份时的密码和会话状态；若失败，保持停止状态，用恢复前快照重复步骤。确认成功后删除暂存文件。

## 其他数据

该文件不包含业务容器卷、宿主 Compose/env 文件或外置备份目录。为这些数据单独备份。ComposeOps 的命名卷备份是文件级 tar 快照：恢复会完整替换卷内容，备份时不存在的文件也会被删除；执行前会在临时卷验证归档，并在恢复期间保留原卷安全包。运行中的 PostgreSQL/Redis 等仍应使用数据库原生备份或可靠的停写流程；通用 tar 和归档校验不能证明数据库事务或跨服务数据一致性。

数据卷备份按每个项目/卷/宿主分别保留最近 20 份，只有新备份成功写入并登记后才清理超额旧包。若备份目录磁盘空间不足，当前任务会失败并保留已有备份。正常退出会清理本次临时归档，宿主断电或强制终止可能留下 `.partial` 文件。请先释放备份目录空间或调整 `backup.volume_dir` 后重试。远程 Docker 节点的空间需要在对应远端宿主检查。

### 卷备份递归增长的升级与处置

新版默认在所选节点的独立 Docker 卷 `composeops-volume-backups` 写入归档。多套面板共用一个 Docker 节点时，可在各自的 Compose 环境中设置不同的 `COMPOSEOPS_VOLUME_BACKUP_VOLUME`。也可沿用节点的 `backup.volume_dir` 绝对路径。升级会记录每个已有归档的原位置，保持按记录下载和删除的能力。

1. 如果旧版归档逐日翻倍，先暂停对应卷的定时任务，检查当前节点是否还有运行中的备份 helper。WSL 上同时核对 Windows 宿主磁盘和 Linux 文件系统的可用空间。
2. 在原备份目录逐份核对归档、大小、时间及中断文件。先把要保留的恢复点复制到空间足够的另一块磁盘，校验 SHA-256 并在该磁盘的隔离卷试还原。旧版大包可能包含更早的整份归档，试还原需要相应空间。
3. 确认副本可恢复后，用卷备份页按记录删除已确认可移除的旧包。对未登记的 `.partial`，先核对该文件已没有写入者，再按精确文件名处理。升级不会批量搬移或删除旧文件。
4. 升级后手动备份一次，检查归档大小和内容，再恢复定时任务。面板自己的本地数据卷会跳过旧默认目录 `volume-backups/`；其它卷的同名目录正常备份。目标卷与当前归档位置重叠时会在写入前拒绝操作。旧归档若位于待恢复的卷内，请从卷外副本离线恢复。
5. 每次创建归档及恢复前的安全包时，helper 根据目标文件系统当时的可用空间为本次压缩文件设置大小上限，预留 256 MiB。其它进程也可能同时写盘。WSL 的虚拟磁盘还受 Windows 宿主剩余容量限制。

卷操作完成后，如果操作历史、事件中心或旧备份留存清理出现异常，页面会同时显示已完成结果与附加提示。已完成的备份、恢复或删除无需重复执行；批量备份只保留真正失败的卷供重试。Agent 会在工具摘要中保留这些提示，定时任务可在执行历史展开“查看执行结果”回看。

附加提示不代表忽略实际失败：归档失败、主备份记录未保存、恢复失败、归档损坏、演练结果未保存或临时卷清理失败仍会报错。隔离解包演练只有在临时卷清理完成、验证结果成功保存后才报告通过。记录异常时应检查平台数据库与日志；留存清理异常时也应检查备份目录空间。

定时备份遇到进程中断或结果保存失败时会暂停待核对，重启不会直接重做。处理步骤与记录边界见 [定时任务中断后的核对](CRON_RECOVERY.md)。

## 自动检查

`scripts/image-smoke.mjs` 在独立容器与卷中验证首次设置密码、配置持久化、从 1.4.0 / 1.5.1 升级、在线备份及新卷恢复后登录，并用升级前快照在独立卷验证旧版本回退。首次安装路径还验证明文到加密迁移、加密备份和外置密钥恢复；1.5.1 升级及加密恢复均接入原生 amd64/arm64 CI。它不会覆盖真实实例数据。

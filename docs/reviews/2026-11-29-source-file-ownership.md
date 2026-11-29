# 源码更新保留宿主文件所有者

## 真实发现

在临时 Git 远端、独立 Compose 项目和临时 SQLite 中执行真实源码部署，断开 SSE 观察后任务仍完成；再次提交同 UUID 没有拉取下一次远端提交或重建容器，关闭后的迟到请求也未执行。

此验收发现：workspace helper 默认 root 执行 Git，拉取后原 UID/GID 为 1000:1000 的 compose.yaml 变成 0:0。宿主用户再直接编辑得到 EACCES。明确所有权断言在 `source-owner-baseline.log` 复现，不是只靠模拟推断。

## 修复

在已验证真实路径的工作容器中，以 stat 读取项目目录数值 UID:GID，仅为本地 Git 命令设置 Docker Exec User。Compose 命令维持原执行方式；SSH 保持配置的远端登录账号。所有者无效或读取失败时停止，不回退 root，不递归 chown 真实项目。执行身份留在单次函数局部上下文，没有改 helper 默认账号或共享状态。

Docker 官方 Engine Exec API 支持 uid:gid，已当日读取 v1.51 原文：
https://github.com/moby/moby/blob/v28.5.2/docs/api/v1.51.yaml

## 验收

- 相关初轮 49 项通过；加入 stat 超时非写入判定后，源码、workspace 执行器与维护相关 45 项通过。
- `source-owner-real-final.log`：真实 Git pull、Compose config/up 完成；源码与 FETCH_HEAD 仍为原 1000:1000，宿主用户直接编辑成功；未提交修改被保留且阻止更新；重复身份、关闭后迟到请求、观察断开均通过。
- 可复现脚本 `scripts/source-deployment-integration.mjs` 已加入 AMD64 镜像 CI，使用本次构建镜像运行 workspace，不挂载生产数据。临时 Git 服务不发布宿主端口；成功后清理临时服务、helper、网络和文件，失败保留文件证据。
- 全量后端 `source-owner-full-backend.log`：1736 通过、1 跳过、0 失败、0 取消，实际运行 414 秒。
- lint 0 错误、6 条既有前端测试警告；actionlint 通过。云端精确提交结果另行追加。

测试夹具的初次问题也保留：旧 Docker 顶层 IP 字段已移除、临时 Git daemon 目录所有者不符，以及宿主写入 EACCES。前两项修正夹具；EACCES 导致上面的产品修复。对应原日志为 `source-real-git-docker.log`、`source-real-git-docker2.log`、`source-real-git-docker3.log`；临时失败目录保留，无运行中的测试服务遗留。

尚未部署生产，不宣称已修复已有项目的混合所有权；此变更也不向工作容器暴露宿主用户凭据或家目录。

云端精确提交 `9f17c9f`：CI `46257775315` 全部成功，其中 AMD64 的 Real Docker project workflows 步骤包含新增源码部署验收；ARM64 安装/恢复及全部浏览器片也成功，随后 Pages `46259169105` 成功。原始 job 状态与步骤状态保存在 `ci-9f17c9f-jobs.json`，不将未运行的失败夹具上传步骤算作测试通过。
- 已取回独立 AMD64 job 日志 `ci-owner-image.log`：真实 fixture 的初始 UID/GID 为 1001:1001，`hostFileOwnershipPreserved: true`，结束后明确输出临时项目、Git 服务和 workspace helper 已清理。

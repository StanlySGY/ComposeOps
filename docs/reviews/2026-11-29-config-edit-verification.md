# Compose 编辑后的验收（2026-11-29）

## 已复现问题

旧后置检查把 `validateComposeSemantics()` 返回的问题数组当作 `{ valid }`，因此合法保存也返回失败；同时忽略 fileIndex，只检查第一份 Compose 文件。错误文案还直接建议回滚，可能诱导覆盖后来发生的外部修改。

## 改进

- `config.edit` 保存文件路径、索引与完整内容 SHA-256，正文不进入公开或持久工具结果；旧的私有 rollback 内容仍不可枚举。保存时传入刚读取的 expectedContent，避免覆盖读取后发生的修改。
- 后置验收读取实际编辑文件，核对路径及内容指纹，再对完整文件列表执行 `docker compose config --quiet`，最后再次核对目标文件。override 文件无需单独满足完整项目语义。
- 本地与 workspace/SSH 使用各自原有读取/命令通道；workspace 检查上限 30 秒，传递当前执行取消信号。任何读取、取消、命令失败或外部修改都不能宣称验收通过。
- 成功文案明确只是文件保存与合并配置校验，尚未部署到运行容器。失败先要求重新读取核对，不自动编辑或回滚。
- 保存指纹随副作用结果持久化，恢复时只复核、不重新保存；旧结果缺少证据时明确无法验收。

这不是跨进程文件系统事务：检查结束后仍可能有外部编辑。验收不证明业务健康或运行容器已应用变更。

## 官方资料

当前 Docker 官方 [compose config](https://docs.docker.com/reference/cli/docker/compose/config/) 和 [多文件合并](https://docs.docker.com/compose/how-tos/multiple-compose-files/merge/) 文档说明，config 合并各 `-f` 文件、解析变量和短语法，`--quiet` 只校验；后续文件可以覆盖或补充前面的配置。Web 搜索未返回可用正文，Context7 库解析返回 fetch failed；实际通过 HTTPS 获取并保存原文（`docker-compose-{config,merge}-current.html/txt`），没有把失败检索当作成功来源。

## 验收

- 基线 4 项中 3 失败、1 通过，保留原始失败日志。
- 首次修复后相关用例 24 项通过；扩展外部改写、持久任务重放、SSH/workspace 指定文件/完整命令、身份变化/取消及并发宏后 23 项通过。
- 使用本机真实 Docker Compose **5.5.0**，隔离目录与数据库，执行合法双文件 override 编辑及后置校验；非法合并模型拒绝，原文件及已有备份保持不变。只执行配置校验，没有拉取镜像、创建业务容器或部署。
- lint 与 diff 检查通过。

证据：`/home/sgy/.local/state/composeops/daytime-20261129/config-edit-*`。本轮未修改生产数据、密钥或挂载。

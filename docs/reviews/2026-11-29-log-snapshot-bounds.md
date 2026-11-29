# Docker 日志快照传输上限

## 发现与方案

此前成员日志在完整解码后限制脱敏输入，但 Dockerode 非 follow 的 logs() 先将完整 HTTP 响应缓冲为 Buffer。tail 是行数，不能限制超长单行。只在最终文本截断无法约束传输内存，截断敏感赋值前文还可能使尾部重复秘密失去脱敏依据。

当日核对本机 Dockerode/Docker-modem 实现与官方源：
- https://github.com/apocas/dockerode/blob/master/lib/container.js
- https://github.com/apocas/docker-modem/blob/master/lib/modem.js

采用既有 modem 的流传输能力，Engine 请求仍是 follow=false，保留同一节点连接和有限快照语义。原始字节最多 8 MiB、默认 15 秒读取期限；错误 HTTP 响应也经过同一上限，避免 SDK 在错误路径先无限累加。超限返回 413、超时返回 504；取消时销毁读取流，迟到的传输响应也销毁，不返回部分日志。错误正文不直接进入错误提示。

成员 HTTP、MemberAgent compose.logs 与 AI/排障共用 readContainerLogs 接入此路径。完整快照之后仍使用既有脱敏再尾截取；成员多路复用解码改为严格校验，截断帧不能作为成功证据。其它归档/维护专用 Docker 输出不属于这次修改，不宣称整个 Docker SDK 都具有全局上限。

## 验收

- `log-byte-limit-baseline.log`：新增 TTY/非 TTY 两项超限断言在原实现失败。
- `log-snapshot-http-tests.log`：62 项关联测试全部通过。使用真实 Dockerode 对本地 HTTP 服务验证有限 follow=false、UTF-8 分片、200/500 超限提前断开、404 不泄露错误正文、响应头/响应体停顿期限、取消后迟到流销毁以及精确字节边界。
- `log-snapshot-full-backend.log`：后端全量 1745 通过、1 跳过、0 失败，约 410 秒。

证据目录：`~/.local/state/composeops/daytime-20261129/`。本轮不部署生产。
- `log-snapshot-real-docker.log`：真实 TTY/非 TTY 两个隔离容器，成员 HTTP 和 MemberAgent 均保留最新日志、重复秘密保持脱敏。
- 增加真实原始字节超限验证后，`log-snapshot-real-bounded.log` 同时确认两种模式 `rawByteLimitEnforced: true`；脚本已纳入 AMD64 镜像 CI，使用该 job 构建的镜像 ID。测试容器和临时数据库均已清理，没有改生产数据。
- 后端 lint、语法、diff、actionlint 通过。

读取期限覆盖日志 HTTP 请求与正文，不包含 readContainerLogs 前置的容器 inspect；不能将其描述为整个调用链的统一期限。

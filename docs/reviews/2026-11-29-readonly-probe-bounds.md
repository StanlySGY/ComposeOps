# 只读诊断参数、期限与证据边界

## 实际发现

`diagnostic.probe` 原先通过命令名白名单后直接创建 Docker exec。输出先全部累积，再对字符串截断；创建、启动、读取和退出状态查询均没有统一期限。非 TTY 多路复用帧被直接转为 UTF-8，stdout 含帧头，stderr 未分离；inspect 不完整时仍返回结果。此外，hostname/date/ss 的部分参数能够改变状态，只检查命令名不足以保证只读。

## 改动

- 采用已安装 Dockerode 的 `abortSignal`，为 create/start/stream/inspect 设置统一默认 15 秒期限。Agent 取消信号传入诊断工具，提前取消不派发；取消后迟到的 exec 对象不得继续 start，迟到的流立即销毁。
- 原始输出最多 1 MiB，超限抛出 413，不返回部分诊断证据；HTTP SDK 对 create/inspect 等 JSON 响应的行为不在本次字节限制范围内。读取取消或超时不能证明容器内进程已结束，错误信息保留这一边界，不额外发送 kill，也不自动重放命令。
- 使用现有严格 Docker 帧解码器，分别返回 stdout/stderr，支持跨分片 UTF-8。只有 Running=false 且 ExitCode 是 0–255 整数时才返回完成结果，真实非零退出码保留。无法核对退出状态则明确失败。
- stdout/stderr 在完整有界快照上共同发现秘密，然后分别脱敏并保留末尾最多 20000 字符，显式返回 truncated。跨通道重复的长秘密也不能因展示截断而泄露。原单通道日志接口行为保持兼容。
- hostname/date 使用查询参数白名单；ss 只开放查询快照参数，禁止 kill、写入 dump、持续事件；tail/free/netstat 禁止持续采样。工具描述删除实际不允许的 curl。

## 验证与证据

证据保存在 `~/.local/state/composeops/daytime-20261129/`。

- `readonly-probe-baseline.log`：7 项新行为断言在原实现全部失败，覆盖帧解码、字节上限、未知退出状态和截断帧。
- `readonly-probe-args-baseline.log`：原实现 16 通过、24 失败，真实证实危险参数仍被接受。
- `readonly-probe-related-final.log`：83 项通过，包括真实 Dockerode HTTP 路径、四阶段期限、提前/中途取消、迟到响应、精确字节边界和跨通道长秘密。
- `readonly-probe-real-docker-final.log`：隔离容器验证正常 stdout、stderr 与非零退出码，`cat /dev/zero` 超限、FIFO 读取超时与取消。容器无宿主挂载、无网络、只读根文件系统、非 root、丢弃 capabilities，并限制内存/CPU/PID。超时与取消都要求真实 exec 流先返回，避免把创建阶段慢连接误判为阻塞读取验收。验证结束后确认删除，已有 83 个容器保留。
- 真实脚本 `scripts/readonly-probe-acceptance.mjs` 加入 AMD64 镜像 CI，使用该 job 构建的固定镜像 ID。
- `readonly-probe-full-backend.log`：后端全量 1785 通过、1 跳过、0 失败，约 497 秒。后端 lint、脚本语法、actionlint 与 diff 检查通过。最终 CI 结果仍待推送后核对。

## 官方依据

当日查询 Dockerode 官方 exec 实现，并核对本机实际安装的 create/start/inspect abortSignal 支持：
https://github.com/apocas/dockerode/blob/master/lib/exec.js

参数边界参照 GNU Coreutils date 文档与 iproute2 ss 手册，源码副本保存在同一证据目录：
https://www.gnu.org/software/coreutils/manual/html_node/Options-for-date.html
https://github.com/iproute2/iproute2/blob/main/man/man8/ss.8

本轮只提交和推送，不部署生产。三小时观察固定在更早源码，不覆盖本次修复。

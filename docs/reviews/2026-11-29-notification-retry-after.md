# 通知限流等待与持久调度

日期：2026-11-29。生产未部署。

查阅当天下载的 RFC 9110 §10.2.3 与 Telegram Bot API ResponseParameters：`Retry-After` 可为秒数或 HTTP 日期；`retry_after` 表示再次请求前需等待的秒数。原通知发送器把长等待压缩到 5 秒，渠道聚合丢失延迟，SRE 与独立检查器按自身退避时间提前重试。Telegram 的 HTTP 200/429 业务限流也未保留等待时间。

官方资料：

- https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3
- https://core.telegram.org/bots/api#responseparameters

变更：短等待仍有界重试；超过 5 秒直接返回原延迟，由持久队列选择服务端冷却与自身退避的较长值。HTTP 头与业务回执有不同等待时也取较长值。Telegram 只有明确 429 与合法等待值才进入重试；无效/不可表示的值不转换为零等待。未知送达与永久拒绝的既有边界不变。独立检查器保持无后端依赖，并将通知冷却写入自身状态文件。

验证：

- 新增面板/队列 6 项测试在旧代码全部失败；补充真实 HTTP 全链路、无效值与溢出覆盖后，通知、SRE 和 GitOps 相关 56 项通过。
- 独立检查器新增 3 项旧代码失败；修复后检查器、健康响应与 SRE 相关测试通过。
- 所有通知都使用本地接收端或拦截的合成响应，未向真实账号发送消息。
- 后端定向 lint、脚本语法和 diff 检查通过。首次从根目录直接调用 ESLint 找不到配置，已使用 backend 工作目录重跑，未修改 lint 配置。

日志在本机 `~/.local/state/composeops/daytime-20261129/notification-retry-*` 与 `checker-retry-*`。此次只改变后端投递和脚本调度，前端继续使用前一轮已验收的通知结果展示。

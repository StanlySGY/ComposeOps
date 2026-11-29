# 通知平台业务回执校验

旧通知实现只检查 HTTP 成功状态。用本地 HTTP 服务返回企业微信、钉钉、飞书和 Bark 的拒绝 JSON，以及拦截 fetch 返回 Telegram 的 `ok: false` 后，五类渠道都被误报成功。

新增有界业务回执校验：

| 渠道 | 成功字段 |
| --- | --- |
| Telegram | 布尔 `ok: true` |
| 企业微信 | 数值 `errcode: 0` |
| 钉钉 | `errcode: 0`，兼容十进制字符串错误码 |
| 飞书 | 数值 `code: 0`，兼容旧 `StatusCode: 0`；并存字段不能互相矛盾 |
| Bark | 数值 `code: 200` |

专用渠道不再把 HTTP 200 直接当作发送成功。读取最多 64 KiB，严格解码 UTF-8；缺字段、类型错误、损坏/过大响应、HTTP 头成功但响应体超时都保留结果未知，不自动重发。明确拒绝仅显示渠道名和数值错误码，不把上游可能回显凭据的说明文本带入用户界面或持久记录。通用 Webhook 继续按 HTTP 状态确认，可返回文本或空正文。

## 当前官方依据

2026-11-29 直接读取以下官方资料；动态文档通过本机 Chromix 浏览器读取渲染正文并保存仓库外证据：

- Telegram Bot API 的 Making requests 与 ResponseParameters：https://core.telegram.org/bots/api 。
- 企业微信消息推送配置与通用错误码格式：https://developer.work.weixin.qq.com/document/path/91770 。
- 钉钉 API 调用指南及自定义机器人文档：https://open.dingtalk.com/document/development/server-api-calling-guide 、https://open.dingtalk.com/document/robots/custom-robot-access 。
- 飞书自定义机器人文档，明确展示成功 `code: 0`、旧 `StatusCode` 与错误码 9499/19024：https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot 。
- Bark 服务自身的 `CommonResp`/`success()` 与发送路由：https://github.com/Finb/bark-server/blob/master/router.go 、https://github.com/Finb/bark-server/blob/master/route_push.go 。

## 验收与限制

原实现的五类渠道拒绝基线均失败。修复后通知、回执与可靠性告警共 41 项测试通过，覆盖真实本地 HTTP、回执体超时、旧版格式、矛盾字段、超大内容、无效类型与上游敏感文本不回显。实际公网平台没有发送测试消息，因此这不是各平台真实账号的投递验收。邮件回执分类与限流等待仍独立审查；生产未部署。

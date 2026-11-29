# 邮件通知的服务器回执与部分接收

2026-11-29，未部署。

研究当前 Nodemailer 官方文档，并核对本机实际安装的 10.6.1 源码：多个收件人中只要有一人被接受，sendMail 就会成功返回；需要检查 accepted/rejected。SMTP 连接断开使用的 command=CONN 也可能发生在 DATA 正文之后，不能据此认定尚未发送。

资料：

- https://nodemailer.com/#response-object
- https://nodemailer.com/smtp
- https://github.com/nodemailer/nodemailer/blob/master/src/smtp-connection/index.ts

Context7 未索引 10.6.1 专版，返回的是当前文档。因此实际错误字段另与已安装的 `dist/cjs/smtp-connection/index.js` 核对，未仅按最新版推断已安装行为。

原实现忽略 sendMail 回执，把部分收件人拒绝报告为完整成功；正文发送后的断连和永久拒绝都可能被持久队列再次发送。本地 SMTP 服务模拟的 8 项测试全部复现失败，原日志为 `smtp-baseline.log`。

实现记录邮件服务器接受的数量；部分拒绝保留 partial 结果并停止整封重发。明确 4xx 允许队列重试，5xx 停止；无回执保留 outcome_unknown。只有已知 DNS/拒绝连接错误才判为连接未建立，其他网络中断不通过 command=CONN 推断发送阶段。上游原始回执与收件地址不放入错误展示。连接、DNS、问候和空闲超时均为 10 秒。

设置页区分部分接收与全部接收，说明服务器确认与最终收件箱投递的差别；可靠性通知保留 partial 终态。GitOps 已有部分通知提示自动适用。

验证：通知与 SRE 相关 61 项通过；增加真实 SMTP 正文无回执超时后，SMTP、GitOps 与通知路由相关 22 项通过；前端相关 27 项通过。定向 lint、预览构建与正式构建通过。所有邮件仅发往本机临时 SMTP 服务，不涉及真实收件人或外部邮件账号。

`smtp-ui-baseline.log` 运行时实现已完成，记录的是通过结果，不能作为失败基线。后端原始 8 项失败不受影响。

累计前端 174 个文件、1437 项测试全部通过；设置页四种浏览器 28 项通过，已核对移动 WebKit 320px 部分接收截图。正式构建成功。这些结果覆盖截至本次提交的白天前端改动；后端全量需要另行记录。

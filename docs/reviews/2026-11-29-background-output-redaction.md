# 后台输出的分片脱敏与内存边界

在恢复 Compose 后台日志正文后，用合成数据重现三项既有脱敏缺陷：`API_KEY=synthetic-` 与后续值分片分开脱敏，后半段进入输出；键名本身跨分片时整个值泄漏；结果对象未经脱敏，尽管 output 字段已遮蔽，result.output 与嵌套字段仍可返回原值。三项基线全部失败，原日志保留，测试不使用生产密钥。

实现：

- 复用已有敏感字段解析和尾部保留规则，新增有界输出缓冲器；只公开已确认边界并完成脱敏的文本，结束时保守遮蔽未完成凭据。
- stdout/stderr 独立保留未闭合字段，避免交错输出破坏识别上下文；通用后台回调仍兼容单参数正文。
- 未闭合字段最多保留 64 KiB，超限清空原文、显示固定说明，并停止该流后续正文记录，避免丢失键名后露出值尾部。实际操作与另一输出流继续。
- 结果对象先脱敏再进入运行态和数据库；结果输出快照同样执行分片规则，并保留最多 200 KiB 的最新内容。大量普通输出不再被通用脱敏默认长度限制提前截掉结尾。

研究依据：实时获取 OWASP 官方 Logging Cheat Sheet，核对不应记录 access tokens、passwords、encryption keys，以及日志不得耗尽系统资源、应测试日志存储故障等建议。官方原文保存为证据目录的 `owasp-logging-official.html`，来源 `https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html`。此处采用现有解析器及确定性缓冲，没有引入额外依赖。

验证：12 项新增场景覆盖键和值的分片、带引号多行、1/2/7/4093 字符分片、交错 stdout/stderr、定时存储、未闭合尾部、异常退出、超长字段、普通大日志、结构化结果、尾部证据。连同脱敏、后台生命周期、存储故障、Compose 回调、Agent 持久任务/HTTP/流式回归共 90 项通过，定向 ESLint 通过。

浏览器使用独立合成数据库实际产生的脱敏任务记录，只替换本地预览 API 数据。codex-browser 完成 390px 窄屏读取、展开输出、敏感内容不出现和无内部溢出断言。Chromix 截图部分中文为方框；关闭其指纹模拟仍复现，标准 Chromium 同一流程完整显示中文，证明是本机浏览器实现差异，未据此修改产品字体。失败截图与标准 Chromium 对照均保留。

证据根 `/home/sgy/.local/state/composeops/daytime-20261129/`：`background-output-redaction-baseline.log`、`background-output-redaction-integration.log`、`background-browser-record.json`、`background-redaction-browser*.log`、对应 trace 与 png。隔离数据库没有真实 Docker 操作；未部署或重启生产。

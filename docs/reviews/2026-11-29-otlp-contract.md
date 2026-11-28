# OTLP JSON 输入与错误契约（2026-11-29）

对照实时获取的 OTLP 1.11.1、ProtoJSON 和日志 protobuf 定义，发现接入器将部分错误类型通过 `|| []` 转成空批成功，另一些嵌套空项触发 TypeError 返回 500。整批中有合法项时，这种内部错误也会混淆采集端对永久数据错误与临时故障的判断。

资源、scope、记录、属性和 AnyValue 嵌套项现在显式校验对象与列表；非法结构返回 400，合法 null 可选字段和未知扩展字段保持兼容。标量类型无效不再静默丢成空值，嵌套深度超过限制明确拒绝。相同批次中任何项失败都不写记录或占用持久配额；单个或跨 scope 超过 200 项统一返回 413。

纳秒时间戳和 int64 属性接受数字及十进制字符串。字符串指数格式使用整数/字符串运算展开，避免 Number 舍入 64 位边界；越界或非整数拒绝。数字输入无法恢复发送方已经丢失的精度，公开文档继续推荐字符串。浮点数字字符串和非有限值标记保持可解析。日志事件时间为零时改用 observedTimeUnixNano，两者均缺失才使用接收时间；数字与字符串形式规范化后去重。

OTLP 路由使用独立的 Status JSON 错误格式，省略可选 code/details，仅提供 message；保留 HTTP 状态和 429 Retry-After。内部错误不向客户端回传数据库路径。错误处理封装在遥测插件中，不改变普通 REST 接口契约。

复现记录：结构基线 19 项中 18 失败、1 通过；后续标量/时间戳 3 个新增用例全部失败；错误体 2 个新增用例全部失败。所有失败日志保留。相关回归最终 44 项通过，包含真实回环 HTTP socket 的 gzip 接收、错误体与空批；与探针及平台测试合并的最终加密数据库验证 62 项通过。生产数据和遥测凭据未被使用。

后端全量运行 1,396 项通过、1 项跳过；该次启动后新增的探针专项文件不在这次发现列表中，其结果单独记录。backend lint 通过。此轮没有前端界面变更。

官方来源（2026-11-29 获取）：

- https://opentelemetry.io/docs/specs/otlp/
- https://protobuf.dev/programming-guides/json/
- https://github.com/open-telemetry/opentelemetry-proto/blob/main/opentelemetry/proto/logs/v1/logs.proto
- Fastify 5 的 setErrorHandler / Errors 官方文档，经 Context7 成功获取：插件错误处理独立封装，包含 onRequest 与解析器错误。web 搜索仍未返回内容，没有把搜索当作成功证据。

证据：`~/.local/state/composeops/overnight-20261128/otlp-*`、`protojson-current.*`、`otel-logs-current.proto`。仍为文档限定的 JSON 子集，不宣称完整 OTLP、protobuf 或 APM 支持。

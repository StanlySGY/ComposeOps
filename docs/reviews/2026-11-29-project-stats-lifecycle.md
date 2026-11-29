# 项目指标流的兼容接口与资源释放

2026-11-29，未部署。

旧 `GET /projects/:id/stats/stream` 在第一次扫描后永久复用容器列表，不传取消信号、不限制采样等待，也忽略 HTTP 写入背压。客户端断开只清理定时器，容器重建后继续查询旧 ID。现用 POST 多项目接口已有较多保护，但节点切换仍需等采样或心跳才发现。

## 实现

两条路由共用 `services/project-stats-stream.js`，固定节点与 Docker 客户端，监听活动节点及其配置变化立即关闭；每轮重新取得共享项目快照，最多四个项目并发。单次采样五秒超时，断连、节点切换及慢客户端溢出都会取消在途采样；即使底层没有及时响应取消，等待者也立即结束且不写迟到帧。

立即发送 SSE 响应头、15 秒心跳，并通过既有有界 writer 限制等待队列。关闭订阅同时移除监听器与定时器。扫描是共享操作，关闭只取消本订阅等待，共享扫描保留自身超时，不中断其他读者。

GET 保留原 `type/data/ts` 数据格式，不增加 `projectId`；保留不存在返回 404、未纳管返回 403。初始扫描期间切换节点返回一次 409，不建立旧节点指标流。POST 保留每项目帧和现有前端连接复用方式。

## 依据与验证

查询了当前 Node.js 22 HTTP 文档及 WHATWG SSE 规范：`response.write()` 返回 false 表示数据已排入用户内存，需尊重 drain；延迟首帧时可用 flushHeaders；SSE 长连接应考虑代理空闲超时。此次复用平台现有机制，没有引入依赖。

官方原文地址：

```text
https://nodejs.org/docs/latest-v22.x/api/http.json
https://html.spec.whatwg.org/multipage/server-sent-events.html#authoring-notes
```

原实现新增 6 项回归均失败，日志 `legacy-stats-baseline.log` 保留。修复后指标/有界写入/节点指标相关 24 项通过，包含真实 Fastify HTTP 建连与断连取消；前端共享订阅与刷新相关 25 项通过。定向 ESLint 通过。

扩展边界测试初次把未纳管状态码写成 409，而原契约为 403，导致 1 项失败；改正测试后通过，生产权限行为不变。保留 `legacy-stats-tests-final.log`，正确结果见 `legacy-stats-boundaries.log`、`legacy-stats-http.log`。模拟定时器用来覆盖超时/背压，不将其计为实际长期运行。

Chromium/WebKit 的桌面与手机四种配置共 56 项通过，覆盖总览跳转、监控上下文、项目展开与操作核对；手机结果截图已检查，无横向溢出。此浏览器验收使用交互预览数据，真实后端流由上述 HTTP 测试覆盖，不把预览结果冒充生产验收。日志为 `stats-browser.log`，截图在 `stats-browser-traces/`。

证据位于仓库外 `daytime-20261129/`，官方文档快照为 `node22-http-current.json`、`whatwg-sse-current.html`。

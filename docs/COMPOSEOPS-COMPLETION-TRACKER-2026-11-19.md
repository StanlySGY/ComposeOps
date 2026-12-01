> 历史记录：本文件保存 2026-11-19 的原始现场记录，2026-12-01 补归档。下文已勾选项是当时记录，不能代表当前部署验收。旧 Chromium 服务已在 335932e 被 Playwright MCP 替代，旧 COMPOSEOPS_BROWSER_SEARCH_ENABLED 配置不再适用；搜索相关性修复已迁移到现行 Bing / DuckDuckGo 管线并保留回归测试。当前平台发布证据见 docs/reviews/2026-12-01-service-platform.md，主目录对账及本轮修订见 docs/reviews/2026-12-01-configuration-ux.md。

# ComposeOps 完成度与收尾跟踪（2026-11-19）

> 本文区分代码实现、自动化验证、真实运行验证和仍需人工条件的验收；测试通过不等于所有生产交互已验收。

## 当前基线

- 仓库：`main`；检查起点 `7b063cf`；检查时工作区干净且与 `origin/main` 同步。
- 正式容器：`opsdash`；镜像 `stanly1997/opsdash:latest`；Compose 项目同时使用 `docker-compose.yml` 与 `docker-compose.encrypted.yml`。
- 正式健康检查：`GET /health` 返回 `status=ok`、`docker=ok`；根页面 HTTP 200。
- 不执行数据库卷删除、数据目录重建或凭据重置。

## 完成情况

- [x] 读取项目指引并确认仓库状态、部署 Compose 文件与现有加密数据库挂载。
- [x] 全量自动化门禁：`npm test`、`npm run lint`、`npm run build` 均退出码 0。
- [x] 正式服务健康检查：`opsdash` 为 healthy，`/health` 返回 Docker 正常，首页 HTTP 200。
- [x] 隔离 Chromium 服务健康检查：`http://browser:3002/health` 返回正常。
- [x] 真实 Chromium 搜索验证：Docker Compose 文档、ComposeOps/LINUX DO、OpenAI Responses API；英文查询可返回相关结果。
- [x] 真实 Chromium 动态页面读取：Docker Docs 与 MDN 页面均返回标题和正文。
- [x] 搜索失败回退验证：中文/特定查询未取得可用 Chromium 结果时，管线记录诊断并继续尝试 DuckDuckGo Lite 等静态来源；不把零结果标记为成功。
- [x] 将 Chromium 搜索优先路径写入正式 Compose 环境并重建 `opsdash`；重建后复核容器健康、环境变量、搜索和动态读取。
- [ ] 在已认证的正式 UI 中完成桌面/手机关键页面 smoke test，重点检查 Agent 会话编辑/重发、搜索与网页读取、任务中心和服务分组操作。
- [ ] 完成真实 Agent 一轮 `web.search → web.open → 带来源回答` 的端到端验证；记录模型、执行轨迹、结果与费用边界，不将单元测试或直接调用工具冒充 Agent 端到端验收。
- [x] 修复 Chromium 搜索相关性门槛：查询包含 CamelCase/域名式专有名称时，候选结果必须命中这些名称；泛化词噪声不再让 Chromium 被误判为成功并阻断备用搜索。
- [ ] 复核剩余关键操作的权限/确认门/审计行为，尤其是任何容器写操作；只读检查不代表已授权执行写操作。

## 本轮发现与决策

- 隔离浏览器服务和动态网页读取已经部署且可用；`openWebPage` 默认优先调用隔离 Chromium，静态读取是失败回退。
- Chromium 搜索原先采用显式 opt-in，原因是某些代理会返回 Bing challenge/HTTP 错误。当前真实环境下英文查询通过，中文/特殊查询仍可能失败，因此启用优先路径，同时保留既有内置回退，不移除 DuckDuckGo/Bing 静态管线。
- 搜索内容与网页正文始终视为不可信输入；浏览器每次请求使用隔离上下文，不保留 Cookie/登录态；内网与非 HTTP(S) 地址必须拒绝。
- 正式 UI 的已认证 E2E 仍单独标记未完成，不能用公开 `/health`、静态测试或预览页面代替。

## 变更记录

| 时间 | 事项 | 状态 |
|---|---|---|
| 2026-11-19 | 建立当前收尾基线与验收边界 | 已记录 |
| 2026-11-19 | Chromium 搜索正式配置 | 已部署，容器 healthy，真实搜索/动态读取/SSRF 回归通过 |

# 夜间巡检报告 — 2026-12-13 23:22 → 12-14 09:00

分支:`overnight/20261213-improvement`(未推 main)。基线:backend 2202 过/1 跳,frontend 1664 过,lint 0 错,build OK,29 路由走查零控制台错误。

## 本轮改动(均已提交,待最终全量验证)

### 1. i18n 完整性(commit 见 git log)
- **问题**:目录收集器只扫 `tUi()/msg()` 显式调用与模板中文;`<script>` 里未包装的中文字面量在 EN 模式静默漏翻。实测 29 条用户可见文案漏翻(确认框、通知、标签、徽章)。
- **修复**:补齐 en.json 29 条;渲染点包装 7 处;新增 `scripts/i18n/script-copy.mjs` 审计模块 + 34 条内部文案豁免(模型提示词/导出文档/终端输出/搜索关键词);新增 ratchet 测试 `frontend/tests/i18n-script-copy.spec.js`(新增未豁免泄漏即红)。
- **追加**:EN 登录页 feature description 未包装 → 修;ServicesView 分组下拉默认名在语言包异步加载前构造 → 渲染期 `tUi(group.name)`。
- **验证**:EN 全路由扫描残留从 11 条降到 5 条,剩余 3 条为后端文案、2 条为用户数据(服务名/节点名),非前端泄漏。

### 2. 可访问性(axe-core 实测,10 个主路由)
- **label-content-name-mismatch(serious,全站 header)**:快速跳转/节点切换/语言切换/返回四个按钮 aria-label 与可见文本不一致。用最小复现页确认 axe 判定规则后:去掉冗余 aria-label(快速跳转、返回)或把可见文本嵌入名称(节点切换、语言切换)。
- **color-contrast(serious,/agent 13 处)**:小字号灰字低于 WCAG AA 4.5:1。token 提亮:`--text-dim #71717a→#85858e`、`--text-faintest #52525b→#7f7f88`、`--text-empty #4b5563→#7f7f88`,agent 页硬编码蓝灰同批提亮(5.0–6.0:1)。
- **复扫:10 路由严重违规清零。**

### 3. 死代码 lint 清理
- AgentDryRunPanel 未用 props 绑定、AgentWorkflowView 未用 Edit3 导入。

### 4. 健壮性探针(通过,无改动)
- 未认证 401、坏 JSON 400、非法 ID 404、超大 body 400;无 500。

## 记录在案、本轮未动(建议后续)
1. **后端文案边界**:`infrastructure.js`/`sre-platform.js`/`sre-alerts.js` 的 reason/detail 字符串 EN 模式仍中文。后端无 i18n 层,属独立设计决策,夜间未动。
2. **语言包异步竞态**:登录页 1.5s 内截图可见中文 → 目录懒加载完成前 UI 闪中文。可考虑首屏前内联目录或加载骨架。
3. **axe 扫描覆盖**:仅 10 个主路由;成员/team 页未扫。
4. **走查观察**:登录/巡检切换有 2 个 ERR_ABORTED(竞态,无害)。

## 验证状态(最终树)
- 前端全量:1666 过 / 0 败;eslint 0 错;build OK(v5 链,2026-12-14 01:2x)。
- 后端基线:2202 过 / 1 跳(本轮未改后端)。
- 集成验收(真实 docker daemon,临时资源、用后即删):`readonly-probe-acceptance` 全项过(只读 exec/双通道分离/字节上限/fifo 超时/取消/fixture 存活);`member-log-acceptance` tty=true/false 双模式过(密钥掩码/原始字节上限/最新日志保留);`platform-checker-acceptance` 过(停面板检出/恢复/通知持久化/运维 API 拒绝)。
- axe-core:24 路由严重违规 0;EN 弹窗层(命令面板/节点面板/语言菜单)除后端横幅与语言名外零残留。

## 仍记录在案
- 后端 reason/detail 字符串 EN 模式仍中文(独立 i18n 设计决策,未动)。
- 语言包懒加载首屏闪中文约 1s(异步固有,可内联目录缓解)。
# 第二轮精修公开验收证据

2026-12-01。生产基线只读；候选浏览器和有副作用操作使用独立DB/隔离夹具。候选未部署。

- `browser-pages.json`：32入口×双语×双尺寸×前后两版=256项；仅允许字段、截图SHA256，不含页面正文或响应数据。
- `screenshot-index.json` / `screenshots/`：实际截图的安全裁剪、来源与环境。原始全幅位于仓库外私有证据目录。
- `schema-browser*.json`：真实构建版和开发版Worker各6场景；不是AJV Mock替代。
- `isolated-runtime.json`：12条真实随机夹具操作记录；部分失败与未知结果由Mock单测验证，不冒充生产操作。
- `final-event-browser.json` / `delivery-visual.json`：精确恢复关联、身份不符仍活动、核对弹窗、Compose项目引导和未保存渠道表单。
- `performance-pages.json`：32入口前后64份样本；字段/环境与限制见性能文档。不是生产发布前后数据。
- `storage-paired-timing.json`：同预算交错3次扫描时间，均partial，条目覆盖不同。
- `production-identity.json` / `production-record-audit.json`：生产运行版本及仅聚合的只读来源审计。

不提交cookie、密钥、完整DB、业务日志/响应或生产模型配置。前后数据源不同的截图只用于布局和状态表达比较，不用于声称生产故障或磁盘占用已改变。

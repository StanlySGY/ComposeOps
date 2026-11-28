# 关联分析页面的证据状态

修复关联页在会话变化或缓存失活后保留旧证据的问题；清除来源弹层和筛选，并拒绝旧请求的迟到结果。刷新期间及刷新失败时明确展示“上次采集快照”，成功后恢复正常。新回执验证必要结构，畸形结果不替换已有证据或导致页面崩溃。日志来源弹层说明截断后的最新尾部，以及采集时间不等于日志发生时间。

新增回归前 5 失败 / 2 通过，并出现 1 个畸形数据触发的页面错误；原始失败保留。修复后组件 7 项通过，前端全量 172 文件 / 1,400 项通过；生产及预览构建、前端 lint 通过。Chromium 桌面/手机及 WebKit 桌面/手机共 32 项浏览器测试通过，包含原有可靠性端到端流程与新增的失败、恢复、离页迟到场景。

证据目录：~/.local/state/composeops/overnight-20261128/，文件 correlation-ui-{baseline,final,lint}.log、frontend-full-correlation.log、correlation-browser.log、correlation-browser-results/、correlation-{preview,production}-build.log。未部署生产。

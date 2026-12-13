# 通宵改进计划 2026-12-13 23:22 → 12-14 09:00

分支:`overnight/20261213-improvement`(基于 origin/main d83a5bc)
唤醒:cron 每 5 分钟跑 `~/.local/libexec/composeops-overnight-wake.sh`(会话空闲>8min 自动 pi -p --continue 续跑,9:00 截止)
日志:`/tmp/baseline-backend.log`(后端基线测试)、`~/.local/state/composeops/overnight-wake.log`

## 状态标记(每完成一步就更新这里)
- [x] P0.1 拉取最新代码,建工作分支
- [x] P0.2 唤醒机制就绪
- [x] P0.3 后端基线:2203 项 2202 过 0 败 1 跳过
- [x] P0.4 前端基线:193 文件 1664 全过;lint 0 错 8 警;build OK
- [x] P0.5 认证态全站走查:29 路由零控制台错误零溢出;EN/移动走查发现 i18n 脚本层泄漏
- [x] P1 深度分析 → 见下「发现清单」

## 发现清单
1. **i18n 脚本层泄漏(已修)**:collectUiCopy 只收 tUi/msg 显式调用与模板中文;<script> 里未包装的中文字面量在 EN 模式漏翻译。实测走查+静态审计确认 29 条用户可见文案漏翻(含确认框/通知/标签)。已补目录+包装渲染点+新增 ratchet 测试(tests/i18n-script-copy.spec.js,豁免清单 scripts/i18n/script-copy-exemptions.json 34 条内部文案)。
2. **lint 死代码(已修)**:AgentDryRunPanel 未用 props 绑定、AgentWorkflowView 未用 Edit3 导入。
3. **后端文案边界(记录,不改)**:infrastructure.js 等后端 reason 字符串在 EN 模式仍中文——属后端层,前端 i18n 不覆盖。
4. **用户数据非泄漏(确认)**:“桌面/每日热点公众号”等是真实服务名。
5. **ERR_ABORTED×2(观察)**:登录/巡检切换竞态,无害。
6. **a11y(已修,axe-core 实测)**:10 主路由扫出 header 四按钮 label-content-name-mismatch + /agent 13 处 color-contrast;修复后复扫全零。token 提亮见 commit dc526ba。
7. **后端文案边界(记录)**:infrastructure.js/sre-platform.js/sre-alerts.js 的 reason/detail 字符串 EN 模式仍中文,属后端层,未动。
8. **API 健壮性探针(通过)**:未认证 401、坏 JSON 400、非法 ID 404、超大 body 400,无 500。
- [x] P2 改进实施:i18n 泄漏 29+6 处、a11y 两类严重违规、lint 死代码、命令面板/分组名渲染包装;分 4 个 commit
- [x] P3 全量验证:前端 1666 过/lint 0 错/build OK;后端基线绿;axe 24 路由零严重违规;三个集成验收脚本全过;EN 全路由+弹窗层扫描干净
- [x] P4 收尾:morning-report.md 已写;分支已推 origin

## 约束(必须遵守)
- 后端测试:`DB_PATH=/tmp/x.db npm test --workspace backend`(串行);前端 `npm test --workspace frontend`;构建根目录 `npm run build` 零 Warning
- `backend/src/lib/dotenv.js` ⇄ `frontend/src/lib/dotenv.js`、`agent-protocol-core.js` 两侧字节一致
- 提交信息中文(标题 + `-` 分节);不 push main,只推工作分支(如沙箱允许)
- 不动生产容器/28765 端口;本地开发实例用 PORT=3100
- 开发实例冒烟模板:`ENABLE_SHELL=1 SERVE_FRONTEND=1 PORT=3100 DB_PATH=<backend/data 副本> node backend/src/index.js`
- 上下文纪律:大文件用 offset/limit;每阶段结束若接近压缩点,先把进度写进本文件

## 改进记录
见 morning-report.md 与 git log(5 个 commit,分支已推 origin)。剩余待办(非阻塞):后端 i18n 层、语言包首屏闪中文。

## 收尾巡检(被唤醒的实例按此执行,至 09:00)
1. 确认开发实例存活:`curl -s --noproxy '*' http://127.0.0.1:3100/health`;不在则按约束节模板重启(PORT=3100,DB_PATH=/tmp/overnight-dev.db)。
2. `tail ~/.local/state/composeops/overnight-wake.log` 看唤醒记录是否正常。
3. 若距上次全量验证(日志 /tmp/*-v5.log)超过 4 小时且树有新改动,重跑 v 链;否则跳过。
4. 抽查一张截图(任意主路由)确认视觉无回归。
5. 把本次巡检时间追加到本文件末尾「巡检日志」节,提交(仅本文件)。无异常不做其它改动。
## 巡检日志
- 02:05 首轮收尾巡检:dev 实例存活;v5 全绿;axe 24 路由零严重违规;三个集成验收过;交互巡游零控制台错误;分支已推。

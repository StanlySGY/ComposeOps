# 遥测离线演示契约修正（2026-11-29）

远端 CI 46198547809 的 Chromium 桌面与移动端任务各失败一项：sre-next.e2e.js 中停用凭据后未显示“已停用”。页面正确要求真实接口的 `{ revoked: true }` 回执，但离线演示仍返回旧的 `{ credential }`，因此被识别为结果未确认。将演示接口同步为真实契约，没有放宽页面成功判定或删除原有断言。

首次本地遥测验证只跑新增的失败恢复流程，遗漏了原有 SRE 端到端流程；远端失败属于本轮漏检，不能被之前的单测/浏览器成功覆盖。远端原始任务日志保存为 ci-bb76481-desktop.log 和 ci-bb76481-mobile.log。该运行后续被新提交取消，不宣称远端全绿。

修正后重新构建预览并运行 sre-next.e2e.js 与 telemetry-safety.e2e.js，Chromium / WebKit 桌面/移动共 32 项通过。证据在 `~/.local/state/composeops/overnight-20261128/telemetry-preview-contract-*`。

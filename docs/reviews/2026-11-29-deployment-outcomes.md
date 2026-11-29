# 部署结果与次要记录隔离验收（2026-11-29）

## 问题与改变

自定义 Compose 创建与源码部署此前在 finally 无保护调用操作历史写入。即便启动完成，历史异常也覆盖成功结果；失败时原始异常与已写文件信息同样可能丢失。源码更新、镜像拉取和 Compose 启动的缺失/超时退出状态还会被当作普通失败，SSH/Docker 底层甚至把缺失退出状态改为 1。

本次使用仅限次要记录的固定警告，主操作结果保持原样。创建窗口、任务详情和输出保留 warnings。主配置登记、授权、命令、任务开始与终态存储仍按原有失败边界处理，不扩大容错范围。

变更命令的 124/137/143、无有效退出码或执行中传输异常会标为 outcomeUnknown 并终止后续步骤；只读预检失败显式保持非未知。SSH 无退出状态和 Docker 仍运行/缺失退出状态返回 null，保留给上层判断，SSE 不再伪造退出码 1；正常非零退出码也原样保存。源码部署附属记录封装为可注入服务，路由调用同一实现。

## 可复现证据

证据目录：`/home/sgy/.local/state/composeops/daytime-20261129/`。

- `deployment-outcomes-baseline.log`：30 项中 7 项失败，复现历史覆盖结果、未知状态丢失。
- `deployment-exit-transport-baseline.log`：23 项中 2 项失败，真实 SSH 通道缺少 exit-status、Docker inspect 缺失退出码。
- `deployment-outcomes-focused.log`：87 项关联测试通过；包括原有任务保存故障、批量任务与执行器生命周期。
- `deployment-outcomes-transport.log`：16 项 SSE/任务保存关联验收通过；保留未知退出状态、真实非零码及 warnings。
- `deployment-outcomes-front-unit.log`：3 文件 29 项通过。
- `deployment-outcomes-full-backend.log`：1711 通过、1 跳过、0 失败；包含最后的 SSE 退出状态补丁。
- `deployment-outcomes-full-frontend.log`：176 文件 1467 项通过。
- `deployment-outcomes-e2e.log`：首轮 16 项中 4 项因测试预期“待核对”、实际既有文案“结果未确认”失败；其余 12 项通过，原记录保留。
- `deployment-outcomes-e2e-final.log`：修正断言后新场景四端 8 项通过。
- `deployment-outcomes-e2e-visible.log`：人工检查发现初版截图可能截在页面淡入期间，改为等待详情可见并截图详情自身，四端 8 项通过；320px 无横向溢出。人工查看 WebKit 手机成功警告截图确认状态与警告同屏。
- `deployment-outcomes-lint.log`：0 错误、6 条既有测试组件警告。
- `deployment-outcomes-build.log`、`deployment-outcomes-preview-build.log`：正式与预览构建通过。

## 官方资料核对

web 工具未返回可用搜索正文，使用 curl 保存官方原文：`deployment-node-official.html`（Node Child Process）、`deployment-compose-official.html`（Docker Compose up）。Node 文档说明仍运行或被信号终止时 exitCode 为 null；Docker 文档也提醒命令的退出语义不能直接替代业务健康检查。本实现保持“命令完成后继续检查容器和业务”的提示，没有更换生产运行时或引入新依赖。

## 边界

不部署、不重启生产。当前 3 小时隔离观察固定此前提交 2d19428，不包含本次修复；不能把该观察称为本次提交的长时验收。原 24 小时观察失败证据继续保留。

# 源码部署的固定请求身份与回执恢复

## 复现

服务页面原先依赖 SSE 的首个 job 帧取得任务 ID。服务器已经接收部署、响应却丢失时，页面无法查询原任务，再点击可发起第二次 Git pull / Compose up。

真实浏览器故障注入将这一过程复现为 POST 计数从 1 变成 2，证据为仓库外 `daytime-20261129/source-receipts-baseline-confirmed.log`。较早一次基线因测试误用 details 定位 ActionDisclosure 而超时，也保留在 `source-receipts-baseline.log`。

## 改变

新客户端在任何 POST 前将 UUID、项目和节点写入标签页会话存储，并保存固定任务 URL。后端绑定 `source-UUID` 与请求指纹；并发同请求、完成后重提、旧 queued/interrupted 均返回原任务，不再派发。旧客户端没有 requestId 时保持兼容，不宣称具备去重保证。

新请求在扫描前后验证节点与连接版本，在排队结束后及每条 Git/Compose 命令前继续检查。现有未纳管、未开放目录能力、路径不可用及 TCP 节点限制保持。项目互斥锁、工作区验证与 git pull --ff-only 仍然生效。

未知接收状态下只查询原任务，404、超时和通用代理错误不能解除锁定。明确的本服务前置校验拒绝才释放；返回的任务必须具有匹配的类型、动作、项目、节点、请求身份和完整单项目条目。页面失活、节点/账号变化、用户关闭抽屉都不能让迟到回执重新打开旧界面。

持续没有任务时，可由管理员明确关闭未接收请求。后端原子保存同 ID 的未执行终态；原提交扫描完成后再次检查记录，因而不会迟到派发。已有 queued/running/终态只读返回，不取消命令。保存失败不报告关闭成功；响应丢失后只读查询。关闭记录不参与普通历史清理，也没有增加 Agent 自动关闭工具。

## 验收

全部故障注入使用临时 SQLite、模拟命令或预览数据，没有调用生产部署。

- 后端服务边界初轮 35 通过、1 失败，仅测试把 NOT NULL result_json 设为 NULL；改为合法空对象后 36 项通过，日志保留。
- `source-receipts-command-boundary.log`：24 项通过，包含 config 完成后连接变化，不再调用 up。
- `source-receipts-http-unit.log`：28 项通过，新增实际 Fastify 入口的匿名/成员/Origin 拒绝、参数校验、重复关闭、SSE 迟到请求和任务查询。
- `source-receipts-unit2.log`：14 项前端回执关联单测通过，覆盖存储失败、明确拒绝与身份不一致。
- `source-receipts-e2e-fixed.log`：原重复提交浏览器场景通过，POST 保持 1 次。
- `source-receipts-full-frontend.log`：177 文件、1473 项通过。

- `source-receipts-e2e-four.log`：源码新增场景四端 60 项全部通过；关联回归合计 107 通过、1 失败。失败为原批量场景在同时跑全量单测时，WebKit 导航超过 5 秒；失败快照与 trace 保留，未放宽断言。后续四端复验该场景全部通过。
- `source-receipt-context.log`：8 通过、4 失败，真实暴露退出换账号后旧 job URL 重开抽屉。修复身份变化时清除旧任务参数；首次复验 10 通过、2 失败来自测试重复整页导航导致 fixture 丢失，移除该多余导航后，账号切换与批量离开页面共 8 项通过（`source-receipt-context-final.log`）。
- `source-receipt-context-preview.log`：四端 20 项通过，覆盖默认离线预览契约、关闭后的迟到请求、会话存储失败、节点及账号切换。预览明确标示模拟结果，不接触 Git/Docker。
- `source-receipts-full-backend-final.log`：1726 通过、1 跳过、0 失败。前次全量 1725 通过、1 跳过、1 失败，是 Docker Events 测试以固定事件循环次数等待异步扫描的时序问题；原代码单独复跑及改用实际完成信号后均 10 项通过，详见独立 CI 验收记录。
- 正式构建与最终预览构建通过；最终 lint 0 错误、6 条已有的测试组件警告；`git diff --check` 通过。

本次实现尚未部署、未重启生产。三小时隔离观察固定此前 2d19428，不包含本次源码变更；观察中的生产只读健康探测已经出现一次超时，不能宣称该观察全绿。

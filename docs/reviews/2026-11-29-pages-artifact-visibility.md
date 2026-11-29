# Pages 上传后的产物可见性等待

## 实际失败与官方资料

预览发布 run 46249920707 在 2026-11-29 09:57:41.623Z 完成产物 15305442374 上传，09:57:41.999Z 部署查询仍得到 0 个产物。后续 REST 查询可见且未过期；原始日志保存在 `daytime-20261129/pages-preview-full.log`。

当日核对官方发布：deploy-pages v5.0.1、upload-pages-artifact v5.0.0、download-artifact v8.0.2、github-script v9.0.0。v5.0.1 的 backoff/jitter 作用于部署状态轮询；其 api-client.js 与 v4.0.5 字节一致，产物查找仍是单次 SDK listArtifacts。因此仅升级不能宣称解决本问题。

官方 issue actions/deploy-pages#451 当前仍未关闭，描述同样的上传后短时间查不到、重跑产生同名产物的现象。REST 与该动作使用的 ArtifactService/Twirp 是不同查询路径，不能用 REST 可见性冒充部署后端已可见。

官方原始来源：

- https://github.com/actions/deploy-pages/issues/451
- https://github.com/actions/deploy-pages/blob/v5.0.1/src/internal/api-client.js
- https://github.com/actions/deploy-pages/blob/v5.0.1/package-lock.json
- https://github.com/actions/toolkit/tree/main/packages/artifact
- https://github.com/actions/deploy-pages/releases/tag/v5.0.1
- https://github.com/actions/upload-pages-artifact/releases/tag/v5.0.0
- https://github.com/actions/download-artifact/releases/tag/v8.0.2
- https://github.com/actions/github-script/releases/tag/v9.0.0

## 修改

采用上述固定 action 版本。上传产物名含 workflow run ID 与 attempt，重跑不会复用旧名称。上传后，以 deploy-pages v5.0.1 锁定的 @actions/artifact 2.1.8 调用无 findBy 参数的 listArtifacts，查询同一后端；必须同时匹配精确 ID 与名称才继续。

空列表每 3 秒查询，最多 90 秒；单次 SDK 请求等待最多 15 秒，挂起时停止而不并发重发。错误、同名多个产物、不同 ID、无效响应或超时均失败，不调用部署。只重查元数据，不自动重复创建 deployment。SDK 安装在 runner 临时目录并关闭安装脚本，不进入应用依赖，也不改根 lockfile。

该等待缓解已观察的上传可见性延迟，不保证 GitHub 外部服务永久单调一致；后续 deploy-pages 仍可如实失败。上线结论必须看真实云端流程，不以本地模拟代替。

## 验收

- 单测 5 项通过，覆盖延迟出现、同名重复、ID 不符、无效响应、空列表期限、SDK 异常、挂起/迟到结果和输入校验。
- 真实官方 SDK + 本地 HTTP 契约验证通过：实际发送三次 ArtifactService/ListArtifacts，只读前两次为空、第三次返回目标，未调用部署接口。首次测试错误地把协议 JSON 字段期望为 camelCase，SDK 实际使用 snake_case，纠正测试后通过；原失败 `pages-artifact-sdk-contract.log` 保留，最终为 `pages-artifact-sdk-contract-final.log`。
- actionlint v1.7.12 官方二进制经发布校验和核验，Pages 与 Quality 工作流语法通过。
- 后端中间版本全量 1733 通过、1 跳过、0 失败，包括这 5 项测试；本改动的云端流程待推送后核对。

## 云端精确提交验收

`059d986` 的 CI `46255648284` 全部成功，随后 Pages `46257135550` 也成功。真实服务日志显示，上传产物 `15308840474` 经同一 artifact backend 一次只读查询确认可见，然后仅创建一次 Pages deployment。证据为 `daytime-20261129/pages-059d986-success.log`。本次没有遇到真实可见性延迟，空列表重试及失败边界仍由此前 SDK 契约和单元测试覆盖，不能据一次发布断言外部平台永不再出错。

## Pages 初始化 action 的运行时更新

成功发布日志仍提示 `actions/configure-pages@v5` 使用已经弃用的 Node 20 action 运行时。2026-11-29 实时查询官方 GitHub releases，最新为 `v6.0.0`（2026-03-25 发布），官方说明升级 Node 24。已对比官方 `action.yml`：输入输出契约相同，运行时由 node20 改为 node24；本工作流固定到 v6.0.0，actionlint 通过。精确新版工作流的云端发布结果尚待下一次提交验收，不能把上面的 v5 成功记成 v6 成功。

官方来源：https://github.com/actions/configure-pages/releases/tag/v6.0.0 ，原响应与两版 action.yml 保存在本轮证据目录。

2026-11-29 20:11（Asia/Shanghai），包含 v6.0.0 的精确提交 `4e72551` 已完成 CI `46259300119` 与 Pages `46260907389`，均为 success。云端日志明确执行 `actions/configure-pages@v6.0.0`，上传产物 `15310250630` 后创建一次部署并收到成功状态。证据 `daytime-20261129/pages-4e72551-success.log`；不再仅依赖旧 v5 发布作为验收依据。

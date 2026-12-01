# AI 真实运维验收 — 2026-12-01

真实模型：`qwen3.8-flash-next-iq3_xxs`，使用已配置渠道，凭据留在仓库外。脚本 `scripts/agent-service-storage-eval.mjs` 必须显式给出 `--real-model --run-isolated-fixtures --config-file=… --report=…`。

4 项通过：当前服务自动上下文与日志诊断；英文请求对指定夹具执行 restart；存储上下文只读分析；夹具清理及其他容器状态不变。

实际链路为模型 → Tool Loop → 持久审批 → `service.operate` → Docker 原生操作 → 再次读取状态/日志验证。审批由验收脚本自动批准且仅允许随机夹具 ID 的 restart；不是人类在生产浏览器中的审批验收。其余工具被限制，宿主扫描刻意不可用，没有向模型发送生产密钥或真实业务日志。

新增 `storage.analyze` 为管理者只读工具，绑定 hostId，提供容量/服务挂载/备份范围/有界目录和最多 50 条建议，不执行清理。AI 页面上下文带 serviceId/runtime/host/project/resource/locale，服务端重新 inspect；英文意图可进入受保护生命周期工具，不削弱 critical 审批。

前端测试和真实浏览器确认：进入服务详情后自动提供 serviceId/hostId/runtime，存储页自动提供 resource=storage；没有再次选择服务的要求。切换界面语言保留会话和输入草稿。原有审计、长期记忆、流式输出、会话持久化均保留。

脱敏证据：`evidence/next-phase-20261201/ai-acceptance.json`；完整响应、调用时长、审批/工具事件保存在私有证据目录。本次不把模板翻译或 Mock 当成真实模型运维通过。

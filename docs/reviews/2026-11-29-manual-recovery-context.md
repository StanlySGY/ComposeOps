# 人工审批后的恢复范围复核

## 真实缺陷

人工审批的重启执行器在实时 HTTP 探测前核对应用目标，但探测期间暂停或替换目标后，最终校验仅对自动授权再次检查目标版本。暂停目标时事件已被执行器领取，关闭逻辑会保留在途记录，因此旧人工处置仍会重启。两项新增回归均在修复前触发一次不应发生的重启；合成测试基线为 11 通过 / 2 失败。

此外，Engine 或 inspect 查询期间撤管，最终写操作会被拒绝，但仍会继续派发业务 HTTP。第二组基线 13 通过 / 2 失败，原始记录保留。

## 改进和验收

统一处置校验现核对所有关联探针目标的启用状态、版本、Engine、节点连接版本、项目和服务。最终派发前重复校验，覆盖人工和自动审批。Engine、inspect、HTTP、自动副本查询之后再复核范围，失效后不启动后续读取。仍保留原持久队列、项目锁、策略、授权及未知结果语义。

- 故障、执行器、自动观测和探针相关测试 72 项通过。
- 加密数据库模式相关测试 32 项通过。
- 后端 lint 与 diff 检查通过。
- 只有合成依赖被调用，未重启生产服务；此前已经发出的网络请求可能完成，不宣称取消远端请求。

证据：~/.local/state/composeops/overnight-20261128/manual-recovery-context-baseline.log、manual-recovery-read-baseline.log、manual-recovery-context-final.log、manual-recovery-encrypted-final.log、manual-recovery-lint-final.log。

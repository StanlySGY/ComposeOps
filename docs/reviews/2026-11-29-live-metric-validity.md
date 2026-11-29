# 实时指标缺失与零值区分

2026-11-29，未部署。

检查发现历史指标与 Agent 指标已区分未知值，实时 `parseContainerStat` 仍把缺失内存、网络和磁盘计数器转换成零值。服务卡片与日志旁栏还会再次将 null 转为 0；迷你曲线把缺失点连接为下降到零，给人资源用量正常的印象。

实时解析改为复用 `containerMetricValues`：缺失、非法或重置计数器返回 null，明确报告的零值保留。CPU 需要有效前后计数及核数；内存保留 Docker 工作集口径，只有用量、没有有效上限时仍可显示用量，但百分比未知。`memReady` 表示用量有效。此更改也覆盖共享容器采样和性能基线工具，现有真实数字字段不变。

服务卡片和日志页以“—”表示未知，不附虚假的 0 MB。卡片每轮保留空点，迷你图只绘制连续有效点，各段面积分别闭合；既不跨缺口连线，也不把空字符串/布尔值当作数值。零值仍显示 0% / 0 MB，零值趋势仍有平线。

查阅了 Docker 当前官方 stats 文档，保持 Linux cache 扣除口径，没有更换采样框架。文档快照 `docker-stats-current.html`，原始地址：

```text
https://docs.docker.com/reference/cli/docker/container/stats/
```

## 验证

- 旧实现新增后端 4 项、前端 5 项失败，基线日志保留。
- 后端实时/历史/Agent/多节点/HTTP 指标相关 53 项通过。
- 前端卡片、日志、曲线、监控和历史相关 62 项通过。
- 正式构建及预览构建通过；预览构建输出插件耗时诊断，未掩盖该输出。定向 ESLint 与 diff 检查通过。
- 既有节点监控四配置 12 项通过；新增资源缺失与页面释放浏览器用例四配置 8 项通过，手机截图已检查。

浏览器首轮 15 通过、5 失败。证据显示新增测试在首页初始化尚未完成时就更改 hash，被首页的初始导航覆盖；补充等待首页 heading 就绪后，新用例 8 项全通过，保留原断言及超时时间，未更改产品代码来规避验收。原失败与 trace 保留，不算成一次全绿运行。

证据目录：`/home/sgy/.local/state/composeops/daytime-20261129/`，文件为 `live-metric-{baseline,ui-baseline,tests,ui-tests,production-build,preview-build,browser,browser-final}.log`；截图/失败轨迹在 `live-metric-browser-traces/` 与 `live-metric-browser-final-traces/`。

浏览器使用预览与受控 SSE 样本，证明显示与生命周期契约；这不等于生产环境已更新。此前 `67bab6d` 镜像验证不覆盖本提交。

截图补充：原手机截图停在页面顶部，未覆盖资源行；增加滚入视口后单独复跑手机资源用例，1 项通过并检查实际资源行“CPU — / 内存 —”。日志及截图在 `live-metric-mobile-visible.log`、`live-metric-mobile-visible/`，不覆盖原截图。

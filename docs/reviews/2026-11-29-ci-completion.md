# 浏览器分片与 Docker Events 完成信号

## 原始问题

提交 197b326 的 CI 46249951010 结论为 cancelled。质量、AMD64、ARM64、Chromium 桌面/移动及 WebKit 移动任务成功；WebKit 桌面在 355 / 356 项处达到 job 的 20 分钟上限。完整日志未显示测试失败，但验收没有完成，不能记为成功。

另一处本地后端全量失败来自 Docker Events 背压测试：释放扫描后最多等待 100 次 setImmediate，无法保证涉及磁盘 I/O 的异步扫描已完成。原实现单独复跑 10 项通过；原始全量失败保留。

## 修改与核对

- WebKit 桌面和移动端各拆成两个 Playwright shard，沿用 fullyParallel、每任务两个 worker。Chromium 仍为单片；保留全部用例和原断言，不增加自动重试。
- 浏览器步骤最多 15 分钟，job 仍为 20 分钟，为失败 trace 上传预留时间；产物名含分片编号，避免相互冲突。
- 使用 Playwright `--list --reporter=json` 核对两端的完整集与分片：每端 378 项 = 189 + 189，交集为零，并集与完整集相同。证据 `daytime-20261129/webkit-shard-coverage.json`。
- Docker Events 测试先等待真实扫描入口，释放后等待收齐 1000 项的完成信号，保持挂起期间预取量小于 20 以及全部数量、顺序断言。10 秒有界超时防止测试悬挂。
- `container-events-unchanged-rerun.log` 与 `container-events-signals.log` 各 10 项通过；修复后的全量 `source-receipts-full-backend-final.log` 为 1726 通过、1 跳过、0 失败。

分片方式依据 Playwright 官方文档 https://playwright.dev/docs/test-sharding ，当日原文保存在 `playwright-sharding-official.html`。新的云端 CI 结果需在推送后单独核对，清单核对不替代实际浏览器执行。

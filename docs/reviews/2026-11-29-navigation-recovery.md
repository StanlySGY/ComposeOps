# 页面加载失败的恢复入口

## 触发与范围

本机累计浏览器验收在切到定时任务页时出现 `ERR_NETWORK_CHANGED`，多个懒加载资源失败，URL 已切换而页面仍显示总览。原 trace 保留在 overnight-20261128/full-browser-original-failures；与隔离 Docker 演练创建网络的时间相近，但没有把时间相关当成已证实的根因。同版本 e2743d1 的完整 GitHub CI 已成功。

原工作台的 router.onError 只停止进度条，没有告知页面未打开。新增确定性组件回归在修复前为 5 失败 / 1 通过。

## 最终行为

- 加载失败后明确显示目标页面，保留原页面，并提供手动重试、在新标签页打开、关闭提示。
- 重试保留完整查询，期间锁定重复点击；不自动重载、不重放任何业务写操作。
- 新标签页链接由已解析的内部路由生成，包含 noopener/noreferrer；用户原页面的未保存内容继续保留。
- 成功跳转清理错误；被取消的导航不显示为新错误；按本次路由对象识别较早的迟到结果，包括两次相同路径的跳转。
- 提示内容不直接输出异常堆栈、内部资源地址。

## 官方资料与浏览器实测

2026-11-29 获取了 Vite 官方 build.md 与 Vue Router 官方 router.ts；本地留存 vite-build-current.md、vue-router-current.ts。Vite 文档说明动态导入失败事件及旧浏览器失败模块缓存；Vue Router 当前源码的 triggerError 传入 error/to/from 并保留 Promise 拒绝。

最初采用普通重载恢复，在 Chromium 通过，在 WebKit 桌面/手机失败。改为可恢复 HTTP 503 仍失败；独立实验确认 WebKit 相同页面普通 reload、更换页面 query 都只发出一次脚本请求，而新标签页重新下载并成功。移除 modulepreload 引用也无效，未将该尝试保留到产品。最终采用用户触发的新标签页入口；所有失败 trace 与实验记录均保留，不降低恢复成功断言。

资料来源：
- https://github.com/vitejs/vite/blob/main/docs/guide/build.md#load-error-handling
- https://github.com/vuejs/router/blob/main/packages/router/src/router.ts

## 验收

- 组件与导航相关单测通过，包含异步等待、重复失败、导航取消、不同路径及同路径迟到错误隔离。
- 导航及恢复浏览器验收：42 通过，2 项明确的桌面移动导航跳过；Chromium/WebKit、桌面/手机均覆盖。
- 最终并发身份校验追加后，全量前端 1,423 项通过；生产与独立预览构建通过，lint 0 错误、6 项既有警告。恢复浏览器测试首次在高负载期间有两项 WebKit 超过默认 5 秒（trace 中设置页资源下载 5.28 秒），10 通过；原始记录保留，未放宽断言，并在全量单测结束后原样重新验收，12 项全部通过。
- 320px 手机截图人工核对：提示、三个动作和旧页面可见，无横向溢出。

本轮不改生产容器、不改数据与部署配置；真实网络仍不通时新标签页也会显示加载失败，不宣称自动修复连接。

## 真实镜像补充：身份检查之前的首次失败

在 3015f73 镜像中延迟真实 `/auth/status` 1.5 秒，并让 CronTasksView 脚本先返回 503，恢复提示数量为 0。工作台尚未挂载时的错误监听缺失，是区别于预览快速身份响应的真实启动时序缺陷。

现由路由创建阶段初始化共享恢复状态，工作台挂载后读取早期错误；退出工作台清除错误并忽略旧导航迟到结果。新增 `scripts/navigation-recovery-browser.mjs` 在没有 Docker socket、宿主目录和生产数据挂载的临时候选容器中验证此时序，已接入镜像 CI。

- 旧候选确定性失败日志：`navigation-auth-image-baseline.log`。
- 修复候选 1440px、320px 均通过：早期失败提示、原页面保留、新标签页恢复精确查询及 `window.opener === null`。
- 相关单测 21 项通过；全量前端 1,425 项通过；生产镜像和独立预览构建通过。
- 最终导航四浏览器回归 42 项通过、2 项设备限定跳过；lint 0 错误、6 项既有警告。记录为 `navigation-auth-browser.log`、`navigation-auth-lint-final.log`。

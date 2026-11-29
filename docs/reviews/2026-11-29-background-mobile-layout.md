# 后台任务窄屏阅读修复

后台任务存储异常的浏览器验收中发现：页面整体没有横向溢出，但表格内部仍可横滚，手机上长错误说明与展开输出会被裁切。增加表格和输出容器的宽度断言后，原 WebKit 手机基线失败；保留该失败和截图。

小于 640px 时把后台任务表格改为分项卡片，保留字段标签，项目、状态说明与输出可换行；展开内容与所属任务卡片相接。桌面保持表格，输出按钮增加展开状态和内容关联。

验证：页面单测 10 项通过，Chromium / WebKit 的桌面与手机四配置浏览器检查通过，手机额外验证 320px 宽度。人工检查 WebKit 320px 截图，长错误和输出可完整阅读。定向 ESLint 通过，预览和正式构建均成功；构建仍有 Rolldown 耗时提示。

证据位于 `/home/sgy/.local/state/composeops/daytime-20261129/`：`background-layout-baseline.log`、`background-layout-fixed.log`、`background-layout-unit.log`、`background-layout-build.log`、`background-layout-build-preview.log` 和 `background-layout-fixed/` 截图。未部署或重启生产。

<template>
  <div class="page-shell cron-workspace">
    <div class="page-header">
      <div><h1 class="page-title">{{ tUi("定时任务") }}</h1><p class="page-subtitle">{{ tUi("安排例行维护，确认执行时间，随时回看每次结果。") }}</p></div>
      <div class="page-actions">
        <button class="btn-secondary" :disabled="loading" @click="load"><RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" />{{ tUi("刷新") }}</button>
        <button class="btn-primary" @click="openCreate()"><Clock3 class="w-4 h-4" />{{ tUi("新建定时任务") }}</button>
      </div>
    </div>
    <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}<span v-if="jobs.length">{{ tUi("。任务清单保留了上次确认的数据。") }}</span> <button class="underline" :disabled="jobsLoading" @click="loadJobs">{{ tUi("重试加载") }}</button></p>
    <p v-if="message" ref="feedbackEl" class="alert-success cron-feedback" role="status" tabindex="-1" aria-live="polite" aria-atomic="true"><CircleCheck class="h-4 w-4 shrink-0" /><span>{{ tUi(message) }}</span><button class="icon-btn ml-auto" :aria-label='tUi("关闭任务反馈")' @click="message = ''"><X class="h-3.5 w-3.5" /></button></p>
    <p v-if="actionError" class="alert-error" role="alert">{{ actionError }}</p>
    <div v-if="recordingWarnings.length" class="cron-recording-warnings rounded-xl border border-status-warn/25 bg-status-warn/5 p-3 text-xs text-status-warn" role="status" aria-live="polite" aria-atomic="true"><p class="font-medium">{{ tUi("附加提示 · 已完成项无需重复执行") }}</p><ul class="mt-1 space-y-1 break-words"><li v-for="warning in recordingWarnings" :key="warning">{{ warning }}</li></ul></div>

    <section v-if="jobs.length" class="cron-overview" :aria-label='tUi("调度概览")'>
      <div class="min-w-0"><p class="cron-eyebrow"><Clock3 class="h-3.5 w-3.5" />{{ tUi("下一个计划") }}</p><h2>{{ nextJob?.name || (enabledCount ? tUi("暂无后续执行时间") : tUi("所有计划已停用")) }}</h2><p class="text-muted">{{ nextJob ? formatTimestamp(nextJob.nextRunAt) : enabledCount ? tUi("请检查已启用任务的周期设置。") : tUi("启用任务后，会从新的计划时间开始执行。") }}</p></div>
      <SceneIllustration class="cron-scene" kind="schedule" :min-width="640" sizes="130px" eager />
      <dl class="cron-summary"><div><dt>{{ tUi("已启用") }}</dt><dd>{{ enabledCount }}<span> / {{ jobs.length }}</span></dd></div><div><dt>{{ tUi("最近失败") }}</dt><dd :class="{ 'text-status-error': failedCount }">{{ failedCount }}</dd></div></dl>
    </section>

    <div v-if="jobsLoading && !jobs.length" class="mt-2 space-y-2" aria-busy="true">
      <div v-for="i in 3" :key="i" class="card p-3 flex items-center gap-3">
        <div class="h-9 w-9 shrink-0 animate-pulse rounded-lg bg-surface-800"></div>
        <div class="min-w-0 flex-1 space-y-2">
          <div class="h-3.5 w-1/3 animate-pulse rounded-sm bg-surface-800"></div>
          <div class="h-3 w-1/2 animate-pulse rounded-sm bg-surface-800/70"></div>
        </div>
        <div class="h-8 w-20 shrink-0 animate-pulse rounded-sm bg-surface-800"></div>
      </div>
    </div>

    <div v-if="!jobs.length && !jobsLoading && !error" class="cron-empty">
      <div class="cron-intro"><span class="cron-intro-icon"><Clock3 class="h-7 w-7" /></span><div class="space-y-1.5 min-w-0 flex-1">
        <h2 class="text-base font-semibold tracking-tight text-surface-100">{{ tUi("还没有定时任务") }}</h2>
        <p class="text-muted">{{ tUi("从常用计划开始，确认执行范围与时间后再创建。") }}</p></div>
        <SceneIllustration class="cron-scene" kind="schedule" :min-width="640" sizes="130px" eager />
      </div>
      <div class="grid w-full gap-3 lg:grid-cols-3">
        <button v-for="preset in presets" :key="preset.name" class="cron-preset-card" @click="openCreate(preset)">
          <span class="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-surface-700 bg-surface-950/60"><component :is="preset.icon" class="h-4 w-4 text-status-info" /></span>
          <span class="min-w-0 flex-1 text-left">
            <strong class="block text-sm font-medium text-surface-200">{{ tUi(preset.name) }}</strong>
            <small class="mt-1 block text-muted">{{ tUi(preset.description) }}</small>
          </span>
          <Plus class="h-4 w-4 shrink-0 text-surface-400" />
        </button>
      </div>
    </div>

    <div v-if="jobs.length" class="cron-jobs space-y-3">
      <article v-for="job in jobs" :key="job.id" class="cron-job" :class="{ 'is-paused': !job.enabled, 'is-running': runningId === job.id }" :data-job-id="job.id" :aria-labelledby="`cron-title-${job.id}`" :aria-busy="runningId === job.id || pendingJobs.has(job.id)">
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h3 :id="`cron-title-${job.id}`" class="cron-job-title">{{ job.name }}</h3>
            <span class="count-badge">{{ tUi(job.typeLabel) }}</span>
            <span class="count-badge font-mono text-xs">{{ job.cron }}</span>
            <span class="cron-enabled" :class="{ 'is-enabled': job.enabled && !job.pendingRun }"><span></span>{{ job.pendingRun ? (job.pendingRun.status === 'outcome_unknown' ? tUi("暂停 · 待核对") : tUi("正在执行")) : job.targetError ? tUi("等待确认目标") : job.enabled ? tUi("启用") : tUi("停用") }}</span>
          </div>
          <p class="mt-2 text-xs text-muted">{{ tUi("执行范围：{0}", [tUi(jobScopeLabel(job))]) }}</p>
          <p v-if="job.targetError" class="text-xs text-status-warn mt-2">{{ job.targetError }}{{ job.pendingRun ? tUi("，请先核对本次执行。") : tUi("，请通过编辑重新确认。") }}</p>
          <div v-if="job.pendingRun?.status === 'outcome_unknown'" class="cron-review-notice mt-3 rounded-lg border border-status-warn/25 bg-status-warn/5 p-3 text-xs text-status-warn" role="status">
            <p class="font-medium">{{ tUi("执行结果待核对，已暂停自动调度") }}</p>
            <p class="mt-1">{{ tUi("{0} 开始的执行未完整保存结果。请检查实际目标、备份或执行日志后记录核对说明。", [formatTimestamp(job.pendingRun.startedAt)]) }}</p>
            <p v-if="job.pendingRun.observedStatus" class="mt-1">{{ job.pendingRun.observedStatus === 'success' ? tUi("本进程曾收到完成结果，但结果记录未能保存。") : tUi("本进程曾收到失败结果，可能已有部分操作完成。") }}</p>
            <button class="btn-secondary mt-2" :disabled="pendingJobs.has(job.id)" @click="openReview(job)">{{ tUi("核对执行结果") }}</button>
          </div>
          <p class="mt-2 text-xs text-muted">{{ tUi("时区 {0} · 启动宽限 {1} 分钟 · 运行时限 {2} 分钟", [job.timezone || serverTimezone, job.graceMinutes ?? 5, job.maxRuntimeMinutes ?? 60]) }}</p>
          <p v-if="timingMessage(job.timing?.state)" class="mt-2 text-xs text-status-warn" role="status">{{ tUi(timingMessage(job.timing.state)) }}</p>
          <p v-if="job.lastTimingIncident" class="mt-2 text-xs text-status-warn">{{ timingSummary(job.lastTimingIncident) }}</p>
          <div class="cron-timing">
            <span><Clock3 class="h-3.5 w-3.5" />{{ tUi("下次执行：{0}", [job.pendingRun ? tUi("等待本次执行确认") : job.enabled ? formatTimestamp(job.nextRunAt) : tUi("已停用")]) }}</span>
            <template v-if="job.lastRunAt">
              <span>{{ tUi("最近：") }}<StatusBadge :status="job.lastStatus" /></span>
              <span>{{ formatTimestamp(job.lastRunAt) }}</span>
            </template>
          </div>
          <details v-if="job.lastError" class="cron-last-error"><summary>{{ job.lastStatus === 'outcome_unknown' ? tUi("查看结果未确认原因") : tUi("查看最近失败原因") }}<ChevronDown class="h-3 w-3" /></summary><p>{{ job.lastError }}</p></details>
          <p v-if="runningId === job.id || job.pendingRun?.status === 'running'" class="cron-running" role="status"><Loader2 class="h-3.5 w-3.5 animate-spin" />{{ tUi("正在执行，结果将记录在下方历史中。可刷新查看最新状态。") }}</p>
        </div>
        <div class="cron-job-actions">
          <button class="btn-ghost" :disabled="!!job.pendingRun || pendingJobs.has(job.id) || runningId === job.id" :aria-label="tUi(&quot;编辑定时任务 {0}&quot;, [job.name])" @click="openEdit(job)"><Pencil class="h-3.5 w-3.5" />{{ tUi("编辑") }}</button>
          <button class="btn-secondary" :disabled="!!job.pendingRun || !!runningId || pendingJobs.has(job.id) || !!job.targetError" @click="runNow(job)"><Loader2 v-if="runningId === job.id" class="w-4 h-4 animate-spin" /><Play v-else class="w-4 h-4" />{{ runningId === job.id ? tUi("执行中") : tUi("立即执行") }}</button>
          <label class="toggle-label" :title="job.pendingRun ? tUi(&quot;本次执行确认后可更改计划&quot;) : job.enabled ? tUi(&quot;点击停用&quot;) : tUi(&quot;点击启用&quot;)"><input type="checkbox" :checked="job.enabled" :disabled="!!job.pendingRun || pendingJobs.has(job.id) || runningId === job.id || (!!job.targetError && !job.enabled)" :aria-label="job.enabled ? tUi(&quot;停用定时任务 {0}&quot;, [job.name]) : tUi(&quot;启用定时任务 {0}&quot;, [job.name])" @change="toggleEnabled(job, $event)" /></label>
          <button class="icon-btn" :disabled="!!job.pendingRun || pendingJobs.has(job.id) || runningId === job.id" :title='tUi("删除任务")' :aria-label="tUi(&quot;删除定时任务 {0}&quot;, [job.name])" @click="removeJob(job)"><Trash2 class="w-4 h-4 text-status-error" /></button>
        </div>
      </article>

    </div>
      <section v-if="jobs.length || history.length || route.query.job || historyError || historyLoading" class="cron-history section-panel" :aria-label='tUi("执行历史")' :aria-busy="historyLoading">
        <p v-if="route.query.job" class="mb-3 flex flex-wrap items-center gap-3 text-sm text-surface-300">{{ tUi("仅显示：{0}", [jobs.find(job => job.id === route.query.job)?.name || route.query.job]) }}<button class="btn-ghost" @click="clearHistoryFilter">{{ tUi("查看全部历史") }}</button></p>
        <div class="flex items-center justify-between"><h2 class="section-title">{{ tUi("执行历史") }}</h2><span class="text-muted text-xs">{{ tUi("最多保留 200 条") }}</span></div>
        <p v-if="historyError" class="alert-error mt-3" role="alert">{{ historyError }}<span v-if="history.length">{{ tUi("。保留上次已读取的历史。") }}</span> <button class="underline" :disabled="historyLoading" @click="loadHistory">{{ tUi("重试历史") }}</button></p>
        <p v-if="historyLoading" class="mt-3 text-muted" role="status">{{ tUi("正在更新执行历史…") }}</p>
        <HistoryControls v-model:page="page" v-model:sort-key="sortKey" v-model:descending="descending" :total="total" :page-size="pageSize" :options="sortOptions" :label='tUi("定时执行历史")' />
        <div v-if="filteredHistory.length" class="table-wrap"><table class="data-table"><thead><tr>
          <th v-for="option in sortOptions" :key="option.key" :aria-sort="ariaSort(option.key)"><button class="inline-flex items-center gap-1 py-1" @click="sortBy(option.key)">{{ tUi(option.label) }}<span v-if="sortKey === option.key" aria-hidden="true">{{ descending ? '↓' : '↑' }}</span></button></th><th>{{ tUi("说明") }}</th>
        </tr></thead><tbody><tr v-for="item in pagedRows" :key="item.id">
          <td :data-label='tUi("执行时间")' class="whitespace-nowrap">{{ formatTimestamp(item.at) }}</td><td :data-label='tUi("任务名称")'>{{ item.jobName }}<p class="text-xs text-muted">{{ item.hostName || (item.scope === 'all' ? tUi("全部节点") : tUi("历史记录未保存范围")) }}{{ item.projectName ? tUi(" · 仅 ") + item.projectName : '' }}</p></td><td :data-label='tUi("状态")'><StatusBadge :status="item.status === 'running' ? 'task' : item.status" /></td><td :data-label='tUi("耗时")'>{{ item.durationMs ?? '—' }} ms</td><td :data-label='tUi("说明")' class="cron-history-detail"><details v-if="item.error"><summary class="cursor-pointer text-status-error">{{ item.status === 'outcome_unknown' ? tUi("查看未确认原因") : tUi("查看错误") }}</summary><p class="whitespace-pre-wrap text-xs">{{ tUi(item.error) }}</p></details><details v-else-if="item.summary"><summary class="cursor-pointer text-surface-300">{{ tUi("查看执行结果") }}</summary><p class="whitespace-pre-wrap break-words text-xs">{{ item.summary }}</p></details><span v-else class="text-muted">—</span><details v-if="item.review" class="mt-1"><summary class="cursor-pointer text-surface-300">{{ tUi("已人工核对 · 查看说明") }}</summary><p class="whitespace-pre-wrap break-words text-xs">{{ tUi(item.review.note) }}</p><p class="mt-1 text-xs text-muted">{{ tUi("{0} · {1}。核对保留原始未知状态。", [formatTimestamp(item.review.at), item.review.actor]) }}</p></details><p v-if="item.observedError || item.observedSummary" class="mt-1 whitespace-pre-wrap break-words text-xs text-status-warn">{{ tUi("中断前观察：{0}", [item.observedError || item.observedSummary]) }}</p><p v-if="item.scheduledAt" class="mt-1 text-xs text-muted">{{ tUi("原计划：{0} · {1}", [formatTimestamp(item.scheduledAt), item.timezone]) }}</p><p v-if="Object.keys(item.timing || {}).length" class="mt-1 text-xs text-status-warn">{{ timingSummary(item.timing) }}</p><p v-for="warning in item.warnings || []" :key="warning.code" class="mt-1 break-words text-xs text-status-warn">{{ tUi(warning.message) }}</p></td>
        </tr></tbody></table></div>
        <EmptyState v-else-if="!historyLoading && !historyError" compact icon="History" :title='tUi("暂无执行记录")' :description='tUi("任务按计划或手动执行后，结果会出现在这里。")' :action-label='tUi("刷新记录")' @action="loadHistory" />
      </section>

    <BaseModal :show="!!editor" :close-disabled="saving" :title="editingId ? tUi(&quot;编辑定时任务&quot;) : tUi(&quot;新建定时任务&quot;)" size-class="max-w-[calc(100vw-2rem)] sm:max-w-lg flex max-h-[88vh] flex-col" body-class="min-h-0 flex-1 overflow-y-auto p-4 space-y-3" @close="closeEditor">
      <template #header-actions>
        <button v-if="!editingId" class="btn-secondary btn-sm" :title='tUi("让 Agent 根据当前表单创建任务")' @click="openCronAgent" :disabled="saving"><Bot class="h-3.5 w-3.5" />{{ tUi("让 Agent 创建") }}</button>
      </template>
      <fieldset v-if="editor" :disabled="saving" class="cron-editor">
        <p v-if="editorError" class="alert-error" role="alert">{{ editorError }}</p>
        <div class="cron-field"><label for="cron-name">{{ tUi("任务名称") }}</label><input id="cron-name" v-model="editor.name" class="input" :placeholder='tUi("例如：每日数据库备份")' maxlength="60" /></div>
        <div class="cron-field"><label for="cron-type">{{ tUi("任务类型") }}</label><select id="cron-type" :disabled="editor.scope === 'project'" v-model="editor.type" class="input"><option v-for="(info, key) in types" :key="key" :value="key">{{ tUi(info.label) }}</option></select></div>
        <p v-if="editor.scope !== 'project'" class="cron-type-note">{{ tUi(types[editor.type]?.description) || tUi("任务类型尚未加载，请返回后刷新重试。") }}</p>
        <p v-if="editor.scope === 'project'" class="scope-callout">{{ tUi("固定项目：{0} · {1}。修改名称或周期不会扩大范围；更换项目或服务器需重新创建计划。", [editor.hostName, editor.projectName || editor.projectId]) }}</p>
        <template v-else-if="isNodeJob(editor.type)">
          <div class="cron-field"><label for="cron-host">{{ tUi("固定执行节点") }}</label><select id="cron-host" v-model="editor.hostId" class="input" @change="confirmEditorTarget"><option disabled value="">{{ tUi("请选择节点") }}</option><option v-for="target in targets" :key="target.hostId" :value="target.hostId">{{ target.hostName }}</option></select></div>
          <p class="cron-type-note">{{ tUi("保存后固定此节点，不跟随工作节点切换。连接或服务器身份变化后需要重新确认。") }}<span v-if="editor.type.startsWith('prune-')">{{ tUi("清理覆盖此节点的未纳管资源，保留全部容器与数据卷。") }}</span></p>
          <p v-if="editorTargetChanged" class="text-xs text-status-warn" role="status">{{ tUi("目标尚未确认或配置已变化。") }}<button type="button" class="underline" :disabled="!selectedEditorTarget" @click="confirmEditorTarget">{{ tUi("重新确认所选节点") }}</button></p>
        </template>
        <p v-else class="scope-callout">{{ tUi("执行范围：全部已配置节点的纳管项目。工作节点切换不会缩小范围；各项目仍需通过运行时授权检查。") }}</p>
        <div class="cron-field"><label for="cron-schedule">{{ tUi("执行周期") }}</label><select id="cron-schedule" :value="manualCron ? 'custom' : editor.cron" class="input" @change="onCronTemplateChange"><option v-for="preset in scheduleOptions" :key="preset.value" :value="preset.value">{{ tUi(preset.label) }}</option><option value="custom">{{ tUi("自定义表达式…") }}</option></select></div>
        <div v-if="manualCron" class="cron-field"><label for="cron-expression">{{ tUi("Cron 表达式") }}</label><input id="cron-expression" v-model="editor.cron" class="input font-mono" :placeholder='tUi("分 时 日 月 周，如 0 3 * * *")' aria-describedby="cron-expression-help" /><span id="cron-expression-help" class="text-xs text-muted">{{ tUi("支持 *、范围、列表和步长；日期与星期条件需同时满足。") }}</span></div>
        <div class="cron-field"><label for="cron-timezone">{{ tUi("计划时区") }}</label><input id="cron-timezone" v-model="editor.timezone" class="input" placeholder="Asia/Shanghai" maxlength="100" /></div>
        <div class="grid grid-cols-2 gap-3">
          <div class="cron-field"><label for="cron-grace">{{ tUi("启动宽限（分钟）") }}</label><input id="cron-grace" v-model.number="editor.graceMinutes" type="number" min="0" max="1440" step="1" class="input" /></div>
          <div class="cron-field"><label for="cron-runtime">{{ tUi("运行时限（分钟）") }}</label><input id="cron-runtime" v-model.number="editor.maxRuntimeMinutes" type="number" min="1" max="10080" step="1" class="input" /></div>
        </div>
        <p class="text-xs text-muted">{{ tUi("超过宽限未启动或运行超时会告警。超时不会终止或重做任务；重启后未确认的执行仍需人工核对。") }}</p>
        <section class="cron-preview" :aria-label='tUi("执行时间预览")' :aria-busy="previewLoading">
          <div class="flex items-center gap-2 text-sm font-medium"><Clock3 class="h-4 w-4 text-emerald-300" />{{ tUi("接下来三次执行") }}</div>
          <p v-if="previewLoading" class="text-xs text-muted" role="status">{{ tUi("正在计算执行时间…") }}</p>
          <p v-else-if="previewError" class="text-xs text-status-error" role="status">{{ previewError }}<button v-if="editor.cron" class="ml-2 underline" @click="refreshPreview">{{ tUi("重试") }}</button></p>
          <template v-else-if="schedulePreview">
            <p class="text-xs text-muted">{{ tUi("按计划时区 {0} 执行，以下也按该时区显示。", [schedulePreview.timezone]) }}</p>
            <ol><li v-for="(time, index) in schedulePreview.nextRuns" :key="time"><span>{{ index + 1 }}</span><time :datetime="time">{{ formatScheduleTime(time) }}</time></li></ol>
          </template>
        </section>
        <p class="text-xs text-muted">{{ tUi("夏令时跳过不存在的时间，重复时间只执行一次。迟到计划合并执行一次，不逐次补跑。") }}</p>
        <label class="flex items-center gap-2 text-sm"><input v-model="editor.enabled" type="checkbox" />{{ editingId ? tUi("启用计划") : tUi("创建后启用计划") }}</label>
        <p v-if="!editor.enabled" class="text-xs text-muted">{{ tUi("先保存为停用状态，启用后才会按周期执行。") }}</p>
      </fieldset>
      <template #footer>
        <button class="btn-secondary" :disabled="saving" @click="closeEditor()">{{ tUi("取消") }}</button>
        <button class="btn-primary" :disabled="saving || previewLoading || !schedulePreview || !types[editor?.type] || (isNodeJob(editor?.type) && editorTargetChanged)" @click="saveEditor"><Loader2 v-if="saving" class="w-4 h-4 animate-spin" /><Save v-else class="w-4 h-4" />{{ editingId ? tUi("保存修改") : tUi("创建任务") }}</button>
      </template>
    </BaseModal>
    <BaseModal :show="!!reviewTarget" :close-disabled="reviewing" :title='tUi("核对执行结果")' size-class="max-w-[calc(100vw-2rem)] sm:max-w-lg flex max-h-[88vh] flex-col" body-class="min-h-0 flex-1 overflow-y-auto p-4 space-y-3" @close="closeReview">
      <template v-if="reviewTarget">
        <p class="text-sm text-surface-200">{{ reviewTarget.name }} · {{ tUi(jobScopeLabel(reviewTarget)) }}</p>
        <p class="text-xs text-muted break-words">{{ tUi("开始于 {0}", [formatTimestamp(reviewTarget.pendingRun.startedAt)]) }}<br />{{ tUi("运行记录：{0}", [reviewTarget.pendingRun.id]) }}</p>
        <p class="scope-callout">{{ tUi("请先检查实际目标和执行日志。保存核对说明仅解除本次阻塞，计划保持停用；不会再次执行，也不会把原始记录标为成功。") }}</p>
        <p v-if="reviewError" class="alert-error" role="alert">{{ reviewError }}</p>
        <fieldset :disabled="reviewing" class="space-y-3">
          <div class="cron-field"><label for="cron-review-note">{{ tUi("核对说明") }}</label><textarea id="cron-review-note" v-model="reviewNote" class="input min-h-28" maxlength="2000" :placeholder='tUi("记录检查了哪些目标、确认的实际结果和后续处理（至少 5 字）")' /></div>
          <label class="flex items-start gap-2 text-sm"><input v-model="reviewConfirmed" type="checkbox" class="mt-1" />{{ tUi("我已检查实际结果，理解保存后计划仍保持停用。") }}</label>
        </fieldset>
      </template>
      <template #footer><button class="btn-secondary" :disabled="reviewing" @click="closeReview">{{ tUi("取消") }}</button><button class="btn-primary" :disabled="reviewing || !reviewConfirmed || reviewNote.trim().length < 5" @click="confirmReview"><Loader2 v-if="reviewing" class="h-4 w-4 animate-spin" />{{ tUi("保存核对说明") }}</button></template>
    </BaseModal>
    <ConfirmDialog
      :show="!!removeTarget"
      :title='tUi("删除定时任务")'
      :message="tUi(&quot;确认删除定时任务「{0}」?删除后不会再按计划执行。&quot;, [removeTarget?.name || ''])"
      tone="danger"
      :confirm-text='tUi("删除任务")'
      :busy="removing"
      @confirm="confirmRemove"
      @cancel="removeTarget = null"
    ><p v-if="removeError" class="alert-error" role="alert">{{ removeError }}</p></ConfirmDialog>
  </div>
</template>

<script setup>
import { currentLocale as uiLocale } from '../i18n/index.js';

import { msg as tUi } from '../i18n/index.js';

import EmptyState from '../components/common/EmptyState.vue';
import SceneIllustration from '../components/common/SceneIllustration.vue';
import StatusBadge from '../components/common/StatusBadge.vue';
import { formatTimestamp, parseTimestamp } from '../lib/date-time.js';
import { usePagedRows } from '../composables/usePagedRows.js';
import HistoryControls from '../components/common/HistoryControls.vue';
import { useRoute, useRouter } from 'vue-router';
const route = useRoute();
const router = useRouter();
import { computed, nextTick, onActivated, onDeactivated, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { usePullRefresh } from '../composables/usePullRefresh.js';
import { ChevronDown, CircleCheck, Clock3, DatabaseBackup, Bot, Loader2, Pencil, Play, Plus, RefreshCw, Save, Sparkles, Trash2, X } from 'lucide-vue-next';
import { api } from '../api/client.js';
import { useToastStore } from '../stores/toast.js';
import { useAgentConsole } from '../composables/useAgentConsole.js';
import BaseModal from '../components/common/BaseModal.vue';
import ConfirmDialog from '../components/common/ConfirmDialog.vue';

const toast = useToastStore();
const { openAgent, updateAgentContext, resetAgentContext } = useAgentConsole();
const jobs = ref([]);
const types = ref({});
const serverTimezone = ref('UTC');
const targets = ref([]), currentTarget = ref(null);
function isNodeJob(type) { return ['prune-safe', 'prune-all', 'inspection'].includes(type); }
function jobScopeLabel(job) { return job.scope === 'project' ? `${job.target?.hostName || job.hostName} · 仅 ${job.target?.projectName || job.projectName || job.target?.projectId}` : isNodeJob(job.type) ? (job.target?.hostName || job.hostName || '待确认节点') : '全部节点的纳管项目'; }
const history = ref([]);
const jobsLoading = ref(false);
const historyLoading = ref(false);
const loading = computed(() => jobsLoading.value || historyLoading.value);
const runningId = ref('');
const pendingJobs = ref(new Set());
let loadId = 0;
let historyId = 0;
let disposed = false;
let viewActive = true;
let pollTimer;
const error = ref('');
const historyError = ref('');
const actionError = ref('');
const message = ref('');
const recordingWarnings = ref([]);
function showRecordingWarnings(result) {
  recordingWarnings.value = [...new Set((Array.isArray(result?.warnings) ? result.warnings : []).map(warning => typeof warning?.message === 'string' ? warning.message.slice(0, 500) : '').filter(Boolean))].slice(0, 5);
  return recordingWarnings.value.length > 0;
}
const reviewTarget = ref(null), reviewNote = ref(''), reviewConfirmed = ref(false), reviewError = ref(''), reviewing = ref(false);
function openReview(job) {
  if (job.pendingRun?.status !== 'outcome_unknown' || pendingJobs.value.has(job.id)) return;
  reviewTarget.value = job; reviewNote.value = ''; reviewConfirmed.value = false; reviewError.value = '';
}
function closeReview() { if (!reviewing.value) reviewTarget.value = null; }
async function confirmReview() {
  const job = reviewTarget.value;
  if (!job || reviewing.value || !reviewConfirmed.value || reviewNote.value.trim().length < 5) return;
  reviewing.value = true; pendingJobs.value.add(job.id); reviewError.value = ''; recordingWarnings.value = [];
  try {
    const updated = await api.reconcileCronJob(job.id, { runId: job.pendingRun.id, confirm: 'ACKNOWLEDGE_CRON_RUN', note: reviewNote.value.trim() });
    if (disposed) return;
    applyConfirmedJob(updated); reviewTarget.value = null;
    message.value = `「${job.name}」已核对，计划仍停用。`; actionError.value = '';
    showRecordingWarnings(updated); toast.success('已保存核对说明，计划仍停用');
    await load();
  } catch (e) { if (!disposed) reviewError.value = e.message || '核对说明保存失败，请保留内容后重试'; }
  finally { reviewing.value = false; pendingJobs.value.delete(job.id); }
}
const feedbackEl = ref(null);
const editor = ref(null);
const editingId = ref('');
const selectedEditorTarget = computed(() => targets.value.find(target => target.hostId === editor.value?.hostId));
const editorTargetChanged = computed(() => !selectedEditorTarget.value || selectedEditorTarget.value.connectionRevision !== editor.value?.connectionRevision);
function confirmEditorTarget() { if (editor.value && selectedEditorTarget.value) editor.value.connectionRevision = selectedEditorTarget.value.connectionRevision; }
const editorError = ref('');
const saving = ref(false);
const manualCron = ref(false);
const removeTarget = ref(null);
const removing = ref(false);
const removeError = ref('');
const enabledCount = computed(() => jobs.value.filter(job => job.enabled).length);
function timingMessage(state) {
  return ({ missed: '已超过启动宽限，计划尚未执行', overrun: '已超过运行时限，正在等待真实执行结果', clock_rollback: '检测到时钟回拨，等待时钟追上已记录时间', outcome_unknown: '执行结果未知，请核对原运行记录' })[state] || '';
}
function timingSummary(timing) {
  return [timing.lateStartAt ? tUi('曾迟到启动：{0}', [formatTimestamp(timing.lateStartAt)]) : '',
    timing.missedAt ? tUi('曾漏跑计划：{0}', [formatTimestamp(timing.missedAt)]) : '',
    timing.overrunAt ? tUi('曾超过运行时限：{0}', [formatTimestamp(timing.overrunAt)]) : ''].filter(Boolean).join(' · ');
}
const failedCount = computed(() => jobs.value.filter(job => job.lastStatus === 'failed').length);
const nextJob = computed(() => jobs.value.filter(job => job.enabled && parseTimestamp(job.nextRunAt))
  .sort((a, b) => parseTimestamp(a.nextRunAt) - parseTimestamp(b.nextRunAt))[0]);

const presets = [
  { name: '每天 03:00 自动备份数据库', description: '对所有数据库容器执行 Dump 并留存本地', icon: DatabaseBackup, type: 'db-backup', cron: '0 3 * * *' },
  { name: '每周日 04:00 清理 Docker 悬空镜像', description: '清理悬空镜像与默认可清理缓存，保留全部容器和数据卷', icon: Sparkles, type: 'prune-safe', cron: '0 4 * * 0' },
  { name: '每天 02:00 检查镜像更新', description: '全局检测纳管项目镜像是否有远程更新', icon: RefreshCw, type: 'images-check', cron: '0 2 * * *' },
];

const scheduleOptions = [
  { value: '0 3 * * *', label: '每天 03:00' },
  { value: '0 2 * * *', label: '每天 02:00' },
  { value: '0 4 * * 0', label: '每周日 04:00' },
  { value: '0 0 * * 0', label: '每周日 00:00' },
  { value: '0 * * * *', label: '每小时整点' },
  { value: '*/5 * * * *', label: '每 5 分钟' },
];
function onCronTemplateChange(event) {
  if (!editor.value) return;
  manualCron.value = event.target.value === 'custom';
  if (!manualCron.value) editor.value.cron = event.target.value;
}
const schedulePreview = ref(null);
const previewLoading = ref(false);
const previewError = ref('');
let previewTimer;
let previewId = 0;
function stopPreview() { clearTimeout(previewTimer); previewId++; previewLoading.value = false; }
async function refreshPreview() {
  clearTimeout(previewTimer);
  const cron = editor.value?.cron?.trim();
  if (!cron) return;
  const id = ++previewId;
  previewLoading.value = true;
  schedulePreview.value = null;
  previewError.value = '';
  try {
    const result = await api.previewCronSchedule(cron, editor.value.timezone);
    if (id === previewId && !disposed) schedulePreview.value = result;
  } catch (error) {
    if (id === previewId && !disposed) previewError.value = error.message;
  } finally { if (id === previewId) previewLoading.value = false; }
}
watch(() => [editor.value?.cron, editor.value?.timezone], ([cron]) => {
  stopPreview();
  schedulePreview.value = null;
  previewError.value = '';
  if (!editor.value) return;
  if (!cron?.trim()) { previewError.value = '请填写五段 Cron 表达式'; return; }
  previewLoading.value = true;
  previewTimer = setTimeout(refreshPreview, 250);
});
function formatScheduleTime(time) {
  return new Date(time).toLocaleString(uiLocale(), { timeZone: schedulePreview.value.timezone, month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}
const filteredHistory = computed(() => history.value.filter(item => !route.query.job || item.jobId === route.query.job));
function clearHistoryFilter() { const query = { ...route.query }; delete query.job; void router.replace({ query }); }

async function loadJobs() {
  if (disposed || !viewActive || document.hidden) return;
  const id = ++loadId;
  jobsLoading.value = true;
  error.value = '';
  try {
    const data = await api.listCronJobs(true);
    if (id !== loadId || disposed) return;
    jobs.value = data.jobs || [];
    types.value = data.types || {};
    serverTimezone.value = data.timezone || 'UTC';
    targets.value = data.targets || []; currentTarget.value = data.currentTarget || null;
  } catch (e) {
    if (id === loadId && !disposed) error.value = e.message;
  } finally {
    if (id === loadId) jobsLoading.value = false;
  }
}
async function loadHistory() {
  if (disposed || !viewActive || document.hidden) return;
  const id = ++historyId;
  historyLoading.value = true;
  historyError.value = '';
  try {
    const data = await api.getCronHistory(200);
    if (id === historyId && !disposed) history.value = data.history || [];
  } catch (e) {
    if (id === historyId && !disposed) historyError.value = e.message;
  } finally { if (id === historyId) historyLoading.value = false; }
}
async function load() { await Promise.all([loadJobs(), loadHistory()]); }
function applyConfirmedJob(job) {
  if (disposed || !job?.id) return;
  const index = jobs.value.findIndex(item => item.id === job.id);
  if (index < 0) jobs.value.push(job);
  else jobs.value[index] = { ...jobs.value[index], ...job };
}
function openCreate(preset) {
  editingId.value = '';
  manualCron.value = false;
  editor.value = preset
    ? { name: preset.name, type: preset.type, cron: preset.cron, enabled: true }
    : { name: '', type: 'db-backup', cron: '0 3 * * *', enabled: true };
  Object.assign(editor.value, { timezone: serverTimezone.value, graceMinutes: 5, maxRuntimeMinutes: 60 });
  editor.value.hostId = currentTarget.value?.hostId || ''; editor.value.connectionRevision = currentTarget.value?.connectionRevision || '';
  editorError.value = '';
}
function openEdit(job) {
  if (job.pendingRun || pendingJobs.value.has(job.id) || runningId.value === job.id) return;
  resetAgentContext();
  editingId.value = job.id;
  editor.value = { timezone: job.timezone || serverTimezone.value, graceMinutes: job.graceMinutes ?? 5, maxRuntimeMinutes: job.maxRuntimeMinutes ?? 60, name: job.name, type: job.type, cron: job.cron, enabled: job.enabled, hostId: job.target?.hostId || currentTarget.value?.hostId || '', connectionRevision: job.target?.connectionRevision || '',
    ...(job.scope === 'project' ? { scope: 'project', projectId: job.target?.projectId, projectName: job.target?.projectName, hostName: job.target?.hostName } : {}) };
  manualCron.value = !scheduleOptions.some(option => option.value === job.cron);
  editorError.value = '';
}
function openCronAgent() {
  updateAgentContext({ page: '定时任务', mode: 'cron-editor', summary: '正在新建定时任务，Agent 可读取当前表单并调用 cron.create 创建任务', state: JSON.stringify(editor.value || {}) });
  openAgent();
}
function handleAgentCreated(event) {
  const created = event.detail || {};
  toast.success(`Agent 已创建定时任务${created.name ? `「${created.name}」` : ''}`);
  resetAgentContext();
  if (!editingId.value) closeEditor(true);
  void load();
}
function closeEditor(force = false) { if (!saving.value || force) { resetAgentContext(); editor.value = null; editingId.value = ''; editorError.value = ''; stopPreview(); } }
async function saveEditor() {
  if (!editor.value || saving.value || !schedulePreview.value || previewLoading.value) return;
  saving.value = true;
  recordingWarnings.value = [];
  editorError.value = '';
  try {
    if (editor.value.cron === 'custom') editor.value.cron = '';
    if (!editor.value.name.trim()) throw new Error('请填写任务名称');
    if (!editor.value.cron.trim()) throw new Error('请填写 Cron 表达式(5 段)');
    if (!Number.isInteger(editor.value.graceMinutes) || editor.value.graceMinutes < 0 || editor.value.graceMinutes > 1440 || !Number.isInteger(editor.value.maxRuntimeMinutes) || editor.value.maxRuntimeMinutes < 1 || editor.value.maxRuntimeMinutes > 10080) throw new Error('请填写有效的宽限期与运行时限');
    const id = editingId.value, payload = { ...editor.value };
    delete payload.projectName; delete payload.hostName;
    if (isNodeJob(payload.type)) { if (editorTargetChanged.value) throw new Error('请重新确认执行节点'); }
    else if (payload.scope === 'project') { delete payload.hostId; delete payload.connectionRevision; delete payload.projectId; }
    else { delete payload.hostId; delete payload.connectionRevision; }
    const job = id ? await api.updateCronJob(id, payload) : await api.createCronJob(payload);
    if (disposed) return;
    applyConfirmedJob(job);
    message.value = `「${job?.name || editor.value.name}」${id ? '已保存修改' : '已创建'}。`;
    actionError.value = '';
    if (showRecordingWarnings(job)) toast.info('计划已保存，有附加提示');
    else toast.success(id ? '定时任务已更新' : '定时任务已创建');
    closeEditor(true);
    await load();
  } catch (e) {
    editorError.value = e.message;
  } finally {
    saving.value = false;
  }
}
async function runNow(job) {
  if (job.pendingRun || runningId.value || pendingJobs.value.has(job.id)) return;
  runningId.value = job.id;
  recordingWarnings.value = [];
  actionError.value = '';
  message.value = '';
  try {
    const result = await api.runCronJob(job.id);
    if (disposed) return;
      if (result.requiresReview && result.job) applyConfirmedJob(result.job);
    message.value = `「${job.name}」${result.summary || '执行成功'}。`;
    if (showRecordingWarnings(result)) toast.info('执行完成，有附加提示');
    else toast.success(result.summary || '执行成功');
  } catch (e) {
    if (!disposed) { actionError.value = `「${job.name}」执行失败：${e.message}`; toast.error(e); }
  } finally {
    if (!disposed) await load();
    runningId.value = '';
  }
}
async function toggleEnabled(job, event) {
  // Native checkboxes toggle before change fires; keep the confirmed value until the write succeeds.
  if (event?.target) event.target.checked = job.enabled;
  if (job.pendingRun || pendingJobs.value.has(job.id) || runningId.value === job.id) return;
  pendingJobs.value.add(job.id);
  recordingWarnings.value = [];
  try {
    const updated = await api.updateCronJob(job.id, { enabled: !job.enabled });
    if (disposed) return;
    applyConfirmedJob(updated);
    showRecordingWarnings(updated);
    message.value = `「${job.name}」${updated?.enabled ? '已启用' : '已停用'}。`;
    actionError.value = '';
    await load();
  } catch (e) {
    toast.error(e);
  } finally { pendingJobs.value.delete(job.id); }
}
async function removeJob(job) {
  if (job.pendingRun || removing.value || pendingJobs.value.has(job.id) || runningId.value === job.id) return;
  removeError.value = '';
  removeTarget.value = job;
}
async function confirmRemove() {
  const job = removeTarget.value;
  if (!job || job.pendingRun || removing.value || pendingJobs.value.has(job.id) || runningId.value === job.id) return;
  removing.value = true;
  pendingJobs.value.add(job.id);
  recordingWarnings.value = [];
  removeError.value = '';
  try {
    const result = await api.deleteCronJob(job.id);
    if (disposed) return;
    jobs.value = jobs.value.filter(item => item.id !== job.id);
    removeTarget.value = null;
    message.value = `「${job.name}」已删除，执行历史仍可回看。`;
    actionError.value = '';
    if (showRecordingWarnings(result)) toast.info('任务已删除，有附加提示');
    else toast.success('任务已删除');
    await nextTick();
    feedbackEl.value?.focus({ preventScroll: true });
    feedbackEl.value?.scrollIntoView?.({ block: 'nearest' });
    await load();
    // A refresh error inserts content above the feedback; reveal it again after that layout settles.
    // Only follow the feedback while it still owns focus, so a user who moved on is not pulled back.
    await nextTick();
    await new Promise(resolve => requestAnimationFrame(resolve));
    if (!disposed && document.activeElement === feedbackEl.value) feedbackEl.value?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  } catch (e) {
    removeError.value = e.message || '删除失败，请重试';
    toast.error(e);
  } finally { removing.value = false; pendingJobs.value.delete(job.id); }
}
watch(editor, (value) => {
  if (value && !editingId.value) updateAgentContext({ state: JSON.stringify(value) });
}, { deep: true });
usePullRefresh(load);
onMounted(() => {
  load();
  window.addEventListener('composeops:cron-agent-created', handleAgentCreated);
  window.addEventListener('composeops:host-changed', handleHostChanged);
});
function handleHostChanged() { void load(); }
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
function poll() { if (viewActive && !disposed && !document.hidden && !loading.value) void load(); }
function startPolling() { if (!pollTimer && viewActive && !document.hidden) pollTimer = setInterval(poll, 15000); }
function visibilityChanged() {
  stopPolling();
  if (!document.hidden) { poll(); startPolling(); }
  else { loadId++; historyId++; jobsLoading.value = false; historyLoading.value = false; }
}
onMounted(() => { startPolling(); document.addEventListener('visibilitychange', visibilityChanged); });
onActivated(() => { viewActive = true; poll(); startPolling(); if (editor.value) void refreshPreview(); });
onDeactivated(() => { viewActive = false; stopPolling(); stopPreview(); loadId++; historyId++; jobsLoading.value = false; historyLoading.value = false; });
onBeforeUnmount(() => { stopPolling(); document.removeEventListener('visibilitychange', visibilityChanged); });
onBeforeUnmount(() => { disposed = true; loadId++; historyId++; stopPreview(); window.removeEventListener('composeops:cron-agent-created', handleAgentCreated); window.removeEventListener('composeops:host-changed', handleHostChanged); });

const { rows: pagedRows, page, pageSize, total, sortKey, descending, sortBy, ariaSort } = usePagedRows(filteredHistory, { at: item => parseTimestamp(item.at)?.getTime() || 0, jobName: item => item.jobName, status: item => item.status, durationMs: item => Number(item.durationMs) || 0 }, 'at');
const sortOptions = [{ key: 'at', label: '执行时间' }, { key: 'jobName', label: '任务名称' }, { key: 'status', label: '状态' }, { key: 'durationMs', label: '耗时' }];
</script>

<style scoped>
@reference '../style.css';
.cron-overview { @apply grid items-center gap-5 rounded-2xl border border-surface-800 bg-surface-900 px-5 py-3; grid-template-columns: minmax(0,1fr) 130px auto; }
.cron-eyebrow { @apply mb-2 flex items-center gap-2 text-xs text-surface-400; }
.cron-overview h2 { @apply mb-2 text-lg font-semibold tracking-tight text-surface-100; overflow-wrap: anywhere; }
.cron-scene { width: 130px; }
.cron-summary { @apply grid grid-cols-2 gap-7 border-l border-surface-800 pl-6; }
.cron-summary dt { @apply text-xs text-surface-400; }
.cron-summary dd { @apply mt-2 text-2xl font-semibold tabular-nums; }
.cron-summary dd span { @apply text-sm font-normal text-surface-400; }
.cron-job { @apply flex flex-col gap-4 rounded-xl border border-surface-800 bg-surface-900/60 p-4 transition-colors; }
.cron-job:hover, .cron-job:focus-within { border-color: var(--color-surface-700); }
.cron-job.is-running { @apply border-emerald-400/30; }
.cron-job.is-paused { @apply bg-surface-950/30; }
.cron-job-title { @apply text-sm font-semibold text-surface-100; overflow-wrap: anywhere; }
.cron-enabled { @apply inline-flex items-center gap-1.5 text-xs text-surface-400; }
.cron-enabled > span { @apply h-1.5 w-1.5 rounded-full bg-surface-500; }
.cron-enabled.is-enabled { @apply text-emerald-300; }
.cron-enabled.is-enabled > span { @apply bg-emerald-300; }
.cron-timing { @apply mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-surface-400; }
.cron-timing > span { @apply inline-flex items-center gap-1.5; }
.cron-job-actions { @apply flex flex-wrap items-center justify-end gap-2; }
.cron-last-error { @apply mt-3 rounded-lg border border-rose-400/15 bg-rose-400/5 text-xs text-rose-300; }
.cron-last-error summary { @apply flex min-h-9 cursor-pointer items-center justify-between gap-2 px-3; list-style: none; }
.cron-last-error summary::-webkit-details-marker { display: none; }
.cron-last-error summary svg { transition: transform 160ms ease; }
.cron-last-error[open] summary svg { transform: rotate(180deg); }
.cron-last-error p { @apply border-t border-rose-400/10 px-3 py-2 leading-6; white-space: pre-wrap; overflow-wrap: anywhere; }
.cron-running { @apply mt-3 flex items-center gap-2 text-xs text-emerald-300; }
.cron-feedback { @apply flex items-center gap-2; }
.cron-feedback span { min-width: 0; overflow-wrap: anywhere; }
.cron-history-detail { max-width: 26rem; overflow-wrap: anywhere; }
.cron-history td { overflow-wrap: anywhere; }
.cron-empty { @apply mt-5 space-y-6 rounded-xl border border-surface-800 bg-surface-900/40 p-5 sm:p-6; }
.cron-intro { @apply flex items-center gap-4; }
.cron-intro-icon { @apply grid h-14 w-14 shrink-0 place-items-center rounded-2xl border border-emerald-400/20 bg-emerald-400/10 text-emerald-300; }
.cron-editor { @apply min-w-0 space-y-4 border-0 p-0; }
.cron-field { @apply grid gap-2 text-sm text-surface-300; }
.cron-editor .input { @apply w-full; min-height: 44px; }
.cron-type-note { @apply rounded-lg bg-surface-950/50 px-3 py-2 text-xs leading-6 text-surface-400; }
.cron-preview { @apply space-y-3 rounded-xl border border-emerald-400/20 bg-emerald-400/5 p-4; }
.cron-preview ol { @apply space-y-2; }
.cron-preview li { @apply flex items-center gap-3 text-sm text-surface-200; }
.cron-preview li > span { @apply grid h-5 w-5 place-items-center rounded-full bg-emerald-400/10 text-xs text-emerald-300; }
.cron-preview time { @apply tabular-nums; }
@media (min-width: 1100px) {
 .cron-job { flex-direction: row; align-items: center; }
 .cron-job-actions { flex-shrink: 0; }
}
@media (max-width: 639px) {
 .cron-overview { grid-template-columns: minmax(0,1fr); gap: 14px; padding: 16px; }
 .cron-overview h2 { font-size: 16px; }
 .cron-scene { display: none; }
 .cron-summary { border-left: 0; border-top: 1px solid var(--color-surface-800); padding: 12px 0 0; gap: 16px; }
 .cron-summary > div { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
 .cron-summary dd { margin: 0; font-size: 20px; }
 .cron-job { padding: 14px; }
 .cron-job-actions { border-top: 1px solid var(--color-surface-800); padding-top: 12px; }
 .cron-job-actions button, .cron-job-actions .toggle-label, .cron-last-error summary { min-height: 44px; }
 .cron-job-actions .toggle-label { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; }
 .cron-job-actions > button:first-child { margin-right: auto; }
 .cron-history { padding: 14px; }
 .cron-history .table-wrap { overflow: visible; border: 0; }
 .cron-history table, .cron-history tbody { display: block; width: 100%; }
 .cron-history thead { @apply sr-only; }
 .cron-history tbody { @apply space-y-3; }
 .cron-history tbody tr { @apply block rounded-xl border border-surface-800 bg-surface-950/30 p-3; }
 .cron-history td { display: grid; grid-template-columns: 64px minmax(0,1fr); align-items: start; gap: 12px; max-width: none; padding: 6px 0; border: 0; white-space: normal; }
 .cron-history td::before { content: attr(data-label); color: var(--color-surface-400); font-size: 12px; }
 .cron-history td > .status-badge { justify-self: start; }
 .cron-history-detail summary { min-height: 32px; }
}
@media (prefers-reduced-motion: reduce) { .cron-last-error summary svg, .cron-job { transition: none; } }
</style>

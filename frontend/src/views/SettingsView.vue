<template>
  <div class="page-shell page-shell-readable">
    <div class="page-header"><div><h1 class="page-title">设置</h1><p class="page-subtitle">个人偏好、通知、更新与维护</p></div></div>
    <label class="flex items-center gap-2 text-xs text-muted sm:hidden">设置分类<select class="input flex-1" aria-label="设置分类" :value="tab" @change="setTab($event.target.value)"><option v-for="item in tabs" :key="item.id" :value="item.id">{{ item.label }}</option></select></label>
    <div ref="tabNavigation" class="tabs-segment" aria-label="设置分类导航">
      <button v-for="item in tabs" :key="item.id" :class="{ active: tab === item.id }" :aria-pressed="tab === item.id" @click="setTab(item.id)"><component :is="item.icon" class="w-4 h-4" />{{ item.label }}</button>
    </div>
    <div v-if="unsavedSections.length" class="alert-warning flex flex-wrap items-center gap-2" role="status" aria-live="polite"><span>有未保存修改：</span><button v-for="section in unsavedSections" :key="section.label" class="underline underline-offset-2" @click="setTab(section.tab)">{{ section.label }}</button><span class="text-xs">站内切换会保留；刷新或关闭前请保存。</span></div>
    <p v-if="message" class="alert-success" role="status" aria-live="polite" aria-atomic="true">{{ message }}</p><p v-if="error" class="alert-error" role="alert" aria-live="assertive" aria-atomic="true">{{ error }}</p>

    <KeepAlive><AiChannelsPanel v-if="tab === 'ai' && loads.ai.ready" v-model:channels="ai.channels" @health-change="refreshChannelHealth" /></KeepAlive>

    <section v-if="tab === 'ai'" class="settings-section">
      <SettingsLoadState :state="loads.ai" name="ai" label="AI 设置" @retry="loadAi" />
      <fieldset class="min-w-0 space-y-4" :disabled="!loads.ai.ready || savingAi">
      <h2 class="section-title">通用 AI 设置</h2>
      <div class="ios-group">
        <div class="ios-row">
          <div class="ios-row-main">
            <div class="ios-row-title">故障时自动切换备用渠道</div>
            <div class="ios-row-desc">超时、限流或服务异常时按顺序尝试。已开始输出的回复会明确报错，已完成的操作不会重复执行。连续失败的渠道会暂时跳过，冷却后自动探测。</div>
          </div>
          <label class="toggle-label"><input v-model="ai.failoverEnabled" type="checkbox" aria-label="故障时自动切换备用渠道" /></label>
        </div>
        <div class="ios-row-stack">
          <label for="ai-system-prompt" class="text-xs font-medium text-surface-400">系统 Prompt</label>
          <textarea id="ai-system-prompt" v-model="ai.systemPrompt" rows="6" class="input block w-full"></textarea>
        </div>
        <div class="ios-row-stack">
          <h3 class="section-title">联网检索 Grounding</h3>
          <div class="ios-group">
            <div class="ios-row">
              <div class="ios-row-main">
                <div class="ios-row-title">检索后端</div>
                <div class="ios-row-desc">内置检索(GitHub + DuckDuckGo)无需任何配置;需要更强检索质量时可切换 Tavily / Brave / 自托管 SearXNG,失败自动回退内置。</div>
              </div>
              <select v-model="ai.searchProvider" class="input max-w-44" aria-label="检索后端">
                <option v-for="item in (ai.searchProviders || ['builtin'])" :key="item" :value="item">{{ searchProviderLabel(item) }}</option>
              </select>
            </div>
            <div v-if="ai.searchProvider === 'searxng'" class="ios-row-stack">
              <label class="text-xs font-medium text-surface-400">SearXNG Base URL</label>
              <input v-model="ai.searchBaseUrl" class="input" aria-label="SearXNG Base URL" placeholder="https://searx.example.com" />
            </div>
            <div v-else-if="ai.searchProvider !== 'builtin' && ai.searchProvider !== 'duckduckgo'" class="ios-row-stack">
              <label class="text-xs font-medium text-surface-400">检索 API Key</label>
              <input v-model="ai.searchApiKey" type="password" class="input" aria-label="检索 API Key" :placeholder="searchMasked ? '已配置,留空保持不变' : '在此输入 Key'" />
            </div>
          </div>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2"><button class="btn-primary self-start" @click="saveAi"><Save class="w-4 h-4" />{{ savingAi ? '保存中…' : '保存通用设置' }}</button><button v-if="aiDraft.dirty.value" class="btn-secondary" @click="aiDraft.revert">撤销修改</button><span class="text-xs text-muted" role="status">{{ aiDraft.dirty.value ? '有未保存修改' : '已保存' }}</span></div>
      </fieldset>
    </section>

    <TeamAccountsPanel v-if="tab === 'team'" />
    <section v-if="tab === 'agent-policy'" class="settings-section">
      <AgentPoliciesPanel />
      <AgentBudgetPanel />
    </section>

    <section v-if="tab === 'personal'" class="settings-section">
      <div class="ios-group"><div class="ios-row"><div class="flex-1"><strong>界面主题</strong><p class="text-sm text-surface-400">默认深色，也可跟随系统外观</p></div><ThemeSelect /></div></div>
      <h2 class="section-title">界面偏好</h2>
      <p v-if="preferencesLoading" class="text-muted" role="status">正在读取界面偏好…</p>
      <div v-if="preferencesError" class="alert-error flex items-center justify-between gap-3" role="alert"><span>{{ preferencesError }}</span><button class="btn-secondary" @click="loadPreferences">重试</button></div>
      <fieldset class="space-y-4" :disabled="!preferencesReady || savingPreferences">
      <div class="ios-group">
        <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">自动刷新间隔（秒）</div><div class="ios-row-desc">服务、监控等页面的轮询周期,最小 3 秒。</div></div><div class="ios-row-control"><input v-model.number="preferences.refreshInterval" type="number" min="3" max="300" class="input max-w-24 text-center" aria-label="自动刷新间隔（秒）" /></div></div>
        <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">日志默认行数</div><div class="ios-row-desc">打开日志页时默认拉取的行数,10–5000。</div></div><div class="ios-row-control"><input v-model.number="preferences.logTail" type="number" min="10" max="5000" class="input max-w-24 text-center" aria-label="日志默认行数" /></div></div>
      </div>
      <div class="flex flex-wrap items-center gap-2"><button class="btn-primary self-start" :disabled="!preferencesReady || savingPreferences" @click="savePreferences"><Save class="w-4 h-4" />{{ savingPreferences ? '保存中…' : '保存偏好' }}</button><button v-if="preferencesDraft.dirty.value" class="btn-secondary" @click="preferencesDraft.revert">撤销修改</button><span class="text-xs text-muted" role="status">{{ preferencesDraft.dirty.value ? '有未保存修改' : '已保存' }}</span></div>
      </fieldset>
      <h2 class="section-title">修改管理员密码</h2>
      <div class="ios-group">
        <div class="ios-row-stack"><label class="text-xs font-medium text-surface-400">当前密码</label><input v-model="password.currentPassword" type="password" class="input" aria-label="当前密码" autocomplete="current-password" /></div>
        <div class="ios-row-stack"><label class="text-xs font-medium text-surface-400">新密码</label><input v-model="password.nextPassword" type="password" class="input" aria-label="新密码" autocomplete="new-password" /></div>
      </div>
      <button class="btn-secondary self-start" :disabled="changingPassword" @click="changePassword"><KeyRound class="w-4 h-4" />{{ changingPassword ? '修改中…' : '修改密码' }}</button>
      <h2 class="section-title">数据迁移</h2>
      <div class="ios-group">
        <div class="ios-row">
          <div class="ios-row-main">
            <div class="ios-row-title">导出 / 导入配置</div>
            <div class="ios-row-desc">导出项目备注、偏好、AI 模型设置和最近操作记录。密码、API Key 与通知密钥不包含在导出文件中。</div>
          </div>
          <div class="ios-row-control"><a class="btn-secondary inline-flex" :href="api.exportUrl" download><Download class="w-4 h-4" />导出</a><label class="btn-secondary cursor-pointer"><Upload class="w-4 h-4" />导入<input type="file" accept="application/json" class="hidden" @change="importData" /></label></div>
        </div>
      </div>
    </section>

    <section v-if="tab === 'notifications'" class="settings-section">
      <SettingsLoadState :state="loads.notifications" name="notifications" label="通知设置" @retry="loadNotifications" />
      <fieldset class="min-w-0 space-y-4" :disabled="!loads.notifications.ready || savingNotifications || testingNotifications">
      <h2 class="section-title">异常通知</h2>
      <div class="ios-group">
        <div class="ios-row">
          <div class="ios-row-main"><div class="ios-row-title">启用异常通知</div><div class="ios-row-desc">触发时按下方渠道推送,并写入事件中心。</div></div>
          <label class="toggle-label"><input v-model="notifications.enabled" type="checkbox" aria-label="启用异常通知" /></label>
        </div>
        <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">轮询间隔（秒）</div><div class="ios-row-desc">容器状态巡检周期,最小 30 秒。</div></div><div class="ios-row-control"><input v-model.number="notifications.intervalSeconds" type="number" min="30" class="input max-w-24 text-center" aria-label="通知轮询间隔（秒）" /></div></div>
        <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">内存告警阈值（%）</div></div><div class="ios-row-control"><input v-model.number="notifications.memoryThreshold" type="number" min="1" max="100" class="input max-w-24 text-center" aria-label="内存告警阈值（%）" /></div></div>
        <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">Docker 空间告警（GB）</div></div><div class="ios-row-control"><input v-model.number="notifications.dockerStorageThresholdGb" type="number" min="1" class="input max-w-24 text-center" aria-label="Docker 空间告警阈值（GB）" /></div></div>
      </div>
      <h2 class="section-title">推送渠道</h2>
      <div v-for="channel in notifications.channels || []" :key="channel.type" class="ios-group mb-4">
        <div class="ios-row">
          <div class="ios-row-main"><div class="ios-row-title">{{ channelLabel(channel.type) }}</div></div>
          <label class="toggle-label"><input v-model="channel.enabled" type="checkbox" :aria-label="channelLabel(channel.type)" /></label>
        </div>
        <template v-if="channel.enabled">
          <div v-if="['bark','wecom','dingtalk','feishu','webhook'].includes(channel.type)" class="ios-row-stack"><label class="text-xs font-medium text-surface-400">通知地址</label><input v-model="channel.endpoint" class="input" :aria-label="`${channelLabel(channel.type)} 通知地址`" placeholder="https://..." /></div>
          <template v-if="channel.type === 'telegram'">
            <div class="ios-row-stack"><label class="text-xs font-medium text-surface-400">Bot Token</label><input v-model="channel.token" type="password" class="input" aria-label="Telegram Bot Token" autocomplete="off" placeholder="已配置时显示 configured" /></div>
            <div class="ios-row-stack"><label class="text-xs font-medium text-surface-400">Chat ID</label><input v-model="channel.chatId" class="input" aria-label="Telegram Chat ID" /></div>
          </template>
          <template v-if="channel.type === 'email'">
            <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">SMTP 主机</div></div><div class="ios-row-control"><input v-model="channel.smtpHost" class="input max-w-44" aria-label="邮件 SMTP 主机" /></div></div>
            <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">端口</div></div><div class="ios-row-control"><input v-model.number="channel.smtpPort" type="number" class="input max-w-24 text-center" aria-label="邮件 SMTP 端口" /></div></div>
            <div class="ios-row-stack"><label class="text-xs font-medium text-surface-400">用户名 / 密码</label><div class="grid gap-2 sm:grid-cols-2"><input v-model="channel.smtpUser" class="input" aria-label="邮件 SMTP 用户名" autocomplete="username" /><input v-model="channel.smtpPassword" type="password" class="input" aria-label="邮件 SMTP 密码" autocomplete="new-password" /></div></div>
            <div class="ios-row-stack"><label class="text-xs font-medium text-surface-400">发件人 / 收件人</label><div class="grid gap-2 sm:grid-cols-2"><input v-model="channel.emailFrom" class="input" aria-label="邮件发件人地址" /><input v-model="channel.emailTo" class="input" aria-label="邮件收件人地址" /></div></div>
            <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">TLS/SSL</div></div><label class="toggle-label"><input v-model="channel.smtpSecure" type="checkbox" aria-label="TLS/SSL" /></label></div>
          </template>
        </template>
      </div>
      <h2 class="section-title">触发事件</h2>
      <div class="ios-group">
        <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">容器崩溃退出</div></div><label class="toggle-label"><input v-model="alertEvents" type="checkbox" value="exit" aria-label="容器崩溃退出" /></label></div>
        <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">OOM 内存溢出</div></div><label class="toggle-label"><input v-model="alertEvents" type="checkbox" value="oom" aria-label="OOM 内存溢出" /></label></div>
        <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">容器不健康</div></div><label class="toggle-label"><input v-model="alertEvents" type="checkbox" value="unhealthy" aria-label="容器不健康" /></label></div>
      </div>
      <div class="flex flex-wrap items-center gap-2"><button class="btn-primary" :disabled="savingNotifications" @click="saveNotifications"><Save class="w-4 h-4" />{{ savingNotifications ? '保存中…' : '保存通知设置' }}</button><button class="btn-secondary" :disabled="testingNotifications || savingNotifications" @click="testNotifications"><Send class="w-4 h-4" />{{ testingNotifications ? '发送中…' : '发送测试' }}</button><button v-if="notificationsDraft.dirty.value" class="btn-secondary" @click="notificationsDraft.revert">撤销修改</button><span class="text-xs text-muted" role="status">{{ notificationsDraft.dirty.value ? '有未保存修改' : '已保存' }}</span></div>
      </fieldset>
      <div v-if="notificationTest" data-notification-test :class="notificationTest.complete ? 'alert-success' : 'alert-warning'" :role="notificationTest.complete ? 'status' : 'alert'" aria-live="polite">
        <p class="font-medium">测试回执：{{ notificationTest.confirmed }} / {{ notificationTest.rows.length }} 个渠道已确认</p>
        <ul class="mt-2 space-y-1 text-sm"><li v-for="row in notificationTest.rows" :key="row.type" class="break-words">{{ channelLabel(row.type) }}：{{ row.ok ? '已确认' : row.partial ? '部分接收' : row.unknown ? '结果未知' : '发送失败' }}<span v-if="row.error || row.note"> · {{ row.error || row.note }}</span></li></ul>
        <p v-if="!notificationTest.complete" class="mt-2 text-xs">先核对接收端和失败渠道；再次测试会重新发送给所有已启用渠道。</p>
      </div>
    </section>

    <section v-if="tab === 'maintenance'" class="settings-section">
      <h2 class="section-title">镜像更新</h2><ImageUpdatePanel />
      <SettingsLoadState :state="loads.updates" name="updates" label="更新策略" @retry="loadUpdates" />
      <fieldset class="min-w-0 space-y-3" :disabled="!loads.updates.ready || savingUpdates">
      <div class="ios-group">
        <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">定时检查镜像更新</div><div class="ios-row-desc">只查询远端镜像摘要并发送提醒，不会下载镜像或重建容器。</div></div><label class="toggle-label"><input v-model="updates.autoEnabled" type="checkbox" aria-label="定时检查镜像更新" /></label></div>
        <div class="ios-row"><div class="ios-row-main"><div class="ios-row-title">检查间隔（小时）</div></div><div class="ios-row-control"><input v-model.number="updates.intervalHours" type="number" min="1" max="720" class="input max-w-24 text-center" aria-label="镜像更新检查间隔（小时）" /></div></div>
      </div><div class="flex flex-wrap items-center gap-3"><button class="btn-primary" :disabled="savingUpdates" @click="saveUpdates"><Save class="w-4 h-4" />{{ savingUpdates ? '保存中…' : '保存更新策略' }}</button><button v-if="updatesDraft.dirty.value" class="btn-secondary" @click="updatesDraft.revert">撤销修改</button><span class="text-xs text-muted" role="status">{{ updatesDraft.dirty.value ? '有未保存修改' : '已保存' }}</span><span v-if="updates.lastCheck" class="text-muted">上次检查：{{ new Date(updates.lastCheck).toLocaleString() }}</span></div>
      </fieldset>
      <SettingsLoadState :state="loads.usage" name="usage" label="磁盘用量" @retry="loadUsage" />
      <div class="border-t border-surface-800 pt-4 space-y-3"><div class="flex items-center justify-between"><h2 class="section-title">Docker 空间</h2><div class="flex items-center gap-2"><button class="icon-btn" title="刷新用量" aria-label="刷新用量" @click="loadUsage"><RefreshCw class="w-4 h-4" /></button><button class="btn-primary" @click="storageModal = true"><HardDrive class="w-4 h-4" />查看与清理</button></div></div>
        <div class="card p-3">
          <div class="flex flex-wrap items-center justify-between gap-2 text-sm"><span class="text-surface-300">Docker 资源统计</span><span v-if="usage" class="text-muted">{{ formatBytes(usageTotal) }} · 潜在可回收 {{ formatBytes(usageReclaimable) }}</span></div>
          <div v-if="usage" class="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-surface-800" aria-hidden="true"><span v-for="part in usageParts" :key="part.key" class="h-full" :class="part.color" :style="{ width: `${part.percent}%` }"></span></div>
          <p class="mt-2 flex flex-wrap gap-3 text-[11px] text-surface-400"><span>镜像 {{ usage ? formatBytes(usage.images.total) : '—' }}</span><span>缓存 {{ usage ? formatBytes(usage.buildCache.total) : '—' }}</span><span>卷 {{ usage ? formatBytes(usage.volumes.total) : '—' }}</span><span>容器 {{ usage ? formatBytes(usage.containers.total) : '—' }} · {{ usage ? usage.containers.count : '—' }} 个</span></p>
        </div>
        <p class="text-sm text-surface-400">统计来自所选节点。资源可能共享底层数据，可回收量为估算；打开“查看与清理”可核对目标节点和删除范围。</p></div></section>

    <DataMaintenancePanel v-if="tab === 'maintenance'" />

    <section v-if="tab === 'mounts'" class="settings-section">
      <p v-if="projectGroups.error" class="alert-error" role="alert">分组读取失败：{{ projectGroups.error }}<button class="text-link ml-2" @click="projectGroups.load">重试</button></p>
      <SettingsLoadState :state="loads.mounts" name="mounts" label="项目权限" @retry="loadMountPlan()" />
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div><h2 class="section-title">Compose 项目纳管与分组</h2><p class="text-sm text-surface-400 mt-1">自动发现的项目默认没有操作权限，只有明确勾选并应用后才加入管理。</p></div>
        <button class="btn-secondary" :disabled="mountLoading" @click="loadMountPlan"><RefreshCw class="w-4 h-4" :class="{ 'animate-spin': mountLoading }" />重新扫描</button>
      </div>

      <div v-if="mountPlan" class="grid sm:grid-cols-4 gap-2">
        <MetricTile title="已发现" :value="String(mountPlan.summary?.total || 0)" sub="Compose 项目" />
        <MetricTile title="已纳管" :value="String(mountPlan.summary?.managed || 0)" sub="由你明确授权" />
        <MetricTile title="Compose 就绪" :value="String(mountPlan.summary?.operable || 0)" sub="可编辑、拉取和创建" />
        <MetricTile title="已选 Compose" :value="String(mountPlan.projects.filter((project) => project.managed && project.mountEnabled).length)" sub="按需精确挂载" />
      </div>

      <div v-if="mountPlan" class="space-y-2">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div><h3 class="section-title">选择管理范围</h3><p class="text-xs text-surface-400 mt-1">第一项授权容器控制、日志、终端和 AI 诊断；第二项允许按需挂载该 Compose 目录，启用配置编辑、拉取和创建缺失服务。</p></div>
          <button class="btn-primary" :disabled="mountLoading || !selectionDirty || !!projectGroups.error" @click="saveManagement"><ShieldCheck class="w-4 h-4" />应用选择</button>
        </div>
        <p v-if="selectionDirty" class="alert-warning">当前选择尚未应用；保存前不会改变项目权限或 Compose 目录范围。</p>
        <EmptyState v-if="!mountPlan.projects.length" icon="FolderCog" title="暂未发现 Compose 项目" description="重新扫描以发现新的 Docker Compose 项目" action-label="重新扫描" action-icon="RefreshCw" :action-disabled="mountLoading" @action="loadMountPlan" />
        <div v-for="project in mountPlan.projects" :key="project.id" class="card p-3 flex items-start gap-3" :class="{ 'ring-1 ring-status-warn/70': highlightedProjectId === project.id }">
          <div class="flex flex-col gap-2 pt-0.5">
            <label class="toggle-label text-xs whitespace-nowrap" title="允许控制该项目的现有容器"><input v-model="selectedProjectIds" type="checkbox" :value="project.id" class="accent-accent" />纳管</label>
            <label class="toggle-label text-xs whitespace-nowrap" :class="{ 'opacity-40 pointer-events-none': !selectedProjectIds.includes(project.id) }" title="选择后生成同路径目录挂载"><input v-model="selectedMountProjectIds" type="checkbox" :value="project.id" class="accent-accent" :disabled="!selectedProjectIds.includes(project.id)" />Compose</label>
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2"><span class="font-mono text-sm">{{ project.projectName }}</span><span class="count-badge">{{ projectAccessLabel(project) }}</span><span class="count-badge">{{ project.containerCount }} 个容器</span></div>
            <label class="block text-xs text-muted mt-3">项目分组<ProjectGroupPicker v-model="groupSelections[project.id]" class="mt-1" :disabled="mountLoading || !!projectGroups.error" :suggestion="['Uncategorized', 'Personal'].includes(project.owner) ? '' : project.owner" :label="`项目 ${project.projectName} 的分组`" /></label>
            <div class="text-muted font-mono break-all mt-1">{{ project.workingDir || 'Docker 标签未提供工作目录' }}</div>
          </div>
        </div>
      </div>

      <p v-if="mountPlan?.projects.some((project) => project.editable)" class="alert-success">已勾选的 Compose 项目会按需创建临时工作容器，只挂载对应目录；短时间内切换会复用，空闲约 90 秒后自动销毁，无需重建面板。</p>

      <div v-if="mountPlan?.unsupportedProjects.length" class="space-y-2">
        <h3 class="section-title">已纳管但无法自动规划</h3>
        <div v-for="project in mountPlan.unsupportedProjects" :key="project.id" class="alert-warning">
          <span class="font-mono">{{ project.projectName }}</span>：
          Docker Compose 标签缺少安全的项目绝对路径。请在独立项目目录中使用较新的 <code class="font-mono">docker compose up -d</code> 重新创建该项目。
        </div>
      </div>
    </section>

    <section v-if="tab === 'hosts'" class="settings-section">
      <SettingsLoadState :state="{ ready: !hostsStore.loading && !hostsStore.error, loading: hostsStore.loading, error: hostsStore.error }" name="hosts" label="Docker 节点" @retry="hostsStore.load(true)" />
      <div class="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
        <div><h2 class="section-title">Docker 节点纳管</h2><p class="text-sm text-surface-400 mt-1">添加远程 Docker 主机(Local/TCP/SSH),全局切换后所有项目、日志与指标跟随目标节点。</p></div>
        <button class="btn-primary shrink-0 whitespace-nowrap" @click="openHostEditor()"><Server class="w-4 h-4" />添加远程主机</button>
      </div>
      <div class="grid gap-3 sm:grid-cols-2">
        <div v-for="host in hostsStore.hosts" :key="host.id" class="card p-3 flex items-start gap-3" :class="{ 'ring-1 ring-status-ok/60': host.id === hostsStore.activeHostId }">
          <span class="mt-1.5 w-2.5 h-2.5 shrink-0 rounded-full" :class="host.status === 'online' ? 'bg-status-ok shadow-glow-emerald' : host.status === 'offline' ? 'bg-status-error' : 'bg-surface-600'"></span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2"><strong class="font-mono text-sm">{{ host.name }}</strong><span class="count-badge">{{ host.type.toUpperCase() }}</span><span v-if="host.id === hostsStore.activeHostId" class="count-badge text-status-ok">当前</span></div>
            <div class="mt-1 text-muted font-mono text-xs">{{ host.type === 'local' ? '本机 Docker Socket' : `${host.host}:${host.port}` }}<template v-if="host.latencyMs"> · {{ host.latencyMs }}ms</template><template v-if="host.version"> · v{{ host.version }}</template><template v-if="host.containerCount != null"> · {{ host.containerCount }} 容器</template></div>
            <p v-if="host.status === 'offline' && host.error" class="mt-2 break-words text-xs leading-5 text-status-error" role="alert" aria-live="assertive" aria-atomic="true">连接诊断：{{ host.error }}</p>
            <div class="mt-1 flex flex-wrap gap-1.5">
              <button class="btn-ghost" :disabled="hostsStore.pinging === host.id" @click="pingHost(host)"><Activity class="w-4 h-4" />{{ hostsStore.pinging === host.id ? '检测中' : '测试连接' }}</button>
              <button v-if="host.id !== hostsStore.activeHostId" class="btn-secondary" @click="activate(host)"><Zap class="w-4 h-4" />切换</button>
              <button v-if="!host.builtin" class="btn-ghost" @click="openHostEditor(host)"><Pencil class="w-4 h-4" />编辑</button>
              <button v-if="!host.builtin" class="btn-ghost text-status-error" @click="removeHost(host)"><Trash2 class="w-4 h-4" />删除</button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <BaseModal :show="!!hostEditor" :title="hostEditor?.id ? '编辑远程主机' : '添加远程主机'" size-class="max-w-[calc(100vw-2rem)] sm:max-w-2xl flex max-h-[90vh] flex-col" body-class="min-h-0 flex-1 overflow-y-auto p-4 space-y-3" @close="hostEditor = null">
      <template v-if="hostEditor">
        <div class="form-grid">
          <label class="md:col-span-2">节点名称<input v-model="hostEditor.name" class="input" required maxlength="80" autocomplete="off" aria-label="例如 K8s Worker / 生产机" placeholder="例如 K8s Worker / 生产机" /></label>
          <label>连接方式<select v-model="hostEditor.type" class="input"><option value="tcp">TCP (Docker API)</option><option value="ssh">SSH</option></select></label>
          <label>端口<input v-model.number="hostEditor.port" type="number" min="1" max="65535" step="1" inputmode="numeric" class="input" :placeholder="hostEditor.type === 'ssh' ? '22' : '2375'" /></label>
          <label>主机地址<input v-model="hostEditor.host" class="input" required autocomplete="off" spellcheck="false" placeholder="192.168.1.10" /></label>
          <label>用户名<input v-model="hostEditor.username" class="input" placeholder="root" /></label>
        </div>
        <template v-if="hostEditor.type === 'ssh'">
          <div class="form-grid">
            <label class="md:col-span-2">SSH 密码 / 私钥口令<input v-model="hostEditor.password" type="password" class="input" :placeholder="hostEditor.hasPassword ? '已配置,留空保持不变' : '…'" /><span class="mt-1 block text-xs text-surface-500">未使用私钥时作为 SSH 登录密码；配置私钥时作为解锁口令。</span></label>
            <label class="md:col-span-2">私钥(可选)<textarea v-model="hostEditor.privateKey" rows="4" class="input font-mono" :placeholder="hostEditor.hasPrivateKey ? '已配置,留空保持不变' : '-----BEGIN OPENSSH PRIVATE KEY-----…'"></textarea><span class="mt-1 block text-xs text-surface-500">请粘贴完整 OpenSSH / PEM 私钥内容，不要填写本机文件路径或公钥。</span></label>
            <label class="md:col-span-2">SSH 主机密钥指纹（推荐）<input v-model="hostEditor.hostFingerprint" maxlength="128" class="input font-mono" spellcheck="false" aria-label="SHA256:… 或 64 位 SHA-256 十六进制" placeholder="SHA256:… 或 64 位 SHA-256 十六进制" /></label>
          </div>
          <p class="text-xs text-status-warn/90">请通过可信渠道核对服务器指纹。配置后会校验 SSH 主机身份并拒绝不匹配的主机；留空仅为兼容旧节点，不启用主机指纹锁定。</p>
        </template>
        <template v-else>
          <details class="text-sm"><summary class="cursor-pointer text-surface-300">TLS 客户端证书(可选)</summary>
            <div class="form-grid mt-2">
              <label class="md:col-span-2">CA 证书<textarea v-model="hostEditor.tls.ca" rows="3" class="input font-mono" :placeholder="hostEditor.tls.ca ? '已配置,留空保持不变' : '-----BEGIN CERTIFICATE-----…'"></textarea></label>
              <label class="md:col-span-2">客户端证书<textarea v-model="hostEditor.tls.cert" rows="3" class="input font-mono" placeholder="-----BEGIN CERTIFICATE-----…"></textarea></label>
              <label class="md:col-span-2">客户端私钥<textarea v-model="hostEditor.tls.key" rows="3" class="input font-mono" placeholder="-----BEGIN PRIVATE KEY-----…"></textarea></label>
            </div>
          </details>
        </template>
        <p v-if="hostEditor.pingResult" class="text-sm" :role="hostEditor.pingResult.ok ? 'status' : 'alert'" :aria-live="hostEditor.pingResult.ok ? 'polite' : 'assertive'" aria-atomic="true" :class="hostEditor.pingResult.ok ? 'text-status-ok' : 'text-status-error'">{{ hostEditor.pingResult.ok ? `连接成功 · ${hostEditor.pingResult.latencyMs}ms · v${hostEditor.pingResult.version} · ${hostEditor.pingResult.containerCount} 容器` : `连接失败:${hostEditor.pingResult.message}` }}</p>
      </template>
      <template #footer>
        <button class="btn-secondary" :disabled="hostEditor?.pinging" @click="testHostConnection"><Activity class="w-4 h-4" />{{ hostEditor?.pinging ? '检测中…' : '测试连接' }}</button>
        <button class="btn-primary" :disabled="savingHost" @click="saveHost"><Save class="w-4 h-4" />{{ savingHost ? '保存中…' : '保存节点' }}</button>
      </template>
    </BaseModal>
    <StoragePruneModal v-if="storageModal" @close="storageModal = false" @reclaimed="loadUsage" />
    <ConfirmDialog :show="!!removeHostTarget" title="删除 Docker 节点" :message="`确认删除节点 ${removeHostTarget?.name || ''}?删除后不会影响远程主机本身。`" tone="danger" confirm-text="删除节点" @confirm="confirmRemoveHost" @cancel="removeHostTarget = null" />
    <ConfirmDialog :show="managementConfirm" title="取消项目纳管" :message="`将取消 ${removedProjectCount} 个项目的管理权限,相关控制与编辑入口会立即关闭。确认继续?`" tone="warning" confirm-text="确认应用" @confirm="confirmSaveManagement" @cancel="managementConfirm = false" />
    <section v-if="tab === 'mcp'" class="settings-section space-y-4">
      <SettingsLoadState :state="loads.mcp" name="mcp" label="MCP 配置" @retry="loadMcp" />
      <fieldset class="min-w-0 space-y-4" :disabled="!loads.mcp.ready || savingMcp || resettingMcpToken">
      <div class="flex items-center justify-between gap-3">
        <div class="min-w-0 flex-1"><h2 class="section-title">MCP 服务</h2><p class="mt-1 text-sm text-surface-400">把面板的运维工具通过 MCP 协议暴露给 Claude Desktop、Cursor 等客户端</p></div>
        <label class="toggle-label shrink-0 whitespace-nowrap"><input v-model="mcp.enabled" type="checkbox" aria-label="启用 MCP 服务" :disabled="savingMcp" @change="saveMcp" />启用</label>
      </div>
      <template v-if="mcp.enabled">
        <div class="form-grid">
          <label>暴露范围
            <select v-model="mcp.mode" aria-label="MCP 工具模式" class="input" :disabled="savingMcp" @change="saveMcp">
              <option value="readonly">只读工具(推荐)</option>
              <option value="all">允许写操作（不含最高风险操作）</option>
            </select>
          </label>
          <label>当前可调用工具数
            <input class="input" :value="`${mcp.toolsExported} 个`" disabled />
          </label>
        </div>
        <p class="text-xs leading-relaxed text-surface-400">只读模式仅开放查询与预览。创建备份、修改告警、保存记忆和恢复演练需要选择「允许写操作」。</p>
        <div class="space-y-2 rounded-xl border border-surface-800 bg-surface-950/40 p-3 text-xs">
          <div class="space-y-1.5">
            <p class="text-surface-300">Streamable HTTP(现行标准,推荐):<code class="font-mono text-status-info">POST {{ mcp.httpUrl }}</code><span class="ml-2 text-surface-400">Codex CLI / Gemini CLI / 新版 harness</span></p>
            <p class="text-surface-300">SSE(经典传输):<code class="font-mono text-status-info">{{ mcp.sseUrl }}</code><span class="ml-2 text-surface-400">Claude Desktop / Cursor</span></p>
            <p class="text-surface-300">stdio 桥(仅 stdio 的客户端):<code class="font-mono text-status-info">node mcp/stdio-bridge.mjs</code><span class="ml-2 text-surface-400">环境变量 COMPOSEOPS_URL / COMPOSEOPS_TOKEN</span></p>
          </div>
          <p class="text-surface-400">认证:Authorization: Bearer &lt;token&gt;(HTTP 端点也可 ?token=)· 会话数:{{ mcp.sessionCount }} · 协议:{{ mcp.protocolVersion || '2026-07-28' }} · critical 级工具(清理/部署)任何模式下都不经 MCP 暴露。</p>
          <p class="text-surface-400">高危工具(重建容器、改 Compose、回滚等)在 MCP 通道必须由调用方显式传 <code class="font-mono text-surface-400">confirm: true</code> 才会执行——这条通道没有确认弹窗,用显式开关代替。</p>
          <div class="flex flex-wrap items-center gap-2">
            <button class="btn-secondary btn-sm" @click="copyMcpConfig">复制客户端配置</button>
            <button class="btn-secondary btn-sm" :disabled="resettingMcpToken" @click="regenerateMcpToken"><RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': resettingMcpToken }" />{{ resettingMcpToken ? '重置中…' : '重置 Token' }}</button>
            <button class="btn-secondary btn-sm" @click="showMcpToken">复制 Token</button>
          </div>
        </div>
      </template>
      <p v-else class="text-sm text-surface-400">启用后,外部 MCP 客户端可以用独立 Token 安全调用面板工具(默认只读:状态查询、日志、巡检等)。</p>
      </fieldset>
    </section>
    <section v-if="tab === 'about'" class="settings-section">
      <SettingsLoadState :state="loads.capabilities" name="capabilities" label="系统信息" @retry="loadCapabilities" />
      <h2 class="section-title">ComposeOps <span class="count-badge">v{{ capabilities.version || '?' }}</span></h2>
      <p class="text-sm text-surface-400">单用户 Docker Compose 运维台。默认建议仅监听本机或通过 Tailscale 访问。</p>
      <div v-if="loads.capabilities.ready" class="text-sm space-y-1"><p>Web Shell：{{ capabilities.shellEnabled ? '已启用' : '未启用' }}</p><p>环境指标范围：{{ capabilities.hostMetricsScope === 'host' ? '宿主机' : 'ComposeOps 容器' }}</p></div>
      <div class="mt-4 flex flex-wrap items-center gap-2 border-t border-surface-800 pt-4">
        <a class="btn-secondary inline-flex" href="https://github.com/StanlySGY" target="_blank" rel="noopener noreferrer"><Github class="w-4 h-4" />作者 @StanlySGY</a>
        <a class="btn-secondary inline-flex" href="https://github.com/StanlySGY/ComposeOps" target="_blank" rel="noopener noreferrer"><Github class="w-4 h-4" />项目仓库</a>
        <a class="btn-primary inline-flex" href="https://github.com/StanlySGY/ComposeOps/stargazers" target="_blank" rel="noopener noreferrer" title="去 GitHub 给项目点个 Star"><Star class="w-4 h-4" />觉得有用就点个 Star</a>
      </div>
      <p class="mt-2 text-xs text-surface-400">遇到问题或有功能建议,欢迎到仓库提 Issue;如果 ComposeOps 帮到了你,一个 Star 就是最好的鼓励。</p>
    </section>
  </div>
</template>

<script setup>
import AgentBudgetPanel from '../components/settings/AgentBudgetPanel.vue';
import TeamAccountsPanel from '../components/settings/TeamAccountsPanel.vue';
import ProjectGroupPicker from '../components/services/ProjectGroupPicker.vue';
import { useProjectGroupsStore } from '../stores/project-groups.js';
import { useFormDraft, useUnsavedChanges } from '../composables/useFormDraft.js';
import { useSelectedTabReveal } from '../composables/useSelectedTabReveal.js';
import ThemeSelect from '../components/common/ThemeSelect.vue';
import ImageUpdatePanel from '../components/services/ImageUpdatePanel.vue';
import DataMaintenancePanel from '../components/settings/DataMaintenancePanel.vue';
import { computed, markRaw, onMounted, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { usePullRefresh } from '../composables/usePullRefresh.js';
import { useRoute, useRouter } from 'vue-router';
import { Activity, Bell, Bot, Download, FolderCog, Github, HardDrive, Info, KeyRound, Pencil, Plug, RefreshCw, Save, Send, Server, ShieldCheck, SlidersHorizontal, Star, Trash2, Upload, Wrench, Zap } from 'lucide-vue-next';
import { api } from '../api/client.js'; import { useAiStore } from '../stores/ai.js'; import { useHostsStore } from '../stores/hosts.js'; import MetricTile from '../components/common/MetricTile.vue';
import EmptyState from '../components/common/EmptyState.vue';
import StoragePruneModal from '../components/settings/StoragePruneModal.vue';
import ConfirmDialog from '../components/common/ConfirmDialog.vue';
import BaseModal from '../components/common/BaseModal.vue';
import AiChannelsPanel from '../components/settings/AiChannelsPanel.vue';
import AgentPoliciesPanel from '../components/settings/AgentPoliciesPanel.vue';
import SettingsLoadState from '../components/settings/SettingsLoadState.vue';
const tabs = [{ id: 'team', label: '成员与权限', icon: markRaw(ShieldCheck) }, { id: 'ai', label: 'AI', icon: markRaw(Bot) }, { id: 'agent-policy', label: 'Agent 策略', icon: markRaw(ShieldCheck) }, { id: 'personal', label: '偏好', icon: markRaw(SlidersHorizontal) }, { id: 'notifications', label: '通知', icon: markRaw(Bell) }, { id: 'maintenance', label: '维护', icon: markRaw(Wrench) }, { id: 'mounts', label: '项目纳管', icon: markRaw(FolderCog) }, { id: 'hosts', label: 'Docker 节点', icon: markRaw(Server) }, { id: 'mcp', label: 'MCP', icon: markRaw(Plug) }, { id: 'about', label: '关于', icon: markRaw(Info) }];
const route = useRoute();
const router = useRouter();
const initialTab = tabs.some((item) => item.id === route.query.tab) ? route.query.tab : 'ai';
const tab = ref(initialTab); const message = ref(''); const error = ref(''); const aiStore = useAiStore(); const hostsStore = useHostsStore(); const ai = ref({ channels: [], failoverEnabled: true }); const searchMasked = ref(false); const savingAi = ref(false); const preferences = ref({ refreshInterval: 5, logTail: 200 }); const password = ref({ currentPassword: '', nextPassword: '' }); const notifications = ref({}); const updates = ref({ autoEnabled: false, intervalHours: 24 }); const usage = ref(null); const capabilities = ref({}); const storageModal = ref(false); const alertEvents = ref(['exit', 'oom', 'unhealthy']);
const tabNavigation = ref(null);
useSelectedTabReveal(tabNavigation, tab);
const generalAiValues = () => ({ failoverEnabled: ai.value.failoverEnabled, systemPrompt: ai.value.systemPrompt, searchProvider: ai.value.searchProvider, searchApiKey: ai.value.searchApiKey, searchBaseUrl: ai.value.searchBaseUrl });
const aiDraft = useFormDraft(generalAiValues, values => { Object.assign(ai.value, values); });
const preferencesDraft = useFormDraft(() => preferences.value, values => { preferences.value = values; });
const notificationsDraft = useFormDraft(() => ({ config: notifications.value, events: alertEvents.value }), values => { notifications.value = values.config; alertEvents.value = values.events; });
const updatesDraft = useFormDraft(() => ({ autoEnabled: updates.value.autoEnabled, intervalHours: updates.value.intervalHours }), values => { Object.assign(updates.value, values); });
const mountPlan = ref(null); const mountLoading = ref(false); const highlightedProjectId = computed(() => String(route.query.projectId || ''));
const hostEditor = ref(null); const savingHost = ref(false); const savingPreferences = ref(false); const changingPassword = ref(false); const savingNotifications = ref(false); const testingNotifications = ref(false); const savingUpdates = ref(false);
const loads = reactive(Object.fromEntries(['ai', 'notifications', 'updates', 'mounts', 'usage', 'capabilities', 'mcp'].map(key => [key, { loading: false, ready: false, error: '' }])));
const notificationTest = ref(null);
watch(notifications, () => { notificationTest.value = null; }, { deep: true });
let disposed = false;
onBeforeUnmount(() => { disposed = true; });
async function loadSection(key, read, apply) {
  const state = loads[key];
  if (state.loading) return;
  state.loading = true;
  state.error = '';
  try {
    const result = await read();
    if (disposed) return;
    apply(result);
    state.ready = true;
  } catch (cause) {
    if (!disposed) state.error = cause.message || '请求失败，请重试';
  } finally { if (!disposed) state.loading = false; }
}
const preferencesLoading = ref(true);
const preferencesReady = ref(false);
const preferencesError = ref('');
const removeHostTarget = ref(null);
const managementConfirm = ref(false);
const removedProjectCount = computed(() => savedManagedProjectIds.value.filter((id) => !selectedProjectIds.value.includes(id)).length);
const usageTotal = computed(() => Number(usage.value?.total) || 0);
const usageReclaimable = computed(() => Number(usage.value?.reclaimable) || 0);
const usageParts = computed(() => [['images', 'bg-blue-500'], ['buildCache', 'bg-emerald-500'], ['volumes', 'bg-violet-500'], ['containers', 'bg-amber-500']].map(([key, color]) => ({ key, color, percent: usageTotal.value > 0 ? Math.max(0, usage.value?.[key]?.total || 0) / usageTotal.value * 100 : 0 })));
const projectGroups = useProjectGroupsStore();
const groupSelections = ref({}), savedGroupSelections = ref({});
let managementHostId = '';
const groupsDirty = computed(() => JSON.stringify(groupSelections.value) !== JSON.stringify(savedGroupSelections.value));
const selectedProjectIds = ref([]); const savedManagedProjectIds = ref([]);
const selectedMountProjectIds = ref([]); const savedMountProjectIds = ref([]);
const managementDirty = computed(() => {
  const selected = [...selectedProjectIds.value].sort(); const saved = [...savedManagedProjectIds.value].sort();
  return selected.length !== saved.length || selected.some((id, index) => id !== saved[index]);
});
const mountsDirty = computed(() => {
  const selected = [...selectedMountProjectIds.value].sort(); const saved = [...savedMountProjectIds.value].sort();
  return selected.length !== saved.length || selected.some((id, index) => id !== saved[index]);
});
const selectionDirty = computed(() => managementDirty.value || mountsDirty.value || groupsDirty.value);
const unsavedSections = computed(() => [
  { tab: 'ai', label: '通用 AI', dirty: aiDraft.dirty.value },
  { tab: 'ai', label: 'AI 渠道', dirty: ai.value.channels.some(channel => channel.dirty || channel.saved === false) },
  { tab: 'personal', label: '界面偏好', dirty: preferencesDraft.dirty.value },
  { tab: 'personal', label: '密码', dirty: !!(password.value.currentPassword || password.value.nextPassword) },
  { tab: 'notifications', label: '通知', dirty: notificationsDraft.dirty.value },
  { tab: 'maintenance', label: '更新策略', dirty: updatesDraft.dirty.value },
  { tab: 'mounts', label: '项目纳管', dirty: selectionDirty.value },
].filter(section => section.dirty));
useUnsavedChanges(computed(() => unsavedSections.value.length > 0));
function ok(text) { message.value = text; error.value = ''; } function fail(e) { error.value = e.message; message.value = ''; }
function applyAiConfig(cfg) {
  ai.value = { channels: (cfg.channels || []).map((item) => ({ ...item, apiKey: '', saved: true, dirty: false })),
    failoverEnabled: cfg.failoverEnabled !== false, systemPrompt: cfg.systemPrompt,
    searchProvider: cfg.searchProvider || 'builtin', searchProviders: cfg.searchProviders, searchApiKey: '', searchBaseUrl: cfg.searchBaseUrl || '' };
  searchMasked.value = !!cfg.searchApiKey;
  aiDraft.accept();
}
async function refreshChannelHealth() {
  try {
    const cfg = await api.getAiConfig();
    ai.value.channels = ai.value.channels.map((channel) => ({ ...channel, health: cfg.channels?.find((item) => item.id === channel.id)?.health }));
  } catch (e) { fail(e); }
}

function openHostEditor(host) {
  hostEditor.value = host ? {
    id: host.id,
    name: host.name,
    type: host.type === 'ssh' ? 'ssh' : 'tcp',
    host: host.host || '',
    port: host.port || (host.type === 'ssh' ? 22 : 2375),
    username: host.username || 'root',
    hostFingerprint: host.hostFingerprint || '',
    password: host.hasPassword ? '' : '',
    privateKey: host.hasPrivateKey ? '' : '',
    hasPassword: host.hasPassword,
    hasPrivateKey: host.hasPrivateKey,
    tls: { ca: '', cert: '', key: '' },
    pingResult: null,
    pinging: false,
  } : { id: '', name: '', type: 'tcp', host: '', port: 2375, username: 'root', hostFingerprint: '', password: '', privateKey: '', hasPassword: false, hasPrivateKey: false, tls: { ca: '', cert: '', key: '' }, pingResult: null, pinging: false };
}
async function testHostConnection() {
  const editor = hostEditor.value;
  if (!editor) return;
  editor.pinging = true;
  editor.pingResult = null;
  try {
    const payload = editorToPayload(editor);
    const result = await api.pingHost('_probe', payload);
    editor.pingResult = { ok: result.ok, latencyMs: result.latencyMs, version: result.version, message: result.message };
  } catch (e) {
    editor.pingResult = { ok: false, message: e.message };
  } finally {
    editor.pinging = false;
  }
}
function editorToPayload(editor) {
  const payload = {
    id: editor.id || undefined,
    name: editor.name,
    type: editor.type,
    host: editor.host,
    port: editor.port,
    username: editor.username,
  };
  if (editor.type === 'tcp' && (editor.tls?.ca || editor.tls?.cert || editor.tls?.key)) {
    payload.tls = { ca: editor.tls.ca, cert: editor.tls.cert, key: editor.tls.key };
  }
  if (editor.type === 'ssh') {
    payload.hostFingerprint = editor.hostFingerprint || '';
    if (editor.password) payload.password = editor.password;
    if (editor.privateKey) payload.privateKey = editor.privateKey;
  }
  return payload;
}
async function saveHost() {
  const editor = hostEditor.value;
  if (!editor || savingHost.value) return;
  try {
    if (!editor.name.trim()) throw new Error('节点名称不能为空');
    if (editor.type !== 'local' && !editor.host.trim()) throw new Error('请填写主机地址');
    if (editor.type !== 'local' && (!Number.isInteger(Number(editor.port)) || Number(editor.port) < 1 || Number(editor.port) > 65535)) {
      throw new Error('端口必须是 1–65535 之间的整数');
    }
    savingHost.value = true;
    await hostsStore.addOrUpdate(editorToPayload(editor));
    hostEditor.value = null;
    ok('Docker 节点已保存');
  } catch (e) { fail(e); }
  finally { savingHost.value = false; }
}
async function pingHost(host) {
  try {
    const result = await hostsStore.ping(host.id);
    if (!result?.ok) { fail(new Error(result?.message || `节点 ${host.name} 暂不可达`)); return; }
    ok(`节点 ${host.name} 连接正常`);
  } catch (e) { fail(e); }
}
async function activate(host) {
  try {
    await hostsStore.switchHost(host.id);
    ok(`已切换到节点 ${host.name},项目列表将自动刷新`);
  } catch (e) { fail(e); }
}
async function removeHost(host) {
  removeHostTarget.value = host;
}
async function confirmRemoveHost() {
  const host = removeHostTarget.value;
  removeHostTarget.value = null;
  if (!host) return;
  try {
    await hostsStore.remove(host.id);
    ok('节点已删除');
  } catch (e) { fail(e); }
}

async function loadPreferences() {
  if (savingPreferences.value) return;
  preferencesLoading.value = true;
  preferencesReady.value = false;
  preferencesError.value = '';
  try {
    preferences.value = await api.getPreferences();
    preferencesDraft.accept();
    preferencesReady.value = true;
  } catch (cause) {
    preferencesError.value = `读取偏好失败：${cause.message}`;
  } finally { preferencesLoading.value = false; }
}
function loadAi() {
  if (savingAi.value) return;
  return loadSection('ai', async () => { await aiStore.loadConfig(); return aiStore.config; }, applyAiConfig);
}
function loadNotifications() {
  if (savingNotifications.value || testingNotifications.value) return;
  return loadSection('notifications', () => Promise.all([api.getNotifications(), api.getNotificationEvents()]), ([config, events]) => {
    notifications.value = config;
    alertEvents.value = events.events || [];
    notificationsDraft.accept();
  });
}
function loadUpdates() {
  if (savingUpdates.value) return;
  return loadSection('updates', () => api.getUpdateSettings(), config => { updates.value = config; updatesDraft.accept(); });
}
function loadCapabilities() {
  return loadSection('capabilities', () => api.getCapabilities(), config => { capabilities.value = config; });
}
async function loadSettings() {
  await Promise.allSettled([loadPreferences(), loadAi(), loadNotifications(), loadUpdates(), loadCapabilities(), loadMountPlan(false), hostsStore.load()]);
}
onMounted(loadSettings);
// 下拉刷新只重读只读面板(磁盘占用、渠道健康、节点),不动用户正在编辑的配置表单。
usePullRefresh(async () => {
  void hostsStore.load();
  await Promise.all([tab.value === 'maintenance' ? loadUsage() : undefined, loads.ai.ready ? refreshChannelHealth() : undefined]);
}, { keepAlive: true, refreshOnActivate: true });
async function saveAi() {
  if (savingAi.value || !loads.ai.ready) return;
  savingAi.value = true;
  try {
    const { systemPrompt, failoverEnabled, searchProvider, searchApiKey, searchBaseUrl } = ai.value;
    const payload = { systemPrompt, failoverEnabled, searchProvider, searchBaseUrl };
    if (searchApiKey) payload.searchApiKey = searchApiKey;
    await aiStore.saveConfig(payload);
    searchMasked.value = !!aiStore.config.searchApiKey;
    ai.value.searchApiKey = '';
    aiDraft.accept();
    ok('通用 AI 设置已保存');
  } catch (e) { fail(e); }
  finally { savingAi.value = false; }
}
function searchProviderLabel(value) {
  return { builtin: '内置(GitHub + DuckDuckGo)', duckduckgo: 'DuckDuckGo', tavily: 'Tavily', brave: 'Brave Search', searxng: 'SearXNG(自托管)' }[value] || value;
}
async function savePreferences() {
  if (savingPreferences.value || !preferencesReady.value) return;
  try {
    const { refreshInterval, logTail } = preferences.value;
    if (!Number.isInteger(refreshInterval) || refreshInterval < 3 || refreshInterval > 300) throw new Error('自动刷新间隔必须是 3–300 秒的整数');
    if (!Number.isInteger(logTail) || logTail < 10 || logTail > 5000) throw new Error('日志默认行数必须是 10–5000 的整数');
    savingPreferences.value = true;
    preferences.value = await api.savePreferences(preferences.value);
    preferencesDraft.accept();
    ok('个人偏好已保存');
  } catch (e) { fail(e); } finally { savingPreferences.value = false; }
}
async function changePassword() {
  if (changingPassword.value) return;
  try {
    if (!password.value.currentPassword) throw new Error('请填写当前密码');
    if (password.value.nextPassword.length < 10) throw new Error('新密码至少需要 10 个字符');
    if (password.value.currentPassword === password.value.nextPassword) throw new Error('新密码不能与当前密码相同');
    changingPassword.value = true;
    await api.changePassword(password.value);
    password.value = { currentPassword: '', nextPassword: '' };
    ok('管理员密码已修改，其他会话已退出');
  } catch (e) { fail(e); } finally { changingPassword.value = false; }
}
async function importData(event) { try { const file = event.target.files?.[0]; if (!file) return; await api.importData(JSON.parse(await file.text())); ok('设置与项目备注已导入，刷新页面后生效'); event.target.value = ''; } catch (e) { fail(e); } }
function channelLabel(type) {
  return { bark: 'Bark', telegram: 'Telegram', wecom: '企业微信', dingtalk: '钉钉', feishu: '飞书', email: '邮件 SMTP', webhook: '通用 Webhook' }[type] || type;
}
const mcp = ref({ enabled: false, mode: 'readonly', token: '', configured: false, sseUrl: '/mcp/sse', sessionCount: 0, toolsExported: 0 }); const savingMcp = ref(false); const resettingMcpToken = ref(false);
let savedMcp = null;
function applyMcp(config) {
  mcp.value = { ...mcp.value, ...config };
  savedMcp = { ...mcp.value };
}
function loadMcp() {
  if (savingMcp.value || resettingMcpToken.value) return;
  return loadSection('mcp', () => api.getMcpConfig(), applyMcp);
}
async function saveMcp() {
  if (savingMcp.value || resettingMcpToken.value || !loads.mcp.ready) return;
  savingMcp.value = true;
  try { applyMcp(await api.saveMcpConfig({ enabled: mcp.value.enabled, mode: mcp.value.mode })); ok(mcp.value.enabled ? 'MCP 服务已启用' : 'MCP 服务已关闭'); }
  catch (e) { if (savedMcp) mcp.value = { ...savedMcp }; fail(e); }
  finally { savingMcp.value = false; }
}
async function regenerateMcpToken() {
  if (resettingMcpToken.value || savingMcp.value || !loads.mcp.ready) return;
  resettingMcpToken.value = true;
  try { applyMcp(await api.saveMcpConfig({ regenerateToken: true })); ok('Token 已重置,旧 Token 立即失效'); }
  catch (e) { fail(e); }
  finally { resettingMcpToken.value = false; }
}
async function showMcpToken() {
  if (!loads.mcp.ready) return;
  try {
    const { token } = await api.revealMcpToken();
    if (!token) throw new Error('未能读取 Token，请重试');
    if (!navigator.clipboard?.writeText) throw new Error('当前浏览器不支持安全复制，请通过 HTTPS 或本机地址访问后重试');
    await navigator.clipboard.writeText(token);
    ok('Token 已复制到剪贴板');
  } catch (e) { fail(e); }
}
async function copyMcpConfig() {
  try {
    const { token } = await api.revealMcpToken();
    if (!token) throw new Error('未能读取 Token，请重试');
    if (!navigator.clipboard?.writeText) throw new Error('当前浏览器不支持安全复制，请通过 HTTPS 或本机地址访问后重试');
    const origin = window.location.origin;
    const config = { mcpServers: { composeops: { url: `${origin}${mcp.value.httpUrl || '/mcp'}`, headers: { Authorization: `Bearer ${token}` } } } };
    await navigator.clipboard.writeText(JSON.stringify(config, null, 2));
    ok('MCP 客户端配置 JSON 已复制(Streamable HTTP)');
  } catch (e) { fail(e); }
}
async function saveNotifications() {
  if (savingNotifications.value || testingNotifications.value || !loads.notifications.ready) return;
  try {
    const n = notifications.value;
    if (!Number.isInteger(Number(n.intervalSeconds)) || Number(n.intervalSeconds) < 30) throw new Error('通知巡检间隔必须是至少 30 秒的整数');
    if (!Number.isFinite(Number(n.memoryThreshold)) || Number(n.memoryThreshold) < 1 || Number(n.memoryThreshold) > 100) throw new Error('内存告警阈值必须在 1–100% 之间');
    if (!Number.isFinite(Number(n.dockerStorageThresholdGb)) || Number(n.dockerStorageThresholdGb) < 1) throw new Error('Docker 空间告警阈值必须至少为 1 GB');
    for (const channel of n.channels || []) {
      if (!channel.enabled) continue;
      if (['bark','wecom','dingtalk','feishu','webhook'].includes(channel.type) && !String(channel.endpoint || '').trim()) throw new Error(`${channelLabel(channel.type)} 需要填写通知地址`);
      if (channel.type === 'telegram' && !String(channel.chatId || '').trim()) throw new Error('Telegram 需要填写 Chat ID');
      if (channel.type === 'email') {
        if (!String(channel.smtpHost || '').trim()) throw new Error('邮件通知需要填写 SMTP 主机');
        if (!Number.isInteger(Number(channel.smtpPort)) || Number(channel.smtpPort) < 1 || Number(channel.smtpPort) > 65535) throw new Error('SMTP 端口必须是 1–65535 之间的整数');
      }
    }
    savingNotifications.value = true;
    notifications.value = await api.saveNotifications({ ...n, events: alertEvents.value });
    await api.saveNotificationEvents(alertEvents.value);
    notificationsDraft.accept();
    ok('通知配置已保存');
  } catch (e) { fail(e); } finally { savingNotifications.value = false; }
}
async function testNotifications() {
  if (testingNotifications.value || savingNotifications.value || !loads.notifications.ready) return;
  testingNotifications.value = true; notificationTest.value = null; message.value = ''; error.value = '';
  const snapshot = JSON.stringify(notifications.value);
  const expected = (notifications.value.channels || []).filter(channel => channel.enabled).map(channel => channel.type);
  try {
    const result = await api.testNotifications(notifications.value);
    if (disposed || snapshot !== JSON.stringify(notifications.value)) return;
    if (result?.skipped) { ok(result.message || '通知未发送：请先启用一个通知渠道。'); return; }
    if (!expected.length) throw new Error('未返回可核对的通知渠道，请核对接收端。');
    const receipts = Array.isArray(result?.results) ? result.results : [];
    const rows = expected.map(type => {
      const matches = receipts.filter(item => item?.type === type);
      const receipt = matches.length === 1 ? matches[0] : null;
      const confirmed = receipt?.ok === true && !receipt.outcomeUnknown && !receipt.partial;
      return { type, ok: confirmed, partial: !!receipt?.partial, unknown: !confirmed && (receipt?.ok !== false || !!receipt?.outcomeUnknown),
        note: confirmed && receipt?.acknowledgement === 'smtp' ? '邮件服务器已接收，最终投递请核对收件箱' : '',
        error: typeof receipt?.error === 'string' ? receipt.error : '' };
    });
    const confirmed = rows.filter(row => row.ok).length;
    notificationTest.value = { rows, confirmed, complete: confirmed === rows.length };
  } catch (cause) { if (!disposed && snapshot === JSON.stringify(notifications.value)) fail(cause); }
  finally { testingNotifications.value = false; }
}
async function saveUpdates() { if (savingUpdates.value || !loads.updates.ready) return; try { if (!Number.isInteger(Number(updates.value.intervalHours)) || Number(updates.value.intervalHours) < 1 || Number(updates.value.intervalHours) > 720) throw new Error('镜像检查间隔必须是 1–720 小时的整数'); savingUpdates.value = true; updates.value = await api.saveUpdateSettings(updates.value); updatesDraft.accept(); ok('更新策略已保存'); } catch (e) { fail(e); } finally { savingUpdates.value = false; } }
function loadUsage() { return loadSection('usage', () => api.getStorageDf(), result => { usage.value = result; }); }
function applyMountPlan(plan) {
  mountPlan.value = plan;
  groupSelections.value = Object.fromEntries(plan.projects.map(p => [p.id, p.groupId || '']));
  savedGroupSelections.value = { ...groupSelections.value };
  savedManagedProjectIds.value = plan.projects.filter((project) => project.managed).map((project) => project.id);
  savedMountProjectIds.value = plan.projects.filter((project) => project.managed && project.mountEnabled).map((project) => project.id);
  selectedProjectIds.value = [...savedManagedProjectIds.value];
  selectedMountProjectIds.value = [...savedMountProjectIds.value];
}
let mountRequest = 0;
async function loadMountPlan(showMessage = true, force = false) {
  if (mountLoading.value && !force) return;
  const version = ++mountRequest, hostId = hostsStore.activeHostId;
  mountLoading.value = true; loads.mounts.loading = true; loads.mounts.error = '';
  try {
    const [plan] = await Promise.all([api.getMountPlan(), projectGroups.load()]);
    if (disposed || version !== mountRequest || hostId !== hostsStore.activeHostId) return;
    managementHostId = hostId; applyMountPlan(plan); loads.mounts.ready = true;
    if (showMessage) ok('项目、分组与权限状态已重新扫描');
  } catch (cause) { if (!disposed && version === mountRequest) loads.mounts.error = cause.message; }
  finally { if (version === mountRequest) { mountLoading.value = false; loads.mounts.loading = false; } }
}
watch(() => hostsStore.activeHostId, () => {
  mountPlan.value = null; loads.mounts.ready = false;
  void loadMountPlan(false, true);
});
async function saveManagement() {
  if (removedProjectCount.value) { managementConfirm.value = true; return; }
  await confirmSaveManagement();
}
async function confirmSaveManagement() {
  if (mountLoading.value || !mountPlan.value) return;
  managementConfirm.value = false;
  const savedHost = managementHostId, version = ++mountRequest;
  mountLoading.value = true;
  try {
    selectedMountProjectIds.value = selectedMountProjectIds.value.filter((id) => selectedProjectIds.value.includes(id));
    if (managementHostId !== hostsStore.activeHostId) throw new Error('节点已切换，请重新扫描后应用');
    await api.saveProjectManagement(selectedProjectIds.value, selectedMountProjectIds.value, { expectedHostId: managementHostId, assignments: mountPlan.value.projects.map(p => ({ projectId: p.id, groupId: groupSelections.value[p.id] || null })) });
    if (disposed || version !== mountRequest || savedHost !== hostsStore.activeHostId) return;
    const plan = await api.getMountPlan();
    if (disposed || version !== mountRequest || savedHost !== hostsStore.activeHostId) return;
    applyMountPlan(plan);
    window.dispatchEvent(new CustomEvent('composeops:projects-changed'));
    projectGroups.changed();
    ok('纳管、分组与 Compose 目录选择已更新');
  }
  catch (e) { if (!disposed && version === mountRequest) fail(e); }
  finally { if (version === mountRequest) mountLoading.value = false; }
}
function projectAccessLabel(project) { if (!project.managed) return '未纳管'; if (!project.mountEnabled) return '仅管理容器'; if (project.editable) return project.mounted ? 'Compose 直连' : 'Compose 按需'; return 'Compose 路径需处理'; }
function formatBytes(value = 0) { const units = ['B','KB','MB','GB','TB']; let n = value; let i = 0; while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; } return `${n.toFixed(i ? 1 : 0)} ${units[i]}`; }
function setTab(next) {
  tab.value = next;
  const query = { ...route.query };
  if (next === 'ai') delete query.tab;
  else query.tab = next;
  router.replace({ query });
}
watch(() => route.query.tab, (value) => {
  if (route.name && route.name !== 'settings') return;
  tab.value = tabs.some((item) => item.id === value) ? value : 'ai';
});
watch(tab, (value) => {
  if (value === 'mcp' && !loads.mcp.ready) void loadMcp();
  if (value === 'maintenance' && !loads.usage.ready) void loadUsage();
}, { immediate: true });
watch(selectedProjectIds, (ids) => { selectedMountProjectIds.value = selectedMountProjectIds.value.filter((id) => ids.includes(id)); }, { deep: true });
</script>

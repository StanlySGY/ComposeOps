<template>
  <div class="page-shell" :aria-busy="busy || loading">
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ tUi("完整备份") }}</h1>
        <p class="page-subtitle">{{ tUi("镜像检查、应用完整备份、隔离恢复与异地同步") }}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <router-link class="btn-secondary" :to="{ path: '/resources', query: { hostId: data.hostId || undefined, view: 'directories', from: 'maintenance' } }">{{ tUi("查看存储空间") }}</router-link>
        <button
          v-if="!plan && tab === 'containers'"
          class="btn-secondary"
          @click="openProxySettings"
        > {{ tUi("代理设置") }} </button>
        <button
          v-if="!plan && tab === 'containers'"
          class="btn-secondary"
          :disabled="loading"
          @click="checkingUpdates ? stopUpdateChecks() : checkUpdates(true)"
        >
          <RefreshCw
            v-if="checkingUpdates"
            class="h-4 w-4 animate-spin motion-reduce:animate-none"
          />
          {{ checkingUpdates ? tUi("停止检查") : tUi("重新检查镜像") }}</button
        ><button class="btn-secondary" :disabled="loading || busy" @click="refresh">
          <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': loading }" />{{ tUi("刷新") }} </button>
      </div>
    </header>
    <p v-if="error" class="alert-error break-words" role="alert">{{ tUi(error) }}</p>
    <p v-if="notice" class="text-sm text-accent" role="status" aria-live="polite">{{ tUi(notice) }}</p>
    <p v-if="loading" class="sr-only" role="status">{{ tUi("正在加载运维信息") }}</p>
    <p v-if="preparing" class="text-sm text-muted" role="status" aria-live="polite"> {{ tUi("正在预检完整范围；已暂停本页镜像检查，等待所选应用工作区空闲…") }} </p>

    <template v-if="plan">
      <div class="flex items-center justify-between gap-3">
        <h2 class="section-title"> {{ tUi("完整备份确认") }} </h2>
        <button class="btn-ghost" :disabled="busy" @click="plan = null">{{ tUi("返回列表") }}</button>
      </div>
      <section class="section-panel space-y-4">
        <div>
          <h3 class="section-title">{{ tUi("备份保存路径") }}</h3>
          <label class="mt-3 block text-sm"
            >{{ tUi("当前节点的宿主机目录") }}<input
              v-model="backupPath"

              class="input mt-2 w-full"
              :aria-label='tUi("本次备份保存路径")'
          /></label>
          <p class="mt-2 break-all text-xs text-muted">{{ tUi("本次清单使用：{0}", [plan.backupPath]) }}</p>
          <button
            class="btn-secondary mt-3"
            :disabled="busy"
            @click="
              prepare(
                plan.action,
                plan.selected.map((c) => c.id)
              )
            "
          > {{ tUi("重新预检路径及范围") }} </button>
        </div>
        <label v-if="plan.action === 'backup'" class="flex items-center gap-2 text-sm"
          ><input v-model="makeDefault" type="checkbox" />{{ tUi("同时设为默认保存路径") }}</label
        >
      </section>
      <section class="section-panel space-y-3">
        <h3 class="section-title">{{ tUi("完整范围 · {0} 个容器", [plan.members.length]) }}</h3>
        <p class="text-sm break-words">{{ plan.members.map((c) => c.name).join('、') }}</p>
        <p v-if="plan.members.length > plan.selected.length" class="text-sm text-amber-400">{{ tUi("已自动纳入同应用关联容器，一起协调停写。") }}</p>
        <ul class="space-y-2 text-sm">
          <li>{{ tUi("部署配置、全部 env / secret 引用及构建资料") }}</li>
          <li>{{ tUi("宿主机目录和单文件挂载、命名卷及匿名卷") }}</li>
          <li>{{ tUi("原始镜像、容器可写层镜像、网络及完整容器重建参数") }}</li>
          <li>{{ tUi("属主、权限、ACL、扩展属性、软硬链接与恢复清单") }}</li>
        </ul>
        <details>
          <summary class="text-sm text-accent">{{ tUi("查看具体路径和数据卷") }}</summary>
          <ul class="mt-3 space-y-1 text-xs text-muted">
            <li v-for="source in plan.sources" :key="source.kind + source.source" class="break-all">
              {{ source.kind === 'volume' ? tUi("Docker 卷") : tUi("宿主机路径") }}：{{ source.source }}
            </li>
          </ul>
        </details>
      </section>
      <section class="section-panel space-y-3">
        <h3 class="section-title">{{ tUi("停机与空间影响") }}</h3>
        <p class="text-sm">{{ plan.downtime }}</p>
        <p class="text-sm"> {{ tUi("预计原始备份量 {0}；可用空间 {1}。镜像先保存，再进入数据停机归档。", [bytes(plan.estimatedBytes), bytes(plan.freeBytes)]) }} </p>
        <p class="text-sm"> {{ tUi("所有原运行容器必须干净退出，备份后恢复原启停状态并检查健康。无法覆盖的项会阻止执行。") }} </p>
        <p class="text-sm"> {{ tUi("每个文件使用 AES-256-GCM 加密并解密读回校验；文件校验通过后仍需另做实际恢复演练。") }} </p>
        <ul class="space-y-2 text-xs text-muted">
          <li v-for="warning in plan.warnings" :key="warning">{{ warning }}</li>
        </ul>
      </section>
      <section v-if="plan.blockers.length" class="alert-error" role="alert">
        <h3>{{ tUi("预检未通过，不能开始") }}</h3>
        <ul class="mt-2 list-disc pl-5">
          <li v-for="blocker in plan.blockers" :key="blocker">{{ blocker }}</li>
        </ul>
      </section>
      <section v-if="plan.action === 'backup'" class="section-panel space-y-4">
        <a
          class="btn-secondary inline-flex"
          href="/api/v1/maintenance/recovery-key"
          download="composeops-recovery.key"
          ><Download class="h-4 w-4" />{{ tUi("下载恢复密钥") }}</a
        >
        <p class="text-xs text-muted"> {{ tUi("密钥应单独保存到本机或密码管理器，不放进备份目录或同一网盘。丢失密钥无法解密备份。") }} </p>
        <label class="flex items-start gap-2 text-sm"
          ><input v-model="keySaved" type="checkbox" class="mt-1" />{{ tUi("恢复密钥已单独保存") }}</label
        >
        <label class="flex items-start gap-2 text-sm"
          ><input
            v-model="confirmed"
            type="checkbox"
            class="mt-1"
          />{{ tUi("已确认完整范围及停机影响，并确保没有其他程序继续写入") }}</label
        >
        <p v-if="backupBlockedReason" id="backup-next-step" class="text-sm text-muted" role="status">{{ tUi(backupBlockedReason) }}</p>
        <button class="btn-primary" :disabled="!canExecute" :aria-describedby="backupBlockedReason ? 'backup-next-step' : undefined" @click="execute">
          <Archive class="h-4 w-4" />{{
            busy ? tUi("提交中…") : tUi("开始完整备份")
          }}
        </button>
      </section>
    </template>

    <template v-else>
      <div class="tabs flex-wrap" role="tablist" :aria-label='tUi("运维页签")'>
        <button
          v-for="item in tabs"
          :id="'maintenance-tab-' + item.id"
          :key="item.id"
          role="tab"
          :class="{ active: tab === item.id }"
          :aria-selected="tab === item.id"
          :tabindex="tab === item.id ? 0 : -1"
          aria-controls="maintenance-panel"
          @click="setTab(item.id)"
          @keydown="tabKeydown"
        >
          {{ tUi(item.name) }}
        </button>
      </div>
      <div
        id="maintenance-panel"
        role="tabpanel"
        :aria-labelledby="'maintenance-tab-' + tab"
        class="space-y-5"
      >
        <Skeleton v-if="loading && !hasLoaded" variant="cards" :rows="2" :label='tUi("正在加载运维信息")' />
        <template v-else>
        <template v-if="tab === 'containers'">
          <div class="toolbar-panel maintenance-filters">
            <label class="search-field"><Search class="h-4 w-4" /><input
              v-model="query"
              :placeholder='tUi("搜索容器、应用或镜像")'
              :aria-label='tUi("搜索容器、应用或镜像")'
            /></label>
            <select v-model="updateFilter" class="input sm:w-40" :aria-label='tUi("镜像更新筛选")'>
              <option value="all">{{ tUi("全部应用") }}</option>
              <option value="updatable">{{ tUi("可更新") }}</option>
            </select>
            <label class="toggle-label whitespace-nowrap"><input type="checkbox"
              :checked="allSelected" :indeterminate.prop="someSelected && !allSelected"
              :disabled="!selectable.length || busy" @change="toggleSelection($event.target.checked)"
            />{{ tUi("选择当前应用") }}</label>
            <span class="ml-auto whitespace-nowrap text-muted" role="status">{{ tUi("显示 {0} / {1} 个应用", [maintenanceGroups.length, allMaintenanceGroups.length]) }}</span>
            <label v-if="helperCount" class="toggle-label whitespace-nowrap text-muted">
              <input v-model="showHelpers" type="checkbox" />{{ tUi("显示辅助容器（{0}）", [helperCount]) }} </label>
            <button v-if="hasFilters" class="btn-ghost" @click="resetFilters">{{ tUi("清除筛选") }}</button>
          </div>
          <div class="maintenance-check-summary" role="status" aria-live="polite">
            <span v-if="checkingUpdates" class="flex items-center gap-2">
              <RefreshCw class="h-4 w-4 animate-spin motion-reduce:animate-none" /> {{ tUi("正在检查镜像 · 已完成 {0} / {1} 个应用", [updateProgress.done, updateProgress.total]) }} </span>
            <span v-else>{{ tUi(checkSummary) }}</span>
            <span class="text-xs text-muted"
              >{{ tUi("{0} · 只检查，不拉取或重建容器", [proxyUrl ? tUi("通过代理检查镜像") : tUi("直连检查镜像，可配置代理")]) }}</span
            >
          </div>
          <div class="section-panel flex flex-wrap items-center justify-between gap-3">
            <div class="space-y-1" role="status">
              <span class="text-xs text-muted">{{ tUi("当前列表已选 {0} 个应用 · {1} 个容器", [selectedGroupCount, selectedForAction.length]) }}</span>
              <p v-if="hiddenSelectedCount" class="text-xs text-muted">{{ tUi("另有 {0} 个已选容器被筛选隐藏，不参与本次备份。", [hiddenSelectedCount]) }}</p>
              <p v-else-if="!selectedForAction.length" class="text-xs text-muted">{{ tUi("勾选应用后可批量备份，也可使用每个应用右侧的备份按钮。") }}</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <button v-if="selected.length" class="btn-ghost" :disabled="busy" @click="selected = []">{{ tUi("清空选择") }}</button>
              <button
                class="btn-secondary"
                :disabled="busy || !selectedForAction.length"
                @click="prepare('backup', selectedForAction)"
              > {{ tUi("备份所选应用") }}</button
              >
            </div>
          </div>
          <div class="maintenance-groups" :aria-label='tUi("Compose 运维列表")'>
            <article
              v-for="group in maintenanceGroups"
              :key="group.key"
              class="maintenance-group"
              :class="{ 'maintenance-group-expanded': groupExpanded(group), 'maintenance-selected': groupSomeSelected(group) }"
              :aria-label="group.name + tUi(&quot; 运维&quot;)"
            >
              <header class="maintenance-group-header">
                <input
                  type="checkbox"
                  :checked="groupSelected(group)"
                  :indeterminate.prop="groupSomeSelected(group) && !groupSelected(group)"
                  :disabled="!!groupReason(group)"
                  :aria-label="tUi(&quot;选择应用 &quot;) + group.name"
                  :title="groupReason(group)"
                  @change="toggleGroupSelection(group, $event.target.checked)"
                />
                <button
                  type="button"
                  class="maintenance-group-toggle"
                  :aria-expanded="groupExpanded(group)"
                  :aria-controls="'maintenance-group-' + group.key"
                  :aria-label="(groupExpanded(group) ? tUi(&quot;收起 &quot;) : tUi(&quot;展开 &quot;)) + group.name"
                  @click="toggleGroup(group)"
                >
                  <Layers class="maintenance-group-icon h-5 w-5" />
                  <span class="maintenance-group-identity">
                    <span class="maintenance-group-name" :title="group.name">{{ group.name }}</span>
                    <span class="text-xs text-muted">{{ tUi("{0} · {1} 个容器", [tUi(group.kind), group.members.length]) }}</span>
                  </span>
                  <span class="maintenance-group-summary">
                    <span :class="group.members.some((c) => updates[c.id]?.hasUpdate) ? 'text-amber-400' : 'text-muted'">
                      {{ tUi(groupUpdateLabel(group)) }}
                    </span>
                    <span class="maintenance-state" :class="group.members.every((c) => c.state === 'running') ? 'maintenance-running' : 'text-muted'">
                      <span class="maintenance-state-dot" aria-hidden="true"></span>{{ tUi(groupRuntimeLabel(group)) }}
                    </span>
                  </span>
                  <ChevronDown class="maintenance-group-chevron h-4 w-4" :class="{ 'rotate-180': groupExpanded(group) }" />
                </button>
                <div class="maintenance-row-actions">
                  <button
                    class="btn-secondary"
                    :disabled="busy || !!groupReason(group)"
                    :title="groupReason(group) || tUi(&quot;完整备份整个 Compose&quot;)"
                    @click="prepare('backup', groupIds(group))"
                  >{{ tUi("备份") }}</button>
                </div>
              </header>
              <div v-if="groupExpanded(group)" :id="'maintenance-group-' + group.key" class="maintenance-table-wrap">
                <table class="data-table maintenance-table" :aria-label="group.name + tUi(&quot; 容器明细&quot;)">
                  <colgroup><col /><col class="maintenance-col-update" /></colgroup>
                  <thead><tr><th>{{ tUi("容器 / 当前镜像") }}</th><th class="maintenance-status-heading">{{ tUi("更新 / 状态") }}</th></tr></thead>
                  <tbody>
                    <tr v-for="container in group.members" :key="container.id">
                      <td class="maintenance-main-cell">
                        <p class="maintenance-container-name" :title="container.name">{{ container.name }}</p>
                        <p class="maintenance-container-image text-muted" :title="container.image">{{ container.image }}</p>
                      </td>
                      <td class="maintenance-status-cell">
                        <div class="maintenance-update-cell">
                          <button
                            type="button"
                            class="maintenance-update-label"
                            :class="updates[container.id]?.hasUpdate ? 'text-amber-400' : 'text-muted'"
                            :title="updateDetail(container)"
                            :aria-label="container.name + '：' + updateLabel(container) + tUi(&quot;，查看详情&quot;)"
                            @click="updateTarget = container"
                          >{{ tUi(updateLabel(container)) }}</button>
                          <span class="maintenance-state" :class="container.state === 'running' ? 'maintenance-running' : 'text-muted'">
                            <span class="maintenance-state-dot" aria-hidden="true"></span>{{ tUi(stateLabel(container.state)) }}
                          </span>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </article>
            <EmptyState v-if="!maintenanceGroups.length && hasLoaded && !error" compact icon="Search"
              :title="updateFilter === 'updatable' ? (checkingUpdates ? tUi(&quot;正在检查镜像，可更新的应用会陆续显示&quot;) : tUi(&quot;没有符合条件的可更新应用&quot;)) : tUi(&quot;没有匹配应用或容器&quot;)"
              :description="hasFilters ? tUi(&quot;可清除筛选，重新查看当前节点的全部应用。&quot;) : tUi(&quot;当前节点暂未发现容器，可以刷新列表重试。&quot;)"
              :action-label="hasFilters ? tUi(&quot;重置筛选&quot;) : tUi(&quot;刷新列表&quot;)" @action="hasFilters ? resetFilters() : refresh()" />
          </div>
          <p class="text-xs text-muted"> {{ tUi("镜像检查只报告更新状态；更新需前往项目完成发布评审。完整备份需单独预检并确认停机范围，成功后恢复原启停状态并检查健康。面板自身、临时辅助容器或无法完整保存的数据会在备份预检中明确阻止。") }} </p>
          <details class="section-panel" :open="scopeVisible" @toggle="scopeVisible = $event.target.open"><summary class="cursor-pointer text-sm">{{ tUi("只读查看应用备份范围") }}</summary><FullBackupPlanPanel v-if="scopeVisible" class="mt-4" /></details>
        </template>

        <template v-if="tab === 'backups'">
          <div class="maintenance-section-heading">
            <div>
              <h2 class="section-title">{{ tUi("已保存的完整备份") }} <span class="maintenance-count">{{ data.backups.length }}</span></h2>
              <p class="mt-1 text-xs text-muted">{{ tUi("先保存完整副本，再通过隔离恢复验证可用性。") }}</p>
            </div>
            <button class="btn-primary" :disabled="busy" @click="setTab('containers')"><Plus class="h-4 w-4" />{{ tUi("选择应用备份") }}</button>
          </div>
          <p v-if="data.backups.length" class="alert-info text-sm">
            {{ tUi("当前本地备份共 {0} 份，归档容量 {1}。", [data.backups.length, bytes(data.backups.reduce((sum, backup) => sum + (Number(backup.bytes) || 0), 0))]) }}
          </p>
          <section v-if="data.retention" class="section-panel space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <h3 class="section-title">{{ tUi("完整备份自动保留") }}</h3>
              <button class="btn-secondary" :disabled="busy" @click="data.retention.enabled ? saveRetention(false) : retentionConfirm = true">{{ data.retention.enabled ? tUi("暂停自动清理") : tUi("开启自动清理") }}</button>
            </div>
            <p class="text-sm">{{ tUi("每个应用至少保留最近 3 份完整备份，旧副本在删除前重新校验异地内容。") }}</p>
            <p class="text-xs text-muted">{{ data.retention.enabled ? tUi("已开启，后台每分钟检查候选；校验失败一小时后重试。") : tUi("自动清理已暂停。开启后也会检查已有的旧备份。") }}</p>
            <p v-if="!targets.some(target => target.offsiteConfirmed && target.tested)" class="text-xs text-amber-400">{{ tUi("请在同步目标中确认异地位置并测试连接，再同步需要清理的旧备份。") }}</p>
            <p v-if="data.retention.latestTask" class="text-xs" role="status">{{ tUi("最近清理") }} · {{ tUi(taskLabel(data.retention.latestTask.status)) }} · {{ data.retention.latestTask.stage }}<button class="maintenance-text-action ml-2" @click="setTab('tasks')">{{ tUi("查看任务记录") }}</button></p>
          </section>
          <details v-if="data.retention?.backups.length" class="section-panel" :aria-label='tUi("备份保留策略预览")'>
            <summary class="maintenance-settings-summary">
              <span class="font-medium">{{ tUi("备份保留策略预览") }}</span>
              <span class="text-xs text-muted">{{ tUi("每个应用至少保留最近 {0} 份", [data.retention.keepPerApplication]) }}</span>
            </summary>
            <div class="mt-3 space-y-3">
              <p class="text-sm text-muted">{{ tUi("候选副本须超出每个关联应用的保留份数、已完成本地和远端内容校验，且没有待完成的同步或恢复任务引用。") }}</p>
              <div v-for="item in data.retention.backups" :key="item.id" class="flex flex-wrap items-start justify-between gap-2 border-t border-line/50 pt-2 text-sm">
                <div class="min-w-0">
                  <p class="font-medium break-words">{{ item.names.join('、') || item.id }}</p>
                  <p class="text-xs text-muted">{{ time(item.createdAt) }} · {{ bytes(item.bytes) }}</p>
                  <p v-if="item.reasons.length" class="text-xs text-muted mt-1">{{ item.reasons.join('；') }}</p>
                </div>
                <span :class="item.eligible ? 'text-amber-400' : 'text-muted'">{{ item.eligible ? tUi("可进入清理候选") : tUi("继续保留") }}</span>
              </div>
              <p class="text-xs text-muted">{{ tUi("预览按当前记录计算；执行时还会复核保留副本、远端文件及运行任务。") }}</p>
            </div>
          </details>
          <details class="section-panel maintenance-backup-settings" :open="!data.settings.backupPath" :aria-label='tUi("备份设置")'>
            <summary class="maintenance-settings-summary">
              <span class="flex items-center gap-2"><Settings2 class="h-4 w-4" />{{ tUi("保存位置与恢复密钥") }}</span>
              <span class="text-xs text-muted">{{ data.settings.backupPath ? tUi("已配置保存位置 · 展开修改或下载密钥") : tUi("先设置宿主机保存目录") }}</span>
            </summary>
            <div class="maintenance-settings-grid">
          <section class="space-y-3 min-w-0">
            <h2 class="section-title">{{ tUi("默认备份保存路径") }}</h2>
            <label class="block text-sm"
              >{{ tUi("当前节点的宿主机目录") }}<input
                v-model="backupPath"
                class="input mt-2 w-full"
                :aria-label='tUi("默认备份保存路径")'
                placeholder="/vol1/1000/backups/composeops"
            /></label>
            <p class="text-xs text-muted"> {{ tUi("目录必须已存在且可写。只保存后续备份，不会移动旧备份；不能与备份源重叠。") }} </p>
            <button class="btn-secondary" :disabled="busy || !backupPath" @click="savePath"> {{ tUi("检查并保存") }} </button>
          </section>
          <section class="space-y-3 min-w-0">
            <h2 class="section-title flex items-center gap-2"><KeyRound class="h-4 w-4" />{{ tUi("备份加密与恢复密钥") }}</h2>
            <p class="text-sm text-muted">{{ tUi("恢复密钥由面板自动生成并持久保存，用于解密完整备份。请另外下载保存一份，并存放在备份介质之外。") }}</p>
            <a class="btn-secondary inline-flex" href="/api/v1/maintenance/recovery-key" download="composeops-recovery.key"><Download class="h-4 w-4" />{{ tUi("下载恢复密钥") }}</a>
          </section>
            </div>
          </details>
          <section v-for="backup in data.backups" :key="backup.id" class="section-panel maintenance-backup-card space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="min-w-0">
                <h3 class="section-title break-words">{{ backup.names.join('、') }}</h3>
                <p class="text-xs text-muted mt-1">
                  {{ time(backup.createdAt) }} · {{ bytes(backup.bytes) }}
                </p>
              </div>
              <span v-if="backupUsable(backup)" class="maintenance-verified"><ShieldCheck class="h-4 w-4" />{{ tUi("文件校验通过") }}</span>
              <span v-else class="text-sm text-rose-400">{{ tUi("清理结果待核对") }}</span>
            </div>
            <p class="maintenance-path"><FolderArchive class="h-4 w-4 shrink-0" aria-hidden="true" /><span>{{ backup.path }}</span></p>
            <p class="text-xs text-muted"> {{ tUi("覆盖配置、挂载、全部卷、镜像、可写层及恢复清单；尚未验证实际恢复。") }} </p>
            <div class="maintenance-backup-actions">
              <button class="btn-primary" :disabled="busy || !backupUsable(backup)" @click="openRestore(backup)"><ArchiveRestore class="h-4 w-4" />{{ tUi("隔离恢复") }}</button>
              <button
              class="btn-secondary"
              :disabled="busy || !backupUsable(backup) || !targets.some((t) => t.tested)"
              :aria-describedby="!targets.some((t) => t.tested) ? 'sync-hint-' + backup.id : undefined"
              @click="openSync(backup)"
            > {{ tUi("同步此备份") }} </button>
              <p v-if="!targets.some((t) => t.tested)" :id="'sync-hint-' + backup.id" class="text-xs text-muted">{{ tUi("异地同步需先") }}<button class="maintenance-text-action" @click="setTab('sync')">{{ tUi("配置并测试同步目标") }}</button></p>
            </div>
          </section>
          <EmptyState v-if="!data.backups.length && hasLoaded && !error" illustration="recovery" :title='tUi("为应用保留一份完整副本")'
            :description='tUi("暂无已完成且校验通过的完整备份。选择应用并预检后开始；未完成的备份可在任务记录中查看。")'
            :action-label='tUi("前往选择应用")' @action="setTab('containers')" />
        </template>

        <template v-if="tab === 'sync'">
          <div class="flex items-center justify-between gap-3">
            <div>
              <h2 class="section-title">{{ tUi("同步目标") }}</h2>
              <p class="mt-1 text-xs text-muted">{{ tUi("完整备份产物单向推送；应用恢复运行后上传") }}</p>
            </div>
            <button class="btn-primary" :disabled="busy" @click="editTarget()">
              <Plus class="h-4 w-4" />{{ tUi("添加目标") }} </button>
          </div>
          <section v-for="target in targets" :key="target.id" class="section-panel space-y-3">
            <div class="flex flex-wrap justify-between gap-3">
              <div>
                <h3 class="section-title">
                  {{ target.name }}
                  <span class="text-xs text-muted">{{
                    target.type === '115' ? tUi("115 官方直连") : 'WebDAV'
                  }}</span>
                </h3>
                <p class="mt-1 text-xs text-muted break-all">{{ target.remotePath }}</p>
              </div>
              <div class="flex flex-wrap gap-2">
                <button class="btn-secondary" :disabled="busy" @click="editTarget(target)"> {{ tUi("编辑") }}</button
                ><button
                  class="btn-secondary"
                  :disabled="busy || !target.authorized"
                  @click="testTarget(target)"
                > {{ tUi("测试连接") }}</button
                ><button
                  v-if="target.type === '115'"
                  class="btn-secondary"
                  :disabled="busy"
                  @click="authorize(target)"
                >
                  {{ target.authorized ? tUi("重新授权") : tUi("扫码授权 115") }}
                </button>
              </div>
            </div>
            <p class="text-xs" :class="target.tested ? 'text-accent' : 'text-amber-400'">
              {{
                target.tested
                  ? tUi("上传及远端校验已通过")
                  : target.authorized
                    ? tUi("已配置认证，待测试上传权限")
                    : tUi("尚未授权或配置密码")
              }}
            </p>
            <div class="flex flex-wrap items-center justify-between gap-3">
              <label class="flex gap-2 items-center text-sm"
                ><input
                  type="checkbox"
                  :checked="target.auto"
                  :disabled="busy || !target.tested"
                  @change="automatic(target, $event.target.checked)"
                />{{ tUi("备份成功后自动同步") }}</label
              ><button
                class="btn-primary"
                :disabled="busy || !target.tested || !data.backups.length"
                @click="openSync(null, target)"
              > {{ tUi("立即同步") }} </button>
            </div>
          </section>
          <EmptyState v-if="!targets.length && hasLoaded && !error" icon="Network" illustration="none" :title='tUi("给备份增加一个异地副本")'
            :description='tUi("支持 WebDAV 与 115。添加目标后，先完成授权和连接测试，再开启同步。")'
            :action-label='tUi("配置第一个目标")' :action-disabled="busy" @action="editTarget()" />
          <p class="text-xs text-muted"> {{ tUi("同步按节点和备份批次保存，全部文件通过远端校验后才显示成功。本地旧副本按自动保留设置处理。测试连接会写入独立测试文件。") }} </p>
        </template>

        <template v-if="tab === 'tasks'">
          <p class="text-xs text-muted"> {{ tUi("在此查看完整备份、隔离恢复、同步及原运行状态恢复的任务记录。") }} </p>
          <section v-for="task in data.tasks" :key="task.id" class="section-panel space-y-2">
            <div class="flex flex-wrap justify-between gap-2">
              <h3 class="section-title">
                {{ tUi(actionLabel(task.action)) }} · {{ task.names.join('、') }}
              </h3>
              <span
                class="status-badge"
                :class="
                  task.status === 'success'
                    ? 'text-accent'
                    : ['failed', 'interrupted'].includes(task.status)
                      ? 'text-rose-400'
                      : 'text-amber-400'
                "
                >{{ tUi(taskLabel(task.status)) }}</span
              >
            </div>
            <p class="text-sm break-words">{{ task.stage }}<span v-if="task.result?.root" class="block break-all text-xs mt-2">{{ tUi("恢复目录：{0} · {1} · 业务验收待执行", [task.result.root, task.result.started ? tUi("副本已启动") : tUi("副本未启动")]) }}</span></p>
            <p class="text-xs text-muted">{{ time(task.createdAt) }}</p>
            <p v-if="task.action === 'retention' && task.result?.localState === 'deleted'" class="text-xs text-accent">{{ tUi("已释放本地文件 {0}，异地副本校验于 {1}", [bytes(task.result.reclaimedBytes), time(task.result.verifiedAt)]) }}</p>
            <p v-if="task.backupPath" class="break-all text-xs text-muted">{{ task.backupPath }}</p>
            <button
              v-if="
                ['failed', 'interrupted'].includes(task.status) && task.originallyRunning?.length
              "
              class="btn-secondary"
              :disabled="busy"
              @click="recoverTarget = task"
            > {{ tUi("恢复原运行容器") }}</button
            ><button
              v-if="
                task.action === 'sync' &&
                task.status === 'failed' &&
                targets.some((t) => t.id === task.targetId)
              "
              class="btn-secondary"
              :disabled="busy"
              @click="
                openSync(
                  null,
                  targets.find((t) => t.id === task.targetId)
                )
              "
            > {{ tUi("重新选择备份并重试") }} </button>
          </section>
          <EmptyState v-if="!data.tasks.length && hasLoaded && !error" compact icon="History" :title='tUi("暂无任务记录")'
            :description='tUi("备份、恢复或同步提交后，执行进度和结果都会保留在这里。")' />
          <details class="section-panel" @toggle="legacyOpen = $event.target.open">
            <summary class="text-sm text-accent">{{ tUi("原定时运维计划、Agent 后台任务与巡检") }}</summary>
            <p class="mt-3 text-xs text-muted"> {{ tUi("原定时“数据卷备份”只备份命名卷，不属于本页的完整备份。") }} </p>
            <OperationsCenterView v-if="legacyOpen" embedded />
          </details>
        </template>
        </template>
      </div>
    </template>

    <BaseModal :show="!!restoreTarget" :title='tUi("隔离恢复完整备份")' size-class="maintenance-restore-modal" body-class="p-4 sm:p-5 min-h-0 overflow-y-auto" :close-disabled="busy" @close="restoreTarget = null">
      <div class="space-y-5" :aria-busy="busy">
        <ol class="maintenance-restore-steps" :aria-label='tUi("隔离恢复步骤")'>
          <li :aria-current="!restorePlan ? 'step' : undefined" :class="{ 'is-current': !restorePlan }"><span>1</span>{{ tUi("选择目录") }}</li>
          <li :aria-current="restorePlan && !restoreConfirmed ? 'step' : undefined" :class="{ 'is-current': restorePlan && !restoreConfirmed }"><span>2</span>{{ tUi("核对映射") }}</li>
          <li :aria-current="restorePlan && restoreConfirmed ? 'step' : undefined" :class="{ 'is-current': restorePlan && restoreConfirmed }"><span>3</span>{{ tUi("确认恢复") }}</li>
        </ol>
        <div class="maintenance-restore-context">
          <ArchiveRestore class="h-5 w-5 shrink-0" aria-hidden="true" />
          <div class="min-w-0"><p class="text-sm font-medium break-words">{{ restoreTarget?.names.join('、') }}</p><p class="mt-1 text-xs text-muted leading-5">{{ tUi("新建独立目录、网络和数据副本，不覆盖原应用；默认保持副本停止。") }}</p></div>
        </div>
        <p v-if="error" class="alert-error" role="alert">{{ tUi(error) }}</p>
        <form class="space-y-3" @submit.prevent="previewRestore">
          <label class="block text-sm">{{ tUi("已存在的宿主机父目录") }}<input v-model="restoreDirectory" class="input mt-2 w-full" placeholder="/srv/restore" aria-describedby="restore-directory-help" /></label>
          <p id="restore-directory-help" class="text-xs text-muted">{{ tUi("会在此目录内创建唯一的恢复子目录，预览后可核对全部保存位置。") }}</p>
          <p v-if="restoreNeedsPreview" class="maintenance-inline-notice" role="status">{{ tUi("目录已修改，请重新校验后再确认恢复。") }}</p>
          <button class="btn-secondary" :disabled="busy || !restoreDirectory.trim()" type="submit"><RefreshCw v-if="restorePreviewing" class="h-4 w-4 animate-spin motion-reduce:animate-none" />{{ restorePreviewing ? tUi("正在校验备份…") : tUi("校验备份并预览映射") }}</button>
          <p v-if="restorePreviewing" class="text-xs text-muted" role="status">{{ tUi("正在校验备份文件并生成隔离映射，完成前不会创建恢复副本。") }}</p>
        </form>
        <template v-if="restorePlan">
          <section class="space-y-3" :aria-label='tUi("恢复路径映射")'>
            <h3 class="section-title">{{ tUi("核对恢复位置") }} <span class="maintenance-count">{{ tUi("{0} 项映射", [restorePlan.mappings.length]) }}</span></h3>
            <div class="maintenance-path"><FolderArchive class="h-4 w-4 shrink-0" aria-hidden="true" /><div><span class="block mb-1 text-xs text-muted">{{ tUi("新目录") }}</span><span>{{ restorePlan.root }}</span></div></div>
            <ul class="maintenance-mappings" :aria-label='tUi("源位置与恢复位置")'>
              <li v-for="entry in restorePlan.mappings" :key="entry.file" class="maintenance-mapping">
                <div><span class="maintenance-mapping-label">{{ tUi("源位置") }}</span><span class="maintenance-mapping-path">{{ entry.source }}</span></div>
                <ArrowRight class="maintenance-mapping-arrow h-4 w-4" aria-hidden="true" />
                <div><span class="maintenance-mapping-label">{{ tUi("恢复到") }}</span><span class="maintenance-mapping-path">{{ entry.target }}</span></div>
              </li>
            </ul>
          </section>
          <div v-if="restorePlan.blockers.length" class="alert-error" role="alert"><p class="font-medium">{{ tUi("预检未通过，请先解决以下问题") }}</p><ul class="mt-2 list-disc pl-5"><li v-for="blocker in restorePlan.blockers" :key="blocker">{{ blocker }}</li></ul></div>
          <div class="maintenance-restore-options">
            <label class="maintenance-check-option"><input v-model="restoreStart" type="checkbox" :disabled="busy || !!restorePlan.blockers.length" /><span>{{ tUi("在隔离网络中启动原先运行的服务并检查状态") }}<span class="mt-1 block text-xs text-muted leading-5">{{ tUi("默认只创建停止的副本。启动检查不代表业务恢复验收；业务 SQL / HTTP 验证请使用可靠性页面的业务恢复演练。") }}</span></span></label>
            <label class="maintenance-check-option"><input v-model="restoreConfirmed" type="checkbox" :disabled="busy || !!restorePlan.blockers.length" />{{ tUi("确认上述新目录与隔离副本范围") }}</label>
          </div>
        </template>
      </div>
      <template #footer>
        <div class="maintenance-restore-footer">
          <p id="restore-next-step" class="text-xs text-muted" role="status">{{ restorePreviewing ? tUi("正在校验，请稍候。") : !restorePlan ? tUi("先校验备份，再核对恢复位置。") : restorePlan.blockers.length ? tUi("请解决预检问题后重新校验。") : !restoreConfirmed ? tUi("核对映射并勾选确认后可执行。") : restoreStart ? tUi("将创建隔离副本并启动原先运行的服务。") : tUi("将创建隔离副本，保持停止状态。") }}</p>
          <div class="flex gap-2 shrink-0">
            <button class="btn-secondary" :disabled="busy" @click="restoreTarget = null">{{ tUi("取消") }}</button>
            <button v-if="restorePlan" class="btn-primary" :disabled="busy || !restoreConfirmed || !!restorePlan.blockers.length" aria-describedby="restore-next-step" @click="executeRestore">{{ busy && !restorePreviewing ? tUi("提交中…") : tUi("执行隔离恢复") }}</button>
          </div>
        </div>
      </template>
    </BaseModal>
    <BaseModal :show="!!updateTarget" :title='tUi("镜像检查详情")' @close="updateTarget = null">
      <div v-if="updateTarget" class="p-4 space-y-4">
        <div>
          <p class="font-medium break-all">{{ updateTarget.name }}</p>
          <p class="mt-1 text-xs text-muted break-all">{{ updateTarget.image }}</p>
        </div>
        <p class="text-sm">{{ updateDetail(updateTarget) }}</p>
        <p v-if="updates[updateTarget.id]?.checkedAt" class="text-xs text-muted"> {{ tUi("检查于 {0}", [time(updates[updateTarget.id].checkedAt)]) }}
        </p>
        <button
          v-if="updates[updateTarget.id]?.status === 'failed' && !checkingUpdates"
          class="btn-secondary"
          @click="retryUpdateTarget"
        > {{ tUi("重试") }} </button>
      </div>
    </BaseModal>
    <BaseModal
      :show="proxyOpen"
      :title='tUi("镜像检查代理")'
      :close-disabled="proxyBusy"
      @close="proxyOpen = false"
    >
      <form class="p-4 space-y-4" @submit.prevent="saveProxy">
        <label class="block text-sm"
          >{{ tUi("HTTP / HTTPS 代理地址") }} <input
            v-model="proxyDraft"
            class="input mt-2 w-full"
            :aria-label='tUi("镜像检查代理地址")'
            placeholder="http://host.docker.internal:7890"
            :disabled="proxyBusy"
          />
        </label>
        <p class="text-xs text-muted"> {{ tUi("留空表示直连。访问宿主机代理可使用 host.docker.internal；容器中的 127.0.0.1 指向面板自身。") }} </p>
        <p class="text-xs text-muted"> {{ tUi("此配置用于镜像查询及仓库授权。实际拉取镜像沿用宿主机 Docker 的网络设置。") }} </p>
        <p v-if="proxyError" class="alert-error" role="alert">{{ proxyError }}</p>
        <ul v-if="proxyTest" class="space-y-2 text-sm" role="status">
          <li
            v-for="result in proxyTest.results"
            :key="result.name"
            :class="result.ok ? 'text-accent' : 'text-amber-400'"
          >
            {{ tUi("{0}：{1} · {2} 秒", [result.name, result.ok ? tUi("授权及镜像清单读取成功") : result.message, (result.milliseconds / 1000).toFixed(1)]) }} </li>
        </ul>
        <div class="flex flex-wrap justify-end gap-2">
          <button type="button" class="btn-secondary" :disabled="proxyBusy" @click="testProxy">
            {{ proxyBusy ? tUi("处理中…") : tUi("测试连接") }}
          </button>
          <button type="submit" class="btn-primary" :disabled="proxyBusy">{{ tUi("保存并重新检查") }}</button>
        </div>
      </form>
    </BaseModal>
    <BaseModal :show="!!draft" :title='tUi("同步目标配置")' size-class="sm:max-w-2xl" @close="draft = null">
      <form v-if="draft" class="p-4 space-y-4" @submit.prevent="saveTarget">
        <div class="grid gap-4 sm:grid-cols-2">
          <label class="text-sm"
            >{{ tUi("目标名称") }}<input v-model="draft.name" class="input mt-2 w-full" required /></label
          ><label class="text-sm"
            >{{ tUi("目标类型") }}<select v-model="draft.type" class="input mt-2 w-full">
              <option value="115">{{ tUi("115 网盘（官方直连）") }}</option>
              <option value="webdav">WebDAV</option>
            </select></label
          >
        </div>
        <template v-if="draft.type === '115'"
          ><label class="block text-sm"
            >{{ tUi("115 开放平台 Client ID") }}<input
              v-model="draft.clientId"
              class="input mt-2 w-full"
              inputmode="numeric"
              required
          /></label>
          <p class="text-xs text-muted"> {{ tUi("使用你在 115 开放平台申请的应用，保存后在面板中扫码授权，不需要输入 115 密码。") }} </p></template
        >
        <template v-else
          ><label class="block text-sm"
            >{{ tUi("WebDAV 服务地址") }}<input
              v-model="draft.url"
              type="url"
              class="input mt-2 w-full"
              placeholder="https://dav.example.com/dav"
              required
          /></label>
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="text-sm"
              >{{ tUi("用户名") }}<input
                v-model="draft.user"
                class="input mt-2 w-full"
                autocomplete="off"
                required /></label
            ><label class="text-sm"
              >{{ tUi("密码 / 应用专用密码") }}<input
                v-model="draft.password"
                type="password"
                class="input mt-2 w-full"
                autocomplete="new-password"
                :placeholder="draft.authorized ? tUi(&quot;留空保留已保存密码&quot;) : ''"
            /></label></div
        ></template>
        <label class="block text-sm"
          >{{ tUi("远端保存目录") }}<input
            v-model="draft.remotePath"
            class="input mt-2 w-full"
            placeholder="/ComposeOps"
            required
        /></label>
        <label class="flex items-start gap-2 text-sm"><input v-model="draft.offsiteConfirmed" type="checkbox" class="mt-1 accent-emerald-500" />{{ tUi("确认该目标位于其他服务器或云盘，可作为自动清理的异地副本") }}</label>
        <p class="text-xs text-muted">{{ tUi("保存修改后需重新测试连接。自动同步开关在测试成功后开启。") }}</p>
        <div class="flex justify-end gap-2">
          <button class="btn-ghost" type="button" @click="draft = null">{{ tUi("取消") }}</button
          ><button class="btn-primary" type="submit" :disabled="busy">{{ tUi("保存目标") }}</button>
        </div>
      </form>
    </BaseModal>
    <BaseModal :show="!!authSession" :title='tUi("115 官方扫码授权")' @close="stopAuth">
      <div v-if="authSession" class="p-5 space-y-4 text-center">
        <img :src="authSession.qrImage" :alt='tUi("115 授权二维码")' class="mx-auto h-60 w-60 max-w-full" />
        <p class="text-sm" role="status" aria-live="polite">{{ tUi(authMessage) }}</p>
        <p class="text-xs text-muted">{{ tUi("使用 115 App 扫码并确认授权，二维码约三分钟有效。") }}</p>
        <button class="btn-secondary" @click="stopAuth">{{ tUi("关闭") }}</button>
      </div>
    </BaseModal>
    <BaseModal :show="!!syncChoice" :title='tUi("确认同步范围")' @close="syncChoice = null">
      <div v-if="syncChoice" class="p-4 space-y-4">
        <label class="block text-sm"
          >{{ tUi("同步目标") }}<select v-model="syncChoice.targetId" class="input mt-2 w-full">
            <option
              v-for="target in targets.filter((t) => t.tested)"
              :key="target.id"
              :value="target.id"
            >
              {{ target.name }}
            </option>
          </select></label
        >
        <p class="text-sm"> {{ tUi("推送 {0} 份完整备份到所选目标，包含加密配置、镜像、数据和恢复清单。本地副本保留。", [syncChoice.backupIds.length]) }} </p>
        <p class="text-xs text-muted break-all">
          {{ targets.find((t) => t.id === syncChoice.targetId)?.remotePath }}
        </p>
        <button class="btn-primary" :disabled="busy" @click="syncNow">{{ tUi("确认并开始同步") }}</button>
      </div>
    </BaseModal>
    <ConfirmDialog :show="retentionConfirm" :title='tUi("开启完整备份自动清理")'
      :message='tUi("每个应用保留最近 3 份完整备份。超出份数的本地副本将在异地内容重新校验通过后自动删除，已有旧备份也会纳入。")'
      :busy="busy" :confirm-text='tUi("确认开启")' @confirm="saveRetention(true)" @cancel="retentionConfirm = false" />
    <ConfirmDialog
      :show="!!recoverTarget"
      :title='tUi("恢复备份前运行状态")'
      :message='tUi("只启动该次备份日志中原来运行、但尚未恢复的容器，不恢复或覆盖任何备份数据。请先确认没有其他人正在操作这些容器。")'
      :busy="busy"
      :confirm-text='tUi("恢复原运行容器")'
      @cancel="recoverTarget = null"
      @confirm="recover"
    />
  </div>
</template>

<script setup>
import { msg as tUi } from '../i18n/index.js';

import FullBackupPlanPanel from '../components/resources/FullBackupPlanPanel.vue';
import { computed, onMounted, onBeforeUnmount, onActivated, onDeactivated, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Archive, ArchiveRestore, ArrowRight, ChevronDown, Download, FolderArchive, KeyRound, Layers, Plus, RefreshCw, Search, Settings2, ShieldCheck } from 'lucide-vue-next';
import { api } from '../api/client.js';
import BaseModal from '../components/common/BaseModal.vue';
import ConfirmDialog from '../components/common/ConfirmDialog.vue';
import EmptyState from '../components/common/EmptyState.vue';
import Skeleton from '../components/common/Skeleton.vue';
import OperationsCenterView from './OperationsCenterView.vue';

const tabs = [
  { id: 'containers', name: '容器运维' },
  { id: 'backups', name: '备份记录' },
  { id: 'sync', name: '同步' },
  { id: 'tasks', name: '任务记录' },
];
const route = useRoute(),
  router = useRouter();
const normalizeTab = (value) => (tabs.some((t) => t.id === value) ? value : 'containers');
const tab = ref(normalizeTab(route.query.tab));
const data = ref({ containers: [], backups: [], tasks: [], hostId: '', settings: {} });
const hasLoaded = ref(false);
const retentionConfirm = ref(false);
const targets = ref([]),
  selected = ref([]),
  query = ref(''),
  updateFilter = ref('all'),
  backupPath = ref('');
const updates = ref({});
const updateTarget = ref(null);
const proxyUrl = ref(''),
  proxyDraft = ref(''),
  proxyOpen = ref(false),
  proxyBusy = ref(false),
  proxyError = ref(''),
  proxyTest = ref(null);
watch(proxyDraft, () => {
  proxyTest.value = null;
});
const showHelpers = ref(false),
  checkingUpdates = ref(false),
  updateProgress = ref({ done: 0, total: 0 }),
  checkSummary = ref('镜像检查将在列表加载后开始');
const updateControllers = new Set();
let updateGeneration = 0,
  checksStarted = false;
const plan = ref(null),
  confirmed = ref(false),
  keySaved = ref(false),
  makeDefault = ref(false),
  planStale = ref(false);
const busy = ref(false),
  preparing = ref(false),
  loading = ref(false),
  error = ref(''),
  notice = ref(''),
  draft = ref(null),
  syncChoice = ref(null),
  recoverTarget = ref(null),
  legacyOpen = ref(false);
const authSession = ref(null),
  authMessage = ref('等待扫码');
let pollTimer,
  authTimer,
  epoch = 0,
  viewActive = false,
  disposed = false;
const expandedGroups = ref(new Set());
const collapsedSearchGroups = ref(new Set());
const maintenanceGroupKey = (container) => container.helper ? 'helper-' + container.id
  : container.projectId ? 'project-' + container.projectId : 'container-' + container.id;
const allMaintenanceGroups = computed(() => {
  const groups = new Map();
  for (const container of data.value.containers) {
    if (container.helper && !showHelpers.value) continue;
    const key = maintenanceGroupKey(container);
    if (!groups.has(key)) groups.set(key, {
      key,
      name: container.helper ? container.name : container.projectName || container.name,
      kind: container.helper ? '辅助容器' : container.projectName ? 'Compose 应用' : '独立容器',
      members: [],
    });
    groups.get(key).members.push(container);
  }
  return [...groups.values()]
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
});
const maintenanceGroups = computed(() => {
  const search = query.value.trim().toLowerCase();
  return allMaintenanceGroups.value.filter(group =>
    (updateFilter.value !== 'updatable' || group.members.some(c => updates.value[c.id]?.hasUpdate === true)) &&
    (!search || group.members.some(c =>
      [c.name, c.image, c.projectName, c.service].filter(Boolean).join(' ').toLowerCase().includes(search))));
});
watch(query, () => { collapsedSearchGroups.value = new Set(); });
function groupExpanded(group) {
  return query.value.trim() ? !collapsedSearchGroups.value.has(group.key) : expandedGroups.value.has(group.key);
}
function toggleGroup(group) {
  const target = query.value.trim() ? collapsedSearchGroups : expandedGroups;
  const next = new Set(target.value);
  if (next.has(group.key)) next.delete(group.key); else next.add(group.key);
  target.value = next;
}
function groupIds(group) { return group.members.map((c) => c.id); }
function groupReason(group) { return group.members.map(operationReason).find(Boolean) || ''; }
function groupSelected(group) { return group.members.every((c) => selected.value.includes(c.id)); }
function groupSomeSelected(group) { return group.members.some((c) => selected.value.includes(c.id)); }
function toggleGroupSelection(group, checked) {
  if (groupReason(group)) return;
  const ids = groupIds(group);
  selected.value = checked ? [...new Set([...selected.value, ...ids])] : selected.value.filter((id) => !ids.includes(id));
}
const selectedGroupCount = computed(() => new Set(selectable.value
  .filter((c) => selectedForAction.value.includes(c.id)).map(maintenanceGroupKey)).size);
function groupRuntimeLabel(group) {
  const running = group.members.filter((c) => c.state === 'running').length;
  if (running === group.members.length) return '全部运行中';
  if (!running) return group.members.every((c) => ['exited', 'created', 'stopped'].includes(c.state))
    ? '全部已停止' : '状态需关注';
  return running + ' / ' + group.members.length + ' 运行中';
}
function groupUpdateLabel(group) {
  const labels = group.members.map(updateLabel);
  const available = group.members.filter((c) => updates.value[c.id]?.hasUpdate).length;
  if (available) return available + ' 个可更新';
  if (labels.includes('检查中…')) return '检查中…';
  if (labels.includes('排队中')) return '排队中';
  if (labels.includes('检查失败')) return '检查失败';
  if (labels.every((label) => label === labels[0])) return labels[0];
  return '查看镜像状态';
}
const helperCount = computed(() => data.value.containers.filter((c) => c.helper).length);
const operationReason = (container) =>
  container.projectId && container.managed === false ? '项目尚未纳管，请先在设置中授权' : container.helper
    ? '临时辅助容器由面板管理，不参与业务备份和更新'
    : container.self
      ? '当前面板不能在自身内部完成停机备份或更新'
      : '';
const selectable = computed(() => maintenanceGroups.value.filter((group) => !groupReason(group)).flatMap((group) => group.members));
// 隐藏的选中项保留勾选，但批量动作只作用于当前筛选列表。
const selectedForAction = computed(() => selectable.value.filter(c => selected.value.includes(c.id)).map(c => c.id));
const hiddenSelectedCount = computed(() => selected.value.filter(id => !selectedForAction.value.includes(id)).length);
const hasFilters = computed(() => !!query.value.trim() || updateFilter.value !== 'all');
function resetFilters() {
  query.value = '';
  updateFilter.value = 'all';
}
const allSelected = computed(
  () => !!selectable.value.length && selectable.value.every((c) => selected.value.includes(c.id))
);
const someSelected = computed(() => selectable.value.some((c) => selected.value.includes(c.id)));
function toggleSelection(checked) {
  const ids = selectable.value.map((c) => c.id);
  selected.value = checked
    ? [...new Set([...selected.value, ...ids])]
    : selected.value.filter((id) => !ids.includes(id));
}
const canExecute = computed(
  () =>
    !!plan.value &&
    !busy.value &&
    !planStale.value &&
    !plan.value.blockers.length &&
    plan.value.coverageVerified &&
    confirmed.value &&
    keySaved.value
);
const backupBlockedReason = computed(() => {
  if (!plan.value) return '';
  if (planStale.value) return '保存路径已修改，请重新预检路径及范围。';
  if (plan.value.blockers.length || !plan.value.coverageVerified) return '预检未通过，请先解决完整范围或空间问题。';
  if (!keySaved.value) return '请先下载并单独保存恢复密钥，然后勾选确认。';
  if (!confirmed.value) return '请确认完整备份范围与停机影响后再开始。';
  return '';
});
async function load(quiet = false) {
  if (loading.value || disposed || !viewActive || document.visibilityState === 'hidden') return;
  loading.value = true;
  const current = epoch;
  try {
    const [overview, result] = await Promise.all([api.getMaintenance(), api.getSyncTargets()]);
    if (current !== epoch || disposed) return;
    data.value = overview;
    hasLoaded.value = true;
    proxyUrl.value = overview.imageCheck?.proxyUrl || '';
    selected.value = selected.value.filter((id) =>
      overview.containers.some((c) => c.id === id && !operationReason(c))
    );
    for (const id of Object.keys(updates.value)) {
      const container = overview.containers.find((c) => c.id === id);
      if (!container || updates.value[id].imageRef !== container.image) delete updates.value[id];
    }
    targets.value = result.targets;
    if (!backupPath.value) backupPath.value = overview.settings.backupPath || '';
    if (!quiet) error.value = '';
  } catch (e) {
    if (current === epoch && !disposed) error.value = e.message;
  } finally {
    if (current === epoch) loading.value = false;
  }
}
async function perform(fn) {
  if (busy.value || !viewActive) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  const current = epoch;
  try {
    await fn(() => current === epoch && !disposed);
  } catch (e) {
    if (current === epoch && !disposed) error.value = e.message;
  } finally {
    if (current === epoch) busy.value = false;
  }
}
function setTab(value) {
  tab.value = value;
  router.replace({ query: { ...route.query, tab: value } });
}
watch(tab, (value) => {
  if (value === 'containers' && !checksStarted && data.value.containers.length)
    void checkUpdates(false);
});
watch(
  () => route.query.tab,
  (value) => {
    const next = normalizeTab(value);
    if (next === tab.value) return;
    tab.value = next;
    plan.value = null;
    confirmed.value = false;
    keySaved.value = false;
  }
);
function tabKeydown(event) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const i = tabs.findIndex((t) => t.id === tab.value),
    next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : (i + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
  setTab(tabs[next].id);
  document.getElementById('maintenance-tab-' + tabs[next].id)?.focus();
}
let backupPlanRevision = 0;
function invalidatePlan() {
  backupPlanRevision++;
  planStale.value = true;
  confirmed.value = false;
}
watch(backupPath, invalidatePlan, { flush: 'sync' });
function prepare(action, ids) {
  if (busy.value) return;
  stopUpdateChecks();
  return perform(async (valid) => {
    preparing.value = true;
    const revision = backupPlanRevision;
    try {
      const result = await api.prepareMaintenance({
        action,
        containerIds: [...ids],
        backupPath: backupPath.value,
      });
      if (!valid()) return;
      if (revision !== backupPlanRevision) {
        notice.value = '目录已修改，请重新预检备份路径及范围。';
        return;
      }
      plan.value = result;
      planStale.value = false;
      confirmed.value = false;
      makeDefault.value = false;
    } finally {
      if (valid()) preparing.value = false;
    }
  });
}
function execute() {
  if (plan.value?.action !== 'backup' || !canExecute.value) return;
  return perform(async (valid) => {
    await api.executeMaintenance({
      token: plan.value.token,
      confirmed: true,
      keySaved: keySaved.value,
      makeDefault: makeDefault.value,
    });
    if (!valid()) return;
    plan.value = null;
    selected.value = [];
    notice.value = '任务已提交，完整备份执行器会独立运行。';
    setTab('tasks');
    await load(true);
  });
}
function savePath() {
  return perform(async (valid) => {
    await api.saveMaintenanceSettings(backupPath.value);
    if (valid()) {
      notice.value = '备份路径已检查并保存。';
      await load(true);
    }
  });
}
function backupUsable(backup) {
  return !['partial', 'unknown', 'deleted'].includes(backup.localState);
}
function saveRetention(enabled) {
  return perform(async (valid) => {
    const policy = await api.saveBackupRetention({ expectedHostId: data.value.hostId, enabled, confirmed: enabled });
    if (!valid()) return;
    retentionConfirm.value = false;
    Object.assign(data.value.retention, policy);
    notice.value = enabled ? '自动清理已开启，可在任务记录中查看执行结果。' : '自动清理已暂停，已提交的任务会继续完成。';
  });
}
async function refresh() {
  await load();
  if (!disposed && tab.value === 'containers' && !checkingUpdates.value) void checkUpdates(false);
}
function openProxySettings() {
  proxyDraft.value = proxyUrl.value;
  proxyError.value = '';
  proxyTest.value = null;
  proxyOpen.value = true;
}
async function testProxy() {
  if (proxyBusy.value) return;
  proxyBusy.value = true;
  proxyError.value = '';
  proxyTest.value = null;
  const current = epoch;
  try {
    const result = await api.testImageCheckProxy({ proxyUrl: proxyDraft.value.trim() });
    if (!disposed && current === epoch) proxyTest.value = result;
  } catch (e) {
    if (!disposed && current === epoch) proxyError.value = e.message;
  } finally {
    if (current === epoch) proxyBusy.value = false;
  }
}
async function saveProxy() {
  if (proxyBusy.value) return;
  proxyBusy.value = true;
  proxyError.value = '';
  const current = epoch;
  try {
    const settings = await api.saveImageCheckSettings({ proxyUrl: proxyDraft.value.trim() });
    if (disposed || current !== epoch) return;
    stopUpdateChecks();
    updates.value = {};
    proxyUrl.value = settings.proxyUrl;
    proxyOpen.value = false;
    void checkUpdates(true);
  } catch (e) {
    if (!disposed && current === epoch) proxyError.value = e.message;
  } finally {
    if (current === epoch) proxyBusy.value = false;
  }
}
function stopUpdateChecks() {
  updateGeneration++;
  for (const controller of updateControllers) controller.abort();
  updateControllers.clear();
  checkingUpdates.value = false;
  for (const item of Object.values(updates.value)) {
    if (item.status === 'checking' || item.status === 'queued') item.status = 'cancelled';
  }
  checkSummary.value = '检查已停止，已完成的结果保留；可重新检查';
}
async function checkUpdates(force = false, projectId = null) {
  if (checkingUpdates.value || disposed || !viewActive) return;
  checksStarted = true;
  const current = ++updateGeneration,
    currentEpoch = epoch;
  const valid = () => !disposed && current === updateGeneration && currentEpoch === epoch;
  const members = data.value.containers.filter(
    (c) =>
      !c.helper &&
      c.projectId &&
      c.updateCheckAvailable !== false &&
      (!projectId || c.projectId === projectId)
  );
  const queue = [...new Set(members.map((c) => c.projectId))];
  updateProgress.value = { done: 0, total: queue.length };
  if (!queue.length) {
    checkSummary.value = '没有可检查的应用，请查看各行的配置或授权提示';
    return;
  }
  checkingUpdates.value = true;
  for (const c of members) updates.value[c.id] = { status: 'queued', imageRef: c.image };
  async function worker() {
    while (valid() && queue.length) {
      const id = queue.shift(),
        projectMembers = members.filter((c) => c.projectId === id);
      const controller = new AbortController();
      updateControllers.add(controller);
      const timer = setTimeout(() => controller.abort(), 35_000);
      const writeResult = (c, item) => {
        if (
          valid() &&
          data.value.containers.some((live) => live.id === c.id && live.image === c.image)
        )
          updates.value[c.id] = { ...item, imageRef: c.image };
      };
      for (const c of projectMembers) writeResult(c, { status: 'checking' });
      try {
        const result = await api.getProjectUpdates(id, force, { signal: controller.signal });
        for (const c of projectMembers) {
          const item = result.images?.find((image) => image.service === c.service);
          writeResult(
            c,
            item
              ? {
                  ...item,
                  ...item.containers?.find((member) => member.containerId === c.id),
                  reason: item.reason,
                  checkedAt: result.checkedAt,
                }
              : {
                  status: 'unresolved',
                  reason: result.error || 'Compose 中未找到此容器对应的服务镜像',
                  checkedAt: result.checkedAt,
                }
          );
        }
      } catch (error) {
        for (const c of projectMembers)
          writeResult(c, {
            status: 'failed',
            reason: controller.signal.aborted
              ? '检查超过 35 秒，请检查镜像仓库连接后重试'
              : error.message,
          });
      } finally {
        clearTimeout(timer);
        updateControllers.delete(controller);
        if (valid()) updateProgress.value.done++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, () => worker()));
  if (!valid()) return;
  checkingUpdates.value = false;
  const results = members.map((c) => updates.value[c.id]);
  const failed = results.filter((i) => i?.status === 'failed').length;
  const available = results.filter((i) => i?.hasUpdate).length;
  checkSummary.value = `已检查 ${updateProgress.value.done} 个应用 · ${available} 个容器有更新${failed ? ` · ${failed} 个检查失败，可逐项重试` : ''}`;
}
function updateLabel(container) {
  if (container.helper) return '无需检查';
  if (!container.projectId) return '需 Compose 定义';
  if (container.updateCheckAvailable === false) return '目录不可用';
  const item = updates.value[container.id];
  if (!item) return '尚未检查';
  if (item.hasUpdate) return '可更新';
  return (
    {
      current: '已是最新',
      queued: '排队中',
      checking: '检查中…',
      cancelled: '待重新检查',
      up_to_date: '已是最新',
      pinned: '已固定',
      local_build: '本地构建',
      local_only: '本地镜像',
      not_deployed: '尚未部署',
      failed: '检查失败',
      unknown: '无法比较',
      unsupported: '需 Compose 定义',
      needs_policy: '需明确镜像策略',
      unresolved: '未解析',
    }[item.status] || '无法比较'
  );
}
function retryUpdateTarget() {
  const projectId = updateTarget.value?.projectId;
  updateTarget.value = null;
  if (projectId) void checkUpdates(true, projectId);
}
function updateDetail(container) {
  if (container.helper) return '面板临时工作容器';
  if (!container.projectId || container.updateCheckAvailable === false)
    return container.updateCheckReason || '当前节点或项目目录不支持此操作';
  const item = updates.value[container.id];
  if (item?.status === 'checking') return '正在读取配置或访问镜像仓库，单个应用最长 35 秒';
  if (item?.status === 'queued') return '等待前面的应用检查完成';
  return (
    item?.error ||
    item?.reason ||
    (item?.checkedAt ? '检查于 ' + time(item.checkedAt) : '进入页面后自动检查')
  );
}
function editTarget(target = null) {
  draft.value = target
    ? { ...target, password: '' }
    : {
        type: '115',
        name: '',
        remotePath: '/ComposeOps',
        clientId: '',
        url: '',
        user: '',
        password: '',
      };
}
function saveTarget() {
  return perform(async (valid) => {
    const d = draft.value,
      payload = {
        type: d.type,
        name: d.name,
        remotePath: d.remotePath,
        url: d.url || '',
        user: d.user || '',
        password: d.password || '',
        clientId: d.clientId || '',
        auto: false,
        offsiteConfirmed: d.offsiteConfirmed === true,
      };
    if (d.id) payload.id = d.id;
    await api.saveSyncTarget(payload);
    if (valid()) {
      draft.value = null;
      notice.value = '目标已保存，请授权并测试连接。';
      await load(true);
    }
  });
}
function testTarget(target) {
  return perform(async (valid) => {
    await api.startBackupSync({ targetId: target.id, test: true, confirmed: true });
    if (valid()) {
      notice.value = '已开始测试上传和校验，可在任务记录查看结果。';
      await load(true);
    }
  });
}
function automatic(target, auto) {
  return perform(async (valid) => {
    const result = await api.setSyncAutomatic(target.id, auto);
    if (valid()) targets.value = result.targets;
  });
}
function openSync(backup = null, target = null) {
  const available = targets.value.filter((t) => t.tested);
  if (!available.length) return;
  syncChoice.value = {
    targetId: target?.id || available[0].id,
    backupIds: backup ? [backup.id] : data.value.backups.filter(backupUsable).map((b) => b.id),
  };
}
function syncNow() {
  return perform(async (valid) => {
    await api.startBackupSync({ ...syncChoice.value, confirmed: true });
    if (valid()) {
      syncChoice.value = null;
      setTab('tasks');
      await load(true);
    }
  });
}
function stopAuth() {
  clearTimeout(authTimer);
  authSession.value = null;
}
function authorize(target) {
  return perform(async (valid) => {
    const session = await api.authorize115(target.id);
    if (!valid()) return;
    authSession.value = session;
    authMessage.value = '等待扫码';
    authTimer = setTimeout(pollAuth, 2500);
  });
}
async function pollAuth() {
  const session = authSession.value,
    current = epoch;
  if (!session || disposed) return;
  try {
    const result = await api.pollAuthorize115(session.id);
    if (disposed || current !== epoch || authSession.value?.id !== session.id) return;
    if (result.status === 'authorized') {
      stopAuth();
      notice.value = '115 授权成功，请测试连接。';
      await load(true);
      return;
    }
    if (result.status === 'expired') {
      authMessage.value = '二维码已失效，请关闭后重新授权';
      return;
    }
    authMessage.value = result.status === 'scanned' ? '已扫码，等待 115 App 确认' : '等待扫码';
    authTimer = setTimeout(pollAuth, 2500);
  } catch (e) {
    if (current === epoch && !disposed)
      authMessage.value = '授权状态读取失败，请关闭后重试：' + e.message;
  }
}
function recover() {
  return perform(async (valid) => {
    await api.recoverMaintenanceTask(recoverTarget.value.id);
    if (valid()) {
      recoverTarget.value = null;
      await load(true);
    }
  });
}
function resetContext() {
  expandedGroups.value = new Set();
  collapsedSearchGroups.value = new Set();
  preparing.value = false;
  stopUpdateChecks();
  checksStarted = false;
  epoch++;
  loading.value = false;
  busy.value = false;
  hasLoaded.value = false;
  restorePreviewing.value = false;
  data.value = { containers: [], tasks: [], backups: [], settings: {} };
  targets.value = [];
  selected.value = [];
  updates.value = {};
  updateTarget.value = null;
  restoreTarget.value = null; restorePlan.value = null;
  backupPath.value = '';
  plan.value = null;
  confirmed.value = false;
  keySaved.value = false;
  recoverTarget.value = null;
  retentionConfirm.value = false;
  draft.value = null;
  syncChoice.value = null;
  stopAuth();
  proxyOpen.value = false;
  proxyBusy.value = false;
  proxyUrl.value = '';
  error.value = '';
  notice.value = '';
}
function hostChanged() {
  query.value = '';
  updateFilter.value = 'all';
  resetContext();
  const current = epoch;
  void load().then(() => {
    if (current === epoch && viewActive && tab.value === 'containers') void checkUpdates(false);
  });
}
function bytes(n) {
  if (!n) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
  return (n / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + units[i];
}
function time(value) {
  return value ? new Date(value).toLocaleString() : '—';
}
function stateLabel(state) {
  return (
    {
      running: '运行中',
      exited: '已停止',
      paused: '已暂停',
      restarting: '重启中',
      created: '未启动',
    }[state] || state
  );
}
function taskLabel(state) {
  return (
    { running: '执行中', success: '已完成', failed: '失败', interrupted: '中断待核对' }[state] ||
    state
  );
}
function actionLabel(action) {
  return (
    { backup: '完整备份', restore: '隔离恢复', sync: '远端同步', recovery: '恢复原运行状态', retention: '旧备份清理' }[
      action
    ] || action
  );
}
function activate() {
  if (pollTimer || disposed) return;
  viewActive = true;
  const current = epoch;
  void load().then(() => { if (current === epoch && viewActive && tab.value === 'containers') void checkUpdates(false); });
  window.addEventListener('composeops:host-changed', hostChanged);
  document.addEventListener('visibilitychange', refreshOnVisible);
  pollTimer = setInterval(() => { void load(true); }, 5000);
}
function refreshOnVisible() { if (document.visibilityState === 'visible' && viewActive) void load(true); }
function deactivate() {
  viewActive = false;
  resetContext();
  clearInterval(pollTimer); pollTimer = null; clearTimeout(authTimer);
  window.removeEventListener('composeops:host-changed', hostChanged);
  document.removeEventListener('visibilitychange', refreshOnVisible);
}
onMounted(activate);
onActivated(activate);
onDeactivated(deactivate);
onBeforeUnmount(() => { deactivate(); disposed = true; });
const scopeVisible = ref(false);
const restoreTarget = ref(null), restoreDirectory = ref(''), restorePlan = ref(null), restoreStart = ref(false), restoreConfirmed = ref(false);
const restorePreviewing = ref(false), restoreNeedsPreview = ref(false);
let restorePlanRevision = 0;
watch([restoreDirectory, restoreTarget], ([, target], [, previousTarget]) => {
  restorePlanRevision++;
  restoreNeedsPreview.value = target === previousTarget && !!target && (restoreNeedsPreview.value || !!restorePlan.value || restorePreviewing.value);
  restorePlan.value = null;
  restoreConfirmed.value = false;
  restoreStart.value = false;
}, { flush: 'sync' });
function openRestore(backup) {
  error.value = ''; restoreTarget.value = backup; restorePlan.value = null; restoreConfirmed.value = false; restoreStart.value = false;
}
function previewRestore() {
  if (!restoreTarget.value || !restoreDirectory.value.trim()) return;
  return perform(async valid => {
    restorePreviewing.value = true;
    try {
      const revision = restorePlanRevision;
      const result = await api.prepareFullRestore({ backupId: restoreTarget.value.id, destination: restoreDirectory.value, expectedHostId: data.value.hostId });
      if (!valid()) return;
      if (revision !== restorePlanRevision) {
        notice.value = '目录已修改，请重新校验备份并预览映射。';
        error.value = notice.value;
        return;
      }
      restorePlan.value = result; restoreConfirmed.value = false; restoreNeedsPreview.value = false;
    } finally {
      if (valid()) restorePreviewing.value = false;
    }
  });
}
function executeRestore() {
  if (!restoreConfirmed.value || !restorePlan.value || restorePlan.value.blockers.length) return;
  return perform(async valid => {
    await api.executeFullRestore({ token: restorePlan.value.token, confirmed: true, start: restoreStart.value });
    if (valid()) { restoreTarget.value = null; setTab('tasks'); await load(true); }
  });
}

</script>

<style scoped>
:global(.modal.maintenance-restore-modal) { display: flex; flex-direction: column; overflow: hidden; }
:global(.maintenance-restore-modal > .modal-header), :global(.maintenance-restore-modal > footer) { flex-shrink: 0; }
.maintenance-section-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.maintenance-count { margin-left: 6px; padding: 2px 7px; border: 1px solid var(--line-strong); border-radius: 6px; color: var(--text-soft); font-size: 12px; font-weight: 400; white-space: nowrap; }
.maintenance-settings-summary { display: flex; align-items: center; justify-content: space-between; gap: 8px 20px; flex-wrap: wrap; cursor: pointer; font-size: 13px; list-style: none; }
.maintenance-settings-summary::after { content: '+'; color: var(--text-soft); font-size: 18px; }
details[open] > .maintenance-settings-summary::after { content: '−'; }
.maintenance-settings-summary > .text-muted { margin-left: auto; }
.maintenance-settings-grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); gap: 24px; border-top: 1px solid var(--line-strong); padding-top: 20px; margin-top: 16px; }
.maintenance-backup-card { border-radius: 12px; }
.maintenance-verified { display: inline-flex; align-items: center; gap: 6px; border: 1px solid light-dark(#b9ddce, #2f594a); background: light-dark(#edf8f2, #182b25); color: light-dark(#116444, #92e0ba); border-radius: 6px; padding: 5px 8px; font-size: 12px; white-space: nowrap; }
.maintenance-path { display: flex; align-items: flex-start; gap: 9px; min-width: 0; padding: 12px; border-radius: 8px; border: 1px solid var(--line-strong); background: rgb(var(--ui-panel-rgb) / .45); color: var(--text-soft); font-size: 12px; overflow-wrap: anywhere; }
.maintenance-path > :last-child { min-width: 0; }
.maintenance-backup-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.maintenance-backup-actions > p { margin-left: auto; }
.maintenance-text-action { padding: 6px 2px; color: light-dark(#1d4ed8, #93c5fd); text-decoration: underline; text-underline-offset: 3px; }
.maintenance-restore-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 0 0 16px; border-bottom: 1px solid var(--line-strong); font-size: 12px; color: var(--text-soft); }
.maintenance-restore-steps li { display: flex; align-items: center; gap: 8px; }
.maintenance-restore-steps li > span { display: grid; place-items: center; width: 24px; height: 24px; flex: none; border: 1px solid var(--line-strong); border-radius: 50%; font-size: 12px; }
.maintenance-restore-steps .is-current { color: var(--text-bright); font-weight: 600; }
.maintenance-restore-steps .is-current > span { background: var(--color-accent); color: white; border-color: var(--color-accent); }
.maintenance-restore-context { display: flex; align-items: flex-start; gap: 12px; }
.maintenance-restore-context > svg { color: var(--color-status-ok); margin-top: 2px; }
.maintenance-mappings { display: grid; gap: 8px; }
.maintenance-mapping { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: start; gap: 12px; padding: 12px; border: 1px solid var(--line-strong); border-radius: 8px; }
.maintenance-mapping-label { display: block; font-size: 11px; color: var(--text-faint); margin-bottom: 5px; }
.maintenance-mapping-path { font-family: ui-monospace, monospace; font-size: 12px; color: var(--text-soft); overflow-wrap: anywhere; }
.maintenance-mapping-arrow { color: var(--text-faint); align-self: center; }
.maintenance-restore-options { display: grid; gap: 10px; }
.maintenance-check-option { display: flex; align-items: flex-start; gap: 10px; padding: 12px; border: 1px solid var(--line-strong); border-radius: 8px; font-size: 13px; cursor: pointer; }
.maintenance-check-option:has(input:checked) { border-color: var(--color-accent); background: rgb(var(--ui-panel-rgb) / .6); }
.maintenance-check-option:has(input:disabled) { cursor: default; }
.maintenance-check-option input { flex: none; margin-top: 3px; }
.maintenance-inline-notice { border-left: 3px solid var(--color-accent); padding: 8px 12px; background: rgb(var(--ui-panel-rgb) / .6); font-size: 12px; color: var(--text-soft); }
.maintenance-restore-footer { display: flex; width: 100%; justify-content: space-between; align-items: center; gap: 12px; }
.maintenance-backup-settings summary:focus-visible, .maintenance-text-action:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 4px; border-radius: 4px; }
@media (max-width: 639px) {
  .maintenance-settings-grid { grid-template-columns: minmax(0, 1fr); gap: 20px; }
  .maintenance-settings-summary > .text-muted { flex-basis: 100%; order: 1; margin-left: 0; }
  .maintenance-settings-summary::after { margin-left: auto; }
  .maintenance-backup-actions > p { flex-basis: 100%; margin-left: 0; }
  .maintenance-restore-footer { flex-direction: column; align-items: stretch; }
  .maintenance-restore-footer > div { justify-content: flex-end; }
  .maintenance-mapping { grid-template-columns: minmax(0, 1fr); gap: 6px; }
  .maintenance-mapping-arrow { transform: rotate(90deg); }
  .maintenance-restore-steps { gap: 4px; }
  .maintenance-restore-steps li { gap: 5px; }
}
.maintenance-filters { flex-wrap: wrap; }
.maintenance-filters .search-field { flex: 1 1 260px; }
@media (max-width: 639px) {
  .maintenance-filters .search-field { flex: 0 0 auto; width: 100%; }
}
.maintenance-check-summary {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px 20px;
  font-size: 13px;
  color: var(--text-soft);
}
.maintenance-groups { display: grid; gap: 12px; }
.maintenance-group {
  min-width: 0;
  overflow: hidden;
  border: 1px solid rgb(var(--ui-line-rgb) / .23);
  border-radius: 12px;
  background: rgb(var(--ui-panel-rgb));
}
.maintenance-group-expanded { border-color: rgb(37 99 235 / .36); }
.maintenance-group.maintenance-selected { border-color: var(--color-accent); }
.maintenance-group-header { display: flex; align-items: center; gap: 16px; padding: 14px 18px; }
.maintenance-group-header > input { flex: none; }
.maintenance-group-toggle { display: flex; flex: 1; min-width: 0; align-items: center; gap: 12px; text-align: left; }
.maintenance-group-icon { flex: none; color: var(--color-accent); }
.maintenance-group-identity { display: grid; flex: 1; min-width: 0; gap: 4px; }
.maintenance-group-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 600; color: var(--text-bright); }
.maintenance-group-summary { display: grid; justify-items: end; flex: none; gap: 4px; font-size: 13px; white-space: nowrap; }
.maintenance-group-chevron { flex: none; color: var(--text-faint); transition: transform 150ms; }
.maintenance-group :is(button, input):focus-visible { outline: 2px solid var(--color-accent); outline-offset: 3px; }
.maintenance-table-wrap { min-width: 0; border-top: 1px solid rgb(var(--ui-line-rgb) / .23); }
.maintenance-table { table-layout: fixed; width: 100%; }
.maintenance-col-update { width: 156px; }
.maintenance-table th { white-space: nowrap; }
.maintenance-table td { font-family: inherit; padding-block: 12px; height: 66px; }
.maintenance-container-name, .maintenance-container-image { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.maintenance-container-name { font-size: 13px; font-weight: 500; color: var(--text-bright); }
.maintenance-container-image { font-size: 12px; margin-top: 3px; }
.maintenance-status-heading, .maintenance-status-cell { text-align: right; }
.maintenance-state { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; white-space: nowrap; }
.maintenance-running { color: light-dark(#087552, #76d8b0); }
.maintenance-state-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.maintenance-update-label { background: none; border: 0; padding: 0; font: inherit; font-size: 13px; min-height: 24px; text-align: right; white-space: nowrap; }
.maintenance-update-label:hover { text-decoration: underline; text-underline-offset: 3px; }
.maintenance-update-cell { display: grid; justify-items: end; gap: 3px; }
.maintenance-row-actions { display: flex; flex-wrap: nowrap; align-items: center; gap: 10px; }
.maintenance-row-actions button { flex: none; min-width: 62px; min-height: 36px; white-space: nowrap; }
@media (max-width: 640px) {
  .maintenance-group-header { display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 12px; padding: 14px 12px; }
  .maintenance-group-header > input { margin: 0; }
  .maintenance-group-toggle { gap: 8px; }
  .maintenance-group-icon { display: none; }
  .maintenance-group-summary { font-size: 12px; }
  .maintenance-group-name { font-size: 13px; }
  .maintenance-row-actions { grid-column: 2; justify-content: flex-end; }
  .maintenance-table thead, .maintenance-table colgroup { display: none; }
  .maintenance-table, .maintenance-table tbody { display: block; }
  .maintenance-table tbody tr { display: grid; gap: 8px; padding: 12px; border-top: 1px solid rgb(var(--ui-line-rgb) / .17); }
  .maintenance-table tbody tr:first-child { border-top: 0; }
  .maintenance-table td { display: block; min-width: 0; height: auto; padding: 0; border: 0; }
  .maintenance-update-cell { display: flex; justify-content: space-between; align-items: center; }
}
@media (prefers-reduced-motion: reduce) { .maintenance-group-chevron { transition: none; } }
</style>

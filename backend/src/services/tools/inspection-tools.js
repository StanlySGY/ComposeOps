/**
 * 巡检域工具注册(inspection.run / inspection.status)。
 * 让 Agent 可以在对话里直接发起一次全系统只读巡检 —— 结果落库(inspections),
 * 返回压缩版报告给 LLM,避免把完整 findings 灌进上下文。
 */
import { runInspection, getInspectionOverview, GRADE_LABELS } from '../inspection.js';
import { saveInspectionSchedule } from '../inspection.js';
import { getNotificationConfig, sendNotification } from '../notifications.js';

export function registerInspectionTools(agent) {
  agent
    .registerTool('inspection.run', {
      description: '执行一次全系统只读巡检(容器状态/磁盘/内存/备份时效/项目纳管),返回评分、结论与建议动作;不执行任何变更',
      category: 'diagnostic',
      requiredPermission: 'readonly',
      confirmationRequired: false,
      requiresProject: false,
      parameters: { type: 'object', properties: {}, additionalProperties: true },
      execute: async () => {
        const report = await runInspection({ source: 'agent' });
        const findingsByLevel = (level) => report.findings.filter((item) => item.level === level);
        return {
          scope: 'host',
          score: report.score,
          grade: report.grade,
          gradeLabel: GRADE_LABELS[report.grade] || report.grade,
          summary: report.summary,
          criticals: findingsByLevel('critical').map((item) => ({ title: item.title, detail: item.detail, advice: item.advice, tool: item.tool })),
          warnings: findingsByLevel('warning').map((item) => ({ title: item.title, detail: item.detail, advice: item.advice, tool: item.tool })),
          infos: findingsByLevel('info').map((item) => ({ title: item.title, detail: item.detail })),
          predictions: report.predictions,
          stats: report.stats,
          note: '以上为只读巡检结论;带 tool 的建议可以通过对应工具或交给用户确认后执行。',
        };
      },
    })
    .registerTool('inspection.status', {
      description: '查看巡检配置(自动巡检开关/间隔/上次执行时间)与最近一次巡检摘要(只读)',
      category: 'diagnostic',
      requiredPermission: 'readonly',
      confirmationRequired: false,
      requiresProject: false,
      parameters: { type: 'object', properties: {}, additionalProperties: true },
      execute: async () => {
        const overview = getInspectionOverview(3);
        const latest = overview.latest;
        return {
          schedule: overview.schedule,
          latest: latest
            ? { score: latest.score, grade: latest.grade, gradeLabel: GRADE_LABELS[latest.grade] || latest.grade, summary: latest.summary, createdAt: latest.createdAt }
            : null,
          note: '开启自动巡检后,系统会按间隔周期执行并在巡检页展示;最近一次完整报告可在巡检页查看。',
        };
      },
    })
    .registerTool('inspection.schedule', {
      description: '配置自动巡检计划：设置执行间隔和开关。启用后系统按间隔周期执行巡检并生成报告',
      category: 'maintenance',
      requiredPermission: 'admin',
      confirmationRequired: true,
      requiresProject: false,
      parameters: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean', description: '是否启用自动巡检' },
          intervalMinutes: { type: 'integer', minimum: 5, maximum: 10080, description: '巡检间隔（分钟），最少 5 分钟' },
        },
        required: ['enabled'],
      },
      execute: async (params) => saveInspectionSchedule({ enabled: params.enabled, intervalMinutes: params.intervalMinutes }),
    })
    .registerTool('inspection.report', {
      description: '执行巡检并生成结构化报告，可选通过已配置的通知渠道发送。适合定期或事件驱动的主动巡检场景',
      category: 'diagnostic',
      requiredPermission: 'admin',
      confirmationRequired: false,
      requiresProject: false,
      parameters: {
        type: 'object',
        properties: {
          notify: { type: 'boolean', description: '是否通过通知渠道发送报告（默认 false）' },
        },
      },
      execute: async (params) => {
        const report = await runInspection({ source: 'agent_report' });
        const findingsByLevel = (level) => report.findings.filter((item) => item.level === level);
        const result = {
          score: report.score,
          grade: report.grade,
          gradeLabel: GRADE_LABELS[report.grade] || report.grade,
          summary: report.summary,
          criticals: findingsByLevel('critical').length,
          warnings: findingsByLevel('warning').length,
          infos: findingsByLevel('info').length,
          stats: report.stats,
        };
        if (params.notify) {
          const config = getNotificationConfig(false);
          if (config.enabled) {
            const msg = `[巡检报告] 评分 ${report.score}/${report.grade} — ${report.summary}
Critical: ${result.criticals}, Warning: ${result.warnings}`;
            try { await sendNotification('ComposeOps 巡检报告', msg, config); result.notified = true; } catch (e) { result.notified = false; result.notifyError = e.message; }
          } else { result.notified = false; result.notifyNote = '通知功能未启用'; }
        }
        return result;
      },
    })

}
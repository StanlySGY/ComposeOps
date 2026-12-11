/**
 * GitOps drift 域工具注册(gitops.drift)。
 * 只读:扫描每个 GitOps 仓库的生产状态与 Git 远端的漂移
 * (未提交改动 / 落后远端 / detached HEAD),并给出修复建议。
 * 修复(changes/rollback/sync)走现有确认门,这里不执行任何变更。
 */
import { planAllRepoDrift } from '../gitops-drift.js';
import { listGitOpsRepos, syncGitOpsRepo, rollbackGitOpsRepo, getGitOpsHistory } from '../gitops.js';

export function registerGitopsTools(agent) {
  agent
    .registerTool('gitops.drift', {
      description: '只读扫描全部 GitOps 仓库:生产 Compose/.env 与 Git 远端的漂移(未提交改动、落后远端、detached HEAD),返回逐仓库结论与修复建议;不执行任何变更',
      category: 'diagnostic',
      requiredPermission: 'readonly',
      confirmationRequired: false,
      requiresProject: false,
      parameters: { type: 'object', properties: {}, additionalProperties: true },
      execute: async () => {
        const results = await planAllRepoDrift();
        return {
          scope: 'gitops',
          summary: results.map((item) => `${item.repoName}:${item.summary}`).join('\n'),
          repos: results.map((item) => ({
            repoId: item.repoId,
            repoName: item.repoName,
            status: item.status,
            behind: item.behind,
            detached: item.detached,
            branch: item.branch || '',
            drifts: item.drifts,
            summary: item.summary,
            repairs: item.repairs,
          })),
          note: '以上为只读漂移扫描;需要执行同步/回滚/提交时请给出具体动作,系统会在确认后执行。',
        };
      },
    })
    .registerTool('gitops.list', {
      description: '列出所有已配置的 GitOps 仓库及其同步状态（只读）',
      category: 'diagnostic',
      requiredPermission: 'readonly',
      confirmationRequired: false,
      requiresProject: false,
      parameters: { type: 'object', properties: {}, additionalProperties: true },
      execute: async () => ({ repositories: listGitOpsRepos() }),
    })
    .registerTool('gitops.sync', {
      description: '手动同步指定 GitOps 仓库：拉取远端最新代码并更新本地部署。需要确认',
      category: 'maintenance',
      requiredPermission: 'admin',
      confirmationRequired: true,
      requiresProject: false,
      parameters: {
        type: 'object',
        properties: {
          repoId: { type: 'string', description: 'GitOps 仓库 ID（gitops.list 返回）' },
        },
        required: ['repoId'],
      },
      execute: async (params) => syncGitOpsRepo(params.repoId),
    })
    .registerTool('gitops.rollback', {
      description: '将 GitOps 仓库回滚到指定 commit。需要确认，操作不可逆',
      category: 'maintenance',
      requiredPermission: 'admin',
      confirmationRequired: true,
      requiresProject: false,
      parameters: {
        type: 'object',
        properties: {
          repoId: { type: 'string', description: 'GitOps 仓库 ID' },
          commitHash: { type: 'string', minLength: 7, maxLength: 40, description: '目标 commit hash（至少 7 位）' },
        },
        required: ['repoId', 'commitHash'],
      },
      execute: async (params) => rollbackGitOpsRepo(params.repoId, params.commitHash),
    })
    .registerTool('gitops.history', {
      description: '查看 GitOps 仓库的 Git 提交历史（只读）',
      category: 'diagnostic',
      requiredPermission: 'readonly',
      confirmationRequired: false,
      requiresProject: false,
      parameters: {
        type: 'object',
        properties: {
          repoId: { type: 'string', description: 'GitOps 仓库 ID' },
          limit: { type: 'integer', minimum: 1, maximum: 100, description: '返回条数（默认 20）' },
        },
        required: ['repoId'],
      },
      execute: async (params) => getGitOpsHistory(params.repoId, params.limit),
    })

}
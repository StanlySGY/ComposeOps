import { notifyAuthRevoked } from './auth-revocations.js';
import Database from './sqlite.js';
import { installAccountsSchema } from './accounts-schema.js';
import { installAgentRunsSchema } from './agent-runs-schema.js';
import { chmodSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { createHash, randomUUID } from 'node:crypto';
import { isSensitiveKey } from './redaction.js';
import { redactSecretValue } from './secret-redactor.js';
import { installSreObservabilitySchema } from './sre-observability-schema.js';
import { installSreAnalysisSchema } from './sre-analysis-schema.js';
import { installSreBusinessSchema } from './sre-business-schema.js';
import { installSreOnboardingSchema } from './sre-onboarding-schema.js';
import { installStorageBudgetSchema } from './storage-budget-schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DB_PATH = process.env.DB_PATH || path.join(__dirname, '../../data/opsdash.db');

// 父目录可能不存在(CI fresh checkout / 首次运行):better-sqlite3 只建文件不建目录。
mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
chmodSync(DB_PATH, 0o600);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// 建表：平台配置（KV）与 AI 对话历史
db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    role       TEXT NOT NULL,          -- user | assistant | system
    content    TEXT NOT NULL,
    context    TEXT,                    -- JSON: 关联的日志/compose 文件等上下文标记
    session_id INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS ai_sessions (
    session_id INTEGER PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS ai_memories (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    memory_key TEXT NOT NULL UNIQUE,
    value      TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT 'conversation',
    confidence TEXT NOT NULL DEFAULT 'medium',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ai_memories_updated ON ai_memories(updated_at);

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS project_preferences (
    project_id TEXT PRIMARY KEY,
    managed INTEGER NOT NULL DEFAULT 0,
    mount_enabled INTEGER NOT NULL DEFAULT 0,
    favorite INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS custom_compose_projects (
    project_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    project_name TEXT NOT NULL,
    working_dir TEXT NOT NULL,
    compose_file TEXT NOT NULL,
    owner TEXT NOT NULL DEFAULT 'Personal',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_custom_compose_projects_host ON custom_compose_projects(host_id);

  CREATE TABLE IF NOT EXISTS compose_backups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    file_path TEXT NOT NULL,
    content TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT 'save',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS operation_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT,
    project_name TEXT,
    action TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS alert_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    key        TEXT NOT NULL DEFAULT '',
    title      TEXT NOT NULL DEFAULT '',
    detail     TEXT NOT NULL DEFAULT '',
    priority   TEXT NOT NULL DEFAULT 'warning',
    target     TEXT,
    read       INTEGER NOT NULL DEFAULT 0,
    muted      INTEGER NOT NULL DEFAULT 0,
    logs       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_alert_events_created ON alert_events(created_at);

  CREATE TABLE IF NOT EXISTS background_jobs (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    action TEXT NOT NULL,
    status TEXT NOT NULL,
    total INTEGER NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    started_at TEXT,
    finished_at TEXT
  );

  CREATE TABLE IF NOT EXISTS background_job_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL REFERENCES background_jobs(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    project_name TEXT NOT NULL,
    status TEXT NOT NULL,
    output TEXT NOT NULL DEFAULT '',
    exit_code INTEGER,
    started_at TEXT,
    finished_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_background_job_items_job ON background_job_items(job_id, id);

  CREATE TABLE IF NOT EXISTS agent_plans (
    id TEXT PRIMARY KEY,
    session_id INTEGER NOT NULL DEFAULT 0,
    user_message TEXT NOT NULL,
    plan_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    result_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    executed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS agent_executions (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES agent_plans(id) ON DELETE CASCADE,
    tool_name TEXT NOT NULL,
    parameters TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    result TEXT,
    error TEXT,
    duration_ms INTEGER,
    parameters_hash TEXT,
    confirmation_status TEXT NOT NULL DEFAULT 'not_required',
    confirmed_by TEXT,
    confirmed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS performance_baselines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL DEFAULT '',
    snapshot TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_agent_plans_session ON agent_plans(session_id);
  CREATE INDEX IF NOT EXISTS idx_agent_executions_plan ON agent_executions(plan_id);
`);

/**
 * 迁移清单。序号即目标 user_version,必须单调递增且只追加,不要修改已发布的条目。
 *
 * 历史库在引入版本号之前就已经通过 PRAGMA table_info 探测补齐了这些列,
 * 且它们的 user_version 仍是 0,因此每条迁移都必须保持幂等:
 * 加列前先探测,已存在就跳过,重放时不会因重复列而失败。
 */
const MIGRATIONS = [
  {
    version: 1,
    name: '项目纳管白名单与会话/告警/Agent 反馈列',
    up(database) {
      addColumn(database, 'project_preferences', 'managed', 'INTEGER NOT NULL DEFAULT 0');
      addColumn(database, 'project_preferences', 'mount_enabled', 'INTEGER NOT NULL DEFAULT 0');
      addColumn(database, 'ai_history', 'session_id', 'INTEGER NOT NULL DEFAULT 0');
      addColumn(database, 'alert_events', 'logs', "TEXT NOT NULL DEFAULT ''");
      addColumn(database, 'agent_plans', 'rating', 'INTEGER');
      addColumn(database, 'agent_plans', 'feedback_text', "TEXT NOT NULL DEFAULT ''");
      addColumn(database, 'agent_plans', 'feedback_at', 'TEXT');
    },
  },
  {
    version: 2,
    name: 'Agent 执行状态追踪列',
    up(database) {
      addColumn(database, 'agent_plans', 'progress_stage', 'TEXT');
      addColumn(database, 'agent_plans', 'progress_percent', 'INTEGER DEFAULT 0');
      addColumn(database, 'agent_plans', 'current_step_index', 'INTEGER DEFAULT 0');
      addColumn(database, 'agent_plans', 'updated_at', 'TEXT');
    },
  },
  {
    version: 3,
    name: 'Agent 上下文持久化(projectId/containerId)',
    up(database) {
      addColumn(database, 'agent_plans', 'project_id', 'TEXT');
      addColumn(database, 'agent_plans', 'container_id', 'TEXT');
    },
  },
  {
    version: 4,
    name: '容器资源指标历史记录',
    up(database) {
      // Agent 审计列与指标表同批迁移,兼容测试/历史库中缺失执行表的情况。
      const hasExecutionTable = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_executions'").get();
      if (hasExecutionTable) {
        addColumn(database, 'agent_executions', 'parameters_hash', 'TEXT');
        addColumn(database, 'agent_executions', 'confirmation_status', "TEXT NOT NULL DEFAULT 'not_required'");
      }
      database.exec(`
        CREATE TABLE IF NOT EXISTS container_metrics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          container_id TEXT NOT NULL,
          metric_type TEXT NOT NULL,
          value REAL NOT NULL,
          value_json TEXT,
          unit TEXT,
          timestamp INTEGER NOT NULL,
          created_at TEXT DEFAULT (datetime('now'))
        )
      `);
      database.exec(`CREATE INDEX IF NOT EXISTS idx_metrics_container_time ON container_metrics(container_id, timestamp DESC)`);
      database.exec(`CREATE INDEX IF NOT EXISTS idx_metrics_type_time ON container_metrics(metric_type, timestamp DESC)`);
    },
  },
  {
    version: 5,
    name: '数据卷备份记录',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS volume_backups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id TEXT NOT NULL,
          project_name TEXT NOT NULL,
          volume TEXT NOT NULL,
          file TEXT NOT NULL,
          bytes INTEGER DEFAULT 0,
          host TEXT NOT NULL DEFAULT 'local',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      database.exec(`CREATE INDEX IF NOT EXISTS idx_volume_backups_project ON volume_backups(project_id, created_at DESC)`);
    },
  },
  {
    version: 6,
    name: '巡检报告与容量预测样本',
    up(database) {
      // 每条巡检都落一行:既是报告历史,也是容量预测的采样点(disk_used/disk_total)。
      database.exec(`
        CREATE TABLE IF NOT EXISTS inspections (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source TEXT NOT NULL DEFAULT 'manual',
          score INTEGER NOT NULL DEFAULT 100,
          grade TEXT NOT NULL DEFAULT 'healthy',
          findings_json TEXT NOT NULL DEFAULT '[]',
          predictions_json TEXT NOT NULL DEFAULT '[]',
          summary TEXT NOT NULL DEFAULT '',
          stats_json TEXT NOT NULL DEFAULT '{}',
          disk_used INTEGER,
          disk_total INTEGER,
          duration_ms INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      database.exec(`CREATE INDEX IF NOT EXISTS idx_inspections_created ON inspections(created_at DESC)`);
    },
  },
  {
    version: 7,
    name: '统一资产模型(CMDB)',
    up(database) {
      // 统一资产:Host/Project/Container/Volume/Network 等全部收敛为 asset 实体。
      database.exec(`
        CREATE TABLE IF NOT EXISTS assets (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,               -- host | project | container | volume | network | service
          name TEXT NOT NULL,
          display_name TEXT NOT NULL DEFAULT '',
          host_id TEXT NOT NULL DEFAULT 'local',
          status TEXT NOT NULL DEFAULT 'unknown', -- online | offline | running | stopped | unknown
          properties TEXT NOT NULL DEFAULT '{}',
          tags TEXT NOT NULL DEFAULT '[]',
          owner TEXT NOT NULL DEFAULT '',
          environment TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'manual', -- manual | scanner | docker
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_assets_kind ON assets(kind);
        CREATE INDEX IF NOT EXISTS idx_assets_host ON assets(host_id);
        CREATE INDEX IF NOT EXISTS idx_assets_name ON assets(name);

        CREATE TABLE IF NOT EXISTS asset_relations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
          target_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
          relation TEXT NOT NULL,           -- depends_on | runs_on | owns | contains | connects_to
          properties TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_asset_relations_source ON asset_relations(source_id);
        CREATE INDEX IF NOT EXISTS idx_asset_relations_target ON asset_relations(target_id);
      `);
    },
  },
  {
    version: 8,
    name: '统一事件中心(event_records)',
    up(database) {
      // 统一事件流:告警/巡检/部署/回滚/Agent/GitOps 全部进入同一张表,作为时间线与事件中心的单一事实来源。
      database.exec(`
        CREATE TABLE IF NOT EXISTS event_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_type TEXT NOT NULL DEFAULT 'alert', -- alert | inspection | deployment | rollback | agent | gitops | workflow | system
          source TEXT NOT NULL DEFAULT 'system',
          title TEXT NOT NULL DEFAULT '',
          detail TEXT NOT NULL DEFAULT '',
          severity TEXT NOT NULL DEFAULT 'info',     -- info | warning | danger
          status TEXT NOT NULL DEFAULT 'open',       -- open | acknowledged | resolved | closed
          asset_id TEXT,
          asset_name TEXT NOT NULL DEFAULT '',
          payload TEXT NOT NULL DEFAULT '{}',
          read INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_event_records_created ON event_records(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_event_records_type ON event_records(event_type);
        CREATE INDEX IF NOT EXISTS idx_event_records_asset ON event_records(asset_id);
      `);
    },
  },
  {
    version: 9,
    name: '工作流引擎(workflow_definitions/instances/steps)',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS workflow_definitions (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          trigger_type TEXT NOT NULL DEFAULT 'manual', -- manual | cron | event
          trigger_config TEXT NOT NULL DEFAULT '{}',
          nodes TEXT NOT NULL DEFAULT '[]',            -- JSON: 节点编排(trigger/condition/agent/approval/action/verify)
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS workflow_instances (
          id TEXT PRIMARY KEY,
          definition_id TEXT NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
          name TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending', -- pending | running | waiting_approval | success | failed | cancelled
          current_node TEXT NOT NULL DEFAULT '',
          context TEXT NOT NULL DEFAULT '{}',
          result TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          started_at TEXT,
          finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_workflow_instances_def ON workflow_instances(definition_id);
        CREATE INDEX IF NOT EXISTS idx_workflow_instances_status ON workflow_instances(status);

        CREATE TABLE IF NOT EXISTS workflow_steps (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          instance_id TEXT NOT NULL REFERENCES workflow_instances(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL DEFAULT '',
          node_type TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending', -- pending | running | waiting_approval | success | failed | skipped
          input TEXT NOT NULL DEFAULT '{}',
          output TEXT NOT NULL DEFAULT '{}',
          error TEXT NOT NULL DEFAULT '',
          started_at TEXT,
          finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_workflow_steps_instance ON workflow_steps(instance_id, id);
      `);
    },
  },
  {
    version: 10,
    name: 'Transcript 双视图:ai_sessions 记录压缩分界点',
    up(database) {
      addColumn(database, 'ai_sessions', 'compacted_before_id', 'INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 11,
    name: 'OneSSH-style ops memory: scope banks, importance, veracity, recall_count, compact_summary',
    up(database) {
      // 1. 新表:带 scope/project/host 银行 + 重要度 + veracity + 召回计数
      database.exec(`
        CREATE TABLE IF NOT EXISTS ai_memories_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          scope TEXT NOT NULL DEFAULT 'global',
          scope_id TEXT NOT NULL DEFAULT '',
          memory_key TEXT NOT NULL,
          value TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'conversation',
          confidence TEXT NOT NULL DEFAULT 'medium',
          importance REAL NOT NULL DEFAULT 0.5,
          veracity TEXT NOT NULL DEFAULT 'stated',
          last_recalled_at TEXT,
          recall_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(scope, scope_id, memory_key)
        );
        CREATE INDEX IF NOT EXISTS idx_ai_memories_scope ON ai_memories_new(scope, scope_id);
        CREATE INDEX IF NOT EXISTS idx_ai_memories_updated ON ai_memories_new(updated_at);
      `);

      // 2. 旧格式表存在时把数据迁移为 global/'' 银行;不存在(冷启动/空库)则直接跳过。
      const hasLegacy = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_memories'").get();
      if (hasLegacy) {
        database.exec(`
          INSERT INTO ai_memories_new (scope, scope_id, memory_key, value, source, confidence, importance, veracity, created_at, updated_at)
          SELECT 'global', '', memory_key, value, source, confidence, 0.5, 'stated', created_at, updated_at
          FROM ai_memories;
        `);
        // 3. 重命名表(幂等):旧表让位,新表上位
        database.exec(`ALTER TABLE ai_memories RENAME TO ai_memories_old;`);
        database.exec(`ALTER TABLE ai_memories_new RENAME TO ai_memories;`);
        database.exec(`DROP TABLE ai_memories_old;`);
      } else {
        // 空库/冷启动:ai_memories_new 直接转正。
        database.exec(`ALTER TABLE ai_memories_new RENAME TO ai_memories;`);
      }

      // 4. 添加 ai_sessions.compact_summary
      addColumn(database, 'ai_sessions', 'compact_summary', 'TEXT');

      // 5. 创建 ai_usage 表
      database.exec(`
        CREATE TABLE ai_usage (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id INTEGER NOT NULL,
          model TEXT NOT NULL,
          prompt_tokens INTEGER NOT NULL DEFAULT 0,
          completion_tokens INTEGER NOT NULL DEFAULT 0,
          total_tokens INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX idx_ai_usage_session ON ai_usage(session_id);
      `);
    }
  },
  {
    version: 12,
    name: 'CMDB 关系幂等约束',
    up(database) {
      const hasRelations = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'asset_relations'").get();
      if (!hasRelations) return;
      database.exec(`
        DELETE FROM asset_relations
        WHERE id NOT IN (
          SELECT MIN(id) FROM asset_relations GROUP BY source_id, target_id, relation
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_asset_relations_edge
          ON asset_relations(source_id, target_id, relation);
      `);
    },
  },
  {
    version: 13,
    name: '热表索引(ai_history/operation_history/compose_backups)',
    up(database) {
      // 三张表都是热路径:AI 每条消息按 session_id 读写 ai_history,
      // 项目 activity 按 project_id 查 operation_history/compose_backups,此前全表扫描。
      // 按表+列存在性分别守卫:中间态数据库(迁移测试/极端历史库)可能缺表或缺列。
      const hasTable = (name) => !!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
      const columnsOf = (name) => new Set(database.prepare(`PRAGMA table_info(${name})`).all().map((column) => column.name));
      if (hasTable('ai_history')) {
        const columns = columnsOf('ai_history');
        if (columns.has('session_id') && columns.has('id')) {
          database.exec(`CREATE INDEX IF NOT EXISTS idx_ai_history_session ON ai_history(session_id, id);`);
        }
        if (columns.has('created_at')) {
          database.exec(`CREATE INDEX IF NOT EXISTS idx_ai_history_created ON ai_history(created_at);`);
        }
      }
      if (hasTable('operation_history')) {
        const columns = columnsOf('operation_history');
        if (columns.has('project_id') && columns.has('created_at')) {
          database.exec(`CREATE INDEX IF NOT EXISTS idx_operation_history_project ON operation_history(project_id, created_at);`);
        }
      }
      if (hasTable('compose_backups')) {
        const columns = columnsOf('compose_backups');
        if (columns.has('project_id') && columns.has('id')) {
          database.exec(`CREATE INDEX IF NOT EXISTS idx_compose_backups_project ON compose_backups(project_id, id);`);
        }
      }
    },
  },
  {
    version: 14,
    name: '卷备份还原演练字段',
    up(database) {
      const hasTable = !!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'volume_backups'").get();
      if (!hasTable) return;
      addColumn(database, 'volume_backups', 'verify_status', "TEXT NOT NULL DEFAULT ''");
      addColumn(database, 'volume_backups', 'verify_files', 'INTEGER');
      addColumn(database, 'volume_backups', 'verify_at', 'TEXT');
    },
  },
  {
    version: 15,
    name: '告警事件 AI 诊断(守护模式)',
    up(database) {
      const hasTable = !!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'alert_events'").get();
      if (!hasTable) return;
      addColumn(database, 'alert_events', 'diagnosis', 'TEXT');
    },
  },
  {
    version: 16,
    name: '容器状态转换历史(container_state_events)',
    up(database) {
      // 此前容器状态转换只经 WebSocket 广播,刷新即丢;落库后宕机历史与可用率统计才能跨重启保留。
      // timestamp 存事件自身的 unix 秒(Docker 的 time 字段),而非入库时间,重放历史时顺序才正确。
      database.exec(`
        CREATE TABLE IF NOT EXISTS container_state_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          container_id TEXT NOT NULL,
          container_name TEXT NOT NULL DEFAULT '',
          project_id TEXT NOT NULL,
          project_name TEXT NOT NULL DEFAULT '',
          action TEXT NOT NULL,               -- start | stop | die | kill | pause | unpause | restart | health_status | create | destroy
          health_status TEXT NOT NULL DEFAULT '',
          exit_code INTEGER,                  -- die 事件的 exitCode,非退出事件为 NULL
          exec_duration INTEGER,              -- die 事件的 execDuration,单位秒(实测 daemon 29.7.2)
          timestamp INTEGER NOT NULL,         -- 事件发生时间(unix 秒)
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_container_state_container ON container_state_events(container_id, timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_container_state_project ON container_state_events(project_id, timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_container_state_time ON container_state_events(timestamp DESC);
      `);
    },
  },
  {
    version: 17,
    name: 'Agent 持久化策略组与追加式审计事件',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS agent_policy_groups (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          description TEXT NOT NULL DEFAULT '',
          enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS agent_policy_rules (
          id TEXT PRIMARY KEY,
          group_id TEXT NOT NULL REFERENCES agent_policy_groups(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          effect TEXT NOT NULL CHECK(effect IN ('deny', 'allow')),
          priority INTEGER NOT NULL DEFAULT 100,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
          tool_name TEXT NOT NULL DEFAULT '*',
          project_id TEXT NOT NULL DEFAULT '*',
          parameters_json TEXT NOT NULL DEFAULT '{}',
          reason TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_agent_policy_rules_group ON agent_policy_rules(group_id, enabled);
        CREATE INDEX IF NOT EXISTS idx_agent_policy_rules_effect ON agent_policy_rules(effect, priority, enabled);
        CREATE TABLE IF NOT EXISTS agent_audit_events (
          id TEXT PRIMARY KEY,
          plan_id TEXT,
          execution_id TEXT,
          event_type TEXT NOT NULL,
          actor TEXT NOT NULL DEFAULT 'agent',
          tool_name TEXT NOT NULL DEFAULT '',
          decision TEXT NOT NULL DEFAULT '',
          rule_id TEXT,
          rule_name TEXT NOT NULL DEFAULT '',
          reason TEXT NOT NULL DEFAULT '',
          parameters_hash TEXT,
          details_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_agent_audit_plan ON agent_audit_events(plan_id, created_at, id);
        CREATE INDEX IF NOT EXISTS idx_agent_audit_execution ON agent_audit_events(execution_id, created_at, id);
      `);
    },
  },
  {
    version: 18,
    name: 'Agent 后台任务持久化与工作流恢复元数据',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS agent_background_tasks (
          id TEXT PRIMARY KEY,
          session_id INTEGER NOT NULL DEFAULT 0,
          project_id TEXT,
          host_id TEXT,
          task_type TEXT NOT NULL DEFAULT 'agent',
          label TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'queued',
          output TEXT NOT NULL DEFAULT '',
          output_bytes INTEGER NOT NULL DEFAULT 0,
          exit_code INTEGER,
          error TEXT NOT NULL DEFAULT '',
          result_json TEXT NOT NULL DEFAULT '{}',
          consumed INTEGER NOT NULL DEFAULT 0,
          attempt INTEGER NOT NULL DEFAULT 1,
          idempotency_key TEXT UNIQUE,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          started_at TEXT,
          heartbeat_at TEXT,
          finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_agent_tasks_session ON agent_background_tasks(session_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_agent_tasks_status ON agent_background_tasks(status, heartbeat_at);
      `);
      const hasWorkflowInstances = !!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workflow_instances'").get();
      if (hasWorkflowInstances) {
        addColumn(database, 'workflow_instances', 'heartbeat_at', 'TEXT');
        addColumn(database, 'workflow_instances', 'idempotency_key', 'TEXT');
        addColumn(database, 'workflow_instances', 'trigger_event_id', 'TEXT');
        database.exec(`
          CREATE UNIQUE INDEX IF NOT EXISTS ux_workflow_instances_idempotency
            ON workflow_instances(idempotency_key) WHERE idempotency_key IS NOT NULL;
          CREATE INDEX IF NOT EXISTS idx_workflow_instances_heartbeat
            ON workflow_instances(status, heartbeat_at);
        `);
      }
    },
  },
  {
    version: 19,
    name: '长期运维任务、授权快照、派工报告与持久化 Effect 台账',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS ops_tickets (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'planning' CHECK(status IN ('planning','ready','active','blocked','review','succeeded','failed','cancelled')),
          priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high','urgent')),
          source_type TEXT NOT NULL DEFAULT 'manual',
          source_id TEXT,
          project_id TEXT,
          host_id TEXT,
          acceptance_json TEXT NOT NULL DEFAULT '[]',
          idempotency_key TEXT UNIQUE,
          created_by TEXT NOT NULL DEFAULT 'admin',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_ops_tickets_status_priority ON ops_tickets(status, priority, updated_at);
        CREATE INDEX IF NOT EXISTS idx_ops_tickets_project ON ops_tickets(project_id, updated_at);

        CREATE TABLE IF NOT EXISTS ops_mandates (
          id TEXT PRIMARY KEY,
          ticket_id TEXT NOT NULL REFERENCES ops_tickets(id) ON DELETE RESTRICT,
          version INTEGER NOT NULL CHECK(version > 0),
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked','expired')),
          scope_json TEXT NOT NULL,
          allowed_actions_json TEXT NOT NULL,
          denied_actions_json TEXT NOT NULL DEFAULT '[]',
          approval_rules_json TEXT NOT NULL,
          policy_version TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          issued_by TEXT NOT NULL,
          issued_at TEXT NOT NULL DEFAULT (datetime('now')),
          expires_at TEXT NOT NULL,
          revoked_at TEXT,
          revoke_reason TEXT,
          UNIQUE(ticket_id, version)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_ops_mandates_active ON ops_mandates(ticket_id) WHERE status = 'active';
        CREATE INDEX IF NOT EXISTS idx_ops_mandates_expiry ON ops_mandates(status, expires_at);

        CREATE TABLE IF NOT EXISTS ops_assignments (
          id TEXT PRIMARY KEY,
          ticket_id TEXT NOT NULL REFERENCES ops_tickets(id) ON DELETE RESTRICT,
          mandate_id TEXT REFERENCES ops_mandates(id) ON DELETE RESTRICT,
          sequence INTEGER NOT NULL CHECK(sequence > 0),
          worker_role TEXT NOT NULL DEFAULT 'manual',
          assignee TEXT,
          source_type TEXT NOT NULL DEFAULT 'manual',
          source_id TEXT,
          session_id INTEGER,
          status TEXT NOT NULL DEFAULT 'assigned' CHECK(status IN ('assigned','running','waiting','blocked','handed_off','succeeded','failed','outcome_unknown','cancelled')),
          attempt INTEGER NOT NULL DEFAULT 1 CHECK(attempt > 0),
          handoff_summary TEXT NOT NULL DEFAULT '',
          idempotency_key TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          started_at TEXT,
          heartbeat_at TEXT,
          finished_at TEXT,
          UNIQUE(ticket_id, sequence)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_ops_assignments_idempotency ON ops_assignments(ticket_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_ops_assignments_ticket_status ON ops_assignments(ticket_id, status, sequence);

        CREATE TABLE IF NOT EXISTS ops_reports (
          id TEXT PRIMARY KEY,
          ticket_id TEXT NOT NULL REFERENCES ops_tickets(id) ON DELETE RESTRICT,
          assignment_id TEXT REFERENCES ops_assignments(id) ON DELETE RESTRICT,
          report_type TEXT NOT NULL DEFAULT 'execution',
          status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','accepted','rejected')),
          summary TEXT NOT NULL,
          findings_json TEXT NOT NULL DEFAULT '[]',
          evidence_json TEXT NOT NULL DEFAULT '[]',
          acceptance_json TEXT NOT NULL DEFAULT '[]',
          submitted_by TEXT NOT NULL DEFAULT 'admin',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          decided_at TEXT,
          decision_note TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_ops_reports_ticket_status ON ops_reports(ticket_id, status, created_at);

        CREATE TABLE IF NOT EXISTS ops_effects (
          id TEXT PRIMARY KEY,
          ticket_id TEXT NOT NULL REFERENCES ops_tickets(id) ON DELETE RESTRICT,
          assignment_id TEXT REFERENCES ops_assignments(id) ON DELETE RESTRICT,
          mandate_id TEXT REFERENCES ops_mandates(id) ON DELETE RESTRICT,
          mandate_fingerprint TEXT,
          idempotency_key TEXT,
          effect_type TEXT NOT NULL,
          mode TEXT NOT NULL CHECK(mode IN ('observe','suggest','execute')),
          risk TEXT NOT NULL DEFAULT 'medium' CHECK(risk IN ('low','medium','high','critical')),
          target_json TEXT NOT NULL DEFAULT '{}',
          payload_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL CHECK(status IN ('proposed','awaiting_approval','queued','leased','executing','succeeded','failed','outcome_unknown','cancelled','rejected')),
          attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
          lease_owner TEXT,
          lease_expires_at TEXT,
          approved_by TEXT,
          approved_at TEXT,
          started_at TEXT,
          finished_at TEXT,
          result_json TEXT NOT NULL DEFAULT '{}',
          error TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_ops_effects_idempotency ON ops_effects(ticket_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_ops_effects_dispatch ON ops_effects(status, created_at);
        CREATE INDEX IF NOT EXISTS idx_ops_effects_ticket ON ops_effects(ticket_id, status, created_at);
        CREATE INDEX IF NOT EXISTS idx_ops_effects_lease ON ops_effects(status, lease_expires_at);

        CREATE TABLE IF NOT EXISTS ops_ticket_events (
          id TEXT PRIMARY KEY,
          ticket_id TEXT NOT NULL REFERENCES ops_tickets(id) ON DELETE RESTRICT,
          event_type TEXT NOT NULL,
          actor TEXT NOT NULL DEFAULT 'admin',
          details_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_ops_ticket_events_ticket ON ops_ticket_events(ticket_id, created_at, id);
      `);
    },
  },
  {
    version: 20,
    name: '节点身份归属、项目租约与定时任务持久化',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT OR IGNORE INTO settings(key, value)
          SELECT 'projects.legacy_host_id', COALESCE((SELECT value FROM settings WHERE key = 'docker.active_host'), 'local');
        CREATE TABLE IF NOT EXISTS project_operation_leases (
          project_id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cron_state (
          id INTEGER PRIMARY KEY CHECK(id = 1), payload TEXT NOT NULL
        );
      `);
      database.exec(`CREATE TABLE IF NOT EXISTS container_metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT, container_id TEXT NOT NULL, metric_type TEXT NOT NULL,
        value REAL NOT NULL, unit TEXT, timestamp INTEGER NOT NULL
      )`);
      addColumn(database, 'container_metrics', 'host_id', "TEXT NOT NULL DEFAULT 'local'");
      addColumn(database, 'container_state_events', 'host_id', "TEXT NOT NULL DEFAULT 'local'");
      const legacy = database.prepare("SELECT value FROM settings WHERE key = 'projects.legacy_host_id'").get().value;
      database.prepare('UPDATE container_metrics SET host_id = ?').run(legacy);
      database.prepare('UPDATE container_state_events SET host_id = ?').run(legacy);
      database.exec('CREATE INDEX IF NOT EXISTS idx_metrics_host_container ON container_metrics(host_id, container_id, timestamp)');
    },
  },
  {
    version: 21,
    name: '指标聚合保留峰值、权重和覆盖时间',
    up(database) {
      addColumn(database, 'container_metrics', 'sample_count', 'INTEGER NOT NULL DEFAULT 1');
      for (const column of ['value_sum', 'value_min', 'value_max']) addColumn(database, 'container_metrics', column, 'REAL');
      for (const column of ['range_start', 'range_end']) addColumn(database, 'container_metrics', column, 'INTEGER');
      addColumn(database, 'container_metrics', 'stats_approximate', 'INTEGER NOT NULL DEFAULT 0');
      // 旧版曾丢弃历史桶的权重与峰值，无法恢复，必须明确标记。
      database.prepare('UPDATE container_metrics SET stats_approximate = 1 WHERE timestamp < ?').run(Date.now() - 7 * 86400000);
    },
  },
  {
    version: 22,
    name: 'AI 值守故障、证据与独立恢复验收',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS ops_incidents (
          id TEXT PRIMARY KEY REFERENCES ops_tickets(id) ON DELETE RESTRICT,
          correlation_key TEXT NOT NULL,
          host_id TEXT NOT NULL, project_id TEXT NOT NULL, resource_id TEXT NOT NULL,
          project_name TEXT NOT NULL, service_name TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'investigating',
          identity_json TEXT NOT NULL, latest_json TEXT NOT NULL,
          diagnosis TEXT NOT NULL DEFAULT '', diagnosis_at TEXT, diagnosis_error TEXT NOT NULL DEFAULT '',
          diagnosis_lease_until INTEGER NOT NULL DEFAULT 0,
          effect_id TEXT REFERENCES ops_effects(id) ON DELETE RESTRICT,
          healthy_count INTEGER NOT NULL DEFAULT 0, healthy_since TEXT,
          verification_json TEXT NOT NULL DEFAULT '{}',
          opened_at TEXT NOT NULL, observed_at TEXT NOT NULL, resolved_at TEXT,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_ops_incident_open
          ON ops_incidents(correlation_key) WHERE resolved_at IS NULL;
        CREATE INDEX IF NOT EXISTS idx_ops_incident_status ON ops_incidents(status, updated_at);
        CREATE TABLE IF NOT EXISTS ops_incident_evidence (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          incident_id TEXT NOT NULL REFERENCES ops_incidents(id) ON DELETE RESTRICT,
          kind TEXT NOT NULL, summary TEXT NOT NULL, data_json TEXT NOT NULL,
          observed_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ops_incident_evidence ON ops_incident_evidence(incident_id, id);
      `);
    },
  },
  {
    version: 23,
    name: '应用可靠性目标、探针历史与有界自治授权',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS sre_profiles (
          id TEXT PRIMARY KEY, host_id TEXT NOT NULL, project_id TEXT NOT NULL,
          project_name TEXT NOT NULL, service_name TEXT NOT NULL, host_revision TEXT NOT NULL, engine_id TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
          config_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          updated_by TEXT NOT NULL, UNIQUE(host_id, project_id, service_name)
        );
        CREATE TABLE IF NOT EXISTS sre_probe_samples (
          id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id TEXT NOT NULL, version INTEGER NOT NULL,
          sampled_at INTEGER NOT NULL, outcome TEXT NOT NULL, latency_ms INTEGER, status_code INTEGER,
          reason TEXT NOT NULL DEFAULT '', UNIQUE(profile_id, version, sampled_at)
        );
        CREATE INDEX IF NOT EXISTS idx_sre_probe_window ON sre_probe_samples(profile_id, version, sampled_at);
        CREATE TABLE IF NOT EXISTS sre_autonomy_policies (
          id TEXT PRIMARY KEY, profile_id TEXT NOT NULL UNIQUE, version INTEGER NOT NULL DEFAULT 1,
          profile_version INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
          expires_at INTEGER NOT NULL, cooldown_ms INTEGER NOT NULL, max_daily INTEGER NOT NULL,
          maintenance_until INTEGER NOT NULL DEFAULT 0, approved_by TEXT NOT NULL,
          approved_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sre_auto_authorizations (
          incident_id TEXT PRIMARY KEY, effect_id TEXT UNIQUE, policy_id TEXT NOT NULL,
          policy_version INTEGER NOT NULL, profile_version INTEGER NOT NULL,
          target_json TEXT NOT NULL, reserved_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'reserved',
          reason TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_sre_auto_budget ON sre_auto_authorizations(policy_id, reserved_at);
      `);
    },
  },
  {
    version: 24,
    name: '可靠变更、恢复演练、证据复盘与历史归档',
    up(database) {
      addColumn(database, 'sre_profiles', 'archived_at', 'INTEGER');
      addColumn(database, 'ops_incidents', 'closed_at', 'TEXT');
      addColumn(database, 'ops_incidents', 'closure_reason', "TEXT NOT NULL DEFAULT ''");
      database.exec(`
        CREATE INDEX IF NOT EXISTS idx_sre_probe_retention ON sre_probe_samples(sampled_at);
        DROP INDEX IF EXISTS ux_ops_incident_open;
        CREATE UNIQUE INDEX ux_ops_incident_open ON ops_incidents(correlation_key) WHERE resolved_at IS NULL AND closed_at IS NULL;
        CREATE TABLE IF NOT EXISTS sre_changes (
          id TEXT PRIMARY KEY, status TEXT NOT NULL, host_id TEXT NOT NULL, project_id TEXT NOT NULL,
          profile_id TEXT NOT NULL, review_json TEXT NOT NULL, result_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
          reviewed_by TEXT NOT NULL, approved_by TEXT, approved_at INTEGER, error TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_sre_change_queue ON sre_changes(status, created_at);
        CREATE TABLE IF NOT EXISTS sre_recovery_plans (
          id TEXT PRIMARY KEY, host_id TEXT NOT NULL, project_id TEXT NOT NULL, project_name TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
          config_json TEXT NOT NULL, identity_json TEXT NOT NULL, next_run_at INTEGER,
          updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sre_recovery_runs (
          id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, version INTEGER NOT NULL, status TEXT NOT NULL,
          snapshot_json TEXT NOT NULL, result_json TEXT NOT NULL DEFAULT '{}',
          requested_by TEXT NOT NULL, created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
          error TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_sre_drill_queue ON sre_recovery_runs(status, created_at);
        CREATE TABLE IF NOT EXISTS sre_retrospectives (
          id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, requested_by TEXT NOT NULL,
          status TEXT NOT NULL, evidence_json TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT ''
        );
      `);
    },
  },
  { version: 25, name: '平台心跳、容量观测与持久多窗口告警', up: installSreObservabilitySchema },
  { version: 26, name: '结构化诊断评测与范围隔离的遥测证据', up: installSreAnalysisSchema },
  { version: 27, name: '业务数据库备份和隔离应用恢复', up: installSreBusinessSchema },
  { version: 28, name: '可恢复幂等的应用接入向导', up: installSreOnboardingSchema },
  { version: 29, name: 'Compose 创建与源码部署后台结果', up(database) {
    database.exec(`CREATE TABLE IF NOT EXISTS background_jobs (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, action TEXT NOT NULL, status TEXT NOT NULL,
      total INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), started_at TEXT, finished_at TEXT
    )`);
    addColumn(database, 'background_jobs', 'context_json', "TEXT NOT NULL DEFAULT '{}'");
    addColumn(database, 'background_jobs', 'result_json', "TEXT NOT NULL DEFAULT '{}'");
  } },
  {
    version: 30,
    name: '应用访问入口路径',
    up(database) {
      database.exec(`CREATE TABLE IF NOT EXISTS project_webui_settings (
        host_id TEXT NOT NULL, project_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0, entries_json TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (host_id, project_id)
      )`);
    },
  },
  {
    version: 31,
    name: '完整备份的持久项目互斥',
    up(database) {
      database.exec(`CREATE TABLE IF NOT EXISTS maintenance_project_locks (
        project_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, host_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
    },
  },
  { version: 32, name: '项目运行意图', up(database) {
    addColumn(database, 'project_preferences', 'operational_intent', "TEXT NOT NULL DEFAULT 'unknown'");
  } },
  { version: 33, name: '宿主与稳定服务身份的资源历史', up(database) {
    database.exec(`CREATE TABLE IF NOT EXISTS infrastructure_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT, host_id TEXT NOT NULL, container_id TEXT NOT NULL,
      metric_type TEXT NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL, timestamp INTEGER NOT NULL,
      sample_count INTEGER NOT NULL DEFAULT 1, value_sum REAL, value_min REAL, value_max REAL,
      range_start INTEGER, range_end INTEGER, stats_approximate INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_infrastructure_host_resource ON infrastructure_metrics(host_id, container_id, metric_type, timestamp);
    CREATE INDEX IF NOT EXISTS idx_infrastructure_time ON infrastructure_metrics(timestamp);`);
  } },
  { version: 34, name: '项目命名分组与节点管理范围', up(database) {
    database.exec(`CREATE TABLE IF NOT EXISTS project_groups (
      id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      pinned INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    addColumn(database, 'project_preferences', 'group_id', 'TEXT REFERENCES project_groups(id) ON DELETE SET NULL');
    addColumn(database, 'project_preferences', 'host_id', 'TEXT');
    database.exec('CREATE INDEX IF NOT EXISTS idx_project_preferences_group ON project_preferences(group_id)');
  } },
  { version: 35, name: 'Agent 持久目标与副作用核对', up: installAgentRunsSchema },
  { version: 36, name: '成员账号与精确项目授权', up: installAccountsSchema },
  { version: 37, name: '成员任务查询与归档索引', up: database => { database.exec('CREATE INDEX IF NOT EXISTS idx_agent_runs_owner ON agent_runs(owner_id,created_at); CREATE INDEX IF NOT EXISTS idx_agent_run_events_created ON agent_run_events(created_at);'); } },
  { version: 38, name: '事件处置与非删除归档', up: database => { database.exec(`
    CREATE TABLE IF NOT EXISTS event_dispositions (
      event_key TEXT PRIMARY KEY, status TEXT, resolved_at TEXT, archived_at TEXT, resolution TEXT
    );
    CREATE TABLE IF NOT EXISTS event_disposition_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, event_key TEXT NOT NULL, action TEXT NOT NULL,
      actor TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS task_review_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, task_key TEXT NOT NULL, source TEXT NOT NULL, source_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(task_key,fingerprint)
    );
    CREATE INDEX IF NOT EXISTS idx_event_dispositions_history ON event_disposition_history(event_key,id);
    CREATE INDEX IF NOT EXISTS idx_event_records_source_status ON event_records(source,status,created_at);
  `); } },
  { version: 39, name: '固定卷备份的存储位置', up(database) {
    addColumn(database, 'volume_backups', 'archive_dir', 'TEXT');
    database.prepare(`UPDATE volume_backups SET archive_dir = COALESCE(NULLIF(COALESCE(
      (SELECT value FROM settings WHERE key = 'backup.volume_dir.' || COALESCE(NULLIF(host, ''), 'local')),
      (SELECT value FROM settings WHERE key = 'backup.volume_dir')), ''), ?)
      WHERE archive_dir IS NULL`).run(path.join(__dirname, '../../data/volume-backups'));
  } },
  { version: 40, name: '跨任务文件系统容量预留与核对回执', up: installStorageBudgetSchema },
  { version: 41, name: '会话系统增强(软删除/多级摘要/Fork/情节记忆)', up(database) {
    // --- ai_sessions: soft delete + multi-level summary + fork ---
    const hasAiSessions = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_sessions'").get();
    if (hasAiSessions) {
      addColumn(database, 'ai_sessions', 'archived_at', 'TEXT');
      addColumn(database, 'ai_sessions', 'fact_archive', 'TEXT');
      addColumn(database, 'ai_sessions', 'compact_history', 'TEXT');
      addColumn(database, 'ai_sessions', 'parent_session_id', 'INTEGER');
      addColumn(database, 'ai_sessions', 'fork_point_id', 'INTEGER');
      database.exec('CREATE INDEX IF NOT EXISTS idx_ai_sessions_archived ON ai_sessions(archived_at)');
      database.exec('CREATE INDEX IF NOT EXISTS idx_ai_sessions_parent ON ai_sessions(parent_session_id)');
    }

    // --- ai_memories: episodic memory columns ---
    const hasAiMemories = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_memories'").get();
    if (hasAiMemories) {
      addColumn(database, 'ai_memories', 'event_type', "TEXT NOT NULL DEFAULT 'semantic'");
      addColumn(database, 'ai_memories', 'occurred_at', 'TEXT');
      addColumn(database, 'ai_memories', 'related_keys', 'TEXT');
      database.exec("CREATE INDEX IF NOT EXISTS idx_ai_memories_event ON ai_memories(event_type)");
    }
  } },
  { version: 42, name: '自主 Agent 架构(通知队列/会话来源/情节记忆增强)', up(database) {
    // --- ai_sessions: source tracking for system-initiated sessions ---
    const hasAiSessions = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_sessions'").get();
    if (hasAiSessions) {
      addColumn(database, 'ai_sessions', 'source', "TEXT NOT NULL DEFAULT 'user'");
      addColumn(database, 'ai_sessions', 'trigger_event_id', 'INTEGER');
      addColumn(database, 'ai_sessions', 'trigger_type', 'TEXT');
      database.exec('CREATE INDEX IF NOT EXISTS idx_ai_sessions_source ON ai_sessions(source)');
    }

    // --- agent_notifications: persistent notification queue for system-initiated messages ---
    database.exec(`
      CREATE TABLE IF NOT EXISTS agent_notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER,
        type TEXT NOT NULL DEFAULT 'info',
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        metadata TEXT NOT NULL DEFAULT '{}',
        read_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_notifications_unread ON agent_notifications(read_at) WHERE read_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_agent_notifications_session ON agent_notifications(session_id);
    `);

    // --- ai_memories: episodic learning columns ---
    const hasAiMemories = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_memories'").get();
    if (hasAiMemories) {
      addColumn(database, 'ai_memories', 'outcome', 'TEXT');
      addColumn(database, 'ai_memories', 'tool_name', 'TEXT');
      addColumn(database, 'ai_memories', 'error_category', 'TEXT');
      database.exec('CREATE INDEX IF NOT EXISTS idx_ai_memories_outcome ON ai_memories(outcome)');
      database.exec('CREATE INDEX IF NOT EXISTS idx_ai_memories_tool ON ai_memories(tool_name)');
    }
  } },
  { version: 43, name: 'Desired State 对账与 Dry-Run 预检', up(database) {
    // --- desired_states: 声明式期望状态注册表 ---
    database.exec(`
      CREATE TABLE IF NOT EXISTS desired_states (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        service_name TEXT NOT NULL,
        spec_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_reconciled_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(project_id, service_name)
      );
      CREATE INDEX IF NOT EXISTS idx_desired_states_project ON desired_states(project_id);
      CREATE INDEX IF NOT EXISTS idx_desired_states_enabled ON desired_states(enabled) WHERE enabled = 1;
    `);

    // --- reconciliation_proposals: 漂移检测与修复提案 ---
    database.exec(`
      CREATE TABLE IF NOT EXISTS reconciliation_proposals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        service_name TEXT NOT NULL,
        drift_type TEXT NOT NULL,
        detail_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        resolved_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_reconciliation_proposals_project ON reconciliation_proposals(project_id);
      CREATE INDEX IF NOT EXISTS idx_reconciliation_proposals_status ON reconciliation_proposals(status) WHERE status = 'pending';
    `);

    // --- agent_executions: dry-run 结果列 ---
    const hasExecTable = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_executions'").get();
    if (hasExecTable) {
      addColumn(database, 'agent_executions', 'dry_run_result', 'TEXT');
      addColumn(database, 'agent_executions', 'dry_run_detail', 'TEXT');
      addColumn(database, 'agent_executions', 'confidence_score', 'REAL');
      addColumn(database, 'agent_executions', 'criticality_level', 'TEXT');
    }
  } },
  { version: 44, name: '业务语义层: service_metadata 表', up(database) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS service_metadata (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        service_name TEXT NOT NULL,
        host_id TEXT DEFAULT '',
        importance TEXT NOT NULL DEFAULT 'normal' CHECK(importance IN ('critical','high','normal','low')),
        business_desc TEXT NOT NULL DEFAULT '',
        owner TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '[]',
        auto_discovered_deps TEXT NOT NULL DEFAULT '[]',
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        UNIQUE(project_id, service_name, host_id)
      );
      CREATE INDEX IF NOT EXISTS idx_svc_meta_project ON service_metadata(project_id);
      CREATE INDEX IF NOT EXISTS idx_svc_meta_importance ON service_metadata(importance);
    `);
  } },
  { version: 45, name: '程序性记忆: operational_knowledge 表', up(database) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS operational_knowledge (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pattern_key TEXT NOT NULL UNIQUE,
        problem_type TEXT NOT NULL,
        symptom_keywords TEXT NOT NULL DEFAULT '[]',
        diagnosis_steps TEXT NOT NULL DEFAULT '[]',
        fix_actions TEXT NOT NULL DEFAULT '[]',
        verification_method TEXT NOT NULL DEFAULT '',
        success_count INTEGER NOT NULL DEFAULT 0,
        failure_count INTEGER NOT NULL DEFAULT 0,
        avg_resolution_ms INTEGER,
        source_session_ids TEXT NOT NULL DEFAULT '[]',
        scope TEXT NOT NULL DEFAULT 'global',
        scope_id TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_opk_pattern ON operational_knowledge(pattern_key);
      CREATE INDEX IF NOT EXISTS idx_opk_type ON operational_knowledge(problem_type);
    `);
  } },
  { version: 46, name: '连续守护模式: guardian_sessions + baseline_profiles + guardian_actions', up(database) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS guardian_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL DEFAULT (datetime('now')),
        ended_at TEXT,
        mode TEXT NOT NULL DEFAULT 'observe' CHECK(mode IN ('observe','suggest','auto_low_risk')),
        observations_count INTEGER NOT NULL DEFAULT 0,
        actions_taken INTEGER NOT NULL DEFAULT 0,
        alerts_generated INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active'
      );
      CREATE TABLE IF NOT EXISTS baseline_profiles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        service_name TEXT NOT NULL,
        metric TEXT NOT NULL,
        window_hours INTEGER NOT NULL DEFAULT 24,
        mean_value REAL,
        std_value REAL,
        p95_value REAL,
        sample_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT DEFAULT (datetime('now')),
        UNIQUE(project_id, service_name, metric)
      );
      CREATE TABLE IF NOT EXISTS guardian_actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL REFERENCES guardian_sessions(id),
        timestamp TEXT NOT NULL DEFAULT (datetime('now')),
        trigger_type TEXT NOT NULL,
        service_name TEXT NOT NULL DEFAULT '',
        observation TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL DEFAULT '',
        confidence REAL,
        auto_executed INTEGER NOT NULL DEFAULT 0,
        user_feedback TEXT
      );
    `);
  } },
];

/** 幂等加列:列已存在时直接返回 false,不抛错。 */
export function addColumn(database, table, column, definition) {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some((item) => item.name === column)) return false;
  database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

function ensureAgentExecutionAuditColumns(database) {
  const hasExecutionTable = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_executions'").get();
  if (!hasExecutionTable) return;
  addColumn(database, 'agent_executions', 'parameters_hash', 'TEXT');
  addColumn(database, 'agent_executions', 'confirmation_status', "TEXT NOT NULL DEFAULT 'not_required'");
}

/**
 * 按 user_version 顺序执行未应用的迁移。每条迁移单独一个事务,
 * 版本号与数据变更一起提交,中途失败不会留下"半应用"的版本号。
 * @returns {number[]} 本次实际应用的版本号
 */
export function runMigrations(database = db, migrations = MIGRATIONS) {
  const current = database.pragma('user_version', { simple: true });
  const applied = [];
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    const apply = database.transaction(() => {
      migration.up(database);
      database.pragma(`user_version = ${migration.version}`);
    });
    apply();
    applied.push(migration.version);
    console.log(`[db] 已应用迁移 v${migration.version}: ${migration.name}`);
  }
  // v4 已发布后仍可能存在未带审计列的数据库,启动时独立幂等补齐。
  ensureAgentExecutionAuditColumns(database);
  return applied;
}

runMigrations();

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

/**
 * 会话 id 归一:非数字一律视为匿名会话 0。
 * 路由 schema(numericId)允许字符串 id,客户端传 "abc" 时 Number() 得到 NaN,
 * better-sqlite3 会把 NaN 绑成 NULL,撞上 session_id 的 NOT NULL 约束直接抛库错误,
 * 用户看到的是"NOT NULL constraint failed: agent_plans.session_id"这种无从下手的信息。
 */
function toSessionId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

export function addAiMessage(role, content, context = null, sessionId = null) {
  const sid = toSessionId(sessionId);
  // 原始消息可用于本轮推理，但历史落库只保存脱敏版本。
  const safeContent = String(redactSecretValue(String(content ?? '')));
  const safeContext = context ? JSON.stringify(redactSecretValue(context)) : null;
  db.prepare(
    'INSERT INTO ai_history(role, content, context, session_id) VALUES(?, ?, ?, ?)'
  ).run(role, safeContent, safeContext, sid);
  // 必须在下面那次 ai_sessions 写入之前取 rowid:会话行是新建时,后续的
  // last_insert_rowid() 会变成 ai_sessions 的 rowid,返回值就不再是消息 id
  // (调用方拿它做历史截断定位,错位会删到别的区间)。
  const messageId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
  if (sid !== 0) {
    db.prepare(`
      INSERT INTO ai_sessions(session_id, updated_at) VALUES(?, datetime('now'))
      ON CONFLICT(session_id) DO UPDATE SET updated_at = datetime('now')
    `).run(sid);
  }
  return messageId;
}

function normalizeTokenCount(value) {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : null;
}

/** 记录一次 LLM 调用的 token 用量;无有效 usage 时不写空行。 */
export function recordAiUsage({ sessionId = 0, model = 'unknown', usage = {} } = {}) {
  if (!usage || typeof usage !== 'object') return null;
  const promptTokens = normalizeTokenCount(usage.prompt_tokens);
  const completionTokens = normalizeTokenCount(usage.completion_tokens);
  const reportedTotal = normalizeTokenCount(usage.total_tokens);
  if (promptTokens === null && completionTokens === null && reportedTotal === null) return null;

  const prompt = promptTokens ?? 0;
  const completion = completionTokens ?? 0;
  const total = reportedTotal ?? prompt + completion;
  const result = db.prepare(`
    INSERT INTO ai_usage(session_id, model, prompt_tokens, completion_tokens, total_tokens)
    VALUES(?, ?, ?, ?, ?)
  `).run(
    toSessionId(sessionId),
    String(model || 'unknown').trim().slice(0, 200) || 'unknown',
    prompt,
    completion,
    total,
  );
  return Number(result.lastInsertRowid);
}

/**
 * 汇总 Agent LLM 用量,只返回统计值,不暴露会话内容或 session id。
 * days 是滚动窗口,同时提供模型与自然日维度,供历史页和后续评测/成本统计复用。
 */
export function getAiUsageSummary(days = 30) {
  const safeDays = Math.max(1, Math.min(Math.floor(Number(days) || 30), 365));
  const modifier = `-${safeDays} days`;
  const totals = db.prepare(`
    SELECT
      COUNT(*) AS calls,
      COUNT(DISTINCT CASE WHEN session_id > 0 THEN session_id END) AS sessions,
      COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
      COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens
    FROM ai_usage
    WHERE datetime(created_at) >= datetime('now', ?)
  `).get(modifier);
  const byModel = db.prepare(`
    SELECT
      model,
      COUNT(*) AS calls,
      COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
      COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens
    FROM ai_usage
    WHERE datetime(created_at) >= datetime('now', ?)
    GROUP BY model
    ORDER BY total_tokens DESC, model ASC
    LIMIT 50
  `).all(modifier);
  const daily = db.prepare(`
    SELECT
      date(created_at) AS day,
      COUNT(*) AS calls,
      COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
      COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens
    FROM ai_usage
    WHERE datetime(created_at) >= datetime('now', ?)
    GROUP BY date(created_at)
    ORDER BY day ASC
  `).all(modifier);

  const numbers = (row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [
    key,
    ['model', 'day'].includes(key) ? value : Number(value) || 0,
  ]));
  return {
    days: safeDays,
    totals: numbers(totals),
    byModel: byModel.map(numbers),
    daily: daily.map(numbers),
  };
}

export function getAiHistory(limit = 50, sessionId = null, beforeId = null) {
  const hasBeforeId = Number.isSafeInteger(Number(beforeId)) && Number(beforeId) > 0;
  if (sessionId != null) {
    if (hasBeforeId) {
      return db.prepare(
        'SELECT id, role, content, context, session_id AS sessionId, created_at FROM ai_history WHERE session_id = ? AND id < ? ORDER BY id DESC LIMIT ?'
      ).all(sessionId, Number(beforeId), limit).reverse();
    }
    return db.prepare(
      'SELECT id, role, content, context, session_id AS sessionId, created_at FROM ai_history WHERE session_id = ? ORDER BY id DESC LIMIT ?'
    ).all(sessionId, limit).reverse();
  }
  if (hasBeforeId) {
    return db.prepare(
      'SELECT id, role, content, context, session_id AS sessionId, created_at FROM ai_history WHERE id < ? ORDER BY id DESC LIMIT ?'
    ).all(Number(beforeId), limit).reverse();
  }
  return db.prepare(
    'SELECT id, role, content, context, session_id AS sessionId, created_at FROM ai_history ORDER BY id DESC LIMIT ?'
  ).all(limit).reverse();
}

export function listAiSessions(limit = 30, kind = '') {
  const sessions = db.prepare(`
    SELECT h.session_id AS sessionId,
           COALESCE(s.title, '') AS sessionTitle,
           MAX(h.created_at) AS createdAt,
           (SELECT content FROM ai_history h2 WHERE h2.session_id = h.session_id AND h2.role = 'user' ORDER BY h2.id ASC LIMIT 1) AS firstUserMessage,
           COUNT(*) AS messageCount
    FROM ai_history h
    LEFT JOIN ai_sessions s ON s.session_id = h.session_id
    WHERE h.session_id <> 0
      AND (s.archived_at IS NULL OR s.session_id IS NULL)
      AND (? = '' OR EXISTS (
        SELECT 1 FROM ai_history hk
        WHERE hk.session_id = h.session_id AND hk.context LIKE ?
      ))
    GROUP BY h.session_id
    ORDER BY MAX(id) DESC
    LIMIT ?
  `).all(
    String(kind || '') === 'agent' ? 'agent' : '',
    String(kind || '') === 'agent' ? '%"agent":true%' : '',
    Math.max(1, Math.min(Number(limit) || 30, 100)),
  );
  return sessions.map((session) => ({
    ...session,
    title: String(session.sessionTitle || session.firstUserMessage || '').replace(/\s+/g, ' ').slice(0, 80),
  }));
}

/** 创建一个新的聊天会话 ID。空会话不写入历史,首次发送消息后才会出现在列表。 */
/** 会话压缩分界:分界 id 之前的历史只用于渲染,不再发给模型。 */
export function getAiSessionCompaction(sessionId) {
  const row = db.prepare('SELECT compacted_before_id AS boundary FROM ai_sessions WHERE session_id = ?').get(Number(sessionId));
  return row ? Number(row.boundary || 0) : 0;
}

export function setAiSessionCompaction(sessionId, boundaryId) {
  db.prepare('UPDATE ai_sessions SET compacted_before_id = ? WHERE session_id = ?').run(Number(boundaryId) || 0, Number(sessionId));
}

/** 会话压缩摘要:分界前历史的交接文档,由引擎注入 system 供模型参考。 */
export function getAiSessionSummary(sessionId) {
  const row = db.prepare('SELECT compact_summary AS summary FROM ai_sessions WHERE session_id = ?').get(Number(sessionId));
  return row ? String(row.summary || '') : '';
}

export function setAiSessionSummary(sessionId, summary) {
  db.prepare('UPDATE ai_sessions SET compact_summary = ? WHERE session_id = ?').run(String(summary || '').slice(0, 20000), Number(sessionId));
}

/** Get the fact archive for a session (JSON array of previous compaction facts). */
export function getAiSessionFactArchive(sessionId) {
  const row = db.prepare('SELECT fact_archive FROM ai_sessions WHERE session_id = ?').get(Number(sessionId));
  if (!row || !row.fact_archive) return [];
  try { return JSON.parse(row.fact_archive); } catch { return []; }
}

/** Append facts to the archive and update compact_history. */
export function appendAiSessionFacts(sessionId, facts, summaryText) {
  const id = Number(sessionId);
  const existing = getAiSessionFactArchive(id);
  // Keep at most 20 fact entries to bound storage
  const updated = [...existing, { ts: new Date().toISOString(), facts }].slice(-20);
  // Also maintain compact_history as a JSON array of summaries
  const row = db.prepare('SELECT compact_history FROM ai_sessions WHERE session_id = ?').get(id);
  let history = [];
  try { history = row && row.compact_history ? JSON.parse(row.compact_history) : []; } catch { /* */ }
  history.push({ ts: new Date().toISOString(), summary: String(summaryText || '').slice(0, 2000) });
  history = history.slice(-10); // keep at most 10 summary snapshots
  db.prepare('UPDATE ai_sessions SET fact_archive = ?, compact_history = ? WHERE session_id = ?')
    .run(JSON.stringify(updated), JSON.stringify(history), id);
}

/** Fork a session: create a new session inheriting summary+facts but not message rows. */
export function forkAiSession(sessionId, forkPointId = null) {
  const sourceId = Number(sessionId);
  const source = db.prepare('SELECT * FROM ai_sessions WHERE session_id = ?').get(sourceId);
  if (!source) throw Object.assign(new Error('源会话不存在'), { statusCode: 404 });

  let newSessionId = Date.now();
  while (db.prepare('SELECT 1 FROM ai_sessions WHERE session_id = ? UNION ALL SELECT 1 FROM ai_history WHERE session_id = ? LIMIT 1').get(newSessionId, newSessionId)) newSessionId += 1;

  const forkPoint = forkPointId ? Number(forkPointId) : null;
  db.prepare(`
    INSERT INTO ai_sessions(session_id, title, compact_summary, compacted_before_id, fact_archive, compact_history, parent_session_id, fork_point_id)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    newSessionId,
    (source.title || '') + ' (Fork)',
    source.compact_summary || '',
    forkPoint || source.compacted_before_id || 0,
    source.fact_archive || null,
    source.compact_history || null,
    sourceId,
    forkPoint
  );
  return { sessionId: newSessionId, parentSessionId: sourceId, forkPointId: forkPoint };
}

/** Get fork lineage for a session. */
export function getAiSessionForkInfo(sessionId) {
  const row = db.prepare('SELECT parent_session_id AS parentId, fork_point_id AS forkPointId FROM ai_sessions WHERE session_id = ?').get(Number(sessionId));
  if (!row || !row.parentId) return null;
  return { parentSessionId: row.parentId, forkPointId: row.forkPointId };
}

/** 读取发给模型的活跃区历史(分界点之后);渲染层请继续用 getAiHistory 取全量。 */
export function getAiActiveHistory(limit = 50, sessionId = null) {
  const boundary = sessionId != null ? getAiSessionCompaction(sessionId) : 0;
  if (sessionId != null) {
    return db.prepare(
      'SELECT id, role, content, context, session_id AS sessionId, created_at FROM ai_history WHERE session_id = ? AND id > ? ORDER BY id DESC LIMIT ?'
    ).all(sessionId, boundary, limit).reverse();
  }
  return getAiHistory(limit);
}

/** 统计会话活跃区(分界点之后)的消息数,供自动压缩阈值判断,避免拉全量内容。 */
export function getAiActiveMessageCount(sessionId) {
  if (sessionId == null) return 0;
  const boundary = getAiSessionCompaction(sessionId);
  return db.prepare(
    'SELECT COUNT(*) AS count FROM ai_history WHERE session_id = ? AND id > ?'
  ).get(Number(sessionId), boundary)?.count || 0;
}

export function createAiSession() {
  let sessionId = Date.now();
  while (db.prepare('SELECT 1 FROM ai_sessions WHERE session_id = ? UNION ALL SELECT 1 FROM ai_history WHERE session_id = ? LIMIT 1').get(sessionId, sessionId)) sessionId += 1;
  db.prepare('INSERT INTO ai_sessions(session_id) VALUES(?)').run(sessionId);
  return sessionId;
}

export function renameAiSession(sessionId, title) {
  const id = Number(sessionId);
  const value = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('会话 ID 无效'), { statusCode: 400 });
  if (!value) throw Object.assign(new Error('会话名称不能为空'), { statusCode: 400 });
  const result = db.prepare(`
    INSERT INTO ai_sessions(session_id, title, updated_at) VALUES(?, ?, datetime('now'))
    ON CONFLICT(session_id) DO UPDATE SET title = excluded.title, updated_at = datetime('now')
  `).run(id, value);
  return result.changes > 0;
}

function assertNoRunningChat(sessionIds = null) {
  const active = db.prepare("SELECT session_id FROM agent_runs WHERE status IN ('running','waiting_approval','stopping')").all();
  if (active.some(row => !sessionIds || sessionIds.includes(row.session_id))) throw Object.assign(new Error('会话仍有持久任务运行，请先停止并等待任务结束'), { statusCode: 409 });
}

export function clearAiSession(sessionId) {
  assertNoRunningChat([Number(sessionId)]);
  // Soft delete: archive the session metadata, but clean up messages and usage
  db.prepare("UPDATE ai_sessions SET archived_at = datetime('now') WHERE session_id = ? AND archived_at IS NULL").run(sessionId);
  db.prepare('DELETE FROM ai_history WHERE session_id = ?').run(sessionId);
  db.prepare('DELETE FROM ai_usage WHERE session_id = ?').run(toSessionId(sessionId));
}

/** Permanently delete an archived session and all its data. Admin-only operation. */
export function purgeAiSession(sessionId) {
  assertNoRunningChat([Number(sessionId)]);
  db.prepare('DELETE FROM ai_history WHERE session_id = ?').run(sessionId);
  db.prepare('DELETE FROM ai_usage WHERE session_id = ?').run(toSessionId(sessionId));
  db.prepare('DELETE FROM ai_sessions WHERE session_id = ?').run(sessionId);
}

/** List archived (soft-deleted) sessions. */
export function listArchivedAiSessions(limit = 50) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare(`
    SELECT s.session_id AS sessionId, s.title, s.archived_at AS archivedAt,
           (SELECT COUNT(*) FROM ai_history h WHERE h.session_id = s.session_id) AS messageCount
    FROM ai_sessions s
    WHERE s.archived_at IS NOT NULL
    ORDER BY s.archived_at DESC
    LIMIT ?
  `).all(safeLimit);
}

/** Restore a soft-deleted session. */
export function restoreAiSession(sessionId) {
  return db.prepare("UPDATE ai_sessions SET archived_at = NULL WHERE session_id = ? AND archived_at IS NOT NULL").run(Number(sessionId)).changes > 0;
}

export function clearAiSessions(sessionIds = []) {
  const ids = [...new Set(sessionIds.map((value) => Number(value)).filter((value) => Number.isSafeInteger(value) && value > 0))];
  if (!ids.length) return 0;
  assertNoRunningChat(ids);
  const archive = db.transaction((values) => {
    const archiveSession = db.prepare("UPDATE ai_sessions SET archived_at = datetime('now') WHERE session_id = ? AND archived_at IS NULL");
    const deleteHistory = db.prepare('DELETE FROM ai_history WHERE session_id = ?');
    const deleteUsage = db.prepare('DELETE FROM ai_usage WHERE session_id = ?');
    let archived = 0;
    for (const id of values) {
      if (archiveSession.run(id).changes) archived += 1;
      deleteHistory.run(id);
      deleteUsage.run(toSessionId(id));
    }
    return archived;
  });
  return archive(ids);
}

/** 删除某会话中 id >= fromMessageId 的全部消息 —— 用于"编辑并重发"时让持久化历史与前端保持一致。 */
export function truncateAiHistoryFrom(sessionId, fromMessageId) {
  assertNoRunningChat([Number(sessionId)]);
  const id = Number(sessionId);
  const fromId = Number(fromMessageId);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(fromId) || fromId <= 0) return 0;
  return db.prepare('DELETE FROM ai_history WHERE session_id = ? AND id >= ?').run(id, fromId).changes;
}

export function clearAiHistory() {
  assertNoRunningChat();
  db.prepare('DELETE FROM ai_history').run();
  db.prepare('DELETE FROM ai_usage').run();
  db.prepare('DELETE FROM ai_sessions').run();
}

/**
 * 读取长期记忆(OneSSH 式加权召回):
 * 先按 updated_at 取 4 倍候选,再在 JS 里按
 *   score = importance × veracityWeight × (0.7 + 0.3 × recency)
 * 排序,recency 为 72h 半衰期(基于 updated_at,重存即续命);
 * veracity 权重 stated=1.0 > unknown=0.8 > inferred=0.7 > tool=0.5。
 * 老而重要的记忆不再被纯时间排序挤掉。
 */
const VERACITY_WEIGHT = { stated: 1.0, unknown: 0.8, inferred: 0.7, tool: 0.5 };
const RECALL_HALF_LIFE_HOURS = 72;
const AI_MEMORY_SELECT = `SELECT id, scope, scope_id AS scopeId, memory_key AS memoryKey, value, source, confidence,
  importance, veracity, last_recalled_at AS lastRecalledAt, recall_count AS recallCount,
  event_type AS eventType, occurred_at AS occurredAt, related_keys AS relatedKeys,
  created_at AS createdAt, updated_at AS updatedAt FROM ai_memories`;

function aiMemoryTimestamp(value) {
  const text = String(value || '').trim();
  // SQLite datetime('now') is UTC; an offset-free JS Date would use the host TZ.
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(text)
    ? text.replace(' ', 'T') + 'Z' : text;
  const stamp = Date.parse(normalized);
  return Number.isFinite(stamp) ? stamp : null;
}

function rankAiMemory(row, now = Date.now()) {
  const stamp = aiMemoryTimestamp(row.updatedAt) ?? aiMemoryTimestamp(row.createdAt) ?? now;
  const ageHours = Math.max(0, (now - stamp) / 3600000);
  const recency = Math.exp((-Math.LN2 * ageHours) / RECALL_HALF_LIFE_HOURS);
  const weight = VERACITY_WEIGHT[row.veracity] ?? 0.8;
  return { ...row, score: Number((Number(row.importance ?? 0.5) * weight * (0.7 + 0.3 * recency)).toFixed(4)) };
}

export function listAiMemories(limit = 100, query = '', database = db) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 200));
  const text = String(query || '').trim();
  const candidateLimit = Math.min(Math.max(safeLimit * 4, 50), 400);
  const where = text ? `WHERE memory_key LIKE ? ESCAPE '\\' OR value LIKE ? ESCAPE '\\'` : '';
  const like = text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : '';
  const rows = database.prepare(`${AI_MEMORY_SELECT} ${where}
    ORDER BY updated_at DESC, id DESC LIMIT ?
  `).all(...(text ? [like, like, candidateLimit] : [candidateLimit]));
  const now = Date.now();
  return rows
    .map((row) => rankAiMemory(row, now))
    .sort((a, b) => b.score - a.score || b.recallCount - a.recallCount || (aiMemoryTimestamp(b.updatedAt) ?? 0) - (aiMemoryTimestamp(a.updatedAt) ?? 0))
    .slice(0, safeLimit);
}

/** 召回即计数:recall_count+1、last_recalled_at=now,作为衰减与排序的输入。 */
export function recordAiMemoryRecall(ids = [], database = db) {
  const clean = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((value) => Number.isSafeInteger(value) && value > 0))];
  if (!clean.length) return 0;
  const touch = database.transaction((list) => {
    const stmt = database.prepare(`UPDATE ai_memories SET recall_count = recall_count + 1, last_recalled_at = datetime('now') WHERE id = ?`);
    let touched = 0;
    for (const id of list) touched += stmt.run(id).changes;
    return touched;
  });
  return touch(clean);
}

/**
 * memory_sleep 记忆维护(借鉴 OneSSH engine.Sleep,纯确定性,无 LLM):
 *  1) 去重:同 value(同银行)保留重要度最高/最早一条,合并 recall_count;
 *  2) 衰减:内容更新与最近召回均早于 decayDays 的记忆 importance×0.9(地板 0.05);
 *  3) 清理:创建与更新均超 pruneDays、importance≤0.1 且从未被召回的记忆删除。
 */
export function sleepAiMemories({ decayDays = 30, pruneDays = 90, decayFactor = 0.9, importanceFloor = 0.05, database = db } = {}) {
  const report = { deduped: 0, decayed: 0, pruned: 0 };
  const sqliteDate = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  const sleep = database.transaction(() => {
    const rows = database.prepare('SELECT id, scope, scope_id, value, importance, recall_count, last_recalled_at, created_at, updated_at FROM ai_memories ORDER BY id ASC').all();
    const groups = new Map();
    for (const row of rows) {
      const groupKey = JSON.stringify([row.scope, row.scope_id, row.value]);
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push(row);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const keeper = group.reduce((best, item) => (Number(item.importance) > Number(best.importance) ? item : best), group[0]);
      const totalRecalls = group.reduce((sum, item) => sum + Number(item.recall_count || 0), 0);
      const maxImportance = Math.max(...group.map((item) => Number(item.importance || 0)));
      const dates = field => group.map(item => item[field]).filter(Boolean)
        .sort((a, b) => (aiMemoryTimestamp(a) ?? 0) - (aiMemoryTimestamp(b) ?? 0));
      // Maintenance is not a new user fact or recall. Preserve the group's real
      // history, including a recent recall belonging to a lower-ranked duplicate.
      database.prepare('UPDATE ai_memories SET importance = ?, recall_count = ?, last_recalled_at = ?, created_at = ?, updated_at = ? WHERE id = ?')
        .run(maxImportance, totalRecalls, dates('last_recalled_at').at(-1) ?? null,
          dates('created_at')[0], dates('updated_at').at(-1), keeper.id);
      const drop = database.prepare('DELETE FROM ai_memories WHERE id = ?');
      for (const item of group) if (item.id !== keeper.id) report.deduped += drop.run(item.id).changes;
    }
    const decayCutoff = sqliteDate(Date.now() - (Number(decayDays) || 30) * 86400000);
    report.decayed = database.prepare(
      `UPDATE ai_memories SET importance = MAX(?, importance * ?) WHERE importance > ?
       AND julianday(updated_at) < julianday(?)
       AND (last_recalled_at IS NULL OR julianday(last_recalled_at) < julianday(?))`
    ).run(importanceFloor, decayFactor, importanceFloor, decayCutoff, decayCutoff).changes;
    const pruneCutoff = sqliteDate(Date.now() - (Number(pruneDays) || 90) * 86400000);
    report.pruned = database.prepare(
      `DELETE FROM ai_memories WHERE importance <= 0.1 AND recall_count = 0
       AND julianday(created_at) < julianday(?) AND julianday(updated_at) < julianday(?)`
    ).run(pruneCutoff, pruneCutoff).changes;
  });
  sleep();
  return report;
}

const VERACITY_ENUM = ['stated', 'inferred', 'tool', 'unknown'];

export function upsertAiMemory(memoryKey, value, source = 'conversation', confidence = 'medium', { importance, veracity, eventType, occurredAt, relatedKeys } = {}) {
  const rawKey = String(memoryKey || '').trim().slice(0, 160);
  if (isSensitiveKey(rawKey) || String(redactSecretValue(rawKey)) !== rawKey) {
    throw Object.assign(new Error('长期记忆不能使用密钥字段名或包含已知密钥值的 key'), { statusCode: 400 });
  }
  const key = rawKey;
  const content = String(redactSecretValue(String(value || '').trim())).slice(0, 4000);
  if (!key || !content || content === '[REDACTED]') {
    throw Object.assign(new Error('记忆 key 和非敏感内容不能为空'), { statusCode: 400 });
  }
  const importanceValue = Number.isFinite(Number(importance))
    ? Math.min(Math.max(Number(importance), 0), 1)
    : 0.5;
  const veracityValue = VERACITY_ENUM.includes(String(veracity || '')) ? String(veracity) : 'stated';
  const eventTypeValue = ['semantic', 'episodic', 'procedural'].includes(String(eventType || '')) ? String(eventType) : 'semantic';
  const occurredAtValue = occurredAt ? String(occurredAt).slice(0, 32) : null;
  const relatedKeysValue = relatedKeys ? JSON.stringify(Array.isArray(relatedKeys) ? relatedKeys.slice(0, 20) : [String(relatedKeys)]).slice(0, 2000) : null;
  db.prepare(`
    INSERT INTO ai_memories(scope, scope_id, memory_key, value, source, confidence, importance, veracity, event_type, occurred_at, related_keys, updated_at)
    VALUES('global', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(scope, scope_id, memory_key) DO UPDATE SET
      value = excluded.value, source = excluded.source, confidence = excluded.confidence,
      importance = MAX(ai_memories.importance, excluded.importance),
      veracity = excluded.veracity, event_type = excluded.event_type,
      occurred_at = COALESCE(excluded.occurred_at, ai_memories.occurred_at),
      related_keys = COALESCE(excluded.related_keys, ai_memories.related_keys),
      updated_at = datetime('now')
  `).run(
    key,
    content,
    String(source || 'conversation').slice(0, 64),
    String(confidence || 'medium').slice(0, 32),
    importanceValue,
    veracityValue,
    eventTypeValue,
    occurredAtValue,
    relatedKeysValue,
  );
  const saved = db.prepare(`${AI_MEMORY_SELECT} WHERE scope = 'global' AND scope_id = '' AND memory_key = ?`).get(key);
  return saved ? rankAiMemory(saved) : null;
}

export function deleteAiMemory(memoryKey) {
  return db.prepare('DELETE FROM ai_memories WHERE memory_key = ?').run(String(memoryKey || '').trim()).changes > 0;
}

/** List episodic memories (event-type filtered, time-ordered). */
export function listEpisodicMemories(limit = 50, eventType = null) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  let where = '';
  const params = [];
  if (eventType) {
    where = 'WHERE event_type = ?';
    params.push(String(eventType).slice(0, 32));
  }
  params.push(safeLimit);
  const rows = db.prepare(`${AI_MEMORY_SELECT} ${where} ORDER BY COALESCE(occurred_at, created_at) DESC LIMIT ?`).all(...params);
  return rows.map(row => ({
    ...row,
    relatedKeys: row.relatedKeys ? (() => { try { return JSON.parse(row.relatedKeys); } catch { return []; } })() : [],
  }));
}

/** 创建 Agent 执行计划,返回 planId。 */
export function createAgentPlan(sessionId, userMessage, planJson, projectId = null, containerId = null) {
  const planId = `plan-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  db.prepare(
    'INSERT INTO agent_plans(id, session_id, user_message, plan_json, status, project_id, container_id) VALUES(?, ?, ?, ?, ?, ?, ?)'
  ).run(
    planId,
    toSessionId(sessionId),
    String(redactSecretValue(String(userMessage || ''))),
    JSON.stringify(planJson || {}),
    'pending',
    projectId || null,
    containerId || null
  );
  return planId;
}

export function getAgentPlan(planId) {
  return db.prepare('SELECT * FROM agent_plans WHERE id = ?').get(planId) || null;
}

export function updateAgentPlan(planId, patch = {}) {
  const current = getAgentPlan(planId);
  if (!current) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const resultJson = patch.resultJson !== undefined ? JSON.stringify(redactSecretValue(patch.resultJson)) : current.result_json;
  const executedAt = patch.executedAt !== undefined ? patch.executedAt : current.executed_at;
  // plan_json 也承担待恢复执行的输入载荷；不能在落库时改写它，否则会改变 env/config 等写操作语义。
  // 所有 API 返回计划前统一执行递归脱敏；SQLite 文件本身不提供静态加密，须限制文件与备份访问。
  const planJson = patch.planJson !== undefined ? JSON.stringify(patch.planJson) : current.plan_json;
  const progressStage = patch.progressStage !== undefined ? String(patch.progressStage || '') : current.progress_stage;
  const progressPercent = patch.progressPercent !== undefined ? Number(patch.progressPercent) : current.progress_percent;
  const currentStepIndex = patch.currentStepIndex !== undefined ? Number(patch.currentStepIndex) : current.current_step_index;
  const updatedAt = patch.updatedAt !== undefined ? patch.updatedAt : current.updated_at;
  db.prepare(`
    UPDATE agent_plans
    SET status = ?, result_json = ?, executed_at = ?, plan_json = ?,
        progress_stage = ?, progress_percent = ?, current_step_index = ?, updated_at = ?
    WHERE id = ?
  `).run(status, resultJson, executedAt, planJson, progressStage, progressPercent, currentStepIndex, updatedAt, planId);
  return getAgentPlan(planId);
}

export function listAgentPlans(limit = 30) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 30, 100));
  return db.prepare('SELECT * FROM agent_plans ORDER BY id DESC LIMIT ?').all(safeLimit);
}

function canonicalAgentAuditValue(value) {
  if (Array.isArray(value)) return value.map(canonicalAgentAuditValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalAgentAuditValue(value[key])]));
  }
  return value;
}

function canonicalAgentAuditJson(value) {
  return JSON.stringify(redactSecretValue(canonicalAgentAuditValue(value || {})));
}

export function recordAgentExecution(planId, toolName, params, status = 'pending') {
  const execId = `exec-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  // 参数正文与指纹均基于脱敏视图，避免在审计字段或可离线猜测的哈希中保存秘密。
  const safeParamsJson = canonicalAgentAuditJson(params);
  db.prepare(
    'INSERT INTO agent_executions(id, plan_id, tool_name, parameters, status) VALUES(?, ?, ?, ?, ?)'
  ).run(execId, planId, String(toolName || ''), safeParamsJson, String(status || 'pending'));
  db.prepare('UPDATE agent_executions SET parameters_hash = ? WHERE id = ?')
    .run(createHash('sha256').update(safeParamsJson).digest('hex'), execId);
  return execId;
}

export function updateAgentExecution(execId, { status, result, error, durationMs, confirmedBy, confirmedAt, confirmationStatus, parameters, parametersHash } = {}) {
  const current = db.prepare('SELECT * FROM agent_executions WHERE id = ?').get(execId);
  if (!current) return null;
  const nextStatus = status !== undefined ? String(status) : current.status;
  const nextResult = result !== undefined ? JSON.stringify(redactSecretValue(result)) : current.result;
  const nextError = error !== undefined ? redactSecretValue(String(error)) : current.error;
  const nextDuration = durationMs !== undefined ? Number(durationMs) : current.duration_ms;
  const nextConfirmedBy = confirmedBy !== undefined ? confirmedBy : current.confirmed_by;
  const nextConfirmedAt = confirmedAt !== undefined ? confirmedAt : current.confirmed_at;
  const nextConfirmationStatus = confirmationStatus !== undefined ? String(confirmationStatus) : current.confirmation_status;
  const nextParameters = parameters !== undefined ? canonicalAgentAuditJson(parameters) : current.parameters;
  const nextParametersHash = parametersHash !== undefined
    ? String(parametersHash)
    : parameters !== undefined
      ? createHash('sha256').update(nextParameters).digest('hex')
      : current.parameters_hash;
  db.prepare(`
    UPDATE agent_executions
    SET status = ?, result = ?, error = ?, duration_ms = ?, confirmed_by = ?, confirmed_at = ?,
        confirmation_status = ?, parameters = ?, parameters_hash = ?
    WHERE id = ?
  `).run(nextStatus, nextResult, nextError, nextDuration, nextConfirmedBy, nextConfirmedAt,
    nextConfirmationStatus, nextParameters, nextParametersHash, execId);
  return db.prepare('SELECT * FROM agent_executions WHERE id = ?').get(execId);
}

export function listAgentExecutions(planId, limit = 100) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  if (planId) {
    return db.prepare('SELECT * FROM agent_executions WHERE plan_id = ? ORDER BY id ASC LIMIT ?').all(planId, safeLimit);
  }
  return db.prepare('SELECT * FROM agent_executions ORDER BY id DESC LIMIT ?').all(safeLimit);
}

/** 记录用户对某次执行计划的评分与反馈。 */
export function recordAgentFeedback(planId, rating, feedbackText = '') {
  const current = getAgentPlan(planId);
  if (!current) return null;
  const safeRating = rating == null ? null : Math.max(1, Math.min(Number(rating) || 5, 5));
  db.prepare(`
    UPDATE agent_plans
    SET rating = ?, feedback_text = ?, feedback_at = ?
    WHERE id = ?
  `).run(safeRating, String(redactSecretValue(String(feedbackText || ''))).slice(0, 2000), new Date().toISOString(), planId);
  return getAgentPlan(planId);
}

/** 带反馈的计划列表,供反馈循环 UI 使用。 */
export function listAgentFeedback(limit = 50) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare(`
    SELECT id, user_message AS userMessage, status, rating, feedback_text AS feedbackText,
           feedback_at AS feedbackAt, created_at AS createdAt
    FROM agent_plans
    WHERE feedback_text <> '' OR rating IS NOT NULL
    ORDER BY id DESC LIMIT ?
  `).all(safeLimit);
}

export function addPerformanceBaseline(label, snapshot) {
  const result = db.prepare(
    'INSERT INTO performance_baselines(label, snapshot) VALUES(?, ?)'
  ).run(String(label || ''), JSON.stringify(snapshot || {}));
  return Number(result.lastInsertRowid);
}

export function listPerformanceBaselines(limit = 20) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
  return db.prepare('SELECT * FROM performance_baselines ORDER BY id DESC LIMIT ?').all(safeLimit);
}

export function addAlertEvent({ key, title, detail, priority = 'warning', to = null, logs = '' }) {
  // 同一 key 的未读事件先静默,避免重复刷屏
  db.prepare('UPDATE alert_events SET muted = 1 WHERE key = ? AND read = 0 AND muted = 0').run(key);
  const result = db.prepare(`
    INSERT INTO alert_events(key, title, detail, priority, target, logs)
    VALUES(?, ?, ?, ?, ?, ?)
  `).run(key || '', String(title || ''), String(detail || ''), String(priority || 'warning'), to || null, String(logs || '').slice(0, 20000));
  return db.prepare('SELECT * FROM alert_events WHERE id = ?').get(Number(result.lastInsertRowid));
}

export function listAlertEvents(limit = 50) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare("SELECT * FROM alert_events WHERE NOT EXISTS (SELECT 1 FROM event_dispositions d WHERE d.event_key='legacy-alert-' || alert_events.id AND d.archived_at IS NOT NULL) ORDER BY id DESC LIMIT ?").all(safeLimit);
}

export function updateAlertEvent(id, patch = {}) {
  const current = db.prepare('SELECT * FROM alert_events WHERE id = ?').get(id);
  if (!current) return null;
  const read = patch.read !== undefined ? (patch.read ? 1 : 0) : current.read;
  const muted = patch.muted !== undefined ? (patch.muted ? 1 : 0) : current.muted;
  db.prepare("UPDATE alert_events SET read = ?, muted = ?, updated_at = datetime('now') WHERE id = ?").run(read, muted, id);
  return db.prepare('SELECT * FROM alert_events WHERE id = ?').get(id);
}

export function pruneAlertEvents(days = 7) {
  const safeDays = Math.max(1, Number(days) || 7);
  return archiveSettledRecords('alert_events', 'legacy-alert-', "read=1 AND muted=1", safeDays);
}

/** 守护模式:写入某条告警事件的 AI 诊断结果。 */
export function setAlertEventDiagnosis(id, diagnosis) {
  return db.prepare("UPDATE alert_events SET diagnosis = ?, updated_at = datetime('now') WHERE id = ?")
    .run(String(diagnosis || '').slice(0, 20000), Number(id)).changes > 0;
}

export function createSession(tokenHash, expiresAt, accountId = null) {
  db.prepare("DELETE FROM sessions WHERE julianday(expires_at) <= julianday('now')").run();
  db.prepare('INSERT INTO sessions(token_hash, expires_at, account_id) VALUES(?, ?, ?)').run(tokenHash, expiresAt, accountId);
}

export function hasSession(tokenHash) {
  return !!db.prepare(
    "SELECT 1 FROM sessions WHERE token_hash = ? AND julianday(expires_at) > julianday('now')"
  ).get(tokenHash);
}

export function deleteSession(tokenHash) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  notifyAuthRevoked();
}

export function clearSessions() {
  db.prepare('DELETE FROM sessions').run();
  notifyAuthRevoked();
}

export function getProjectPreference(projectId) {
  return db.prepare(
    'SELECT managed, favorite, note, operational_intent AS operationalIntent FROM project_preferences WHERE project_id = ?'
  ).get(projectId) || { managed: 0, favorite: 0, note: '', operationalIntent: 'unknown' };
}

export function getProjectMountEnabled(projectId) {
  return !!db.prepare('SELECT mount_enabled FROM project_preferences WHERE project_id = ?').get(projectId)?.mount_enabled;
}

export function setProjectPreference(projectId, { managed, mountEnabled, favorite, note, operationalIntent }) {
  if (operationalIntent !== undefined && !['unknown', 'running', 'stopped', 'maintenance'].includes(operationalIntent)) throw new Error('无效的项目运行意图');
  const current = getProjectPreference(projectId);
  const currentMountEnabled = getProjectMountEnabled(projectId);
  const nextManaged = typeof managed === 'boolean' ? Number(managed) : current.managed;
  const nextMountEnabled = typeof mountEnabled === 'boolean' ? Number(mountEnabled) : Number(currentMountEnabled);
  const nextFavorite = typeof favorite === 'boolean' ? Number(favorite) : current.favorite;
  const nextIntent = operationalIntent ?? current.operationalIntent;
  const nextNote = typeof note === 'string' ? note.slice(0, 500) : current.note;
  db.prepare(`
    INSERT INTO project_preferences(project_id, managed, mount_enabled, favorite, note, operational_intent, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(project_id) DO UPDATE SET
      managed = excluded.managed,
      mount_enabled = excluded.mount_enabled,
      favorite = excluded.favorite,
      note = excluded.note,
      operational_intent = excluded.operational_intent,
      updated_at = excluded.updated_at
  `).run(projectId, nextManaged, nextMountEnabled, nextFavorite, nextNote, nextIntent);
  return { managed: !!nextManaged, favorite: !!nextFavorite, note: nextNote, operationalIntent: nextIntent };
}

/** Register new projects before their first container exists so failed deployments remain editable. */
export function registerCustomComposeProject({ projectId, hostId, projectName, workingDir, composeFile, owner = 'Personal' }) {
  db.prepare(`
    INSERT INTO custom_compose_projects(project_id, host_id, project_name, working_dir, compose_file, owner)
    VALUES(?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      host_id = excluded.host_id,
      project_name = excluded.project_name,
      working_dir = excluded.working_dir,
      compose_file = excluded.compose_file,
      owner = excluded.owner
  `).run(projectId, hostId, projectName, workingDir, composeFile, owner);
}

export function listCustomComposeProjects(hostId) {
  return db.prepare(`
    SELECT project_id AS projectId, host_id AS hostId, project_name AS projectName,
           working_dir AS workingDir, compose_file AS composeFile, owner,
           created_at AS createdAt
    FROM custom_compose_projects WHERE host_id = ? ORDER BY created_at, project_name
  `).all(hostId);
}

export function deleteCustomComposeProject(projectId) {
  return db.prepare('DELETE FROM custom_compose_projects WHERE project_id = ?').run(projectId).changes > 0;
}

export function setProjectManagement(discoveredProjectIds, managedProjectIds, mountProjectIds = null) {
  const managedSet = new Set(managedProjectIds);
  const mountSet = new Set(mountProjectIds || []);
  const update = db.transaction(() => {
    // 保存的是完整允许列表；先撤销旧授权，避免暂时消失的项目日后自动恢复权限。
    db.prepare("UPDATE project_preferences SET managed = 0, mount_enabled = 0, updated_at = datetime('now') WHERE managed <> 0 OR mount_enabled <> 0").run();
    for (const projectId of discoveredProjectIds.filter((id) => managedSet.has(id))) {
      setProjectPreference(projectId, { managed: true, mountEnabled: mountSet.has(projectId) });
    }
  });
  update();
  return {
    managedProjectIds: discoveredProjectIds.filter((id) => managedSet.has(id)),
    mountProjectIds: discoveredProjectIds.filter((id) => managedSet.has(id) && mountSet.has(id)),
  };
}

export function setProjectMounts(discoveredProjectIds, managedProjectIds, mountProjectIds) {
  return setProjectManagement(discoveredProjectIds, managedProjectIds, mountProjectIds);
}

/** Compose 备份每项目保留份数:maintenance.pruneComposeBackups 与这里共用同一常量,防止两处漂移。 */
export const COMPOSE_BACKUP_KEEP = 20;

export function addComposeBackup(projectId, filePath, content, reason = 'save') {
  // 插入与保留策略必须是同一事务，避免清理失败时留下半完成的备份写入。
  return db.transaction(() => {
    const result = db.prepare(
      'INSERT INTO compose_backups(project_id, file_path, content, reason) VALUES(?, ?, ?, ?)'
    ).run(projectId, filePath, content, reason);
    db.prepare(`
      DELETE FROM compose_backups
      WHERE project_id = ? AND id NOT IN (
        SELECT id FROM compose_backups WHERE project_id = ? ORDER BY id DESC LIMIT ${COMPOSE_BACKUP_KEEP}
      )
    `).run(projectId, projectId);
    return Number(result.lastInsertRowid);
  })();
}

/** 将同一次升级的多个 Compose 文件作为一个备份批次原子写入。 */
export function addComposeBackupBatch(projectId, snapshots, reason = 'save') {
  if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('Compose 备份项目标识无效');
  if (!Array.isArray(snapshots) || !snapshots.length || snapshots.length > COMPOSE_BACKUP_KEEP) {
    throw new Error('Compose 备份批次文件数量无效');
  }
  const filePaths = new Set();
  for (const snapshot of snapshots) {
    if (!snapshot || typeof snapshot.filePath !== 'string' || !snapshot.filePath.trim()
      || typeof snapshot.content !== 'string' || filePaths.has(snapshot.filePath)) {
      throw new Error('Compose 备份批次包含无效或重复文件');
    }
    filePaths.add(snapshot.filePath);
  }
  if (typeof reason !== 'string' || !reason.trim()) throw new Error('Compose 备份原因无效');

  return db.transaction(() => {
    const insert = db.prepare(
      'INSERT INTO compose_backups(project_id, file_path, content, reason) VALUES(?, ?, ?, ?)'
    );
    const ids = snapshots.map((snapshot) => Number(
      insert.run(projectId, snapshot.filePath, snapshot.content, reason).lastInsertRowid
    ));
    db.prepare(`
      DELETE FROM compose_backups
      WHERE project_id = ? AND id NOT IN (
        SELECT id FROM compose_backups WHERE project_id = ? ORDER BY id DESC LIMIT ${COMPOSE_BACKUP_KEEP}
      )
    `).run(projectId, projectId);
    return ids;
  })();
}

export function listComposeBackups(projectId) {
  return db.prepare(`
    SELECT id, project_id AS projectId, file_path AS filePath, reason, created_at AS createdAt,
           length(content) AS size
    FROM compose_backups WHERE project_id = ? ORDER BY id DESC LIMIT ${COMPOSE_BACKUP_KEEP}
  `).all(projectId);
}

export function getComposeBackup(projectId, id) {
  return db.prepare(`
    SELECT id, project_id AS projectId, file_path AS filePath, content, reason,
           created_at AS createdAt
    FROM compose_backups WHERE project_id = ? AND id = ?
  `).get(projectId, id);
}

export function addOperation({ projectId = null, projectName = null, action, status, detail = '' }) {
  const result = db.prepare(`
    INSERT INTO operation_history(project_id, project_name, action, status, detail)
    VALUES(?, ?, ?, ?, ?)
  `).run(projectId, projectName, action, status, String(redactSecretValue(String(detail || ''))).slice(-20000));
  return Number(result.lastInsertRowid);
}

export function pruneOperationHistory(days = 30) {
  const safeDays = Math.max(1, Math.min(Math.floor(Number(days) || 30), 3650));
  return db.prepare(
    "DELETE FROM operation_history WHERE julianday('now') - julianday(created_at) > ?"
  ).run(safeDays);
}

export function listOperations(limit = 100) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  return db.prepare(`
    SELECT id, project_id AS projectId, project_name AS projectName, action, status, detail,
           created_at AS createdAt
    FROM operation_history ORDER BY id DESC LIMIT ?
  `).all(safeLimit);
}

export function listProjectOperations(projectId, limit = 50) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare(`
    SELECT id, project_id AS projectId, project_name AS projectName, action, status, detail,
           created_at AS createdAt
    FROM operation_history WHERE project_id = ? ORDER BY id DESC LIMIT ?
  `).all(projectId, safeLimit);
}

export function createBackgroundJob({ id, type, action, projects, context, unreceived = false }) {
  if (unreceived && type !== 'project.batch' && !(type === 'project.deploy' && action === 'source.deploy' && projects.length === 1)) {
    throw new Error('只有未接收的批量或源码部署请求可以创建关闭记录');
  }
  const insert = db.transaction(() => {
    db.prepare('INSERT INTO background_jobs(id, type, action, status, total) VALUES(?, ?, ?, ?, ?)')
      .run(id, type, action, 'queued', projects.length);
    const statement = db.prepare('INSERT INTO background_job_items(job_id, project_id, project_name, status) VALUES(?, ?, ?, ?)');
    for (const project of projects) statement.run(id, project.id, project.projectName, 'pending');
    if (context) updateDeploymentJob(id, { context });
    if (unreceived) {
      const message = '该请求已关闭，所选项目均未执行。迟到的同标识请求不会启动任务。';
      updateDeploymentJob(id, { result: { ok: false, requestClosed: true, executionStarted: false, outcomeUnknown: false,
        notExecutedProjectIds: projects.map(project => project.id), message } });
      db.prepare("UPDATE background_job_items SET status = 'interrupted', output = ?, finished_at = datetime('now') WHERE job_id = ?")
        .run(message, id);
      updateBackgroundJob(id, 'interrupted', 0);
    }
  });
  insert();
  return getBackgroundJob(id);
}

export function updateBackgroundJob(id, status, completed = null) {
  const timestamps = status === 'running'
    ? "started_at = COALESCE(started_at, datetime('now'))"
    : ['success', 'failed', 'interrupted'].includes(status) ? "finished_at = datetime('now')" : 'finished_at = finished_at';
  db.prepare(`UPDATE background_jobs SET status = ?, completed = COALESCE(?, completed), ${timestamps} WHERE id = ?`)
    .run(status, completed, id);
}

export function updateBackgroundJobItem(id, { status, output = '', exitCode = null }) {
  const timestamps = status === 'running'
    ? "started_at = COALESCE(started_at, datetime('now'))"
    : ['success', 'failed', 'interrupted'].includes(status) ? "finished_at = datetime('now')" : 'finished_at = finished_at';
  db.prepare(`UPDATE background_job_items SET status = ?, output = ?, exit_code = ?, ${timestamps} WHERE id = ?`)
    .run(status, String(output || '').slice(-20000), exitCode, id);
}

export function updateDeploymentJob(id, { context, result } = {}) {
  if (context) db.prepare('UPDATE background_jobs SET context_json = ? WHERE id = ?').run(JSON.stringify(context), id);
  if (result) db.prepare('UPDATE background_jobs SET result_json = ? WHERE id = ?').run(JSON.stringify(result), id);
}

export function getBackgroundJob(id) {
  const job = db.prepare(`
    SELECT id, type, action, status, total, completed, created_at AS createdAt,
           started_at AS startedAt, finished_at AS finishedAt, context_json, result_json
    FROM background_jobs WHERE id = ?
  `).get(id);
  if (!job) return null;
  job.context = safeParse(job.context_json, {}); job.result = safeParse(job.result_json, {});
  delete job.context_json; delete job.result_json;
  job.items = db.prepare(`
    SELECT id, project_id AS projectId, project_name AS projectName, status, output,
           exit_code AS exitCode, started_at AS startedAt, finished_at AS finishedAt
    FROM background_job_items WHERE job_id = ? ORDER BY id
  `).all(id);
  return job;
}

export function listBackgroundJobs(limit = 20) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
  return db.prepare(`
    SELECT id, type, action, status, total, completed, created_at AS createdAt,
           started_at AS startedAt, finished_at AS finishedAt
    FROM background_jobs ORDER BY created_at DESC, rowid DESC LIMIT ?
  `).all(safeLimit);
}

export function interruptRunningBackgroundJobs() {
  const jobs = db.prepare("SELECT id FROM background_jobs WHERE status IN ('queued', 'running')").all();
  const interrupt = db.transaction(() => {
    db.prepare("UPDATE background_jobs SET result_json = json_set(result_json, '$.ok', json('false'), '$.outcomeUnknown', json('true'), '$.message', '服务进程中断，执行结果需核对；不会自动重试') WHERE type IN ('project.deploy', 'project.batch') AND status IN ('queued', 'running')").run();
    db.prepare("UPDATE background_job_items SET status = 'interrupted', finished_at = datetime('now') WHERE status IN ('pending', 'running')").run();
    db.prepare("UPDATE background_jobs SET status = 'interrupted', finished_at = datetime('now') WHERE status IN ('queued', 'running')").run();
  });
  interrupt();
  return jobs.map((job) => job.id);
}

export function createAgentBackgroundTask({ id, sessionId = 0, projectId = null, hostId = null, taskType = 'agent', label = '', idempotencyKey = null }) {
  const taskId = id || `agt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const existing = idempotencyKey
    ? db.prepare('SELECT * FROM agent_background_tasks WHERE idempotency_key = ?').get(String(idempotencyKey))
    : null;
  if (existing) return { ...mapAgentBackgroundTaskRow(existing), replayed: true };
  db.prepare(`
    INSERT INTO agent_background_tasks(id, session_id, project_id, host_id, task_type, label, status, idempotency_key)
    VALUES(?, ?, ?, ?, ?, ?, 'queued', ?)
  `).run(taskId, Number(sessionId) || 0, projectId || null, hostId || null, String(taskType || 'agent').slice(0, 64), String(label || '').slice(0, 200), idempotencyKey ? String(idempotencyKey) : null);
  return getAgentBackgroundTask(taskId);
}

export function getAgentBackgroundTask(id) {
  const row = db.prepare('SELECT * FROM agent_background_tasks WHERE id = ?').get(String(id || ''));
  return row ? mapAgentBackgroundTaskRow(row) : null;
}

export function listAgentBackgroundTasks({ sessionId = null, status = '', limit = 100 } = {}) {
  const conditions = [];
  const params = [];
  if (sessionId !== null && sessionId !== undefined && Number(sessionId) !== 0) {
    conditions.push('session_id = ?');
    params.push(Number(sessionId));
  }
  if (status) { conditions.push('status = ?'); params.push(String(status)); }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return db.prepare(`SELECT * FROM agent_background_tasks ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
    .all(...params, safeLimit).map(mapAgentBackgroundTaskRow);
}

export function updateAgentBackgroundTask(id, patch = {}) {
  const current = getAgentBackgroundTask(id);
  if (!current) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const output = patch.output !== undefined ? String(patch.output || '').slice(-200 * 1024) : current.output;
  const outputBytes = patch.outputBytes !== undefined ? Math.max(0, Number(patch.outputBytes) || 0) : Buffer.byteLength(output, 'utf8');
  const exitCode = patch.exitCode !== undefined ? patch.exitCode : current.exitCode;
  const error = patch.error !== undefined ? String(patch.error || '').slice(0, 2000) : current.error;
  const result = patch.result !== undefined ? JSON.stringify(patch.result || {}) : JSON.stringify(current.result || {});
  const consumed = patch.consumed !== undefined ? Number(!!patch.consumed) : Number(current.consumed);
  const attempt = patch.attempt !== undefined ? Math.max(1, Number(patch.attempt) || 1) : Number(current.attempt) || 1;
  const timestamps = {
    startedAt: patch.startedAt !== undefined ? patch.startedAt : current.startedAt,
    heartbeatAt: patch.heartbeatAt !== undefined ? patch.heartbeatAt : current.heartbeatAt,
    finishedAt: patch.finishedAt !== undefined ? patch.finishedAt : current.finishedAt,
  };
  if (status === 'running' && !timestamps.startedAt) timestamps.startedAt = new Date().toISOString();
  if (['completed', 'failed', 'stopped', 'outcome_unknown'].includes(status) && !timestamps.finishedAt) timestamps.finishedAt = new Date().toISOString();
  db.prepare(`
    UPDATE agent_background_tasks SET status = ?, output = ?, output_bytes = ?, exit_code = ?, error = ?, result_json = ?,
      consumed = ?, attempt = ?, started_at = ?, heartbeat_at = ?, finished_at = ? WHERE id = ?
  `).run(status, output, outputBytes, exitCode, error, result, consumed, attempt,
    timestamps.startedAt, timestamps.heartbeatAt, timestamps.finishedAt, String(id));
  return getAgentBackgroundTask(id);
}

export function markAgentBackgroundTasksUnknown() {
  const rows = db.prepare("SELECT id FROM agent_background_tasks WHERE status IN ('queued', 'running', 'stopping')").all();
  db.prepare("UPDATE agent_background_tasks SET status = 'failed', error = CASE WHEN error = '' THEN '服务进程重启时任务仍在队列中，尚未开始执行；任务参数未持久化，无法安全恢复，请重新发起。' ELSE error END, exit_code = 1, finished_at = datetime('now'), heartbeat_at = datetime('now') WHERE status = 'queued'").run();
  db.prepare("UPDATE agent_background_tasks SET status = 'outcome_unknown', error = CASE WHEN error = '' THEN '服务进程在任务结束前退出；请核对 Docker 实际状态后再决定是否重新执行。' ELSE error END, finished_at = datetime('now'), heartbeat_at = datetime('now') WHERE status IN ('running', 'stopping')").run();
  return rows.map((row) => row.id);
}
export function pruneAgentBackgroundTasks(retentionDays = 7) {
  const days = Math.max(1, Math.min(Number(retentionDays) || 7, 90));
  return db.prepare("DELETE FROM agent_background_tasks WHERE status IN ('completed', 'failed', 'stopped') AND consumed = 1 AND julianday('now') - julianday(finished_at) > ?")
    .run(days).changes;
}

export function clearAgentBackgroundTasks() {
  db.prepare('DELETE FROM agent_background_tasks').run();
}

function mapAgentBackgroundTaskRow(row) {
  return {
    id: row.id,
    sessionId: Number(row.session_id) || 0,
    projectId: row.project_id || null,
    hostId: row.host_id || null,
    taskType: row.task_type,
    label: row.label,
    status: row.status,
    output: row.output || '',
    outputBytes: Number(row.output_bytes) || 0,
    exitCode: row.exit_code == null ? null : Number(row.exit_code),
    error: row.error || '',
    result: safeParse(row.result_json, {}),
    consumed: !!Number(row.consumed),
    attempt: Number(row.attempt) || 1,
    idempotencyKey: row.idempotency_key || null,
    createdAt: row.created_at,
    startedAt: row.started_at,
    heartbeatAt: row.heartbeat_at,
    finishedAt: row.finished_at,
  };
}

export function exportUserData() {
  // docker.hosts 必须整键排除(而非脱敏后导出):SSH 密码/私钥/TLS 证书是明文落库的,
  // 脱敏导出再导入会把无凭据条目回灌覆盖真实凭据;导入侧 allowlist 本就不含该键。
  const settings = Object.fromEntries(
    db.prepare("SELECT key, value FROM settings WHERE key NOT IN ('ai.api_key', 'ai.channels', 'ai.search.api_key', 'auth.password_hash', 'notifications.config', 'docker.hosts')").all()
      .map((row) => [row.key, row.value])
  );
  return {
    exportedAt: new Date().toISOString(),
    settings,
    projectGroups: db.prepare('SELECT id, name, pinned FROM project_groups').all(),
    projectPreferences: db.prepare(
      'SELECT project_id AS projectId, managed, mount_enabled AS mountEnabled, favorite, note, operational_intent AS operationalIntent, group_id AS groupId, host_id AS hostId, updated_at AS updatedAt FROM project_preferences'
    ).all(),
    operations: listOperations(500),
    cron: JSON.parse(db.prepare('SELECT payload FROM cron_state WHERE id = 1').get()?.payload || '{"jobs":[],"history":[]}'),
  };
}

export function importUserData(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('导入文件格式无效');
  const allowedSettings = new Set([
    'ai.base_url', 'ai.model', 'ai.system_prompt', 'ui.refresh_interval', 'ui.log_tail',
    'updates.auto_enabled', 'updates.interval_hours',
  ]);
  const transaction = db.transaction(() => {
    const importedGroups = new Map();
    for (const group of Array.isArray(payload.projectGroups) ? payload.projectGroups.slice(0, 1000) : []) {
      const name = typeof group?.name === 'string' ? group.name.trim() : '';
      if (!name || name.length > 40 || [...name].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) || typeof group.id !== 'string') continue;
      const current = db.prepare('SELECT id FROM project_groups WHERE name=? COLLATE NOCASE').get(name);
      const id = current?.id || randomUUID();
      if (!current) db.prepare('INSERT INTO project_groups(id,name,pinned) VALUES(?,?,?)').run(id, name, Number(!!group.pinned));
      importedGroups.set(group.id, id);
    }
    for (const [key, value] of Object.entries(payload.settings || {})) {
      if (allowedSettings.has(key) && typeof value === 'string') setSetting(key, value);
    }
    for (const preference of payload.projectPreferences || []) {
      if (typeof preference?.projectId !== 'string') continue;
      setProjectPreference(preference.projectId, {
        managed: !!preference.managed,
        mountEnabled: !!preference.mountEnabled,
        favorite: !!preference.favorite,
        note: typeof preference.note === 'string' ? preference.note : '',
        ...(['unknown', 'running', 'stopped', 'maintenance'].includes(preference.operationalIntent) ? { operationalIntent: preference.operationalIntent } : {}),
      });
      if (preference.groupId === null || importedGroups.has(preference.groupId)) db.prepare('UPDATE project_preferences SET group_id=? WHERE project_id=?').run(importedGroups.get(preference.groupId) || null, preference.projectId);
      if (typeof preference.hostId === 'string' && preference.hostId.length <= 128) db.prepare('UPDATE project_preferences SET host_id=? WHERE project_id=?').run(preference.hostId, preference.projectId);
    }
  });
  transaction();
  return { ok: true };
}

// ===== 数据卷备份 =====

const VOLUME_BACKUP_KEEP = 20; // 每个卷最多保留的备份份数,与 compose 备份策略一致

export function addVolumeBackup({ projectId, projectName, volume, file, bytes = 0, host = 'local', archiveDir = null }) {
  const result = db.prepare(
    'INSERT INTO volume_backups(project_id, project_name, volume, file, bytes, host, archive_dir) VALUES(?, ?, ?, ?, ?, ?, ?)'
  ).run(projectId, projectName, volume, file, Number(bytes) || 0, host, archiveDir);
  // 超限清理由服务层负责(pruneVolumeBackups 只查询,删文件与删行必须同处执行)
  return Number(result.lastInsertRowid);
}

export function listVolumeBackups(projectId = '') {
  const rows = projectId
    ? db.prepare('SELECT * FROM volume_backups WHERE project_id = ? ORDER BY id DESC LIMIT 200').all(projectId)
    : db.prepare('SELECT * FROM volume_backups ORDER BY id DESC LIMIT 500').all();
  return rows.map(mapVolumeBackupRow);
}

export function listHostVolumeBackups(hostId) {
  return db.prepare(`SELECT * FROM volume_backups
    WHERE COALESCE(NULLIF(host, ''), 'local') = ?
    ORDER BY id DESC LIMIT 500`).all(hostId).map(mapVolumeBackupRow);
}

function mapVolumeBackupRow(row) {
  return {
    id: Number(row.id),
    projectId: row.project_id,
    projectName: row.project_name,
    volume: row.volume,
    file: row.file,
    bytes: Number(row.bytes) || 0,
    host: row.host,
    verifyStatus: row.verify_status || '',
    verifyFiles: row.verify_files == null ? null : Number(row.verify_files),
    verifyAt: row.verify_at || '',
    createdAt: row.created_at,
  };
}

export function getVolumeBackup(id) {
  const row = db.prepare('SELECT * FROM volume_backups WHERE id = ?').get(Number(id));
  return row ? { ...mapVolumeBackupRow(row), archiveDir: row.archive_dir } : null;
}

/** 记录还原演练结果(status: verified | empty | failed)。 */
export function updateVolumeBackupVerify(id, { status, files = null }) {
  return db.prepare(`
    UPDATE volume_backups
    SET verify_status = ?, verify_files = ?, verify_at = datetime('now')
    WHERE id = ?
  `).run(String(status || ''), files == null ? null : Number(files) || 0, Number(id)).changes > 0;
}

export function deleteVolumeBackupRow(id) {
  return db.prepare('DELETE FROM volume_backups WHERE id = ?').run(Number(id)).changes > 0;
}

/** 同一宿主的(project, volume)只保留最近 N 份,返回被清理的记录(调用方负责删文件)。 */
export function pruneVolumeBackups(projectId, volume, keepOrOptions = VOLUME_BACKUP_KEEP, host = null) {
  const options = keepOrOptions && typeof keepOrOptions === 'object' ? keepOrOptions : {};
  const keep = Number.isInteger(options.keep) && options.keep >= 0
    ? options.keep
    : (Number.isInteger(keepOrOptions) && keepOrOptions >= 0 ? keepOrOptions : VOLUME_BACKUP_KEEP);
  const scopedHost = options.host ?? host;
  const hostClause = scopedHost ? ' AND host = ?' : '';
  const params = scopedHost
    ? [projectId, volume, scopedHost, projectId, volume, scopedHost, keep]
    : [projectId, volume, projectId, volume, keep];
  return db.prepare(`
    SELECT * FROM volume_backups
    WHERE project_id = ? AND volume = ?${hostClause} AND id NOT IN (
      SELECT id FROM volume_backups WHERE project_id = ? AND volume = ?${hostClause} ORDER BY id DESC LIMIT ?
    )
  `).all(...params).map((row) => ({ id: Number(row.id), file: row.file, host: row.host || 'local', archiveDir: row.archive_dir }));
}

// ===== 巡检报告 =====

const INSPECTION_KEEP = 120; // 报告留最近 120 次,容量预测最多回看 30 天,足够

/** 落一条巡检报告,返回行 id。 */
export function addInspection({ source = 'manual', score = 100, grade = 'healthy', findings = [], predictions = [], summary = '', stats = {}, diskUsed = null, diskTotal = null, durationMs = null }) {
  const result = db.prepare(`
    INSERT INTO inspections(source, score, grade, findings_json, predictions_json, summary, stats_json, disk_used, disk_total, duration_ms)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(source || 'manual'),
    Math.max(0, Math.min(Number(score) || 0, 100)),
    String(grade || 'healthy'),
    JSON.stringify(findings || []),
    JSON.stringify(predictions || []),
    String(summary || '').slice(0, 4000),
    JSON.stringify(stats || {}),
    diskUsed == null ? null : Math.round(Number(diskUsed) || 0),
    diskTotal == null ? null : Math.round(Number(diskTotal) || 0),
    durationMs == null ? null : Math.round(Number(durationMs) || 0)
  );
  const id = Number(result.lastInsertRowid);
  // 超限裁剪:同一张表既存报告又存预测样本,不能无限增长。
  db.prepare(`
    DELETE FROM inspections WHERE id NOT IN (SELECT id FROM inspections ORDER BY id DESC LIMIT ?)
  `).run(INSPECTION_KEEP);
  return id;
}

/** 读取一条巡检报告(含解析后的 findings/predictions)。 */
export function getInspection(id) {
  const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(Number(id));
  return row ? mapInspectionRow(row) : null;
}

/** 列出巡检报告,仅返回摘要所需的字段(不含 findings 明细,避免列表接口过重)。 */
export function listInspections(limit = 20) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
  return db.prepare('SELECT * FROM inspections ORDER BY id DESC LIMIT ?').all(safeLimit).map(mapInspectionRow);
}

/** 供容量预测使用的磁盘采样点(按时间正序)。 */
export function listDiskSamples(days = 30, scope = null) {
  const safeDays = Math.max(1, Math.min(Number(days) || 30, 365));
  const cutoff = new Date(Date.now() - safeDays * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  return db.prepare(`
    SELECT created_at AS createdAt, disk_used AS diskUsed, disk_total AS diskTotal
    FROM inspections
    WHERE created_at >= ? AND disk_used IS NOT NULL AND disk_total IS NOT NULL
      AND (? IS NULL OR (json_valid(stats_json) AND
        CASE WHEN json_valid(stats_json) THEN json_extract(stats_json, '$.scope.hostId') END = ? AND
        CASE WHEN json_valid(stats_json) THEN json_extract(stats_json, '$.scope.connectionRevision') END = ? AND
        CASE WHEN json_valid(stats_json) THEN json_extract(stats_json, '$.scope.engineId') END = ? AND
        CASE WHEN json_valid(stats_json) THEN json_extract(stats_json, '$.scope.diskKey') END = ?))
    ORDER BY id ASC
  `).all(cutoff, scope?.hostId ?? null, scope?.hostId ?? null, scope?.connectionRevision ?? null, scope?.engineId ?? null, scope?.diskKey ?? null)
    .map((row) => ({ createdAt: row.createdAt, diskUsed: Number(row.diskUsed) || 0, diskTotal: Number(row.diskTotal) || 0 }));
}

/** 清理超过保留期的巡检报告,返回删除行数。 */
export function pruneInspections(days = 180) {
  const safeDays = Math.max(7, Number(days) || 180);
  return db.prepare("DELETE FROM inspections WHERE julianday('now') - julianday(created_at) > ?").run(safeDays);
}

function mapInspectionRow(row) {
  const parse = (value, fallback) => {
    try { const parsed = JSON.parse(value); return parsed ?? fallback; } catch { return fallback; }
  };
  const stats = parse(row.stats_json, {});
  return {
    id: Number(row.id),
    source: row.source,
    score: stats.assessment?.complete === false ? null : Number(row.score) || 0,
    hostId: stats.scope?.hostId || null,
    hostName: stats.scope?.hostName || null,
    grade: row.grade,
    findings: parse(row.findings_json, []),
    predictions: parse(row.predictions_json, []),
    summary: row.summary,
    stats,
    durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
    createdAt: row.created_at,
  };
}

// ===== 统一资产模型(CMDB) =====

export function upsertAsset({ id, kind, name, displayName = '', hostId = 'local', status = 'unknown', properties = {}, tags = [], owner = '', environment = '', source = 'manual' }) {
  const assetId = id || `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(`
    INSERT INTO assets(id, kind, name, display_name, host_id, status, properties, tags, owner, environment, source, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      kind = excluded.kind,
      name = excluded.name,
      display_name = excluded.display_name,
      host_id = excluded.host_id,
      status = excluded.status,
      properties = excluded.properties,
      tags = excluded.tags,
      owner = excluded.owner,
      environment = excluded.environment,
      source = excluded.source,
      updated_at = excluded.updated_at
  `).run(
    assetId,
    String(kind || 'service'),
    String(name || ''),
    String(displayName || ''),
    String(hostId || 'local'),
    String(status || 'unknown'),
    JSON.stringify(properties || {}),
    JSON.stringify(tags || []),
    String(owner || ''),
    String(environment || ''),
    String(source || 'manual')
  );
  return getAsset(assetId);
}

export function getAsset(id) {
  const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id);
  return row ? mapAssetRow(row) : null;
}

export function listAssets({ kind = '', hostId = '', query = '', limit = 500, offset = 0 } = {}) {
  const conditions = [];
  const params = [];
  if (kind) { conditions.push('kind = ?'); params.push(kind); }
  if (hostId) { conditions.push('host_id = ?'); params.push(hostId); }
  if (query) { conditions.push('(name LIKE ? OR display_name LIKE ? OR owner LIKE ?)'); const like = `%${query}%`; params.push(like, like, like); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 500, 500));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 100000));
  const rows = db.prepare(`SELECT * FROM assets ${where} ORDER BY kind, name LIMIT ? OFFSET ?`).all(...params, safeLimit, safeOffset);
  return rows.map(mapAssetRow);
}

export function deleteAsset(id) {
  return db.prepare('DELETE FROM assets WHERE id = ?').run(id).changes > 0;
}

export function addAssetRelation(sourceId, targetId, relation, properties = {}) {
  db.prepare(`
    INSERT INTO asset_relations(source_id, target_id, relation, properties)
    VALUES(?, ?, ?, ?)
    ON CONFLICT(source_id, target_id, relation) DO UPDATE SET properties = excluded.properties
  `).run(sourceId, targetId, String(relation || 'depends_on'), JSON.stringify(properties || {}));
  return true;
}

export function listAssetRelations({ limit = 500, offset = 0, assetIds = null } = {}) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 500, 500));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 100000));
  const params = [];
  let filter = '';
  if (Array.isArray(assetIds) && assetIds.length) {
    const placeholders = assetIds.map(() => '?').join(',');
    filter = `WHERE r.source_id IN (${placeholders}) AND r.target_id IN (${placeholders})`;
    params.push(...assetIds, ...assetIds);
  }
  return db.prepare(`
    SELECT r.id, r.source_id AS sourceId, r.target_id AS targetId, r.relation, r.properties, r.created_at AS createdAt,
           s.name AS sourceName, s.kind AS sourceKind, t.name AS targetName, t.kind AS targetKind
    FROM asset_relations r
    JOIN assets s ON s.id = r.source_id
    JOIN assets t ON t.id = r.target_id
    ${filter}
    ORDER BY r.id LIMIT ? OFFSET ?
  `).all(...params, safeLimit, safeOffset).map((row) => ({ ...row, properties: safeParse(row.properties, {}) }));
}

export function deleteAssetRelation(id) {
  return db.prepare('DELETE FROM asset_relations WHERE id = ?').run(Number(id)).changes > 0;
}

function mapAssetRow(row) {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    displayName: row.display_name,
    hostId: row.host_id,
    status: row.status,
    properties: safeParse(row.properties, {}),
    tags: safeParse(row.tags, []),
    owner: row.owner,
    environment: row.environment,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ===== 统一事件中心 =====

export function addEventRecord({ eventType = 'alert', source = 'system', title, detail = '', severity = 'info', status = 'open', assetId = null, assetName = '', payload = {} }) {
  const result = db.prepare(`
    INSERT INTO event_records(event_type, source, title, detail, severity, status, asset_id, asset_name, payload)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(eventType || 'alert'),
    String(source || 'system'),
    String(title || ''),
    String(detail || ''),
    String(severity || 'info'),
    String(status || 'open'),
    assetId || null,
    String(assetName || ''),
    JSON.stringify(payload || {})
  );
  return getEventRecord(Number(result.lastInsertRowid));
}

export function getEventRecord(id) {
  const row = db.prepare('SELECT * FROM event_records WHERE id = ?').get(Number(id));
  return row ? mapEventRecordRow(row) : null;
}

export function listEventRecords({ eventType = '', severity = '', status = '', limit = 100 } = {}) {
  const conditions = [];
  const params = [];
  if (eventType) { conditions.push('event_type = ?'); params.push(eventType); }
  if (severity) { conditions.push('severity = ?'); params.push(severity); }
  if (status) { conditions.push('status = ?'); params.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  const rows = db.prepare(`SELECT * FROM event_records ${where} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...params, safeLimit);
  return rows.map(mapEventRecordRow);
}

/** 统一事件视图专用：先过滤旧告警并排除已迁移记录，再限制数量。 */
export function listLegacyEventRecords({ severity = '', status = '', limit = 100 } = {}) {
  // CASE protects historical malformed JSON. Exclude NULL from NOT IN so one
  // unrelated event cannot suppress every legacy alert. SQLite builds the ID
  // set once, rather than scanning all unified events for each candidate alert.
  const legacyId = "json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END, '$.legacyAlertId')";
  const conditions = [`id NOT IN (SELECT ${legacyId} FROM event_records WHERE ${legacyId} IS NOT NULL)`];
  const params = [];
  if (severity) {
    conditions.push("CASE WHEN priority = 'danger' THEN 'danger' WHEN priority = 'info' THEN 'info' ELSE 'warning' END = ?");
    params.push(severity);
  }
  if (status) {
    conditions.push("CASE WHEN read = 0 THEN 'open' WHEN muted = 0 THEN 'acknowledged' ELSE 'resolved' END = ?");
    params.push(status);
  }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  return db.prepare(`SELECT * FROM alert_events WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...params, safeLimit);
}

export function updateEventRecord(id, patch = {}) {
  const current = db.prepare('SELECT * FROM event_records WHERE id = ?').get(Number(id));
  if (!current) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const read = patch.read !== undefined ? (patch.read ? 1 : 0) : current.read;
  db.prepare("UPDATE event_records SET status = ?, read = ?, updated_at = datetime('now') WHERE id = ?").run(status, read, Number(id));
  return getEventRecord(Number(id));
}

export function pruneEventRecords(days = 30) {
  const safeDays = Math.max(1, Number(days) || 30);
  return archiveSettledRecords('event_records', 'event-', "status IN ('resolved','closed','recorded')", safeDays);
}

function archiveSettledRecords(table, prefix, settled, days) {
  // Callers above fix table and predicates; no user-provided SQL identifiers.
  return db.transaction(() => {
    const rows=db.prepare(`SELECT id FROM ${table} WHERE ${settled} AND julianday('now')-julianday(created_at)>? AND NOT EXISTS (SELECT 1 FROM event_dispositions d WHERE d.event_key=? || ${table}.id AND (d.archived_at IS NOT NULL OR d.status IN ('open','acknowledged')))` ).all(days,prefix);
    for(const row of rows) {
      const key=prefix+row.id;
      db.prepare("INSERT INTO event_dispositions(event_key,archived_at) VALUES(?,datetime('now')) ON CONFLICT(event_key) DO UPDATE SET archived_at=excluded.archived_at").run(key);
      db.prepare("INSERT INTO event_disposition_history(event_key,action,actor,detail) VALUES(?,'archived','retention',?)").run(key,JSON.stringify({retained:true,days}));
    }
    return {changes:rows.length};
  })();
}

function mapEventRecordRow(row) {
  return {
    id: Number(row.id),
    eventType: row.event_type,
    source: row.source,
    title: row.title,
    detail: row.detail,
    severity: row.severity,
    status: row.status,
    assetId: row.asset_id,
    assetName: row.asset_name,
    payload: safeParse(row.payload, {}),
    read: Number(row.read) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ===== 容器状态转换历史 =====

/**
 * 记录一次容器状态转换。timestamp 为事件自身的 unix 秒,便于跨重启重放出正确顺序。
 * exitCode/execDuration 只在 die 事件存在,execDuration 单位为秒。
 */
function toNullableNumber(value) {
  // Number(null) === 0,直接 Number() 会把"没有退出码"写成退出码 0,
  // 也会让非 die 事件的 exit_code 从 NULL 变成 0,列表页就会误显示"退出码 0"。
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function addContainerStateEvent({ hostId = 'local', containerId, containerName = '', projectId, projectName = '', action, healthStatus = '', exitCode = null, execDuration = null, timestamp }) {
  const result = db.prepare(`
    INSERT INTO container_state_events(host_id, container_id, container_name, project_id, project_name, action, health_status, exit_code, exec_duration, timestamp)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    hostId,
    String(containerId || ''),
    String(containerName || ''),
    String(projectId || ''),
    String(projectName || ''),
    String(action || ''),
    String(healthStatus || ''),
    toNullableNumber(exitCode),
    toNullableNumber(execDuration),
    Math.floor(toNullableNumber(timestamp) ?? Date.now() / 1000)
  );
  return getContainerStateEvent(Number(result.lastInsertRowid));
}

export function getContainerStateEvent(id) {
  const row = db.prepare('SELECT * FROM container_state_events WHERE id = ?').get(Number(id));
  return row ? mapContainerStateRow(row) : null;
}

export function listContainerStateEvents({ projectId = '', containerId = '', action = '', limit = 200 } = {}) {
  const conditions = [];
  const params = [];
  if (projectId) { conditions.push('project_id = ?'); params.push(projectId); }
  if (containerId) { conditions.push('container_id = ?'); params.push(containerId); }
  if (action) { conditions.push('action = ?'); params.push(action); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 200, 1000));
  const rows = db.prepare(`SELECT * FROM container_state_events ${where} ORDER BY timestamp DESC, id DESC LIMIT ?`).all(...params, safeLimit);
  return rows.map(mapContainerStateRow);
}

/** 取某个时间点(含)之前最近的一条事件,用于推断统计窗口起点的状态。 */
export function getContainerStateEventBefore(containerId, timestamp) {
  const row = db.prepare(
    'SELECT * FROM container_state_events WHERE container_id = ? AND timestamp <= ? ORDER BY timestamp DESC, id DESC LIMIT 1'
  ).get(String(containerId), Math.floor(Number(timestamp)));
  return row ? mapContainerStateRow(row) : null;
}

/** 按窗口批量取事件,按容器分组返回(升序),供可用率计算一次查询完成。 */
export function stateContainerKey(event) { return `${event.hostId || 'local'}:${event.projectId}:${event.containerId}`; }

export function listContainerStateEventsWindow({ projectId = '', since = 0, until = Date.now() / 1000, limit = 5000 } = {}) {
  const conditions = ['timestamp >= ?', 'timestamp <= ?'];
  const params = [Math.floor(Number(since) || 0), Math.floor(Number(until))];
  if (projectId) { conditions.push('project_id = ?'); params.push(projectId); }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 5000, 20000));
  const rows = db.prepare(
    `SELECT * FROM container_state_events WHERE ${conditions.join(' AND ')} ORDER BY container_id, timestamp ASC, id ASC LIMIT ?`
  ).all(...params, safeLimit);
  const grouped = new Map();
  for (const row of rows) {
    const event = mapContainerStateRow(row);
    if (!grouped.has(stateContainerKey(event))) grouped.set(stateContainerKey(event), []);
    grouped.get(stateContainerKey(event)).push(event);
  }
  return { groups: grouped, truncated: rows.length >= safeLimit };
}

/**
 * 每个容器在统计窗口开始之前的最近历史事件与最近状态转换。
 * health_status/create 等事件不改变运行状态,因此状态推断必须单独找最近一次
 * start/stop/die 等状态转换;同时保留最近任意事件用于展示最后活动时间。
 */
export function listContainerStateEventsBeforeWindow({ projectId = '', before = 0, limit = 5000 } = {}) {
  const conditions = ['timestamp < ?'];
  const params = [Math.floor(Number(before) || 0)];
  if (projectId) { conditions.push('project_id = ?'); params.push(projectId); }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 5000, 20000));
  const latestSql = `
    SELECT * FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY host_id, project_id, container_id ORDER BY timestamp DESC, id DESC) AS row_rank
      FROM container_state_events
      WHERE ${conditions.join(' AND ')}
    )
    WHERE row_rank = 1
    ORDER BY container_id
    LIMIT ?
  `;
  const events = db.prepare(latestSql).all(...params, safeLimit).map(mapContainerStateRow);
  const stateActions = ['start', 'unpause', 'restart', 'stop', 'die', 'kill', 'pause', 'destroy'];
  const stateConditions = [...conditions, `action IN (${stateActions.map(() => '?').join(', ')})`];
  const stateEvents = db.prepare(`
    SELECT * FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY host_id, project_id, container_id ORDER BY timestamp DESC, id DESC) AS row_rank
      FROM container_state_events
      WHERE ${stateConditions.join(' AND ')}
    )
    WHERE row_rank = 1
    ORDER BY container_id
    LIMIT ?
  `).all(...params, ...stateActions, safeLimit).map(mapContainerStateRow);
  return {
    events,
    stateEvents,
    truncated: events.length >= safeLimit || stateEvents.length >= safeLimit,
  };
}

/** 窗口内每个容器的最近事件与退出统计,用于列表页的"当前状态"列。 */
export function listContainerStateLatest({ projectId = '', since = 0, limit = 500 } = {}) {
  const conditions = [];
  const params = [];
  if (projectId) { conditions.push('project_id = ?'); params.push(projectId); }
  if (since) { conditions.push('timestamp >= ?'); params.push(Math.floor(Number(since))); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 500, 2000));
  const rows = db.prepare(`
    SELECT * FROM container_state_events
    ${where}
    ORDER BY timestamp DESC, id DESC
    LIMIT ?
  `).all(...params, safeLimit);
  const latest = new Map();
  for (const row of rows) {
    const event = mapContainerStateRow(row);
    if (!latest.has(stateContainerKey(event))) latest.set(stateContainerKey(event), event);
  }
  return latest;
}

export function pruneContainerStateEvents(days = 90) {
  const safeDays = Math.max(1, Number(days) || 90);
  return db.prepare('DELETE FROM container_state_events WHERE timestamp < ?').run(Math.floor(Date.now() / 1000) - safeDays * 86400);
}

function mapContainerStateRow(row) {
  return {
    hostId: row.host_id,
    id: Number(row.id),
    containerId: row.container_id,
    containerName: row.container_name,
    projectId: row.project_id,
    projectName: row.project_name,
    action: row.action,
    healthStatus: row.health_status,
    exitCode: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
    execDuration: row.exec_duration === null || row.exec_duration === undefined ? null : Number(row.exec_duration),
    timestamp: Number(row.timestamp),
    createdAt: row.created_at,
  };
}

// ===== 工作流引擎 =====

export function createWorkflowDefinition({ id, name, description = '', triggerType = 'manual', triggerConfig = {}, nodes = [], enabled = 1 }) {
  const defId = id || `wf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(`
    INSERT INTO workflow_definitions(id, name, description, trigger_type, trigger_config, nodes, enabled)
    VALUES(?, ?, ?, ?, ?, ?, ?)
  `).run(
    defId,
    String(name || ''),
    String(description || ''),
    String(triggerType || 'manual'),
    JSON.stringify(triggerConfig || {}),
    JSON.stringify(nodes || []),
    enabled ? 1 : 0
  );
  return getWorkflowDefinition(defId);
}

export function getWorkflowDefinition(id) {
  const row = db.prepare('SELECT * FROM workflow_definitions WHERE id = ?').get(id);
  return row ? mapWorkflowDefinitionRow(row) : null;
}

export function listWorkflowDefinitions() {
  return db.prepare('SELECT * FROM workflow_definitions ORDER BY created_at DESC').all().map(mapWorkflowDefinitionRow);
}

export function updateWorkflowDefinition(id, patch = {}) {
  const current = getWorkflowDefinition(id);
  if (!current) return null;
  const name = patch.name !== undefined ? String(patch.name) : current.name;
  const description = patch.description !== undefined ? String(patch.description) : current.description;
  const triggerType = patch.triggerType !== undefined ? String(patch.triggerType) : current.triggerType;
  const triggerConfig = patch.triggerConfig !== undefined ? JSON.stringify(patch.triggerConfig) : JSON.stringify(current.triggerConfig);
  const nodes = patch.nodes !== undefined ? JSON.stringify(patch.nodes) : JSON.stringify(current.nodes);
  const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : current.enabled;
  db.prepare(`
    UPDATE workflow_definitions SET name = ?, description = ?, trigger_type = ?, trigger_config = ?, nodes = ?, enabled = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(name, description, triggerType, triggerConfig, nodes, enabled, id);
  return getWorkflowDefinition(id);
}

export function deleteWorkflowDefinition(id) {
  return db.transaction(() => {
    const active = db.prepare(`SELECT COUNT(*) AS count FROM workflow_instances WHERE definition_id = ? AND status IN ('pending', 'running', 'waiting_approval')`).get(id);
    if (Number(active?.count) > 0) {
      throw Object.assign(new Error('此工作流仍有未结束的运行或待审批实例，请先处理或取消这些实例。'), { statusCode: 409, code: 'WORKFLOW_HAS_ACTIVE_INSTANCES' });
    }
    return db.prepare('DELETE FROM workflow_definitions WHERE id = ?').run(id).changes > 0;
  })();
}

export function createWorkflowInstance({ id, definitionId, name = '', status = 'pending', context = {}, idempotencyKey = null, triggerEventId = null }) {
  const instanceId = id || `wfi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const insert = idempotencyKey
    ? db.prepare(`
        INSERT OR IGNORE INTO workflow_instances(id, definition_id, name, status, context, idempotency_key, trigger_event_id)
        VALUES(?, ?, ?, ?, ?, ?, ?)
      `)
    : db.prepare(`
        INSERT INTO workflow_instances(id, definition_id, name, status, context, idempotency_key, trigger_event_id)
        VALUES(?, ?, ?, ?, ?, ?, ?)
      `);
  const inserted = insert.run(instanceId, definitionId, String(name || ''), String(status || 'pending'), JSON.stringify(context || {}), idempotencyKey || null, triggerEventId || null);
  if (idempotencyKey) {
    const row = db.prepare('SELECT id FROM workflow_instances WHERE idempotency_key = ?').get(String(idempotencyKey));
    if (row) return { ...getWorkflowInstance(row.id), replayed: Number(inserted.changes) === 0 };
  }
  return getWorkflowInstance(instanceId);
}

export function getWorkflowInstance(id) {
  const row = db.prepare('SELECT * FROM workflow_instances WHERE id = ?').get(id);
  if (!row) return null;
  const instance = mapWorkflowInstanceRow(row);
  instance.steps = db.prepare('SELECT * FROM workflow_steps WHERE instance_id = ? ORDER BY id').all(id).map(mapWorkflowStepRow);
  return instance;
}

export function markRunningWorkflowInstancesUnknown() {
  const rows = db.prepare("SELECT id FROM workflow_instances WHERE status = 'running'").all();
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(',');
  const mark = db.transaction(() => {
    db.prepare(`UPDATE workflow_steps SET status = 'outcome_unknown', error = '服务进程在步骤结束前退出；请核对实际环境后再决定如何处理。', finished_at = datetime('now') WHERE instance_id IN (${placeholders}) AND status = 'running'`).run(...ids);
    db.prepare(`UPDATE workflow_instances SET status = 'outcome_unknown', result = ?, finished_at = datetime('now'), heartbeat_at = datetime('now') WHERE id IN (${placeholders}) AND status = 'running'`)
      .run(JSON.stringify({ outcomeUnknown: true, reason: 'process_restart' }), ...ids);
  });
  mark();
  return ids;
}

export function touchWorkflowInstance(id, heartbeatAt = new Date().toISOString()) {
  return db.prepare("UPDATE workflow_instances SET heartbeat_at = ? WHERE id = ? AND status = 'running'")
    .run(heartbeatAt, String(id)).changes > 0;
}

export function listWorkflowInstances({ status = '', limit = 50 } = {}) {
  const conditions = [];
  const params = [];
  if (status) { conditions.push('status = ?'); params.push(status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  const rows = db.prepare(`SELECT * FROM workflow_instances ${where} ORDER BY created_at DESC LIMIT ?`).all(...params, safeLimit);
  return rows.map(mapWorkflowInstanceRow);
}
export function updateWorkflowInstance(id, patch = {}) {
  const current = db.prepare('SELECT * FROM workflow_instances WHERE id = ?').get(id);
  if (!current) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const currentNode = patch.currentNode !== undefined ? String(patch.currentNode) : current.current_node;
  const context = patch.context !== undefined ? JSON.stringify(patch.context) : current.context;
  const result = patch.result !== undefined ? JSON.stringify(patch.result) : current.result;
  const startedAt = patch.startedAt !== undefined ? patch.startedAt : current.started_at;
  const finishedAt = patch.finishedAt !== undefined ? patch.finishedAt : current.finished_at;
  const heartbeatAt = patch.heartbeatAt !== undefined ? patch.heartbeatAt : current.heartbeat_at;
  db.prepare(`
    UPDATE workflow_instances SET status = ?, current_node = ?, context = ?, result = ?, started_at = ?, finished_at = ?, heartbeat_at = ?
    WHERE id = ?
  `).run(status, currentNode, context, result, startedAt, finishedAt, heartbeatAt, id);
  return getWorkflowInstance(id);
}

/** 仅当实例仍处于指定状态时更新，避免取消与执行完成互相覆盖。 */
export function updateWorkflowInstanceIfStatus(id, expectedStatuses, patch = {}) {
  const current = db.prepare('SELECT * FROM workflow_instances WHERE id = ?').get(id);
  if (!current) return null;
  const expected = Array.isArray(expectedStatuses) ? expectedStatuses.map(String) : [String(expectedStatuses)];
  if (!expected.includes(String(current.status))) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const currentNode = patch.currentNode !== undefined ? String(patch.currentNode) : current.current_node;
  const context = patch.context !== undefined ? JSON.stringify(patch.context) : current.context;
  const result = patch.result !== undefined ? JSON.stringify(patch.result) : current.result;
  const startedAt = patch.startedAt !== undefined ? patch.startedAt : current.started_at;
  const finishedAt = patch.finishedAt !== undefined ? patch.finishedAt : current.finished_at;
  const heartbeatAt = patch.heartbeatAt !== undefined ? patch.heartbeatAt : current.heartbeat_at;
  const placeholders = expected.map(() => '?').join(',');
  const changed = db.prepare(`
    UPDATE workflow_instances SET status = ?, current_node = ?, context = ?, result = ?, started_at = ?, finished_at = ?, heartbeat_at = ?
    WHERE id = ? AND status IN (${placeholders})
  `).run(status, currentNode, context, result, startedAt, finishedAt, heartbeatAt, id, ...expected).changes;
  return changed ? getWorkflowInstance(id) : null;
}

export function addWorkflowStep({ instanceId, nodeId = '', nodeType = '', status = 'pending', input = {}, output = {}, error = '' }) {
  const result = db.prepare(`
    INSERT INTO workflow_steps(instance_id, node_id, node_type, status, input, output, error)
    VALUES(?, ?, ?, ?, ?, ?, ?)
  `).run(instanceId, String(nodeId || ''), String(nodeType || ''), String(status || 'pending'), JSON.stringify(input || {}), JSON.stringify(output || {}), String(error || ''));
  return Number(result.lastInsertRowid);
}

export function updateWorkflowStep(id, patch = {}) {
  const current = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(Number(id));
  if (!current) return null;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const output = patch.output !== undefined ? JSON.stringify(patch.output) : current.output;
  const error = patch.error !== undefined ? String(patch.error) : current.error;
  const startedAt = patch.startedAt !== undefined ? patch.startedAt : current.started_at;
  const finishedAt = patch.finishedAt !== undefined ? patch.finishedAt : current.finished_at;
  db.prepare(`
    UPDATE workflow_steps SET status = ?, output = ?, error = ?, started_at = ?, finished_at = ?
    WHERE id = ?
  `).run(status, output, error, startedAt, finishedAt, Number(id));
  return db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(Number(id));
}

function mapWorkflowDefinitionRow(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    triggerType: row.trigger_type,
    triggerConfig: safeParse(row.trigger_config, {}),
    nodes: safeParse(row.nodes, []),
    enabled: Number(row.enabled) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapWorkflowInstanceRow(row) {
  return {
    id: row.id,
    definitionId: row.definition_id,
    name: row.name,
    status: row.status,
    currentNode: row.current_node,
    context: safeParse(row.context, {}),
    result: safeParse(row.result, {}),
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    heartbeatAt: row.heartbeat_at || null,
    idempotencyKey: row.idempotency_key || null,
    triggerEventId: row.trigger_event_id || null,
  };
}

function mapWorkflowStepRow(row) {
  return {
    id: Number(row.id),
    instanceId: row.instance_id,
    nodeId: row.node_id,
    nodeType: row.node_type,
    status: row.status,
    input: safeParse(row.input, {}),
    output: safeParse(row.output, {}),
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function safeParse(value, fallback) {
  try { const parsed = JSON.parse(value); return parsed ?? fallback; } catch { return fallback; }
}

// ===== 会话/Agent 审计数据保留策略 =====

/** AI 历史只有一个保留期限来源；边界时刻保留，早于边界才清理。 */
export function normalizeAiRetentionDays(value = getSetting('retention.ai_days', '90')) {
  const days = Number(value);
  return Number.isFinite(days) && days > 0 ? Math.max(7, Math.min(Math.floor(days), 3650)) : 90;
}

function aiRetentionCutoff(days, now) {
  return new Date(Number(now) - normalizeAiRetentionDays(days) * 86400000).toISOString();
}

export function previewAiData(retentionDays, now = Date.now()) {
  const days = normalizeAiRetentionDays(retentionDays);
  const cutoff = aiRetentionCutoff(days, now);
  const count = (table) => db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown')))`).get(cutoff).count;
  return {
    days, cutoff,
    counts: {
      plans: count('agent_plans'), history: count('ai_history'), usage: count('ai_usage'),
      executions: db.prepare(`SELECT COUNT(*) AS count FROM agent_executions WHERE plan_id IN (SELECT id FROM agent_plans WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown'))))`).get(cutoff).count,
    },
  };
}

/** 全部定时和手动清理共用事务、期限与计数，并持久化最近成功结果。 */
export function pruneAiData(retentionDays, now = Date.now()) {
  const days = normalizeAiRetentionDays(retentionDays);
  const cutoff = aiRetentionCutoff(days, now);
  return db.transaction(() => {
    const executions = db.prepare(`DELETE FROM agent_executions WHERE plan_id IN (SELECT id FROM agent_plans WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown'))))`).run(cutoff).changes;
    const plans = db.prepare(`DELETE FROM agent_plans WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown')))`).run(cutoff).changes;
    const history = db.prepare(`DELETE FROM ai_history WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown')))`).run(cutoff).changes;
    const usage = db.prepare(`DELETE FROM ai_usage WHERE julianday(created_at) < julianday(?) AND session_id NOT IN (SELECT session_id FROM agent_runs WHERE status != 'completed' OR id IN (SELECT run_id FROM agent_run_effects WHERE status IN ('started','unknown')))`).run(cutoff).changes;
    const counts = { plans, executions, history, usage };
    const at = new Date(now).toISOString();
    setSetting('retention.ai_last_pruned_at', at);
    setSetting('retention.ai_last_result', JSON.stringify({ days, cutoff, at, counts }));
    return counts;
  })();
}

export function getAiRetentionStatus() {
  let lastResult = null;
  try { lastResult = JSON.parse(getSetting('retention.ai_last_result', 'null')); } catch { /* 旧记录损坏不影响预览。 */ }
  return { ...previewAiData(), lastResult };
}

export default db;

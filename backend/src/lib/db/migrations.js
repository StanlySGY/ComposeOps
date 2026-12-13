import { installAccountsSchema } from '../accounts-schema.js';
import { installAgentRunsSchema } from '../agent-runs-schema.js';
import { installSreObservabilitySchema } from '../sre-observability-schema.js';
import { installSreAnalysisSchema } from '../sre-analysis-schema.js';
import { installSreBusinessSchema } from '../sre-business-schema.js';
import { installSreOnboardingSchema } from '../sre-onboarding-schema.js';
import { installStorageBudgetSchema } from '../storage-budget-schema.js';
import db from './connection.js';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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
      WHERE archive_dir IS NULL`).run(path.join(__dirname, '../../../data/volume-backups'));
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
  { version: 47, name: 'AI学习闭环: 知识质量反馈 + 操作序列记录', up(database) {
    // operational_knowledge 新增置信度相关列
    addColumn(database, 'operational_knowledge', 'confidence', 'REAL DEFAULT 0.5');
    addColumn(database, 'operational_knowledge', 'last_success_at', 'TEXT');
    addColumn(database, 'operational_knowledge', 'last_failure_at', 'TEXT');
    addColumn(database, 'operational_knowledge', 'context_signature', "TEXT DEFAULT ''");
    addColumn(database, 'operational_knowledge', 'sequence_pattern', "TEXT DEFAULT '[]'");
    
    // 新表：操作序列记录（用于模式提取）
    database.exec(`
      CREATE TABLE IF NOT EXISTS operation_sequences (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        project_id TEXT DEFAULT '',
        service_name TEXT DEFAULT '',
        tool_name TEXT NOT NULL,
        params_hash TEXT NOT NULL DEFAULT '',
        success INTEGER NOT NULL,
        error_category TEXT DEFAULT '',
        timestamp TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_opseq_session ON operation_sequences(session_id);
      CREATE INDEX IF NOT EXISTS idx_opseq_tool ON operation_sequences(tool_name);
    `);
  } },
  { version: 48, name: '知识质量反馈: knowledge_usage_log 表', up(database) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_usage_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        knowledge_id INTEGER NOT NULL,
        tool_name TEXT DEFAULT '',
        success INTEGER NOT NULL DEFAULT 0,
        used_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_kul_session ON knowledge_usage_log(session_id);
      CREATE INDEX IF NOT EXISTS idx_kul_knowledge ON knowledge_usage_log(knowledge_id);
      CREATE INDEX IF NOT EXISTS idx_kul_used_at ON knowledge_usage_log(used_at);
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

import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from '../src/lib/sqlite.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { addColumn, runMigrations as migrate } from '../src/lib/db.js';

function runMigrations(db, migrations) {
  db.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)');
  if (db.pragma('user_version', { simple: true }) >= 5) {
    db.exec('CREATE TABLE IF NOT EXISTS volume_backups(id INTEGER PRIMARY KEY, host TEXT)');
  }
  return migrate(db, migrations);
}

test('db-migrations: addColumn 幂等——列已存在时返回 false 且不抛错', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY)');
  assert.equal(addColumn(db, 't', 'name', 'TEXT'), true);
  assert.equal(addColumn(db, 't', 'name', 'TEXT'), false);
  assert.equal(db.prepare('PRAGMA table_info(t)').all().filter((c) => c.name === 'name').length, 1);
});

test('db-migrations: runMigrations 对空库应用全部迁移并更新 user_version', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE project_preferences(project_id TEXT PRIMARY KEY);
    CREATE TABLE ai_history(id INTEGER PRIMARY KEY);
    CREATE TABLE alert_events(id INTEGER PRIMARY KEY);
    CREATE TABLE agent_plans(id INTEGER PRIMARY KEY);
    CREATE TABLE ai_sessions(session_id INTEGER PRIMARY KEY);
    CREATE TABLE operation_history(id INTEGER PRIMARY KEY, project_id TEXT, created_at TEXT);
    CREATE TABLE compose_backups(id INTEGER PRIMARY KEY, project_id TEXT, created_at TEXT);
  `);
  assert.equal(db.pragma('user_version', { simple: true }), 0);
  const applied = runMigrations(db);
  assert.ok(applied.includes(1));
  assert.ok(applied.includes(2));
  assert.ok(applied.includes(3));
  assert.ok(applied.includes(4));
  assert.ok(applied.includes(5));
  assert.ok(applied.includes(6));
  assert.ok(applied.includes(7));
  assert.ok(applied.includes(8));
  assert.ok(applied.includes(9));
  assert.ok(applied.includes(10));
  assert.ok(applied.includes(11));
  assert.ok(applied.includes(12));
  assert.ok(applied.includes(13));
  assert.ok(applied.includes(14));
  assert.ok(applied.includes(15));
  assert.ok(applied.includes(16));
  assert.ok(applied.includes(17));
  assert.ok(applied.includes(18));
  assert.ok(applied.includes(19));
  assert.ok(db.pragma('user_version', { simple: true }) >= 42);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'volume_backups'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'assets'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'event_records'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workflow_definitions'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_memories'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_usage'").get());
  // v16:容器状态转换历史(宕机历史跨重启保留)
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'container_state_events'").get());
  // v17:持久化策略和追加式审计表
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_policy_groups'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_policy_rules'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_audit_events'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_background_tasks'").get());
  for (const table of ['ops_tickets', 'ops_mandates', 'ops_assignments', 'ops_reports', 'ops_effects', 'ops_ticket_events']) {
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), 'v19 should create ' + table);
  }
  assert.ok(db.prepare('PRAGMA table_info(workflow_instances)').all().some((c) => c.name === 'heartbeat_at'));
  assert.ok(db.prepare('PRAGMA table_info(workflow_instances)').all().some((c) => c.name === 'idempotency_key'));
  assert.equal(db.prepare('PRAGMA foreign_key_list(agent_audit_events)').all().some((row) => row.from === 'plan_id'), false,
    '审计事件不应随执行计划清理而级联删除');
  // v13:热表索引(ai_history 按 session 查、operation_history/compose_backups 按 project 查)
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_ai_history_session'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_operation_history_project'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_compose_backups_project'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_container_state_container'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_container_state_project'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_container_state_time'").get());
  assert.ok(db.prepare('PRAGMA table_info(project_preferences)').all().some((c) => c.name === 'managed'));
  assert.ok(db.prepare('PRAGMA table_info(ai_history)').all().some((c) => c.name === 'session_id'));
  assert.ok(db.prepare('PRAGMA table_info(agent_plans)').all().some((c) => c.name === 'progress_stage'));
  assert.ok(db.prepare('PRAGMA table_info(agent_plans)').all().some((c) => c.name === 'project_id'));
  // v10/v11: ai_sessions 压缩分界列 + ai_memories 升级为 scope 银行(重要度/veracity/召回计数)
  assert.ok(db.prepare('PRAGMA table_info(ai_sessions)').all().some((c) => c.name === 'compacted_before_id'));
  assert.ok(db.prepare('PRAGMA table_info(ai_sessions)').all().some((c) => c.name === 'compact_summary'));
  const memoryCols = db.prepare('PRAGMA table_info(ai_memories)').all();
  for (const col of ['scope', 'scope_id', 'importance', 'veracity', 'recall_count']) {
    assert.ok(memoryCols.some((c) => c.name === col), `ai_memories 应有列 ${col}`);
  }
});

test('db-migrations: v11 后 upsertAiMemory 走新唯一键,增删查可用', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE project_preferences(project_id TEXT PRIMARY KEY);
    CREATE TABLE ai_history(id INTEGER PRIMARY KEY);
    CREATE TABLE alert_events(id INTEGER PRIMARY KEY);
    CREATE TABLE agent_plans(id INTEGER PRIMARY KEY);
    CREATE TABLE ai_sessions(session_id INTEGER PRIMARY KEY);
  `);
  runMigrations(db);
  // upsertAiMemory/listAiMemories 操作模块单例库;这里直接对内存库验证同款 SQL 的冲突目标。
  const insert = db.prepare(`
    INSERT INTO ai_memories(scope, scope_id, memory_key, value, source, confidence, updated_at)
    VALUES('global', '', ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(scope, scope_id, memory_key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `);
  insert.run('k1', 'v1', 'conversation', 'medium');
  insert.run('k1', 'v2', 'conversation', 'medium');
  const rows = db.prepare('SELECT memory_key, value, scope FROM ai_memories WHERE memory_key = ?').all('k1');
  assert.equal(rows.length, 1, '同 key 二次写入应命中唯一约束走 UPDATE,不产生重复行');
  assert.equal(rows[0].value, 'v2');
  assert.equal(rows[0].scope, 'global');
});

test('db-migrations: v6 创建 inspections 表', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE project_preferences(project_id TEXT PRIMARY KEY);
    CREATE TABLE ai_history(id INTEGER PRIMARY KEY);
    CREATE TABLE alert_events(id INTEGER PRIMARY KEY);
    CREATE TABLE agent_plans(id INTEGER PRIMARY KEY);
    CREATE TABLE ai_sessions(session_id INTEGER PRIMARY KEY);
  `);
  const applied = runMigrations(db);
  assert.ok(applied.includes(6));
  assert.ok(db.pragma('user_version', { simple: true }) >= 42);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'inspections'").get());
  // 验证 inspections 表列结构
  const cols = db.prepare('PRAGMA table_info(inspections)').all();
  assert.ok(cols.some((c) => c.name === 'score'));
  assert.ok(cols.some((c) => c.name === 'grade'));
  assert.ok(cols.some((c) => c.name === 'findings_json'));
  assert.ok(cols.some((c) => c.name === 'created_at'));
  assert.ok(cols.some((c) => c.name === 'disk_used'));
  assert.ok(cols.some((c) => c.name === 'disk_total'));
});

test('db-migrations: v6 前创建 inspections 表后跳过(列不重复添加)', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE inspections(id INTEGER PRIMARY KEY, score INTEGER, grade TEXT, findings_json TEXT, predictions_json TEXT, summary TEXT, stats_json TEXT, disk_used INTEGER, disk_total INTEGER, duration_ms INTEGER, created_at TEXT, source TEXT);
    CREATE TABLE ai_sessions(session_id INTEGER PRIMARY KEY);
  `);
  db.exec('CREATE TABLE project_preferences(project_id TEXT PRIMARY KEY, managed INTEGER, mount_enabled INTEGER)');
  db.pragma('user_version = 6');
  const applied = runMigrations(db);
  assert.ok(!applied.includes(6));
  assert.ok(db.pragma('user_version', { simple: true }) >= 42);
});

test('db-migrations: 已应用版本跳过,重放返回空数组', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE project_preferences(project_id TEXT PRIMARY KEY, managed INTEGER, mount_enabled INTEGER);
    CREATE TABLE ai_history(id INTEGER PRIMARY KEY, session_id INTEGER);
    CREATE TABLE alert_events(id INTEGER PRIMARY KEY, logs TEXT);
    CREATE TABLE agent_plans(id INTEGER PRIMARY KEY, rating INTEGER, feedback_text TEXT, feedback_at TEXT, progress_stage TEXT, progress_percent INTEGER, current_step_index INTEGER, updated_at TEXT, project_id TEXT, container_id TEXT);
    CREATE TABLE ai_sessions(session_id INTEGER PRIMARY KEY);
  `);
  db.exec('CREATE TABLE event_records(id INTEGER PRIMARY KEY, source TEXT, status TEXT, created_at TEXT)');
  db.pragma('user_version = 9');
  const applied = runMigrations(db);
  assert.deepEqual(applied, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48]);
  assert.ok(db.pragma('user_version', { simple: true }) >= 42);
  // v10 未越界:compacted_before_id 只在 v10 加过一次
  assert.ok(db.prepare('PRAGMA table_info(ai_sessions)').all().filter((c) => c.name === 'compacted_before_id').length === 1);
});

test('db-migrations: 真实 user_version=0 历史库(列已在)幂等升到 v4', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mig-legacy-'));
  const dbPath = join(dir, 'legacy.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE project_preferences(project_id TEXT PRIMARY KEY, managed INTEGER, mount_enabled INTEGER);
    CREATE TABLE ai_history(id INTEGER PRIMARY KEY, session_id INTEGER);
    CREATE TABLE alert_events(id INTEGER PRIMARY KEY, logs TEXT);
    CREATE TABLE agent_plans(id INTEGER PRIMARY KEY, rating INTEGER, feedback_text TEXT, feedback_at TEXT, progress_stage TEXT, progress_percent INTEGER, current_step_index INTEGER, updated_at TEXT, project_id TEXT, container_id TEXT);
    CREATE TABLE ai_sessions(session_id INTEGER PRIMARY KEY);
  `);
  db.pragma('user_version = 0');
  db.close();

  const reopened = new Database(dbPath);
  const applied = runMigrations(reopened);
  assert.ok(applied.includes(1));
  assert.ok(applied.includes(2));
  assert.ok(applied.includes(3));
  assert.ok(applied.includes(4));
  assert.ok(reopened.pragma('user_version', { simple: true }) >= 42);
  assert.ok(reopened.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_memories'").get());
  reopened.close();
  rmSync(dir, { recursive: true, force: true });
});

test('db-migrations: 失败的迁移不提交版本号(事务包裹)', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY)');
  const badMigrations = [{ version: 99, name: 'broken', up: () => { throw new Error('fail'); } }];
  assert.throws(() => runMigrations(db, badMigrations), /fail/);
  assert.equal(db.pragma('user_version', { simple: true }), 0);
});


test('v33→34 保留既有项目权限、备注和运行意图，删组仅解除归属', () => {
  const database = new Database(':memory:');
  try {
    database.pragma('foreign_keys = ON');
    database.exec("CREATE TABLE project_preferences(project_id TEXT PRIMARY KEY, managed INTEGER, mount_enabled INTEGER, favorite INTEGER, note TEXT, operational_intent TEXT); INSERT INTO project_preferences VALUES('existing',1,1,1,'备注','maintenance'); PRAGMA user_version=33");
    database.exec('CREATE TABLE event_records(id INTEGER PRIMARY KEY, source TEXT, status TEXT, created_at TEXT)');
    assert.deepEqual(runMigrations(database), [34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48]);
    const before = database.prepare('SELECT * FROM project_preferences').get();
    assert.equal(before.managed, 1); assert.equal(before.mount_enabled, 1); assert.equal(before.favorite, 1);
    assert.equal(before.note, '备注'); assert.equal(before.operational_intent, 'maintenance');
    assert.equal(before.group_id, null); assert.equal(before.host_id, null);
    database.exec("INSERT INTO project_groups(id,name) VALUES('group','业务'); UPDATE project_preferences SET group_id='group'; DELETE FROM project_groups");
    assert.deepEqual(database.prepare('SELECT * FROM project_preferences').get(), before);
    assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
    assert.deepEqual(runMigrations(database), []);
  } finally { database.close(); }
});

test('v37→38 adds review metadata without rewriting or removing historical evidence', () => {
  const database=new Database(':memory:');
  try {
    database.exec("CREATE TABLE event_records(id INTEGER PRIMARY KEY, source TEXT, status TEXT, created_at TEXT); INSERT INTO event_records VALUES(1,'legacy','open','2026-11-17'); PRAGMA user_version=37");
    const before=database.prepare('SELECT * FROM event_records').all();
    assert.deepEqual(runMigrations(database),[38,39,40,41,42,43,44,45,46,47,48]);
    assert.deepEqual(database.prepare('SELECT * FROM event_records').all(),before);
    for(const table of ['event_dispositions','event_disposition_history','task_review_notes']) assert.ok(database.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(table));
    assert.deepEqual(runMigrations(database),[]);
  } finally {database.close();}
});

test('v39 pins legacy archives to the node override, global setting or previous default', () => {
  const database = new Database(':memory:');
  try {
    database.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE volume_backups(id INTEGER PRIMARY KEY, host TEXT);
      INSERT INTO settings VALUES ('backup.volume_dir','/global'),('backup.volume_dir.remote','/remote'),('backup.volume_dir.local','');
      INSERT INTO volume_backups(host) VALUES ('remote'),('other'),('local');
      PRAGMA user_version=38`);
    assert.deepEqual(migrate(database), [39, 40, 41, 42, 43, 44, 45, 46, 47, 48]);
    const paths = database.prepare('SELECT archive_dir FROM volume_backups ORDER BY id').all().map(row => row.archive_dir);
    assert.deepEqual(paths.slice(0, 2), ['/remote', '/global']);
    assert.ok(paths[2].endsWith('/backend/data/volume-backups'));
    assert.deepEqual(migrate(database), []);
  } finally { database.close(); }
});

test('db-migrations: v42 schema — agent_notifications 表存在且含正确列', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE ai_sessions(id INTEGER PRIMARY KEY, title TEXT);
      CREATE TABLE ai_memories(id INTEGER PRIMARY KEY, content TEXT);
      PRAGMA user_version=41`);
    runMigrations(db);
    
    // agent_notifications 表应存在
    const tbl = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_notifications'").get();
    assert.ok(tbl, 'agent_notifications 表应存在');
    
    // 检查关键列
    const cols = db.prepare('PRAGMA table_info(agent_notifications)').all().map(c => c.name);
    assert.ok(cols.includes('session_id'));
    assert.ok(cols.includes('type'));
    assert.ok(cols.includes('title'));
    assert.ok(cols.includes('body'));
    assert.ok(cols.includes('read_at'));
    
    // ai_sessions 应有 source 列
    const sessionCols = db.prepare('PRAGMA table_info(ai_sessions)').all().map(c => c.name);
    assert.ok(sessionCols.includes('source'));
    assert.ok(sessionCols.includes('trigger_event_id'));
    
    // ai_memories 应有 outcome 列
    const memCols = db.prepare('PRAGMA table_info(ai_memories)').all().map(c => c.name);
    assert.ok(memCols.includes('outcome'));
    assert.ok(memCols.includes('tool_name'));
  } finally { db.close(); }
});

test('db-migrations: v43 schema — desired_states + reconciliation_proposals 表存在', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE agent_executions(id INTEGER PRIMARY KEY);
      PRAGMA user_version=42`);
    runMigrations(db);
    
    // desired_states 表
    const ds = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='desired_states'").get();
    assert.ok(ds, 'desired_states 表应存在');
    const dsCols = db.prepare('PRAGMA table_info(desired_states)').all().map(c => c.name);
    assert.ok(dsCols.includes('project_id'));
    assert.ok(dsCols.includes('service_name'));
    assert.ok(dsCols.includes('spec_json'));
    assert.ok(dsCols.includes('enabled'));
    
    // reconciliation_proposals 表
    const rp = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reconciliation_proposals'").get();
    assert.ok(rp, 'reconciliation_proposals 表应存在');
    const rpCols = db.prepare('PRAGMA table_info(reconciliation_proposals)').all().map(c => c.name);
    assert.ok(rpCols.includes('project_id'));
    assert.ok(rpCols.includes('drift_type'));
    assert.ok(rpCols.includes('status'));
    
    // agent_executions 应有 dry-run 列
    const execCols = db.prepare('PRAGMA table_info(agent_executions)').all().map(c => c.name);
    assert.ok(execCols.includes('dry_run_result'));
    assert.ok(execCols.includes('confidence_score'));
    assert.ok(execCols.includes('criticality_level'));
  } finally { db.close(); }
});

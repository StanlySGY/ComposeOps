export function installStorageBudgetSchema(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS storage_budget_clock (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
    INSERT OR IGNORE INTO storage_budget_clock VALUES (1,0);
    CREATE TABLE IF NOT EXISTS storage_reservations (
      id TEXT PRIMARY KEY, host_id TEXT NOT NULL, engine_id TEXT NOT NULL,
      owner_id TEXT NOT NULL, operation TEXT NOT NULL, task_id TEXT NOT NULL,
      project_id TEXT, state TEXT NOT NULL CHECK(state IN ('held','unknown','released','reconciled')),
      entries_json TEXT NOT NULL, evidence_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_storage_reservations_active ON storage_reservations(state,host_id);
  `);
}

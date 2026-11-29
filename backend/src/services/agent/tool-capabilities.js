// Legacy tools predate explicit readOnly metadata. This reviewed allowlist is
// independent of risk, project permission and whether a confirmation is needed.
// Diagnostic persistence (event.diagnose / volume.verify) is an intentional write;
// ordinary query caches and access/audit records do not turn a query into a write.
const LEGACY_READ_ONLY_TOOLS = new Set([
  'compose.ps', 'compose.logs', 'config.inspect', 'config.preview', 'config.validate', 'config.diff', 'config.propose',
  'environment.get', 'diagnostic.probe', 'diagnostic.analyze', 'network.inspect', 'security.audit',
  'server.inspect', 'server.command', 'maintenance.inspect', 'maintenance.update', 'alert.list', 'metrics.query',
  'event.list', 'project.list_managed', 'web.search', 'web.open', 'app.list', 'memory.search',
  'inspection.status', 'gitops.drift', 'task.list', 'task.output', 'skill.list', 'skill.use',
  'database.probe', 'volume.list_backups', 'cron.list',
]);

export function isReadOnlyTool(tool) {
  if (typeof tool?.readOnly === 'boolean') return tool.readOnly;
  return LEGACY_READ_ONLY_TOOLS.has(tool?.name);
}

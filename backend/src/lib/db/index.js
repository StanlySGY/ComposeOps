// lib/db/index.js — Backward-compatible re-exports for the db/ module split.
// All existing imports from '../lib/db.js' continue to work unchanged.

import db, { DB_PATH } from './connection.js';
export default db;
export { DB_PATH };

// Schema installation (side-effect on import)
import './schema.js';

// Migrations
export { addColumn, runMigrations } from './migrations.js';

// Domain modules — re-export all public functions
export { getSetting, setSetting } from './domain/settings.js';

export {
  addAiMessage,
  recordAiUsage,
  getAiUsageSummary,
  getAiHistory,
  listAiSessions,
  getAiSessionCompaction,
  setAiSessionCompaction,
  getAiSessionSummary,
  setAiSessionSummary,
  getAiSessionFactArchive,
  appendAiSessionFacts,
  forkAiSession,
  getAiSessionForkInfo,
  getAiActiveHistory,
  getAiActiveMessageCount,
  createAiSession,
  renameAiSession,
  clearAiSession,
  purgeAiSession,
  listArchivedAiSessions,
  restoreAiSession,
  clearAiSessions,
  truncateAiHistoryFrom,
  clearAiHistory,
  listAiMemories,
  recordAiMemoryRecall,
  sleepAiMemories,
  upsertAiMemory,
  deleteAiMemory,
  listEpisodicMemories,
} from './domain/ai.js';

export {
  createAgentPlan,
  getAgentPlan,
  updateAgentPlan,
  listAgentPlans,
  recordAgentExecution,
  updateAgentExecution,
  listAgentExecutions,
  recordAgentFeedback,
  listAgentFeedback,
  addPerformanceBaseline,
  listPerformanceBaselines,
} from './domain/agent-runs.js';

export {
  addAlertEvent,
  listAlertEvents,
  updateAlertEvent,
  pruneAlertEvents,
  setAlertEventDiagnosis,
  addContainerStateEvent,
  getContainerStateEvent,
  listContainerStateEvents,
  getContainerStateEventBefore,
  stateContainerKey,
  listContainerStateEventsWindow,
  listContainerStateEventsBeforeWindow,
  listContainerStateLatest,
  pruneContainerStateEvents,
} from './domain/events.js';

export {
  addVolumeBackup,
  listVolumeBackups,
  listHostVolumeBackups,
  getVolumeBackup,
  updateVolumeBackupVerify,
  deleteVolumeBackupRow,
  pruneVolumeBackups,
  addInspection,
  getInspection,
  listInspections,
  listDiskSamples,
  pruneInspections,
  upsertAsset,
  getAsset,
  listAssets,
  deleteAsset,
  addAssetRelation,
  listAssetRelations,
  deleteAssetRelation,
  addEventRecord,
  getEventRecord,
  listEventRecords,
  listLegacyEventRecords,
  updateEventRecord,
  pruneEventRecords,
} from './domain/sre.js';

export {
  createSession,
  hasSession,
  deleteSession,
  clearSessions,
} from './domain/auth.js';

export {
  getProjectPreference,
  getProjectMountEnabled,
  setProjectPreference,
  registerCustomComposeProject,
  listCustomComposeProjects,
  deleteCustomComposeProject,
  setProjectManagement,
  setProjectMounts,
  COMPOSE_BACKUP_KEEP,
  addComposeBackup,
  addComposeBackupBatch,
  listComposeBackups,
  getComposeBackup,
  addOperation,
  pruneOperationHistory,
  listOperations,
  listProjectOperations,
} from './domain/projects.js';

export {
  createBackgroundJob,
  updateBackgroundJob,
  updateBackgroundJobItem,
  updateDeploymentJob,
  getBackgroundJob,
  listBackgroundJobs,
  interruptRunningBackgroundJobs,
  createAgentBackgroundTask,
  getAgentBackgroundTask,
  listAgentBackgroundTasks,
  updateAgentBackgroundTask,
  markAgentBackgroundTasksUnknown,
  pruneAgentBackgroundTasks,
  clearAgentBackgroundTasks,
} from './domain/background.js';

export {
  createWorkflowDefinition,
  getWorkflowDefinition,
  listWorkflowDefinitions,
  updateWorkflowDefinition,
  deleteWorkflowDefinition,
  createWorkflowInstance,
  getWorkflowInstance,
  markRunningWorkflowInstancesUnknown,
  touchWorkflowInstance,
  listWorkflowInstances,
  updateWorkflowInstance,
  updateWorkflowInstanceIfStatus,
  addWorkflowStep,
  updateWorkflowStep,
} from './domain/workflow.js';

export {
  exportUserData,
  importUserData,
  normalizeAiRetentionDays,
  previewAiData,
  pruneAiData,
  getAiRetentionStatus,
} from './domain/data-management.js';

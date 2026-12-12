// lib/db.js — Backward-compatible entry point.
// The actual implementation has been split into lib/db/ directory.
// This file re-exports everything so existing imports continue to work.

export { default, DB_PATH } from './db/index.js';
export { addColumn, runMigrations } from './db/migrations.js';
export { getSetting, setSetting } from './db/domain/settings.js';
export {
  addAiMessage, recordAiUsage, getAiUsageSummary, getAiHistory,
  listAiSessions, getAiSessionCompaction, setAiSessionCompaction,
  getAiSessionSummary, setAiSessionSummary, getAiSessionFactArchive,
  appendAiSessionFacts, forkAiSession, getAiSessionForkInfo,
  getAiActiveHistory, getAiActiveMessageCount, createAiSession,
  renameAiSession, clearAiSession, purgeAiSession, listArchivedAiSessions,
  restoreAiSession, clearAiSessions, truncateAiHistoryFrom, clearAiHistory,
  listAiMemories, recordAiMemoryRecall, sleepAiMemories, upsertAiMemory,
  deleteAiMemory, listEpisodicMemories,
} from './db/domain/ai.js';
export {
  createAgentPlan, getAgentPlan, updateAgentPlan, listAgentPlans,
  recordAgentExecution, updateAgentExecution, listAgentExecutions,
  recordAgentFeedback, listAgentFeedback, addPerformanceBaseline,
  listPerformanceBaselines,
} from './db/domain/agent-runs.js';
export {
  addAlertEvent, listAlertEvents, updateAlertEvent, pruneAlertEvents,
  setAlertEventDiagnosis, addContainerStateEvent, getContainerStateEvent,
  listContainerStateEvents, getContainerStateEventBefore, stateContainerKey,
  listContainerStateEventsWindow, listContainerStateEventsBeforeWindow,
  listContainerStateLatest, pruneContainerStateEvents,
} from './db/domain/events.js';
export {
  addVolumeBackup, listVolumeBackups, listHostVolumeBackups, getVolumeBackup,
  updateVolumeBackupVerify, deleteVolumeBackupRow, pruneVolumeBackups,
  addInspection, getInspection, listInspections, listDiskSamples,
  pruneInspections, upsertAsset, getAsset, listAssets, deleteAsset,
  addAssetRelation, listAssetRelations, deleteAssetRelation,
  addEventRecord, getEventRecord, listEventRecords, listLegacyEventRecords,
  updateEventRecord, pruneEventRecords,
} from './db/domain/sre.js';
export { createSession, hasSession, deleteSession, clearSessions } from './db/domain/auth.js';
export {
  getProjectPreference, getProjectMountEnabled, setProjectPreference,
  registerCustomComposeProject, listCustomComposeProjects,
  deleteCustomComposeProject, setProjectManagement, setProjectMounts,
  COMPOSE_BACKUP_KEEP, addComposeBackup, addComposeBackupBatch,
  listComposeBackups, getComposeBackup, addOperation, pruneOperationHistory,
  listOperations, listProjectOperations,
} from './db/domain/projects.js';
export {
  createBackgroundJob, updateBackgroundJob, updateBackgroundJobItem,
  updateDeploymentJob, getBackgroundJob, listBackgroundJobs,
  interruptRunningBackgroundJobs, createAgentBackgroundTask,
  getAgentBackgroundTask, listAgentBackgroundTasks,
  updateAgentBackgroundTask, markAgentBackgroundTasksUnknown,
  pruneAgentBackgroundTasks, clearAgentBackgroundTasks,
} from './db/domain/background.js';
export {
  createWorkflowDefinition, getWorkflowDefinition, listWorkflowDefinitions,
  updateWorkflowDefinition, deleteWorkflowDefinition, createWorkflowInstance,
  getWorkflowInstance, markRunningWorkflowInstancesUnknown,
  touchWorkflowInstance, listWorkflowInstances, updateWorkflowInstance,
  updateWorkflowInstanceIfStatus, addWorkflowStep, updateWorkflowStep,
} from './db/domain/workflow.js';
export {
  exportUserData, importUserData, normalizeAiRetentionDays,
  previewAiData, pruneAiData, getAiRetentionStatus,
} from './db/domain/data-management.js';

/**
 * Continuous guardian daemon: observe → detect anomalies → graduated response.
 * Distinct from event-driven guardian.js; this is a persistent decision loop.
 */
import { getActiveSession, updateBaseline, getAnomalyScore, recordAction } from './guardian-baseline.js';
import { scanProjects } from './scanner.js';
import { readContainerStat } from './stats.js';
import { getServiceMetadata } from './service-metadata.js';
import { matchKnowledge, decayKnowledge } from './agent/procedural-memory.js';
import { subscribeContainerEvents } from './container-events.js';
import { metricsMonitor } from './agent/metrics-monitor.js';
import { ReconciliationEngine } from './agent/reconciliation-engine.js';
import { emitEvent } from './events.js';
import db from '../lib/db.js';
const OBSERVE_INTERVAL_MS = 60_000; // 60 seconds (fallback polling)
let daemonTimer = null;
let isRunning = false;
let eventUnsubscribe = null;
let cycleCount = 0;
let lastDecayTime = 0; // Track hourly decayKnowledge invocation

/**
 * Start the guardian daemon loop.
 */
export function startDaemon() {
  if (isRunning) return;
  isRunning = true;
  console.log('[guardian-daemon] Started continuous observation loop');
  daemonTimer = setInterval(runObservationCycle, OBSERVE_INTERVAL_MS);

  // Phase 1.2: Subscribe to Docker events for immediate response (don't wait for next poll)
  try {
    eventUnsubscribe = subscribeContainerEvents((event) => {
      if (!isRunning) return;
      const action = event.action || event.Action || '';
      // React immediately to die/oom/unhealthy events
      if (['die', 'oom', 'unhealthy'].includes(action) || String(action).startsWith('health_status')) {
        const containerName = event.containerName || event.Actor?.attributes?.name || event.containerId || 'unknown';
        console.log(`[guardian-daemon] Event-driven response: ${action} for ${containerName}`);
        // Trigger immediate observation cycle for this container's project
        runObservationCycle().catch(err => console.error('[guardian-daemon] Event-triggered cycle error:', err.message));
      }
    });
  } catch (err) {
    console.warn('[guardian-daemon] Docker event subscription failed (polling fallback active):', err.message);
  }

  // Run first cycle immediately
  runObservationCycle();
}

/**
 * Stop the guardian daemon.
 */
export function stopDaemon() {
  if (daemonTimer) { clearInterval(daemonTimer); daemonTimer = null; }
  // Phase 1.2: Unsubscribe from Docker events
  if (eventUnsubscribe) { eventUnsubscribe(); eventUnsubscribe = null; }
  isRunning = false;
  console.log('[guardian-daemon] Stopped');
}

/**
 * Check if daemon is running.
 */
export function isDaemonRunning() { return isRunning; }

/**
 * Main observation cycle — runs every 60 seconds (fallback) or on Docker events.
 */
async function runObservationCycle() {
  const session = getActiveSession();
  if (!session) return; // No active session, skip
  
  try {
    // 1. Get all managed projects and their containers
    const projects = await scanProjects();
    const managedContainers = projects
      .filter(p => p.managed && p.containers)
      .flatMap(p => 
        p.containers.map(c => ({ ...c, projectId: p.id }))
      );
    
    if (managedContainers.length === 0) {
      // Update session counter even with no containers
      db.prepare('UPDATE guardian_sessions SET observations_count = observations_count + ? WHERE id = ?')
        .run(0, session.id);
      cycleCount++;
      return;
    }
    
    let totalObservations = 0;
    
    // 2. For each container, collect metrics and detect anomalies
    for (const container of managedContainers) {
      try {
        const serviceName = container.service || container.name;
        
        // Read current stats (CPU%, memory MB)
        const stats = await readContainerStat(container.id);
        if (!stats) continue;
        
        // Update baseline with new sample
        updateBaseline(container.projectId, serviceName, 'cpu', stats.cpuPercent || 0);
        updateBaseline(container.projectId, serviceName, 'memory', stats.memUsageMB || 0);
        
        // Phase 1.3: Use MetricsMonitor for enhanced anomaly detection (Z-Score + MAD)
        let cpuAnomaly = getAnomalyScore(container.projectId, serviceName, 'cpu', stats.cpuPercent || 0);
        let memAnomaly = getAnomalyScore(container.projectId, serviceName, 'memory', stats.memUsageMB || 0);
        
        // Supplement with MetricsMonitor's multi-detector approach if available
        try {
          const mmResult = metricsMonitor.detectAnomalies(container.id);
          if (mmResult.ok && mmResult.anomalies?.length > 0) {
            // Boost anomaly score when MetricsMonitor also detects anomalies
            const mmMaxScore = Math.max(...mmResult.anomalies.map(a => a.score || 0));
            if (mmMaxScore > 3.0) {
              cpuAnomaly = Math.max(cpuAnomaly, mmMaxScore * 0.8); // Weighted blend
            }
          }
        } catch { /* MetricsMonitor failure is non-blocking */ }
        
        // Check container state
        if (container.state !== 'running') {
          await handleContainerDown(container, session.id);
          totalObservations++;
          continue;
        }
        
        // Combined anomaly score (max of CPU and memory)
        const anomalyScore = Math.max(cpuAnomaly, memAnomaly);
        
        // Get service metadata for importance level
        const meta = getServiceMetadata(container.projectId, serviceName);
        const importance = meta?.importance || 'normal';
        
        // Match operational knowledge for this service
        const knowledge = matchKnowledge([serviceName, 'anomaly', container.state], container.projectId);
        
        // Evaluate response level based on anomaly + importance + knowledge
        const level = evaluateResponseLevel(anomalyScore, importance, knowledge.length > 0);
        
        // Execute graduated response
        await executeResponse(level, container, anomalyScore, knowledge, session.id);
        
        totalObservations++;
      } catch (err) {
        console.error(`[guardian-daemon] Container ${container.name} error:`, err.message);
      }
    }
    
    // 3. Update session observation count
    db.prepare('UPDATE guardian_sessions SET observations_count = observations_count + ? WHERE id = ?')
      .run(totalObservations, session.id);
    
    cycleCount++;
    
    // Phase 3.2: Reconciliation autonomous scheduling — every 5 cycles (~5min)
    if (cycleCount % 5 === 0) {
      await runScheduledReconciliation(projects, session.id);
    }
    
    // Phase 2.2: Activate decayKnowledge hourly (plan says "每日一次足够", hourly is safe)
    const now = Date.now();
    if (now - lastDecayTime > 60 * 60 * 1000) { // 1 hour
      try {
        decayKnowledge();
        lastDecayTime = now;
        console.log('[guardian-daemon] decayKnowledge executed');
      } catch (err) {
        console.error('[guardian-daemon] decayKnowledge error:', err.message);
      }
    }
  } catch (err) {
    console.error('[guardian-daemon] Cycle error:', err.message);
  }
}

/**
 * Phase 3.2: Run reconciliation for all projects with desired_states.
 * Records drift as L1_suggest actions.
 */
async function runScheduledReconciliation(projects, sessionId) {
  try {
    // Get unique project IDs that have desired_states configured
    const projectIdsWithDesiredStates = new Set();
    for (const p of projects) {
      if (!p.managed || !p.id) continue;
      try {
        const dsCount = db.prepare('SELECT COUNT(*) as cnt FROM desired_states WHERE project_id = ? AND enabled = 1').get(p.id);
        if (dsCount?.cnt > 0) projectIdsWithDesiredStates.add(p.id);
      } catch { /* skip individual project errors */ }
    }
    
    if (projectIdsWithDesiredStates.size === 0) return;
    
    console.log(`[guardian-daemon] Scheduled reconciliation for ${projectIdsWithDesiredStates.size} projects`);
    
    for (const projectId of projectIdsWithDesiredStates) {
      try {
        const reconResult = await ReconciliationEngine.reconcile(projectId, { autoFix: false });
        if (reconResult.drifts?.length > 0) {
          // Record each drift as an L1_suggest action
          for (const drift of reconResult.drifts) {
            recordAction(sessionId, 'drift_detected', drift.serviceName || 'unknown',
              `Reconciliation drift: ${drift.type} (expected=${JSON.stringify(drift.expected)}, actual=${JSON.stringify(drift.actual)})`,
              `Consider reconciling to desired state`, 0.6, false);
          }
          
          // Phase 3.1: Emit guardian_action event for WebSocket push
          emitEvent({
            type: 'guardian_action',
            action: 'drift_detected',
            projectId,
            driftCount: reconResult.drifts.length,
            drifts: reconResult.drifts.map(d => ({ type: d.type, service: d.serviceName })),
            timestamp: Date.now(),
          });
        }
      } catch (err) {
        console.error(`[guardian-daemon] Reconciliation error for project ${projectId}:`, err.message);
      }
    }
  } catch (err) {
    console.error('[guardian-daemon] Scheduled reconciliation error:', err.message);
  }
}

/**
 * Handle a container that is not running.
 */
async function handleContainerDown(container, sessionId) {
  try {
    const serviceName = container.service || container.name;
    const observation = `Container ${serviceName} state: ${container.state}`;
    
    // Record the action (L0 observe only for now)
    recordAction(sessionId, 'container_down', serviceName, observation, 'logged', 0.5, false);
    
    console.log(`[guardian-daemon] Container down: ${serviceName} (${container.state})`);
  } catch (err) {
    console.error('[guardian-daemon] handleContainerDown error:', err.message);
  }
}

/**
 * Execute graduated response based on anomaly level.
 * L0: Observe only | L1: Suggest | L2: Pending approval | L3: Auto-execute
 */
async function executeResponse(level, container, anomalyScore, knowledge, sessionId) {
  const serviceName = container.service || container.name;
  
  try {
    switch (level) {
      case 'L0_observe':
        // Just log it, no action needed
        break;
        
      case 'L1_suggest': {
        // Generate suggestion and record it
        const suggestion = generateSuggestion(container, anomalyScore, knowledge);
        recordAction(sessionId, 'anomaly_detected', serviceName, 
          `Anomaly score: ${anomalyScore.toFixed(2)}`, 
          suggestion, Math.min(anomalyScore / 5, 1.0), false);
        console.log(`[guardian-daemon] L1 suggest for ${serviceName}: ${suggestion}`);
        // Phase 3.1: Emit guardian_action event for WebSocket push
        emitEvent({
          type: 'guardian_action', action: 'L1_suggest', serviceName,
          projectId: container.projectId, anomalyScore, suggestion,
          timestamp: Date.now(),
        });
        break;
      }
        
      case 'L2_pending': {
        // High importance + high anomaly → wait for human approval
        const pendingMsg = `⚠️ Critical service ${serviceName} anomaly detected (score: ${anomalyScore.toFixed(2)}). Manual review required.`;
        recordAction(sessionId, 'critical_anomaly', serviceName,
          `Anomaly score: ${anomalyScore.toFixed(2)}, Importance: critical/high`,
          pendingMsg, Math.min(anomalyScore / 3, 1.0), false);
        console.warn(`[guardian-daemon] L2 pending approval for ${serviceName}`);
        // Phase 3.1: Emit guardian_action event for WebSocket push
        emitEvent({
          type: 'guardian_action', action: 'L2_pending', serviceName,
          projectId: container.projectId, anomalyScore, message: pendingMsg,
          timestamp: Date.now(),
        });
        break;
      }
        
      case 'L3_auto': {
        // Low importance + matching knowledge → auto-execute via compose.restart
        const topKnowledge = knowledge[0];
        let fixTool = 'compose.restart';
        try {
          const actions = JSON.parse(topKnowledge.fix_actions || '[]');
          fixTool = actions.slice(-1)[0]?.tool || 'compose.restart';
        } catch { /* use default */ }

        // Safety gate: only auto-execute known-safe tools
        const safeAutoTools = ['compose.restart', 'container.restart'];
        if (!safeAutoTools.includes(fixTool)) {
          recordAction(sessionId, 'auto_skipped', serviceName,
            `Anomaly score: ${anomalyScore.toFixed(2)}, tool ${fixTool} not auto-safe`,
            'Skipped: tool requires manual approval', 0.3, false);
          break;
        }

        const autoMsg = `Auto-restarting ${serviceName} via ${fixTool}`;
        recordAction(sessionId, 'auto_restart', serviceName,
          `Anomaly score: ${anomalyScore.toFixed(2)}, Knowledge matched`,
          autoMsg, Math.min(anomalyScore / 3, 1.0), true);

        try {
          const { getAgent } = await import('./agent/engine.js');
          const agent = getAgent();
          const result = await agent.executeTool(fixTool, {
            projectId: container.projectId,
            service: serviceName,
            containerId: container.id,
          }, { hostId: container.hostId || '' });

          if (result.success) {
            recordAction(sessionId, 'auto_restart_success', serviceName,
              `Restart completed for ${serviceName}`, autoMsg, 1.0, true);
            console.log(`[guardian-daemon] L3 auto-restart SUCCESS for ${serviceName}`);
          } else {
            recordAction(sessionId, 'auto_restart_failed', serviceName,
              `Restart failed: ${result.error || 'unknown'}`, autoMsg, 0.2, false);
            console.warn(`[guardian-daemon] L3 auto-restart FAILED for ${serviceName}: ${result.error}`);
          }
          // Phase 3.1: Emit guardian_action event for WebSocket push
          emitEvent({
            type: 'guardian_action', action: 'L3_auto', serviceName,
            projectId: container.projectId, anomalyScore, fixTool,
            success: result.success, timestamp: Date.now(),
          });
        } catch (execErr) {
          recordAction(sessionId, 'auto_restart_error', serviceName,
            `Execution error: ${execErr.message}`, autoMsg, 0.1, false);
          console.error(`[guardian-daemon] L3 auto-restart ERROR for ${serviceName}:`, execErr.message);
        }
        break;
      }
        
      default:
        break;
    }
  } catch (err) {
    console.error(`[guardian-daemon] executeResponse error:`, err.message);
  }
}

/**
 * Generate a human-readable suggestion based on anomaly and knowledge.
 */
function generateSuggestion(container, anomalyScore, knowledge) {
  const serviceName = container.service || container.name;
  
  if (knowledge.length > 0) {
    const topKnowledge = knowledge[0];
    const fixTool = JSON.parse(topKnowledge.fix_actions || '[]').slice(-1)[0]?.tool || 'unknown';
    return `Consider running ${fixTool} for ${serviceName} (based on historical success rate)`;
  }
  
  if (anomalyScore > 4) {
    return `High anomaly detected for ${serviceName}. Recommend manual investigation.`;
  }
  
  return `Monitor ${serviceName} closely. Anomaly score: ${anomalyScore.toFixed(2)}`;
}

/**
 * Evaluate response level based on anomaly score and service importance.
 * Returns: 'L0_observe' | 'L1_suggest' | 'L2_pending' | 'L3_auto'
 */
export function evaluateResponseLevel(anomalyScore, importance, hasMatchingKnowledge) {
  if (anomalyScore < 2) return 'L0_observe';
  if (anomalyScore < 3) return 'L1_suggest';
  // High anomaly + critical/high importance → pending approval
  if (importance === 'critical' || importance === 'high') return 'L2_pending';
  // High anomaly + low importance + matching knowledge → auto-execute
  if (hasMatchingKnowledge) return 'L3_auto';
  return 'L1_suggest'; // Default to suggest for unknown importance
}

/**
 * Continuous guardian daemon: observe → detect anomalies → graduated response.
 * Distinct from event-driven guardian.js; this is a persistent decision loop.
 */
import { getActiveSession, updateBaseline, getAnomalyScore, recordAction } from './guardian-baseline.js';
import { scanProjects } from './scanner.js';
import { readContainerStat } from './stats.js';
import { getServiceMetadata } from './service-metadata.js';
import { matchKnowledge } from './agent/procedural-memory.js';
import db from '../lib/db.js';

const OBSERVE_INTERVAL_MS = 60_000; // 60 seconds
let daemonTimer = null;
let isRunning = false;

/**
 * Start the guardian daemon loop.
 */
export function startDaemon() {
  if (isRunning) return;
  isRunning = true;
  console.log('[guardian-daemon] Started continuous observation loop');
  daemonTimer = setInterval(runObservationCycle, OBSERVE_INTERVAL_MS);
  // Run first cycle immediately
  runObservationCycle();
}

/**
 * Stop the guardian daemon.
 */
export function stopDaemon() {
  if (daemonTimer) { clearInterval(daemonTimer); daemonTimer = null; }
  isRunning = false;
  console.log('[guardian-daemon] Stopped');
}

/**
 * Check if daemon is running.
 */
export function isDaemonRunning() { return isRunning; }

/**
 * Main observation cycle — runs every 60 seconds.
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
        
        // Calculate anomaly scores (z-score against baseline)
        const cpuAnomaly = getAnomalyScore(container.projectId, serviceName, 'cpu', stats.cpuPercent || 0);
        const memAnomaly = getAnomalyScore(container.projectId, serviceName, 'memory', stats.memUsageMB || 0);
        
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
  } catch (err) {
    console.error('[guardian-daemon] Cycle error:', err.message);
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
        break;
      }
        
      case 'L2_pending': {
        // High importance + high anomaly → wait for human approval
        const pendingMsg = `⚠️ Critical service ${serviceName} anomaly detected (score: ${anomalyScore.toFixed(2)}). Manual review required.`;
        recordAction(sessionId, 'critical_anomaly', serviceName,
          `Anomaly score: ${anomalyScore.toFixed(2)}, Importance: critical/high`,
          pendingMsg, Math.min(anomalyScore / 3, 1.0), false);
        console.warn(`[guardian-daemon] L2 pending approval for ${serviceName}`);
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

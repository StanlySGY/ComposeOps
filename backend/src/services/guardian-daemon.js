/**
 * 连续守护引擎：持续观察 → 趋势预判 → 分级响应 → 事后汇报。
 * 区别于事件驱动的 guardian.js，这是持续运行的决策循环。
 */
import { getActiveSession, updateBaseline, getAnomalyScore, detectTrend, recordAction } from './guardian-baseline.js';
import { matchKnowledge } from './agent/procedural-memory.js';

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
    // In a full implementation, this would:
    // 1. Collect current metrics from Docker stats API
    // 2. Compare against baselines
    // 3. Detect trends
    // 4. Match operational knowledge
    // 5. Apply graduated response (L0-L3)
    
    // For now, log the cycle
    const status = session.status;
    if (status !== 'active') { stopDaemon(); return; }

    // Placeholder: record that we observed
    // Real implementation would iterate over managed containers
  } catch (err) {
    console.error('[guardian-daemon] Cycle error:', err.message);
  }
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

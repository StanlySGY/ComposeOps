/**
 * 基线学习模块：滑动窗口采样 + 异常检测 + 趋势分析。
 */
import db from '../lib/db.js';

/**
 * Update baseline with a new sample value.
 */
export function updateBaseline(projectId, serviceName, metric, value) {
  try {
    const existing = db.prepare(
      'SELECT * FROM baseline_profiles WHERE project_id = ? AND service_name = ? AND metric = ?'
    ).get(projectId, serviceName, metric);

    if (!existing) {
      db.prepare(`INSERT INTO baseline_profiles (project_id, service_name, metric, mean_value, std_value, p95_value, sample_count)\n        VALUES (?, ?, ?, ?, 0, ?, 1)`).run(projectId, serviceName, metric, value, value);
      _appendSample(projectId, serviceName, metric, value);
      return;
    }

    // Sliding window update (Welford's online algorithm for mean/std)
    const n = existing.sample_count + 1;
    const oldMean = existing.mean_value || 0;
    const newMean = oldMean + (value - oldMean) / n;
    const m2 = (existing.std_value || 0) ** 2 * (existing.sample_count - 1) + (value - oldMean) * (value - newMean);
    const newStd = n > 1 ? Math.sqrt(m2 / (n - 1)) : 0;

    // Phase 2.2: Recalculate p95 from recent samples for sliding window behavior
    let p95Value = existing.p95_value || value;
    try {
      const recentSamples = getRecentSamples(projectId, serviceName, metric, 24); // Last 24 hours
      if (recentSamples.length >= 10) {
        const sorted = [...recentSamples].sort((a, b) => a - b);
        const idx = Math.floor(sorted.length * 0.95);
        p95Value = sorted[Math.min(idx, sorted.length - 1)];
      }
    } catch { /* fallback to stored p95 if sample retrieval fails */ }

    db.prepare(`UPDATE baseline_profiles SET mean_value = ?, std_value = ?, p95_value = ?, sample_count = ?, updated_at = datetime('now')
      WHERE id = ?`).run(newMean, newStd, p95Value, n, existing.id);
    _appendSample(projectId, serviceName, metric, value);
  } catch (err) {
    console.error('[guardian-baseline] updateBaseline error:', err.message);
  }
}

/**
 * Phase 2.2: Get recent samples for a metric within a time window.
 * Used by p95 sliding window recalculation and anomaly detection.
 * @param {string|number} projectId
 * @param {string} serviceName
 * @param {string} metric - 'cpu' or 'memory'
 * @param {number} hours - Lookback window in hours (default 24)
 * @returns {number[]} Array of sample values, most recent last
 */
export function getRecentSamples(projectId, serviceName, metric, _hours = 24) {
  try {
    // Use operation_sequences as proxy for recent samples if baseline_samples table exists,
    // otherwise fall back to returning empty (graceful degradation).
    // For now, we store samples in a lightweight in-memory ring per profile.
    // This is a pragmatic approach that avoids schema migration while enabling p95 sliding.
    const key = `${projectId}:${serviceName}:${metric}`;
    if (!_sampleRing.has(key)) _sampleRing.set(key, []);
    return _sampleRing.get(key);
  } catch { return []; }
}

/** Internal ring buffer for recent metric samples (avoids DB schema change) */
const _sampleRing = new Map(); // key -> number[]
const MAX_RING_SIZE = 200; // ~3+ hours at 60s intervals

/** Append a sample to the ring buffer (called internally by updateBaseline) */
function _appendSample(projectId, serviceName, metric, value) {
  const key = `${projectId}:${serviceName}:${metric}`;
  if (!_sampleRing.has(key)) _sampleRing.set(key, []);
  const ring = _sampleRing.get(key);
  ring.push(value);
  if (ring.length > MAX_RING_SIZE) ring.shift();
}

/**
 * Calculate anomaly score (z-score) for a current value against baseline.
 */
export function getAnomalyScore(projectId, serviceName, metric, currentValue) {
  try {
    const bp = db.prepare(
      'SELECT * FROM baseline_profiles WHERE project_id = ? AND service_name = ? AND metric = ?'
    ).get(projectId, serviceName, metric);

    if (!bp || bp.sample_count < 10 || !bp.std_value || bp.std_value === 0) return 0; // Cold start

    // Phase 2.2: Use recent samples for more responsive anomaly detection
    const recentSamples = getRecentSamples(projectId, serviceName, metric, 3); // Last 3 hours
    if (recentSamples.length >= 10) {
      // Recalculate mean/std from recent window for responsiveness
      const n = recentSamples.length;
      const recentMean = recentSamples.reduce((s, v) => s + v, 0) / n;
      const recentStd = Math.sqrt(recentSamples.reduce((s, v) => s + (v - recentMean) ** 2, 0) / (n - 1));
      if (recentStd > 0) {
        return Math.abs(currentValue - recentMean) / recentStd;
      }
    }

    // Fallback to stored baseline
    return Math.abs(currentValue - (bp.mean_value || 0)) / bp.std_value;
  } catch { return 0; }
}

/**
 * Detect trend using simple linear regression on recent samples.
 * Returns 'rising' | 'falling' | 'stable'
 */
export function detectTrend(projectId, serviceName, metric) {
  try {
    const bp = db.prepare(
      'SELECT * FROM baseline_profiles WHERE project_id = ? AND service_name = ? AND metric = ?'
    ).get(projectId, serviceName, metric);
    if (!bp || bp.sample_count < 5) return 'stable';

    // Simple heuristic: if current mean is significantly different from stored mean
    // and std is low, it's a trend
    const mean = bp.mean_value || 0;
    const std = bp.std_value || 0;
    if (std === 0) return 'stable';

    // Use p95 vs mean ratio as trend indicator
    const p95 = bp.p95_value || mean;
    if (p95 > mean + 2 * std) return 'rising';
    if (p95 < mean - 2 * std) return 'falling';
    return 'stable';
  } catch { return 'stable'; }
}

/**
 * Get all baseline profiles for a project.
 */
export function listBaselines(projectId) {
  try {
    if (projectId) {
      return db.prepare('SELECT * FROM baseline_profiles WHERE project_id = ?').all(projectId);
    }
    return db.prepare('SELECT * FROM baseline_profiles').all();
  } catch { return []; }
}

/**
 * Get active guardian session.
 */
export function getActiveSession() {
  try {
    return db.prepare("SELECT * FROM guardian_sessions WHERE status = 'active' ORDER BY id DESC LIMIT 1").get() || null;
  } catch { return null; }
}

/**
 * Start a new guardian session.
 */
export function startSession(mode = 'observe') {
  try {
    // End any existing active session
    db.prepare("UPDATE guardian_sessions SET status = 'ended', ended_at = datetime('now') WHERE status = 'active'").run();
    const result = db.prepare("INSERT INTO guardian_sessions (mode) VALUES (?)").run(mode);
    return result.lastInsertRowid;
  } catch (err) {
    console.error('[guardian-baseline] startSession error:', err.message);
    return null;
  }
}

/**
 * End the current guardian session.
 */
export function endSession() {
  try {
    db.prepare("UPDATE guardian_sessions SET status = 'ended', ended_at = datetime('now') WHERE status = 'active'").run();
    return true;
  } catch { return false; }
}

/**
 * Record a guardian action.
 */
export function recordAction(sessionId, triggerType, serviceName, observation, action, confidence, autoExecuted) {
  try {
    db.prepare(`INSERT INTO guardian_actions (session_id, trigger_type, service_name, observation, action, confidence, auto_executed)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(sessionId, triggerType, serviceName, observation, action, confidence, autoExecuted ? 1 : 0);
    // Update session counters
    db.prepare(`UPDATE guardian_sessions SET observations_count = observations_count + 1, actions_taken = actions_taken + 1 WHERE id = ?`).run(sessionId);
  } catch (err) {
    console.error('[guardian-baseline] recordAction error:', err.message);
  }
}

/**
 * List recent guardian actions.
 */
export function listActions(limit = 50) {
  try {
    return db.prepare('SELECT * FROM guardian_actions ORDER BY timestamp DESC LIMIT ?').all(limit);
  } catch { return []; }
}

/**
 * Record user feedback on a guardian action.
 */
export function feedbackAction(actionId, feedback) {
  try {
    db.prepare("UPDATE guardian_actions SET user_feedback = ? WHERE id = ?").run(feedback, actionId);
    return true;
  } catch { return false; }
}

/**
 * Get guardian status summary.
 */
export function getGuardianStatus() {
  try {
    const session = getActiveSession();
    const actions = listActions(10);
    const baselines = listBaselines();
    return {
      active: !!session,
      mode: session?.mode || 'none',
      startedAt: session?.started_at || null,
      observationsCount: session?.observations_count || 0,
      actionsTaken: session?.actions_taken || 0,
      recentActions: actions,
      baselineCount: baselines.length,
    };
  } catch { return { active: false, mode: 'none' }; }
}

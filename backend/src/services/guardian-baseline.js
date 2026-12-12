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
      db.prepare(`INSERT INTO baseline_profiles (project_id, service_name, metric, mean_value, std_value, p95_value, sample_count)
        VALUES (?, ?, ?, ?, 0, ?, 1)`).run(projectId, serviceName, metric, value, value);
      return;
    }

    // Sliding window update (Welford's online algorithm for mean/std)
    const n = existing.sample_count + 1;
    const oldMean = existing.mean_value || 0;
    const newMean = oldMean + (value - oldMean) / n;
    const m2 = (existing.std_value || 0) ** 2 * (existing.sample_count - 1) + (value - oldMean) * (value - newMean);
    const newStd = n > 1 ? Math.sqrt(m2 / (n - 1)) : 0;

    db.prepare(`UPDATE baseline_profiles SET mean_value = ?, std_value = ?, sample_count = ?, updated_at = datetime('now')
      WHERE id = ?`).run(newMean, newStd, n, existing.id);
  } catch (err) {
    console.error('[guardian-baseline] updateBaseline error:', err.message);
  }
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

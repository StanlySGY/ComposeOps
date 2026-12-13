/**
 * 程序性记忆：从工具执行中提取可复用的运维知识。
 * 经验跨节点、跨项目可复用。
 */
import db from '../../lib/db.js';
import { semanticSearch } from './semantic-search.js';

/**
 * Phase 2.1: Semantic error classification for pattern matching.
 * Regex-based classification of common operational errors.
 */
const ERROR_CLASSIFIERS = [
  { category: 'port_conflict', patterns: [/address already in use/i, /port.*(?:bind|allocat)/i, /EADDRINUSE/i] },
  { category: 'oom', patterns: [/out of memory/i, /OOM/i, /cannot allocate memory/i, /memory limit/i, /exit code.*137/i] },
  { category: 'permission_denied', patterns: [/permission denied/i, /EACCES/i, /operation not permitted/i, /unauthorized/i, /access denied/i] },
  { category: 'image_not_found', patterns: [/manifest.*not found/i, /pull access denied/i, /repository does not exist/i, /image not found/i, /not found.*image/i] },
  { category: 'timeout', patterns: [/timeout/i, /timed?\s*out/i, /deadline exceeded/i, /context deadline/i] },
  { category: 'config_invalid', patterns: [/invalid.*config/i, /configuration error/i, /yaml.*(?:error|invalid)/i, /parse error/i, /bad format/i] },
  { category: 'network_unreachable', patterns: [/network.*unreachable/i, /no route to host/i, /connection refused/i, /ECONNREFUSED/i, /DNS.*fail/i] },
];

/**
 * Classify an error message into a semantic category.
 * @param {string} errorMsg - Error message text
 * @returns {string} Category: port_conflict|oom|permission_denied|image_not_found|timeout|config_invalid|network_unreachable|unknown
 */
export function classifyError(errorMsg) {
  if (!errorMsg || typeof errorMsg !== 'string') return 'unknown';
  for (const { category, patterns } of ERROR_CLASSIFIERS) {
    for (const pattern of patterns) {
      if (pattern.test(errorMsg)) return category;
    }
  }
  return 'unknown';
}
// problem_type 映射表：tool name → problem category
const TOOL_PROBLEM_MAP = {
  'compose.restart': 'service_restart',
  'compose.up': 'service_start',
  'compose.stop': 'service_stop',
  'compose.pull': 'image_update',
  'container.restart': 'container_restart',
  'container.start': 'container_start',
  'container.stop': 'container_stop',
  'container.remove': 'container_cleanup',
  'host.disk_clean': 'disk_full',
  'host.memory_check': 'memory_pressure',
  'service.logs': 'diagnostic_read',
  'diagnostic.probe': 'diagnostic_probe',
};

/**
 * 从工具执行上下文提取运维知识。
 * @param {object} ctx - { toolName, params, result, success, sessionId, projectId }
 */
export function extractKnowledge(ctx) {
  const { toolName, params = {}, result, success, sessionId, projectId } = ctx;
  const problemType = TOOL_PROBLEM_MAP[toolName] || 'general_mutation';
  const primaryTool = toolName.split('.')[1] || toolName;
  // Phase 2.1: Include error category in pattern key for semantic matching
  const errorCategory = result?.error ? classifyError(result.error) : 'success';
  const patternKey = `${problemType}_${primaryTool}_${errorCategory}`;

  // Build symptom keywords from params
  const keywords = [];
  if (params.service) keywords.push(params.service);
  if (params.containerId) keywords.push('container');
  if (params.projectId) keywords.push('project');
  if (result && result.error) keywords.push(result.error.slice(0, 50));

  // Build diagnosis/fix steps from tool call
  const fixStep = { tool: toolName, params: sanitizeParams(params), timestamp: Date.now() };
  const diagnosisStep = { tool: toolName, phase: 'action', timestamp: Date.now() };

  try {
    const existing = db.prepare('SELECT * FROM operational_knowledge WHERE pattern_key = ?').get(patternKey);
    if (existing) {
      const diagSteps = JSON.parse(existing.diagnosis_steps || '[]');
      const fixSteps = JSON.parse(existing.fix_actions || '[]');
      // Deduplicate: only add if last step differs
      const lastFix = fixSteps[fixSteps.length - 1];
      if (!lastFix || lastFix.tool !== fixStep.tool || JSON.stringify(lastFix.params) !== JSON.stringify(fixStep.params)) {
        fixSteps.push(fixStep);
        diagSteps.push(diagnosisStep);
      }
      const newSuccess = success ? existing.success_count + 1 : existing.success_count;
      const newFailure = success ? existing.failure_count : existing.failure_count + 1;
      db.prepare(`UPDATE operational_knowledge SET 
        diagnosis_steps = ?, fix_actions = ?, symptom_keywords = ?,
        success_count = ?, failure_count = ?, updated_at = datetime('now')
        WHERE id = ?`).run(
        JSON.stringify(diagSteps.slice(-20)),
        JSON.stringify(fixSteps.slice(-20)),
        JSON.stringify(keywords),
        newSuccess, newFailure, existing.id
      );
    } else {
      db.prepare(`INSERT INTO operational_knowledge 
        (pattern_key, problem_type, symptom_keywords, diagnosis_steps, fix_actions, 
         success_count, failure_count, scope, scope_id, source_session_ids)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        patternKey, problemType, JSON.stringify(keywords),
        JSON.stringify([diagnosisStep]), JSON.stringify([fixStep]),
        success ? 1 : 0, success ? 0 : 1,
        projectId ? 'project' : 'global', projectId || '',
        JSON.stringify(sessionId ? [sessionId] : [])
      );
    }
    // Update confidence based on this operation's result
    try { const row = db.prepare('SELECT id FROM operational_knowledge WHERE pattern_key = ?').get(patternKey); if (row) updateConfidence(row.id, success); } catch { /* non-blocking */ }
  } catch (err) {
    console.error('[procedural-memory] extractKnowledge error:', err.message);
  }
}
/**
 * 按症状匹配运维知识。
 * Phase 2.1: Added errorCategory matching weight (exact +0.3, fuzzy +0.1).
 * Phase 2.3: Cross-reference with ai_memories for confidence bonus (+0.15).
 * @param {string[]} symptoms - keywords to match
 * @param {string} projectId - optional project scope filter
 * @returns {object[]} matched knowledge entries sorted by success rate
 */
export function matchKnowledge(symptoms = [], projectId = '') {
  try {
    const all = db.prepare('SELECT * FROM operational_knowledge ORDER BY updated_at DESC LIMIT 100').all();
    const symptomSet = new Set(symptoms.map(s => s.toLowerCase()));
    
    // Phase 2.3: Cross-reference ai_memories for confidence bonus
    let memoryKeys = new Set();
    try {
      const memories = db.prepare('SELECT memory_key FROM ai_memories LIMIT 500').all();
      memoryKeys = new Set(memories.map(m => m.memory_key));
    } catch { /* ai_memories table may not exist in all contexts */ }
    
    const results = all
      .map(k => {
        const kw = JSON.parse(k.symptom_keywords || '[]');
        const matchCount = kw.filter(w => symptomSet.has(w.toLowerCase())).length;
        const total = k.success_count + k.failure_count;
        const successRate = total > 0 ? k.success_count / total : 0.5;
        // Scope priority: global > project > host
        let scopeBonus = 0;
        if (k.scope === 'global') scopeBonus = 0.1;
        else if (k.scope === 'project' && k.scope_id === projectId) scopeBonus = 0.2;
        const confidenceWeight = k.confidence != null ? k.confidence : 0.5;
        
        // Phase 2.1: Error category matching from pattern_key suffix
        let errorCategoryBonus = 0;
        const pkParts = (k.pattern_key || '').split('_');
        const lastPart = pkParts[pkParts.length - 1]?.toLowerCase() || '';
        for (const symptom of symptoms) {
          const sLower = symptom.toLowerCase();
          if (lastPart === sLower) { errorCategoryBonus = Math.max(errorCategoryBonus, 0.3); break; } // exact hit
          if (sLower.includes(lastPart) || lastPart.includes(sLower)) { errorCategoryBonus = Math.max(errorCategoryBonus, 0.1); } // fuzzy
        }
        
        // Phase 2.3: Memory cross-reference bonus
        let memoryBonus = 0;
        if (memoryKeys.has(k.pattern_key) || memoryKeys.has(`auto:${k.problem_type}`)) {
          memoryBonus = 0.15;
        }
        
        // Combined score: match count * 0.3 + success rate * 0.4 + confidence * 0.2 + scope bonus + errorCategory + memory
        const combinedScore = (matchCount > 0 ? 0.3 : 0) + successRate * 0.4 + confidenceWeight * 0.2 + scopeBonus + errorCategoryBonus + memoryBonus;
        return { ...k, _matchCount: matchCount, _successRate: successRate, _confidence: confidenceWeight, _combinedScore: combinedScore };
      })
      .filter(k => k._matchCount > 0 || k._combinedScore > 0.5)
      .sort((a, b) => b._combinedScore - a._combinedScore || b._matchCount - a._matchCount)
      .slice(0, 5);

    // P1: 语义检索回退 — 当关键词匹配结果不足时，使用 TF-IDF 语义搜索补充
    if (results.length < 2 && symptoms.length > 0) {
      try {
        const query = symptoms.join(' ');
        const allEntries = db.prepare('SELECT * FROM operational_knowledge ORDER BY updated_at DESC LIMIT 100').all();
        const semanticResults = semanticSearch(query, allEntries, 3);
        const existingIds = new Set(results.map(r => r.id));
        for (const sr of semanticResults) {
          if (!existingIds.has(sr.entry.id) && sr.similarity > 0.1) {
            results.push({ ...sr.entry, _matchCount: 0, _successRate: 0.5, _confidence: sr.entry.confidence || 0.5, _combinedScore: sr.score * 0.4 });
          }
        }
      } catch { /* non-blocking: semantic search failure must not break keyword matching */ }
    }

    return results;
  } catch (err) {
    console.error('[procedural-memory] matchKnowledge error:', err.message);
    return [];
  }
}

/**
 * Record user feedback on a knowledge entry.
 */
export function recordFeedback(knowledgeId, accepted) {
  try {
    if (accepted) {
      db.prepare("UPDATE operational_knowledge SET success_count = success_count + 1, updated_at = datetime('now') WHERE id = ?").run(knowledgeId);
    } else {
      db.prepare("UPDATE operational_knowledge SET failure_count = failure_count + 1, updated_at = datetime('now') WHERE id = ?").run(knowledgeId);
    }
  } catch (err) {
    console.error('[procedural-memory] recordFeedback error:', err.message);
  }
}

/**
 * List all knowledge entries for UI display.
 */
export function listKnowledge(limit = 50) {
  try {
    return db.prepare('SELECT * FROM operational_knowledge ORDER BY updated_at DESC LIMIT ?').all(limit);
  } catch { return []; }
}

/**
 * Manually record a knowledge entry.
 */
export function createKnowledge(data) {
  const { patternKey, problemType, symptomKeywords = [], diagnosisSteps = [], fixActions = [], verificationMethod = '', scope = 'global', scopeId = '' } = data;
  try {
    db.prepare(`INSERT OR REPLACE INTO operational_knowledge 
      (pattern_key, problem_type, symptom_keywords, diagnosis_steps, fix_actions, verification_method, scope, scope_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      patternKey, problemType, JSON.stringify(symptomKeywords),
      JSON.stringify(diagnosisSteps), JSON.stringify(fixActions),
      verificationMethod, scope, scopeId
    );
    return true;
  } catch (err) {
    console.error('[procedural-memory] createKnowledge error:', err.message);
    return false;
  }
}

/**
 * Delete a knowledge entry.
 */
export function deleteKnowledge(id) {
  try {
    db.prepare('DELETE FROM operational_knowledge WHERE id = ?').run(id);
    return true;
  } catch { return false; }
}

/**
 * Decay low-success-rate entries (called by cron).
 */
export function decayKnowledge() {
  try {
    // Reduce success_count for entries not updated in 30 days
    db.prepare(`UPDATE operational_knowledge SET 
      success_count = MAX(0, CAST(success_count * 0.9 AS INTEGER)),
      updated_at = datetime('now')
      WHERE updated_at < datetime('now', '-30 days') AND success_count > 1`).run();
  } catch (err) {
    console.error('[procedural-memory] decayKnowledge error:', err.message);
  }
}

function sanitizeParams(params) {
  const safe = {};
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === 'string' && v.length < 200) safe[k] = v;
    else if (typeof v === 'number' || typeof v === 'boolean') safe[k] = v;
  }
  return safe;
}

/**
 * Record an operation sequence for pattern extraction.
 * Called after every tool execution to build operational history.
 */
export function recordOperationSequence(ctx) {
  const { toolName, params = {}, result, success, sessionId, projectId } = ctx;
  try {
    // Generate a simple hash of key parameters for grouping similar operations
    const paramsHash = JSON.stringify(sanitizeParams(params));
    
    db.prepare(`INSERT INTO operation_sequences 
      (session_id, project_id, service_name, tool_name, params_hash, success, error_category)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      sessionId || '',
      projectId || '',
      params.service || '',
      toolName,
      paramsHash,
      success ? 1 : 0,
      result?.error ? String(result.error).slice(0, 100) : ''
    );
  } catch (err) {
    console.error('[procedural-memory] recordOperationSequence error:', err.message);
  }
}

/**
 * Extract common operation patterns from a session's history.
 * A pattern is defined as 3+ consecutive calls to the same tool with similar params.
 * Returns array of { toolName, count, lastSuccess } objects.
 */
export function extractSequencePatterns(sessionId) {
  try {
    const sequences = db.prepare(
      'SELECT tool_name, success FROM operation_sequences WHERE session_id = ? ORDER BY timestamp ASC'
    ).all(sessionId);
    
    if (sequences.length < 3) return [];
    
    // Group consecutive same-tool calls
    const patterns = [];
    let currentTool = sequences[0].tool_name;
    let count = 1;
    let lastSuccess = sequences[0].success === 1;
    
    for (let i = 1; i < sequences.length; i++) {
      if (sequences[i].tool_name === currentTool) {
        count++;
        lastSuccess = sequences[i].success === 1;
      } else {
        if (count >= 3) {
          patterns.push({ toolName: currentTool, count, lastSuccess });
        }
        currentTool = sequences[i].tool_name;
        count = 1;
        lastSuccess = sequences[i].success === 1;
      }
    }
    
    // Don't forget the last group
    if (count >= 3) {
      patterns.push({ toolName: currentTool, count, lastSuccess });
    }
    
    return patterns;
  } catch (err) {
    console.error('[procedural-memory] extractSequencePatterns error:', err.message);
    return [];
  }
}

/**
 * Update confidence score based on recent success/failure history.
 * Uses a sliding window of last 10 results: confidence = (successes / total) * 0.8 + 0.2
 */
export function updateConfidence(knowledgeId, success) {
  try {
    const now = new Date().toISOString();
    
    if (success) {
      db.prepare(`UPDATE operational_knowledge SET 
        last_success_at = ?, updated_at = ? WHERE id = ?`).run(now, now, knowledgeId);
    } else {
      db.prepare(`UPDATE operational_knowledge SET 
        last_failure_at = ?, updated_at = ? WHERE id = ?`).run(now, now, knowledgeId);
    }
    
    // Recalculate confidence from recent sequences for this knowledge's fix_actions tools
    const knowledge = db.prepare('SELECT pattern_key, fix_actions FROM operational_knowledge WHERE id = ?').get(knowledgeId);
    if (!knowledge) return;
    
    // Parse tool names from fix_actions JSON in JS (avoids SQLite json_each subquery issues)
    let toolNames = [];
    try {
      const actions = JSON.parse(knowledge.fix_actions || '[]');
      toolNames = actions.map(a => a.tool).filter(Boolean);
    } catch { /* ignore parse errors */ }
    
    if (toolNames.length === 0) return;
    
    // Get last 10 operations matching any of these tool names
    const placeholders = toolNames.map(() => '?').join(',');
    const recentOps = db.prepare(
      `SELECT success FROM operation_sequences WHERE tool_name IN (${placeholders}) ORDER BY timestamp DESC LIMIT 10`
    ).all(...toolNames);
    
    if (recentOps.length === 0) return;
    
    const successes = recentOps.filter(op => op.success === 1).length;
    const confidence = (successes / recentOps.length) * 0.8 + 0.2; // Range [0.2, 1.0]
    
    db.prepare('UPDATE operational_knowledge SET confidence = ? WHERE id = ?').run(confidence, knowledgeId);
  } catch (err) {
    console.error('[procedural-memory] updateConfidence error:', err.message);
  }
}

/**
 * Generate a context signature from parameters for more precise matching.
 * Returns a string like "service=nginx,project=myapp" or hash if too long.
 */
export function getContextSignature(params) {
  try {
    const parts = [];
    if (params.service) parts.push(`service=${params.service}`);
    if (params.projectId) parts.push(`project=${params.projectId}`);
    if (params.containerId) parts.push(`container=${params.containerId.slice(0, 12)}`);
    
    const sig = parts.join(',');
    return sig.length > 200 ? Buffer.from(sig).toString('base64').slice(0, 50) : sig;
  } catch {
    return '';
  }
}

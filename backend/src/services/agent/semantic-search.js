/**
 * Semantic Search — 轻量级语义检索引擎
 * 
 * 第一性原理：知识检索的本质是"相似度匹配"，不一定要用向量数据库。
 * TF-IDF + 余弦相似度在中小规模知识库（<10K 条）下效果接近嵌入向量，
 * 且零外部依赖、零延迟。
 */

/** 运维领域同义词词典 */
const SYNONYM_MAP = {
  '数据库': ['db', 'database', 'postgres', 'mysql', 'mongodb'],
  '连接池': ['pool', 'connection', 'max_connections', '连接数'],
  '耗尽': ['exhausted', 'full', 'maxed', '用完', '不足'],
  '内存': ['memory', 'ram', 'mem'],
  '溢出': ['overflow', 'oom', 'out of memory', 'exceeded'],
  '磁盘': ['disk', 'storage', 'volume'],
  '满': ['full', '100%', 'no space'],
  '网络': ['network', 'connectivity', '连接'],
  '超时': ['timeout', 'timed out', 'deadline'],
  '重启': ['restart', 'reboot', '重新启动'],
  '崩溃': ['crash', 'died', 'fail', '挂了'],
  '慢': ['slow', 'latency', 'performance', '性能差'],
  '镜像': ['image', 'docker image', 'registry'],
  '端口': ['port', 'bind', 'listen'],
  '权限': ['permission', 'access', 'denied', 'eacces'],
  '配置': ['config', 'configuration', 'env', '环境变量'],
  '日志': ['log', 'logs', 'stdout', 'stderr'],
  '容器': ['container', 'docker container'],
  '服务': ['service', 'svc'],
};

/** IDF 缓存（5 分钟 TTL） */
let idfCache = null;
let idfCacheTime = 0;
const IDF_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * 文本预处理：分词 + 同义词扩展
 * @param {string} text 
 * @returns {Set<string>}
 */
function tokenize(text) {
  if (!text || typeof text !== 'string') return new Set();

  // 简单分词：按空格、标点分割
  const words = text.toLowerCase()
    .split(/[\s,.;:!?\(\)\[\]{}"']+/)
    .filter(w => w.length > 1);

  const expanded = new Set(words);

  // 同义词扩展
  for (const [canonical, synonyms] of Object.entries(SYNONYM_MAP)) {
    if (words.includes(canonical)) {
      synonyms.forEach(s => expanded.add(s));
    }
    for (const syn of synonyms) {
      if (words.includes(syn)) {
        expanded.add(canonical);
        synonyms.forEach(s2 => { if (s2 !== syn) expanded.add(s2); });
      }
    }
  }

  return expanded;
}

/**
 * 计算 TF-IDF 向量（简化版）
 * @param {Set<string>} tokens 
 * @param {Map<string, number>} idfScores 
 * @returns {Map<string, number>}
 */
function computeTfIdf(tokens, idfScores) {
  const tf = new Map();
  for (const token of tokens) {
    tf.set(token, (tf.get(token) || 0) + 1);
  }

  const tfidf = new Map();
  for (const [token, count] of tf) {
    const idf = idfScores.get(token) || Math.log(1000 / (1 + 1)); // 默认 IDF
    tfidf.set(token, (count / tokens.size) * idf);
  }

  return tfidf;
}

/**
 * 余弦相似度
 * @param {Map<string, number>} vecA 
 * @param {Map<string, number>} vecB 
 * @returns {number} 0-1
 */
function cosineSimilarity(vecA, vecB) {
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  const allKeys = new Set([...vecA.keys(), ...vecB.keys()]);

  for (const key of allKeys) {
    const a = vecA.get(key) || 0;
    const b = vecB.get(key) || 0;
    dotProduct += a * b;
    normA += a * a;
    normB += b * b;
  }

  if (normA === 0 || normB === 0) return 0;
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * 构建 IDF 分数表（从知识库），带缓存
 * @param {Array<Object>} knowledgeEntries 
 * @returns {Map<string, number>}
 */
function buildIdfTable(knowledgeEntries) {
  // 使用缓存（5 分钟 TTL）
  const now = Date.now();
  if (idfCache && (now - idfCacheTime) < IDF_CACHE_TTL_MS) {
    return idfCache;
  }

  const docCount = new Map(); // token -> 出现在多少文档中
  const totalDocs = knowledgeEntries.length;

  for (const entry of knowledgeEntries) {
    let keywords = [];
    try { keywords = JSON.parse(entry.symptom_keywords || '[]'); } catch { /* ignore */ }
    const text = `${entry.problem_type || ''} ${keywords.join(' ')}`;
    const tokens = tokenize(text);

    for (const token of tokens) {
      docCount.set(token, (docCount.get(token) || 0) + 1);
    }
  }

  const idfScores = new Map();
  for (const [token, count] of docCount) {
    idfScores.set(token, Math.log(totalDocs / (1 + count)));
  }

  // 更新缓存
  idfCache = idfScores;
  idfCacheTime = now;

  return idfScores;
}

/**
 * 语义搜索知识条目
 * @param {string} query - 用户查询
 * @param {Array<Object>} knowledgeEntries - 知识库条目
 * @param {number} topK - 返回前 K 条
 * @returns {Array<{entry: Object, score: number, similarity: number}>}
 */
export function semanticSearch(query, knowledgeEntries, topK = 5) {
  if (!query || !knowledgeEntries || knowledgeEntries.length === 0) {
    return [];
  }

  // 构建 IDF 表
  const idfScores = buildIdfTable(knowledgeEntries);

  // 查询向量化
  const queryTokens = tokenize(query);
  const queryVector = computeTfIdf(queryTokens, idfScores);

  // 计算与每个条目的相似度
  const results = knowledgeEntries.map(entry => {
    let keywords = [];
    try { keywords = JSON.parse(entry.symptom_keywords || '[]'); } catch { /* ignore */ }
    const text = `${entry.problem_type || ''} ${keywords.join(' ')} ${entry.pattern_key || ''}`;
    const entryTokens = tokenize(text);
    const entryVector = computeTfIdf(entryTokens, idfScores);

    const similarity = cosineSimilarity(queryVector, entryVector);

    // 结合成功率、置信度等权重
    const total = (entry.success_count || 0) + (entry.failure_count || 0);
    const successRate = total > 0 ? entry.success_count / total : 0.5;
    const confidence = entry.confidence || 0.5;

    const combinedScore = similarity * 0.6 + successRate * 0.25 + confidence * 0.15;

    return { entry, score: combinedScore, similarity };
  });

  // 排序并返回前 K 条
  return results
    .filter(r => r.similarity > 0.05) // 过滤极低相似度
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

/**
 * 清除 IDF 缓存（知识库更新时调用）
 */
export function invalidateIdfCache() {
  idfCache = null;
  idfCacheTime = 0;
}
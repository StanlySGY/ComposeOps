/**
 * 业务语义层：服务元数据管理。
 * 让 AI 知道"这个服务是什么、多重要、挂了影响谁"。
 */
import db from '../lib/db.js';

/** 读取单条服务元数据 */
export function getServiceMetadata(projectId, serviceName, hostId = '') {
  return db.prepare(
    'SELECT * FROM service_metadata WHERE project_id = ? AND service_name = ? AND host_id = ?'
  ).get(projectId, serviceName, hostId) || null;
}

/** 列出项目下所有服务元数据 */
export function listServiceMetadata(projectId) {
  return db.prepare(
    'SELECT * FROM service_metadata WHERE project_id = ? ORDER BY importance DESC, service_name ASC'
  ).all(projectId);
}

/** 创建或更新服务元数据 */
export function upsertServiceMetadata(data) {
  const { projectId, serviceName, hostId = '', importance = 'normal', businessDesc = '', owner = '', tags = [], autoDiscoveredDeps = [] } = data;
  if (!projectId || !serviceName) throw new Error('projectId and serviceName are required');
  const validImportance = ['critical', 'high', 'normal', 'low'];
  if (!validImportance.includes(importance)) throw new Error(`importance must be one of: ${validImportance.join(', ')}`);

  const existing = getServiceMetadata(projectId, serviceName, hostId);
  const now = new Date().toISOString();
  if (existing) {
    db.prepare(`
      UPDATE service_metadata SET
        importance = ?, business_desc = ?, owner = ?, tags = ?, auto_discovered_deps = ?, updated_at = ?
      WHERE id = ?
    `).run(
      importance,
      businessDesc || existing.business_desc,
      owner || existing.owner,
      JSON.stringify(tags.length ? tags : JSON.parse(existing.tags || '[]')),
      JSON.stringify(autoDiscoveredDeps.length ? autoDiscoveredDeps : JSON.parse(existing.auto_discovered_deps || '[]')),
      now,
      existing.id
    );
    return getServiceMetadata(projectId, serviceName, hostId);
  }
  db.prepare(`
    INSERT INTO service_metadata (project_id, service_name, host_id, importance, business_desc, owner, tags, auto_discovered_deps)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    projectId, serviceName, hostId, importance, businessDesc, owner,
    JSON.stringify(tags), JSON.stringify(autoDiscoveredDeps)
  );
  return getServiceMetadata(projectId, serviceName, hostId);
}

/** Scanner 发现新容器时自动创建默认条目 */
export function batchUpsertFromScanner(projects) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO service_metadata (project_id, service_name, host_id, importance)
    VALUES (?, ?, ?, 'normal')
  `);
  let created = 0;
  for (const project of projects) {
    if (!project.id || !project.containers) continue;
    const services = new Set();
    for (const container of project.containers) {
      const svcName = container.service || '';
      if (svcName && !services.has(svcName)) {
        services.add(svcName);
        const result = insert.run(project.id, svcName, project.hostId || '');
        if (result.changes > 0) created++;
      }
    }
  }
  return { scanned: projects.length, newEntries: created };
}

/** 从 compose depends_on + auto_discovered_deps 构建有向图 */
export function getDependencyGraph(projectId) {
  const metas = listServiceMetadata(projectId);
  const nodes = metas.map(m => ({
    id: m.service_name,
    importance: m.importance,
    businessDesc: m.business_desc,
    deps: [],
  }));
  const nodeMap = new Map(nodes.map(n => [n.id, n]));

  for (const meta of metas) {
    let deps = [];
    try { deps = JSON.parse(meta.auto_discovered_deps || '[]'); } catch { /* ignore */ }
    for (const dep of deps) {
      if (dep.to && nodeMap.has(dep.to)) {
        const node = nodeMap.get(meta.service_name);
        if (node && !node.deps.includes(dep.to)) {
          node.deps.push(dep.to);
        }
      }
    }
  }

  // Build edges
  const edges = [];
  for (const node of nodes) {
    for (const dep of node.deps) {
      edges.push({ from: node.id, to: dep });
    }
  }

  return { nodes, edges };
}

/** BFS 下游依赖，返回受影响服务列表 */
export function getImpactAnalysis(serviceName, projectId) {
  const graph = getDependencyGraph(projectId);
  const affected = new Set();
  const queue = [serviceName];

  // Find who depends on this service (reverse edges)
  const reverseEdges = new Map();
  for (const edge of graph.edges) {
    if (!reverseEdges.has(edge.to)) reverseEdges.set(edge.to, []);
    reverseEdges.get(edge.to).push(edge.from);
  }

  while (queue.length > 0) {
    const current = queue.shift();
    const dependents = reverseEdges.get(current) || [];
    for (const dep of dependents) {
      if (!affected.has(dep)) {
        affected.add(dep);
        queue.push(dep);
      }
    }
  }

  const meta = getServiceMetadata(projectId, serviceName);
  return {
    service: serviceName,
    importance: meta?.importance || 'normal',
    affectedServices: [...affected].map(name => {
      const m = metas_find(projectId, name);
      return { name, importance: m?.importance || 'normal' };
    }),
    impactLevel: affected.size === 0 ? 'none' : affected.size <= 2 ? 'low' : affected.size <= 5 ? 'medium' : 'high',
  };

  function metas_find(pid, svc) {
    return db.prepare('SELECT importance FROM service_metadata WHERE project_id = ? AND service_name = ?').get(pid, svc);
  }
}

/** 启发式推断服务重要性 */
export function inferImportance(containerInfo) {
  // host 网络模式 → critical（通常是入口/网关）
  if (containerInfo.networkMode === 'host') return 'critical';
  // 有健康检查 + 多副本 → high
  const hasHealthCheck = containerInfo.health === 'healthy' || containerInfo.healthCheck;
  const replicas = containerInfo.replicas || 1;
  if (hasHealthCheck && replicas > 1) return 'high';
  // 有端口映射的 web 服务 → normal
  if (containerInfo.ports && containerInfo.ports.length > 0) return 'normal';
  return 'low';
}

/** 更新 compose depends_on 到 auto_discovered_deps */
export function updateDependenciesFromCompose(projectId, dependsOnMap) {
  // dependsOnMap: { serviceName: [dep1, dep2, ...] }
  for (const [serviceName, deps] of Object.entries(dependsOnMap)) {
    const meta = getServiceMetadata(projectId, serviceName);
    if (!meta) continue;
    let existingDeps = [];
    try { existingDeps = JSON.parse(meta.auto_discovered_deps || '[]'); } catch { /* ignore */ }

    // Merge new deps (deduplicate by 'to' field)
    const existingTos = new Set(existingDeps.map(d => d.to));
    const newDeps = [...existingDeps];
    for (const dep of deps) {
      if (!existingTos.has(dep)) {
        newDeps.push({ from: serviceName, to: dep, type: 'compose_depends_on' });
      }
    }

    db.prepare('UPDATE service_metadata SET auto_discovered_deps = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(newDeps), new Date().toISOString(), meta.id);
  }
}

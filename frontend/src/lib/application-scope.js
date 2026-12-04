// Presentation scope only. Every write still goes through server authorization.
export function applicationScope(query = {}) {
  const text = value => typeof value === 'string' && value.length <= 512 ? value : '';
  const hostId = text(query.hostId), projectId = text(query.projectId);
  return hostId && projectId ? { hostId, projectId } : null;
}
export function matchesApplication(row, scope) {
  if (!scope) return true;
  const target = row?.snapshot?.plan || row?.snapshot?.profile || row;
  return target?.hostId === scope.hostId && target?.projectId === scope.projectId;
}
export function applicationLocation(tab, scope, extra = {}) {
  return { path: '/reliability', query: { tab, ...(scope ? { hostId: scope.hostId, projectId: scope.projectId } : {}), ...extra } };
}
export function applicationReturn(scope) {
  return '/reliability?' + new URLSearchParams(applicationLocation('journey', scope).query);
}

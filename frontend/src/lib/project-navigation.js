import { returnTarget } from './deep-links.js';
// Preserve the list the user came from across project tools, including refresh.
// Accept only the service list and its harmless presentation state.
export function projectReturnLocation(value, projectId, project, containerId = '') {
  const query = {};
  if (typeof value === 'string' && value.length <= 2048 && /^\/services(?:\?|$)/.test(value)) {
    const params = new URLSearchParams(value.split('?')[1] || '');
    for (const key of ['q', 'filter', 'sort']) {
      if (params.get(key)) query[key] = params.get(key);
    }
  }
  if (projectId) query.focus = projectId;
  if (project?.hostId) query.hostId = project.hostId;
  if (typeof value === 'string' && /^\/services(?:\?|$)/.test(value)) {
    const name = new URLSearchParams(value.split('?')[1] || '').get('service');
    if (name && project?.containers?.some(item => item.service === name)) query.service = name;
  }
  const container = project?.containers?.find(item => item.id === containerId);
  if (container) {
    query.containerId = container.id;
    if (container.service) query.service = container.service;
  }
  return { path: '/services', query };
}

export function projectToolLocation(name, project, containerId = '', context = {}) {
  const query = { projectId: project.id };
  if (project.hostId) query.hostId = project.hostId;
  const source = returnTarget(context.from) ? context.from : 'services';
  query.from = source;
  if (typeof context.returnTo === 'string' && /^\/services(?:\?|$)/.test(context.returnTo)) query.returnTo = context.returnTo.slice(0, 2048);
  // Carry a real container through configuration too, so returning to logs
  // does not silently switch from one container to the aggregate stream.
  const container = (project.containers || []).find(item => item.id === containerId);
  if (container) {
    query.containerId = containerId;
    if (container.service) query.service = container.service;
  }
  return { path: '/' + name, query };
}

// Resolve native runtime IDs from discovery rather than synthesizing Docker IDs in UI.
export function projectServiceLocation(project, serviceName = '', containerId = '') {
  const query = { hostId: project.hostId || 'local', projectId: project.id, from: 'services' };
  if (serviceName) query.composeService = serviceName;
  const container = project.containers?.find(item => item.id === containerId);
  if (container) query.containerId = container.id;
  return { path: '/service-platform', query };
}
export function resolveProjectService(services, query, hostId) {
  if (query.hostId && query.hostId !== hostId) return null;
  if (!query.projectId || (!query.composeService && !query.containerId)) return null;
  const matches = services.filter(service => service.hostId === hostId && service.projectId === query.projectId &&
    (query.composeService ? (service.metadata?.service || (service.runtime === 'docker' && service.category === 'compose' ? service.name : '')) === query.composeService : service.metadata?.containerIds?.includes(query.containerId)));
  return matches.length === 1 ? matches[0] : null;
}

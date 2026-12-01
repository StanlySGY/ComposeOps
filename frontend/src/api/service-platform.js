import { request } from './client.js';
const base = '/service-platform';
const query = (value) => new URLSearchParams(Object.entries(value).filter(([, v]) => v !== undefined)).toString();
export const servicePlatformApi = {
  discover: (hostId, signal) => request(base + '?' + query({ hostId }), { signal }),
  detail: (id, hostId, signal) => request(base + '/detail?' + query({ id, hostId }), { signal }),
  logs: (id, hostId, signal) => request(base + '/logs?' + query({ id, hostId }), { signal }),
  operations: (id, signal) => request(base + '/operations?' + query({ id }), { signal }),
  operate: (body) => request(base + '/operations', { method: 'POST', body: JSON.stringify(body) }),
  preferences: (body) => request(base + '/preferences', { method: 'PUT', body: JSON.stringify(body) }),
  reconcile: (body) => request(base + '/operations/reconcile', { method: 'POST', body: JSON.stringify(body) }),
  enroll: (id, hostId) =>
    request(base + '/enroll', { method: 'POST', body: JSON.stringify({ id, hostId, confirmed: true }) }),
  register: (body) => request(base + '/definitions', { method: 'POST', body: JSON.stringify(body) }),
};

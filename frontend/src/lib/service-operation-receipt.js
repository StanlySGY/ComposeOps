import { getAuthEpoch } from './auth-context.js';
const prefix = 'composeops:service-operation:';
export const receiptKey = (s) => prefix + s.hostId + ':' + s.id;
export function readReceipt(s) {
  try {
    return JSON.parse(sessionStorage.getItem(receiptKey(s)) || 'null');
  } catch {
    return null;
  }
}
export function saveReceipt(s, payload) {
  sessionStorage.setItem(receiptKey(s), JSON.stringify(payload));
}
export function finishReceipt(s) {
  sessionStorage.removeItem(receiptKey(s));
}
export function clearServiceReceipts() {
  for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) sessionStorage.removeItem(key);
}
export function actionOwner(hostId, generation) {
  return { hostId, generation, auth: getAuthEpoch() };
}
export function sameOwner(owner, hostId, generation) {
  return owner.auth === getAuthEpoch() && owner.hostId === hostId && owner.generation === generation;
}

import {
  addEventRecord,
  updateEventRecord,
} from '../lib/db.js';
import { emitEvent, updateAlertEvent } from './events.js';
import { queryEventPage, aggregateEventStats, recordDisposition, archiveEventHistory } from '../lib/event-query.js';
export { queryEventPage } from '../lib/event-query.js';

/**
 * 统一事件中心(Event Center 2.0):
 * - 告警/巡检/部署/回滚/Agent/GitOps/工作流 全部收敛为 event_records 单一事实来源;
 * - 提供统一查询(按类型/级别/状态过滤)与状态流转(open → acknowledged → resolved → closed);
 * - 记录时同步广播到实时订阅者(EventCenter WS)。
 */

export function recordEvent({ eventType = 'alert', source = 'system', title, detail = '', severity = 'info', status = 'open', assetId = null, assetName = '', payload = {} }) {
  const record = addEventRecord({ eventType, source, title, detail, severity, status, assetId, assetName, payload });
  emitEvent({ type: 'event', eventType, ...record });
  // 统一事件中心同时作为工作流事件源；workflow 自身事件由 Router 明确忽略，防止递归触发。
  void import('./event-router.js').then(({ routeWorkflowEvent }) => routeWorkflowEvent({
    ...record,
    eventId: 'event:' + String(record.id || record.createdAt || Date.now()),
    eventType,
    source,
    severity,
  })).catch((error) => console.warn('[event-router] event dispatch failed:', error.message));
  return record;
}

export function queryEvents(options = {}) { return queryEventPage(options).events; }

export function updateEvent(id, patch = {}, actor = 'administrator') {
  if (patch.status !== undefined && !['open', 'acknowledged', 'resolved', 'closed', 'recorded'].includes(patch.status)) throw Object.assign(new Error('Invalid event status'), { statusCode: 400 });
  const legacyId = parseLegacyAlertId(id);
  if (legacyId) {
    const status = patch.status;
    const legacyPatch = {};
    if (patch.read !== undefined) legacyPatch.read = patch.read;
    if (['acknowledged', 'resolved', 'closed'].includes(status)) {
      legacyPatch.read = true;
      legacyPatch.muted = status !== 'acknowledged';
    } else if (status === 'open') {
      legacyPatch.read = false;
      legacyPatch.muted = false;
    }
    const mutate = () => updateAlertEvent(legacyId, legacyPatch);
    const updated = status ? recordDisposition(id, { status, actor }, mutate) : mutate();
    if (!updated) return null;
    return { ...mapLegacyAlertEvent(updated, status), resolvedAt: status === 'resolved' ? new Date().toISOString() : null };
  }
  const mutate = () => updateEventRecord(id, patch);
  return patch.status ? recordDisposition(id, { status: patch.status, actor }, mutate) : mutate();
}

// Compatibility endpoint now archives only settled history; raw evidence remains.
export function pruneEvents(days = 30, actor = 'administrator') { return archiveEventHistory(days, actor); }
export function eventStats(options = {}) { return aggregateEventStats(options); }

function parseLegacyAlertId(value) {
  const match = /^legacy-alert-(\d+)$/.exec(String(value || ''));
  return match ? Number(match[1]) : 0;
}

function mapLegacyAlertEvent(event, forcedStatus = '') {
  const priority = String(event.priority || 'warning');
  // 旧表没有 status 列:已读=acknowledged,已读且静默=resolved(兼容层无法区分 resolved/closed)。
  const status = forcedStatus || (event.read ? (event.muted ? 'resolved' : 'acknowledged') : 'open');
  return {
    id: `legacy-alert-${Number(event.id)}`,
    eventType: 'alert',
    source: 'alert-monitor',
    title: event.title || '告警',
    detail: event.detail || '',
    severity: priority === 'danger' ? 'danger' : priority === 'info' ? 'info' : 'warning',
    status,
    assetId: null,
    assetName: event.target || '',
    payload: {
      legacyAlertId: Number(event.id),
      key: event.key || '',
      target: event.target || '',
      logs: event.logs || '',
      diagnosis: event.diagnosis || '',
      muted: !!event.muted,
    },
    read: Number(event.read) || 0,
    createdAt: event.created_at,
    updatedAt: event.updated_at,
  };
}

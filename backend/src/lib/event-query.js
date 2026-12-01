import db from './db.js';

// Keep raw records unchanged. Dispositions are metadata, never evidence deletion.
const legacyId = "json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END, '$.legacyAlertId')";
const eventUnion = `WITH raw_events AS (
  SELECT 'event-' || id AS event_key, id, event_type, source, title, detail, severity, status AS raw_status,
    asset_id, asset_name, payload, read, created_at, updated_at FROM event_records
  UNION ALL
  SELECT 'legacy-alert-' || id, id, 'alert', 'alert-monitor', title, detail,
    CASE WHEN priority='danger' THEN 'danger' WHEN priority='info' THEN 'info' ELSE 'warning' END,
    CASE WHEN read=0 THEN 'open' WHEN muted=0 THEN 'acknowledged' ELSE 'resolved' END,
    NULL, COALESCE(target,''), json_object('legacyAlertId',id,'key',key,'target',target,'logs',logs,'diagnosis',diagnosis,'muted',muted), read, created_at, updated_at
  FROM alert_events WHERE id NOT IN (SELECT ${legacyId} FROM event_records WHERE ${legacyId} IS NOT NULL)
), events AS (
  SELECT r.*, CASE WHEN d.status IN ('open','resolved','closed','recorded') THEN d.resolved_at WHEN i.status='resolved' THEN i.resolved_at END AS resolved_at, d.archived_at,
    CASE WHEN d.status IN ('open','resolved','closed','recorded') THEN d.resolution WHEN i.status='resolved' AND i.resolved_at IS NOT NULL THEN 'verified_incident_recovery' WHEN i.status='closed' AND i.closed_at IS NOT NULL THEN 'incident_administrative_closure' ELSE d.resolution END AS resolution,
    CASE WHEN d.status IN ('open','resolved','closed','recorded') THEN d.status
      WHEN i.status='resolved' AND i.resolved_at IS NOT NULL THEN 'resolved'
      WHEN i.status='closed' AND i.closed_at IS NOT NULL THEN 'closed'
      WHEN d.status IS NOT NULL THEN d.status
      WHEN event_type='service_state' AND severity='info' AND raw_status='open' THEN 'recorded'
      WHEN raw_status IN ('open','acknowledged','resolved','closed','recorded') THEN raw_status ELSE 'unknown' END AS status
  FROM raw_events r LEFT JOIN event_dispositions d ON d.event_key=r.event_key
  LEFT JOIN ops_incidents i ON r.event_type='incident' AND r.source='sre'
    AND i.id=json_extract(CASE WHEN json_valid(r.payload) THEN r.payload ELSE '{}' END,'$.incidentId')
    AND i.host_id=json_extract(CASE WHEN json_valid(r.payload) THEN r.payload ELSE '{}' END,'$.hostId')
    AND i.project_id=json_extract(CASE WHEN json_valid(r.payload) THEN r.payload ELSE '{}' END,'$.projectId')
    AND i.resource_id=json_extract(CASE WHEN json_valid(r.payload) THEN r.payload ELSE '{}' END,'$.resourceId')
)`;
function filterSql({ eventType='', severity='', status='', source='', query='', since='', until='', view='all', correlation=''  } = {}) {
  const conditions=[], params=[];
  for (const [column,value] of [['event_type',eventType],['severity',severity],['status',status],['source',source]]) if (value) { conditions.push(`${column}=?`); params.push(value); }
  if (correlation) { conditions.push("json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END,'$.correlationKey')=?"); params.push(correlation); }
  if (query.trim()) { conditions.push("instr(lower(COALESCE(title,'') || ' ' || COALESCE(detail,'') || ' ' || COALESCE(source,'') || ' ' || COALESCE(asset_name,'')),lower(?))>0"); params.push(query.trim().slice(0,200)); }
  if (since) { conditions.push('julianday(created_at)>=julianday(?)'); params.push(since); }
  if (until) { conditions.push('julianday(created_at)<=julianday(?)'); params.push(until); }
  if (view==='active') conditions.push("archived_at IS NULL AND status IN ('open','acknowledged','unknown')");
  if (view==='history') conditions.push("archived_at IS NULL AND status IN ('recorded','resolved','closed')");
  if (view==='archived') conditions.push('archived_at IS NOT NULL');
  return { where: conditions.length ? 'WHERE '+conditions.join(' AND ') : '', params };
}
function mapRow(row) {
  let payload={}; try { payload=JSON.parse(row.payload || '{}'); } catch { /* historical malformed metadata */ }
  return { id:row.event_key.startsWith('event-')?Number(row.id):row.event_key, eventType:row.event_type,source:row.source,title:row.title,detail:row.detail,severity:row.severity,status:row.status,rawStatus:row.raw_status,assetId:row.asset_id,assetName:row.asset_name,payload,read:Number(row.read)||0,createdAt:row.created_at,updatedAt:row.updated_at,resolvedAt:row.resolved_at || null,archivedAt:row.archived_at || null,resolution:row.resolution || null };
}
export function queryEventPage(options={}) {
  const {where,params}=filterSql(options);
  const limit=Math.max(1,Math.min(Number(options.limit)||100,500));
  const offset=Math.max(0,Math.min(Number(options.offset)||0,1000000));
  const total=Number(db.prepare(`${eventUnion} SELECT count(*) AS count FROM events ${where}`).get(...params).count);
  const events=db.prepare(`${eventUnion} SELECT * FROM events ${where} ORDER BY created_at DESC, id DESC, event_key DESC LIMIT ? OFFSET ?`).all(...params,limit,offset).map(mapRow);
  return {events,total,offset,limit,hasMore:offset+events.length<total};
}
export function aggregateEventStats(options={}) {
  const {where,params}=filterSql(options);
  const rows=db.prepare(`${eventUnion} SELECT event_type,severity,status,archived_at IS NOT NULL AS archived,count(*) AS count FROM events ${where} GROUP BY event_type,severity,status,archived`).all(...params);
  const result={total:0,open:0,active:0,archived:0,byType:{},bySeverity:{},byStatus:{},scope:'all-retained',sampledAt:Date.now()};
  for (const row of rows) {
    const n=Number(row.count);result.total+=n;
    for (const [key,field] of [['byType','event_type'],['bySeverity','severity'],['byStatus','status']]) result[key][row[field]]=(result[key][row[field]]||0)+n;
    if(row.archived) result.archived+=n;
    else if(['open','acknowledged','unknown'].includes(row.status)) {result.active+=n;if(row.status==='open')result.open+=n;}
  }
  return result;
}
export const eventKey=id=>String(id).startsWith('legacy-alert-')?String(id):'event-'+Number(id);
export function recordDisposition(id,{status,actor='administrator',reason='manual',evidence={}}={}, mutation=()=>true) {
  if(!['open','acknowledged','resolved','closed','recorded'].includes(status)) throw Object.assign(new Error('Invalid event status'),{statusCode:400});
  const key=eventKey(id);
  return db.transaction(()=>{
    const updated = mutation();
    if (!updated) return null;
    const before=db.prepare('SELECT * FROM event_dispositions WHERE event_key=?').get(key);
    db.prepare(`INSERT INTO event_dispositions(event_key,status,resolved_at,resolution) VALUES(?,?,CASE WHEN ?='resolved' THEN datetime('now') END,?)
      ON CONFLICT(event_key) DO UPDATE SET status=excluded.status,resolved_at=CASE WHEN excluded.status='resolved' THEN COALESCE(event_dispositions.resolved_at,excluded.resolved_at) ELSE NULL END,resolution=excluded.resolution,archived_at=NULL`).run(key,status,status,reason);
    db.prepare('INSERT INTO event_disposition_history(event_key,action,actor,detail) VALUES(?,?,?,?)').run(key,status,actor,JSON.stringify({before:before?.status??null,reason,evidence}));
    return updated;
  })();
}
export function archiveEventHistory(days=30, actor='administrator') {
  const safeDays=Math.max(1,Math.min(Number(days)||30,365));
  return db.transaction(()=>{
    const rows=db.prepare(`${eventUnion} SELECT event_key FROM events WHERE archived_at IS NULL AND status IN ('recorded','resolved','closed') AND julianday('now')-julianday(created_at)>?`).all(safeDays);
    for(const row of rows) {
      db.prepare("INSERT INTO event_dispositions(event_key,archived_at) VALUES(?,datetime('now')) ON CONFLICT(event_key) DO UPDATE SET archived_at=excluded.archived_at").run(row.event_key);
      db.prepare("INSERT INTO event_disposition_history(event_key,action,actor,detail) VALUES(?,'archived',?,?)").run(row.event_key,actor,JSON.stringify({retained:true,days:safeDays}));
    }
    return {changes:rows.length};
  })();
}

// Only an observed running state with the exact host + stable service identity
// can resolve a service-state incident. Absence or a changed scope is no proof.
export function resolveObservedServiceEvents({hostId,serviceId,evidence}) {
  if(!hostId||!serviceId) return;
  const rows=db.prepare(`SELECT id FROM event_records WHERE event_type='service_state' AND asset_id=? AND severity IN ('warning','danger') AND status IN ('open','acknowledged') AND json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END,'$.hostId')=?`).all(serviceId,hostId);
  for(const row of rows) {
    const prior=db.prepare('SELECT status FROM event_dispositions WHERE event_key=?').get(eventKey(row.id));
    if(prior && !['open','acknowledged'].includes(prior.status)) continue;
    recordDisposition(row.id,{status:'resolved',actor:'service-platform',reason:'observed_recovery',evidence});
  }
}

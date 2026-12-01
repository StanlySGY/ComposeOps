import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
const temp = mkdtempSync(path.join(os.tmpdir(), 'composeops-event-governance-'));
process.env.DB_PATH = path.join(temp, 'events.db');
const { default: db, addEventRecord, addAlertEvent, pruneAlertEvents, pruneEventRecords } = await import('../src/lib/db.js');
const { queryEvents, eventStats, updateEvent, pruneEvents, queryEventPage } = await import('../src/services/event-center.js');
const { createOpsTicket } = await import('../src/services/ops-tickets.js');
const { resolveObservedServiceEvents } = await import('../src/lib/event-query.js');
after(() => { db.close(); rmSync(temp, { recursive: true, force: true }); });
beforeEach(() => db.exec('DELETE FROM event_records; DELETE FROM alert_events; DELETE FROM event_dispositions; DELETE FROM event_disposition_history; DELETE FROM ops_incidents;'));
test('counts all retained records, separates observation history without rewriting raw evidence', () => {
  db.transaction(()=>{ for(let i=0;i<610;i++) addEventRecord({eventType:'service_state',source:'service-platform',title:'transient process',severity:'info'}); })();
  addEventRecord({title:'real failure',severity:'danger'});
  const stats=eventStats(); assert.equal(stats.total,611); assert.equal(stats.active,1); assert.equal(stats.byStatus.recorded,610);
  assert.equal(queryEventPage({view:'history',offset:600,limit:10}).events.length,10);
  assert.equal(queryEventPage({view:'active'}).events.length,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM event_records WHERE status='open'").get().n,611);
});
test('server search, source and time filters run before pagination',()=>{
  const id=addEventRecord({title:'wanted failure',source:'fixture',severity:'danger'}).id;
  db.prepare('UPDATE event_records SET created_at=? WHERE id=?').run('2026-11-17 12:00:00',id);
  for(let i=0;i<20;i++) addEventRecord({title:'new noise'});
  const page=queryEventPage({query:'wanted',source:'fixture',since:'2026-11-17T00:00:00Z',until:'2026-11-18T00:00:00Z',limit:1});
  assert.equal(page.total,1);assert.equal(page.events[0].id,id);assert.equal(page.hasMore,false);
});
test('legacy acknowledgment persists without claiming recovery, manual resolution has evidence',()=>{
  const legacy=addAlertEvent({key:'fixture',title:'failure',priority:'warning'});const id=`legacy-alert-${legacy.id}`;
  updateEvent(id,{status:'acknowledged'});assert.equal(queryEvents()[0].status,'acknowledged');assert.equal(queryEvents()[0].resolvedAt,null);
  updateEvent(id,{status:'resolved'});assert.equal(queryEvents()[0].status,'resolved');assert.ok(queryEvents()[0].resolvedAt);
  assert.equal(db.prepare('SELECT count(*) AS n FROM event_disposition_history').get().n,2);
  assert.throws(()=>updateEvent(id,{status:'success'}));
});
test('archival retains original records, excludes unresolved incidents and remains searchable',()=>{
  const settled=addEventRecord({title:'settled',status:'resolved'});addEventRecord({title:'unresolved',severity:'danger'});
  db.exec("UPDATE event_records SET created_at='2020-01-01 00:00:00'");
  assert.equal(pruneEvents(30,'fixture-operator').changes,1);
  assert.equal(db.prepare("SELECT actor FROM event_disposition_history WHERE action='archived'").get().actor,'fixture-operator');
  assert.equal(queryEvents({view:'active'}).length,1);
  assert.equal(queryEvents({view:'archived'})[0].id,settled.id);assert.equal(db.prepare('SELECT count(*) AS n FROM event_records').get().n,2);
  assert.equal(pruneEvents(30).changes,0);
});
test('recovery requires matching node and stable identity and does not manufacture legacy recovery times',()=>{
  const base={eventType:'service_state',severity:'warning',assetId:'service:1',payload:{hostId:'host-a'}};
  const observed=addEventRecord({...base,title:'failed'});addEventRecord({...base,title:'other node',payload:{hostId:'host-b'}});addEventRecord({...base,title:'old missing host',payload:{}});
  resolveObservedServiceEvents({hostId:'host-a',serviceId:'service:1',evidence:{status:'running',sampledAt:123}});
  assert.equal(queryEvents({view:'active'}).length,2);
  const recovered=queryEvents({status:'resolved'})[0];assert.equal(recovered.id,observed.id);assert.equal(recovered.resolution,'observed_recovery');assert.ok(recovered.resolvedAt);
  const count=db.prepare('SELECT count(*) AS n FROM event_disposition_history').get().n;
  resolveObservedServiceEvents({hostId:'host-a',serviceId:'service:1',evidence:{status:'running'}});
  assert.equal(db.prepare('SELECT count(*) AS n FROM event_disposition_history').get().n,count);
});

test('correlation filtering is exact and search tolerates missing asset names', () => {
  addEventRecord({title:'database failure',payload:{correlationKey:'host:service'}});
  addEventRecord({title:'other',payload:{correlationKey:'host:service-2'}});
  assert.equal(db.prepare('SELECT asset_name FROM event_records LIMIT 1').get().asset_name,'');
  assert.equal(queryEventPage({query:'database',correlation:'host:service'}).total,1);
});
test('legacy retention archives settled records and preserves active evidence', () => {
  const old=addAlertEvent({key:'old',title:'old'});
  updateEvent(`legacy-alert-${old.id}`,{status:'resolved'});
  addAlertEvent({key:'active',title:'active'});
  addEventRecord({title:'settled',status:'closed'});
  addEventRecord({title:'active',status:'open'});
  db.exec("UPDATE alert_events SET created_at='2020-01-01'; UPDATE event_records SET created_at='2020-01-01'");
  assert.equal(pruneAlertEvents(30).changes,1);
  assert.equal(pruneEventRecords(30).changes,1);
  assert.equal(queryEventPage({view:'archived'}).total,2);
  assert.equal(queryEventPage({view:'active'}).total,2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM alert_events').get().n,2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM event_records').get().n,2);
});
test('audit persistence failure rolls back the event mutation atomically', () => {
  const event=addEventRecord({title:'unresolved'});
  db.exec("CREATE TRIGGER reject_disposition BEFORE INSERT ON event_disposition_history BEGIN SELECT RAISE(ABORT,'fixture audit unavailable'); END");
  try {
    assert.throws(()=>updateEvent(event.id,{status:'resolved'},'fixture-admin'),/fixture audit unavailable/);
    assert.equal(queryEventPage({view:'active'}).total,1);
    assert.equal(db.prepare('SELECT status FROM event_records WHERE id=?').get(event.id).status,'open');
    assert.equal(db.prepare('SELECT count(*) AS n FROM event_dispositions').get().n,0);
  } finally { db.exec('DROP TRIGGER reject_disposition'); }
});

test('historical SRE incidents use authoritative verified recovery only with exact target identity',()=>{
  const { ticket } = createOpsTicket({ title:'Fixture incident', hostId:'local', projectId:'project' }, 'fixture');
  db.prepare(`INSERT INTO ops_incidents(id,correlation_key,host_id,project_id,resource_id,project_name,title,identity_json,latest_json,opened_at,observed_at,updated_at,status,resolved_at)
    VALUES(?,'correlation','local','project','container','fixture','fault','{}','{}','2026-11-17','2026-11-18','2026-11-18','resolved','2026-11-18T12:00:00Z')`).run(ticket.id);
  const payload={incidentId:ticket.id,hostId:'local',projectId:'project',resourceId:'container'};
  const old=addEventRecord({eventType:'incident',source:'sre',title:'November 17 incident',severity:'danger',payload});
  addEventRecord({eventType:'incident',source:'sre',title:'different target',severity:'danger',payload:{...payload,resourceId:'other'}});
  addEventRecord({eventType:'incident',source:'external',title:'untrusted source',severity:'danger',payload});
  updateEvent(old.id,{status:'acknowledged'},'fixture');
  const recovered=queryEventPage({view:'history'}).events;
  assert.equal(recovered.length,1);assert.equal(recovered[0].id,old.id);assert.equal(recovered[0].resolvedAt,'2026-11-18T12:00:00Z');assert.equal(recovered[0].resolution,'verified_incident_recovery');
  assert.equal(queryEventPage({view:'active'}).total,2);
  assert.equal(db.prepare('SELECT status FROM event_records WHERE id=?').get(old.id).status,'acknowledged');
  updateEvent(old.id,{status:'closed'},'fixture');
  const closed=queryEventPage({status:'closed'}).events[0];
  assert.equal(closed.resolvedAt,null);assert.equal(closed.resolution,'manual');
  updateEvent(old.id,{status:'open'},'fixture');
  const reopened=queryEventPage({view:'active'}).events.find(event=>event.id===old.id);
  assert.equal(reopened.status,'open');assert.equal(reopened.resolvedAt,null);
});

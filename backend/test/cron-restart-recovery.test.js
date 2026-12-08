import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { mkdtemp,writeFile,readFile,rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';import os from 'node:os';
const repo=fileURLToPath(new URL('../../', import.meta.url));
for(const scenario of ['process_exit','completion_write_failure', 'recovery_write_failure']) test(`中断恢复不重放未知任务: ${scenario}`, async () => {
 const root=await mkdtemp(path.join(os.tmpdir(),'co-cron-cases-')),child=path.join(root,'child.mjs'),effects=path.join(root,'effects.jsonl');
 const env={...process.env,DB_PATH:path.join(root,'fixture.db'),CRON_DATA_FILE:path.join(root,'cron.json'),SCENARIO:scenario};
 await writeFile(child,`
 import {appendFileSync} from 'node:fs';
 const {default:db}=await import(${JSON.stringify(repo+'/backend/src/lib/db.js')});
 const {getDockerForHost}=await import(${JSON.stringify(repo+'/backend/src/services/docker-hosts.js')});
 const cron=await import(${JSON.stringify(repo+'/backend/src/services/cron-scheduler.js')});
 const docker=getDockerForHost('local');docker.info=async()=>({ID:'isolated-cron-engine'});
 docker.pruneImages=async()=>{
  const state=JSON.parse(db.prepare('SELECT payload FROM cron_state WHERE id=1').get().payload);
  appendFileSync(${JSON.stringify(effects)},JSON.stringify({phase:process.argv[2],effect:'simulated-prune',startRecorded:!!state.jobs[0].pendingRun})+'\\n');
  if(process.argv[2]==='first'){
   if(['process_exit','recovery_write_failure'].includes(process.env.SCENARIO))process.exit(77);
   db.exec("CREATE TRIGGER completion_fault BEFORE UPDATE ON cron_state BEGIN SELECT RAISE(ABORT, 'isolated completion storage fault'); END");
  }
  return {SpaceReclaimed:0};
 };
 docker.modem.dial=(opts,done)=>done(null,{SpaceReclaimed:0});
 if(process.argv[2]==='first'){
  const job=await cron.createJob({name:'isolated interrupted cron',type:'prune-safe',cron:'* * * * *',enabled:true});
  const live=await cron.getJob(job.id);live.scheduleFromAt=Date.now()-120000;
  const state=JSON.parse(db.prepare('SELECT payload FROM cron_state WHERE id=1').get().payload);state.jobs[0].scheduleFromAt=live.scheduleFromAt;
  db.prepare('UPDATE cron_state SET payload=? WHERE id=1').run(JSON.stringify(state));
  try{const result=await cron.runJobNow(job.id);console.log(JSON.stringify({result}));}catch(error){console.log(JSON.stringify({error:error.message}));}
  db.exec('DROP TRIGGER IF EXISTS completion_fault');
 }else{
  if(process.env.SCENARIO==='recovery_write_failure') {
   db.exec("CREATE TRIGGER recovery_fault BEFORE UPDATE ON cron_state BEGIN SELECT RAISE(ABORT, 'isolated recovery storage fault'); END");
   let failed=false;
   try { await cron.listJobs(); } catch(error) { failed=/恢复状态保存失败/.test(error.message); }
   if(!failed) throw new Error('恢复写失败必须保留真实原因');
   await cron.tick();
   db.exec('DROP TRIGGER recovery_fault');
  }
  const before=await cron.listJobs();await cron.tick();await new Promise(resolve=>setTimeout(resolve,150));
  console.log(JSON.stringify({before,after:await cron.listJobs(),history:await cron.listHistory()}));
 }
 `);
 try{
  let firstExit=0;try{execFileSync(process.execPath,[child,'first'],{env,timeout:15000,stdio:'pipe'});}catch(e){firstExit=e.status;}
  const output=execFileSync(process.execPath,[child,'restart'],{env,encoding:'utf8',timeout:15000,stdio:'pipe'});
  const state=JSON.parse(output.trim().split('\n').at(-1)),calls=(await readFile(effects,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(firstExit, scenario==='completion_write_failure' ? 0 : 77);
  assert.equal(calls.length,1,'must not replay');
  assert.equal(calls[0].startRecorded,true);
  assert.equal(state.after[0].enabled,false);
  assert.equal(state.after[0].timezone,Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(state.after[0].graceMinutes,5);
  assert.equal(state.after[0].maxRuntimeMinutes,60);
  assert.ok(state.after[0].scheduleThroughAt>=state.after[0].pendingRun.startedAt);
  assert.equal(state.after[0].pendingRun?.status,'outcome_unknown');
  assert.equal(state.history[0].status,'outcome_unknown');
  assert.equal(state.history[0].target.engineId,'isolated-cron-engine');
 }finally{await rm(root,{recursive:true,force:true});}
});

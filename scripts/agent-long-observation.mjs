#!/usr/bin/env node
/** Durable overnight acceptance: isolated synthetic Agent load + optional public health observation.
 * Reports remain running/interrupted unless the entire requested wall-clock interval elapsed. */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { startHealthObservation, observationPassed } from './lib/health-observation.mjs';
import { captureSource, sameSource, createEvidenceDirectory } from './lib/quality-evidence.mjs';
const {values}=parseArgs({options:{hours:{type:'string',default:'24'},output:{type:'string'},health:{type:'string'}}});
const hours=Number(values.hours);
if(!Number.isInteger(hours)||hours<24||hours>72||!values.output)throw new Error('Require --hours=24..72 --output=/outside/report-directory [--health=http://host/health]');
const repo=path.resolve(import.meta.dirname,'..');
const source=captureSource(repo);
if(source.dirty)throw new Error('Long observation requires a clean, fixed checkout');
const output=createEvidenceDirectory(repo,values.output);
const revision=source.revision;
const startedAt=Date.now(), started=performance.now(), durationSeconds=hours*3600;
let ending=false, finalizing=false, observer;
const health={checks:0,completed:0,pending:0,failures:[],last:null};
const reportFile=path.join(output,'observation.json'),soakFile=path.join(output,'soak.json');
function report(status,extra={}) {if(observer)Object.assign(health,observer.state);const data={status,revision,source,startedAt,updatedAt:Date.now(),elapsedSeconds:Math.round((performance.now()-started)/1000),requiredSeconds:durationSeconds,health,...extra};const temp=reportFile+'.tmp';fs.writeFileSync(temp,JSON.stringify(data,null,2),{mode:0o600});fs.renameSync(temp,reportFile);}
const log=fs.openSync(path.join(output,'soak.log'),'wx',0o600);
try{report('running');}catch(error){fs.closeSync(log);throw error;}
const child=spawn(process.execPath,['scripts/agent-soak.mjs','--durable',`--duration-seconds=${durationSeconds}`,'--workers=4','--requests-per-minute=12','--sample-interval-ms=10000',`--report-file=${soakFile}`],{cwd:repo,stdio:['ignore',log,log]});
observer=startHealthObservation(values.health, {onUpdate(state){Object.assign(health,state);if(!ending&&!finalizing)report('running');},onError(){ending=true;child.kill('SIGTERM');}});
Object.assign(health,observer.state);
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{ending=true;try{report('interrupted',{reason:signal});}catch{console.error('中断状态保存失败，请保留现有观察证据');}finally{void observer.stop();child.kill(signal);}});
async function finish(code,signal,spawnError=false){
  if(finalizing)return;finalizing=true;
  const elapsed=(performance.now()-started)/1000;
  Object.assign(health,await observer.stop());
  fs.closeSync(log);let soak;try{soak=JSON.parse(fs.readFileSync(soakFile));}catch{soak=null;}
 let finalSource=null;try{finalSource=captureSource(repo);}catch{ /* Missing source evidence must fail closed. */ }
 const sourceUnchanged=sameSource(source,finalSource);
 const soakDurationValid=Number.isFinite(soak?.durationSeconds)&&soak.durationSeconds>=durationSeconds&&soak.configuredDurationSeconds===durationSeconds;
 const passed=sourceUnchanged&&soakDurationValid&&observationPassed({interrupted:ending||spawnError,exitCode:code,elapsedSeconds:elapsed,requiredSeconds:durationSeconds,soakStatus:soak?.status,health});
 report(ending?'interrupted':passed?'passed':'failed',{exitCode:code,signal,finalSource,sourceUnchanged,soakDurationValid,soakStatus:soak?.status||'missing',soakElapsedSeconds:Math.round(elapsed),soakReportedSeconds:soak?.durationSeconds??null,...(spawnError?{error:'无法启动隔离压力测试进程'}:{})});
  ending=true;process.exitCode=passed?0:1;
}
function finishSafely(code,signal,spawnError){void finish(code,signal,spawnError).catch(()=>{ending=true;process.exitCode=1;console.error('观察结果保存失败，请保留现有证据并检查输出目录');});}
child.once('error',()=>finishSafely(null,null,true));
child.once('exit',(code,signal)=>finishSafely(code,signal));

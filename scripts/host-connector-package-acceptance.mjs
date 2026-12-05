#!/usr/bin/env node
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { captureSource, sameSource, createEvidenceDirectory } from './lib/quality-evidence.mjs';
const { values } = parseArgs({ options: { output: { type: 'string' } } });
if (!values.output) throw Error('需要 --output=/outside/new-directory');
const run = promisify(execFile), repo = path.resolve(import.meta.dirname, '..');
const evidence = createEvidenceDirectory(repo, values.output);
const root = await mkdtemp(path.join(os.tmpdir(), 'composeops-connector-package-'));
const report = {status:'running',source:captureSource(repo),checks:{},startedAt:Date.now(),scope:'installer in temporary home with mocked systemctl; packaged server on isolated private Unix socket; real read-only host inventory'};
let server;
const request = (socketPath,pathname,options={})=>new Promise((resolve,reject)=>{
 const req=http.request({socketPath,path:pathname,method:options.method||'GET',headers:options.headers||{}},res=>{
  const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString())}));res.on('error',reject);
 });req.setTimeout(45000,()=>req.destroy(Error('timeout')));req.on('error',reject);req.end();
});
try {
 const bin=path.join(root,'bin'),fixtureHome=path.join(root,'home');await mkdir(bin);await mkdir(fixtureHome);
 const preload=path.join(root,'preload.mjs');
 await writeFile(preload,"import os from 'node:os'; os.homedir = () => process.env.COMPOSEOPS_ACCEPTANCE_HOME;\n");
 await writeFile(path.join(bin,'systemctl'),'#!/bin/sh\ncase "$*" in "--user daemon-reload"|"--user enable composeops-service-host.service"|"--user restart composeops-service-host.service") printf "%s\\n" "$*" >> "$COMPOSEOPS_ACCEPTANCE_SYSTEMCTL_LOG";; *) exit 99;; esac\n',{mode:0o700});
 await run(process.execPath,['--import',preload,'scripts/service-host/install.mjs'],{cwd:repo,timeout:15000,maxBuffer:65536,env:{...process.env,PATH:bin+':'+process.env.PATH,COMPOSEOPS_ACCEPTANCE_HOME:fixtureHome,COMPOSEOPS_ACCEPTANCE_SYSTEMCTL_LOG:path.join(root,'systemctl.log')}});
 const release=await realpath(path.join(fixtureHome,'.local/lib/composeops-service-host/current'));
 assert(release.startsWith(fixtureHome+path.sep));
 assert.equal(await readFile(path.join(release,'housekeeping.mjs'),'utf8'),await readFile(path.join(repo,'scripts/service-host/housekeeping.mjs'),'utf8'));
 report.checks.housekeepingPackagedByteIdentically=true;
 report.checks.systemdCallsIntercepted=(await readFile(path.join(root,'systemctl.log'),'utf8')).trim().split('\n').length===3;
 assert(report.checks.systemdCallsIntercepted);
 const {createHostServer}=await import(pathToFileURL(path.join(release,'server.mjs')));
 const socketPath=path.join(root,'host.sock');
 ({server}=await createHostServer({stateDir:path.join(root,'state'),allowedUnits:[],allowEnrollment:false,allowProcessStop:false,allowRegistration:false}));
 await new Promise(resolve=>server.listen(socketPath,resolve));
 const started=Date.now();
 const [first,second]=await Promise.all([request(socketPath,'/storage'),request(socketPath,'/storage')]);
 assert.equal(first.status,200);assert.equal(second.status,200);
 assert.equal(first.body.scannedAt,second.body.scannedAt);report.checks.concurrentReadsShareSnapshot=true;
 assert.equal(first.body.housekeeping.version,1);assert.equal(first.body.housekeeping.readOnly,true);
 assert.equal(first.body.housekeeping.deletedLoops.scope,'loop-backing-files-only');
 assert(first.body.housekeeping.commands.every(c=>c.execution==='manual'));
 report.checks.manualOnlyCommandContract=true;
 assert.equal((await request(socketPath,'/storage',{method:'POST'})).status,404);
 assert.equal((await request(socketPath,'/storage',{headers:{origin:'http://untrusted.invalid'}})).status,403);
 report.checks.noCleanupPostAndBrowserOriginRefused=true;
 const arbitrary=await request(socketPath,'/storage?root=/etc');
 assert(!arbitrary.body.directories.some(d=>d.path==='/etc'));report.checks.queryCannotSelectScanRoots=true;
 report.readonlyDurationMs=Date.now()-started;
 report.summary={snap:first.body.housekeeping.snap.status,apt:first.body.housekeeping.apt.status,deletedLoops:first.body.housekeeping.deletedLoops.rows.length};
 report.finalSource=captureSource(repo);report.sourceUnchanged=sameSource(report.source,report.finalSource);assert(report.sourceUnchanged);
 report.status='checks-passed';
} catch(error){report.status='failed';report.error=error.stack;process.exitCode=1;}
finally {
 try {if(server)await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});report.fixtureRemoved=true;if(report.status==='checks-passed')report.status='passed';}
 catch(error){report.status='failed';report.cleanupError=error.code||error.name;process.exitCode=1;}
 report.finishedAt=Date.now();await writeFile(path.join(evidence,'acceptance.json'),JSON.stringify(report,null,2),{mode:0o600});
}
console.log(JSON.stringify(report,null,2));

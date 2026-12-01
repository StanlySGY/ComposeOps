import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {collectDockerStoragePaths} from '../../scripts/service-host/docker-storage.mjs';
import {scanDirectory} from '../../scripts/service-host/storage.mjs';
test('isolated directories: exact Engine ownership, bounded scans and protected scope',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'host-storage-fixture-'));
 try{
  const data=path.join(root,'data'),link=path.join(root,'link');await mkdir(data);await writeFile(path.join(data,'db'),'fixture');await symlink(data,link);
  const id='a'.repeat(64),calls=[];
  const read=async endpoint=>{calls.push(endpoint);if(endpoint==='/info')return {ID:'engine-fixture',DockerRootDir:root};if(endpoint==='/containers/json?all=1')return [{Id:id,Mounts:[{Type:'bind',Source:data},{Type:'bind',Source:link},{Type:'bind',Source:'/'}]}];return {LogPath:path.join(data,'db'),HostConfig:{LogConfig:{Type:'json-file'}}};};
  const result=await collectDockerStoragePaths({read,scanDirectory,mounts:[],maxPaths:3});
  assert.equal(result.engineId,'engine-fixture');assert.equal(result.bindMounts[0].state,'ready');assert(result.bindMounts[0].bytes>0);
  assert.deepEqual(result.bindMounts[0].containerIds,[id]);assert.equal(result.bindMounts[1].state,'unsupported');assert.equal(result.bindMounts[2].state,'unsupported');assert.equal(result.complete,false);
  assert.equal(result.logs[0].state,'ready');assert.equal(result.logs[0].scope,'current-log-file-only');assert.equal(result.logs[0].protected,true);assert(calls.every(p=>p.startsWith('/')));
 }finally{await rm(root,{recursive:true,force:true});}
});
test('unavailable Engine and omitted scan coverage remain explicit',async()=>{
 const failed=await collectDockerStoragePaths({read:async()=>{throw Error('private upstream secret');},scanDirectory,mounts:[]});assert.equal(failed.status,'failed');assert(!JSON.stringify(failed).includes('private upstream'));
 const result=await collectDockerStoragePaths({read:async p=>p==='/info'?{ID:'fixture'}:[{Id:'a'.repeat(64),Mounts:[{Type:'bind',Source:'/tmp/fixture'}]}],scanDirectory,mounts:[],maxPaths:0,maxLogs:0});
 assert.equal(result.bindMounts[0].state,'unknown');assert.equal(result.bindMounts[0].bytes,null);assert.equal(result.complete,false);
});

import http from 'node:http';
import path from 'node:path';
import { lstat, realpath } from 'node:fs/promises';

// Fixed local Engine reads only. Neither paths nor socket come from a browser.
function engineRead(endpoint) {
  return new Promise((resolve,reject)=>{
    const req=http.get({socketPath:'/var/run/docker.sock',path:endpoint},res=>{
      const chunks=[];let bytes=0;
      res.on('data',chunk=>{bytes+=chunk.length;if(bytes>8*1024*1024)req.destroy(new Error('inventory_limit'));else chunks.push(chunk);});
      res.on('end',()=>{try{if(res.statusCode!==200)throw new Error('engine_unavailable');resolve(JSON.parse(Buffer.concat(chunks).toString()));}catch(error){reject(error);}});
      res.on('error',reject);
    });
    const deadline=setTimeout(()=>req.destroy(new Error('engine_timeout')),2000);
    req.on('close',()=>clearTimeout(deadline));req.on('error',reject);
  });
}
export async function collectDockerStoragePaths({scanDirectory,mounts,read=engineRead,maxPaths=12,maxLogs=12}) {
  const started=Date.now();
  let engine,containers;
  try {[engine,containers]=await Promise.all([read('/info'),read('/containers/json?all=1')]);}
  catch {return {status:'failed',source:'host-docker-engine',reason:'engine_unavailable',bindMounts:[],logs:[],complete:false};}
  if(!Array.isArray(containers)||typeof engine?.ID!=='string')return {status:'failed',reason:'invalid_inventory',bindMounts:[],logs:[],complete:false};
  const blockedRoots=new Set(['/','/home','/root','/usr','/etc','/proc','/sys','/dev','/run','/var/run','/var/lib/docker']);
  const binds=new Map();
  for(const container of containers)for(const mount of container.Mounts||[]) {
    if(mount.Type!=='bind'||!path.isAbsolute(mount.Source||''))continue;
    const key=path.normalize(mount.Source);
    if(!binds.has(key))binds.set(key,{path:key,bytes:null,state:'unknown',protected:true,containerIds:[]});
    binds.get(key).containerIds.push(container.Id);
  }
  const remote=p=>mounts.some(m=>/^(?:nfs|cifs|smb|fuse|ceph|gluster)/.test(m.fsType) && (p===m.mountpoint||p.startsWith(m.mountpoint+'/')));
  const bindMounts=[...binds.values()];
  for(const [index,row] of bindMounts.entries()) {
    if(index>=maxPaths||Date.now()-started>5000){row.reason='scan_limit';continue;}
    if(blockedRoots.has(row.path)||remote(row.path)||/^\/(?:proc|sys|dev|run)(?:\/|$)/.test(row.path)){row.state='unsupported';row.reason='protected_scope';continue;}
    try{
      if(await realpath(row.path)!==row.path){row.state='unsupported';row.reason='symlink_root';continue;}
      const stat=await lstat(row.path);
      if(stat.isDirectory()) {const scan=await scanDirectory(row.path,{maxEntries:2000,maxMs:400,maxDepth:4});Object.assign(row,scan,{state:scan.truncated?'partial':'ready'});}
      else if(stat.isFile())Object.assign(row,{bytes:Number(stat.blocks)*512,state:'ready',complete:true});
      else {row.state='unsupported';row.reason='not_regular';}
    }catch{row.state='failed';row.reason='unreadable';}
    row.collectedAt=Date.now();
  }
  const logs=[];
  for(const container of containers.slice(0,maxLogs)) {
    const row={containerId:container.Id,bytes:null,state:'unknown',protected:true};logs.push(row);
    if(Date.now()-started>6500){row.reason='scan_limit';continue;}
    if(!/^[a-f0-9]{64}$/.test(container.Id||'')){row.reason='invalid_identity';continue;}
    try {
      const info=await read('/containers/'+container.Id+'/json');row.driver=info.HostConfig?.LogConfig?.Type || 'unknown';
      if(!info.LogPath||!engine.DockerRootDir||!info.LogPath.startsWith(engine.DockerRootDir+'/')){row.state='unsupported';continue;}
      const stat=await lstat(info.LogPath);
      if(!stat.isFile()||stat.isSymbolicLink()) {row.state='unsupported';continue;}
      row.bytes=Number(stat.blocks)*512;row.state='ready';row.scope='current-log-file-only';row.collectedAt=Date.now();
    }catch{row.state='failed';row.reason='unreadable';}
  }
  return {status:'ready',source:'host-docker-engine',engineId:engine.ID,dockerRoot:engine.DockerRootDir,bindMounts,logs,containerCount:containers.length,limits:{maxPaths,maxLogs,maxMs:6500},durationMs:Date.now()-started,collectedAt:Date.now(),complete:bindMounts.every(r=>r.state==='ready')&&logs.length===containers.length&&logs.every(r=>r.state==='ready')};
}

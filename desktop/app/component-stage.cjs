'use strict';
// Use the real filesystem for archive bytes. Electron's fs presents .asar as a directory.
const fs=process.versions.electron?require('original-fs'):require('node:fs');
const path=require('node:path'),crypto=require('node:crypto'),{promisify}=require('node:util');
const gunzip=promisify(require('node:zlib').gunzip);
const {sha,partition,filename,indexName,readIndex}=require('./component-format.cjs');
const {isMiddlePlatformModelsEdition}=require('./platform-edition.cjs');
const f=fs.promises;
async function get(url,limit,fetcher,progress,signal){
 const res=await fetcher(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(limit>65536?300000:12000)]),redirect:'follow'});
 if(res.status!==200||Number(res.headers.get('content-length'))>limit){await res.body?.cancel();throw Error('COMPONENT_HTTP');}
 const chunks=[];let size=0;
 for await(const chunk of res.body){
  size+=chunk.length;if(size>limit)throw Error('COMPONENT_TOO_LARGE');
  chunks.push(chunk);progress?.(chunk.length);
 }
 return Buffer.concat(chunks);
}
async function verifyFile(file,row){
 const stat=await f.lstat(file);
 if(!stat.isFile()||stat.size!==row.size)throw Error('COMPONENT_SIZE');
 const hash=crypto.createHash('sha256');
 if(row.size<1024*1024)hash.update(await f.readFile(file));
 else for await(const chunk of fs.createReadStream(file,{highWaterMark:1024*1024}))hash.update(chunk);
 if(hash.digest('hex')!==row.sha256)throw Error('COMPONENT_CONTENT');
}
async function visit(rows,fn,signal){
 let i=0;
 const settled=await Promise.allSettled(Array.from({length:6},async()=>{
  while(i<rows.length){signal.throwIfAborted();await fn(rows[i++]);}
 }));
 const failed=settled.find(r=>r.status==='rejected');if(failed)throw failed.reason;
}
// Use only immutable installed directories as junction targets, never older slots.
// Leaf files are copied so a per-user update cannot mutate a shared installation.
function mountPath(file){
 if(file.startsWith('node_modules/@naumi/dsh-enterprise/third-party/'))return 'node_modules/@naumi/dsh-enterprise/third-party';
 if(file.startsWith('node_modules/@naumi/'))return null;
 const parts=file.split('/');
 const count=parts[0]!=='node_modules'?1:parts[1]==='@deepseek-ai'?3:2;
 return parts.length>count?parts.slice(0,count).join('/'):null;
}
async function stage({base,cache,installed,active=installed,version,electron,installerSHA512,fetcher=fetch,progress=()=>{},log=()=>{},signal=new AbortController().signal}){
 const start=Date.now(),url=base.replace(/\/$/,'')+'/';
 const signed=await get(url+indexName,65536,fetcher,null,signal);
 const {parts,manifest}=readIndex(signed,{version,electron,installerSHA512});
 const meta=JSON.parse(manifest),source=path.join(installed,'backend');
 if(meta.version!==version||meta.pluginLayout!=='packages-v1'||meta.inventorySHA256!==parts.inventory.content||
    !isMiddlePlatformModelsEdition(meta,source))throw Error('COMPONENT_EDITION');
 const baseline=await f.readFile(path.join(source,'runtime-files.json'));
 const existing=JSON.parse(await f.readFile(path.join(source,'runtime-manifest.json')));
 if(sha(baseline)!==existing.inventorySHA256||existing.pluginLayout!=='packages-v1')throw Error('COMPONENT_BASE');
 const local=partition(JSON.parse(baseline)),reuse=new Set();
 for(const [name,rows] of local)if(sha(JSON.stringify(rows))===parts[name]?.content)reuse.add(name);
 // Reuse a previous component even after several updates since the last NSIS install.
 // Copy changed layers out of the active slot, so pruning an older slot is safe.
 const fromActive=new Set();
 if(active!==installed){
  const activeRows=partition(JSON.parse(await f.readFile(path.join(active,'backend/runtime-files.json'))));
  for(const [name,rows] of activeRows)if(!reuse.has(name)&&sha(JSON.stringify(rows))===parts[name]?.content)fromActive.add(name);
 }
 const total=Object.entries(parts).reduce((n,[key,p])=>n+(reuse.has(key)||fromActive.has(key)?0:p.bytes),0);
 // Realpath-based Node resolution must not cross a changed dependency boundary.
 const linkFor=(name,file)=>reuse.has(name)&&(!['libraries','harness'].includes(name)||
   (reuse.has('libraries')&&reuse.has('harness')&&reuse.has('office')))?mountPath(file):null;
 const id=crypto.randomUUID(),root=path.join(cache,id),target=path.join(root,'backend');
 await f.mkdir(cache,{recursive:true});await f.mkdir(root);
 let transferred=0,downloadMs=0,unpackMs=0,last=0,requestStart=start;
 const report=bytes=>{
  transferred+=bytes;const now=Date.now();
  if(now-last<200&&transferred!==total)return;
  last=now;progress({transferred,total,percent:100*transferred/total,bytesPerSecond:Math.round(transferred*1000/Math.max(1,downloadMs+now-requestStart))});
 };
 async function part(name,limit){
  const desc=parts[name],t=requestStart=Date.now(),bytes=await get(url+filename(name),desc.bytes,fetcher,report,signal);
  downloadMs+=Date.now()-t;
  if(bytes.length!==desc.bytes||sha(bytes)!==desc.sha256)throw Error('COMPONENT_CORRUPT');
  const unpack=Date.now(),data=await gunzip(bytes,{maxOutputLength:Math.max(1,limit)});
  unpackMs+=Date.now()-unpack;return data;
 }
 try{
  await f.mkdir(target);
  const inv=await part('inventory',16*1024*1024);
  if(sha(inv)!==meta.inventorySHA256)throw Error('COMPONENT_INVENTORY');
  const groups=partition(JSON.parse(inv));
  if(groups.size+2!==Object.keys(parts).length)throw Error('COMPONENT_COUNT');
  const needed=[...groups].reduce((n,[name,rows])=>n+rows.reduce((m,row)=>m+(linkFor(name,row.path)?0:row.size),0),0);
  const disk=await f.statfs(root);
  if(disk.bavail*disk.bsize<needed+96*1024*1024)throw Error('COMPONENT_SPACE');
  const client=await part('client',64*1024*1024);
  if(sha(client)!==parts.client.content)throw Error('COMPONENT_CLIENT');
  await f.writeFile(path.join(root,'app.asar'),client,{flag:'wx'});
  await f.writeFile(path.join(target,'runtime-files.json'),inv);
  await f.writeFile(path.join(target,'runtime-manifest.json'),manifest);
  const mounts=new Set();
  for(const [name,rows]of groups){
   if(sha(JSON.stringify(rows))!==parts[name]?.content)throw Error('COMPONENT_SET');
   if(reuse.has(name)||fromActive.has(name)){
    const parent=fromActive.has(name)?path.join(active,'backend'):source;
    await visit(rows,async row=>{
     const from=path.join(parent,row.path),mount=linkFor(name,row.path);
     if(mount){mounts.add(mount);await verifyFile(from,row);}
     else{
      const to=path.join(target,row.path);await f.mkdir(path.dirname(to),{recursive:true});
      await f.copyFile(from,to,fs.constants.COPYFILE_EXCL);await verifyFile(to,row);
     }
    },signal);
   }else{
    const length=rows.reduce((n,r)=>n+r.size,0);
    const data=await part(name,length);
    if(data.length!==length)throw Error('COMPONENT_LENGTH');
    let offset=0;
    await visit(rows,async row=>{
     const dest=path.join(target,row.path),bytes=data.subarray(offset,offset+row.size);offset+=row.size;
     if(sha(bytes)!==row.sha256)throw Error('COMPONENT_FILE');
     await f.mkdir(path.dirname(dest),{recursive:true});await f.writeFile(dest,bytes,{flag:'wx'});
    },signal);
   }
  }
  await visit([...mounts],async rel=>{
   const dest=path.join(target,rel),from=path.join(source,rel);
   if((await f.realpath(from)).toLowerCase()!==from.toLowerCase())throw Error('COMPONENT_REDIRECT');
   await f.mkdir(path.dirname(dest),{recursive:true});await f.symlink(from,dest,'junction');
  },signal);
  signal.throwIfAborted();
  await f.writeFile(path.join(root,indexName),signed);
  log('staged',{version,transferred,total,downloadMs,unpackMs,elapsedMs:Date.now()-start,reused:[...reuse,...fromActive],mounts:mounts.size});
  return {id,version,installerSHA512};
 }catch(error){
  await f.rm(root,{recursive:true,force:true}).catch(()=>{});throw error;
 }
}
async function verifyPrepared(cache,slot,signal){
 const backend=path.join(cache,slot.id,'backend');
 const rows=JSON.parse(await f.readFile(path.join(backend,'runtime-files.json')));
 partition(rows);
 await visit(rows,row=>verifyFile(path.join(backend,row.path),row),signal);
}
module.exports={stage,mountPath,verifyPrepared};

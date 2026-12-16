'use strict';
const {newer}=require('./component-format.cjs');
async function measure(base,file,fetcher,timeout){
 const start=performance.now(),size=128*1024;
 try{
  const response=await fetcher(base+'/'+file,{headers:{Range:'bytes=0-'+(size-1)},signal:AbortSignal.timeout(timeout)});
  if(!response.ok||!response.body)return 0;
  let bytes=0;
  for await(const chunk of response.body){
   bytes+=chunk.length;
   if(bytes>=size)return Math.round(size*1000/Math.max(1,performance.now()-start));
  }
 }catch{}
 return 0;
}
async function resolveRoutes({list,current,fetcher,timeout,preferred=0,log=()=>{}}){
 const start=Date.now();
 const results=await Promise.all(list.map(async(base,index)=>{
  try{
   const r=await fetcher(base+'/latest.yml',{redirect:'follow',signal:AbortSignal.timeout(timeout)});
   if(!r.ok)return;
   const body=await r.text(),version=body.match(/^version:\s*(\d+\.\d+\.\d+)$/m)?.[1],hash=body.match(/^sha512:\s*(\S+)/m)?.[1];
   if(!version||!hash)return;
   const path=body.match(/^path:\s*(\S+)$/m)?.[1];
   return {index,base,body,version,hash,path,speed:0};
  }catch{}
 }));
 const valid=results.filter(Boolean);
 if(!valid.length)return null;
 // Prefer origin on ties with inconsistent bytes; do not race different releases.
 const latest=valid.reduce((a,b)=>newer(a.version,b.version)?a:b);
 const peers=valid.filter(r=>r.version===latest.version&&r.hash===latest.hash);
 if(peers.length>1&&newer(latest.version,current)&&latest.path==='Naumi-Setup-'+latest.version+'-x64.exe'){
  await Promise.all(peers.map(async r=>{r.speed=await measure(r.base,latest.path,fetcher,Math.min(3500,timeout));}));
 }
 peers.sort((a,b)=>b.speed-a.speed||Number(b.index===preferred)-Number(a.index===preferred));
 log('routes',{elapsedMs:Date.now()-start,selected:peers[0].index,bytesPerSecond:results.map(r=>r?.speed??null)});
 return peers;
}
module.exports={resolveRoutes};

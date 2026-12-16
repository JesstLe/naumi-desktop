'use strict';
// Desktop auto-update client. The default feed is a generic provider over the
// repository's GitHub Releases "latest" assets. Race equivalent releases only. NAUMI_UPDATE_URL replaces the list with
// one https static feed; loopback http is allowed for local staging.
const GITHUB_LATEST='https://github.com/JesstLe/naumi-desktop/releases/latest/download';
const DEFAULT_FEED_BASES=['https://gh.ddlc.top/'+GITHUB_LATEST,GITHUB_LATEST];
function feedOverride(){
 const url=process.env.NAUMI_UPDATE_URL;
 if(!url)return null;
 try{
  const target=new URL(url);
  if(target.username||target.password)return {error:'UPDATE_FEED_CREDENTIALS_FORBIDDEN'};
  const loopback=['localhost','127.0.0.1','[::1]'].includes(target.hostname.toLowerCase());
  if(target.protocol==='https:'||(target.protocol==='http:'&&(loopback||process.env.NAUMI_UPDATE_ALLOW_INSECURE_HTTP==='1')))return {url};
  return {error:'UPDATE_FEED_INSECURE'};
 }catch{return {error:'UPDATE_FEED_INVALID'};}
}
function normalizeNotes(notes){
 const raw=typeof notes==='string'?notes:notes&&typeof notes==='object'&&typeof notes.note==='string'?notes.note:'';
 return raw.replace(/\r/g,'').replace(/<br\s*\/?>/gi,'\n').replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi,'\n').replace(/<[^>]*>/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(0,4000);
}
function isForcedManifest(body){
 if(typeof body!=='string')return false;
 return /^naumiForceUpdate:\s*true\s*$/mi.test(body)||/\[强制更新\]/.test(body);
}
function isForcedNotes(notes){
 return typeof notes==='string'&&/\[强制更新\]/.test(notes);
}
function createDesktopUpdates({app,updater,components,canUseComponents=()=>false,notify,canInstall=()=>({ok:true}),prepareInstall=async()=>{},broadcast=()=>{},log=()=>{},startupDelayMs=5000,intervalMs=2*60*60*1000,forceRetryMs=15000,fetcher=fetch,feedTimeoutMs=8000}){
 if(!app||typeof app.getVersion!=='function'||!updater||typeof notify!=='function')throw Error('UPDATE_MODULE_INVALID');
 const state={enabled:false,status:'disabled',currentVersion:app.getVersion(),version:null,notes:'',forced:false,progress:null,error:null,lastChecked:null,installPhase:null};
 const listeners=new Set();let started=false,timer=null,interval=null,retryTimer=null,forceTimer=null,feedBase=null,appliedFeedBase=null,candidateIndex=0,manifestForced=false;
 const candidates=()=>{const override=feedOverride();return override?.url?[override.url]:DEFAULT_FEED_BASES;};
 const timing=(phase,fields)=>components?.log(phase,fields);
 let candidate=null,controller=null,downloadStart=0,routes=[],failedRoute=null;
 async function resolveFeedBase(){
  const peers=await require('./update-routes.cjs').resolveRoutes({list:candidates(),current:state.currentVersion,fetcher,timeout:feedTimeoutMs,preferred:candidateIndex,log:timing});
  if(!peers)return null;
  if(peers.length>1&&peers[0].index===failedRoute)peers.reverse();
  failedRoute=null;routes=peers;
  const selected=peers[0];
  candidateIndex=selected.index;feedBase=selected.base;manifestForced=isForcedManifest(selected.body);
  return feedBase;
 }
 async function download(info){
  const control=controller=new AbortController();
  if(components&&!components.trial&&components.failed!==info.version&&canUseComponents()){
   const saved=components.prepared(info.version,info.sha512);
   if(saved){
    try{
     await require('./component-stage.cjs').verifyPrepared(components.cache,saved,control.signal);
     if(!started||control.signal.aborted)return;
     candidate=saved;timing('cached',{elapsedMs:Date.now()-downloadStart});
     publish({status:'ready',error:null});void announce();return;
    }catch{if(!started||control.signal.aborted)return;}
   }
   for(const route of routes){
    if(route.version!==info.version||route.hash!==info.sha512)continue;
    try{
     const slot=await require('./component-stage.cjs').stage({
      base:route.base,cache:components.cache,installed:components.installed,active:components.active,electron:components.electron,
      version:info.version,installerSHA512:info.sha512,fetcher,signal:control.signal,log:timing,
      progress:progress=>{if(started&&!control.signal.aborted)publish({progress});}
     });
     if(!started||control.signal.aborted)return;
     components.remember(slot);candidate=slot;publish({status:'ready',error:null});void announce();return;
    }catch(error){
     if(!started||control.signal.aborted)return;
     timing('component-fallback',{route:route.index,error:/^COMPONENT_[A-Z_]+$/.test(error.message)?error.message:'UNAVAILABLE'});
    }
   }
  }
  publish({progress:null});
  await updater.downloadUpdate();
 }
 const snapshot=()=>({enabled:state.enabled,status:state.status,currentVersion:state.currentVersion,version:state.version,notes:state.notes,forced:state.forced,progress:state.progress?{...state.progress}:null,error:state.error,lastChecked:state.lastChecked,installPhase:state.installPhase});
 const publish=patch=>{Object.assign(state,patch);const value=snapshot();for(const listener of listeners)try{listener(value)}catch{}broadcast(value);return value;};
 function scheduleForcedRetry(){
  if(!started||!state.forced||state.status!=='ready'||forceTimer||forceRetryMs<=0)return;
  forceTimer=setTimeout(()=>{forceTimer=null;if(started&&state.forced&&state.status==='ready')void install().then(res=>{if(!res?.ok)scheduleForcedRetry();});},forceRetryMs);
  if(forceTimer.unref)forceTimer.unref();
 }
 async function announce(){
  const value=snapshot();let choice;
  try{choice=await notify(value);}catch(error){log('notify failed',error);if(value.forced)scheduleForcedRetry();return;}
  if(choice!==0&&!value.forced)return;
  const res=await install();
  if(!res?.ok&&value.forced)scheduleForcedRetry();
 }
 let installing=false,installGate=null,installError=null,releaseFlight=null;
 function releaseInstallGate(){
  if(!installGate)return releaseFlight;
  const gate=installGate;installGate=null;
  releaseFlight=Promise.resolve().then(()=>gate.release?.()).catch(error=>log('install resume failed',error));
  return releaseFlight;
 }
 async function install(){
  if(state.status!=='ready')return {ok:false,error:'UPDATE_NOT_READY'};
  if(installing)return {ok:false,error:'UPDATE_INSTALL_BUSY'};
  installing=true;let gate,handedOff=false;
  try{
   gate=await canInstall();
   if(!gate?.ok){log('install deferred',gate);const error=gate?.reason==='INSTALL_ACTIVITY_UNKNOWN'?'UPDATE_ACTIVITY_UNKNOWN':'UPDATE_INSTALL_BUSY';publish({error,installPhase:null});if(state.forced)scheduleForcedRetry();return {ok:false,error};}
   installGate=gate;installError=null;
   if(candidate&&(!canUseComponents()||gate.mode!=='owned'))throw Error('COMPONENT_MODE_CHANGED');
   const begin=Date.now();publish({error:null,installPhase:'preparing'});await prepareInstall();publish({installPhase:'restarting'});timing('prepared',{elapsedMs:Date.now()-begin});
   if(candidate){
    components.activate(candidate);
    try{app.relaunch();app.quit();}catch(error){components.cancel();throw error;}
   }else updater.quitAndInstall(false,true);
   if(installError)throw installError;
   if(forceTimer){clearTimeout(forceTimer);forceTimer=null;}
   handedOff=true;return {ok:true};
  }catch(error){log('install failed',error);await releaseInstallGate();publish({error:'UPDATE_INSTALL_FAILED',installPhase:null});if(state.forced)scheduleForcedRetry();return {ok:false,error:'UPDATE_INSTALL_FAILED'};}
  finally{if(!handedOff)installing=false;}
 }
 function start(){
  if(started)return {ok:true};
  const override=feedOverride();if(override?.error)return {ok:false,error:override.error};
  started=true;updater.autoDownload=false;updater.autoInstallOnAppQuit=false;
  updater.on('checking-for-update',()=>publish({status:'checking',error:null}));
  updater.on('update-available',info=>{
   const notes=normalizeNotes(info?.releaseNotes);
   const forced=Boolean(manifestForced||info?.naumiForceUpdate===true||isForcedNotes(notes));
   publish({status:'downloading',version:typeof info?.version==='string'?info.version:null,notes,forced,progress:null,error:null});
   candidate=null;downloadStart=Date.now();download(info).catch(error=>{if(!started)return;log('download failed',error);publish({status:'idle',error:'UPDATE_DOWNLOAD_FAILED'});});
  });
  updater.on('update-not-available',()=>{manifestForced=false;publish({status:'idle',version:null,notes:'',forced:false,progress:null,error:null,lastChecked:Date.now()});});
  updater.on('download-progress',progress=>publish({progress:{percent:Math.max(0,Math.min(100,Number(progress?.percent)||0)),transferred:Number(progress?.transferred)||0,total:Number(progress?.total)||0,bytesPerSecond:Number(progress?.bytesPerSecond)||0}}));
  updater.on('update-downloaded',()=>{timing('full-download',{elapsedMs:Date.now()-downloadStart});publish({status:'ready',error:null});void announce();});
  updater.on('error',error=>{
   log('updater error',error);
   if(installing&&state.status==='ready'){installError=error;installing=false;void releaseInstallGate();publish({error:'UPDATE_INSTALL_FAILED',installPhase:null});if(state.forced)scheduleForcedRetry();return;}
   const wasDownloading=state.status==='downloading';
   publish({status:state.status==='ready'?'ready':'idle',error:wasDownloading?'UPDATE_DOWNLOAD_FAILED':'UPDATE_CHECK_FAILED'});
   if(!feedOverride()&&!retryTimer){failedRoute=candidateIndex;candidateIndex=(candidateIndex+1)%candidates().length;feedBase=null;retryTimer=setTimeout(()=>{retryTimer=null;feedBase=null;void check();},10000);if(retryTimer.unref)retryTimer.unref();}
  });
  publish({enabled:true,status:'idle',error:null});
  timer=setTimeout(()=>{timer=null;void check();},startupDelayMs);if(timer.unref)timer.unref();
  if(intervalMs>0){interval=setInterval(()=>void check(),intervalMs);if(interval.unref)interval.unref();}
  return {ok:true};
 }
 async function check(){
  if(!started){const result=start();if(!result.ok)return result;}
  if(state.status==='checking'||state.status==='downloading'||state.status==='ready')return {ok:true,status:state.status};
  publish({status:'checking',error:null});
  {
   const base=await resolveFeedBase();
   if(!started)return {ok:false,error:'UPDATE_STOPPED'};
   if(!base){publish({status:'idle',error:'UPDATE_FEED_UNREACHABLE'});return {ok:false,error:'UPDATE_FEED_UNREACHABLE'};}
   if(base!==appliedFeedBase){updater.setFeedURL({provider:'generic',url:base});appliedFeedBase=base;}
  }
  try{await updater.checkForUpdates();return {ok:true,status:state.status};}
  catch(error){log('check failed',error);feedBase=null;const value=publish({status:'idle',error:'UPDATE_CHECK_FAILED'});return {ok:false,error:value.error};}
 }
 function stop(){
  controller?.abort();candidate=null;
  if(timer)clearTimeout(timer);if(interval)clearInterval(interval);if(retryTimer)clearTimeout(retryTimer);if(forceTimer)clearTimeout(forceTimer);timer=interval=retryTimer=forceTimer=null;started=false;feedBase=appliedFeedBase=null;manifestForced=false;
  updater.removeAllListeners();publish({enabled:false,status:'disabled',version:null,notes:'',forced:false,progress:null,error:null});
 }
 return {start,check,install,snapshot,stop,onState(listener){listeners.add(listener);return ()=>listeners.delete(listener);}};
}
module.exports={createDesktopUpdates,feedOverride,normalizeNotes,isForcedManifest,defaultFeedBases:DEFAULT_FEED_BASES};

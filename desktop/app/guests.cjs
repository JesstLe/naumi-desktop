'use strict';
// Lease/attachment policy adapted from DeepSeek Harness, MIT. See ../upstream/NOTICE.md.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {BrowserWindow,session}=require('electron');
const {SHARED_BROWSER_SCOPE,MAX_SYNC_COOKIES,partitionFor,sharedPartitionFor,browserURL,isAppHost,binding,cookieDomainMatchesHost,normalizeSyncCookie,electronCookieToCdp}=require('./policy.cjs');
const DEFAULT_BG_MAX=4;
const DEFAULT_BG_IDLE_MS=10*60*1000;
function isAbortError(err){return err?.code==='ERR_ABORTED'||err?.errno===-3||/ERR_ABORTED/.test(String(err?.message||''));}
function waitForGuestSettled(guest,timeoutMs=4000){
  if(!guest||guest.isDestroyed?.()||!guest.isLoading?.())return Promise.resolve();
  return new Promise(resolve=>{
    let done=false;
    const finish=()=>{if(done)return;done=true;clearTimeout(t);guest.removeListener?.('did-stop-loading',finish);guest.removeListener?.('destroyed',finish);resolve();};
    const t=setTimeout(finish,timeoutMs);t.unref?.();
    guest.once?.('did-stop-loading',finish);
    guest.once?.('destroyed',finish);
  });
}
class Guests {
  constructor({hostURL,account='local',timeout=30000,extensions=null,middlePlatformAuth=null,collaborationAuth=null,userData=null,legacyPartitionExists=null,createBackgroundWindow=null,maxBackgroundWindows=DEFAULT_BG_MAX,backgroundIdleMs=DEFAULT_BG_IDLE_MS}){this.hostURL=hostURL;this.account=account;this.timeout=timeout;this.extensions=extensions;this.middlePlatformAuth=typeof middlePlatformAuth==='function'?middlePlatformAuth:null;this.collaborationAuth=typeof collaborationAuth==='function'?collaborationAuth:null;this.userData=userData;this.legacyPartitionExists=typeof legacyPartitionExists==='function'?legacyPartitionExists:null;this.createBackgroundWindow=typeof createBackgroundWindow==='function'?createBackgroundWindow:null;this.maxBackgroundWindows=Math.max(1,Number(maxBackgroundWindows)||DEFAULT_BG_MAX);this.backgroundIdleMs=Math.max(1000,Number(backgroundIdleMs)||DEFAULT_BG_IDLE_MS);this.syncedMiddlePlatform=new Map();this.ssoPending=new Map();this.ssoEpoch=0;this.ssoClearing=false;this.lastMiddlePlatformOrigin=null;this.syncedCollaboration=new Map();this.collabPending=new Map();this.collabEpoch=0;this.collabClearing=false;this.lastCollaborationOrigin=null;this.leases=new Map();this.partitions=new Set();this.migratedLegacy=new Set();this.migrationPending=new Map();this.sequence=0;this.pluginOperations=new Map();this.toolOpenPending=new Map();this.downloadHandlers=new WeakMap();}
  sharedPartition(){
    const partition=sharedPartitionFor(this.account);
    if(!this.partitions.has(partition)){this.configureSession(session.fromPartition(partition));this.partitions.add(partition);}
    return partition;
  }
  hasLegacyPartitionOnDisk(legacyPartition){
    if(this.legacyPartitionExists)return Boolean(this.legacyPartitionExists(legacyPartition));
    if(!this.userData||typeof legacyPartition!=='string'||!legacyPartition.startsWith('persist:'))return false;
    try{return fs.existsSync(path.join(this.userData,'Partitions',legacyPartition.slice('persist:'.length)));}catch{return false;}
  }
  async prepareLegacyMigration(legacyPartition){
    const target=this.sharedPartition();
    if(!legacyPartition||legacyPartition===target||this.migratedLegacy.has(legacyPartition))return {migrated:0};
    const inflight=this.migrationPending.get(legacyPartition);
    if(inflight)return inflight;
    if(!this.hasLegacyPartitionOnDisk(legacyPartition)){this.migratedLegacy.add(legacyPartition);return {migrated:0};}
    const task=(async()=>{
      let migrated=0;
      try{
        const legacySession=session.fromPartition(legacyPartition);
        const targetSession=session.fromPartition(target);
        if(typeof legacySession?.cookies?.get!=='function'||typeof targetSession?.cookies?.get!=='function')return {migrated:0};
        const [legacyCookies,existingCookies]=await Promise.all([legacySession.cookies.get({}),targetSession.cookies.get({})]);
        const existingKeys=new Set((existingCookies||[]).map(c=>`${String(c.domain||'').toLowerCase()}|${c.path||'/'}|${c.name}`));
        const nowSec=Date.now()/1000;
        for(const c of legacyCookies||[]){
          const key=`${String(c.domain||'').toLowerCase()}|${c.path||'/'}|${c.name}`;
          if(existingKeys.has(key))continue;
          const bareDomain=String(c.domain||'').replace(/^\./,'').toLowerCase();
          if(!bareDomain)continue;
          const scheme=c.secure?'https:':'http:';
          const pageHref=`${scheme}//${bareDomain}${c.path||'/'}`;
          let detail;
          try{detail=normalizeSyncCookie({...c,domain:c.hostOnly===true?bareDomain:c.domain},pageHref,this.hostURL,nowSec);}catch{continue;}
          if(!detail)continue;
          try{await targetSession.cookies.set(detail);existingKeys.add(key);migrated++;}catch{}
        }
        if(migrated>0)await targetSession.cookies.flushStore?.();
      }catch{}finally{
        this.migratedLegacy.add(legacyPartition);
        this.migrationPending.delete(legacyPartition);
      }
      return {migrated};
    })();
    this.migrationPending.set(legacyPartition,task);
    return task;
  }
  acquire(owner,workspace){
    // Validate workspace scope contract while routing all Bots and threads in this account to one shared partition.
    const legacyPartition=partitionFor(this.account,workspace);
    const partition=this.sharedPartition();
    const lease=randomUUID();this.leases.set(lease,{lease,owner,workspace,partition,attached:false,label:'p'+(++this.sequence)});
    return {lease,partition,...(legacyPartition!==partition&&workspace!==SHARED_BROWSER_SCOPE?{legacyPartition}:{})};
  }
  async importSiteCookies(rawUrl,rawCookies){
    const url=browserURL(rawUrl,this.hostURL);
    const pageUrl=new URL(url);
    const list=Array.isArray(rawCookies)?rawCookies.slice(0,MAX_SYNC_COOKIES):[];
    const partition=this.sharedPartition();
    const targetSession=session.fromPartition(partition);
    let importedCount=0,skippedCount=0;
    const nowSec=Date.now()/1000;
    for(const item of list){
      let detail;
      try{detail=normalizeSyncCookie(item,url,this.hostURL,nowSec);}catch{detail=null;}
      if(!detail){skippedCount++;continue;}
      try{await targetSession.cookies.set(detail);importedCount++;}catch{skippedCount++;}
    }
    if(importedCount>0){
      await targetSession.cookies.flushStore?.();
      // Gently reload any open built-in browser tabs on the same site so they pick up the synced login state immediately.
      for(const entry of this.leases.values()){
        if(!entry.guest||entry.guest.isDestroyed()||entry.partition!==partition)continue;
        try{
          const openUrl=new URL(entry.guest.getURL());
          if(openUrl.hostname===pageUrl.hostname||cookieDomainMatchesHost(openUrl.hostname,pageUrl.hostname)||cookieDomainMatchesHost(pageUrl.hostname,openUrl.hostname)){
            entry.guest.reload();
          }
        }catch{}
      }
    }
    return {ok:true,origin:pageUrl.origin,importedCount,skippedCount};
  }
  async exportSiteCookies(rawUrl){
    const url=browserURL(rawUrl,this.hostURL);
    const partition=this.sharedPartition();
    const targetSession=session.fromPartition(partition);
    const raw=await targetSession.cookies.get({url});
    const nowSec=Date.now()/1000;
    const cookies=[];
    for(const c of (raw||[]).slice(0,MAX_SYNC_COOKIES)){
      const converted=electronCookieToCdp(c,url,this.hostURL,nowSec);
      if(converted)cookies.push(converted);
    }
    return {url,origin:new URL(url).origin,cookies};
  }
  async release(owner,id){
    const entry=this.leases.get(id);if(!entry)return;
    if(!entry.background&&entry.owner!==owner)throw Error('BROWSER_OWNER_MISMATCH');
    clearTimeout(entry.timer);clearTimeout(entry.idleTimer);this.leases.delete(id);
    if(entry.background){
      if(entry.bgWindow&&!entry.bgWindow.isDestroyed?.())entry.bgWindow.destroy();
      else if(entry.guest&&!entry.guest.isDestroyed?.())entry.guest.close?.({waitForBeforeUnload:false});
      return;
    }
    if(entry.guest&&!entry.guest.isDestroyed())entry.guest.close({waitForBeforeUnload:false});
  }
  async releaseBackground(id){
    const entry=this.leases.get(id);
    if(!entry||!entry.background)return;
    await this.release(null,id);
  }
  touchBackground(entry){
    if(!entry?.background||!this.leases.has(entry.lease))return;
    entry.lastUsedAt=Date.now();
    entry.selectedAt=entry.lastUsedAt;
    clearTimeout(entry.idleTimer);
    entry.idleTimer=setTimeout(()=>{void this.releaseBackground(entry.lease);},this.backgroundIdleMs);
    entry.idleTimer.unref?.();
  }
  async _evictBackgroundIfNeeded(){
    const bg=[...this.leases.values()].filter(e=>e.background&&e.guest&&!e.guest.isDestroyed?.()).sort((a,b)=>(a.lastUsedAt??a.selectedAt??0)-(b.lastUsedAt??b.selectedAt??0));
    while(bg.length>=this.maxBackgroundWindows){
      const oldest=bg.shift();
      if(oldest)await this.releaseBackground(oldest.lease);
    }
  }
  _wireGuestSecurity(entry,guest,{isBackground=false}={}){
    this.extensions?.apiFor?.(guest.session)?.register(entry);
    guest.once?.('destroyed',()=>{clearTimeout(entry.timer);clearTimeout(entry.idleTimer);this.leases.delete(entry.lease);});
    guest.on?.('did-start-navigation',(_event,_url,_inPlace,mainFrame)=>{
      if(!mainFrame)return;
      if(!isBackground)this.issue(entry,null);else entry.error=null;
      clearTimeout(entry.timer);
      entry.timer=setTimeout(()=>{if(guest.isDestroyed?.())return;guest.stop?.();if(!isBackground)this.issue(entry,'页面加载超时，请重试');else entry.error='页面加载超时，请重试';},this.timeout);
      entry.timer.unref?.();
    });
    guest.on?.('did-stop-loading',()=>{clearTimeout(entry.timer);void this.syncMiddlePlatformSSO(entry);void this.syncCollaborationSSO(entry);});
    guest.on?.('did-navigate',()=>{void this.syncMiddlePlatformSSO(entry);void this.syncCollaborationSSO(entry);});
    guest.on?.('did-fail-load',(_event,code,description,_url,mainFrame)=>{if(mainFrame&&code!==-3){clearTimeout(entry.timer);if(!isBackground)this.issue(entry,description+' ('+code+')');else entry.error=description+' ('+code+')';}});
    guest.on?.('render-process-gone',()=>{clearTimeout(entry.timer);if(!isBackground)this.issue(entry,'页面进程已退出，请刷新');else{entry.error='页面进程已退出';void this.releaseBackground(entry.lease);}});
    if(!isBackground){
      guest.on?.('before-input-event',(_event,input)=>{if(input.type==='keyDown'&&input.key==='F5'){guest.reload();_event.preventDefault();}});
    }else{
      guest.setWindowOpenHandler?.(({url,postBody})=>{
        try{
          const safe=browserURL(url,this.hostURL);
          if(postBody===undefined&&!guest.isDestroyed?.())void guest.loadURL(safe).catch(()=>{});
        }catch{}
        return {action:'deny'};
      });
      guest.on?.('will-frame-navigate',event=>{if(event.isMainFrame&&!this.allowed(event.url))event.preventDefault();});
      guest.on?.('will-redirect',(event,url,_inPlace,mainFrame)=>{if(mainFrame&&!this.allowed(url))event.preventDefault();});
      guest.on?.('will-attach-webview',event=>event.preventDefault());
      guest.on?.('login',(event,_details,_auth,callback)=>{event.preventDefault();callback();});
    }
  }
  async openBackground(sessionId,rawUrl){
    if(typeof sessionId!=='string'||!sessionId||sessionId.length>200)throw Error('BROWSER_SESSION_REQUIRED');
    const url=browserURL(rawUrl,this.hostURL);
    const existing=this.selected(sessionId);
    if(existing){
      this.touchBackground(existing);
      try{await existing.guest.loadURL(url);}catch(err){if(!isAbortError(err))throw err;await waitForGuestSettled(existing.guest);}
      return existing;
    }
    const factory=this.createBackgroundWindow||(typeof BrowserWindow==='function'?(opts=>new BrowserWindow(opts)):null);
    if(!factory)throw Error('NATIVE_BROWSER_OPEN_CURRENT_SESSION');
    const partition=this.sharedPartition();
    await this.extensions?.prepare?.(partition)?.catch?.(()=>{});
    await this.prepareCollaborationPartition(partition).catch(()=>{});
    await this._evictBackgroundIfNeeded();
    const win=factory({
      show:false,width:1280,height:820,skipTaskbar:true,focusable:false,
      webPreferences:{partition,nodeIntegration:false,nodeIntegrationInWorker:false,nodeIntegrationInSubFrames:false,contextIsolation:true,sandbox:true,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,plugins:false,navigateOnDragDrop:false,backgroundThrottling:false},
    });
    const guest=win.webContents;
    const lease=randomUUID();
    const seq=++this.sequence;
    const now=Date.now();
    const entry={lease,owner:null,workspace:SHARED_BROWSER_SCOPE,partition,attached:true,background:true,bgWindow:win,guest,sessionId,tabId:'bg-'+seq,label:'p'+seq,visible:false,selectedAt:now,lastUsedAt:now,error:null};
    this.leases.set(lease,entry);
    this._wireGuestSecurity(entry,guest,{isBackground:true});
    win.once?.('closed',()=>{clearTimeout(entry.timer);clearTimeout(entry.idleTimer);this.leases.delete(lease);});
    this.touchBackground(entry);
    try{
      await guest.loadURL(url);
    }catch(err){
      if(isAbortError(err)){
        await waitForGuestSettled(guest);
      }else{
        const loadedUrl=!guest.isDestroyed?.()?guest.getURL?.():'';
        if(!loadedUrl||loadedUrl==='about:blank'){
          await this.releaseBackground(lease);
          throw err;
        }
      }
    }
    if(guest.isDestroyed?.()){await this.releaseBackground(lease);throw Error('NATIVE_BROWSER_OPEN_CURRENT_SESSION');}
    await waitForGuestSettled(guest,1500);
    this.touchBackground(entry);
    return entry;
  }
  toolOpenResult(owner,value){
    const pending=this.toolOpenPending.get(value?.requestId);
    if(!pending||pending.owner!==owner)return {ok:false};
    this.toolOpenPending.delete(value.requestId);
    pending.resolve(Boolean(value.accepted));
    return {ok:true};
  }
  requestForegroundOpen(window,{sessionId,url,timeoutMs=600}){
    if(!window||window.isDestroyed?.()||!window.webContents||window.webContents.isDestroyed?.())return Promise.resolve(false);
    const requestId=randomUUID();
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{this.toolOpenPending.delete(requestId);resolve(false);},timeoutMs);
      timer.unref?.();
      this.toolOpenPending.set(requestId,{owner:window.webContents,resolve:accepted=>{clearTimeout(timer);resolve(Boolean(accepted));}});
      try{window.webContents.send('naumi:browser-tool-request',{action:'open',requestId,sessionId,url});}
      catch{clearTimeout(timer);this.toolOpenPending.delete(requestId);resolve(false);}
    });
  }
  bind(owner,value){
    const data=binding(value),entry=this.leases.get(data.lease);
    if(!entry||entry.owner!==owner)throw Error('BROWSER_OWNER_MISMATCH');
    Object.assign(entry,data);
    if(data.visible){
      entry.selectedAt=Date.now();
      if(entry.guest)this.extensions?.apiFor?.(entry.guest.session)?.select(entry);
      // Retire any hidden background browser for this same session now that the user has a visible foreground tab.
      for(const other of [...this.leases.values()]){
        if(other.background&&other.sessionId===data.sessionId)void this.releaseBackground(other.lease);
      }
    }
    return {bound:true};
  }
  issue(entry,error){entry.error=error;if(!entry.owner.isDestroyed())entry.owner.send('naumi:browser-issue',{lease:entry.lease,error});}
  attach(window){
    const owner=window.webContents;
    owner.on('will-attach-webview',(event,preferences,params)=>{
      const id=typeof params.src==='string'&&params.src.startsWith('about:blank#')?params.src.slice(12):'';
      const entry=this.leases.get(id);
      if(!entry||entry.owner!==owner||entry.attached||entry.partition!==params.partition){event.preventDefault();return;}
      entry.attached=true;
      for(const key of Object.keys(preferences))if(key!=='disablePopups')delete preferences[key];
      Object.assign(preferences,{partition:entry.partition,nodeIntegration:false,nodeIntegrationInWorker:false,nodeIntegrationInSubFrames:false,contextIsolation:true,sandbox:true,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,plugins:false,navigateOnDragDrop:false,disableDialogs:true,backgroundThrottling:false});
      params.httpreferrer='';
    });
    owner.on('did-attach-webview',(_event,guest)=>{
      let entry;
      guest.once('dom-ready',()=>{
        const url=guest.getURL();entry=this.leases.get(url.startsWith('about:blank#')?url.slice(12):'');
        if(!entry||entry.owner!==owner||entry.guest){guest.close({waitForBeforeUnload:false});return;}
        entry.guest=guest;this._wireGuestSecurity(entry,guest,{isBackground:false});
      });
      guest.setWindowOpenHandler(({url,postBody})=>{try{browserURL(url,this.hostURL);if(entry&&postBody===undefined&&!owner.isDestroyed())owner.send('naumi:browser-open',{lease:entry.lease,url});}catch{}return {action:'deny'};});
      guest.on('will-frame-navigate',event=>{if(event.isMainFrame&&!this.allowed(event.url))event.preventDefault();});
      guest.on('will-redirect',(event,url,_inPlace,mainFrame)=>{if(mainFrame&&!this.allowed(url))event.preventDefault();});
      guest.on('will-attach-webview',event=>event.preventDefault());
      guest.on('login',(event,_details,_auth,callback)=>{event.preventDefault();callback();});
    });
    const release=()=>{for(const entry of [...this.leases.values()])if(entry.owner===owner)void this.release(owner,entry.lease);};
    const releaseAll=()=>{release();for(const entry of [...this.leases.values()])if(entry.background)void this.releaseBackground(entry.lease);};
    owner.on('did-start-navigation',(_e,_u,inPlace,main)=>{if(main&&!inPlace)release();});owner.on('render-process-gone',release);owner.once('destroyed',releaseAll);
  }
  pluginResult(owner,value){const pending=this.pluginOperations.get(value?.id);if(!pending||pending.owner!==owner)throw Error('EXTENSION_OPERATION_UNKNOWN');if(value.error)pending.reject(Error('EXTENSION_TAB_UI_FAILED'));else if(typeof value.tabId==='string')pending.resolve(value.tabId);else throw Error('EXTENSION_OPERATION_INVALID');this.pluginOperations.delete(value.id);}
  async pluginOpen(source,details){const url=browserURL(details.url,this.hostURL),id=randomUUID();const tabId=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pluginOperations.delete(id);reject(Error('EXTENSION_TAB_CREATE_UNKNOWN'));},12000);this.pluginOperations.set(id,{owner:source.owner,resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});source.owner.send('naumi:browser-plugin-tab',{id,action:'create',sourceTab:source.tabId,sessionId:source.sessionId,url,active:details.active!==false});});for(let i=0;i<250;i++){const entry=[...this.leases.values()].find(e=>e.owner===source.owner&&e.partition===source.partition&&e.sessionId===source.sessionId&&e.tabId===tabId&&e.guest&&!e.guest.isDestroyed());if(entry)return entry;await new Promise(r=>setTimeout(r,40));}throw Error('EXTENSION_TAB_CREATE_UNKNOWN');}
  async pluginClose(entry){entry.owner.send('naumi:browser-plugin-tab',{action:'remove',sourceTab:entry.tabId,sessionId:entry.sessionId});for(let i=0;i<150;i++){if(entry.guest.isDestroyed())return;await new Promise(r=>setTimeout(r,40));}throw Error('EXTENSION_TAB_CLOSE_UNKNOWN');}
  async pluginFocus(entry){entry.owner.send('naumi:browser-tool-request',{action:'select',tabId:entry.tabId,sessionId:entry.sessionId});}
  allowed(url){try{browserURL(url,this.hostURL);return true;}catch{return false;}}
  configureSession(s){
    s.setPermissionRequestHandler((_c,_p,cb)=>cb(false));s.setPermissionCheckHandler(()=>false);s.setDevicePermissionHandler(()=>false);s.setDisplayMediaRequestHandler((_r,cb)=>cb({}));
    const prior=this.downloadHandlers.get(s);if(prior)s.removeListener('will-download',prior);const download=(event,item,wc)=>{const api=this.extensions?.apiFor?.(s);if(api)api.willDownload(event,item,wc);else event.preventDefault();};this.downloadHandlers.set(s,download);s.on('will-download',download);
    s.webRequest.onBeforeRequest((details,cb)=>{let cancel=true;try{const u=new URL(details.url);cancel=['http:','https:','ws:','wss:'].includes(u.protocol)?!!(u.username||u.password||isAppHost(u,this.hostURL)):u.protocol==='chrome-extension:'?!this.extensions?.allowedExtension(s,u.href):!['about:','data:','blob:'].includes(u.protocol);}catch{}cb(cancel?{cancel:true}:(this.extensions?.apiFor?.(s)?.network.before(details)??{}));});
  }
  entries(sessionId){return [...this.leases.values()].filter(e=>e.sessionId===sessionId&&e.guest&&!e.guest.isDestroyed());}
  selected(sessionId){return this.entries(sessionId).sort((a,b)=>(Number(Boolean(a.background))-Number(Boolean(b.background)))||((b.selectedAt??0)-(a.selectedAt??0)))[0];}
  findByOrigin(targetOrigin){
    if(typeof targetOrigin!=='string'||!targetOrigin)return null;
    const matches=[...this.leases.values()].filter(e=>{
      if(!e.guest||e.guest.isDestroyed())return false;
      try{return new URL(e.guest.getURL()).origin===targetOrigin;}catch{return false;}
    });
    return matches.sort((a,b)=>(b.selectedAt??0)-(a.selectedAt??0))[0]??null;
  }
  async syncMiddlePlatformSSO(entry){
    const guest=entry?.guest;
    if(this.ssoClearing||!guest||guest.isDestroyed()||!this.middlePlatformAuth)return false;
    let auth;try{auth=this.middlePlatformAuth();}catch{return false;}
    if(!auth||typeof auth.origin!=='string'||typeof auth.token!=='string'||!auth.token||/\s/.test(auth.token))return false;
    let currentOrigin;
    try{const u=new URL(guest.getURL());currentOrigin=u.origin;}catch{return false;}
    if(currentOrigin!==auth.origin)return false;
    if(this.syncedMiddlePlatform.get(entry.partition)===auth.token)return false;
    const pending=this.ssoPending.get(entry.partition);
    if(pending){
      await pending;
      if(this.ssoClearing||guest.isDestroyed())return false;
      return this.syncMiddlePlatformSSO(entry);
    }
    const epoch=this.ssoEpoch;
    let release;
    const flight=new Promise(resolve=>{release=resolve;});
    this.ssoPending.set(entry.partition,flight);
    this.lastMiddlePlatformOrigin=auth.origin;
    const code=`(()=>{if(location.origin!==${JSON.stringify(auth.origin)})return 'mismatch';const k='zt_token',t=${JSON.stringify(auth.token)};if(localStorage.getItem(k)===t)return 'same';localStorage.setItem(k,t);return location.pathname.startsWith('/login')?'login':'updated';})()`;
    try{
      const status=await guest.executeJavaScript(code,false);
      if(guest.isDestroyed()||epoch!==this.ssoEpoch||!['login','updated','same'].includes(status))return false;
      const current=this.middlePlatformAuth();
      if(current?.token!==auth.token||current.origin!==auth.origin||new URL(guest.getURL()).origin!==auth.origin)return false;
      this.syncedMiddlePlatform.set(entry.partition,auth.token);
      if(status==='login')void guest.loadURL(auth.origin+'/').catch(()=>{});
      else if(status==='updated')guest.reload();
      return status==='login'||status==='updated';
    }catch{
      if(this.syncedMiddlePlatform.get(entry.partition)===auth.token)this.syncedMiddlePlatform.delete(entry.partition);
      return false;
    }finally{
      this.ssoPending.delete(entry.partition);
      release();
    }
  }
  async clearMiddlePlatformSSO(origin){
    this.ssoClearing=true;
    this.ssoEpoch++;
    const pending=[...this.ssoPending.keys()];
    await Promise.allSettled(this.ssoPending.values());
    const targetOrigin=origin||this.lastMiddlePlatformOrigin;
    if(targetOrigin){
      for(const partition of new Set([...pending,...this.syncedMiddlePlatform.keys(),...this.partitions])){
        try{await session.fromPartition(partition).clearStorageData({origin:targetOrigin,storages:['localstorage']});}catch{}
      }
    }
    this.syncedMiddlePlatform.clear();
    this.lastMiddlePlatformOrigin=null;
    this.ssoClearing=false;
  }
  async syncCollaborationSSO(entry){
    const guest=entry?.guest;
    if(this.collabClearing||!guest||guest.isDestroyed()||!this.collaborationAuth)return false;
    let auth;try{auth=this.collaborationAuth();}catch{return false;}
    if(!auth||typeof auth.origin!=='string'||!auth.origin||typeof auth.syncCookieToSession!=='function')return false;
    const cookieKey=typeof auth.cookieHash==='string'&&auth.cookieHash?auth.cookieHash:null;
    if(!cookieKey)return false;
    let currentURL;
    try{currentURL=new URL(guest.getURL());}catch{return false;}
    if(currentURL.origin!==auth.origin)return false;
    if(this.syncedCollaboration.get(entry.partition)===cookieKey)return false;
    const pending=this.collabPending.get(entry.partition);
    if(pending){
      await pending;
      if(this.collabClearing||guest.isDestroyed())return false;
      return this.syncCollaborationSSO(entry);
    }
    const epoch=this.collabEpoch;
    let release;
    const flight=new Promise(resolve=>{release=resolve;});
    this.collabPending.set(entry.partition,flight);
    this.lastCollaborationOrigin=auth.origin;
    try{
      const targetSession=guest.session||session.fromPartition(entry.partition);
      const res=await auth.syncCookieToSession(targetSession);
      if(guest.isDestroyed()||epoch!==this.collabEpoch||!res?.synced)return false;
      const current=this.collaborationAuth();
      const nowURL=new URL(guest.getURL());
      if(!current||current.origin!==auth.origin||current.cookieHash!==cookieKey||nowURL.origin!==auth.origin)return false;
      this.syncedCollaboration.set(entry.partition,res.valueHash||cookieKey);
      const onLogin=nowURL.pathname==='/login'||nowURL.pathname.startsWith('/login/');
      if(onLogin){
        void guest.loadURL(auth.origin+'/').catch(()=>{});
        return true;
      }
      if(res.changed){
        guest.reload();
        return true;
      }
      return false;
    }catch{
      if(this.syncedCollaboration.get(entry.partition)===cookieKey)this.syncedCollaboration.delete(entry.partition);
      return false;
    }finally{
      this.collabPending.delete(entry.partition);
      release();
    }
  }
  async prepareCollaborationPartition(partition){
    if(this.collabClearing||!partition||!this.collaborationAuth)return false;
    let auth;try{auth=this.collaborationAuth();}catch{return false;}
    if(!auth||typeof auth.origin!=='string'||!auth.origin||typeof auth.syncCookieToSession!=='function'||!auth.cookieHash)return false;
    if(this.syncedCollaboration.get(partition)===auth.cookieHash)return true;
    const pending=this.collabPending.get(partition);
    if(pending){
      await pending;
      return this.syncedCollaboration.get(partition)===auth.cookieHash;
    }
    const epoch=this.collabEpoch;
    let release;
    const flight=new Promise(resolve=>{release=resolve;});
    this.collabPending.set(partition,flight);
    this.lastCollaborationOrigin=auth.origin;
    try{
      const res=await auth.syncCookieToSession(session.fromPartition(partition));
      if(epoch!==this.collabEpoch||!res?.synced)return false;
      const current=this.collaborationAuth();
      if(!current||current.origin!==auth.origin||current.cookieHash!==auth.cookieHash)return false;
      this.syncedCollaboration.set(partition,res.valueHash||auth.cookieHash);
      return true;
    }catch{
      return false;
    }finally{
      this.collabPending.delete(partition);
      release();
    }
  }
  async prepareCollaborationPartitions(){
    if(this.collabClearing||!this.collaborationAuth)return;
    for(const partition of this.partitions){
      await this.prepareCollaborationPartition(partition);
    }
  }
  async clearCollaborationSSO(origin){
    this.collabClearing=true;
    this.collabEpoch++;
    const pending=[...this.collabPending.keys()];
    await Promise.allSettled(this.collabPending.values());
    const targetOrigin=origin||this.lastCollaborationOrigin;
    if(targetOrigin){
      for(const partition of new Set([...pending,...this.syncedCollaboration.keys(),...this.partitions])){
        try{
          const s=session.fromPartition(partition);
          if(typeof s.cookies?.remove==='function'){
            await s.cookies.remove(targetOrigin,'design_ops_session');
            await s.cookies.flushStore?.();
          }
        }catch{}
      }
    }
    this.syncedCollaboration.clear();
    this.lastCollaborationOrigin=null;
    this.collabClearing=false;
  }
  async flush(){for(const partition of this.partitions)await session.fromPartition(partition).cookies.flushStore();}
  async reset({hostURL,account,collaborationOrigin=null}){let origin=this.lastMiddlePlatformOrigin;try{origin=this.middlePlatformAuth?.()?.origin||origin;}catch{}let collabOrigin=collaborationOrigin||this.lastCollaborationOrigin;try{collabOrigin=collabOrigin||this.collaborationAuth?.()?.origin||null;}catch{}for(const pending of this.toolOpenPending.values())pending.resolve(false);this.toolOpenPending.clear();await this.clearMiddlePlatformSSO(origin);await this.clearCollaborationSSO(collabOrigin);await this.flush();for(const entry of [...this.leases.values()])await this.release(entry.owner,entry.lease);this.migratedLegacy.clear();this.migrationPending.clear();this.hostURL=hostURL;this.account=account;}
}
module.exports={Guests};

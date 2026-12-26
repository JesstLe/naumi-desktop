'use strict';
// Lease/attachment policy adapted from DeepSeek Harness, MIT. See ../upstream/NOTICE.md.
const {randomUUID}=require('node:crypto');
const {session}=require('electron');
const {partitionFor,browserURL,isAppHost,binding}=require('./policy.cjs');
class Guests {
  constructor({hostURL,account='local',timeout=30000,extensions=null,middlePlatformAuth=null,collaborationAuth=null}){this.hostURL=hostURL;this.account=account;this.timeout=timeout;this.extensions=extensions;this.middlePlatformAuth=typeof middlePlatformAuth==='function'?middlePlatformAuth:null;this.collaborationAuth=typeof collaborationAuth==='function'?collaborationAuth:null;this.syncedMiddlePlatform=new Map();this.ssoPending=new Map();this.ssoEpoch=0;this.ssoClearing=false;this.lastMiddlePlatformOrigin=null;this.syncedCollaboration=new Map();this.collabPending=new Map();this.collabEpoch=0;this.collabClearing=false;this.lastCollaborationOrigin=null;this.leases=new Map();this.partitions=new Set();this.sequence=0;this.pluginOperations=new Map();this.downloadHandlers=new WeakMap();}
  acquire(owner,workspace){
    const partition=partitionFor(this.account,workspace);
    if(!this.partitions.has(partition)){this.configureSession(session.fromPartition(partition));this.partitions.add(partition);}
    const lease=randomUUID();this.leases.set(lease,{lease,owner,workspace,partition,attached:false,label:'p'+(++this.sequence)});return {lease,partition};
  }
  async release(owner,id){const entry=this.leases.get(id);if(!entry)return;if(entry.owner!==owner)throw Error('BROWSER_OWNER_MISMATCH');clearTimeout(entry.timer);this.leases.delete(id);if(entry.guest&&!entry.guest.isDestroyed())entry.guest.close({waitForBeforeUnload:false});}
  bind(owner,value){const data=binding(value),entry=this.leases.get(data.lease);if(!entry||entry.owner!==owner)throw Error('BROWSER_OWNER_MISMATCH');Object.assign(entry,data);if(data.visible){entry.selectedAt=Date.now();if(entry.guest)this.extensions?.apiFor?.(entry.guest.session)?.select(entry);}return {bound:true};}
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
        entry.guest=guest;this.extensions?.apiFor?.(guest.session)?.register(entry);
        guest.once('destroyed',()=>{clearTimeout(entry.timer);this.leases.delete(entry.lease);});
        guest.on('did-start-navigation',(_event,url,_inPlace,mainFrame)=>{
          if(!mainFrame)return;this.issue(entry,null);clearTimeout(entry.timer);
          entry.timer=setTimeout(()=>{if(guest.isDestroyed())return;guest.stop();this.issue(entry,'页面加载超时，请重试');},this.timeout);
        });
        guest.on('did-stop-loading',()=>{clearTimeout(entry.timer);void this.syncMiddlePlatformSSO(entry);void this.syncCollaborationSSO(entry);});
        guest.on('did-navigate',()=>{void this.syncMiddlePlatformSSO(entry);void this.syncCollaborationSSO(entry);});
        guest.on('did-fail-load',(_event,code,description,_url,mainFrame)=>{if(mainFrame&&code!==-3){clearTimeout(entry.timer);this.issue(entry,description+' ('+code+')');}});
        guest.on('render-process-gone',()=>{clearTimeout(entry.timer);this.issue(entry,'页面进程已退出，请刷新');});
        guest.on('before-input-event',(_event,input)=>{if(input.type==='keyDown'&&input.key==='F5'){guest.reload();_event.preventDefault();}});
      });
      guest.setWindowOpenHandler(({url,postBody})=>{try{browserURL(url,this.hostURL);if(entry&&postBody===undefined&&!owner.isDestroyed())owner.send('naumi:browser-open',{lease:entry.lease,url});}catch{}return {action:'deny'};});
      guest.on('will-frame-navigate',event=>{if(event.isMainFrame&&!this.allowed(event.url))event.preventDefault();});
      guest.on('will-redirect',(event,url,_inPlace,mainFrame)=>{if(mainFrame&&!this.allowed(url))event.preventDefault();});
      guest.on('will-attach-webview',event=>event.preventDefault());
      guest.on('login',(event,_details,_auth,callback)=>{event.preventDefault();callback();});
    });
    const release=()=>{for(const entry of this.leases.values())if(entry.owner===owner)void this.release(owner,entry.lease);};
    owner.on('did-start-navigation',(_e,_u,inPlace,main)=>{if(main&&!inPlace)release();});owner.on('render-process-gone',release);owner.once('destroyed',release);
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
  selected(sessionId){return this.entries(sessionId).sort((a,b)=>(b.selectedAt??0)-(a.selectedAt??0))[0];}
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
  async reset({hostURL,account,collaborationOrigin=null}){let origin=this.lastMiddlePlatformOrigin;try{origin=this.middlePlatformAuth?.()?.origin||origin;}catch{}let collabOrigin=collaborationOrigin||this.lastCollaborationOrigin;try{collabOrigin=collabOrigin||this.collaborationAuth?.()?.origin||null;}catch{}await this.clearMiddlePlatformSSO(origin);await this.clearCollaborationSSO(collabOrigin);await this.flush();for(const entry of [...this.leases.values()])await this.release(entry.owner,entry.lease);this.hostURL=hostURL;this.account=account;}
}
module.exports={Guests};

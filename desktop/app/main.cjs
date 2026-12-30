'use strict';
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {app,BrowserWindow,ipcMain,Menu,Tray,Notification,nativeImage,nativeTheme,powerMonitor,shell,session,dialog,safeStorage,clipboard,screen,globalShortcut}=require('electron');
const {EnterpriseSession}=require('./enterprise.cjs');
const {BusinessSession}=require('./business-session.cjs');
const {workspaceSummary,selectWorkspace,verifyConnection,assertWorkspaceIdle}=require('./workspaces.cjs');
const {Guests}=require('./guests.cjs');
const {startBridge}=require('./tools.cjs');
const {BrowserConnections}=require('./browser-connect.cjs');
const {BrowserExtensions}=require('./browser-extensions.cjs');
const {ExtensionAPI}=require('./browser-extension-api.cjs');
const {localSettings,ensureBackend,stopBackend,createQuitGate,maintenanceRequest,executeRemoteTask,probeIdentity}=require('./backend.cjs');
const installerState=require('./installer-state.cjs');
const {createDesktopUpdates}=require('./updates.cjs');
const {showUpdatePrompt}=require('./update-notice.cjs');
const {admitUpdate}=require('./update-gate.cjs');
const {IdentityRuntime}=require('./identity-runtime.cjs');
const {MarketSession}=require('./market.cjs');
const {CloudSession,CloudBackup}=require('./cloud.cjs');
const {AccountModelsSession}=require('./account-models.cjs');
const {CreationVault}=require('./creation-vault.cjs');
const {MiddlePlatformSession,confirmEnterpriseText}=require('./middle-platform.cjs');
const {parseDeepLink,extractDeepLinkFromArgv}=require('./deep-link.cjs');
const {MIDDLE_PLATFORM_IDENTITY_ORIGIN,identityOrigin}=require('./identity.cjs');
const {readBackgroundConfig,saveBackgroundConfig,isBackgroundLaunch,syncAutoStart,createTrayController,watchPowerRecovery}=require('./background-runtime.cjs');
const {createSkydiveOverlay}=require('./skydive-overlay.cjs');
const {MiddlePlatformRealtimeClient}=require('./middle-platform-realtime.cjs');
const {CollaborationSsoManager,CollaborationEventsWatcher,readCollaborationPrefs,saveCollaborationPrefs,sanitizeCollabHref}=require('./collaboration-sso.cjs');
const {randomUUID}=require('node:crypto');
app.setName('Naumi');app.setAppUserModelId('com.naumi.desktop');
const components=app[Symbol.for('naumi.components')];
const resources=components?.resources??process.resourcesPath;
function rollbackComponent(){
 if(!components?.slots.reject())return false;
 app.relaunch();app.quit();return true;
}
const platformEdition=require('./platform-edition.cjs');
const platformPreview=platformEdition.platformPreviewRoot(app,resources);
const middlePlatformModels=platformEdition.middlePlatformModelsRoot(app,resources)||process.env.NAUMI_AUTH_MODE==='middle-platform';
if(process.env.NAUMI_USER_DATA)app.setPath('userData',path.resolve(process.env.NAUMI_USER_DATA));
if(platformPreview){
 const dir=path.join(app.getPath('userData'),'platform-text-preview');
 fs.mkdirSync(dir,{recursive:true});app.setPath('userData',dir);
}
if(process.env.NAUMI_TEST_HIDDEN==='1'){app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');app.commandLine.appendSwitch('disable-renderer-backgrounding');}
const locked=Boolean(components)||app.requestSingleInstanceLock();
let identityRuntime=null,identityUserData=null;
const market=new MarketSession({identity:()=>identityRuntime});
const cloud=new CloudSession({identity:()=>identityRuntime});
const accountModels=new AccountModelsSession({identity:()=>identityRuntime,safeStorage,onAuthExpired:code=>{void handleRuntimeAuthExpired(code);}});
const creation=new CreationVault({identity:()=>identityRuntime,safeStorage});
const DEFAULT_IDENTITY_ORIGIN=middlePlatformModels?MIDDLE_PLATFORM_IDENTITY_ORIGIN:'https://47.105.59.142';
const {enterpriseConnection,allowedEnterpriseNavigation,legacyEnterpriseConnectionAllowed}=require('./enterprise-defaults.cjs');
let cloudBusy=0,browserPluginBusy=0;
let browserManager=null,browserManagerConnection=null,browserManagerSession=null;
let browserExtensions=null,extensionPopup=null,browserManagerTab=null;
let window,primarySession,guests,bridge,backend,settings,enterprise,collabSso=null,collabWatcher=null,collabPrefs=null,middlePlatform=null,mpRealtime=null,mpKeepaliveTimer=null,authExpiring=false,trayController=null,skydiveOverlay=null,stopPowerWatch=null,bgConfig=null,forceQuit=false,pendingDeepLink=extractDeepLinkFromArgv(process.argv),login,loginAfterBoot=false,booting=false,closing=false,connecting=false,editingConnection=false,connectionFlight,maintenanceTicket=null,maintenanceUntil=0,updates=null,quitGate,updatedRevealTimer=null;
const backgroundLaunch=isBackgroundLaunch(process.argv);
const updatedLaunch=process.argv.includes('--updated');
if(!locked){app.quit();}else{
try{if(!platformPreview&&app.isPackaged&&process.env.NAUMI_TEST!=='1')app.setAsDefaultProtocolClient('naumi-agent');}catch{}
let loginTicket;
function takeLoginTicket(parsed){
 if(!parsed?.ticket||parsed.action!=='open_workspace')return parsed;
 loginTicket={value:parsed.ticket,expires:Date.now()+60000};
 return {...parsed,ticket:null};
}
pendingDeepLink=takeLoginTicket(pendingDeepLink);
const dispatchDeepLink=parsed=>{
 parsed=takeLoginTicket(parsed);
 if(!parsed)return;pendingDeepLink=parsed;
 if(window&&!window.isDestroyed()){
  if(process.env.NAUMI_TEST_HIDDEN!=='1'){if(window.isMinimized())window.restore();window.show();window.focus();}
  window.webContents.send('naumi:middle-platform-deeplink',parsed);
 }
};
app.on('open-url',(event,rawUrl)=>{event.preventDefault();try{dispatchDeepLink(parseDeepLink(rawUrl));}catch{}});
app.on('second-instance',(_event,argv)=>{const dl=extractDeepLinkFromArgv(argv);if(dl)dispatchDeepLink(dl);else showMainWindow();});
app.whenReady().then(async()=>{
 if(app.isPackaged){try{installerState.assertStartupAllowed(path.resolve(process.resourcesPath,'..'));}catch(error){if(error.message==='INSTALL_MAINTENANCE_ACTIVE'){app.exit(42);return;}throw error;}}
 nativeTheme.themeSource='light';Menu.setApplicationMenu(null);
 bgConfig=readBackgroundConfig(app.getPath('userData'));
 collabPrefs=readCollaborationPrefs(app.getPath('userData'));
 syncAutoStart(app,bgConfig.autoStart);
 const icon=path.join(__dirname,'assets/naumi.ico');
 if(process.env.NAUMI_TEST!=='1'){
  trayController=createTrayController({
   Tray,Menu,nativeImage,iconPath:icon,
   getState:()=>({
    userName:identityRuntime?.active?.user?.flowerName||identityRuntime?.active?.user?.name||'',
    realtimeStatus:mpRealtime?.state()?.status??'disconnected',
    keepRunningInBackground:bgConfig.keepRunningInBackground,
    autoStart:bgConfig.autoStart,
   }),
   onShowWindow:showMainWindow,
   onToggleSkydive:()=>skydiveOverlay?.toggle(),
   onToggleBackground:val=>{bgConfig=saveBackgroundConfig(app.getPath('userData'),{keepRunningInBackground:val});trayController?.refresh();},
   onToggleAutoStart:val=>{bgConfig=saveBackgroundConfig(app.getPath('userData'),{autoStart:val});syncAutoStart(app,bgConfig.autoStart);trayController?.refresh();},
   onQuit:quitCompletely,
  });
  trayController.ensure();
 }
 stopPowerWatch=watchPowerRecovery({
  powerMonitor,
  onResume:async()=>{
   if(closing||connecting||booting||maintenanceBlocked())return;
   if(settings&&(settings.isolated||settings.linkedService)){
    const ok=await probeIdentity(settings).catch(()=>null);
    if(!ok)await boot().catch(()=>{});
    if(identityRuntime?.active?.user?.authMode==='middle-platform'){void keepaliveMiddlePlatformSession();void syncAccountModelsSilently('power-resume');}
   }
   mpRealtime?.reconnectNow();
   if(collabSso&&isCollaborationAutoSsoAllowed(enterprise?.origin)){
    const st=collabSso.state().status;
    if(st==='connected')collabWatcher?.reconnectNow();
    else if(st==='idle'||st==='error'){
     const boundSso=collabSso,boundWatcher=collabWatcher;
     void boundSso.ensureAuthenticated({reason:'resume'}).then(ok=>{
      if(ok&&collabSso===boundSso&&collabWatcher===boundWatcher&&!closing&&!connecting)boundWatcher?.reconnectNow();
     }).catch(()=>{});
    }
   }
  },
 });
 window=new BrowserWindow({width:1460,height:930,minWidth:1000,minHeight:640,show:false,title:'Naumi',backgroundColor:'#f7f9fc',icon,webPreferences:{preload:path.join(__dirname,'preload.cjs'),additionalArguments:['--naumi-desktop-version='+app.getVersion(),...platformPreview?['--naumi-platform-text']:[],...middlePlatformModels?['--naumi-middle-platform']:[]],contextIsolation:true,nodeIntegration:false,sandbox:true,webviewTag:true,partition:'persist:naumi-workbench',spellcheck:false,backgroundThrottling:false}});
 primarySession=window.webContents.session;
 if(!platformPreview&&(app.isPackaged||process.env.NAUMI_UPDATE_DEV==='1')){
  try{
   const {autoUpdater}=require('electron-updater');
   autoUpdater.installDirectory=path.dirname(process.execPath);
   if(process.env.NAUMI_UPDATE_DEV==='1')autoUpdater.forceDevUpdateConfig=true;
   updates=createDesktopUpdates({app,components:components?.slots,canUseComponents:()=>settings?settings.isolated===true&&!settings.linkedService:!process.env.NAUMI_ROOT&&!fs.existsSync(path.join(app.getPath('userData'),'backend-link.json')),updater:autoUpdater,notify:showUpdateNotice,canInstall:canInstallUpdate,prepareInstall:async()=>{forceQuit=true;closing=true;await quitGate.prepare();},broadcast:snapshot=>{if(window&&!window.isDestroyed())window.webContents.send('naumi:update-state',snapshot);},log:(...args)=>{if(process.env.NAUMI_UPDATE_DEV==='1')console.warn('[updates]',...args);}});
   const started=updates.start();if(!started.ok)console.warn('[updates] disabled:',started.error);
  }catch(error){console.warn('[updates] unavailable:',error.message);}
 }
 window.on('close',event=>{
  if(!forceQuit&&!closing&&bgConfig?.keepRunningInBackground&&process.env.NAUMI_TEST!=='1'){
   event.preventDefault();
   window.hide();
   if(!bgConfig.backgroundHintShown){
    bgConfig=saveBackgroundConfig(app.getPath('userData'),{backgroundHintShown:true});
    trayController?.notifyHidden();
   }
   return;
  }
  closing=true;
 });
 window.on('page-title-updated',e=>{e.preventDefault();window.setTitle('Naumi');});
 window.webContents.on('will-navigate',(event,url)=>{if(settings&&new URL(url).origin!==settings.url)event.preventDefault();});
 window.webContents.setWindowOpenHandler(({url})=>{
  try{const u=new URL(url);if(!['http:','https:'].includes(u.protocol))return {action:'deny'};
   if((settings?.isolated||settings?.linkedService)&&u.origin===settings.enterpriseOrigin&&u.pathname==='/login'){openEnterpriseLogin();
   }else if(!settings?.isolated&&u.origin==='http://127.0.0.1:3112'&&u.pathname.startsWith('/login')){
    const login=new BrowserWindow({parent:window,width:1040,height:780,title:'Naumi · 登录',icon,backgroundColor:'#fff',webPreferences:{session:window.webContents.session,sandbox:true,contextIsolation:true,nodeIntegration:false}});
    login.webContents.setWindowOpenHandler(()=>({action:'deny'}));login.webContents.on('will-navigate',(e,next)=>{if(new URL(next).origin!==u.origin)e.preventDefault();});void login.loadURL(url);
    login.on('closed',()=>{if(!closing&&!window.isDestroyed())window.webContents.reload();});
   }else void shell.openExternal(u.href);
  }catch{}return {action:'deny'};
 });
 window.webContents.on('did-fail-load',(_e,code,description,_url,main)=>{if(main&&code!==-3&&!booting)void showStartup(description+' ('+code+')');});
 const ownFrame=event=>{if(event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame)throw Error('INVALID_DESKTOP_SENDER');};
 const localPage=(event,names)=>{ownFrame(event);const u=new URL(event.senderFrame.url);return u.protocol==='file:'&&names.some(name=>u.pathname===require('node:url').pathToFileURL(path.join(__dirname,name)).pathname);};
 const accountPage=event=>localPage(event,['identity.html']);
 const trusted=event=>{ownFrame(event);if(!settings||new URL(event.senderFrame.url).origin!==settings.url||connecting||maintenanceBlocked())throw Error('INVALID_DESKTOP_ORIGIN');};
 ipcMain.handle('naumi:browser-manager',async(e,input)=>{
  trusted(e);if(typeof input?.sessionId!=='string'||!input.sessionId||input.sessionId.length>200||!bridge?.runtime.external)throw Error('BROWSER_SESSION_REQUIRED');
  browserManager?.close();browserManagerConnection=bridge.runtime;browserManagerSession=input.sessionId;browserManagerTab=input.tabId??null;
  const manager=new BrowserWindow({parent:window,width:720,height:820,minWidth:480,minHeight:540,title:'浏览器连接 · Naumi',backgroundColor:'#f6f8fc',webPreferences:{preload:path.join(__dirname,'browser-manager-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});browserManager=manager;
  manager.webContents.setWindowOpenHandler(()=>({action:'deny'}));manager.webContents.on('will-navigate',event=>event.preventDefault());manager.on('closed',()=>{if(browserManager===manager){browserManager=null;browserManagerConnection=null;browserManagerSession=null;}});
  await manager.loadFile(path.join(__dirname,'browser-manager.html'));return {opened:true};
 });
 ipcMain.handle('naumi:browser-control',async(e,input)=>{
  const conn=browserManagerConnection,id=browserManagerSession;
  if(!browserManager||e.sender!==browserManager.webContents||e.senderFrame!==browserManager.webContents.mainFrame||e.senderFrame.url!==require('node:url').pathToFileURL(path.join(__dirname,'browser-manager.html')).href||bridge?.runtime!==conn||closing||connecting||maintenanceBlocked())throw Error('BROWSER_MANAGER_INACTIVE');
  const pluginOperation=typeof input?.action==='string'&&input.action.startsWith('plugin-');if(pluginOperation)browserPluginBusy++;
  try{
   let data;
   if(input?.action==='status')data={...conn.status(id),plugins:browserExtensions?.snapshot()};
   else if(['plugin-folder','plugin-package','plugin-builtin'].includes(input?.action)){
    const manager=browserExtensions,managerWindow=browserManager,revision=manager.snapshot().revision;let preview;
    if(input.action==='plugin-builtin')preview=await manager.downloadBuiltin(input.id);
    else{const chosen=await dialog.showOpenDialog(browserManager,{properties:[input.action==='plugin-folder'?'openDirectory':'openFile'],...input.action==='plugin-package'?{filters:[{name:'浏览器插件',extensions:['crx','zip']}]}:{}});if(chosen.canceled)return{ok:true,data:{canceled:true}};preview=manager.preview(chosen.filePaths[0],{directory:input.action==='plugin-folder'});}
    if(browserManager!==managerWindow||browserExtensions!==manager||bridge?.runtime!==conn||!browserManager||closing||connecting||maintenanceBlocked())throw Error('BROWSER_PLUGIN_ACCOUNT_CHANGED');
    const choice=await dialog.showMessageBox(browserManager,{type:'question',buttons:['安装','取消'],defaultId:1,cancelId:1,message:'安装 '+preview.name+' '+preview.version+'？',detail:'申请权限：\n'+preview.permissions.join('\n')+(preview.unsupportedPermissions.filter(p=>!['cookies','downloads','notifications','sessions','webNavigation','declarativeContent'].includes(p)).length?'\n\n当前浏览器部分接口未支持：'+preview.unsupportedPermissions.filter(p=>!['cookies','downloads','notifications','sessions','webNavigation','declarativeContent'].includes(p)).join('、'):'')});
    if(choice.response!==0)return{ok:true,data:{canceled:true}};
    if(browserManager!==managerWindow||browserExtensions!==manager||bridge?.runtime!==conn||closing||connecting||maintenanceBlocked())throw Error('BROWSER_PLUGIN_ACCOUNT_CHANGED');
    data=await manager.install(preview,revision);
   }
   else if(input?.action==='plugin-change'){data=await browserExtensions.change(input.digest,input.change,input.expectedRevision);extensionPopup?.close();extensionPopup=null;}
   else if(input?.action==='plugin-downloads'){const folder=path.join(app.getPath('downloads'),'Naumi');fs.mkdirSync(folder,{recursive:true});const error=await shell.openPath(folder);if(error)throw Error('BROWSER_PLUGIN_FOLDER_FAILED');data={opened:true};}
   else if(input?.action==='plugin-open'){
    const entry=guests.entries(id).find(x=>x.tabId===browserManagerTab)??guests.selected(id);if(!entry)throw Error('BROWSER_PLUGIN_OPEN_PAGE_FIRST');
    const page=browserExtensions.page(input.digest,entry.partition,input.page),popup=new BrowserWindow({parent:window,width:470,height:650,title:page.name,backgroundColor:'#fff',webPreferences:{session:page.session,sandbox:true,contextIsolation:true,nodeIntegration:false}});extensionPopup?.close();extensionPopup=popup;
    popup.webContents.on('will-navigate',(event,url)=>{const target=new URL(url);if(target.protocol!=='chrome-extension:'||target.hostname!==page.id)event.preventDefault();});popup.webContents.setWindowOpenHandler(({url})=>{try{require('./policy.cjs').browserURL(url,settings.url);entry.owner.send('naumi:browser-open',{lease:entry.lease,url});}catch{}return{action:'deny'};});popup.on('closed',()=>{if(extensionPopup===popup)extensionPopup=null;});await popup.loadURL(page.url);data={opened:true};
   }
   else if(input?.action==='extension'){const error=await shell.openPath(conn.exportExtension());if(error)throw Error('BROWSER_EXTENSION_OPEN_FAILED');data={opened:true};}
   else if(input?.action==='pair'){clipboard.writeText(conn.external.pair(id));data={copied:true};}
   else if(input?.action==='sync-from-external'){data=await conn.syncFromExternal(input.tabId);}
   else if(input?.action==='sync-to-external'){data=await conn.syncToExternal(input.tabId);}
   else if(input?.action==='disconnect')data=conn.disconnect(id);
   else if(input?.action==='save')data=conn.vault.save(input);
   else if(input?.action==='remove')data=conn.vault.remove(input.id);
   else throw Error('BROWSER_MANAGER_ACTION_INVALID');
   return {ok:true,data};
  }catch(error){const errors={BROWSER_PLUGIN_ACTION_UNAVAILABLE:'此插件未匹配当前页面。',BROWSER_PLUGIN_UPDATE_REQUIRES_REMOVE:'此插件的其他版本已添加，请先移除旧版本，原插件数据会保留。',BROWSER_PLUGIN_OPEN_PAGE_FIRST:'请先打开当前会话的内置浏览器页面。',BROWSER_PLUGIN_NO_POPUP:'此插件没有弹窗页面。',BROWSER_PLUGIN_NOT_LOADED:'插件尚未在当前页面加载，请启用后重新打开页面。',BROWSER_PLUGIN_REVISION_CHANGED:'插件列表已更新，请刷新后操作。',BROWSER_PLUGIN_PACKAGE_CHANGED:'插件文件校验不一致，原配置已保留。',BROWSER_PLUGIN_CRX_SIGNATURE_INVALID:'插件签名校验失败。',BROWSER_PLUGIN_LOAD_FAILED:'插件加载失败。',BROWSER_PLUGIN_ACCOUNT_CHANGED:'账号已切换，本次插件操作已停止。',EXTERNAL_BROWSER_TAB_NOT_FOUND:'未找到该外部标签页，请确认扩展仍处于连接状态。',EXTERNAL_BROWSER_DISCONNECTED_NO_REPLAY:'外部浏览器连接已断开，请重新在扩展中连接标签页。',EXTERNAL_BROWSER_TIMEOUT_NO_REPLAY:'等待外部浏览器响应超时，请重试。',EXTERNAL_BROWSER_SYNC_FAILED:'同步登录态失败，请确认目标页面仍处于打开状态。'};return {ok:false,error:errors[error.message]??((typeof input?.action==='string'&&input.action.startsWith('plugin-'))?'插件操作未完成，请检查扩展包格式与连接状态。':'操作未完成，请检查网站地址、系统加密存储或连接状态。')};}finally{if(pluginOperation)browserPluginBusy--;}
 });
 ipcMain.handle('naumi:browser-acquire',async(e,workspace)=>{trusted(e);const active=guests,manager=browserExtensions,reservation=active.acquire(e.sender,workspace);try{await active.prepareLegacyMigration?.(reservation.legacyPartition);await manager?.prepare(reservation.partition);await active.prepareCollaborationPartition?.(reservation.partition);trusted(e);if(active!==guests||manager!==browserExtensions)throw Error('BROWSER_PLUGIN_ACCOUNT_CHANGED');return {lease:reservation.lease,partition:reservation.partition};}catch(error){await active.release(e.sender,reservation.lease);throw error;}});
 ipcMain.handle('naumi:browser-plugin-result',(e,value)=>{trusted(e);return guests.pluginResult(e.sender,value);});
 ipcMain.handle('naumi:browser-tool-open-result',(e,value)=>{trusted(e);return guests.toolOpenResult(e.sender,value);});
 ipcMain.handle('naumi:browser-release',(e,lease)=>{trusted(e);return guests.release(e.sender,lease);});
 ipcMain.handle('naumi:browser-bind',(e,value)=>{trusted(e);return guests.bind(e.sender,value);});
 ipcMain.handle('naumi:retry',e=>{if(e.sender!==window.webContents||e.senderFrame!==window.webContents.mainFrame)throw Error('INVALID_DESKTOP_SENDER');void boot();});
 ipcMain.handle('naumi:update-state',e=>{if(e.sender!==window.webContents||e.senderFrame!==window.webContents.mainFrame)throw Error('INVALID_DESKTOP_SENDER');return updates?updates.snapshot():{enabled:false,status:'disabled',currentVersion:app.getVersion(),version:null,notes:'',progress:null,error:null};});
 ipcMain.handle('naumi:runtime-info',e=>{ownFrame(e);return {clientVersion:app.getVersion(),backendMode:settings?.isolated||settings?.linkedService?'managed':'external',backendURL:settings?.url??null};});
 ipcMain.handle('naumi:update-check',async e=>{if(e.sender!==window.webContents||e.senderFrame!==window.webContents.mainFrame)throw Error('INVALID_DESKTOP_SENDER');return updates?updates.check():{ok:false,error:'UPDATE_FEED_UNCONFIGURED'};});
 ipcMain.handle('naumi:update-install',async e=>{if(e.sender!==window.webContents||e.senderFrame!==window.webContents.mainFrame)throw Error('INVALID_DESKTOP_SENDER');return updates?updates.install():{ok:false,error:'UPDATE_FEED_UNCONFIGURED'};});
 const legacyEnterpriseConnection=()=>legacyEnterpriseConnectionAllowed({isolated:settings?.isolated,middlePlatformModels,authMode:identityRuntime?.active?.user?.authMode});
 ipcMain.handle('naumi:connection-state',e=>{if(!localPage(e,['connect.html','startup.html']))trusted(e);const canResume=Boolean(identityRuntime?.active);if(!legacyEnterpriseConnection())return {available:false,canResume};return {available:true,canResume,...workspaceSummary(identityUserData??app.getPath('userData'))};});
 ipcMain.handle('naumi:connection-settings',async e=>{
  if(!localPage(e,['startup.html']))trusted(e);if(!legacyEnterpriseConnection())return {ok:false,error:'WORKSPACE_SETTINGS_UNAVAILABLE'};if(booting||connecting)return {ok:false,error:'WORKSPACE_SETTINGS_BUSY'};
  try{if((bridge?.runtime.queues.size??0)>0)throw Error('WORKSPACE_OPERATIONS_IN_FLIGHT');if(backend?.owned){const r=require('./profile.cjs').runtimeReceipt(settings.home,settings.identity.id);if(!r||r.pid===null||isAlive(r.pid))await assertWorkspaceIdle(settings,(url,options)=>primarySession.fetch(url,options));}}
  catch(error){const code=/^WORKSPACE_[A-Z_]+$/.test(error.message)?error.message:'WORKSPACE_ACTIVITY_UNKNOWN';if(process.env.NAUMI_TEST_HIDDEN!=='1')await dialog.showMessageBox(window,{type:'info',buttons:['返回工作台'],message:code==='WORKSPACE_RUNNING_TASKS'?'请先停止当前工作区的运行任务':'当前操作状态未确认，请稍后重试'});return {ok:false,error:code};}
  editingConnection=true;if(login&&!login.isDestroyed())login.destroy();await window.loadFile(path.join(__dirname,'connect.html'));return {ok:true};
 });
 ipcMain.handle('naumi:connection-cancel',e=>{if(!localPage(e,['connect.html']))throw Error('INVALID_DESKTOP_SENDER');connectionFlight?.abort();return {ok:true};});
 ipcMain.handle('naumi:connection-resume',e=>{if(!localPage(e,['connect.html'])||!(settings?.isolated||identityRuntime?.active))throw Error('INVALID_DESKTOP_SENDER');if(connecting||booting)return {ok:false,error:'WORKSPACE_SETTINGS_BUSY'};void showStartup().then(()=>boot());return {ok:true};});
 ipcMain.handle('naumi:enterprise-connect',async(e,origin)=>{
  if(!localPage(e,['connect.html'])||!legacyEnterpriseConnection())throw Error('INVALID_DESKTOP_SENDER');
  if(connecting||booting)return {ok:false,error:'WORKSPACE_SETTINGS_BUSY'};connecting=true;connectionFlight=new AbortController();
  try{
   const checked=await verifyConnection(origin,(url,options)=>primarySession.fetch(url,options),{signal:connectionFlight.signal});
   const state=workspaceSummary(identityUserData??app.getPath('userData')),changed=state.configured&&state.origin!==checked.origin;
   if(changed){
    if((enterprise?.running??0)>0||(middlePlatform?.running??0)>0||market.running>0||accountModels.running>0||browserPluginBusy>0||cloud.running>0||cloudBusy>0||(bridge?.runtime.queues.size??0)>0)throw Error('WORKSPACE_OPERATIONS_IN_FLIGHT');
    if(backend?.owned){const r=require('./profile.cjs').runtimeReceipt(settings.home,settings.identity.id);if(!r||r.pid===null||isAlive(r.pid))await assertWorkspaceIdle(settings,(url,options)=>primarySession.fetch(url,options));connectionFlight.signal.throwIfAborted();await stopBackend(backend);backend=null;}
    else {const r=require('./profile.cjs').runtimeReceipt(settings.home,settings.identity.id);if(r&&(r.pid===null||isAlive(r.pid)))throw Error('WORKSPACE_BACKEND_STOP_REQUIRED');}
    await bridge?.close();bridge=null;
   }
   connectionFlight.signal.throwIfAborted();selectWorkspace(identityUserData??app.getPath('userData'),checked.origin);
   if(changed){settings=localSettings(accountApp(),{platformPreview,resourcesPath:resources});enterprise=null;}
   loginAfterBoot=true;void showStartup().then(()=>boot());return {ok:true};
  }catch(error){return {ok:false,error:connectionFlight.signal.aborted?'ENTERPRISE_CONNECTION_CANCELLED':/^(ENTERPRISE|WORKSPACE)_[A-Z_]+$/.test(error.message)?error.message:'ENTERPRISE_CONNECTION_UNAVAILABLE'};}
  finally{connecting=false;connectionFlight=null;}
 });
 ipcMain.handle('naumi:identity-state',e=>{if(!accountPage(e))trusted(e);return identityRuntime?.status()??{available:false};});
 ipcMain.handle('naumi:cloud',async(e,input)=>{
  if(!accountPage(e))throw Error('INVALID_DESKTOP_SENDER');
  if(!identityRuntime?.active)return{ok:false,error:'CLOUD_LOGIN_REQUIRED'};
  if(!input||Object.keys(input).some(k=>!['action','id'].includes(k))||!['list','backup','download'].includes(input.action)||cloudBusy)return{ok:false,error:'CLOUD_BUSY'};
  const active=identityRuntime.active;cloudBusy++;
  try{
   const backup=new CloudBackup({root:active.root,cloud,identity:()=>identityRuntime?.active,readLocal:async endpoint=>{if(!settings)throw Error('CLOUD_WORKSPACE_REQUIRED');const response=await primarySession.fetch(settings.url+endpoint,{credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)});if(!response.ok)throw Error('CLOUD_LOCAL_RESPONSE_INVALID');const raw=await response.text();if(Buffer.byteLength(raw)>2*1024*1024)throw Error('CLOUD_LOCAL_RESPONSE_TOO_LARGE');return JSON.parse(raw);}});
   if(input.action==='list')return{ok:true,result:await backup.list()};
   if(input.action==='backup'){if(!settings)throw Error('CLOUD_WORKSPACE_REQUIRED');await assertWorkspaceIdle(settings,(url,options)=>primarySession.fetch(url,options));return{ok:true,result:await backup.backup()};}
   const value=await backup.download(input.id);const chosen=await dialog.showSaveDialog(window,{defaultPath:'Naumi-backup-'+input.id+'.json',filters:[{name:'Naumi 数据副本',extensions:['json']}]});if(chosen.canceled)return{ok:true,canceled:true};if(identityRuntime.active!==active)throw Error('CLOUD_ACCOUNT_CHANGED');fs.writeFileSync(chosen.filePath,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});return{ok:true,saved:true};
  }catch(error){return{ok:false,error:/^(CLOUD|MARKET|WORKSPACE)_[A-Z_]+$/.test(error.message)?error.message:'CLOUD_UNAVAILABLE'};}finally{cloudBusy--;}
 });
 ipcMain.handle('naumi:creation',async(e,input)=>{
  if(!accountPage(e)){if(input?.action==='state')trusted(e);else throw Error('INVALID_DESKTOP_SENDER');}if(!identityRuntime?.active)return {ok:false,error:'CREATION_LOGIN_REQUIRED'};
  if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['action','token','workspace'].includes(k))||!['state','save','disconnect','open'].includes(input.action))return {ok:false,error:'CREATION_INPUT_INVALID'};
  let ticket=null,acquired=false,previous=null,changed=false;
  try{
   if(input.action==='state')return {ok:true,...creation.state()};
   if(input.action==='open'){await shell.openExternal(identityRuntime.active.origin+'/account/agent');return {ok:true};}
   if(connecting||closing||booting)throw Error('CREATION_BUSY');
   connecting=true;acquired=true;await assertAccountIdle();
   if(backend?.owned){ticket=randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','');await performMaintenance('quiesce',ticket,{accountTransition:true});}
   previous=creation.snapshot();
   if(backend)await creationControl('disconnect');
   changed=true;
   await creation.release();
   if(input.action==='save')await creation.save({token:input.token,workspace:input.workspace});else await creation.disconnect();
   if(settings&&settings.isolated){await creation.activate(settings.home);if(backend)await creationControl('refresh');}
   return {ok:true,...creation.state()};
  }catch(error){if(changed&&previous){try{await creation.restore(previous);if(settings?.isolated){await creation.activate(settings.home);if(backend)await creationControl('refresh');}}catch{return {ok:false,error:'CREATION_RECOVERY_REQUIRED'};}}return {ok:false,error:/^CREATION_[A-Z_]+$/.test(error.message)?error.message:'CREATION_TRANSITION_FAILED'};}
  finally{if(ticket)await performMaintenance('resume',ticket).catch(()=>{});if(acquired)connecting=false;}
 });
 ipcMain.handle('naumi:identity-register',async(e,value)=>{
  if(!accountPage(e)||!identityRuntime)throw Error('INVALID_DESKTOP_SENDER');
  try{const origin=identityOrigin(value||identityRuntime.origin());if(identityRuntime.managedOrigin&&origin!==identityRuntime.managedOrigin)throw Error('IDENTITY_MANAGED_ORIGIN');await shell.openExternal(origin+'/');return {ok:true};}
  catch(error){return {ok:false,error:/^IDENTITY_[A-Z_]+$/.test(error.message)?error.message:'IDENTITY_UNAVAILABLE'};}
 });
 const identityErrorPayload=error=>{
  const code=/^(IDENTITY|LEGACY_PROFILE)_[A-Z_]+$/.test(error?.message)?error.message:'IDENTITY_UNAVAILABLE';
  const out={ok:false,error:code};
  if(typeof error?.detail==='string'&&error.detail)out.detail=error.detail;
  if(error?.mfa&&typeof error.mfa==='object')out.mfa=error.mfa;
  if(error?.captcha&&typeof error.captcha==='object')out.captcha=error.captcha;
  if(Number.isSafeInteger(error?.retryAfterSeconds)&&error.retryAfterSeconds>0)out.retryAfterSeconds=error.retryAfterSeconds;
  if(error?.mfaSessionExpired===true)out.mfaSessionExpired=true;
  return out;
 };
 ipcMain.handle('naumi:identity-login',async(e,input)=>{
  if(!accountPage(e)||!identityRuntime)throw Error('INVALID_DESKTOP_SENDER');
  if(booting||connecting||closing)return {ok:false,error:'IDENTITY_BUSY'};
  connecting=true;
  try{await identityRuntime.login(input);settings=null;identityUserData=identityRuntime.active.root;void showStartup().then(()=>boot());return {ok:true};}
  catch(error){return identityErrorPayload(error);}
  finally{connecting=false;}
 });
 ipcMain.handle('naumi:identity-mfa-verify',async(e,input)=>{
  if(!accountPage(e)||!identityRuntime)throw Error('INVALID_DESKTOP_SENDER');
  if(booting||connecting||closing)return {ok:false,error:'IDENTITY_BUSY'};
  connecting=true;
  try{await identityRuntime.verifyMfa(input);settings=null;identityUserData=identityRuntime.active.root;void showStartup().then(()=>boot());return {ok:true};}
  catch(error){return identityErrorPayload(error);}
  finally{connecting=false;}
 });
 ipcMain.handle('naumi:identity-mfa-resend',async e=>{
  if(!accountPage(e)||!identityRuntime)throw Error('INVALID_DESKTOP_SENDER');
  if(booting||connecting||closing)return {ok:false,error:'IDENTITY_BUSY'};
  connecting=true;
  try{const data=await identityRuntime.resendMfa();return {ok:true,...data};}
  catch(error){return identityErrorPayload(error);}
  finally{connecting=false;}
 });
 ipcMain.handle('naumi:identity-mfa-cancel',e=>{
  if(!accountPage(e)||!identityRuntime)throw Error('INVALID_DESKTOP_SENDER');
  identityRuntime.cancelMfa();
  return {ok:true};
 });
 ipcMain.handle('naumi:identity-open',async e=>{
  if(!localPage(e,['startup.html']))trusted(e);
  if(!identityRuntime)return {ok:false,error:'IDENTITY_UNAVAILABLE'};
  if(booting||connecting||closing||maintenanceBlocked())return {ok:false,error:'WORKSPACE_SETTINGS_BUSY'};
  try{await assertAccountIdle();editingConnection=true;if(login&&!login.isDestroyed())login.destroy();await window.loadFile(path.join(__dirname,'identity.html'));return {ok:true};}
  catch(error){const code=/^(WORKSPACE|INSTALL)_[A-Z_]+$/.test(error.message)?error.message:'WORKSPACE_ACTIVITY_UNKNOWN';if(process.env.NAUMI_TEST_HIDDEN!=='1')await dialog.showMessageBox(window,{type:'info',buttons:['返回工作台'],message:'请先结束当前运行任务和操作，再管理账号'});return {ok:false,error:code};}
 });
 ipcMain.handle('naumi:identity-resume',e=>{if(!accountPage(e)||!identityRuntime?.active)throw Error('INVALID_DESKTOP_SENDER');void showStartup().then(()=>boot());return {ok:true};});
 ipcMain.handle('naumi:identity-dismiss-legacy',e=>{if(!accountPage(e)||!identityRuntime?.active)throw Error('INVALID_DESKTOP_SENDER');identityRuntime.dismissStandaloneLegacy();void showStartup().then(()=>boot());return {ok:true};});
 ipcMain.handle('naumi:identity-migrate-legacy',async(e,input)=>{
  if(!accountPage(e)||!identityRuntime?.active)throw Error('INVALID_DESKTOP_SENDER');
  if(connecting||booting||closing)return {ok:false,error:'IDENTITY_BUSY'};
  connecting=true;let ticket=null;
  try{
   await assertAccountIdle();
   if(backend?.owned){ticket=randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','');await performMaintenance('quiesce',ticket,{accountTransition:true});await stopBackend(backend);backend=null;}
   extensionPopup?.close();browserManager?.close();await browserExtensions?.close();browserExtensions=null;if(guests)guests.extensions=null;
   await bridge?.close();bridge=null;await creation.release();await cleanupCollaboration({logoutRemote:false});mpRealtime?.stop();mpRealtime=null;middlePlatform?.disconnect();middlePlatform=null;
   const {active,result}=identityRuntime.migrateStandaloneLegacy(input?.legacyProfileId);
   enterprise=null;settings=null;identityUserData=active.root;maintenanceTicket=null;maintenanceUntil=0;
   void showStartup().then(()=>boot());
   return {ok:true,migratedFrom:result.sourceEmail,copiedSessions:result.mergeResult?.copiedSessions??0};
  }catch(error){
   if(ticket&&backend?.owned)await performMaintenance('resume',ticket).catch(()=>{});
   return {ok:false,error:/^(IDENTITY|LEGACY_PROFILE|WORKSPACE|INSTALL|BACKEND)_[A-Z_]+$/.test(error.message)?error.message:'IDENTITY_UNAVAILABLE'};
  }finally{connecting=false;}
 });
 ipcMain.handle('naumi:identity-logout',async e=>{
  if(!accountPage(e)||!identityRuntime)throw Error('INVALID_DESKTOP_SENDER');if(connecting||booting||closing)return {ok:false,error:'IDENTITY_BUSY'};
  connecting=true;let ticket=null;
  try{
   await assertAccountIdle();
   if(backend?.owned){ticket=randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','');await performMaintenance('quiesce',ticket,{accountTransition:true});await stopBackend(backend);backend=null;}
   extensionPopup?.close();browserManager?.close();await browserExtensions?.close();browserExtensions=null;if(guests)guests.extensions=null;
   const collabOrigin=collabSso?.origin||enterprise?.origin||settings?.enterpriseOrigin||null;
   await cleanupCollaboration({logoutRemote:true});
   await guests?.reset({hostURL:settings?.url??'http://127.0.0.1:3080',account:'signed-out-'+randomUUID(),collaborationOrigin:collabOrigin});await bridge?.close();bridge=null;
   await creation.release();accountModels.clearCache(identityRuntime?.active?.root);stopKeepalive();mpRealtime?.stop();mpRealtime=null;middlePlatform?.disconnect();middlePlatform=null;await primarySession.clearStorageData();await primarySession.clearCache();const result=await identityRuntime.logout();
   enterprise=null;settings=null;identityUserData=null;maintenanceTicket=null;maintenanceUntil=0;trayController?.refresh();return {ok:true,...result};
  }catch(error){if(ticket&&backend?.owned)await performMaintenance('resume',ticket).catch(()=>{});return {ok:false,error:/^(IDENTITY|WORKSPACE|INSTALL|BACKEND)_[A-Z_]+$/.test(error.message)?error.message:'IDENTITY_UNAVAILABLE'};}
  finally{connecting=false;}
 });
 ipcMain.handle('naumi:enterprise-login',e=>{trusted(e);openEnterpriseLogin();return {ok:true};});
 ipcMain.handle('naumi:background-state',e=>{if(!accountPage(e))trusted(e);return currentBackgroundState();});
 ipcMain.handle('naumi:background-update',(e,patch)=>{
  trusted(e);
  if(!patch||typeof patch!=='object')throw Error('BACKGROUND_CONFIG_INVALID');
  const nextPatch={};
  if(typeof patch.keepRunningInBackground==='boolean')nextPatch.keepRunningInBackground=patch.keepRunningInBackground;
  if(typeof patch.autoStart==='boolean')nextPatch.autoStart=patch.autoStart;
  bgConfig=saveBackgroundConfig(app.getPath('userData'),nextPatch);
  if(typeof nextPatch.autoStart==='boolean')syncAutoStart(app,bgConfig.autoStart);
  trayController?.refresh();
  return currentBackgroundState();
 });
 ipcMain.handle('naumi:background-quit',e=>{trusted(e);quitCompletely();return {ok:true};});
 ipcMain.handle('naumi:middle-platform',async(e,input)=>{
  if(!localPage(e,['identity.html','connect.html','startup.html']))trusted(e);
  if(maintenanceBlocked())return {ok:false,error:'INSTALL_MAINTENANCE_ACTIVE'};
  try{
   if(input?.action==='realtime-state'){
    return {ok:true,data:mpRealtime?.state()??{status:'disconnected',deviceId:settings?.accountModels?.deviceId??null,deviceName:os.hostname(),recentTasks:[]}};
   }
   if(input?.action==='realtime-reconnect'){
    trusted(e);
    if(mpRealtime)mpRealtime.reconnectNow();
    else startRealtimeIfNeeded();
    return {ok:true,data:mpRealtime?.state()??{status:'disconnected',deviceId:settings?.accountModels?.deviceId??null,deviceName:os.hostname(),recentTasks:[]}};
   }
   if(input?.action==='open-portal'){
    trusted(e);
    const portalOrigin=identityRuntime?.active?.origin||middlePlatform?.state()?.origin||MIDDLE_PLATFORM_IDENTITY_ORIGIN;
    await shell.openExternal(portalOrigin);
    return {ok:true,data:{opened:true,origin:portalOrigin}};
   }
   if(input?.action==='devices'){
    trusted(e);
    return {ok:true,data:await middlePlatformOpenApi('GET','/api/open/desktop/devices')};
   }
   if(input?.action==='remote-tasks'){
    trusted(e);
    const limit=Math.max(1,Math.min(50,Number(input?.limit)||20));
    return {ok:true,data:await middlePlatformOpenApi('GET',`/api/open/desktop/remote-tasks?limit=${limit}`)};
   }
   if(input?.action==='remote-dispatch'){
    trusted(e);
    const prompt=typeof input?.prompt==='string'?input.prompt.trim():'';
    if(!prompt||prompt.length>4000)throw Error('MIDDLE_PLATFORM_PROMPT_INVALID');
    const targetDeviceId=typeof input?.targetDeviceId==='string'&&input.targetDeviceId.trim()?input.targetDeviceId.trim():(mpRealtime?.deviceId||undefined);
    return {ok:true,data:await middlePlatformOpenApi('POST','/api/open/desktop/remote-tasks',{targetDeviceId,prompt,source:'DESKTOP_UI'})};
   }
   if(input?.action==='connect'||input?.action==='disconnect')trusted(e);
   if(['colleagues','local-skills','installed-shared-skills','skill-share-preview','skill-share-send','skill-shares-inbox','skill-shares-outbox','skill-share-accept','skill-share-reject','skill-share-cancel'].includes(input?.action))trusted(e);
   if(!middlePlatform)return {ok:false,error:'MIDDLE_PLATFORM_UNAVAILABLE'};
   if(['profile','login-ready','login-preview','login-confirm'].includes(input?.action))trusted(e);
   if(input?.action==='login-ready')return {ok:true,data:!!loginTicket&&loginTicket.expires>Date.now()};
   if(input?.action==='login-preview'){
    const ticket=loginTicket;loginTicket=null;
    if(!ticket||ticket.expires<=Date.now())throw Error('MIDDLE_PLATFORM_TICKET_INVALID');
    return {ok:true,data:await middlePlatform.previewLogin(input.origin,ticket.value)};
   }
   if(input?.action==='disconnect')loginTicket=null;
   const data=input?.action==='profile'?await middlePlatform.profile():
    input?.action==='login-confirm'?await middlePlatform.confirmLogin(input.id):await middlePlatform.perform(input);
   if(['connect','login-confirm'].includes(input?.action)&&data?.connected)middlePlatform.startHeartbeatLoop(60000);
   return {ok:true,data};
  }catch(error){
   return {ok:false,error:/^MIDDLE_PLATFORM_[A-Z_0-9]+$/.test(error.message)?error.message:'MIDDLE_PLATFORM_REQUEST_FAILED'};
  }
 });
 ipcMain.handle('naumi:collaboration',async(e,input)=>{
  if(!localPage(e,['identity.html','connect.html','startup.html']))trusted(e);
  if(maintenanceBlocked())return {ok:false,error:'INSTALL_MAINTENANCE_ACTIVE'};
  try{
   const action=input?.action;
   if(action==='state'){
    return {ok:true,data:currentCollaborationState()};
   }
   trusted(e);
   if(action==='open'){
    const data=await openCollaborationInBrowser(typeof input?.href==='string'?input.href:'/');
    return {ok:true,data};
   }
   if(action==='manual-login'){
    if(!enterprise||!settings?.enterpriseOrigin)throw Error('COLLABORATION_UNAVAILABLE');
    openEnterpriseLogin();
    return {ok:true,data:{opened:true}};
   }
   if(action==='reconnect'){
    if(!collabSso)throw Error('COLLABORATION_UNAVAILABLE');
    const ok=await collabSso.ensureAuthenticated({reason:'manual',force:true});
    if(ok&&!closing&&!connecting){
     enterprise?.business?.invalidateCache?.();
     await guests?.prepareCollaborationPartitions?.().catch(()=>{});
     collabWatcher?.reconnectNow();
    }
    return {ok:true,data:collabSso.state()};
   }
   if(action==='update-prefs'){
    if(typeof input?.notificationsEnabled!=='boolean')throw Error('COLLABORATION_PREFS_INVALID');
    const wasEnabled=collabPrefs?.notificationsEnabled!==false;
    collabPrefs=saveCollaborationPrefs(app.getPath('userData'),{notificationsEnabled:input.notificationsEnabled});
    collabSso?.setNotificationsEnabled(collabPrefs.notificationsEnabled);
    if(!wasEnabled&&collabPrefs.notificationsEnabled&&collabWatcher){
     collabWatcher.resetBaseline();
     if(collabWatcher.status()==='connected')void collabWatcher.seedBaseline().catch(()=>{});
    }
    return {ok:true,data:currentCollaborationState()};
   }
   throw Error('COLLABORATION_ACTION_INVALID');
  }catch(error){
   return {ok:false,error:/^COLLABORATION_[A-Z_0-9]+$/.test(error.message)?error.message:'COLLABORATION_REQUEST_FAILED'};
  }
 });
 ipcMain.handle('naumi:turn-notify',async(event,input)=>{
  if(event.sender!==window?.webContents||closing)return {ok:false};
  if(process.env.NAUMI_TEST==='1'&&process.env.NAUMI_TEST_NOTIFICATIONS!=='1')return {ok:true,suppressed:true};
  if(typeof Notification!=='function'||!Notification.isSupported?.())return {ok:false,reason:'UNSUPPORTED'};
  const title=typeof input?.title==='string'?input.title.trim().slice(0,120):'Naumi 提醒';
  const body=typeof input?.body==='string'?input.body.trim().slice(0,240):'';
  const sessionId=typeof input?.sessionId==='string'?input.sessionId.trim().slice(0,160):'';
  if(!title)return {ok:false,reason:'INVALID'};
  try{
   const n=new Notification({title,body,icon:path.join(__dirname,'assets/naumi.ico')});
   n.on('click',()=>{
    showMainWindow();
    if(sessionId&&window&&!window.isDestroyed()){
     window.webContents.send('naumi:notification-focus',{sessionId});
    }
   });
   n.show();
   return {ok:true};
  }catch{
   return {ok:false,reason:'NOTIFY_FAILED'};
  }
 });
 skydiveOverlay=createSkydiveOverlay({
  BrowserWindow,
  screen,
  globalShortcut,
  ipcMain,
  iconPath:icon,
  showMainWindow,
  getBackendFetch:()=>{
   if(!settings?.url||!primarySession?.fetch)return null;
   return (endpoint,opts={})=>primarySession.fetch(settings.url+endpoint,{
    credentials:'include',
    cache:'no-store',
    redirect:'error',
    signal:AbortSignal.timeout(10000),
    ...opts,
   });
  },
 });
 skydiveOverlay.registerIpc();
 skydiveOverlay.registerShortcuts();
 ipcMain.handle('naumi:skydive-overlay',async(event,input)=>{
  trusted(event);
  const action=input?.action;
  if(action==='toggle')return {ok:true,...skydiveOverlay.toggle()};
  if(action==='show')return {ok:true,...skydiveOverlay.show({focusInput:true})};
  if(action==='hide')return {ok:true,...skydiveOverlay.hide()};
  if(action==='state')return {ok:true,...skydiveOverlay.status()};
  if(action==='pause')return skydiveOverlay.triggerEmergencyStop(input?.reason||'user');
  return {ok:false,error:'SKYDIVE_ACTION_INVALID'};
 });
 await showStartup();
 if(process.env.NAUMI_TEST_HIDDEN!=='1'&&!backgroundLaunch){
  if(updatedLaunch){
   updatedRevealTimer=setTimeout(()=>{updatedRevealTimer=null;showMainWindow();},18000);
   if(updatedRevealTimer.unref)updatedRevealTimer.unref();
  }else window.show();
 }
 await boot();
}).catch(error=>{if(rollbackComponent())return;console.error('NAUMI_DESKTOP_START_FAILED',error.message);app.quit();});
quitGate=createQuitGate({shutdown:async()=>{try{if(updatedRevealTimer){clearTimeout(updatedRevealTimer);updatedRevealTimer=null;}skydiveOverlay?.destroy();skydiveOverlay=null;stopKeepalive();stopPowerWatch?.();stopPowerWatch=null;collabWatcher?.stop();collabWatcher=null;mpRealtime?.stop();mpRealtime=null;trayController?.destroy();trayController=null;middlePlatform?.stopHeartbeatLoop();connectionFlight?.abort();if(login&&!login.isDestroyed()){login.webContents.stop();login.destroy();}await guests?.flush();await primarySession?.cookies.flushStore();await enterprise?.session.cookies.flushStore();await identityRuntime?.client?.session?.cookies?.flushStore();}finally{await bridge?.close();await stopBackend(backend);await creation.release();}},onReady:()=>app.quit(),onError:()=>app.exit(1)});
app.on('before-quit',event=>{forceQuit=true;closing=true;quitGate.beforeQuit(event);});
app.on('window-all-closed',()=>{if(forceQuit||!bgConfig?.keepRunningInBackground||process.env.NAUMI_TEST==='1')app.quit();});
}
async function showStartup(error=''){
 if(closing||!window||window.isDestroyed())return;
 await window.loadFile(path.join(__dirname,'startup.html'),{query:error?{error}:{}});
 if(error&&!backgroundLaunch)showMainWindow();
}
function setStartupStage(text){
 if(closing||!window||window.isDestroyed())return;
 try{window.webContents.send('naumi:startup-stage',text);}catch{}
}
async function boot(){
 if(booting||closing||connecting||maintenanceBlocked())return;booting=true;
 try{
  setStartupStage('正在验证企业中台账号…');
  if(!settings){
   const candidate=localSettings(app,{platformPreview,resourcesPath:resources});
   if(candidate.isolated||app.isPackaged||process.env.NAUMI_IDENTITY_ORIGIN){
    identityRuntime??=new IdentityRuntime({userData:app.getPath('userData'),sessionFor:name=>session.fromPartition(name),managedOrigin:process.env.NAUMI_IDENTITY_ORIGIN??(app.isPackaged?DEFAULT_IDENTITY_ORIGIN:''),legacyHome:candidate.isolated?undefined:candidate.home,authMode:middlePlatformModels?'middle-platform':'canvas',safeStorage});
    const active=await identityRuntime.restore();
    if(!active){await window.loadFile(path.join(__dirname,'identity.html'));if((backgroundLaunch||updatedLaunch)&&process.env.NAUMI_TEST_HIDDEN!=='1')showMainWindow();return;}
    if(candidate.isolated&&identityRuntime.status().legacyMigrationPrompt){await window.loadFile(path.join(__dirname,'identity.html'));if((backgroundLaunch||updatedLaunch)&&process.env.NAUMI_TEST_HIDDEN!=='1')showMainWindow();return;}
    identityUserData=active.root;
    if(candidate.isolated)settings=platformPreview?localSettings(accountApp(),{platformPreview,resourcesPath:resources}):localSettings(accountApp(),{resourcesPath:resources});else settings=candidate;
   }else settings=candidate;
  }
  if(settings.isolated||settings.linkedService||settings.linkedServiceCandidate){
   if(settings.isolated)installerState.registerProfile(path.resolve(process.resourcesPath,'..'),identityUserData??app.getPath('userData'));
   const connection=enterpriseConnection({home:settings.home,packaged:app.isPackaged,identityOrigin:identityRuntime?.active?.origin??'',configuredOrigin:process.env.NAUMI_ENTERPRISE_ORIGIN});
   if(!connection&&!identityRuntime?.active){await window.loadFile(path.join(__dirname,middlePlatformModels?'identity.html':'connect.html'));if(updatedLaunch&&!backgroundLaunch)showMainWindow();return;}
   settings.enterpriseOrigin=connection?.origin??'';
   if(connection&&!enterprise){const enterpriseBrowser=session.fromPartition('persist:naumi-enterprise-'+(identityRuntime?.active?.profileId??'legacy')+'-'+require('node:crypto').createHash('sha256').update(connection.origin).digest('hex'));const contract=require(path.join(require('./backend.cjs').enterprisePlugin(settings.releaseRoot??settings.root),'business-contract.cjs'));enterprise=new EnterpriseSession({origin:connection.origin,session:enterpriseBrowser,business:new BusinessSession({origin:connection.origin,session:enterpriseBrowser,root:path.join(settings.home,'naumi/business-private'),safeStorage,contract,ensureAuthenticated:({reason,signal}={})=>collabSso?collabSso.ensureAuthenticated({reason,signal}):Promise.resolve(false)})});}
  }
  if(identityRuntime?.active&&identityRuntime.active.user?.authMode!=='middle-platform'&&settings.isolated)await creation.activate(settings.home);
  if(settings.linkedService)installerState.registerProfile(path.resolve(process.resourcesPath,'..'),app.getPath('userData'));
  const modelManifestPath=path.join(settings.releaseRoot??settings.root,'runtime-manifest.json'),modelManifest=fs.existsSync(modelManifestPath)?JSON.parse(fs.readFileSync(modelManifestPath)):{};
  settings.bundledModels=!!modelManifest.bundledModels;
  settings.platformText=platformEdition.isPlatformEdition(modelManifest,settings.releaseRoot??settings.root);
  if(platformPreview&&(!settings.platformText||!settings.isolated))throw Error('PLATFORM_TEXT_ISOLATION_REQUIRED');
  setStartupStage('正在同步动态模型配置…');
  try{
   settings.accountModels=!settings.platformText&&!settings.bundledModels&&identityRuntime?.active?await accountModels.bootstrap({force:true,allowGraceFallback:true,fastFallback:true}):null;
  }catch(err){
   if(identityRuntime?.active?.user?.authMode==='middle-platform'&&['ACCOUNT_MODEL_LOGIN_REQUIRED','ACCOUNT_MODEL_ACCOUNT_DISABLED'].includes(err.message)){
    await identityRuntime.logout().catch(()=>{});
    identityRuntime.error=err.message;
    settings=null;identityUserData=null;
    await window.loadFile(path.join(__dirname,'identity.html'));
    if(updatedLaunch&&!backgroundLaunch)showMainWindow();
    return;
   }
   throw err;
  }
  setStartupStage('正在启动本地工作引擎…');
  const nextBackend=settings.linkedServiceCandidate?await require('./linked-service-migration.cjs').adopt(settings,{ensureBackend,stopBackend,launchFromLog:require('./backend.cjs').launchFromLog}):await ensureBackend(settings);
  if(settings.linkedService)installerState.registerProfile(path.resolve(process.resourcesPath,'..'),app.getPath('userData'));
  backend=backend?.owned&&!nextBackend.owned&&backend.child.exitCode===null&&backend.child.signalCode===null?{...nextBackend,owned:true,child:backend.child}:nextBackend;
  const account=identityRuntime?.active?'identity-'+identityRuntime.active.profileId+'-'+settings.workspaceId:!settings.isolated||settings.workspaceId==='default'?'local':'enterprise-'+settings.workspaceId;
  const pluginsRoot=path.join(identityRuntime?.active?.root??settings.home,'browser-plugins');
  if(browserExtensions?.root!==path.resolve(pluginsRoot)){extensionPopup?.close();browserManager?.close();await browserExtensions?.close();browserExtensions=new BrowserExtensions({root:pluginsRoot,builtinRoot:path.join(settings.releaseRoot??settings.root,'defaults/browser-extensions'),executionRoot:path.join(app.getPath('userData'),'extension-runtime'),sessionFor:partition=>session.fromPartition(partition),apiFactory:(session,root)=>new ExtensionAPI({session,root,hostURL:()=>guests?.hostURL??settings.url,openTab:(entry,details)=>guests.pluginOpen(entry,details),focusTab:entry=>guests.pluginFocus(entry),closeTab:entry=>guests.pluginClose(entry)})});}
  if(!guests){guests=new Guests({hostURL:settings.url,account,userData:app.getPath('userData'),timeout:process.env.NAUMI_TEST==='1'?Number(process.env.NAUMI_TEST_TIMEOUT??30000):30000,middlePlatformAuth:()=>{const cur=identityRuntime?.active,tok=cur?.user?.authMode==='middle-platform'?identityRuntime.client?.getToken?.():null;return cur&&tok?{origin:cur.origin,token:tok}:null;},collaborationAuth:()=>{const origin=collabSso?.origin||enterprise?.origin||settings?.enterpriseOrigin||'';if(!origin)return null;if(!collabSso)return {origin,cookieHash:null};const st=collabSso.state();const cookieHash=collabSso.getCookieHash();if(st.status!=='connected'||!cookieHash)return {origin,cookieHash:null};return {origin,cookieHash,syncCookieToSession:target=>collabSso.syncCookieToSession(target),clearCookieFromSession:target=>collabSso.clearCookieFromSession(target)};}});guests.attach(window);}
  else if(guests.hostURL!==settings.url||guests.account!==account)await guests.reset({hostURL:settings.url,account});
  guests.extensions=browserExtensions;
  if(!middlePlatform||middlePlatform.home!==path.resolve(settings.home)){
   middlePlatform?.stopHeartbeatLoop();
   middlePlatform=new MiddlePlatformSession({home:settings.home,safeStorage,confirmText:async request=>{
    if(!window||window.isDestroyed()||closing||booting||connecting||maintenanceBlocked())return false;
    const accepted=await confirmEnterpriseText(dialog,window,request);
    return accepted&&!closing&&!connecting&&!maintenanceBlocked();
   }});
   const activeAuth=identityRuntime?.active;
   const jwt=activeAuth?.user?.authMode==='middle-platform'?identityRuntime.client?.getToken?.():null;
   if(jwt){
    void middlePlatform.connectWithSessionToken(activeAuth.origin,jwt,{autoSync:false}).then(()=>{
     if(middlePlatform?.state().connected){
      middlePlatform.startHeartbeatLoop(60000);
      void middlePlatform.syncSkills().catch(()=>{});
      void middlePlatform.sendDesktopHeartbeat('已启动 Naumi 桌面端 v'+app.getVersion()).catch(()=>{});
     }
    }).catch(()=>{});
   }else if(middlePlatform.state().connected){
    middlePlatform.startHeartbeatLoop(60000);
    void middlePlatform.syncSkills().catch(()=>{});
    void middlePlatform.sendDesktopHeartbeat('已启动 Naumi 桌面端 v'+app.getVersion()).catch(()=>{});
   }
  }
  startRealtimeIfNeeded();
  startKeepaliveIfNeeded();
  startCollaborationIfNeeded();
  trayController?.refresh();
  setStartupStage('正在打开工作台…');
  if(!bridge)bridge=await startBridge({home:settings.home,guests,window,enterprise,market,middlePlatform,accountModels:settings.bundledModels||settings.platformText?null:accountModels,browserConnections:new BrowserConnections({root:path.join(identityRuntime?.active?.root??identityUserData??app.getPath('userData'),'browser-private'),hostURL:settings.url,safeStorage}),maintenance:{blocked:maintenanceBlocked,perform:performMaintenance,quit:ticket=>{if(maintenanceBlocked()&&ticket===maintenanceTicket)quitCompletely();}}});
  editingConnection=false;await window.loadURL(backend.launchURL);
  if(settings.accountModels?.stale&&identityRuntime?.active?.user?.authMode==='middle-platform'){
   void syncAccountModelsSilently('post-boot-catchup');
  }
  if(pendingDeepLink){window.webContents.send('naumi:middle-platform-deeplink',pendingDeepLink);pendingDeepLink=null;}
  const serviceVersion=await verifyServiceVersion();
  if(updatedLaunch&&!backgroundLaunch)showMainWindow();
  require('./profile.cjs').atomic(path.join(app.getPath('userData'),'desktop-runtime.json'),{version:1,pid:process.pid,clientVersion:app.getVersion(),executable:process.execPath,backendMode:settings.isolated||settings.linkedService?'managed':'external',backendURL:settings.url,serviceVersion,serviceBundleId:settings.runtime?.bundleId??null,readyAt:new Date().toISOString()});
  components?.slots.confirm();
  if(loginAfterBoot){loginAfterBoot=false;openEnterpriseLogin();}
 }catch(error){if(!rollbackComponent())await showStartup(error.message);}
 finally{booting=false;if(process.env.NAUMI_TEST==='1')globalThis.__naumiTest={window,guests,bridge,settings,backend,enterprise,collabSso,collabWatcher,mpRealtime,bgConfig,get login(){return login;}};}
}
function showMainWindow(){
 if(updatedRevealTimer){clearTimeout(updatedRevealTimer);updatedRevealTimer=null;}
 if(!window||window.isDestroyed()||closing)return;
 if(process.env.NAUMI_TEST_HIDDEN==='1')return;
 if(window.isMinimized())window.restore();
 window.show();
 window.focus();
}
function quitCompletely(){
 forceQuit=true;
 closing=true;
 app.quit();
}
function currentBackgroundState(){
 const cfg=bgConfig??readBackgroundConfig(app.getPath('userData'));
 return {...cfg,backgroundLaunch,trayAvailable:!!trayController};
}
function startRealtimeIfNeeded(){
 const active=identityRuntime?.active;
 const token=identityRuntime?.client?.getToken?.();
 if(active?.user?.authMode!=='middle-platform'||!token||!(settings?.isolated||settings?.linkedService)){
  mpRealtime?.stop();
  mpRealtime=null;
  return;
 }
 const deviceId=settings.accountModels?.deviceId||settings.identity?.id;
 if(!deviceId)return;
 if(mpRealtime&&mpRealtime.deviceId===deviceId&&mpRealtime.isBound?.()&&!mpRealtime._stopped)return;
 mpRealtime?.stop();
 const boundBackend=backend;
 mpRealtime=new MiddlePlatformRealtimeClient({
  reportStorage:require('./middle-platform-realtime.cjs').reportStore({
   file:path.join(active.root,'remote-results-'+require('node:crypto').createHash('sha256').update(deviceId).digest('hex')+'.vault'),
   vault:safeStorage,owner:JSON.stringify([active.origin,active.user.userId,deviceId]),
  }),
  canExecute:()=>identityRuntime?.active===active&&backend===boundBackend&&!connecting&&!closing&&!booting&&!maintenanceBlocked(),
  getAuth:()=>{
   const cur=identityRuntime?.active;
   const jwt=identityRuntime?.client?.getToken?.();
   return cur===active&&jwt?{origin:cur.origin,token:jwt}:null;
  },
  deviceId,
  deviceName:os.hostname(),
  clientVersion:app.getVersion(),
  onCommand:async task=>{
   if(!settings||!backend)throw Error('REMOTE_BACKEND_UNAVAILABLE');
   return executeRemoteTask(settings,{taskId:task.taskId,prompt:task.prompt});
  },
  onModelsUpdated:()=>{
   void syncAccountModelsSilently('ws-models-updated');
  },
  onSkillShared:event=>{
   if(window&&!window.isDestroyed())window.webContents.send('naumi:middle-platform-skill-shares',{kind:event?.kind||'received',share:event?.share||null});
   if(event?.kind==='received'&&event?.share?.skillName&&Notification.isSupported()&&(!window||window.isDestroyed()||!window.isFocused()||window.isMinimized())){
    try{
     const sender=event.share.senderFlowerName||'同事';
     const n=new Notification({title:`${sender} 分享了新技能`,body:`《${event.share.skillName}》— 点击查看并决定是否启用`});
     n.on('click',()=>{showMainWindow();if(window&&!window.isDestroyed())window.webContents.send('naumi:middle-platform-skill-shares',{kind:'focus',share:event.share});});
     n.show();
    }catch{}
   }
  },
  onSkillShareResponded:event=>{
   if(window&&!window.isDestroyed())window.webContents.send('naumi:middle-platform-skill-shares',{kind:'responded',event:event||null});
  },
  onStateChange:st=>{
   trayController?.refresh();
   if(window&&!window.isDestroyed())window.webContents.send('naumi:middle-platform-realtime',st);
  },
  onUnauthorized:()=>{
   trayController?.refresh();
   void keepaliveMiddlePlatformSession();
  },
 });
 mpRealtime.isBound=()=>identityRuntime?.active===active&&backend===boundBackend;
 mpRealtime.start();
}
function stopKeepalive(){
 if(mpKeepaliveTimer){clearInterval(mpKeepaliveTimer);mpKeepaliveTimer=null;}
}
function writeModelSyncSignal(home,payload){
 if(!home||!payload)return;
 try{
  require('./profile.cjs').atomic(path.join(home,'account-models-sync.json'),{
   version:1,
   revision:payload.revision??1,
   catalogRevision:payload.catalogRevision??payload.revision??1,
   updatedAt:Date.now(),
  });
 }catch{}
}
async function syncAccountModelsSilently(reason='background'){
 const active=identityRuntime?.active;
 if(!active||active.user?.authMode!=='middle-platform'||booting||connecting||closing||authExpiring)return null;
 try{
  const refreshed=await accountModels.bootstrap({force:true,allowGraceFallback:true});
  if(refreshed&&!refreshed.stale){
   if(settings)settings.accountModels=refreshed;
   if(settings?.home)writeModelSyncSignal(settings.home,refreshed);
  }
  return refreshed;
 }catch{
  // Never interrupt running tasks or surface noisy prompts during silent model sync.
  return null;
 }
}
function startKeepaliveIfNeeded(){
 stopKeepalive();
 if(identityRuntime?.active?.user?.authMode!=='middle-platform')return;
 mpKeepaliveTimer=setInterval(()=>{void keepaliveMiddlePlatformSession();},2*60*60*1000);
 mpKeepaliveTimer.unref?.();
}
async function keepaliveMiddlePlatformSession(){
 const active=identityRuntime?.active;
 if(!active||active.user?.authMode!=='middle-platform'||booting||connecting||closing||authExpiring)return;
 try{
  const user=await identityRuntime.client?.inspect?.();
  if(!user)await handleRuntimeAuthExpired('ACCOUNT_MODEL_LOGIN_REQUIRED');
 }catch(err){
  if(err?.message==='IDENTITY_ACCOUNT_UNAVAILABLE')await handleRuntimeAuthExpired('ACCOUNT_MODEL_ACCOUNT_DISABLED');
 }
}
async function handleRuntimeAuthExpired(code){
 if(booting||connecting||closing||authExpiring)return;
 const active=identityRuntime?.active;
 if(!active||active.user?.authMode!=='middle-platform')return;
 authExpiring=true;
 try{
  stopKeepalive();
  const collabOrigin=collabSso?.origin||enterprise?.origin||settings?.enterpriseOrigin||null;
  await cleanupCollaboration({logoutRemote:true});
  mpRealtime?.stop();mpRealtime=null;
  middlePlatform?.stopHeartbeatLoop();middlePlatform?.disconnect();middlePlatform=null;
  accountModels.clearCache(active.root);
  if(backend?.owned){await stopBackend(backend).catch(()=>{});backend=null;}
  await guests?.reset({hostURL:settings?.url??'http://127.0.0.1:3080',account:'expired-'+randomUUID(),collaborationOrigin:collabOrigin}).catch(()=>{});
  await bridge?.close().catch(()=>{});bridge=null;
  await creation.release().catch(()=>{});
  await identityRuntime.logout().catch(()=>{});
  identityRuntime.error=code||'ACCOUNT_MODEL_LOGIN_REQUIRED';
  enterprise=null;settings=null;identityUserData=null;
  trayController?.refresh();
  if(window&&!window.isDestroyed()){
   await window.loadFile(path.join(__dirname,'identity.html')).catch(()=>{});
   showMainWindow();
  }
 }finally{authExpiring=false;}
}
async function middlePlatformOpenApi(method,endpoint,body){
 const active=identityRuntime?.active;
 const jwt=identityRuntime?.client?.getToken?.();
 if(active?.user?.authMode!=='middle-platform'||!jwt)throw Error('MIDDLE_PLATFORM_UNAVAILABLE');
 const resp=await fetch(active.origin+endpoint,{
  method,redirect:'error',cache:'no-store',
  headers:{
   Accept:'application/json',
   Authorization:'Bearer '+jwt,
   'User-Agent':'Mozilla/5.0 NaumiDesktop/'+app.getVersion(),
   ...(body!==undefined?{'Content-Type':'application/json'}:{}),
  },
  body:body!==undefined?JSON.stringify(body):undefined,
  signal:AbortSignal.timeout(15000),
 });
 if(resp.status===401)throw Error('MIDDLE_PLATFORM_PAT_UNAUTHORIZED');
 if(resp.status===403)throw Error('MIDDLE_PLATFORM_FORBIDDEN');
 const json=await resp.json();
 if(!resp.ok||json?.code!==200)throw Error(`MIDDLE_PLATFORM_HTTP_${resp.status}`);
 return json.data;
}
async function verifyServiceVersion(){
 const response=await primarySession.fetch(settings.url+'/',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});if(!response.ok)throw Error('SERVICE_VERSION_UNKNOWN');
 const html=await response.text(),version=html.match(/"productVersion"\s*:\s*"(\d+\.\d+\.\d+)"/)?.[1];if(!version)throw Error('SERVICE_VERSION_UNKNOWN');
 if((settings.isolated||settings.linkedService)&&version!==app.getVersion())throw Error('SERVICE_VERSION_MISMATCH');return version;
}
function accountApp(){return {isPackaged:app.isPackaged,getPath:name=>name==='userData'&&identityUserData?identityUserData:app.getPath(name)};}
async function assertAccountIdle(){
 if((enterprise?.running??0)>0||(middlePlatform?.running??0)>0||mpRealtime?.state()?.activeTaskId||market.running>0||accountModels.running>0||browserPluginBusy>0||cloud.running>0||cloudBusy>0||(bridge?.runtime.queues.size??0)>0)throw Error('WORKSPACE_OPERATIONS_IN_FLIGHT');
 if(backend&&!backend.owned&&settings?.isolated)throw Error('WORKSPACE_BACKEND_STOP_REQUIRED');
 if(backend)await assertWorkspaceIdle(settings,(url,options)=>primarySession.fetch(url,options));
}
function maintenanceBlocked(){if(maintenanceTicket&&Date.now()>=maintenanceUntil){maintenanceTicket=null;}return !!maintenanceTicket;}
async function canInstallUpdate(){
 const ticket=randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','');
 const gate=await admitUpdate({settings,backend,prepared:quitGate?.phase==='ready',busy:closing||booting||connecting||(bridge?.runtime.queues.size??0)>0||(enterprise?.running??0)>0||(middlePlatform?.running??0)>0||Boolean(typeof mpRealtime!=='undefined'&&mpRealtime?.state()?.activeTaskId)||market.running>0||accountModels.running>0||browserPluginBusy>0||cloud.running>0||cloudBusy>0,maintenance:maintenanceBlocked(),request:(...args)=>primarySession.fetch(...args),quiesce:()=>performMaintenance('quiesce',ticket),resume:()=>performMaintenance('resume',ticket)});
 if(gate.ok){if(gate.mode==='external'){maintenanceTicket=ticket;maintenanceUntil=Date.now()+30000;}const release=gate.release;gate.release=async()=>{if(quitGate?.phase==='ready'||quitGate?.phase==='failed'){quitGate.reset();closing=false;forceQuit=false;maintenanceTicket=null;backend=null;bridge=null;await boot();}else if(gate.mode==='external')maintenanceTicket=null;else await release?.();};}return gate;
}
async function showUpdateNotice(snapshot){
 if(!window||window.isDestroyed())return snapshot?.forced?0:1;
 if(snapshot.forced)showMainWindow();
 try{return await showUpdatePrompt(BrowserWindow,window,snapshot);}
 catch{if(!window||window.isDestroyed())return snapshot.forced?0:1;}
 const detail=(snapshot.notes||'（本次更新未提供更新日志）')+'\n\n当前版本 '+snapshot.currentVersion+' → 新版本 '+snapshot.version;
 if(snapshot?.forced){
  await dialog.showMessageBox(window,{type:'info',buttons:['立即重启更新'],defaultId:0,cancelId:-1,noLink:true,title:'Naumi 强制更新',message:'发现重要版本 '+snapshot.version+'，需要立即重启更新',detail});
  return 0;
 }
 const {response}=await dialog.showMessageBox(window,{type:'info',buttons:['立即重启更新','稍后'],defaultId:1,cancelId:1,noLink:true,title:'Naumi 更新',message:'新版本 '+snapshot.version+' 已下载完成',detail});
 return response;
}
async function performMaintenance(action,ticket,{accountTransition=false}={}){
 if(maintenanceBlocked()&&maintenanceTicket!==ticket)throw Error('INSTALL_MAINTENANCE_BUSY');
 if(action==='resume'){if(backend&&settings)await maintenanceRequest(settings,'resume',ticket);maintenanceTicket=null;return;}
 if(booting||(connecting&&!accountTransition)||closing||!(settings?.isolated||settings?.linkedService)||!backend?.owned)throw Error('INSTALL_ACTIVITY_UNKNOWN');
 maintenanceTicket=ticket;maintenanceUntil=Date.now()+30000;
 try{if((bridge?.runtime.queues.size??0)>0||(enterprise?.running??0)>0||(middlePlatform?.running??0)>0||(typeof mpRealtime!=='undefined'&&mpRealtime?.state()?.activeTaskId)||market.running>0||accountModels.running>0||browserPluginBusy>0||cloud.running>0||cloudBusy>0)throw Error('INSTALL_OPERATIONS_IN_FLIGHT');await maintenanceRequest(settings,'quiesce',ticket);}
 catch(error){maintenanceTicket=null;throw error;}
}
function isAlive(pid){try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}}
function openEnterpriseLogin(){
 if(closing||!enterprise||!settings?.enterpriseOrigin)return;
 if(login&&!login.isDestroyed()){if(process.env.NAUMI_TEST_HIDDEN!=='1')login.focus();return;}
 login=new BrowserWindow({parent:window,width:1040,height:780,show:process.env.NAUMI_TEST_HIDDEN!=='1',title:'Naumi · 登录',icon:path.join(__dirname,'assets/naumi.ico'),backgroundColor:'#fff',webPreferences:{session:enterprise.session,sandbox:true,contextIsolation:true,nodeIntegration:false}});
 const origin=settings.enterpriseOrigin,allowed=url=>allowedEnterpriseNavigation(origin,url);
 login.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 for(const event of ['will-navigate','will-redirect'])login.webContents.on(event,(e,url)=>{if(!allowed(url))e.preventDefault();});
 void login.loadURL(origin+'/login').catch(()=>{});
 login.on('closed',()=>{login=null;if(collabSso?.state().enabled&&!closing){void collabSso.syncFromSessionCookie().then(ok=>{if(ok&&!closing&&!connecting){enterprise?.business?.invalidateCache?.();collabWatcher?.reconnectNow();}}).catch(()=>{});}if(!closing&&!editingConnection&&window&&!window.isDestroyed()&&new URL(window.webContents.getURL()).origin===settings.url)window.webContents.reload();});
}

function isCollaborationAutoSsoAllowed(origin){
 if(!origin||identityRuntime?.active?.user?.authMode!=='middle-platform')return false;
 if(process.env.NAUMI_TEST==='1'&&process.env.NAUMI_TEST_COLLAB_SSO!=='1')return false;
 return true;
}
function currentCollaborationState(){
 if(collabSso)return collabSso.state();
 return {
  enabled:false,
  origin:enterprise?.origin||settings?.enterpriseOrigin||'',
  status:'idle',
  matchedBy:null,
  actor:null,
  lastSyncedAt:null,
  lastError:null,
  errorCode:null,
  sseStatus:'disconnected',
  notificationsEnabled:collabPrefs?.notificationsEnabled!==false,
 };
}
function startCollaborationIfNeeded(){
 const active=identityRuntime?.active;
 if(!enterprise||!settings?.enterpriseOrigin||active?.user?.authMode!=='middle-platform'){
  collabWatcher?.stop();collabWatcher=null;collabSso=null;
  return;
 }
 const autoAllowed=isCollaborationAutoSsoAllowed(enterprise.origin);
 if(!collabSso||collabSso.origin!==enterprise.origin||collabSso.session!==enterprise.session){
  collabWatcher?.stop();collabWatcher=null;
  collabSso=new CollaborationSsoManager({
   origin:enterprise.origin,
   session:enterprise.session,
   enabled:autoAllowed,
   notificationsEnabled:collabPrefs?.notificationsEnabled!==false,
   getMiddlePlatformToken:()=>{
    const cur=identityRuntime?.active;
    return cur?.user?.authMode==='middle-platform'?(identityRuntime.client?.getToken?.()||null):null;
   },
   onStateChange:st=>{
    if(st.status==='connected'&&!closing&&!connecting&&isCollaborationAutoSsoAllowed(enterprise?.origin)&&collabWatcher&&!collabWatcher.isRunning()){
     collabWatcher.start();
    }
    if(window&&!window.isDestroyed())window.webContents.send('naumi:collaboration-state',st);
   },
   onLogout:()=>{
    collabWatcher?.stop();
    collabWatcher?.resetBaseline();
    enterprise?.business?.invalidateCache?.();
   },
  });
  collabWatcher=new CollaborationEventsWatcher({
   origin:enterprise.origin,
   getCookie:()=>collabSso?collabSso.getCookieValue():Promise.resolve(null),
   ensureAuthenticated:({reason,signal}={})=>collabSso?collabSso.ensureAuthenticated({reason,signal}):Promise.resolve(false),
   isNotificationsEnabled:()=>collabSso?collabSso.state().notificationsEnabled:false,
   onChanged:()=>{
    enterprise?.business?.invalidateCache?.();
   },
   onNotification:notif=>showCollaborationNotification(notif),
   onStatusChange:sseStatus=>{
    collabSso?.setSseStatus(sseStatus);
   },
  });
 }
 if(!autoAllowed)return;
 const boundSso=collabSso,boundWatcher=collabWatcher;
 void boundSso.ensureAuthenticated({reason:'boot'}).then(ok=>{
  if(ok&&collabSso===boundSso&&collabWatcher===boundWatcher&&!closing&&!connecting){
   boundWatcher.start();
  }
 }).catch(()=>{});
}
async function cleanupCollaboration({logoutRemote=false}={}){
 const origin=collabSso?.origin||enterprise?.origin||settings?.enterpriseOrigin||'';
 const watcher=collabWatcher;
 const sso=collabSso;
 collabWatcher=null;
 collabSso=null;
 watcher?.stop();
 watcher?.resetBaseline();
 enterprise?.business?.invalidateCache?.();
 if(sso&&logoutRemote){
  await sso.logout().catch(()=>{});
 }else if(logoutRemote&&origin&&enterprise?.session?.cookies?.remove){
  await enterprise.session.cookies.remove(origin,'design_ops_session').catch(()=>{});
  await enterprise.session.cookies.flushStore?.().catch(()=>{});
 }
 if(origin){
  await guests?.clearCollaborationSSO?.(origin).catch(()=>{});
 }
}
function showCollaborationNotification(notif){
 if(!notif||closing)return;
 if(process.env.NAUMI_TEST==='1'&&process.env.NAUMI_TEST_NOTIFICATIONS!=='1')return;
 if(typeof Notification!=='function'||!Notification.isSupported?.())return;
 try{
  const n=new Notification({
   title:notif.title||'协作中心提醒',
   body:notif.body||'',
   icon:path.join(__dirname,'assets/naumi.ico'),
  });
  n.on('click',()=>{
   void openCollaborationInBrowser(notif.href||'/').catch(()=>{});
  });
  n.show();
 }catch{}
}
async function openCollaborationInBrowser(href='/'){
 const origin=collabSso?.origin||enterprise?.origin||settings?.enterpriseOrigin;
 if(!origin)throw Error('COLLABORATION_UNAVAILABLE');
 const safePath=sanitizeCollabHref(href);
 const targetUrl=new URL(safePath,origin).href;
 if(new URL(targetUrl).origin!==origin)throw Error('COLLABORATION_URL_INVALID');
 if(collabSso){
  if(collabSso.state().status!=='connected'&&isCollaborationAutoSsoAllowed(origin)){
   await collabSso.ensureAuthenticated({reason:'open'}).catch(()=>{});
  }
  await guests?.prepareCollaborationPartitions?.().catch(()=>{});
 }
 showMainWindow();
 const existing=guests?.findByOrigin?.(origin);
 if(existing&&existing.guest&&!existing.guest.isDestroyed()){
  try{
   if(collabSso)await collabSso.syncCookieToSession(existing.guest.session).catch(()=>{});
   if(existing.guest.getURL()!==targetUrl)await existing.guest.loadURL(targetUrl).catch(()=>{});
   if(window&&!window.isDestroyed()){
    if(existing.sessionId&&existing.tabId){
     window.webContents.send('naumi:browser-tool-request',{action:'select',sessionId:existing.sessionId,tabId:existing.tabId});
    }
    window.webContents.send('naumi:collab-open',{url:targetUrl,origin,href:safePath,preferTabId:existing.tabId??null,preferSessionId:existing.sessionId??null});
   }
   return {opened:true,reused:true,url:targetUrl};
  }catch{}
 }
 if(window&&!window.isDestroyed()){
  window.webContents.send('naumi:collab-open',{url:targetUrl,origin,href:safePath});
  return {opened:true,reused:false,url:targetUrl};
 }
 return {opened:false,url:targetUrl};
}

async function creationControl(action){
 const response=await primarySession.fetch(settings.url+'/naumi/creation',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json','x-naumi-creation':'1'},body:JSON.stringify({action}),signal:AbortSignal.timeout(30000)});
 if(!response.ok)throw Error('CREATION_HOST_NOT_READY');const value=await response.json();if(!value.ok)throw Error('CREATION_HOST_NOT_READY');return value;
}

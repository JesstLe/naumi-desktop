'use strict';
const {contextBridge,ipcRenderer,webUtils}=require('electron');
// Native composer contract: only resolve paths from Chromium-backed File objects.
// No arbitrary path lookup, file reads or broad IPC surface is exposed.
contextBridge.exposeInMainWorld('__DSH_HOST_PATHS__',{pathFor:file=>{try{return webUtils.getPathForFile(file);}catch{return '';}}});
const subscribe=(channel,listener)=>{const handler=(_event,value)=>listener(value);ipcRenderer.on(channel,handler);return()=>ipcRenderer.removeListener(channel,handler);};
const browser={
  pluginResult:input=>ipcRenderer.invoke('naumi:browser-plugin-result',input),
  onPluginTab:listener=>subscribe('naumi:browser-plugin-tab',listener),
  manage:input=>ipcRenderer.invoke('naumi:browser-manager',input),
  acquire:workspace=>ipcRenderer.invoke('naumi:browser-acquire',workspace),
  release:lease=>ipcRenderer.invoke('naumi:browser-release',lease),
  onOpenRequested:(lease,listener)=>subscribe('naumi:browser-open',value=>{if(value?.lease===lease)listener(value.url);})
};
const middlePlatformEdition=process.argv.includes('--naumi-middle-platform');
contextBridge.exposeInMainWorld('naumiDesktop',{
  platformPreview:process.argv.includes('--naumi-platform-text'),
  appVersion:process.argv.find(v=>v.startsWith('--naumi-desktop-version='))?.slice('--naumi-desktop-version='.length)??'',
  runtimeInfo:()=>ipcRenderer.invoke('naumi:runtime-info'),
  version:1,protocolVersion:1,browser,engine:'chromium',
  bindBrowser:value=>ipcRenderer.invoke('naumi:browser-bind',value),
  onBrowserIssue:listener=>subscribe('naumi:browser-issue',listener),
  onToolRequest:listener=>subscribe('naumi:browser-tool-request',listener),
  retry:()=>ipcRenderer.invoke('naumi:retry'),
  onStartupStage:listener=>subscribe('naumi:startup-stage',listener),
  connectEnterprise:origin=>ipcRenderer.invoke('naumi:enterprise-connect',origin),
  loginEnterprise:()=>ipcRenderer.invoke('naumi:enterprise-login'),
  connectionState:()=>ipcRenderer.invoke('naumi:connection-state'),
  ...(!middlePlatformEdition?{connectionSettings:()=>ipcRenderer.invoke('naumi:connection-settings')}:{}),
  cancelConnection:()=>ipcRenderer.invoke('naumi:connection-cancel'),
  resumeWorkspace:()=>ipcRenderer.invoke('naumi:connection-resume'),
  updateState:()=>ipcRenderer.invoke('naumi:update-state'),
  checkUpdates:()=>ipcRenderer.invoke('naumi:update-check'),
  installUpdate:()=>ipcRenderer.invoke('naumi:update-install'),
  onUpdateState:listener=>subscribe('naumi:update-state',listener),
  openIdentityRegistration:origin=>ipcRenderer.invoke('naumi:identity-register',origin),
  identityState:()=>ipcRenderer.invoke('naumi:identity-state'),
  loginIdentity:value=>ipcRenderer.invoke('naumi:identity-login',value),
  openIdentity:()=>ipcRenderer.invoke('naumi:identity-open'),
  logoutIdentity:()=>ipcRenderer.invoke('naumi:identity-logout'),
  resumeIdentity:()=>ipcRenderer.invoke('naumi:identity-resume'),
  migrateLegacyProfile:legacyProfileId=>ipcRenderer.invoke('naumi:identity-migrate-legacy',{legacyProfileId}),
  dismissLegacyProfile:()=>ipcRenderer.invoke('naumi:identity-dismiss-legacy'),
  cloud:value=>ipcRenderer.invoke('naumi:cloud',value),
  creation:value=>ipcRenderer.invoke('naumi:creation',value),
  background:{
    state:()=>ipcRenderer.invoke('naumi:background-state'),
    update:patch=>ipcRenderer.invoke('naumi:background-update',patch),
    quit:()=>ipcRenderer.invoke('naumi:background-quit'),
  },
  middlePlatform:{
    state:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'state'}),
    connect:input=>ipcRenderer.invoke('naumi:middle-platform',{...input,action:'connect'}),
    profile:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'profile'}),
    loginReady:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'login-ready'}),
    previewLogin:origin=>ipcRenderer.invoke('naumi:middle-platform',{action:'login-preview',origin}),
    confirmLogin:id=>ipcRenderer.invoke('naumi:middle-platform',{action:'login-confirm',id}),
    disconnect:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'disconnect'}),
    models:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'models'}),
    tools:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'tools'}),
    invoke:(toolName,args)=>ipcRenderer.invoke('naumi:middle-platform',{action:'invoke',toolName,arguments:args}),
    syncSkills:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'sync-skills'}),
    ingest:(kind,payload)=>ipcRenderer.invoke('naumi:middle-platform',{action:'ingest',kind,payload}),
    archive:payload=>ipcRenderer.invoke('naumi:middle-platform',{action:'archive',payload}),
    heartbeat:activity=>ipcRenderer.invoke('naumi:middle-platform',{action:'heartbeat',activity}),
    realtimeState:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'realtime-state'}),
    realtimeReconnect:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'realtime-reconnect'}),
    devices:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'devices'}),
    remoteTasks:input=>ipcRenderer.invoke('naumi:middle-platform',{...input,action:'remote-tasks'}),
    dispatchRemoteTask:input=>ipcRenderer.invoke('naumi:middle-platform',{...input,action:'remote-dispatch'}),
    openPortal:()=>ipcRenderer.invoke('naumi:middle-platform',{action:'open-portal'}),
    onDeepLink:listener=>subscribe('naumi:middle-platform-deeplink',listener),
    onRealtimeState:listener=>subscribe('naumi:middle-platform-realtime',listener),
  },
  product:'Naumi'
});

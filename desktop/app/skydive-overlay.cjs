'use strict';
const path=require('node:path');
const {pathToFileURL}=require('node:url');

/**
 * Pure heuristic detecting unexpected manual mouse movement while CUA is driving the screen.
 * Ignores jumps landing close to the active CUA action target coordinates so CUA's own pointer
 * movement never causes false auto-pauses.
 */
function detectPhysicalMouseTakeover({prevCursor,cursor,activeAction,thresholdPx=140}={}){
  if(!prevCursor||!cursor)return false;
  if(!Number.isFinite(cursor.x)||!Number.isFinite(cursor.y))return false;
  const distPrev=Math.hypot(cursor.x-prevCursor.x,cursor.y-prevCursor.y);
  if(distPrev<thresholdPx)return false;
  if(activeAction&&Number.isFinite(activeAction.x)&&Number.isFinite(activeAction.y)){
    const distTarget=Math.hypot(cursor.x-activeAction.x,cursor.y-activeAction.y);
    if(distTarget<thresholdPx)return false;
  }
  return true;
}

/**
 * Native Electron controller for Naumi Skydive:
 * - Always-on-top frameless Floating Command Bar (`Alt+Space` global shortcut)
 * - Click-through fullscreen transparent Screen Coordinate Marker (works natively on Windows!)
 * - Global Emergency Stop shortcut (`Ctrl+Shift+Esc`)
 * - Physical mouse movement auto-pause guard while CUA is executing
 */
function createSkydiveOverlay({
  BrowserWindow,
  screen,
  globalShortcut,
  ipcMain,
  getBackendFetch,
  showMainWindow,
  iconPath,
  env=process.env,
}={}){
  const barHtml=path.join(__dirname,'skydive-bar.html');
  const barUrl=pathToFileURL(barHtml).href;
  const markerHtml=path.join(__dirname,'skydive-marker.html');

  let barWin=null;
  let markerWin=null;
  let destroyed=false;
  let lastState=null;
  let pollTimer=null;
  let cursorTimer=null;
  let markerHideTimer=null;
  let prevCursor=null;
  let takeoverStreak=0;
  let shortcutsRegistered=false;

  function clearMarkerHideTimer(){
    if(markerHideTimer){clearTimeout(markerHideTimer);markerHideTimer=null;}
  }

  async function backendRequest(endpoint,{method='GET',body}={}){
    const fetcher=getBackendFetch?.();
    if(!fetcher)return {ok:false,error:'BACKEND_NOT_READY'};
    try{
      const res=await fetcher(endpoint,{
        method,
        headers:{
          'x-naumi-skydive':'1',
          ...(body!==undefined?{'Content-Type':'application/json'}:{}),
        },
        ...(body!==undefined?{body:JSON.stringify(body)}:{}),
      });
      const data=await res.json().catch(()=>null);
      if(!res.ok)return {ok:false,error:data?.error||`HTTP_${res.status}`};
      return {ok:true,data};
    }catch(err){
      return {ok:false,error:err?.message||'SKYDIVE_UNAVAILABLE'};
    }
  }

  function ensureMarkerWindow(){
    if(destroyed||!BrowserWindow||!screen)return null;
    if(markerWin&&!markerWin.isDestroyed())return markerWin;
    const display=screen.getPrimaryDisplay();
    const bounds=display?.bounds||{x:0,y:0,width:1920,height:1080};
    markerWin=new BrowserWindow({
      x:bounds.x,
      y:bounds.y,
      width:bounds.width,
      height:bounds.height,
      frame:false,
      transparent:true,
      resizable:false,
      movable:false,
      focusable:false,
      skipTaskbar:true,
      hasShadow:false,
      alwaysOnTop:true,
      show:false,
      webPreferences:{
        preload:path.join(__dirname,'skydive-marker-preload.cjs'),
        contextIsolation:true,
        nodeIntegration:false,
        sandbox:true,
      },
    });
    markerWin.setAlwaysOnTop(true,'screen-saver');
    // Purely visual click-through overlay: never pass `{ forward: true }`, which installs
    // Electron's Windows mouse-forwarding hook/loop and causes high-Hz arrow<->hand cursor flicker.
    markerWin.setIgnoreMouseEvents(true);
    markerWin.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    markerWin.webContents.on('will-navigate',e=>e.preventDefault());
    markerWin.on('closed',()=>{clearMarkerHideTimer();markerWin=null;});
    void markerWin.loadFile(markerHtml).catch(()=>{});
    return markerWin;
  }

  function updateMarker(highlight){
    if(destroyed||env.NAUMI_TEST_HIDDEN==='1')return;
    clearMarkerHideTimer();
    const expired=Boolean(highlight&&Number.isFinite(highlight.expiresAt)&&highlight.expiresAt<=Date.now());
    if(!highlight||expired){
      if(markerWin&&!markerWin.isDestroyed()){
        markerWin.webContents.send('naumi:skydive-marker-update',null);
        if(markerWin.isVisible())markerWin.hide();
      }
      return;
    }
    const win=ensureMarkerWindow();
    if(!win||win.isDestroyed())return;
    if(!win.isVisible())win.showInactive();
    win.webContents.send('naumi:skydive-marker-update',highlight);
    const ttlMs=Number.isFinite(highlight.expiresAt)
      ?Math.max(50,Math.min(120000,highlight.expiresAt-Date.now()+60))
      :10000;
    markerHideTimer=setTimeout(()=>{
      markerHideTimer=null;
      if(destroyed)return;
      if(lastState)lastState={...lastState,highlight:null};
      updateMarker(null);
    },ttlMs);
    markerHideTimer.unref?.();
  }

  function ensureBarWindow(){
    if(destroyed||!BrowserWindow||!screen)return null;
    if(barWin&&!barWin.isDestroyed())return barWin;
    const display=screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const area=display?.workArea||{x:0,y:0,width:1440,height:900};
    const width=780;
    const height=120;
    const x=Math.round(area.x+(area.width-width)/2);
    const y=Math.round(area.y+18);
    barWin=new BrowserWindow({
      x,y,width,height,
      frame:false,
      transparent:true,
      resizable:false,
      movable:true,
      skipTaskbar:true,
      alwaysOnTop:true,
      hasShadow:false,
      show:false,
      icon:iconPath,
      webPreferences:{
        preload:path.join(__dirname,'skydive-bar-preload.cjs'),
        contextIsolation:true,
        nodeIntegration:false,
        sandbox:true,
      },
    });
    barWin.setAlwaysOnTop(true,'screen-saver');
    barWin.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    barWin.webContents.on('will-navigate',e=>e.preventDefault());
    barWin.on('closed',()=>{barWin=null;});
    void barWin.loadFile(barHtml).catch(()=>{});
    return barWin;
  }

  function pushState(data,{focusInput=false}={}){
    lastState=data;
    updateMarker(data?.highlight??null);
    if(data?.pendingConfirm&&env.NAUMI_TEST_HIDDEN!=='1'){
      show({focusInput:false});
    }
    if(barWin&&!barWin.isDestroyed()){
      barWin.webContents.send('naumi:skydive-bar-state',{...data,...(focusInput?{__focusInput:true}:{})});
    }
    syncCursorWatch(Boolean(data?.busy&&!data?.paused));
  }

  function syncCursorWatch(shouldWatch){
    if(!shouldWatch||destroyed||!screen){
      if(cursorTimer){clearInterval(cursorTimer);cursorTimer=null;}
      prevCursor=null;
      takeoverStreak=0;
      return;
    }
    if(cursorTimer)return;
    prevCursor=screen.getCursorScreenPoint();
    takeoverStreak=0;
    cursorTimer=setInterval(()=>{
      if(destroyed||!lastState?.busy||lastState?.paused){syncCursorWatch(false);return;}
      const cur=screen.getCursorScreenPoint();
      if(detectPhysicalMouseTakeover({prevCursor,cursor:cur,activeAction:lastState.activeAction})){
        takeoverStreak++;
        if(takeoverStreak>=2){
          syncCursorWatch(false);
          void triggerEmergencyStop('physical_input');
        }
      }else{
        takeoverStreak=0;
      }
      prevCursor=cur;
    },100);
    cursorTimer.unref?.();
  }

  async function pollOnce(){
    if(destroyed)return;
    const res=await backendRequest('/naumi/skydive');
    if(res.ok&&res.data)pushState(res.data);
  }

  function startPolling(){
    if(pollTimer||destroyed)return;
    pollTimer=setInterval(()=>{
      const barVisible=Boolean(barWin&&!barWin.isDestroyed()&&barWin.isVisible());
      const markerVisible=Boolean(markerWin&&!markerWin.isDestroyed()&&markerWin.isVisible());
      if(barVisible||markerVisible||lastState?.busy||lastState?.pendingConfirm||lastState?.highlight){
        void pollOnce();
      }
    },900);
    pollTimer.unref?.();
  }

  function show({focusInput=true}={}){
    if(destroyed||env.NAUMI_TEST_HIDDEN==='1')return {visible:false};
    const win=ensureBarWindow();
    if(!win||win.isDestroyed())return {visible:false};
    startPolling();
    if(focusInput){
      win.show();
      win.focus();
    }else{
      win.showInactive();
    }
    void backendRequest('/naumi/skydive').then(r=>{if(r.ok&&r.data)pushState(r.data,{focusInput});});
    return {visible:true};
  }

  function hide(){
    if(barWin&&!barWin.isDestroyed())barWin.hide();
    return {visible:false};
  }

  function toggle(){
    if(barWin&&!barWin.isDestroyed()&&barWin.isVisible())return hide();
    return show({focusInput:true});
  }

  async function triggerEmergencyStop(reason='hotkey'){
    const res=await backendRequest('/naumi/skydive/pause',{method:'POST',body:{reason}});
    if(res.ok&&res.data){
      show({focusInput:false});
      pushState(res.data);
    }
    return res;
  }

  function registerShortcuts(){
    if(destroyed||shortcutsRegistered||!globalShortcut||env.NAUMI_TEST==='1')return;
    shortcutsRegistered=true;
    try{globalShortcut.register('Alt+Space',()=>{toggle();});}catch{}
    try{globalShortcut.register('CommandOrControl+Shift+Escape',()=>{void triggerEmergencyStop('hotkey');});}catch{}
  }

  function registerIpc(){
    if(!ipcMain)return;
    ipcMain.handle('naumi:skydive-bar',async(event,input)=>{
      if(!barWin||event.sender!==barWin.webContents||event.senderFrame!==barWin.webContents.mainFrame||event.senderFrame.url!==barUrl){
        throw Error('INVALID_SKYDIVE_BAR_SENDER');
      }
      const action=input?.action;
      if(action==='hide')return {ok:true,...hide()};
      if(action==='focus-main'){showMainWindow?.();return {ok:true};}
      if(action==='resize'){
        const h=Math.max(96,Math.min(340,Math.round(Number(input?.height)||120)));
        if(barWin&&!barWin.isDestroyed())barWin.setSize(780,h,false);
        return {ok:true};
      }
      if(action==='state'){
        const res=await backendRequest('/naumi/skydive');
        if(res.ok&&res.data)pushState(res.data);
        return res;
      }
      if(action==='mode'){
        const res=await backendRequest('/naumi/skydive/mode',{method:'POST',body:{mode:input.mode}});
        if(res.ok&&res.data)pushState(res.data);
        return res;
      }
      if(action==='pause'){
        const res=await backendRequest('/naumi/skydive/pause',{method:'POST',body:{reason:input.reason||'user'}});
        if(res.ok&&res.data)pushState(res.data);
        return res;
      }
      if(action==='resume'){
        const res=await backendRequest('/naumi/skydive/resume',{method:'POST',body:{}});
        if(res.ok&&res.data)pushState(res.data);
        return res;
      }
      if(action==='confirm'){
        const res=await backendRequest('/naumi/skydive/confirm',{method:'POST',body:{id:input.id,decision:input.decision}});
        if(res.ok&&res.data)pushState(res.data);
        return res;
      }
      if(action==='dispatch'){
        const res=await backendRequest('/naumi/skydive/dispatch',{
          method:'POST',
          body:{
            text:input.text,
            ...(input.sessionId?{sessionId:input.sessionId}:{}),
            ...(input.targetBotId?{targetBotId:input.targetBotId}:{}),
          },
        });
        if(res.ok&&res.data)pushState(res.data);
        return res;
      }
      return {ok:false,error:'SKYDIVE_ACTION_INVALID'};
    });
  }

  function status(){
    return {
      visible:Boolean(barWin&&!barWin.isDestroyed()&&barWin.isVisible()),
      shortcutsRegistered,
      hotkey:'Alt+Space',
      emergencyStopHotkey:'Ctrl+Shift+Esc',
    };
  }

  function destroy(){
    destroyed=true;
    clearMarkerHideTimer();
    if(pollTimer){clearInterval(pollTimer);pollTimer=null;}
    syncCursorWatch(false);
    if(shortcutsRegistered&&globalShortcut){
      try{globalShortcut.unregister('Alt+Space');}catch{}
      try{globalShortcut.unregister('CommandOrControl+Shift+Escape');}catch{}
      shortcutsRegistered=false;
    }
    try{ipcMain?.removeHandler?.('naumi:skydive-bar');}catch{}
    if(barWin&&!barWin.isDestroyed()){barWin.destroy();barWin=null;}
    if(markerWin&&!markerWin.isDestroyed()){markerWin.destroy();markerWin=null;}
  }

  return {
    registerShortcuts,
    registerIpc,
    show,
    hide,
    toggle,
    status,
    triggerEmergencyStop,
    destroy,
  };
}

module.exports={detectPhysicalMouseTakeover,createSkydiveOverlay};

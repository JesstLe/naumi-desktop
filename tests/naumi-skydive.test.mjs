import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';

import {CuaRuntime,DesktopLease} from '../plugins/naumi-enterprise/cua-runtime.js';
import {
  SkydiveController,
  isHighRiskCuaAction,
  formatCuaActionSummary,
  installSkydive,
} from '../plugins/naumi-enterprise/skydive.js';
import {
  skydiveApi,
  skydiveStatusText,
  skydiveErrorLabel,
} from '../plugins/naumi-enterprise/assets/skydive-model.js';
import {auditPackage} from '../scripts/audit-enterprise-package.mjs';

const require=createRequire(import.meta.url);
const {detectPhysicalMouseTakeover,createSkydiveOverlay}=require('../desktop/app/skydive-overlay.cjs');

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const image=()=>({content:[{type:'image',mimeType:'image/png',data:png}],structuredContent:{capture_id:'cap-1'}});
const ok=()=>({content:[{type:'text',text:'dispatched'}],structuredContent:{dispatched:true}});

function createCuaFixture(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-skydive-cua-'));
  const calls=[];
  let now=10000;
  const runtime=new CuaRuntime({
    clock:()=>now,
    lease:new DesktopLease({directory:dir,clock:()=>now}),
    open:async()=>({
      call:async(n,a)=>{
        calls.push({n,a});
        return n.startsWith('get_')?image():ok();
      },
      close:async()=>{},
    }),
  });
  return {
    runtime,
    calls,
    now:()=>now,
    advance:ms=>{now+=ms;},
    close:async()=>{
      await runtime.close();
      fs.rmSync(dir,{recursive:true,force:true});
    },
  };
}

function createFakeScope({agentsList=[],principalKind='owner'}={}){
  const routes=new Map();
  const disposers=[];
  const agentsMap=new Map(agentsList.map(a=>[a.id,a]));
  const services={
    webServer:{register(r){routes.set(r.path,r.handler);return()=>routes.delete(r.path);}},
    connection:{admit(){return {peer:{principal:{kind:principalKind}}};}},
    sessions:{flush:async()=>{}},
    agents:{get:id=>agentsMap.get(id),list:()=>agentsList},
  };
  const scope={
    ...services,
    get:name=>services[name],
    provide:(name,val)=>{services[name]=val;},
    effect:fn=>{const d=fn();if(typeof d==='function')disposers.push(d);},
    inject:(_deps,cb)=>{cb(scope);return()=>disposers.splice(0).forEach(d=>{try{d();}catch{}});},
    routes,
  };
  return scope;
}

async function invokeRoute(handler,{method='GET',url='/',headers={},body=null}={}){
  const chunks=body===null?[]:[Buffer.from(JSON.stringify(body),'utf8')];
  const req=Readable.from(chunks);
  req.method=method;
  req.url=url;
  req.headers={host:'127.0.0.1:3080',...headers};
  let status=200,raw='';
  const res={
    destroyed:false,
    setHeader(){},
    writeHead(s){status=s;return res;},
    end(p=''){raw+=String(p??'');res.destroyed=true;},
  };
  await handler(req,res);
  let json=null;
  try{json=raw?JSON.parse(raw):null;}catch{}
  return {status,json};
}

// ── 1. Skydive CUA Control Plane: Guide / Confirm / High-Risk / Emergency Stop ──

test('skydive: guide mode highlights screen coordinates without touching physical input',async()=>{
  const f=createCuaFixture();
  try{
    const ctrl=new SkydiveController({clock:f.now});
    ctrl.attachRuntime(f.runtime);
    ctrl.setMode('guide');

    const obs=await f.runtime.perform('sess-1',{action:'observe'});
    const res=await f.runtime.perform('sess-1',{action:'click',x:0,y:0,observationId:obs.structuredContent.observationId});

    assert.equal(res.structuredContent.guided,true);
    assert.equal(res.structuredContent.physicalInputSkipped,true);
    assert.equal(f.calls.filter(c=>c.n==='click').length,0,'guide mode must never execute physical clicks');
    assert.equal(ctrl.snapshot().highlight?.mode,'guide');
    assert.equal(ctrl.snapshot().highlight?.x,0);
  }finally{
    await f.close();
  }
});

test('skydive: confirm mode & high-risk hotkeys gate physical input until allowed or rejected',async()=>{
  const f=createCuaFixture();
  try{
    const ctrl=new SkydiveController({clock:f.now});
    ctrl.attachRuntime(f.runtime);
    ctrl.setMode('confirm');

    // Case 1: allow proceeds to real native click
    const o1=await f.runtime.perform('sess-1',{action:'observe'});
    const pendingAllow=f.runtime.perform('sess-1',{action:'click',x:0,y:0,observationId:o1.structuredContent.observationId});
    await new Promise(r=>setTimeout(r,20));
    const snap1=ctrl.snapshot();
    assert.ok(snap1.pendingConfirm,'confirm mode must pause before physical input');
    assert.equal(snap1.highlight?.mode,'confirm');
    ctrl.resolveConfirm(snap1.pendingConfirm.id,'allow');
    const r1=await pendingAllow;
    assert.equal(r1.structuredContent.verificationRequired,true);
    assert.equal(f.calls.filter(c=>c.n==='click').length,1);

    // Case 2: reject blocks native click cleanly
    const o2=await f.runtime.perform('sess-1',{action:'observe'});
    const pendingReject=f.runtime.perform('sess-1',{action:'click',x:0,y:0,observationId:o2.structuredContent.observationId});
    await new Promise(r=>setTimeout(r,20));
    ctrl.resolveConfirm(ctrl.snapshot().pendingConfirm.id,'reject');
    await assert.rejects(pendingReject,/CUA_SKYDIVE_REJECTED/);
    assert.equal(f.calls.filter(c=>c.n==='click').length,1);

    // Case 3: high-risk Alt+F4 in drive mode still triggers confirmation
    assert.equal(isHighRiskCuaAction('hotkey',{keys:['Alt','F4']}),true);
    assert.equal(isHighRiskCuaAction('hotkey',{keys:['Ctrl','C']}),false);
    ctrl.setMode('drive');
    const o3=await f.runtime.perform('sess-1',{action:'observe'});
    const pendingDanger=f.runtime.perform('sess-1',{action:'hotkey',keys:['Alt','F4'],observationId:o3.structuredContent.observationId});
    await new Promise(r=>setTimeout(r,20));
    assert.equal(ctrl.snapshot().pendingConfirm?.highRisk,true);
    ctrl.resolveConfirm(ctrl.snapshot().pendingConfirm.id,'reject');
    await assert.rejects(pendingDanger,/CUA_SKYDIVE_REJECTED/);

    // Case 4: explicit Bypass mode runs Alt+F4 immediately without stopping, sets bypass highlight on clicks, while emergencyStop still halts!
    ctrl.setMode('bypass');
    const o4=await f.runtime.perform('sess-1',{action:'observe'});
    const bypassRes=await f.runtime.perform('sess-1',{action:'hotkey',keys:['Alt','F4'],observationId:o4.structuredContent.observationId});
    assert.equal(bypassRes.structuredContent.verificationRequired,true);
    assert.equal(ctrl.snapshot().pendingConfirm,null);
    const o4b=await f.runtime.perform('sess-1',{action:'observe'});
    await f.runtime.perform('sess-1',{action:'click',x:0,y:0,observationId:o4b.structuredContent.observationId});
    assert.equal(ctrl.snapshot().highlight?.mode,'bypass');

    ctrl.emergencyStop('hotkey');
    const o5=await f.runtime.perform('sess-1',{action:'observe'});
    await assert.rejects(
      f.runtime.perform('sess-1',{action:'click',x:0,y:0,observationId:o5.structuredContent.observationId}),
      /CUA_SKYDIVE_PAUSED/,
    );
  }finally{
    await f.close();
  }
});

test('skydive: emergency stop pauses CUA, cancels owning session, blocks writes until resume',async()=>{
  const f=createCuaFixture();
  try{
    const cancelled=[];
    const ctrl=new SkydiveController({
      clock:f.now,
      onCancelSession:(sid,reason)=>cancelled.push({sid,reason}),
    });
    ctrl.attachRuntime(f.runtime);

    const obs=await f.runtime.perform('sess-stop',{action:'observe'});
    ctrl.activeSessionId='sess-stop';
    const pausedSnap=ctrl.emergencyStop('physical_input');
    assert.equal(pausedSnap.paused,true);
    assert.equal(pausedSnap.pauseReason,'physical_input');
    assert.deepEqual(cancelled,[{sid:'sess-stop',reason:'physical_input'}]);

    await assert.rejects(
      f.runtime.perform('sess-stop',{action:'click',x:0,y:0,observationId:obs.structuredContent.observationId}),
      /CUA_SKYDIVE_PAUSED/,
    );
    assert.equal(f.calls.filter(c=>c.n==='click').length,0);

    ctrl.resume();
    assert.equal(ctrl.snapshot().paused,false);
  }finally{
    await f.close();
  }
});

// ── 2. HTTP Control Plane & Live Dispatch ──

test('skydive HTTP routes enforce auth/same-origin and dispatch commands to live agents',async()=>{
  const delivered=[];
  const fakeAgent={
    id:'sess-live-1',
    status:'idle',
    session:{title:'桌面任务'},
    followup(msg){delivered.push(msg);},
    cancel(){},
  };
  const scope=createFakeScope({agentsList:[fakeAgent]});
  installSkydive(scope);

  const st=await invokeRoute(scope.routes.get('/naumi/skydive'),{method:'GET',url:'/naumi/skydive'});
  assert.equal(st.status,200);
  assert.equal(st.json.mode,'drive');
  assert.equal(st.json.targets.liveSessions.length,1);

  const noHeader=await invokeRoute(scope.routes.get('/naumi/skydive/mode'),{
    method:'POST',url:'/naumi/skydive/mode',body:{mode:'guide'},
  });
  assert.equal(noHeader.status,403);

  const setGuide=await invokeRoute(scope.routes.get('/naumi/skydive/mode'),{
    method:'POST',
    url:'/naumi/skydive/mode',
    headers:{'x-naumi-skydive':'1',origin:'http://127.0.0.1:3080'},
    body:{mode:'guide'},
  });
  assert.equal(setGuide.status,200);
  assert.equal(setGuide.json.mode,'guide');

  const disp=await invokeRoute(scope.routes.get('/naumi/skydive/dispatch'),{
    method:'POST',
    url:'/naumi/skydive/dispatch',
    headers:{'x-naumi-skydive':'1',origin:'http://127.0.0.1:3080'},
    body:{text:'帮我定位并高亮桌面上的导出按钮',sessionId:'sess-live-1'},
  });
  assert.equal(disp.status,200);
  assert.equal(delivered.length,1);
  assert.match(delivered[0].content[0].text,/屏幕引导模式/);
  assert.match(delivered[0].content[0].text,/导出按钮/);

  // Bypass dispatch applies native danger-full-access preset via sanctioned permissionPresets API
  const appliedPresets=[];
  const appliedPolicies=[];
  scope.provide('permissionPresets',{
    names:['workspace-write','danger-full-access'],
    apply(session,name,setApproval){
      appliedPresets.push({session,name});
      setApproval('never');
    },
  });
  scope.provide('approval',{
    setPolicy(agent,policy){appliedPolicies.push({agentId:agent.id,policy});},
  });
  const bypassDisp=await invokeRoute(scope.routes.get('/naumi/skydive/dispatch'),{
    method:'POST',
    url:'/naumi/skydive/dispatch',
    headers:{'x-naumi-skydive':'1',origin:'http://127.0.0.1:3080'},
    body:{text:'直接批量执行无需停顿',sessionId:'sess-live-1',mode:'bypass'},
  });
  assert.equal(bypassDisp.status,200);
  assert.equal(bypassDisp.json.mode,'bypass');
  assert.equal(bypassDisp.json.bypassPresetApplied,true);
  assert.equal(appliedPresets[0]?.name,'danger-full-access');
  assert.deepEqual(appliedPolicies,[{agentId:'sess-live-1',policy:'never'}]);
});

test('skydive dispatch wakes cold Bot via getTasks().runtime.ensure and syncs Bypass preset',async()=>{
  const delivered=[];
  const appliedPresets=[];
  let wokenAgent=null;
  const scope=createFakeScope({agentsList:[]});
  scope.provide('permissionPresets',{
    names:['workspace-write','danger-full-access'],
    apply(session,name,setApproval){
      appliedPresets.push({session,name});
      setApproval('never');
    },
  });
  scope.provide('approval',{setPolicy(){}});

  const botCtx={
    directory:{
      list:()=>({bots:[{id:'bot-ops',name:'运营助手',status:'active',homeSessionId:'sess-cold-ops'}]}),
      primary:()=>({id:'bot-ops',name:'运营助手',status:'active',homeSessionId:'sess-cold-ops'}),
    },
    getTasks:()=>({
      runtime:{
        async ensure(sid){
          assert.equal(sid,'sess-cold-ops');
          wokenAgent={
            id:sid,
            status:'idle',
            session:{id:sid,title:'运营助手'},
            followup(msg){delivered.push(msg);},
            cancel(){},
          };
          return wokenAgent;
        },
        async deliver(){throw new Error('should prefer woken liveAgent.followup');},
      },
    }),
  };

  installSkydive(scope,{getBots:()=>botCtx});

  const res=await invokeRoute(scope.routes.get('/naumi/skydive/dispatch'),{
    method:'POST',
    url:'/naumi/skydive/dispatch',
    headers:{'x-naumi-skydive':'1',origin:'http://127.0.0.1:3080'},
    body:{text:'想干啥就干啥',targetBotId:'bot-ops',mode:'bypass'},
  });
  assert.equal(res.status,200);
  assert.equal(res.json.sessionId,'sess-cold-ops');
  assert.equal(res.json.bypassPresetApplied,true);
  assert.equal(delivered.length,1);
  assert.match(delivered[0].content[0].text,/Bypass/);
  assert.match(delivered[0].content[0].text,/想干啥就干啥/);
  assert.equal(appliedPresets[0]?.name,'danger-full-access');
});

// ── 3. Electron Overlay Controller & Physical-Input Takeover Heuristic ──

test('electron skydive-overlay: detects physical mouse takeover cleanly and enforces IPC sender guard',async()=>{
  // Small jitter ignored
  assert.equal(detectPhysicalMouseTakeover({prevCursor:{x:100,y:100},cursor:{x:130,y:120}}),false);
  // CUA moving cursor right onto its own target (500, 400) ignored!
  assert.equal(detectPhysicalMouseTakeover({
    prevCursor:{x:100,y:100},
    cursor:{x:510,y:405},
    activeAction:{x:500,y:400},
  }),false);
  // User yanking mouse far away from both prev and CUA target -> triggers takeover!
  assert.equal(detectPhysicalMouseTakeover({
    prevCursor:{x:500,y:400},
    cursor:{x:900,y:720},
    activeAction:{x:500,y:400},
  }),true);

  const registeredShortcuts=new Map();
  const ipcHandlers=new Map();
  const sentMessages=[];
  const createdWindows=[];

  class FakeBrowserWindow{
    constructor(opts){
      this.opts=opts;
      this.visible=false;
      this.destroyed=false;
      this.size=[opts.width,opts.height];
      this.webContents={
        mainFrame:{url:pathToFileURL(path.resolve('desktop/app/skydive-bar.html')).href},
        setWindowOpenHandler(){},
        on(){},
        send(ch,val){sentMessages.push({ch,val});},
      };
      createdWindows.push(this);
    }
    setAlwaysOnTop(){}
    setIgnoreMouseEvents(){}
    on(){}
    loadFile(){return Promise.resolve();}
    show(){this.visible=true;}
    showInactive(){this.visible=true;}
    focus(){}
    hide(){this.visible=false;}
    isVisible(){return this.visible;}
    isDestroyed(){return this.destroyed;}
    setSize(w,h){this.size=[w,h];}
    destroy(){this.destroyed=true;}
  }

  let mainShown=0;
  const overlay=createSkydiveOverlay({
    BrowserWindow:FakeBrowserWindow,
    screen:{
      getCursorScreenPoint:()=>({x:200,y:200}),
      getDisplayNearestPoint:()=>({workArea:{x:0,y:0,width:1920,height:1080}}),
      getPrimaryDisplay:()=>({bounds:{x:0,y:0,width:1920,height:1080}}),
    },
    globalShortcut:{
      register(acc,fn){registeredShortcuts.set(acc,fn);return true;},
      unregister(acc){registeredShortcuts.delete(acc);},
    },
    ipcMain:{
      handle(ch,fn){ipcHandlers.set(ch,fn);},
      removeHandler(ch){ipcHandlers.delete(ch);},
    },
    showMainWindow:()=>{mainShown++;},
    getBackendFetch:()=>async(ep)=>({
      ok:true,
      status:200,
      json:async()=>({ok:true,mode:'drive',paused:ep.includes('pause'),highlight:null,recentSteps:[]}),
    }),
    env:{},
  });

  overlay.registerIpc();
  overlay.registerShortcuts();
  assert.equal(registeredShortcuts.has('Alt+Space'),true);
  assert.equal(registeredShortcuts.has('CommandOrControl+Shift+Escape'),true);

  overlay.show();
  assert.equal(overlay.status().visible,true);

  // Reject spoofed sender
  await assert.rejects(
    ipcHandlers.get('naumi:skydive-bar')({sender:{},senderFrame:{url:'https://evil.example'}},{action:'state'}),
    /INVALID_SKYDIVE_BAR_SENDER/,
  );

  // Valid bar sender works
  const barWin=createdWindows[0];
  const validEvent={sender:barWin.webContents,senderFrame:barWin.webContents.mainFrame};
  const focusRes=await ipcHandlers.get('naumi:skydive-bar')(validEvent,{action:'focus-main'});
  assert.equal(focusRes.ok,true);
  assert.equal(mainShown,1);

  overlay.destroy();
  assert.equal(registeredShortcuts.size,0);
  assert.equal(barWin.isDestroyed(),true);
});

test('electron skydive-overlay: marker window disables mouse forwarding and auto-hides expired highlights',async()=>{
  const ipcHandlers=new Map();
  const createdWindows=[];
  const ignoreMouseCalls=[];
  const sentMessages=[];

  class FakeBrowserWindow{
    constructor(opts){
      this.opts=opts;
      this.visible=false;
      this.destroyed=false;
      this.loadedFile='';
      this.webContents={
        mainFrame:{url:pathToFileURL(path.resolve('desktop/app/skydive-bar.html')).href},
        setWindowOpenHandler(){},
        on(){},
        send(ch,val){sentMessages.push({file:this.file,ch,val});},
      };
      createdWindows.push(this);
    }
    setAlwaysOnTop(){}
    setIgnoreMouseEvents(...args){ignoreMouseCalls.push({file:this.loadedFile,args});}
    on(){}
    loadFile(file){this.loadedFile=file;this.webContents.file=path.basename(file);return Promise.resolve();}
    show(){this.visible=true;}
    showInactive(){this.visible=true;}
    focus(){}
    hide(){this.visible=false;}
    isVisible(){return this.visible;}
    isDestroyed(){return this.destroyed;}
    setSize(){}
    destroy(){this.destroyed=true;}
  }

  let serverHighlight={id:'hl-1',x:300,y:240,width:1920,height:1080,label:'引导：单击 (300, 240)',mode:'guide',expiresAt:Date.now()+120};
  const overlay=createSkydiveOverlay({
    BrowserWindow:FakeBrowserWindow,
    screen:{
      getCursorScreenPoint:()=>({x:200,y:200}),
      getDisplayNearestPoint:()=>({workArea:{x:0,y:0,width:1920,height:1080}}),
      getPrimaryDisplay:()=>({bounds:{x:0,y:0,width:1920,height:1080}}),
    },
    globalShortcut:{register(){return true;},unregister(){}},
    ipcMain:{handle(ch,fn){ipcHandlers.set(ch,fn);},removeHandler(ch){ipcHandlers.delete(ch);}},
    getBackendFetch:()=>async()=>({
      ok:true,
      status:200,
      json:async()=>({ok:true,mode:'guide',busy:false,paused:false,pendingConfirm:null,highlight:serverHighlight,recentSteps:[]}),
    }),
    env:{},
  });

  overlay.registerIpc();
  overlay.show();
  await new Promise(r=>setTimeout(r,30));

  const barWin=createdWindows[0];
  const markerWin=createdWindows[1];
  assert.ok(markerWin,'marker window should be created when highlight is active');
  assert.equal(markerWin.isVisible(),true);

  // Critical regression guard: NEVER pass `{ forward: true }` to click-through marker window on Windows.
  assert.equal(ignoreMouseCalls.length,1);
  assert.deepEqual(ignoreMouseCalls[0].args,[true]);

  // Hide the floating bar while busy=false (exact scenario where marker previously leaked visible forever).
  overlay.hide();
  assert.equal(barWin.isVisible(),false);

  // Marker must auto-hide once highlight.expiresAt elapses, even with barWin hidden and busy=false.
  serverHighlight=null;
  await new Promise(r=>setTimeout(r,260));
  assert.equal(markerWin.isVisible(),false,'marker window must auto-hide after highlight expires');
  assert.equal(sentMessages.filter(m=>m.ch==='naumi:skydive-marker-update').at(-1)?.val,null);

  // Already-expired highlight must never re-show marker window.
  const validEvent={sender:barWin.webContents,senderFrame:barWin.webContents.mainFrame};
  serverHighlight={id:'hl-old',x:10,y:10,mode:'guide',expiresAt:Date.now()-500};
  await ipcHandlers.get('naumi:skydive-bar')(validEvent,{action:'state'});
  assert.equal(markerWin.isVisible(),false,'expired highlight must not re-show marker');

  // Marker HTML must pause CSS pulse animation when inactive.
  const markerHtml=fs.readFileSync(path.resolve('desktop/app/skydive-marker.html'),'utf8');
  assert.match(markerHtml,/#marker\[data-active="true"\]\s+\.ring\{animation:pulse/);
  assert.match(markerHtml,/delete marker\.dataset\.active/);

  overlay.destroy();
});

// ── 4. Client Model, Formatting, Preload & Enterprise Package Closure ──

test('skydive client model, formatters, preload bridge & enterprise package audit pass',async()=>{
  assert.equal(formatCuaActionSummary('click',{x:120.4,y:340.6}),'单击 (120, 341)');
  assert.match(formatCuaActionSummary('hotkey',{keys:['Ctrl','S']}),/Ctrl\+S/);
  assert.match(skydiveStatusText({paused:true,pauseReason:'physical_input'}),/手动移动鼠标/);
  assert.match(skydiveErrorLabel({code:'SKYDIVE_NO_TARGET_SESSION'}),/先打开一个会话/);

  const reqs=[];
  await skydiveApi.setMode('guide',{
    fetcher:async(url,init)=>{reqs.push({url,init});return {ok:true,status:200,json:async()=>({ok:true})};},
  });
  assert.equal(reqs[0].init.headers['x-naumi-skydive'],'1');

  const hostSrc=fs.readFileSync(path.resolve('plugins/naumi-enterprise/host.js'),'utf8');
  const clientSrc=fs.readFileSync(path.resolve('plugins/naumi-enterprise/client.js'),'utf8');
  const preloadSrc=fs.readFileSync(path.resolve('desktop/app/preload.cjs'),'utf8');
  assert.ok(hostSrc.includes('installSkydive'));
  assert.ok(hostSrc.includes('skydive.css'));
  assert.ok(clientSrc.includes('installSkydiveUI'));
  assert.ok(preloadSrc.includes('naumi:skydive-overlay'));

  const audit=auditPackage(path.resolve('plugins/naumi-enterprise'));
  assert.equal(audit.status,'PASS',`auditPackage failed: ${JSON.stringify(audit)}`);
});

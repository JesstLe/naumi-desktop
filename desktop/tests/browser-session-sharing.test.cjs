'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {
  SHARED_BROWSER_SCOPE,
  partitionFor,
  sharedPartitionFor,
  cookieDomainMatchesHost,
  normalizeSyncCookie,
  electronCookieToCdp,
}=require('../app/policy.cjs');
const {BrowserConnections}=require('../app/browser-connect.cjs');

const fakeCrypto={
  isEncryptionAvailable:()=>true,
  encryptString:s=>Buffer.from(s).map(x=>x^0x5a),
  decryptString:b=>Buffer.from(b).map(x=>x^0x5a).toString(),
};

function makeCookieStore(){
  const items=new Map();
  let flushes=0;
  const keyOf=c=>`${String(c.domain||'').toLowerCase()}|${c.path||'/'}|${c.name}`;
  return {
    get flushes(){return flushes;},
    all(){return [...items.values()];},
    cookies:{
      async get(filter={}){
        const list=[...items.values()];
        if(!filter.url)return list;
        const u=new URL(filter.url);
        return list.filter(c=>cookieDomainMatchesHost(c.domain,u.hostname)&&(!filter.name||c.name===filter.name));
      },
      async set(detail){
        const u=new URL(detail.url);
        const domain=detail.domain||u.hostname;
        const hostOnly=!detail.domain;
        const stored={
          name:detail.name,
          value:detail.value,
          domain,
          hostOnly,
          path:detail.path||'/',
          secure:Boolean(detail.secure),
          httpOnly:Boolean(detail.httpOnly),
          sameSite:detail.sameSite||'unspecified',
          ...(detail.expirationDate?{expirationDate:detail.expirationDate}:{}),
        };
        items.set(keyOf(stored),stored);
      },
      async remove(url,name){
        const u=new URL(url);
        for(const [k,v] of items.entries()){
          if(v.name===name&&cookieDomainMatchesHost(v.domain,u.hostname))items.delete(k);
        }
      },
      async flushStore(){flushes++;},
    },
    setPermissionRequestHandler(){},
    setPermissionCheckHandler(){},
    setDevicePermissionHandler(){},
    setDisplayMediaRequestHandler(){},
    on(){},
    removeListener(){},
    webRequest:{onBeforeRequest(){}},
    clearStorageData:async()=>{},
  };
}

function loadGuestsWithMockElectron(){
  const jars=new Map();
  const getJar=partition=>{
    if(!jars.has(partition))jars.set(partition,makeCookieStore());
    return jars.get(partition);
  };
  const mockElectron={session:{fromPartition:p=>getJar(p)}};
  const src=fs.readFileSync(path.join(__dirname,'../app/guests.cjs'),'utf8');
  const mod={exports:{}};
  vm.runInNewContext(src,{
    require:id=>id==='electron'?mockElectron:id.startsWith('./')?require(path.join(__dirname,'../app',id)):require(id),
    module:mod,
    exports:mod.exports,
    URL,Map,Set,JSON,Date,setTimeout,clearTimeout,Promise,Boolean,Number,String,Array,Object,Error,
  },{filename:'guests.cjs'});
  return {Guests:mod.exports.Guests,jars,getJar};
}

test('policy sharedPartitionFor isolates Naumi accounts and validates sync cookies strictly',()=>{
  assert.equal(sharedPartitionFor('acct-1'),partitionFor('acct-1',SHARED_BROWSER_SCOPE));
  assert.notEqual(sharedPartitionFor('acct-1'),sharedPartitionFor('acct-2'));

  assert.equal(cookieDomainMatchesHost('shop.jd.com','shop.jd.com'),true);
  assert.equal(cookieDomainMatchesHost('.jd.com','shop.jd.com'),true);
  assert.equal(cookieDomainMatchesHost('jd.com','shop.jd.com'),true);
  assert.equal(cookieDomainMatchesHost('taobao.com','shop.jd.com'),false);
  assert.equal(cookieDomainMatchesHost('evil-jd.com','shop.jd.com'),false);
  assert.equal(cookieDomainMatchesHost('.com','shop.jd.com'),false);
  assert.equal(cookieDomainMatchesHost('.com.cn','shop.jd.com.cn'),false);

  const hostURL='http://127.0.0.1:3080';
  const nowSec=1_700_000_000;
  const valid=normalizeSyncCookie({
    name:'thor',value:'tok_123',domain:'.jd.com',path:'/',secure:true,httpOnly:true,sameSite:'None',expires:nowSec+3600,
  },'https://shop.jd.com/order',hostURL,nowSec);
  assert.equal(valid.domain,'.jd.com');
  assert.equal(valid.sameSite,'no_restriction');
  assert.equal(valid.httpOnly,true);
  assert.equal(valid.secure,true);

  // Host-only __Host- cookie allowed only when secure, path=/, exact host
  const hostCookie=normalizeSyncCookie({
    name:'__Host-sid',value:'abc',domain:'shop.jd.com',path:'/',secure:true,httpOnly:true,
  },'https://shop.jd.com/',hostURL,nowSec);
  assert.equal(hostCookie.domain,undefined);
  assert.equal(
    normalizeSyncCookie({name:'__Host-sid',value:'abc',domain:'.jd.com',path:'/',secure:true},'https://shop.jd.com/',hostURL,nowSec),
    null
  );

  // Rejects foreign domain, expired, SameSite=None without secure, control chars, app host
  assert.equal(normalizeSyncCookie({name:'sid',value:'x',domain:'.taobao.com'},'https://shop.jd.com/',hostURL,nowSec),null);
  assert.equal(normalizeSyncCookie({name:'sid',value:'x',domain:'.jd.com',expires:nowSec-10},'https://shop.jd.com/',hostURL,nowSec),null);
  assert.equal(normalizeSyncCookie({name:'sid',value:'x',domain:'.jd.com',sameSite:'None',secure:false},'https://shop.jd.com/',hostURL,nowSec),null);
  assert.equal(normalizeSyncCookie({name:'bad\r\n',value:'x',domain:'.jd.com'},'https://shop.jd.com/',hostURL,nowSec),null);
  assert.throws(()=>normalizeSyncCookie({name:'sid',value:'x'},'http://127.0.0.1:3080/',hostURL,nowSec),/INVALID_BROWSER_URL/);

  const cdp=electronCookieToCdp({
    name:'thor',value:'tok_123',domain:'.jd.com',hostOnly:false,path:'/',secure:true,httpOnly:true,sameSite:'no_restriction',expirationDate:nowSec+3600,
  },'https://shop.jd.com/order',hostURL,nowSec);
  assert.equal(cdp.sameSite,'None');
  assert.equal(cdp.domain,'.jd.com');
  assert.equal(cdp.httpOnly,true);
});

test('Guests shares one partition across all Bots & threads in same account and migrates legacy cookies non-destructively',async()=>{
  const {Guests,getJar}=loadGuestsWithMockElectron();
  const owner={isDestroyed:()=>false,send(){}};

  // Pre-seed an existing legacy workspace partition from before the upgrade
  const legacyJd=partitionFor('identity-a','cwd:C:\\naumi\\workspaces\\bot-jd');
  await getJar(legacyJd).cookies.set({url:'https://jd.com/',domain:'.jd.com',name:'pt_key',value:'legacy_login',path:'/',secure:true,httpOnly:true});
  await getJar(legacyJd).cookies.set({url:'https://jd.com/',domain:'.jd.com',name:'pin',value:'old_pin',path:'/',secure:true});

  const existingLegacy=new Set([legacyJd]);
  const guestsA=new Guests({
    hostURL:'http://127.0.0.1:3080',
    account:'identity-a',
    legacyPartitionExists:p=>existingLegacy.has(p),
  });
  const guestsB=new Guests({hostURL:'http://127.0.0.1:3080',account:'identity-b'});

  // Seed a newer 'pin' already in shared partition — migration MUST NOT overwrite it!
  const sharedA=guestsA.sharedPartition();
  await getJar(sharedA).cookies.set({url:'https://jd.com/',domain:'.jd.com',name:'pin',value:'newer_pin',path:'/',secure:true});

  const r1=guestsA.acquire(owner,'cwd:C:\\naumi\\workspaces\\bot-jd');
  const r2=guestsA.acquire(owner,'cwd:C:\\naumi\\workspaces\\bot-tmall');
  const r3=guestsA.acquire(owner,'cwd:D:\\ordinary-project');
  const rOtherAcct=guestsB.acquire(owner,'cwd:C:\\naumi\\workspaces\\bot-jd');

  // All Bots & ordinary threads under identity-a share ONE identical partition
  assert.equal(r1.partition,sharedA);
  assert.equal(r2.partition,sharedA);
  assert.equal(r3.partition,sharedA);
  // Different Naumi account stays strictly isolated
  assert.notEqual(rOtherAcct.partition,sharedA);

  // One-time non-destructive legacy migration copies pt_key without overwriting newer pin
  const migrated=await guestsA.prepareLegacyMigration(r1.legacyPartition);
  assert.equal(migrated.migrated,1);
  const sharedCookies=await getJar(sharedA).cookies.get({url:'https://shop.jd.com/'});
  assert.equal(sharedCookies.find(c=>c.name==='pt_key')?.value,'legacy_login');
  assert.equal(sharedCookies.find(c=>c.name==='pin')?.value,'newer_pin');
  // Legacy partition cookies stay untouched
  assert.equal((await getJar(legacyJd).cookies.get({url:'https://shop.jd.com/'})).length,2);
  // Second call is an idempotent no-op
  assert.equal((await guestsA.prepareLegacyMigration(r1.legacyPartition)).migrated,0);
});

test('Guests importSiteCookies reloads matching open built-in tabs only and blocks foreign cookies',async()=>{
  const {Guests,getJar}=loadGuestsWithMockElectron();
  const owner={isDestroyed:()=>false,send(){}};
  const guests=new Guests({hostURL:'http://127.0.0.1:3080',account:'identity-sync'});
  const leaseJd=guests.acquire(owner,'cwd:bot-1');
  const leaseBaidu=guests.acquire(owner,'cwd:bot-2');

  let jdReloads=0,baiduReloads=0;
  guests.leases.get(leaseJd.lease).guest={isDestroyed:()=>false,getURL:()=>'https://shop.jd.com/home',reload:()=>{jdReloads++;}};
  guests.leases.get(leaseBaidu.lease).guest={isDestroyed:()=>false,getURL:()=>'https://www.baidu.com/',reload:()=>{baiduReloads++;}};

  const res=await guests.importSiteCookies('https://shop.jd.com/order',[
    {name:'thor',value:'jd_token',domain:'.jd.com',path:'/',secure:true,httpOnly:true},
    {name:'evil',value:'foreign',domain:'.taobao.com',path:'/',secure:true},
  ]);
  assert.equal(res.importedCount,1);
  assert.equal(res.skippedCount,1);
  assert.equal(jdReloads,1);
  assert.equal(baiduReloads,0);

  const exported=await guests.exportSiteCookies('https://shop.jd.com/order');
  assert.equal(exported.cookies.length,1);
  assert.equal(exported.cookies[0].name,'thor');
  assert.equal(exported.cookies[0].value,'jd_token');
  assert.equal((await getJar(guests.sharedPartition()).cookies.get({url:'https://taobao.com/'})).length,0);
});

test('ExternalBrowserHub & BrowserConnections support bidirectional user cookie sync while blocking model access',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-browser-sync-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));

  const {Guests,getJar}=loadGuestsWithMockElectron();
  const guests=new Guests({hostURL:'http://127.0.0.1:3080',account:'identity-ext'});
  const conn=await new BrowserConnections({root,hostURL:'http://127.0.0.1:3080',safeStorage:fakeCrypto,protectPath:()=>{}})
    .start({guests,perform:async()=>({native:true})});
  t.after(()=>conn.close());

  const pairUrl=new URL(conn.external.pair('sess-1'));
  const token=pairUrl.searchParams.get('token');
  const base='http://127.0.0.1:'+pairUrl.searchParams.get('port');
  const extOrigin='chrome-extension://'+'a'.repeat(32);
  const post=(p,body,o=extOrigin,tok=token)=>fetch(base+p,{
    method:'POST',
    headers:{Origin:o,Authorization:'Bearer '+tok,'Content-Type':'application/json'},
    body:JSON.stringify(body),
  }).then(async r=>({status:r.status,body:await r.json()}));

  // Attach an external Chrome tab logged into shop.jd.com
  const attached=await post('/attach',{tabId:7,instanceId:'chrome-inst-1',title:'京东商家后台',url:'https://shop.jd.com/dashboard'});
  assert.equal(attached.status,200);

  // 1. Extension-initiated sync to Naumi built-in browser (/sync-cookies)
  const synced=await post('/sync-cookies',{
    tabId:7,
    url:'https://shop.jd.com/dashboard',
    cookies:[
      {name:'thor',value:'secret_jd_cookie',domain:'.jd.com',path:'/',secure:true,httpOnly:true},
      {name:'other',value:'blocked_foreign',domain:'.bank.test',path:'/',secure:true},
    ],
  });
  assert.equal(synced.status,200);
  assert.equal(synced.body.importedCount,1);
  assert.equal(synced.body.skippedCount,1);
  assert.equal(JSON.stringify(synced.body).includes('secret_jd_cookie'),false);

  // Verify shared built-in partition received the cookie (available to ALL Bots & threads!)
  const inShared=await getJar(guests.sharedPartition()).cookies.get({url:'https://shop.jd.com/'});
  assert.equal(inShared.length,1);
  assert.equal(inShared[0].value,'secret_jd_cookie');

  // 2. Extension-initiated pull from Naumi built-in browser (/pull-cookies)
  const pulled=await post('/pull-cookies',{tabId:7,url:'https://shop.jd.com/dashboard'});
  assert.equal(pulled.status,200);
  assert.equal(pulled.body.cookies.length,1);
  assert.equal(pulled.body.cookies[0].name,'thor');

  // 3. Browser Manager host-initiated syncFromExternal -> polls extension, imports into shared partition, never leaks cookies
  const tabId=conn.status('sess-1').allExternalTabs[0].tabId;
  const fromExtPromise=conn.syncFromExternal(tabId);
  const poll1=await post('/poll',{});
  assert.equal(poll1.body.jobs.length,1);
  assert.equal(poll1.body.jobs[0].input.action,'sync_cookies_export');
  await post('/permit',{id:poll1.body.jobs[0].id});
  await post('/result',{
    id:poll1.body.jobs[0].id,
    ok:true,
    data:{
      url:'https://shop.jd.com/dashboard',
      title:'京东商家后台',
      cookies:[{name:'pin',value:'jd_user_pin',domain:'.jd.com',path:'/',secure:true}],
    },
  });
  const fromExtRes=await fromExtPromise;
  assert.equal(fromExtRes.importedCount,1);
  assert.equal(JSON.stringify(fromExtRes).includes('jd_user_pin'),false);

  // 4. Browser Manager host-initiated syncToExternal -> pushes cookies from shared partition to external tab
  const toExtPromise=conn.syncToExternal(tabId);
  const poll2=await post('/poll',{});
  assert.equal(poll2.body.jobs.length,1);
  assert.equal(poll2.body.jobs[0].input.action,'sync_cookies_import');
  assert.equal(poll2.body.jobs[0].input.cookies.length,2);
  await post('/permit',{id:poll2.body.jobs[0].id});
  await post('/result',{id:poll2.body.jobs[0].id,ok:true,data:{url:'https://shop.jd.com/dashboard',appliedCount:2}});
  const toExtRes=await toExtPromise;
  assert.equal(toExtRes.appliedCount,2);

  // 5. Model/tool perform() MUST NEVER be able to call sync actions
  await assert.rejects(()=>conn.external.perform('sess-1',{action:'sync_cookies_export'}),/FORBIDDEN/);
  await assert.rejects(()=>conn.external.perform('sess-1',{action:'sync_cookies_import',cookies:[]}),/FORBIDDEN/);

  // 6. Foreign origin & bad tab rejected on /sync-cookies and /pull-cookies
  assert.equal((await post('/sync-cookies',{tabId:7,url:'https://shop.jd.com/',cookies:[]},'https://evil.test')).status,403);
  assert.equal((await post('/pull-cookies',{tabId:999,url:'https://shop.jd.com/'})).status,400);
});

function makeFakeBgWindowFactory(getJar,{abortRedirectTo=null}={}){
  const created=[];
  const factory=opts=>{
    let url='about:blank';
    let title='';
    let destroyed=false;
    let loading=false;
    let windowOpenHandler=null;
    const listeners=new Map();
    const on=(ev,fn)=>{if(!listeners.has(ev))listeners.set(ev,[]);listeners.get(ev).push(fn);};
    const once=(ev,fn)=>{const wrap=(...a)=>{removeListener(ev,wrap);fn(...a);};on(ev,wrap);};
    const removeListener=(ev,fn)=>{const arr=listeners.get(ev);if(arr)listeners.set(ev,arr.filter(x=>x!==fn));};
    const emit=(ev,...args)=>{for(const fn of [...(listeners.get(ev)||[])])fn(...args);};
    const webContents={
      session:getJar(opts.webPreferences.partition),
      isDestroyed:()=>destroyed,
      isLoading:()=>loading,
      getURL:()=>url,
      getTitle:()=>title,
      navigationHistory:{canGoBack:()=>false,canGoForward:()=>false},
      on,once,removeListener,
      stop(){loading=false;},
      reload(){},
      setWindowOpenHandler(fn){windowOpenHandler=fn;},
      async loadURL(target){
        if(destroyed)throw Error('DESTROYED');
        if(abortRedirectTo&&target===abortRedirectTo.from){
          loading=true;
          url=abortRedirectTo.to;
          title='京麦商家工作台';
          setTimeout(()=>{loading=false;emit('did-stop-loading');},30);
          const err=Error('ERR_ABORTED (-3) loading');
          err.code='ERR_ABORTED';err.errno=-3;
          throw err;
        }
        url=target;
        title='Mock Page: '+new URL(target).hostname;
        emit('did-stop-loading');
      },
      async executeJavaScript(){return {title,url,text:'京麦店铺首页',elements:[]};},
      close(){win.destroy();},
    };
    const win={
      opts,webContents,
      get windowOpenHandler(){return windowOpenHandler;},
      isDestroyed:()=>destroyed,
      once:(ev,fn)=>on('win:'+ev,fn),
      destroy(){if(destroyed)return;destroyed=true;emit('destroyed');emit('win:closed');},
      emitGuest:(ev,...a)=>emit(ev,...a),
    };
    created.push(win);
    return win;
  };
  return {factory,created};
}

test('background Bot session automatically opens hidden Chromium sharing account partition when foreground declines',async()=>{
  const {BrowserTools}=require('../app/tools.cjs');
  const {Guests,getJar}=loadGuestsWithMockElectron();
  const {factory,created}=makeFakeBgWindowFactory(getJar,{
    abortRedirectTo:{from:'https://shop.jd.com/',to:'https://shop.jd.com/home'},
  });
  const guests=new Guests({
    hostURL:'http://127.0.0.1:3080',
    account:'emp-dr-sunmom',
    createBackgroundWindow:factory,
    maxBackgroundWindows:2,
    backgroundIdleMs:60000,
  });

  // Seed login cookie in account shared partition (e.g. already logged in via another Bot/tab)
  await getJar(guests.sharedPartition()).cookies.set({url:'https://shop.jd.com/',name:'thor',value:'jd_session_ok',domain:'.jd.com',secure:true});

  // Mock main window currently showing a DIFFERENT session ("主管"), so renderer immediately replies accepted:false
  const fakeWindow={
    isDestroyed:()=>false,
    webContents:{
      isDestroyed:()=>false,
      send(channel,payload){
        if(channel==='naumi:browser-tool-request'&&payload.action==='open'){
          queueMicrotask(()=>guests.toolOpenResult(fakeWindow.webContents,{requestId:payload.requestId,accepted:false}));
        }
      },
    },
  };

  const tools=new BrowserTools(guests,fakeWindow);
  const nav=await tools.perform('bot-dr-sunmom',{action:'navigate',url:'https://shop.jd.com/'});
  assert.equal(created.length,1);
  assert.equal(created[0].opts.show,false);
  assert.equal(created[0].opts.skipTaskbar,true);
  assert.equal(created[0].opts.focusable,false);
  assert.equal(created[0].opts.webPreferences.partition,guests.sharedPartition());
  assert.equal(created[0].opts.webPreferences.sandbox,true);
  assert.equal(created[0].opts.webPreferences.contextIsolation,true);
  assert.equal(created[0].opts.webPreferences.nodeIntegration,false);
  assert.equal(nav.presentation,'background-chromium');
  assert.equal(nav.background,true);
  assert.equal(nav.url,'https://shop.jd.com/home');

  // Snapshot works immediately on background Chromium without NATIVE_BROWSER_OPEN_CURRENT_SESSION
  const snap=await tools.perform('bot-dr-sunmom',{action:'snapshot'});
  assert.equal(snap.presentation,'background-chromium');
  assert.equal(snap.snapshot.text,'京麦店铺首页');

  // Security guards: blocks local app host navigation & denies popup windows while following allowed HTTPS in-place
  let blocked=false;
  created[0].emitGuest('will-frame-navigate',{isMainFrame:true,url:'http://127.0.0.1:3080/secret',preventDefault(){blocked=true;}});
  assert.equal(blocked,true);
  const popupDecision=created[0].windowOpenHandler({url:'https://shop.jd.com/orders'});
  assert.equal(popupDecision?.action,'deny');

  // Foreground tab promotion for same session retires hidden background window cleanly
  const fgOwner={isDestroyed:()=>false,send(){}};
  const {lease}=guests.acquire(fgOwner,'ws-dr-sunmom');
  const fgEntry=guests.leases.get(lease);
  fgEntry.guest={isDestroyed:()=>false,getURL:()=>'https://shop.jd.com/home',getTitle:()=>'京麦',isLoading:()=>false,navigationHistory:{canGoBack:()=>false,canGoForward:()=>false},close(){}};
  guests.bind(fgOwner,{lease,sessionId:'bot-dr-sunmom',tabId:'tab-fg-1',visible:true});
  assert.equal(created[0].isDestroyed(),true);
  assert.equal(guests.selected('bot-dr-sunmom').background,undefined);
  await guests.reset({hostURL:'http://127.0.0.1:3080',account:'signed-out'});
});

test('background Chromium enforces LRU eviction cap, idle reclaim, and reset cleanup',async()=>{
  const {BrowserTools}=require('../app/tools.cjs');
  const {Guests,getJar}=loadGuestsWithMockElectron();
  const {factory,created}=makeFakeBgWindowFactory(getJar);
  const guests=new Guests({
    hostURL:'http://127.0.0.1:3080',
    account:'emp-cap',
    createBackgroundWindow:factory,
    maxBackgroundWindows:2,
    backgroundIdleMs:1000,
  });
  const tools=new BrowserTools(guests,null);

  await tools.perform('bot-1',{action:'navigate',url:'https://a.example/'});
  await new Promise(r=>setTimeout(r,15));
  await tools.perform('bot-2',{action:'navigate',url:'https://b.example/'});
  assert.equal(created.length,2);
  assert.equal(created[0].isDestroyed(),false);
  assert.equal(created[1].isDestroyed(),false);

  // Opening a 3rd background Bot evicts oldest LRU (bot-1)
  await tools.perform('bot-3',{action:'navigate',url:'https://c.example/'});
  assert.equal(created.length,3);
  assert.equal(created[0].isDestroyed(),true);
  assert.equal(created[1].isDestroyed(),false);
  assert.equal(created[2].isDestroyed(),false);

  // Logout reset destroys all remaining background windows
  await guests.reset({hostURL:'http://127.0.0.1:3080',account:'signed-out'});
  assert.equal(created[1].isDestroyed(),true);
  assert.equal(created[2].isDestroyed(),true);
});

test('foreground visible session accepting open request uses native-webview without spawning background window',async()=>{
  const {BrowserTools}=require('../app/tools.cjs');
  const {Guests,getJar}=loadGuestsWithMockElectron();
  const {factory,created}=makeFakeBgWindowFactory(getJar);
  const guests=new Guests({
    hostURL:'http://127.0.0.1:3080',
    account:'emp-fg',
    createBackgroundWindow:factory,
  });
  const fakeWindow={
    isDestroyed:()=>false,
    webContents:{
      isDestroyed:()=>false,
      send(channel,payload){
        if(channel==='naumi:browser-tool-request'&&payload.action==='open'){
          guests.toolOpenResult(fakeWindow.webContents,{requestId:payload.requestId,accepted:true});
          const {lease}=guests.acquire(fakeWindow.webContents,'ws-fg');
          const e=guests.leases.get(lease);
          e.guest={
            isDestroyed:()=>false,getURL:()=>payload.url,getTitle:()=>'前台京麦',isLoading:()=>false,
            navigationHistory:{canGoBack:()=>false,canGoForward:()=>false},
            async loadURL(){},close(){},
          };
          guests.bind(fakeWindow.webContents,{lease,sessionId:payload.sessionId,tabId:'tab-1',visible:true});
        }
      },
    },
  };
  const tools=new BrowserTools(guests,fakeWindow);
  const res=await tools.perform('fg-session',{action:'navigate',url:'https://shop.jd.com/'});
  assert.equal(created.length,0);
  assert.equal(res.presentation,'native-webview');
  assert.equal(res.background,undefined);
  await guests.reset({hostURL:'http://127.0.0.1:3080',account:'signed-out'});
});

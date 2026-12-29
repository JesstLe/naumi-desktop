import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';

import {
  PALETTE_RECENTS_KEY,
  registerPaletteAction,
  registeredPaletteActions,
  fuzzyMatchScore,
  buildPaletteItems,
  readPaletteRecents,
  recordPaletteRecent,
} from '../plugins/naumi-enterprise/assets/command-palette-model.js';
import {
  ALERTS_SETTINGS_KEY,
  DEFAULT_ALERT_SETTINGS,
  normalizeAlertSettings,
  readAlertSettings,
  writeAlertSettings,
  selectAlertChannel,
  createAlertTracker,
} from '../plugins/naumi-enterprise/assets/desktop-alerts-model.js';
import {
  extractSessionHandoffFacts,
  buildDeterministicHandoff,
  sanitizeHandoffMarkdown,
  installHandoff,
} from '../plugins/naumi-enterprise/handoff.js';
import {
  composeHandoffDeliveryMessage,
  handoffErrorLabel,
} from '../plugins/naumi-enterprise/assets/handoff-model.js';
import {auditPackage} from '../scripts/audit-enterprise-package.mjs';

test('Command Palette fuzzy scoring, recents persistence, extensible registry, and Side Chat eligibility',()=>{
  assert.ok(fuzzyMatchScore('京东','京东自营组长')>fuzzyMatchScore('京东','运营组','京东业务'));
  assert.ok(fuzzyMatchScore('sc','side chat')>0);
  assert.equal(fuzzyMatchScore('不存在的词','京东自营组长'),0);

  // Extensible action registry adds and cleans up cleanly
  const unregister=registerPaletteAction({
    id:'test-diff-action',
    title:'查看变更审阅',
    keywords:['diff','git'],
    order:30,
    run:()=>{},
  });
  assert.ok(registeredPaletteActions().items.some(a=>a.id==='test-diff-action'));
  unregister();
  assert.equal(registeredPaletteActions().items.some(a=>a.id==='test-diff-action'),false);

  // Recents store round-trip
  const mem=new Map();
  const storage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v)};
  recordPaletteRecent('bot:b2',storage);
  recordPaletteRecent('thread:s2',storage);
  assert.deepEqual(readPaletteRecents(storage),['thread:s2','bot:b2']);
  assert.ok(mem.get(PALETTE_RECENTS_KEY)?.includes('thread:s2'));

  // Build items groups Actions / Bots / Groups / Threads / Pages and marks canSideOpen properly
  const built=buildPaletteItems({
    query:'',
    actions:[{id:'new-thread',title:'新建对话',run:()=>{}}],
    bots:[
      {id:'b1',name:'主管',status:'active',homeSessionId:'s-bot-1'},
      {id:'b2',name:'京东自营组长',status:'active',homeSessionId:'s-bot-2'},
      {id:'b3',name:'离职专员',status:'archived',homeSessionId:'s-bot-3'},
    ],
    rooms:[{id:'g1',name:'运营群',members:[{botId:'b1'},{botId:'b2'}]}],
    sessionsById:{
      's-main':{id:'s-main',title:'主对话',updatedAt:100},
      's-other':{id:'s-other',title:'竞品分析',updatedAt:200},
      's-hidden':{id:'s-hidden',title:'内部任务',updatedAt:300},
      's-bot-1':{id:'s-bot-1',title:'主管',updatedAt:400},
    },
    hiddenSessionIds:new Set(['s-hidden']),
    pages:[{id:'naumi-workbench',title:'工作台',run:()=>{}}],
    currentSessionId:'s-main',
    recents:['bot:b2'],
  });

  const botItems=built.sections.find(s=>s.group==='bot')?.items??[];
  assert.equal(botItems.length,2);
  assert.equal(botItems[0].id,'b2'); // boosted by recents
  assert.equal(botItems[0].canSideOpen,true);

  const threadItems=built.sections.find(s=>s.group==='thread')?.items??[];
  assert.deepEqual(threadItems.map(t=>t.id),['s-other','s-main']);
  assert.equal(threadItems.find(t=>t.id==='s-main').canSideOpen,false);
  assert.equal(threadItems.find(t=>t.id==='s-other').canSideOpen,true);

  // Query filters across all groups
  const filtered=buildPaletteItems({
    query:'竞品',
    bots:[{id:'b1',name:'主管',status:'active',homeSessionId:'s-bot-1'}],
    sessionsById:{'s-other':{id:'s-other',title:'竞品分析报告',updatedAt:200}},
    currentSessionId:'s-main',
  });
  assert.equal(filtered.flat.length,1);
  assert.equal(filtered.flat[0].id,'s-other');
});

test('Desktop Alerts tracker arms baseline without noise, emits transitions with cooldown, and selects delivery channel accurately',()=>{
  const mem=new Map();
  const storage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v)};
  assert.deepEqual(readAlertSettings(storage),DEFAULT_ALERT_SETTINGS);
  writeAlertSettings({enabled:true,onlyWhenAway:true,sound:false,onCompleted:true,onApproval:true,onError:false},storage);
  assert.equal(readAlertSettings(storage).sound,false);
  assert.equal(readAlertSettings(storage).onError,false);
  assert.ok(mem.has(ALERTS_SETTINGS_KEY));

  // Channel selection matrix
  const s=normalizeAlertSettings({enabled:true,onlyWhenAway:true});
  assert.equal(selectAlertChannel({settings:s,windowFocused:true,documentVisible:true,viewingSessionIds:new Set(['s1']),targetSessionId:'s1',kind:'completed'}),'none');
  assert.equal(selectAlertChannel({settings:s,windowFocused:true,documentVisible:true,viewingSessionIds:new Set(['s1']),targetSessionId:'s2',kind:'completed'}),'inapp');
  assert.equal(selectAlertChannel({settings:s,windowFocused:false,documentVisible:true,viewingSessionIds:new Set(['s1']),targetSessionId:'s1',kind:'approval'}),'os');
  assert.equal(selectAlertChannel({settings:{...s,onApproval:false},windowFocused:false,documentVisible:false,viewingSessionIds:new Set(),targetSessionId:'s1',kind:'approval'}),'none');

  // Edge detector: first snapshot arms baseline (0 alerts)
  let clock=1000;
  const tracker=createAlertTracker({cooldownMs:4000,now:()=>clock});
  assert.deepEqual(tracker.observeSessions(new Map([
    ['s1',{running:true}],
    ['s2',{running:false}],
  ])),[]);

  // Transition s1 running -> completed emits 1 alert
  clock=2000;
  const completed=tracker.observeSessions(new Map([
    ['s1',{running:false}],
    ['s2',{running:false,pendingInteraction:{kind:'approval',id:'req-1'}}],
  ]),{resolveTitle:id=>id==='s1'?'竞品分析':'活动策划'});
  assert.equal(completed.length,2);
  assert.equal(completed[0].kind,'completed');
  assert.match(completed[0].title,/竞品分析/);
  assert.equal(completed[1].kind,'approval');
  assert.match(completed[1].title,/等待审批/);

  // Same transition within cooldown suppressed
  clock=3000;
  assert.equal(tracker.observeSessions(new Map([['s1',{running:true}]])).length,0);
  clock=3500;
  assert.equal(tracker.observeSessions(new Map([['s1',{running:false}]])).length,0);

  // After cooldown passes, fires again cleanly
  clock=7000;
  assert.equal(tracker.observeSessions(new Map([['s1',{running:true}]])).length,0);
  clock=7200;
  assert.equal(tracker.observeSessions(new Map([['s1',{running:false}]])).length,1);

  // Bot background tasks transitions
  assert.deepEqual(tracker.observeTasks([{id:'t1',status:'running',targetBotId:'b1',targetSessionId:'s-w1',subject:'导出报表',revision:1}]),[]);
  clock=8000;
  const taskAlerts=tracker.observeTasks(
    [{id:'t1',status:'waiting',targetBotId:'b1',targetSessionId:'s-w1',subject:'导出报表',revision:2}],
    {resolveBotName:()=>'京东自营组长'},
  );
  assert.equal(taskAlerts.length,1);
  assert.equal(taskAlerts[0].kind,'approval');
  assert.match(taskAlerts[0].title,/京东自营组长/);
});

test('Structured Handoff extracts facts, builds deterministic fallback, and enforces HTTP owner & same-origin auth',async()=>{
  const events=[
    {type:'turn/start'},
    {type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'帮我排查支付回调超时问题'}]}},
    {type:'tool/call',data:{arguments:{path:'src/pay/callback.js'}}},
    {type:'assistant/message',data:{content:[{type:'text',text:'已定位到 webhook 重试缺少幂等锁，修改了 callback.js，下一步补并发测试。'}]}},
    {type:'turn/end',data:{reason:{kind:'completed'}}},
  ];
  const facts=extractSessionHandoffFacts(events);
  assert.equal(facts.turns,1);
  assert.equal(facts.messages.length,2);
  assert.deepEqual(facts.files,['src/pay/callback.js']);

  const brief=buildDeterministicHandoff(facts,{title:'支付超时排查',focus:'重点补并发单测'});
  assert.match(brief,/## 任务目标/);
  assert.match(brief,/## 已完成进展与关键结论/);
  assert.match(brief,/src\/pay\/callback\.js/);
  assert.match(brief,/重点补并发单测/);

  assert.equal(sanitizeHandoffMarkdown('<think>secret</think>\n```markdown\n## 任务目标\n- ok\n```'),'## 任务目标\n- ok');
  assert.match(composeHandoffDeliveryMessage({brief,sourceTitle:'支付超时排查',extraNote:'今天下班前搞定'}),/支付超时排查[\s\S]*今天下班前搞定/);
  assert.match(handoffErrorLabel({code:'HANDOFF_SESSION_NOT_FOUND'}),/未找到源会话/);

  // HTTP route contract test
  const routes=new Map();
  let admitResult={peer:{principal:{kind:'owner'}}};
  const fakeSession={
    id:'s-pay-1',
    title:'支付超时排查',
    snapshotEvents:()=>events,
  };
  const ctx={
    inject:(_deps,fn)=>fn(ctx),
    effect:fn=>fn(),
    get:()=>null,
    connection:{admit:()=>admitResult},
    sessions:{get:id=>id==='s-pay-1'?fakeSession:null},
    webServer:{register:r=>{routes.set(r.path,r.handler);return()=>routes.delete(r.path);}},
  };
  installHandoff(ctx);

  async function req(method,{body,headers={}}={}){
    const raw=body!==undefined?JSON.stringify(body):'';
    const r=Readable.from(raw?[Buffer.from(raw)]:[]);
    r.method=method;
    r.url='/naumi/handoff/prepare';
    r.headers={host:'127.0.0.1:8888',...headers};
    let status=0,out='';
    const res={
      destroyed:false,
      setHeader(){},
      writeHead(code){status=code;return res;},
      end(chunk=''){out+=chunk;},
    };
    await routes.get('/naumi/handoff/prepare')(r,res);
    return {status,body:out?JSON.parse(out):null};
  }

  admitResult={rejection:401};
  assert.equal((await req('POST',{body:{sessionId:'s-pay-1'}})).status,401);
  admitResult={peer:{principal:{kind:'owner'}}};
  assert.equal((await req('POST',{body:{sessionId:'s-pay-1'}})).status,403); // missing header
  assert.equal((await req('POST',{headers:{'x-naumi-handoff':'1',origin:'https://evil.invalid'},body:{sessionId:'s-pay-1'}})).status,403);

  const okHeaders={'x-naumi-handoff':'1',origin:'http://127.0.0.1:8888'};
  assert.equal((await req('POST',{headers:okHeaders,body:{sessionId:'missing'}})).status,404);

  const okRes=await req('POST',{headers:okHeaders,body:{sessionId:'s-pay-1',mode:'fast',focus:'补并发单测'}});
  assert.equal(okRes.status,200);
  assert.equal(okRes.body.ok,true);
  assert.equal(okRes.body.source,'deterministic');
  assert.equal(okRes.body.stats.files,1);
  assert.match(okRes.body.brief,/src\/pay\/callback\.js/);
});

test('Slice 1 assets, preload IPC, and enterprise package closure pass audit',()=>{
  const host=fs.readFileSync('plugins/naumi-enterprise/host.js','utf8');
  const client=fs.readFileSync('plugins/naumi-enterprise/client.js','utf8');
  const preload=fs.readFileSync('desktop/app/preload.cjs','utf8');
  const main=fs.readFileSync('desktop/app/main.cjs','utf8');

  for(const asset of [
    'command-palette-model.js','command-palette.js','command-palette.css',
    'desktop-alerts-model.js','desktop-alerts.js','desktop-alerts.css',
    'handoff-model.js','handoff.js','handoff.css',
  ]){
    assert.ok(host.includes(`'${asset}'`),`host serves ${asset}`);
  }
  assert.ok(host.includes('installHandoff(ctx)'));
  assert.ok(client.includes('installCommandPaletteUI'));
  assert.ok(client.includes('installDesktopAlertsUI'));
  assert.ok(client.includes('installHandoffUI'));
  assert.ok(preload.includes('notifyTurn'));
  assert.ok(preload.includes('onNotificationFocus'));
  assert.ok(main.includes("ipcMain.handle('naumi:turn-notify'"));
  assert.ok(auditPackage(path.resolve('plugins/naumi-enterprise')).files>0);
});

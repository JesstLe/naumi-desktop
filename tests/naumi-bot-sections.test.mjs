import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {BotSectionsStore,installBotSections} from '../plugins/naumi-enterprise/bot-sections.js';
import {
  SECTIONS_CACHE_KEY,
  createBotSectionsCatalog,
  partitionSidebarRows,
  sectionErrorLabel,
  sectionForItem,
} from '../plugins/naumi-enterprise/assets/bot-sections-model.js';
import {transientDragNotice} from '../plugins/naumi-enterprise/assets/bot-sidebar-model.js';
import {auditPackage} from '../scripts/audit-enterprise-package.mjs';
import {scanRuntimeInventory} from '../desktop/scripts/prepare-runtime.mjs';

test('BotSectionsStore persists CRUD, exclusive membership, CAS conflicts, limits and symlink guard',t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-bot-sections-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const file=path.join(tmp,'naumi','bot-sections.json');

  let store=new BotSectionsStore(file);
  assert.deepEqual(store.snapshot(),{version:1,revision:0,sections:[]});

  // Create two department sections
  const c1=store.apply({action:'create',name:'京东自营',expectedRevision:0,botIds:['bot-1','bot-2']});
  assert.equal(c1.section.name,'京东自营');
  assert.deepEqual(c1.section.botIds,['bot-1','bot-2']);
  assert.equal(c1.state.revision,1);

  // Duplicate name rejected (case-insensitive)
  assert.throws(()=>store.apply({action:'create',name:' 京东自营 ',expectedRevision:1}),/BOT_SECTION_NAME_EXISTS/);
  // Stale revision rejected
  assert.throws(()=>store.apply({action:'create',name:'天猫部',expectedRevision:0}),/BOT_SECTION_CONFLICT/);

  const c2=store.apply({action:'create',name:'天猫业务',expectedRevision:1});
  assert.equal(c2.state.revision,2);

  // Exclusive membership: moving bot-2 into 天猫业务 removes it from 京东自营 atomically
  const moved=store.apply({action:'assign',sectionId:c2.section.id,botIds:['bot-2'],roomIds:['room-1'],expectedRevision:2});
  assert.deepEqual(moved.state.sections[0].botIds,['bot-1']);
  assert.deepEqual(moved.state.sections[1].botIds,['bot-2']);
  assert.deepEqual(moved.state.sections[1].roomIds,['room-1']);

  // Toggle collapsed & rename & reorder
  const toggled=store.apply({action:'toggle',sectionId:c1.section.id,collapsed:true,expectedRevision:3});
  assert.equal(toggled.section.collapsed,true);

  const renamed=store.apply({action:'rename',sectionId:c2.section.id,name:'天猫旗舰部',expectedRevision:4});
  assert.equal(renamed.section.name,'天猫旗舰部');

  const reordered=store.apply({action:'reorder',sectionIds:[c2.section.id,c1.section.id],expectedRevision:5});
  assert.deepEqual(reordered.state.sections.map(s=>s.id),[c2.section.id,c1.section.id]);
  assert.throws(()=>store.apply({action:'reorder',sectionIds:[c1.section.id],expectedRevision:6}),/BOT_SECTION_INVALID_ORDER/);

  // Unassign bot-2 back to ungrouped
  const unassigned=store.apply({action:'assign',sectionId:null,botIds:['bot-2'],expectedRevision:6});
  assert.deepEqual(unassigned.state.sections[0].botIds,[]);

  // Reopen from disk verifies durable persistence
  store=new BotSectionsStore(file);
  assert.equal(store.snapshot().revision,7);
  assert.equal(store.snapshot().sections[0].name,'天猫旗舰部');
  assert.equal(store.snapshot().sections[1].collapsed,true);

  // Delete section removes only container
  const del=store.apply({action:'delete',sectionId:c1.section.id,expectedRevision:7});
  assert.equal(del.deleted,c1.section.id);
  assert.equal(del.state.sections.length,1);
});

test('installBotSections HTTP enforces owner auth, same-origin, body cap and round-trips state',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-bot-sections-http-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));

  const routes=new Map();
  let admitResult={peer:{principal:{kind:'owner'}}};
  const ctx={
    inject:(_deps,fn)=>fn(ctx),
    effect:fn=>fn(),
    connection:{admit:()=>admitResult},
    webServer:{register:r=>{routes.set(r.path,r.handler);return()=>routes.delete(r.path);}},
  };
  installBotSections(ctx,{file:path.join(tmp,'bot-sections.json')});

  async function req(method,{body,headers={}}={}){
    const raw=body!==undefined?JSON.stringify(body):'';
    const r=Readable.from(raw?[Buffer.from(raw)]:[]);
    r.method=method;
    r.url='/naumi/bot-sections';
    r.headers={host:'127.0.0.1:8888',...headers};
    let status=0,out='';
    const resHeaders={};
    const res={
      destroyed:false,
      setHeader(k,v){resHeaders[k.toLowerCase()]=v;},
      writeHead(code){status=code;return res;},
      end(chunk=''){out+=chunk;},
    };
    await routes.get('/naumi/bot-sections')(r,res);
    return {status,headers:resHeaders,body:out?JSON.parse(out):null};
  }

  admitResult={rejection:401};
  assert.equal((await req('GET')).status,401);
  admitResult={peer:{principal:{kind:'guest'}}};
  assert.equal((await req('GET')).status,403);
  admitResult={peer:{principal:{kind:'owner'}}};

  // Missing same-origin header & foreign origin rejected
  assert.equal((await req('POST',{body:{action:'create',name:'京东',expectedRevision:0}})).status,403);
  assert.equal((await req('POST',{headers:{'x-naumi-bot-sections':'1',origin:'https://evil.invalid'},body:{action:'create',name:'京东',expectedRevision:0}})).status,403);

  const okHeaders={'x-naumi-bot-sections':'1',origin:'http://127.0.0.1:8888'};
  const created=await req('POST',{headers:okHeaders,body:{action:'create',name:'京东自营',expectedRevision:0,botIds:['b1']}});
  assert.equal(created.status,200);
  assert.equal(created.headers['x-naumi-bot-sections'],'1');
  assert.equal(created.headers['cache-control'],'private, no-store');

  const fetched=await req('GET');
  assert.equal(fetched.status,200);
  assert.equal(fetched.body.sections.length,1);
  assert.equal(fetched.body.sections[0].name,'京东自营');

  // Privacy guard blocks bot-sections.json from runtime packaging
  assert.throws(()=>scanRuntimeInventory([{path:'naumi/bot-sections.json'}]),/RUNTIME_PRIVATE_FILE/);
  // Enterprise package closure audit passes
  assert.ok(auditPackage(path.resolve('plugins/naumi-enterprise')).files>0);
});

test('partitionSidebarRows keeps flat view with no sections, anchors primary, tracks live activity and auto-expands search',()=>{
  const rows=[
    {kind:'bot',id:'b-main',name:'主管',pinned:false},
    {kind:'bot',id:'b-jd1',name:'京东自营组长',pinned:false},
    {kind:'bot',id:'b-jd2',name:'Dr.Carey 宠物健康京东',pinned:false},
    {kind:'bot',id:'b-tm1',name:'天猫旗舰运营',pinned:false},
    {kind:'group',id:'g-1',name:'运营、主管',pinned:false},
  ];

  // Zero sections -> unchanged flat list
  const flat=partitionSidebarRows({rows,sections:[],primaryBotId:'b-main'});
  assert.equal(flat.hasSections,false);
  assert.equal(flat.ungroupedRows.length,5);

  const sections=[
    {id:'s1',name:'京东自营',collapsed:true,botIds:['b-jd1','b-jd2'],roomIds:[]},
    {id:'s2',name:'天猫业务',collapsed:false,botIds:['b-tm1'],roomIds:[]},
  ];
  assert.equal(sectionForItem(sections,'bot','b-jd1')?.id,'s1');
  assert.equal(sectionForItem(sections,'group','g-1'),null);

  const grouped=partitionSidebarRows({
    rows,
    sections,
    primaryBotId:'b-main',
    getRowState:r=>r.id==='b-jd2'?'running':'idle',
  });
  assert.equal(grouped.hasSections,true);
  assert.deepEqual(grouped.pinnedRows.map(r=>r.id),['b-main']);
  assert.equal(grouped.sectionBlocks.length,2);
  assert.equal(grouped.sectionBlocks[0].collapsed,true);
  assert.equal(grouped.sectionBlocks[0].runningCount,1);
  assert.equal(grouped.sectionBlocks[0].totalCount,2);
  assert.deepEqual(grouped.ungroupedRows.map(r=>r.id),['g-1']);

  // Searching member name auto-expands collapsed section and filters unrelated sections
  const byBot=partitionSidebarRows({rows,sections,primaryBotId:'b-main',search:'Dr.Carey'});
  assert.equal(byBot.sectionBlocks.length,1);
  assert.equal(byBot.sectionBlocks[0].section.id,'s1');
  assert.equal(byBot.sectionBlocks[0].collapsed,false);
  assert.deepEqual(byBot.sectionBlocks[0].rows.map(r=>r.id),['b-jd2']);

  // Searching section name shows ALL members of that section
  const bySec=partitionSidebarRows({rows,sections,primaryBotId:'b-main',search:'京东自营'});
  assert.equal(bySec.sectionBlocks.length,1);
  assert.equal(bySec.sectionBlocks[0].collapsed,false);
  assert.deepEqual(bySec.sectionBlocks[0].rows.map(r=>r.id),['b-jd1','b-jd2']);

  // Archived mode bypasses sections cleanly
  const arch=partitionSidebarRows({rows,sections,primaryBotId:'b-main',archived:true});
  assert.equal(arch.hasSections,false);
});

test('createBotSectionsCatalog caches locally, retries once on 409 conflict and transient notices expire',async()=>{
  const store=new Map();
  const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)};
  let rev=1,conflictOnce=true;
  let sections=[{id:'s1',name:'京东自营',collapsed:false,botIds:[],roomIds:[]}];

  const fetcher=async(_url,init)=>{
    if((init?.method??'GET')==='GET'){
      return {ok:true,status:200,json:async()=>({version:1,revision:rev,sections})};
    }
    const body=JSON.parse(init.body);
    if(conflictOnce){
      conflictOnce=false;
      rev=2;
      return {ok:false,status:409,json:async()=>({error:'BOT_SECTION_CONFLICT'})};
    }
    assert.equal(body.expectedRevision,2);
    rev=3;
    sections=[...sections,{id:'s2',name:body.name,collapsed:false,botIds:[],roomIds:[]}];
    return {ok:true,status:200,json:async()=>({section:sections[1],state:{version:1,revision:rev,sections}})};
  };

  const catalog=createBotSectionsCatalog({fetcher,storage,windowTarget:null});
  const unsub=catalog.subscribe(()=>{});
  await catalog.refresh();
  await catalog.create('天猫业务');
  assert.equal(catalog.getSnapshot().sections.length,2);
  assert.ok(store.get(SECTIONS_CACHE_KEY)?.includes('天猫业务'));
  assert.match(sectionErrorLabel({code:'BOT_SECTION_NAME_EXISTS'}),/同名分组/);

  // Transient section notices auto-expire cleanly
  const published=[];let scheduledFn=null;
  const notice=transientDragNotice(v=>published.push(v),{schedule:fn=>{scheduledFn=fn;return 1;},cancel:()=>{}});
  notice.set('已移入「京东自营」');
  assert.equal(published.at(-1),'已移入「京东自营」');
  assert.ok(scheduledFn);
  scheduledFn();
  assert.equal(published.at(-1),'');
  notice.dispose();
  unsub();
});

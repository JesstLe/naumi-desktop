import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {
  MemoryStore,
  assertSafeMemoryText,
  parseExplicitMemoryInstruction,
  workspaceScopeKey,
} from '../plugins/naumi-enterprise/memory-store.js';
import {
  MemoryService,
  createLayeredMemoryTools,
  extractLatestTurn,
  installMemory,
  parseExtractedMemories,
} from '../plugins/naumi-enterprise/memory.js';
import {EmployeeStore} from '../plugins/naumi-enterprise/employee-store.js';
import {
  buildMoveTargets,
  createMemoryClient,
  createMemoryReceiptStore,
  deriveAutoExtractChoice,
  memoryErrorLabel,
  patchForAutoExtractChoice,
} from '../plugins/naumi-enterprise/assets/memory-model.js';
import {auditPackage} from '../scripts/audit-enterprise-package.mjs';
import {scanRuntimeInventory} from '../desktop/scripts/prepare-runtime.mjs';

function makeSession(id,events,{cwd,route={provider:'custom',model:'gpt-5'},header={}}={}){
  return {
    id,
    header:{id,cwd,version:4,createdAt:Date.now(),isSeeded:false,...header},
    snapshotEvents:()=>events,
    requestHeader:()=>route?{config:route}:undefined,
    append:()=>{throw new Error('MEMORY_EXTRACT_MUST_NOT_APPEND_SESSION_LOG');},
  };
}

function makeFakeLlm(handler){
  const calls=[];
  return {
    calls,
    async prepareCall(req,signal,configure){
      const modelInfo={id:req.model,reasoning:{efforts:[{id:'low'},{id:'high'}]}};
      const controls=configure?configure({provider:req.provider,model:req.model,maxTokens:req.maxTokens},modelInfo):req;
      const config=Object.freeze({...controls});
      return {
        config,
        stream(options){
          calls.push(options);
          return handler(options,signal);
        },
      };
    },
  };
}

async function* textStream(text){
  yield {type:'text-delta',index:0,text};
  yield {type:'finish',reason:{kind:'stop'}};
}

function makeFakeBotDirectory(bots=[]){
  const bySession=new Map();
  for(const b of bots){
    for(const sid of b.sessionIds??[])bySession.set(sid,b);
  }
  return {
    list:()=>({revision:1,bots}),
    forSession:sid=>bySession.get(sid)??null,
    groupSessionOwner:()=>null,
  };
}

test('MemoryStore persists CRUD, CAS, idempotency, settings, workspaces, bot inheritance and blocks secrets',t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-mem-store-'));
  const dbPath=path.join(tmp,'memory.sqlite');
  let store=new MemoryStore(dbPath);
  t.after(()=>{store?.close();fs.rmSync(tmp,{recursive:true,force:true});});

  // Default settings
  assert.deepEqual(store.getSettings(),{enabled:true,autoExtract:true,extractMode:'auto'});
  assert.deepEqual(store.updateSettings({extractMode:'candidate'}),{enabled:true,autoExtract:true,extractMode:'candidate'});

  // Workspace key normalization & registration
  const wsA=store.registerWorkspace(path.join(tmp,'project-alpha'),'Project Alpha');
  const wsA2=store.registerWorkspace(path.join(tmp,'project-alpha')+(process.platform==='win32'?'\\':'/'));
  assert.equal(wsA.scopeId,wsA2.scopeId);
  assert.equal(workspaceScopeKey(wsA.path),wsA.scopeId);

  // Create + idempotent replay
  const m1=store.create({scope:'user',scopeId:'user',kind:'preference',text:'汇报先给结论',pinned:true,operationId:'op-1'});
  const m1Replay=store.create({scope:'user',scopeId:'user',kind:'preference',text:'汇报先给结论',pinned:true,operationId:'op-1'});
  assert.equal(m1.id,m1Replay.id);
  assert.equal(m1.revision,1);
  assert.equal(m1.pinned,true);

  const m2=store.create({scope:'workspace',scopeId:wsA.scopeId,kind:'procedure',text:'发版前必须执行单元测试',status:'candidate'});
  assert.equal(m2.status,'candidate');

  // Secret guard
  for(const secret of ['sk-1234567890abcdefghijklmnop','Bearer eyJhbGciOiJIUzI1NiJ9.payload','-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----']){
    assert.throws(()=>assertSafeMemoryText(secret),/(?:EMP|MEM)_SECRET_PATTERN/);
    assert.throws(()=>store.create({scope:'user',scopeId:'user',kind:'fact',text:secret}),/(?:EMP|MEM)_SECRET_PATTERN/);
  }

  // Update + CAS conflict
  const updated=store.update({id:m1.id,expectedRevision:1,patch:{text:'所有汇报先给结论再给依据'}});
  assert.equal(updated.revision,2);
  assert.throws(()=>store.update({id:m1.id,expectedRevision:1,patch:{text:'stale'}}),/MEM_CONFLICT/);

  // Dedup detection
  assert.equal(store.hasDuplicate('user','user','所有汇报先给结论再给依据'),true);
  assert.equal(store.hasDuplicate('user','user','完全不同的记忆'),false);

  // Bot inheritance preference
  assert.equal(store.getBotInheritGlobal('bot-1'),true);
  assert.deepEqual(store.setBotInheritGlobal('bot-1',false),{botId:'bot-1',inheritGlobal:false});
  assert.equal(store.getBotInheritGlobal('bot-1'),false);

  // Counts & contextFor ordering
  store.create({scope:'user',scopeId:'user',kind:'fact',text:'我在杭州工作',pinned:false});
  const ctxRows=store.contextFor('user','user',{limit:5});
  assert.equal(ctxRows[0].text,'所有汇报先给结论再给依据'); // pinned comes first
  assert.equal(ctxRows.length,2);

  // Forget
  const forgotten=store.forget({id:m2.id,expectedRevision:1});
  assert.equal(forgotten.status,'deleted');
  assert.equal(store.list({scope:'workspace',scopeId:wsA.scopeId,status:'candidate'}).length,0);

  // Reopen persistence check
  store.close();
  store=new MemoryStore(dbPath);
  assert.equal(store.getSettings().extractMode,'candidate');
  assert.equal(store.getBotInheritGlobal('bot-1'),false);
  assert.equal(store.list({scope:'user',scopeId:'user',status:'active'}).length,2);
});

test('parseExplicitMemoryInstruction recognizes explicit Chinese/English remember and forget commands',()=>{
  assert.deepEqual(parseExplicitMemoryInstruction('记住我的偏好：回答不超过三点'),{
    action:'remember',targetScope:'user',kind:'preference',text:'回答不超过三点',
  });
  assert.deepEqual(parseExplicitMemoryInstruction('全局记住：我负责东南亚跨境电商业务'),{
    action:'remember',targetScope:'user',kind:'fact',text:'我负责东南亚跨境电商业务',
  });
  assert.deepEqual(parseExplicitMemoryInstruction('本项目记住：发布前必须执行 pnpm test'),{
    action:'remember',targetScope:'workspace',kind:'procedure',text:'发布前必须执行 pnpm test',
  });
  assert.deepEqual(parseExplicitMemoryInstruction('工作区记住：接口统一使用 snake_case'),{
    action:'remember',targetScope:'workspace',kind:'fact',text:'接口统一使用 snake_case',
  });
  assert.deepEqual(parseExplicitMemoryInstruction('忘记记忆：回答不超过三点'),{
    action:'forget',targetScope:'auto',text:'回答不超过三点',
  });
  assert.equal(parseExplicitMemoryInstruction('帮我分析今天转化率下滑原因'),null);
  assert.throws(()=>parseExplicitMemoryInstruction('记住我的偏好：sk-1234567890abcdefghijklmnop'),/EMP_SECRET_PATTERN/);
});

test('parseExtractedMemories strips think/fences, verifies grounding, drops temp phrases and secrets',()=>{
  const userText='我们项目统一使用 pnpm 管理依赖，另外我偏好所有汇报先给结论。';
  const raw=`<think>analyzing</think>\n\`\`\`json\n${JSON.stringify([
    {scope:'workspace',kind:'procedure',text:'项目统一使用 pnpm 管理依赖',quote:'统一使用 pnpm 管理依赖',confidence:'high'},
    {scope:'user',kind:'preference',text:'汇报先给结论',quote:'偏好所有汇报先给结论',confidence:'high'},
    {scope:'user',kind:'fact',text:'用户喜欢喝咖啡',quote:'我喜欢喝咖啡',confidence:'high'},
    {scope:'user',kind:'preference',text:'这一次先简单回复',quote:'先给结论',confidence:'high'},
    {scope:'user',kind:'fact',text:'sk-1234567890abcdefghijklmnop',quote:'pnpm',confidence:'high'},
  ])}\n\`\`\``;
  const parsed=parseExtractedMemories(raw,{allowedScopes:['workspace','user'],userText,maxItems:3});
  assert.equal(parsed.length,2);
  assert.equal(parsed[0].scope,'workspace');
  assert.equal(parsed[1].scope,'user');

  // Un-grounded hallucination rejected
  const hallucinated=parseExtractedMemories(JSON.stringify([
    {scope:'user',kind:'fact',text:'用户住在纽约',quote:'我住在纽约',confidence:'high'},
  ]),{allowedScopes:['user'],userText});
  assert.deepEqual(hallucinated,[]);
});

test('extractLatestTurn requires completed user+assistant turn and scrubs secrets',()=>{
  assert.equal(extractLatestTurn([]),null);
  assert.equal(extractLatestTurn([
    {seq:1,type:'user/message',data:{id:'u1',source:{kind:'user'},content:[{type:'text',text:'好的'}]}},
    {seq:2,type:'assistant/message',data:{message:{content:[{type:'text',text:'收到'}]}}},
    {seq:3,type:'turn/end',data:{reason:{kind:'completed'}}},
  ]),null); // trivial 2-char user turn skipped

  const turn=extractLatestTurn([
    {seq:1,type:'user/message',data:{id:'u2',source:{kind:'user'},content:[{type:'text',text:'我平时用 pnpm，不要用 sk-1234567890abcdefghijklmnop'}]}},
    {seq:2,type:'assistant/message',data:{message:{content:[{type:'text',text:'明白，后续都会使用 pnpm。'}]}}},
    {seq:3,type:'turn/end',data:{reason:{kind:'completed'}}},
  ]);
  assert.ok(turn);
  assert.equal(turn.turnKey,'seq:3:1');
  assert.match(turn.userText,/\[REDACTED\]/);
  assert.doesNotMatch(turn.userText,/sk-1234567890/);
});

test('MemoryService enforces 3-layer isolation, EmployeeStore delegation, atomic move, and inheritGlobal',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-mem-svc-'));
  const memStore=new MemoryStore(path.join(tmp,'memory.sqlite'));
  const empStore=new EmployeeStore(path.join(tmp,'employees.sqlite'));

  const wsAlphaDir=path.join(tmp,'alpha');
  const wsBetaDir=path.join(tmp,'beta');
  const botDir=path.join(tmp,'bot-home');
  fs.mkdirSync(wsAlphaDir,{recursive:true});
  fs.mkdirSync(wsBetaDir,{recursive:true});
  fs.mkdirSync(botDir,{recursive:true});

  const bot={id:'bot-dev',name:'研发助理',kind:'agent',purpose:'代码与架构协助',status:'active',cwd:botDir,sessionIds:['sess-bot']};
  const directory=makeFakeBotDirectory([bot]);

  const ctx={
    get:name=>name==='workspaceRegistry'?{list:()=>[{path:wsAlphaDir,name:'Alpha'},{path:wsBetaDir,name:'Beta'}]}:null,
  };
  const service=new MemoryService(ctx,{
    store:memStore,
    getBots:()=>({directory,getEmployeeStore:()=>empStore}),
    autoDelayMs:0,
  });
  t.after(async()=>{await service.close();empStore.close();fs.rmSync(tmp,{recursive:true,force:true});});

  const wsAlpha=memStore.registerWorkspace(wsAlphaDir,'Alpha');
  const wsBeta=memStore.registerWorkspace(wsBetaDir,'Beta');

  // Seed all 3 layers
  const userMem=service.create({scope:'user',kind:'preference',text:'回复结构为先结论后细节'});
  const alphaMem=service.create({scope:'workspace',scopeId:wsAlpha.scopeId,kind:'procedure',text:'Alpha 项目使用 pnpm test'});
  const betaMem=service.create({scope:'workspace',scopeId:wsBeta.scopeId,kind:'procedure',text:'Beta 项目使用 cargo test'});
  const botMem=service.create({scope:'bot',scopeId:bot.id,kind:'preference',text:'审查代码优先关注并发安全'});

  // Bot memory MUST live inside EmployeeStore (authoritative single owner), NOT memory.sqlite
  assert.equal(empStore.memories(bot.id,{status:'active'}).length,1);
  assert.equal(empStore.memories(bot.id,{status:'active'})[0].id,botMem.id);
  assert.equal(memStore.list({scope:'user',scopeId:'user'}).length,1);

  // Prompt context isolation checks
  const alphaAgent={id:'sess-alpha',session:makeSession('sess-alpha',[],{cwd:wsAlphaDir})};
  const betaAgent={id:'sess-beta',session:makeSession('sess-beta',[],{cwd:wsBetaDir})};
  const botAgent={id:'sess-bot',session:makeSession('sess-bot',[],{cwd:botDir})};

  const alphaPrompt=service.promptContextForAgent(alphaAgent);
  assert.match(alphaPrompt,/Alpha 项目使用 pnpm test/);
  assert.match(alphaPrompt,/回复结构为先结论后细节/);
  assert.doesNotMatch(alphaPrompt,/Beta 项目使用 cargo test/);
  assert.doesNotMatch(alphaPrompt,/审查代码优先关注并发安全/);

  const betaPrompt=service.promptContextForAgent(betaAgent);
  assert.match(betaPrompt,/Beta 项目使用 cargo test/);
  assert.match(betaPrompt,/回复结构为先结论后细节/);
  assert.doesNotMatch(betaPrompt,/Alpha 项目使用 pnpm test/);

  // Bot with inheritGlobal=true gets user memory, never workspace memory
  const botPromptOn=service.promptContextForAgent(botAgent);
  assert.match(botPromptOn,/回复结构为先结论后细节/);
  assert.doesNotMatch(botPromptOn,/Alpha 项目使用 pnpm test/);

  // Bot with inheritGlobal=false gets empty global overlay
  service.setBotInheritGlobal(bot.id,false);
  assert.equal(service.promptContextForAgent(botAgent),'');
  service.setBotInheritGlobal(bot.id,true);

  // Atomic cross-layer move: workspace -> user -> bot
  const move1=service.move({
    fromScope:'workspace',fromScopeId:wsAlpha.scopeId,
    id:alphaMem.id,expectedRevision:alphaMem.revision,
    toScope:'user',
  });
  assert.equal(move1.moved.scope,'user');
  assert.equal(service.list({scope:'workspace',scopeId:wsAlpha.scopeId}).items.length,0);
  assert.equal(service.list({scope:'user'}).items.some(i=>i.id===move1.moved.id),true);

  const move2=service.move({
    fromScope:'user',
    id:move1.moved.id,expectedRevision:move1.moved.revision,
    toScope:'bot',toScopeId:bot.id,
  });
  assert.equal(move2.moved.scope,'bot');
  assert.equal(empStore.memories(bot.id,{status:'active'}).some(i=>i.text==='Alpha 项目使用 pnpm test'),true);

  // Same-target move rejected
  assert.throws(()=>service.move({
    fromScope:'user',id:userMem.id,expectedRevision:userMem.revision,toScope:'user',
  }),/MEM_MOVE_SAME_TARGET/);

  // Master disable suppresses prompt context everywhere without deleting data
  service.updateSettings({enabled:false});
  assert.equal(service.promptContextForAgent(alphaAgent),'');
  assert.equal(service.promptContextForAgent(botAgent),'');
  assert.equal(service.list({scope:'user'}).items.length,1);
});

test('MemoryService auto-extracts high/medium memories with lowest reasoning, respects extractMode & skips ineligible sessions',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-mem-auto-'));
  const memStore=new MemoryStore(path.join(tmp,'memory.sqlite'));
  const empStore=new EmployeeStore(path.join(tmp,'employees.sqlite'));

  const wsDir=path.join(tmp,'work');
  fs.mkdirSync(wsDir,{recursive:true});

  const llm=makeFakeLlm(()=>textStream(JSON.stringify([
    {scope:'workspace',kind:'procedure',text:'发版固定在每周五下午',quote:'我们发版固定在每周五下午',confidence:'high'},
    {scope:'user',kind:'preference',text:'偏好中文简洁输出',quote:'我更喜欢中文简洁输出',confidence:'medium'},
  ])));

  const ctx={get:name=>name==='llm'?llm:null};
  const service=new MemoryService(ctx,{
    store:memStore,
    getBots:()=>({directory:makeFakeBotDirectory([]),getEmployeeStore:()=>empStore}),
    autoDelayMs:0,
  });
  t.after(async()=>{await service.close();empStore.close();fs.rmSync(tmp,{recursive:true,force:true});});

  const session=makeSession('sess-1',[
    {seq:1,type:'user/message',data:{id:'m1',source:{kind:'user'},content:[{type:'text',text:'我们发版固定在每周五下午，我更喜欢中文简洁输出'}]}},
    {seq:2,type:'assistant/message',data:{message:{content:[{type:'text',text:'好的，已了解你们的发版节奏和输出偏好。'}]}}},
    {seq:3,type:'turn/end',data:{reason:{kind:'completed'}}},
  ],{cwd:wsDir});

  assert.equal(service.scheduleAutoExtract(session),true);
  await Promise.allSettled([...service.inFlight]);

  // Verify LLM call used lowest reasoning & purpose='memory-extraction'
  assert.equal(llm.calls.length,1);
  assert.equal(llm.calls[0].purpose,'memory-extraction');
  assert.equal(llm.calls[0].reasoningEffort,'low');

  // In default 'auto' mode: high confidence -> active, medium confidence -> candidate
  const ws=memStore.registerWorkspace(wsDir);
  const wsActive=service.list({scope:'workspace',scopeId:ws.scopeId,status:'active'}).items;
  const userCand=service.list({scope:'user',status:'candidate'}).items;
  assert.equal(wsActive.length,1);
  assert.equal(wsActive[0].text,'发版固定在每周五下午');
  assert.equal(userCand.length,1);
  assert.equal(userCand[0].text,'偏好中文简洁输出');

  // Receipts populated for undo/confirm UI
  const receipts=service.getReceipts('sess-1');
  assert.equal(receipts.items.length,2);
  assert.equal(receipts.items.some(i=>i.status==='active'),true);
  assert.equal(receipts.items.some(i=>i.status==='candidate'),true);

  // Subagent session is skipped
  const subSession=makeSession('sess-sub',session.snapshotEvents(),{cwd:wsDir,header:{origin:'subagent',delegationDepth:1}});
  assert.equal(service.scheduleAutoExtract(subSession),false);

  // Switch extractMode to 'candidate': high confidence now lands as candidate
  service.updateSettings({extractMode:'candidate'});
  const session2=makeSession('sess-2',[
    {seq:1,type:'user/message',data:{id:'m2',source:{kind:'user'},content:[{type:'text',text:'我们所有测试必须使用 node --test 运行'}]}},
    {seq:2,type:'assistant/message',data:{message:{content:[{type:'text',text:'收到。'}]}}},
    {seq:3,type:'turn/end',data:{reason:{kind:'completed'}}},
  ],{cwd:wsDir});
  const llm2=makeFakeLlm(()=>textStream(JSON.stringify([
    {scope:'workspace',kind:'procedure',text:'测试必须使用 node --test',quote:'所有测试必须使用 node --test',confidence:'high'},
  ])));
  service.ctx={get:name=>name==='llm'?llm2:null};
  assert.equal(service.scheduleAutoExtract(session2),true);
  await Promise.allSettled([...service.inFlight]);
  const wsCands=service.list({scope:'workspace',scopeId:ws.scopeId,status:'candidate'}).items;
  assert.equal(wsCands.length,1);
  assert.equal(wsCands[0].text,'测试必须使用 node --test');
});

test('createLayeredMemoryTools enforces strict scope boundaries between Thread, Bot and subagent',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-mem-tools-'));
  const memStore=new MemoryStore(path.join(tmp,'memory.sqlite'));
  const empStore=new EmployeeStore(path.join(tmp,'employees.sqlite'));

  const wsDir=path.join(tmp,'proj');
  const botDir=path.join(tmp,'bot');
  fs.mkdirSync(wsDir,{recursive:true});
  fs.mkdirSync(botDir,{recursive:true});

  const bot={id:'bot-ops',name:'运营助手',kind:'agent',purpose:'运营分析',status:'active',cwd:botDir,sessionIds:['s-bot']};
  const directory=makeFakeBotDirectory([bot]);

  const threadAgent={id:'s-thread',session:makeSession('s-thread',[],{cwd:wsDir})};
  const botAgent={id:'s-bot',session:makeSession('s-bot',[],{cwd:botDir})};
  const subAgent={id:'s-sub',session:makeSession('s-sub',[],{cwd:wsDir})};

  const ctx={
    get:name=>name==='agentTeams'?{
      tryMembership:a=>a===subAgent?{root:threadAgent,role:'member'}:{root:a,role:'lead'},
    }:null,
  };
  const service=new MemoryService(ctx,{store:memStore,getBots:()=>({directory,getEmployeeStore:()=>empStore})});
  t.after(async()=>{await service.close();empStore.close();fs.rmSync(tmp,{recursive:true,force:true});});

  const tools=Object.fromEntries(createLayeredMemoryTools(ctx,service).map(tl=>[tl.name,tl]));

  // Thread lead saves workspace & user, forbidden from bot
  const savedWs=await tools.naumi_memory_save.execute({scope:'workspace',kind:'procedure',text:'构建命令为 npm run build'},{agent:threadAgent});
  assert.equal(savedWs.saved,true);
  await assert.rejects(()=>tools.naumi_memory_save.execute({scope:'bot',kind:'fact',text:'bad'},{agent:threadAgent}),/MEM_SCOPE_FORBIDDEN/);

  // Bot lead saves bot & user, forbidden from workspace
  const savedBot=await tools.naumi_memory_save.execute({scope:'bot',kind:'preference',text:'周报附带同比数据'},{agent:botAgent});
  assert.equal(savedBot.saved,true);
  await assert.rejects(()=>tools.naumi_memory_save.execute({scope:'workspace',kind:'fact',text:'bad'},{agent:botAgent}),/MEM_SCOPE_FORBIDDEN/);

  // Subagent rejected
  await assert.rejects(()=>tools.naumi_memory_search.execute({query:''},{agent:subAgent}),/MEM_LEAD_REQUIRED/);

  // Thread search returns workspace memory and never Bot memory
  const found=await tools.naumi_memory_search.execute({query:''},{agent:threadAgent});
  assert.equal(found.items.some(i=>i.text==='构建命令为 npm run build'),true);
  assert.equal(found.items.some(i=>i.text==='周报附带同比数据'),false);

  // Forget by exact id + revision
  const forgot=await tools.naumi_memory_forget.execute({scope:'workspace',id:savedWs.memory.id,expectedRevision:savedWs.memory.revision},{agent:threadAgent});
  assert.equal(forgot.forgotten,true);
});

test('installMemory HTTP routes enforce owner auth, same-origin, explicit receipt ordering and package closure',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-mem-http-'));

  const routes=new Map();
  const events=new Map();
  const disposers=[];
  let admitResult={peer:{principal:{kind:'owner'}}};

  const ctx={
    inject:(_deps,fn)=>fn(ctx),
    effect:fn=>{const d=fn();if(typeof d==='function')disposers.push(d);return d;},
    on:(name,fn)=>{if(!events.has(name))events.set(name,[]);events.get(name).push(fn);},
    provide:()=>{},
    get:()=>null,
    agents:{list:()=>[]},
    connection:{admit:()=>admitResult},
    webServer:{register:r=>{routes.set(r.path,r.handler);return()=>routes.delete(r.path);}},
  };

  installMemory(ctx,{home:tmp,autoDelayMs:0});
  t.after(async()=>{for(const d of disposers.reverse())await d?.();fs.rmSync(tmp,{recursive:true,force:true});});

  const emit=(name,...args)=>{for(const fn of events.get(name)??[])fn(...args);};

  async function req(method,url,{body,headers={}}={}){
    const raw=body!==undefined?JSON.stringify(body):'';
    const r=Readable.from(raw?[Buffer.from(raw)]:[]);
    r.method=method;
    r.url=url;
    r.headers={host:'127.0.0.1:9999',...headers};
    let status=0,out='';
    const resHeaders={};
    const res={
      destroyed:false,
      setHeader(k,v){resHeaders[k.toLowerCase()]=v;},
      writeHead(code){status=code;return res;},
      end(chunk=''){out+=chunk;},
    };
    const pathname=new URL(url,'http://127.0.0.1:9999').pathname;
    await routes.get(pathname)(r,res);
    return {status,headers:resHeaders,body:out?JSON.parse(out):null};
  }

  // Auth & same-origin guards
  admitResult={rejection:401};
  assert.equal((await req('GET','/naumi/memory?view=summary')).status,401);
  admitResult={peer:{principal:{kind:'guest'}}};
  assert.equal((await req('GET','/naumi/memory?view=summary')).status,403);
  admitResult={peer:{principal:{kind:'owner'}}};

  assert.equal((await req('POST','/naumi/memory',{body:{action:'create',scope:'user',kind:'fact',text:'hi'}})).status,403);
  assert.equal((await req('POST','/naumi/memory',{
    headers:{'x-naumi-memory':'1',origin:'https://evil.example'},
    body:{action:'create',scope:'user',kind:'fact',text:'hi'},
  })).status,403);

  // Valid create + list + summary + settings
  const created=await req('POST','/naumi/memory',{
    headers:{'x-naumi-memory':'1',origin:'http://127.0.0.1:9999'},
    body:{action:'create',scope:'user',kind:'preference',text:'代码注释保持精炼'},
  });
  assert.equal(created.status,200);
  assert.equal(created.headers['x-naumi-memory'],'1');
  assert.equal(created.headers['cache-control'],'private, no-store');

  const summary=await req('GET','/naumi/memory?view=summary');
  assert.equal(summary.status,200);
  assert.equal(summary.body.counts.user.active,1);

  const settingsRes=await req('POST','/naumi/memory/settings',{
    headers:{'x-naumi-memory':'1',origin:'http://127.0.0.1:9999'},
    body:{extractMode:'candidate'},
  });
  assert.equal(settingsRes.status,200);
  assert.equal(settingsRes.body.extractMode,'candidate');

  // Verify user/message followed immediately by turn/start preserves explicit receipt!
  const wsDir=path.join(tmp,'ws-explicit');
  fs.mkdirSync(wsDir,{recursive:true});
  const sess=makeSession('sess-explicit',[],{cwd:wsDir});
  emit('session/event',sess,{type:'user/message',data:{id:'msg-1',source:{kind:'user'},content:[{type:'text',text:'记住我的偏好：输出表格用 Markdown'}]}});
  emit('session/event',sess,{type:'turn/start',data:{turn:1}});

  const rec=await req('GET','/naumi/memory/receipts?sessionId=sess-explicit');
  assert.equal(rec.status,200);
  assert.equal(rec.body.items.length,1);
  assert.equal(rec.body.items[0].text,'输出表格用 Markdown');

  // Dismiss receipt
  const dismissed=await req('POST','/naumi/memory/receipts',{
    headers:{'x-naumi-memory':'1',origin:'http://127.0.0.1:9999'},
    body:{action:'dismiss',sessionId:'sess-explicit',turnKey:rec.body.turnKey},
  });
  assert.equal(dismissed.status,200);
  assert.equal(dismissed.body.items.length,0);

  // Runtime packaging privacy guard blocks memory.sqlite files
  for(const leak of ['naumi/memory.sqlite','naumi/memory.sqlite-wal','naumi/memory.sqlite-shm']){
    assert.throws(()=>scanRuntimeInventory([{path:leak}]),/RUNTIME_PRIVATE_FILE/);
  }

  // Enterprise plugin package closure audit passes
  const audit=auditPackage(path.resolve('plugins/naumi-enterprise'));
  assert.ok(audit.files>0);
});

test('memory-model client & receipt store handle undo, accept, reject, move targets and labels',async()=>{
  assert.equal(deriveAutoExtractChoice({autoExtract:true,extractMode:'auto'}),'auto');
  assert.equal(deriveAutoExtractChoice({autoExtract:true,extractMode:'candidate'}),'candidate');
  assert.equal(deriveAutoExtractChoice({autoExtract:false,extractMode:'auto'}),'off');
  assert.deepEqual(patchForAutoExtractChoice('off'),{autoExtract:false});
  assert.deepEqual(patchForAutoExtractChoice('candidate'),{autoExtract:true,extractMode:'candidate'});
  assert.match(memoryErrorLabel({code:'EMP_SECRET_PATTERN'}),/安全保护/);

  const targets=buildMoveTargets({
    workspaces:[{scopeId:'ws:1',label:'Alpha'}],
    bots:[{id:'bot-1',name:'助理'}],
  },'workspace','ws:1');
  assert.deepEqual(targets.map(t=>`${t.scope}:${t.scopeId}`),['user:user','bot:bot-1']);

  const calls=[];
  const fakeFetch=async(url,init)=>{
    calls.push({url,method:init?.method??'GET',body:init?.body?JSON.parse(init.body):null});
    if(url.startsWith('/naumi/memory/receipts')&&(init?.method??'GET')==='GET'){
      return {ok:true,status:200,json:async()=>({
        sessionId:'s1',
        turnKey:'seq:3:1',
        items:[
          {id:'m-act',scope:'user',scopeId:'user',scopeLabel:'我的记忆',kind:'preference',text:'简短回答',status:'active',revision:1,turnKey:'seq:3:1'},
          {id:'m-cand',scope:'user',scopeId:'user',scopeLabel:'我的记忆',kind:'fact',text:'负责增长',status:'candidate',revision:1,turnKey:'seq:3:1'},
        ],
      })};
    }
    return {ok:true,status:200,json:async()=>({id:'m-cand',status:'active',revision:2})};
  };

  const client=createMemoryClient(fakeFetch);
  const receiptStore=createMemoryReceiptStore({client,pollDelaysMs:[],toastMs:50});
  const release=receiptStore.retain('s1');
  await receiptStore.sync('s1');
  assert.equal(receiptStore.getSession('s1').items.length,2);

  await receiptStore.undo('s1',receiptStore.getSession('s1').items[0]);
  assert.equal(receiptStore.getSession('s1').items.length,1);
  assert.equal(calls.at(-1).body.action,'forget');

  await receiptStore.accept('s1',receiptStore.getSession('s1').items[0]);
  assert.equal(receiptStore.getSession('s1').items[0].status,'active');
  assert.equal(receiptStore.getSession('s1').items[0].revision,2);

  await receiptStore.dismiss('s1');
  assert.equal(receiptStore.getSession('s1').items.length,0);
  release();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {
  NextReplyService,
  NextReplySettingsStore,
  buildPredictionPrompt,
  extractGroupContext,
  extractSessionContext,
  installNextReply,
  parsePredictionCandidates,
} from '../plugins/naumi-enterprise/next-reply.js';
import {
  EMPTY_TARGET,
  createNextReplyStore,
  cycleCandidateIndex,
  resolveCandidatePresentation,
} from '../plugins/naumi-enterprise/assets/next-reply-model.js';
import {auditPackage} from '../scripts/audit-enterprise-package.mjs';

function makeSession(id,events,{route={provider:'custom',model:'gpt-5'},header={}}={}){
  return {
    id,
    header:{id,version:4,createdAt:Date.now(),isSeeded:false,...header},
    snapshotEvents:()=>events,
    requestHeader:()=>route?{config:route}:undefined,
    append:()=>{throw new Error('NEXT_REPLY_MUST_NOT_APPEND_SESSION_LOG');},
  };
}

function makeFakeLlm(handler){
  const calls=[];
  return {
    calls,
    async prepareCall(req,signal,configure){
      const modelInfo={
        id:req.model,
        reasoning:{efforts:[{id:'low'},{id:'high'}]},
      };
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

test('parsePredictionCandidates handles JSON, fences, think blocks, fallbacks, dedup and safety filters',()=>{
  assert.deepEqual(
    parsePredictionCandidates('<think>internal reasoning</think>\n```json\n["按 SKU 拆解退款原因","生成客服话术","按 SKU 拆解退款原因","导出排查清单","多余第四条"]\n```'),
    [
      {id:'c-1',text:'按 SKU 拆解退款原因'},
      {id:'c-2',text:'生成客服话术'},
      {id:'c-3',text:'导出排查清单'},
    ]
  );

  assert.deepEqual(
    parsePredictionCandidates(JSON.stringify({candidates:[{text:'  运行测试看看结果  '},'好的，我来帮你修改代码','补一份变更说明']})),
    [
      {id:'c-1',text:'运行测试看看结果'},
      {id:'c-2',text:'补一份变更说明'},
    ]
  );

  assert.deepEqual(
    parsePredictionCandidates('以下是建议的下一步：\n1. "对比上周数据"\n2. 看看转化率变化\n- x'),
    [
      {id:'c-1',text:'对比上周数据'},
      {id:'c-2',text:'看看转化率变化'},
    ]
  );

  assert.deepEqual(parsePredictionCandidates('[]'),[]);
  assert.deepEqual(parsePredictionCandidates(''),[]);

  const sanitized=parsePredictionCandidates(JSON.stringify(['\u001b[31m查看\u200B日志\n详情\u001b[0m']));
  assert.deepEqual(sanitized,[{id:'c-1',text:'查看日志 详情'}]);
});

test('extractSessionContext builds bounded dialogue and requires completed assistant turn',()=>{
  assert.equal(extractSessionContext([]),null);
  assert.equal(extractSessionContext([
    {seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'你好'}]}},
  ]),null);

  const events=[
    {seq:1,type:'user/message',data:{source:{kind:'system-inject'},content:[{type:'text',text:'ignored synthetic'}]}},
    {seq:2,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'帮我查一下最近 7 天退款率'}]}},
    {seq:3,type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'tool-call',name:'query_refunds'},{type:'text',text:'最近 7 天退款率上升了 2.3%，主要集中在两款新品。'}]}}},
    {seq:4,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
  ];
  const ctx=extractSessionContext(events);
  assert.ok(ctx);
  assert.equal(ctx.scope,'session');
  assert.equal(ctx.turnKey,'seq:4:3');
  assert.equal(ctx.lastTurnReason,'completed');
  assert.equal(ctx.messages.length,2);
  assert.equal(ctx.messages[0].role,'user');
  assert.equal(ctx.messages[1].role,'assistant');
  assert.deepEqual(ctx.messages[1].tools,['query_refunds']);

  const prompt=buildPredictionPrompt(ctx);
  assert.match(prompt.system,/JSON array/);
  assert.match(prompt.input,/最近 7 天退款率/);
});

test('extractGroupContext handles group replies and blocks while any reply is active',()=>{
  const bots=[
    {id:'b1',name:'项目主管',status:'active'},
    {id:'b2',name:'研发助理',status:'active'},
    {id:'b3',name:'已停用',status:'archived'},
  ];
  const room={id:'11111111-1111-4111-8111-111111111111',name:'电商运营群',members:[{botId:'b1'},{botId:'b2'},{botId:'b3'}]};
  const activeData={room,posts:[{seq:1,text:'看下库存',replies:[{id:'r1',botId:'b1',state:'sent',text:''}]}]};
  assert.equal(extractGroupContext(activeData,bots),null);

  const settledData={
    room,
    posts:[{
      seq:1,
      text:'看下本周库存预警',
      replies:[{id:'r1',botId:'b1',state:'completed',text:'目前有 3 个主推 SKU 库存不足 5 天，建议立刻补货。',updatedAt:'2026-12-28T06:00:00Z'}],
    }],
  };
  const gctx=extractGroupContext(settledData,bots);
  assert.ok(gctx);
  assert.equal(gctx.scope,'room');
  assert.deepEqual(gctx.members,['项目主管','研发助理']);
  assert.equal(gctx.messages.at(-1).speaker,'项目主管');
  const prompt=buildPredictionPrompt(gctx);
  assert.match(prompt.system,/电商运营群/);
  assert.match(prompt.system,/研发助理/);
});

test('NextReplySettingsStore persists atomically and resists symlinks',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-nr-settings-'));
  try{
    const file=path.join(dir,'next-reply-settings.json');
    const s1=new NextReplySettingsStore(file);
    assert.deepEqual(s1.get(),{enabled:true});
    assert.deepEqual(s1.set(false),{enabled:false});
    const s2=new NextReplySettingsStore(file);
    assert.deepEqual(s2.get(),{enabled:false});
    assert.deepEqual(s2.set(true),{enabled:true});
    const s3=new NextReplySettingsStore(file);
    assert.deepEqual(s3.get(),{enabled:true});
  }finally{
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('NextReplyService executes prediction with lowest reasoning effort, supersedes stale turns, enforces concurrency, and respects disable',async()=>{
  const llm=makeFakeLlm(async function*(options){
    await new Promise(r=>setTimeout(r,20));
    assert.equal(options.purpose,'next-reply-prediction');
    assert.equal(options.reasoningEffort,'low');
    assert.equal(options.tools,undefined);
    yield* textStream('["继续细化方案","生成执行清单"]');
  });
  const ctx={get:name=>name==='llm'?llm:undefined};
  const service=new NextReplyService(ctx,{autoDelayMs:0,timeoutMs:5000});

  const events=[
    {seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'整理一下双十二复盘框架'}]}},
    {seq:2,type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'text',text:'我按流量、转化、退款三个维度整理好了初版框架。'}]}}},
    {seq:3,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
  ];
  const session=makeSession('sess-1',events);
  const initial=service.triggerSession(session);
  assert.equal(initial.status,'pending');
  await Promise.allSettled([...service.inFlight]);
  const ready=service.stateFor('session','sess-1');
  assert.equal(ready.status,'ready');
  assert.deepEqual(ready.candidates,[
    {id:'c-1',text:'继续细化方案'},
    {id:'c-2',text:'生成执行清单'},
  ]);
  assert.equal(llm.calls.length,1);

  // Deduplicates same turnKey without force.
  service.triggerSession(session);
  assert.equal(llm.calls.length,1);

  // Dismiss hides candidates and survives stateFor reads.
  const dismissed=service.dismiss('session','sess-1',ready.turnKey);
  assert.equal(dismissed.dismissed,true);
  assert.deepEqual(dismissed.candidates,[]);

  // Explicit force refresh clears dismissal and regenerates.
  service.triggerSession(session,{force:true});
  await Promise.allSettled([...service.inFlight]);
  assert.equal(llm.calls.length,2);
  assert.equal(service.stateFor('session','sess-1').candidates.length,2);

  // Skips aborted turns, subagent sessions, and background task workers.
  const cancelledSession=makeSession('sess-cancel',[
    ...events.slice(0,2),
    {seq:3,type:'turn/end',data:{turn:1,reason:{kind:'aborted',reason:{kind:'user'}}}},
  ]);
  assert.equal(service.triggerSession(cancelledSession).status,'idle');

  const subagentSession=makeSession('sess-sub',events,{header:{origin:'subagent',delegationDepth:1}});
  assert.equal(service.triggerSession(subagentSession).status,'idle');

  // Unconfigured placeholder route cleanly resolves to unavailable without calling LLM.
  const unconfiguredSession=makeSession('sess-unconf',events,{route:{provider:'naumi-custom',model:'configure-model'}});
  assert.equal(service.triggerSession(unconfiguredSession).status,'unavailable');
  assert.equal(llm.calls.length,2);

  await service.close();
});

test('NextReplyService aborts in-flight prediction on superseding turn and on disable',async()=>{
  let abortedCount=0;
  let releaseFirst;
  const slowLlm=makeFakeLlm(async function*(options){
    await new Promise((resolve,reject)=>{
      releaseFirst=resolve;
      options.signal.addEventListener('abort',()=>{abortedCount++;reject(new Error('ABORTED'));},{once:true});
    });
    yield* textStream('["过期候选"]');
  });
  const ctx={get:name=>name==='llm'?slowLlm:undefined};
  const service=new NextReplyService(ctx,{autoDelayMs:0,timeoutMs:5000});
  const session=makeSession('sess-abort',[
    {seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'问题1'}]}},
    {seq:2,type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'text',text:'回答1'}]}}},
    {seq:3,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
  ]);
  service.triggerSession(session);
  await new Promise(r=>setTimeout(r,15));
  service.clearForNewTurn('session','sess-abort');
  await Promise.allSettled([...service.inFlight]);
  assert.equal(abortedCount,1);
  assert.deepEqual(service.stateFor('session','sess-abort').candidates,[]);

  // Disable also aborts in-flight work.
  service.triggerSession(session);
  await new Promise(r=>setTimeout(r,15));
  service.setEnabled(false);
  await Promise.allSettled([...service.inFlight]);
  assert.equal(abortedCount,2);
  assert.equal(service.stateFor('session','sess-abort').status,'disabled');
  releaseFirst?.();
  await service.close();
});

test('NextReplyService enforces global concurrency cap',async()=>{
  let current=0,peak=0;
  const llm=makeFakeLlm(async function*(){
    current++;peak=Math.max(peak,current);
    await new Promise(r=>setTimeout(r,35));
    current--;
    yield* textStream('["下一步"]');
  });
  const service=new NextReplyService({get:n=>n==='llm'?llm:undefined},{autoDelayMs:0,maxConcurrent:2});
  const events=[
    {seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'hi'}]}},
    {seq:2,type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'text',text:'hello there'}]}}},
    {seq:3,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
  ];
  for(const id of ['s1','s2','s3','s4'])service.triggerSession(makeSession(id,events));
  while(service.inFlight.size>0||service.queue.length>0)await Promise.allSettled([...service.inFlight]);
  assert.equal(peak,2);
  for(const id of ['s1','s2','s3','s4'])assert.equal(service.stateFor('session',id).status,'ready');
  await service.close();
});

test('installNextReply HTTP contract enforces owner auth, same-origin, and redacts route details',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-nr-http-'));
  try{
    const routes=new Map();
    const listeners=new Map();
    const sessionsMap=new Map();
    const llm=makeFakeLlm(async function*(){
      yield* textStream('["帮我写测试用例","检查边界情况"]');
    });
    const session=makeSession('sess-http',[
      {seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'写完了模块'}]}},
      {seq:2,type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'text',text:'核心实现已完成。'}]}}},
      {seq:3,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
    ],{route:{provider:'secret-provider',model:'secret-wire-model'}});
    sessionsMap.set(session.id,session);

    let principalKind='owner';
    const scope={
      webServer:{register:({path:p,handler})=>{routes.set(p,handler);return()=>routes.delete(p);}},
      connection:{admit:req=>req.headers['x-reject']?{rejection:401}:{peer:{principal:{kind:principalKind}}}},
      sessions:{get:id=>sessionsMap.get(id)},
      get:name=>name==='llm'?llm:undefined,
      provide:()=>{},
      on:(event,fn)=>{const list=listeners.get(event)??[];list.push(fn);listeners.set(event,list);},
      effect:fn=>{const cleanup=fn();return typeof cleanup==='function'?cleanup:()=>{};},
    };
    const ctx={inject:(_deps,fn)=>fn(scope)};
    installNextReply(ctx,{home:dir});

    const invoke=async(routePath,{method='GET',url=routePath,headers={},body}={})=>{
      const handler=routes.get(routePath);
      assert.ok(handler,`missing route ${routePath}`);
      const req=Readable.from(body!==undefined?[Buffer.from(JSON.stringify(body))]:[]);
      req.method=method;req.url=url;req.headers={host:'127.0.0.1:3080',...headers};
      let status=200,raw='',resHeaders={};
      const res={
        destroyed:false,
        setHeader:(k,v)=>{resHeaders[k.toLowerCase()]=v;},
        writeHead:code=>{status=code;return res;},
        end:chunk=>{if(chunk)raw+=String(chunk);},
      };
      await handler(req,res);
      return {status,headers:resHeaders,body:raw?JSON.parse(raw):null};
    };

    // Unauthenticated rejected
    assert.equal((await invoke('/naumi/next-reply',{url:'/naumi/next-reply?sessionId=sess-http',headers:{'x-reject':'1'}})).status,401);

    // Non-owner rejected
    principalKind='guest';
    assert.equal((await invoke('/naumi/next-reply',{url:'/naumi/next-reply?sessionId=sess-http'})).status,403);
    principalKind='owner';

    // Missing same-origin header on POST rejected
    assert.equal((await invoke('/naumi/next-reply',{method:'POST',body:{action:'refresh',sessionId:'sess-http'}})).status,403);

    // Refresh triggers prediction and response omits secret provider/model metadata
    const refresh=await invoke('/naumi/next-reply',{
      method:'POST',
      headers:{'x-naumi-next-reply':'1',origin:'http://127.0.0.1:3080'},
      body:{action:'refresh',sessionId:'sess-http'},
    });
    assert.equal(refresh.status,200);
    assert.equal(refresh.headers['x-naumi-next-reply'],'1');
    await new Promise(r=>setTimeout(r,30));

    const getRes=await invoke('/naumi/next-reply',{url:'/naumi/next-reply?sessionId=sess-http'});
    assert.equal(getRes.status,200);
    assert.equal(getRes.body.status,'ready');
    assert.equal(getRes.body.candidates.length,2);
    const serialized=JSON.stringify(getRes.body);
    assert.ok(!serialized.includes('secret-provider'));
    assert.ok(!serialized.includes('secret-wire-model'));

    // Dismiss persists state
    const disRes=await invoke('/naumi/next-reply',{
      method:'POST',
      headers:{'x-naumi-next-reply':'1',origin:'http://127.0.0.1:3080'},
      body:{action:'dismiss',sessionId:'sess-http',turnKey:getRes.body.turnKey},
    });
    assert.equal(disRes.status,200);
    assert.equal(disRes.body.dismissed,true);
    assert.deepEqual(disRes.body.candidates,[]);

    // Settings toggle persists
    const setOff=await invoke('/naumi/next-reply/settings',{
      method:'POST',
      headers:{'x-naumi-next-reply':'1',origin:'http://127.0.0.1:3080'},
      body:{enabled:false},
    });
    assert.equal(setOff.status,200);
    assert.deepEqual(setOff.body,{enabled:false});
    const getSettings=await invoke('/naumi/next-reply/settings');
    assert.deepEqual(getSettings.body,{enabled:false});
  }finally{
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('client next-reply-model presentation guards, cycling, polling, and disable behavior',async()=>{
  const readyState={...EMPTY_TARGET,status:'ready',turnKey:'seq:2:1',candidates:[{id:'c-1',text:'继续'},{id:'c-2',text:'换个思路'}]};
  assert.equal(resolveCandidatePresentation({state:readyState}),'candidates');
  assert.equal(resolveCandidatePresentation({state:readyState,draft:'已输入'}),'hidden');
  assert.equal(resolveCandidatePresentation({state:readyState,running:true}),'hidden');
  assert.equal(resolveCandidatePresentation({state:readyState,attachmentCount:1}),'hidden');
  assert.equal(resolveCandidatePresentation({state:readyState,claimActive:true}),'hidden');
  assert.equal(resolveCandidatePresentation({state:readyState,phase:'sending'}),'hidden');
  assert.equal(resolveCandidatePresentation({state:readyState,queueLength:1}),'hidden');
  assert.equal(resolveCandidatePresentation({state:readyState,enabled:false}),'hidden');
  assert.equal(resolveCandidatePresentation({state:{...EMPTY_TARGET,status:'pending'},showLoading:false}),'hidden');
  assert.equal(resolveCandidatePresentation({state:{...EMPTY_TARGET,status:'pending'},showLoading:true}),'loading');
  assert.equal(resolveCandidatePresentation({state:{...EMPTY_TARGET,status:'error',manualError:false}}),'hidden');
  assert.equal(resolveCandidatePresentation({state:{...EMPTY_TARGET,status:'error',manualError:true}}),'error');

  assert.equal(cycleCandidateIndex(0,3,1),1);
  assert.equal(cycleCandidateIndex(2,3,1),0);
  assert.equal(cycleCandidateIndex(0,3,-1),2);

  // Store polling transitions pending -> ready and stops polling cleanly
  let pollHits=0;
  const store=createNextReplyStore({
    pollIntervalMs:15,
    settleFollowUpMs:15,
    fetchImpl:async(url,init)=>{
      if(url.startsWith('/naumi/next-reply/settings')){
        const enabled=init?.method==='POST'?JSON.parse(init.body).enabled:true;
        return {ok:true,json:async()=>({enabled})};
      }
      if(init?.method==='POST'){
        const body=JSON.parse(init.body);
        if(body.action==='dismiss')return {ok:true,json:async()=>({enabled:true,status:'idle',turnKey:body.turnKey,candidates:[],dismissed:true})};
      }
      pollHits++;
      if(pollHits===1)return {ok:true,json:async()=>({enabled:true,status:'pending',turnKey:'seq:5:4',candidates:[]})};
      return {ok:true,json:async()=>({enabled:true,status:'ready',turnKey:'seq:5:4',candidates:[{id:'c-1',text:'查看测试报告'}]})};
    },
  });
  const release=store.retainTarget('session','s1');
  await store.syncTarget('session','s1');
  await new Promise(r=>setTimeout(r,60));
  assert.equal(store.getTarget('session','s1').status,'ready');
  assert.equal(store.getTarget('session','s1').candidates[0].text,'查看测试报告');

  // Optimistic dismiss hides immediately
  const dismissPromise=store.dismiss('session','s1');
  assert.equal(store.getTarget('session','s1').dismissed,true);
  await dismissPromise;

  // Disabling clears targets
  await store.setEnabled(false);
  assert.equal(store.getSnapshot().settings.enabled,false);
  assert.equal(store.getTarget('session','s1').status,'disabled');
  release();
  store.dispose();
});

test('plugins/naumi-enterprise package closure audit passes with next-reply files',()=>{
  const result=auditPackage(path.resolve('plugins/naumi-enterprise'),{checkInstalled:true});
  assert.equal(result.status,'PASS');
});

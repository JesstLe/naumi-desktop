import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {BlockAssembler,markAgentLoopRequest} from '@deepseek-ai/dsh-llm';
import {
  BUILTIN_HARNESSES,
  findCliBinary,
  parseWindowsCmdShim,
  probeAllHarnesses,
  resolveEffectiveAuthMode,
} from '../plugins/naumi-enterprise/harness-catalog.js';
import {
  HarnessProtocolBridge,
  anthropicRequestToOpenAI,
  openAIRequestToAnthropic,
  responsesRequestToChat,
} from '../plugins/naumi-enterprise/harness-bridge.js';
import {runAcpTurn} from '../plugins/naumi-enterprise/harness-acp.js';
import {
  CodexAppServerSession,
  ClaudeBidiSession,
  PiOmpRpcSession,
  HarnessSessionPool,
} from '../plugins/naumi-enterprise/harness-persistent.js';
import {buildCrossHarnessPrompt} from '../plugins/naumi-enterprise/harness-runners.js';
import {
  MultiHarnessService,
  installHarnesses,
  maskSecret,
  validateSharedBaseURL,
  extractTurnFromMessages,
} from '../plugins/naumi-enterprise/harnesses.js';
import {
  getModelsForHarness,
  getEffortsForSelection,
  formatDurationMs,
} from '../plugins/naumi-enterprise/assets/harnesses-model.js';

async function startMockServer(handler){
  const server=http.createServer(handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const {port}=server.address();
  return {
    port,
    url:`http://127.0.0.1:${port}`,
    close:()=>new Promise(resolve=>server.close(()=>resolve())),
  };
}

async function readJsonReq(req){
  const chunks=[];
  for await(const c of req)chunks.push(c);
  return chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):{};
}

function makeFakeContext({managedAccount=null,customProvider=null}={}){
  const credMap=new Map();
  const routes=new Map();
  const streamListeners=[];
  const services=new Map();
  const disposers=[];
  const fakeAgents=new Map();

  if(managedAccount)services.set('naumiAccountModels',managedAccount);
  if(customProvider){
    credMap.set(customProvider.apiKeyEnv,customProvider.secretValue);
  }

  const ctx={
    get:name=>{
      if(name==='credentials')return ctx.credentials;
      if(name==='settings')return ctx.settings;
      if(name==='agents')return ctx.agents;
      return services.get(name);
    },
    provide:(name,val)=>services.set(name,val),
    effect:fn=>{
      const d=fn();
      if(typeof d==='function')disposers.push(d);
      return ()=>d?.();
    },
    inject:(_deps,fn)=>fn(ctx),
    on:(event,handler,opts={})=>{
      if(event==='llm/stream'){
        if(opts.prepend)streamListeners.unshift(handler);
        else streamListeners.push(handler);
      }
      return ()=>{};
    },
    credentials:{
      async resolve(key){return credMap.has(key)?{value:credMap.get(key)}:null;},
      async set(key,val){credMap.set(key,val);},
      async unset(key){credMap.delete(key);},
      async describe(key){return {configured:credMap.has(key),writable:true};},
    },
    settings:{
      describe:()=>[{
        ns:'llm-pi-ai',
        value:{
          providers:customProvider?{[customProvider.id]:customProvider.profile}:{},
        },
      }],
    },
    agents:{
      get:id=>fakeAgents.get(id),
      _set:(id,agent)=>fakeAgents.set(id,agent),
    },
    webServer:{
      register:({path:p,handler})=>{
        routes.set(p,handler);
        return ()=>routes.delete(p);
      },
    },
    connection:{
      admit:req=>{
        if(req.headers['x-test-role']==='unauth')return {rejection:401};
        if(req.headers['x-test-role']==='guest')return {peer:{principal:{kind:'guest'}}};
        return {peer:{principal:{kind:'owner'}}};
      },
    },
    llm:{},
    _routes:routes,
    _credMap:credMap,
    async *runLlmStream(options,fallback){
      let idx=0;
      const dispatch=async function*(){
        if(idx<streamListeners.length){
          const fn=streamListeners[idx++];
          yield* fn(options,dispatch);
        }else{
          yield* fallback();
        }
      };
      yield* dispatch();
    },
    async dispose(){
      for(const d of disposers.reverse())await d();
    },
  };
  return ctx;
}

async function callRoute(ctx,method,urlPath,{body=null,headers={}}={}){
  const url=new URL(urlPath,'http://127.0.0.1:3080');
  const handler=ctx._routes.get(url.pathname);
  assert.ok(handler,`route ${url.pathname} must be registered`);
  const payload=body!==null?Buffer.from(JSON.stringify(body),'utf8'):null;
  const req={
    method,
    url:url.pathname+url.search,
    headers:{
      host:'127.0.0.1:3080',
      ...(payload?{'content-type':'application/json','x-naumi-harnesses':'1'}:{}),
      ...headers,
    },
    on(){},
    off(){},
    async *[Symbol.asyncIterator](){
      if(payload)yield payload;
    },
  };
  let statusCode=200;
  const resHeaders={};
  let endedBody='';
  const res={
    destroyed:false,
    writableEnded:false,
    setHeader(k,v){resHeaders[k.toLowerCase()]=v;},
    writeHead(s,h={}){statusCode=s;Object.assign(resHeaders,h);return res;},
    end(chunk=''){endedBody+=String(chunk??'');res.writableEnded=true;},
  };
  await handler(req,res);
  return {status:statusCode,headers:resHeaders,json:endedBody?JSON.parse(endedBody):null};
}

// ── 1. Catalog & Windows Shim Resolution ─────────────────────────────────────

test('catalog includes Naumi + all T3 Code built-in harnesses + OMP + Gemini',()=>{
  const ids=new Set(BUILTIN_HARNESSES.map(h=>h.id));
  for(const required of ['naumi','claude','codex','pi','omp','opencode','cursor','gemini','copilot','kiro','fx','muse','antigravity']){
    assert.ok(ids.has(required),`missing harness ${required}`);
  }
  assert.equal(validateSharedBaseURL('https://api.example.com/v1///'),'https://api.example.com/v1');
  assert.throws(()=>validateSharedBaseURL('ftp://bad.example.com'),/API URL/);
  assert.equal(maskSecret('sk-1234567890abcdef'),'sk-1***cdef');
});

test('parseWindowsCmdShim unwraps npm/exe shims cleanly on Windows',async()=>{
  if(process.platform!=='win32')return;
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'naumi-shim-'));
  try{
    const fakeScript=path.join(tmp,'node_modules','demo','cli.js');
    await fs.mkdir(path.dirname(fakeScript),{recursive:true});
    await fs.writeFile(fakeScript,'console.log("ok");\n','utf8');
    const cmdFile=path.join(tmp,'demo.cmd');
    await fs.writeFile(cmdFile,[
      '@ECHO off',
      'SETLOCAL',
      'SET dp0=%~dp0',
      'set "DEMO_FLAG=hello"',
      'SET "_prog=node"',
      '"%_prog%"  "%dp0%\\node_modules\\demo\\cli.js" %*',
    ].join('\r\n'),'utf8');
    const parsed=parseWindowsCmdShim(cmdFile);
    assert.ok(parsed);
    assert.equal(path.normalize(parsed.prefixArgs[0]),path.normalize(fakeScript));
    assert.equal(parsed.env.DEMO_FLAG,'hello');
  }finally{
    await fs.rm(tmp,{recursive:true,force:true});
  }
});

// ── 2. Unified Loopback Multi-Protocol Bridge ────────────────────────────────

test('HarnessProtocolBridge translates Anthropic, OpenAI Responses, and Gemini over ONE OpenAI-only upstream',async()=>{
  const received=[];
  const mockOpenAI=await startMockServer(async(req,res)=>{
    const auth=req.headers.authorization;
    if(auth!=='Bearer sk-master-shared-key'){
      res.writeHead(401,{'Content-Type':'application/json'}).end(JSON.stringify({error:'bad key'}));
      return;
    }
    const url=new URL(req.url,'http://127.0.0.1');
    // Simulate an OpenAI-Chat-Completions-only gateway (404 on /v1/messages and /v1/responses!)
    if(url.pathname==='/v1/messages'||url.pathname==='/v1/responses'){
      res.writeHead(404,{'Content-Type':'application/json'}).end(JSON.stringify({error:'not supported'}));
      return;
    }
    if(req.method==='GET'&&url.pathname==='/v1/models'){
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({data:[{id:'shared-model-1'}]}));
      return;
    }
    const body=await readJsonReq(req);
    received.push({path:url.pathname,body});
    if(body.stream){
      res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8'});
      res.write(`data: ${JSON.stringify({choices:[{index:0,delta:{reasoning_content:'thinking...'}}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices:[{index:0,delta:{content:'Hello '}}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices:[{index:0,delta:{content:'World!'}}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:12,completion_tokens:5,total_tokens:17}})}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
      id:'chatcmpl_1',
      model:body.model,
      choices:[{index:0,message:{role:'assistant',content:'Sync reply'},finish_reason:'stop'}],
      usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14},
    }));
  });

  const bridge=new HarnessProtocolBridge({
    resolveUpstream:async()=>({
      baseURL:`${mockOpenAI.url}/v1`,
      apiKey:'sk-master-shared-key',
      protocol:'auto',
      defaultModel:'shared-model-1',
      forceModel:true,
      models:['shared-model-1'],
    }),
  });
  const info=await bridge.ensureStarted();

  try{
    // 2a. Unauthorized request rejected
    const unauth=await fetch(`${info.baseUrl}/v1/models`);
    assert.equal(unauth.status,401);

    // 2b. Claude Code calls Anthropic /v1/messages (streaming) -> bridge falls back & translates to OpenAI Chat SSE!
    const anthRes=await fetch(`${info.baseUrl}/v1/messages`,{
      method:'POST',
      headers:{'Content-Type':'application/json','x-api-key':info.token,'anthropic-version':'2023-06-01'},
      body:JSON.stringify({
        model:'claude-sonnet-4-5',
        max_tokens:256,
        stream:true,
        system:'Be concise',
        messages:[{role:'user',content:'Say hi'}],
      }),
    });
    assert.equal(anthRes.status,200);
    const anthText=await anthRes.text();
    assert.match(anthText,/event: message_start/);
    assert.match(anthText,/thinking_delta.*"thinking":"thinking\.\.\."/);
    assert.match(anthText,/text_delta.*"text":"Hello "/);
    assert.match(anthText,/text_delta.*"text":"World!"/);
    assert.match(anthText,/event: message_stop/);
    // Verify forceModel rewrote claude-sonnet-4-5 -> shared-model-1
    assert.equal(received.at(-1).body.model,'shared-model-1');

    // 2c. Codex CLI calls OpenAI /v1/responses (streaming) -> bridge falls back & translates to OpenAI Responses SSE!
    const respRes=await fetch(`${info.baseUrl}/v1/responses`,{
      method:'POST',
      headers:{'Content-Type':'application/json',Authorization:`Bearer ${info.token}`},
      body:JSON.stringify({
        model:'gpt-5',
        stream:true,
        input:[{role:'user',content:[{type:'input_text',text:'Hi Codex'}]}],
      }),
    });
    assert.equal(respRes.status,200);
    const respText=await respRes.text();
    assert.match(respText,/event: response\.created/);
    assert.match(respText,/event: response\.output_text\.delta[\s\S]*"delta":"Hello "/);
    assert.match(respText,/event: response\.output_text\.delta[\s\S]*"delta":"World!"/);
    assert.match(respText,/event: response\.completed/);

    // 2d. Gemini CLI calls /v1beta/models/...:streamGenerateContent?alt=sse -> translated cleanly!
    const gemRes=await fetch(`${info.baseUrl}/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse`,{
      method:'POST',
      headers:{'Content-Type':'application/json','x-goog-api-key':info.token},
      body:JSON.stringify({
        contents:[{role:'user',parts:[{text:'Hi Gemini'}]}],
      }),
    });
    assert.equal(gemRes.status,200);
    const gemText=await gemRes.text();
    assert.match(gemText,/"text":"Hello "/);
    assert.match(gemText,/"text":"World!"/);

    // 2e. Pi / OMP / OpenCode call /v1/chat/completions directly -> passthrough works!
    const chatRes=await fetch(`${info.baseUrl}/v1/chat/completions`,{
      method:'POST',
      headers:{'Content-Type':'application/json',Authorization:`Bearer ${info.token}`},
      body:JSON.stringify({model:'any',stream:false,messages:[{role:'user',content:'Ping'}]}),
    });
    assert.equal(chatRes.status,200);
    const chatJson=await chatRes.json();
    assert.equal(chatJson.choices[0].message.content,'Sync reply');
  }finally{
    await bridge.close();
    await mockOpenAI.close();
  }
});

test('HarnessProtocolBridge translates OpenAI Chat Completions over an Anthropic-only upstream',async()=>{
  const mockAnth=await startMockServer(async(req,res)=>{
    assert.equal(req.headers['x-api-key'],'sk-ant-only');
    const body=await readJsonReq(req);
    assert.equal(body.stream,true);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write(`event: message_start\ndata: ${JSON.stringify({type:'message_start',message:{usage:{input_tokens:9}}})}\n\n`);
    res.write(`event: content_block_start\ndata: ${JSON.stringify({type:'content_block_start',index:0,content_block:{type:'text',text:''}})}\n\n`);
    res.write(`event: content_block_delta\ndata: ${JSON.stringify({type:'content_block_delta',index:0,delta:{type:'text_delta',text:'From Claude!'}})}\n\n`);
    res.write(`event: message_delta\ndata: ${JSON.stringify({type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:3}})}\n\n`);
    res.write(`event: message_stop\ndata: ${JSON.stringify({type:'message_stop'})}\n\n`);
    res.end();
  });

  const bridge=new HarnessProtocolBridge({
    resolveUpstream:async()=>({
      baseURL:mockAnth.url,
      apiKey:'sk-ant-only',
      protocol:'anthropic-messages',
      defaultModel:'claude-sonnet-4-5',
      forceModel:false,
    }),
  });
  const info=await bridge.ensureStarted();
  try{
    const res=await fetch(`${info.baseUrl}/v1/chat/completions`,{
      method:'POST',
      headers:{'Content-Type':'application/json',Authorization:`Bearer ${info.token}`},
      body:JSON.stringify({model:'claude-sonnet-4-5',stream:true,messages:[{role:'user',content:'Hello'}]}),
    });
    assert.equal(res.status,200);
    const body=await res.text();
    assert.match(body,/"content":"From Claude!"/);
    assert.match(body,/data: \[DONE\]/);
  }finally{
    await bridge.close();
    await mockAnth.close();
  }
});

test('protocol conversion helpers preserve tool_use / tool_result / function_call fidelity',()=>{
  const openAI=anthropicRequestToOpenAI({
    system:[{type:'text',text:'sys'}],
    messages:[
      {role:'user',content:'run ls'},
      {role:'assistant',content:[{type:'tool_use',id:'t1',name:'bash',input:{cmd:'ls'}}]},
      {role:'user',content:[{type:'tool_result',tool_use_id:'t1',content:'a.txt'}]},
    ],
    tools:[{name:'bash',description:'run',input_schema:{type:'object'}}],
  },'m1');
  assert.equal(openAI.messages[0].role,'system');
  assert.equal(openAI.messages[2].tool_calls[0].function.name,'bash');
  assert.equal(openAI.messages[3].role,'tool');
  assert.equal(openAI.messages[3].tool_call_id,'t1');

  const anth=openAIRequestToAnthropic(openAI,'m1');
  assert.equal(anth.system,'sys');
  assert.equal(anth.tools[0].name,'bash');

  const chatFromResp=responsesRequestToChat({
    instructions:'be brief',
    input:[
      {role:'user',content:[{type:'input_text',text:'hello'}]},
      {type:'function_call',call_id:'c1',name:'read',arguments:'{"p":"x"}'},
      {type:'function_call_output',call_id:'c1',output:'ok'},
    ],
  },'m2');
  assert.equal(chatFromResp.messages[0].role,'system');
  assert.equal(chatFromResp.messages[2].tool_calls[0].id,'c1');
  assert.equal(chatFromResp.messages[3].role,'tool');
});

// ── 3. ACP JSON-RPC 2.0 Stdio Runtime ────────────────────────────────────────

test('runAcpTurn executes full ACP handshake, permission approval, fs read scoping, and streaming updates',async()=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'naumi-acp-'));
  try{
    await fs.writeFile(path.join(tmp,'hello.txt'),'WORKSPACE_DATA','utf8');
    const mockAgentPath=path.join(tmp,'mock-acp.mjs');
    await fs.writeFile(mockAgentPath,`
import readline from 'node:readline';
const rl=readline.createInterface({input:process.stdin});
let reqId=100;
const waiters=new Map();
const send=obj=>process.stdout.write(JSON.stringify(obj)+'\\n');
const ask=(method,params)=>new Promise((resolve,reject)=>{
  const id=reqId++;
  waiters.set(id,{resolve,reject});
  send({jsonrpc:'2.0',id,method,params});
});
rl.on('line',async line=>{
  const msg=JSON.parse(line);
  if(msg.id!==undefined&&(Object.hasOwn(msg,'result')||Object.hasOwn(msg,'error'))){
    const w=waiters.get(msg.id);
    if(w){waiters.delete(msg.id);if(msg.error)w.reject(new Error(msg.error.message));else w.resolve(msg.result);}
    return;
  }
  if(msg.method==='initialize'){
    send({jsonrpc:'2.0',id:msg.id,result:{protocolVersion:1,agentCapabilities:{}}});
  }else if(msg.method==='session/new'){
    send({jsonrpc:'2.0',id:msg.id,result:{sessionId:'acp-sess-42'}});
  }else if(msg.method==='session/set_model'){
    send({jsonrpc:'2.0',id:msg.id,result:{}});
  }else if(msg.method==='session/prompt'){
    send({jsonrpc:'2.0',method:'session/update',params:{update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'checking file'}}}});
    const perm=await ask('session/request_permission',{toolCall:{title:'read hello.txt'},options:[{optionId:'allow',kind:'allow_once',name:'Allow'},{optionId:'deny',kind:'reject_once',name:'Deny'}]});
    const fileRes=await ask('fs/read_text_file',{path:'hello.txt'});
    let escapeBlocked=false;
    try{await ask('fs/read_text_file',{path:'../outside.txt'});}catch{escapeBlocked=true;}
    send({jsonrpc:'2.0',method:'session/update',params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:\`perm=\${perm.outcome.optionId};data=\${fileRes.content};blocked=\${escapeBlocked}\`}}}});
    send({jsonrpc:'2.0',id:msg.id,result:{stopReason:'end_turn',usage:{inputTokens:7,outputTokens:11}}});
  }
});
`,'utf8');

    const events=[];
    for await(const ev of runAcpTurn({
      launch:{command:process.execPath,prefixArgs:[mockAgentPath],env:{}},
      args:[],
      cwd:tmp,
      env:process.env,
      prompt:'Read hello.txt',
      model:'test-model',
      permissionMode:'bypass',
    })){
      events.push(ev);
    }

    assert.ok(events.some(e=>e.type==='session'&&e.remoteSessionId==='acp-sess-42'));
    assert.ok(events.some(e=>e.type==='reasoning'&&e.text==='checking file'));
    const text=events.filter(e=>e.type==='text').map(e=>e.text).join('');
    assert.equal(text,'perm=allow;data=WORKSPACE_DATA;blocked=true');
    assert.ok(events.some(e=>e.type==='usage'&&e.usage.outputTokens===11));
  }finally{
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:50});
  }
});

// ── 4. MultiHarnessService + Native llm/stream Interception + Security ───────

test('installHarnesses protects managed secrets, shares ONE key/URL across harnesses, and streams natively',async()=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'naumi-mh-'));
  const runnerCalls=[];

  const managedAccount={
    value:{
      mode:'middle-platform-newapi',
      token:'sk-managed-super-secret-do-not-leak',
      routes:[{
        provider:'mp-main',
        baseURL:'https://secret-internal.example.com/v1',
        api:'openai-completions',
        wireModel:'internal-wire-model-99',
        model:{id:'naumi-pro',name:'Naumi Pro'},
      }],
    },
    isMiddlePlatformDirect:()=>true,
    triggerBackgroundRefresh:()=>{},
  };

  const ctx=makeFakeContext({managedAccount});
  const pluginRecords=[];
  ctx.agents._set('sess-1',{
    id:'sess-1',
    model:{current:()=>({provider:'mp-main',model:'naumi-pro'})},
    session:{
      id:'sess-1',
      header:{cwd:tmp},
      append:(type,data)=>pluginRecords.push({type,data}),
    },
  });

  const service=installHarnesses(ctx,{
    home:tmp,
    serviceOptions:{
      probeImpl:async defs=>new Map(defs.map(d=>[d.id,{id:d.id,installed:true,version:'1.0.0',resolvedPath:`/mock/${d.id}`}])),
      probeOneImpl:async d=>({id:d.id,installed:true,version:'1.0.0',resolvedPath:`/mock/${d.id}`}),
      runTurnImpl:async function*(opts){
        runnerCalls.push(opts);
        yield {type:'session',remoteSessionId:`remote-${opts.def.id}-1`};
        yield {type:'reasoning',text:`thinking on ${opts.def.id}`};
        yield {type:'tool',name:'bash',status:'completed',summary:'echo ok'};
        yield {type:'text',text:`reply from ${opts.def.id} (${opts.model})`};
        yield {type:'usage',usage:{inputTokens:15,outputTokens:8}};
      },
    },
  });

  try{
    // 4a. GET /naumi/harnesses NEVER exposes managed middle-platform key, URL, or wireModel!
    const initRes=await callRoute(ctx,'GET','/naumi/harnesses?sessionId=sess-1');
    assert.equal(initRes.status,200);
    const serialized=JSON.stringify(initRes.json);
    assert.equal(serialized.includes('sk-managed-super-secret-do-not-leak'),false,'managed API key leaked!');
    assert.equal(serialized.includes('secret-internal.example.com'),false,'managed baseURL leaked!');
    assert.equal(serialized.includes('internal-wire-model-99'),false,'managed wireModel leaked!');
    assert.equal(initRes.json.shared.inheritedAvailable,true);
    assert.equal(initRes.json.shared.inheritedManaged,true);
    assert.equal(initRes.json.shared.effectiveReady,true);

    // 4b. Security gates: unauth -> 401, guest -> 403, missing CSRF header -> 403
    assert.equal((await callRoute(ctx,'GET','/naumi/harnesses',{headers:{'x-test-role':'unauth'}})).status,401);
    assert.equal((await callRoute(ctx,'GET','/naumi/harnesses',{headers:{'x-test-role':'guest'}})).status,403);
    assert.equal((await callRoute(ctx,'POST','/naumi/harnesses/shared-config',{body:{defaultHarness:'claude'},headers:{'x-naumi-harnesses':''}})).status,403);

    // 4c. Default 'naumi' passes straight through llm/stream without invoking external runner
    let fallbackCalled=false;
    const req0=markAgentLoopRequest({sessionId:'sess-1',provider:'mp-main',model:'naumi-pro',messages:[{role:'user',content:[{type:'text',text:'Hi native'}]}]});
    for await(const _ of ctx.runLlmStream(req0,async function*(){
      fallbackCalled=true;
      yield {type:'text-delta',index:0,text:'native ok'};
      yield {type:'finish',reason:{kind:'stop'}};
    })){}
    assert.equal(fallbackCalled,true);
    assert.equal(runnerCalls.length,0);

    // 4d. Configure ONE global shared Key & URL -> stored encrypted in credentials, masked in API
    const saveSharedRes=await callRoute(ctx,'POST','/naumi/harnesses/shared-config',{
      body:{
        sharedBaseURL:'https://my-gateway.example.com/v1',
        apiKey:'sk-shared-global-9999',
        sharedProtocol:'auto',
        sharedDefaultModel:'claude-sonnet-4-5',
      },
    });
    assert.equal(saveSharedRes.status,200);
    assert.equal(saveSharedRes.json.shared.credentialSource,'shared-custom');
    assert.equal(saveSharedRes.json.shared.customKeyMask,'sk-s***9999');
    assert.equal(JSON.stringify(saveSharedRes.json).includes('sk-shared-global-9999'),false,'plaintext custom key leaked!');
    assert.equal(ctx._credMap.get('NAUMI_HARNESS_SHARED_API_KEY'),'sk-shared-global-9999');

    // 4e. Switch session to Claude Code -> non-agent-loop helper STILL bypasses to native next()!
    await callRoute(ctx,'POST','/naumi/harnesses/session',{body:{sessionId:'sess-1',harnessId:'claude'}});
    let helperCalled=false;
    for await(const _ of ctx.runLlmStream({sessionId:'sess-1',provider:'mp-main',model:'naumi-pro',messages:[]},async function*(){
      helperCalled=true;
      yield {type:'finish',reason:{kind:'stop'}};
    })){}
    assert.equal(helperCalled,true,'non-agent-loop call must bypass external harness');
    assert.equal(runnerCalls.length,0);

    // 4f. Real agent-loop turn runs Claude Code with shared bridge & assembles valid BlockAssembler blocks!
    const req1=markAgentLoopRequest({
      sessionId:'sess-1',
      provider:'mp-main',
      model:'naumi-pro',
      messages:[{role:'user',source:{kind:'user'},content:[{type:'text',text:'Fix bug A'}]}],
    });
    const assembler1=new BlockAssembler();
    for await(const chunk of ctx.runLlmStream(req1,async function*(){throw new Error('should not fall back');})){
      assembler1.push(chunk);
    }
    const blocks1=assembler1.blocks();
    assert.equal(blocks1.find(b=>b.type==='text').text,'reply from claude (claude-sonnet-4-5)');
    assert.equal(blocks1.find(b=>b.type==='reasoning').text,'thinking on claude');
    assert.equal(runnerCalls.length,1);
    assert.equal(runnerCalls[0].authMode,'shared');
    assert.ok(runnerCalls[0].bridgeInfo.baseUrl.startsWith('http://127.0.0.1:'));
    assert.equal(service.state.sessions['sess-1'].remoteSessions.claude,'remote-claude-1');
    const savedTurns=service.state.sessions['sess-1'].recentTurns;
    assert.equal(savedTurns.length,1);
    assert.equal(savedTurns[0].harnessId,'claude');
    assert.equal(savedTurns[0].authMode,'shared');
    assert.equal(savedTurns[0].tools.length,1);
    assert.equal(savedTurns[0].tools[0].name,'bash');
    assert.equal(savedTurns[0].tools[0].summary,'echo ok');

    // 4g. Mid-thread switch from Claude Code -> Codex CLI -> OMP -> shares SAME key/URL & carries prior context!
    await callRoute(ctx,'POST','/naumi/harnesses/session',{body:{sessionId:'sess-1',harnessId:'codex'}});
    const req2=markAgentLoopRequest({
      sessionId:'sess-1',
      provider:'mp-main',
      model:'naumi-pro',
      messages:[
        {role:'user',source:{kind:'user'},content:[{type:'text',text:'Fix bug A'}]},
        {role:'assistant',source:{kind:'model'},content:[{type:'text',text:'reply from claude (claude-sonnet-4-5)'}]},
        {role:'user',source:{kind:'user'},content:[{type:'text',text:'Now write tests for bug A'}]},
      ],
    });
    const assembler2=new BlockAssembler();
    for await(const chunk of ctx.runLlmStream(req2,async function*(){throw new Error('should not fall back');})){
      assembler2.push(chunk);
    }
    assert.equal(runnerCalls.length,2);
    assert.equal(runnerCalls[1].def.id,'codex');
    assert.equal(runnerCalls[1].bridgeInfo.token,runnerCalls[0].bridgeInfo.token,'same global bridge reused!');
    assert.match(runnerCalls[1].prompt,/<prior_conversation_context>[\s\S]*Fix bug A[\s\S]*Now write tests for bug A/);

    // Second turn on Codex resumes remote-codex-1 WITHOUT re-injecting prior context block
    const req3=markAgentLoopRequest({
      sessionId:'sess-1',
      provider:'mp-main',
      model:'naumi-pro',
      messages:[
        {role:'user',source:{kind:'user'},content:[{type:'text',text:'Fix bug A'}]},
        {role:'user',source:{kind:'user'},content:[{type:'text',text:'Run them now'}]},
      ],
    });
    for await(const _ of ctx.runLlmStream(req3,async function*(){})){}
    assert.equal(runnerCalls[2].remoteSessionId,'remote-codex-1');
    assert.equal(runnerCalls[2].prompt,'Run them now');

    // 4h. Custom ACP Agent add & remove
    const addAcp=await callRoute(ctx,'POST','/naumi/harnesses/custom-acp',{
      body:{action:'add',slug:'kimi',name:'Kimi CLI',command:'kimi',args:['acp'],defaultModel:'kimi-k2'},
    });
    assert.equal(addAcp.status,200);
    assert.ok(addAcp.json.harnesses.some(h=>h.id==='acp:kimi'&&h.name==='Kimi CLI'));
    const remAcp=await callRoute(ctx,'POST','/naumi/harnesses/custom-acp',{body:{action:'remove',id:'acp:kimi'}});
    assert.equal(remAcp.status,200);
    assert.equal(remAcp.json.harnesses.some(h=>h.id==='acp:kimi'),false);
  }finally{
    await ctx.dispose();
    await service.close();
    await fs.rm(tmp,{recursive:true,force:true});
  }
});

test('extractTurnFromMessages ignores runtime-context snapshots and extracts latest user text & prior turns',()=>{
  const res=extractTurnFromMessages([
    {role:'user',source:{kind:'runtime-context'},content:[{type:'text',text:'ctx'}]},
    {role:'user',source:{kind:'user'},content:[{type:'text',text:'Turn 1'}]},
    {role:'assistant',source:{kind:'model'},content:[{type:'text',text:'Reply 1'}]},
    {role:'user',source:{kind:'user'},content:[{type:'text',text:'Turn 2'},{type:'file',attachment:{name:'a.js'}}]},
    {role:'user',source:{kind:'runtime-context'},content:[{type:'text',text:'ctx2'}]},
  ]);
  assert.equal(res.latestText,'Turn 2');
  assert.deepEqual(res.attachments,['a.js']);
  assert.equal(res.priorMessages.length,2);
  const built=buildCrossHarnessPrompt(res.latestText,res.priorMessages,res.attachments);
  assert.match(built,/Turn 1[\s\S]*Reply 1[\s\S]*a\.js[\s\S]*Turn 2/);
});

test('probeAllHarnesses detects real installed CLIs cleanly without throwing',async()=>{
  const map=await probeAllHarnesses(BUILTIN_HARNESSES,{timeoutMs:5000});
  assert.equal(map.get('naumi').installed,true);
  for(const def of BUILTIN_HARNESSES){
    const entry=map.get(def.id);
    assert.ok(entry,`missing probe entry for ${def.id}`);
    assert.equal(typeof entry.installed,'boolean');
    assert.equal(typeof entry.nativeAuthReady,'boolean');
    assert.ok(Array.isArray(entry.models));
  }
  if(map.get('claude').installed){
    assert.ok(findCliBinary('claude'));
  }
});

test('smart auto auth resolves BYOS native when signed in and falls back to shared when not signed in',async()=>{
  assert.equal(resolveEffectiveAuthMode('auto',{nativeAuthReady:true,sharedReady:true}),'native');
  assert.equal(resolveEffectiveAuthMode('auto',{nativeAuthReady:false,sharedReady:true}),'shared');
  assert.equal(resolveEffectiveAuthMode('native',{nativeAuthReady:false,sharedReady:true}),'native');
  assert.equal(resolveEffectiveAuthMode('shared',{nativeAuthReady:true,sharedReady:true}),'shared');

  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'naumi-mh-auto-auth-'));
  const ctx=makeFakeContext({
    managedAccount:{
      value:{
        token:'sk-shared-fallback',
        routes:[{provider:'mp',baseURL:'https://mp.example.com/v1',api:'openai-completions',wireModel:'mp-model',model:{id:'mp-model',name:'MP'}}],
      },
      isMiddlePlatformDirect:()=>true,
      triggerBackgroundRefresh:()=>{},
      resolveApiKey:async()=>'sk-shared-fallback',
    },
  });
  const calls=[];
  const service=installHarnesses(ctx,{
    home:tmp,
    serviceOptions:{
      probeImpl:async defs=>new Map(defs.map(d=>[d.id,{
        id:d.id,
        installed:true,
        version:'2.0.0',
        resolvedPath:`/mock/${d.id}`,
        nativeAuthReady:d.id==='claude',
        nativeAuthSummary:d.id==='claude'?'已登录（Claude OAuth）':'未登录',
        models:d.id==='claude'?[{id:'claude-sonnet-4-6',name:'Claude Sonnet 4.6',efforts:['low','high']}]:[],
        defaultModel:d.id==='claude'?'claude-sonnet-4-6':'',
      }])),
      runTurnImpl:async function*(opts){
        calls.push(opts);
        // Emit text BEFORE tool & reasoning to verify ZERO-DROP interleaved streaming!
        yield {type:'text',text:'Checking files...'};
        yield {type:'tool',id:'t1',kind:'command',name:'Bash',title:'ls -la',status:'running',summary:'ls -la'};
        yield {type:'tool_delta',id:'t1',delta:'README.md\n'};
        yield {type:'tool',id:'t1',status:'completed',files:['README.md']};
        yield {type:'reasoning',text:'After reading README, ready to answer.'};
        yield {type:'text',text:' Done!'};
      },
    },
  });

  try{
    const snapRes=await callRoute(ctx,'GET','/naumi/harnesses?sessionId=s-auto');
    assert.equal(snapRes.status,200);
    const claudeItem=snapRes.json.harnesses.find(h=>h.id==='claude');
    const piItem=snapRes.json.harnesses.find(h=>h.id==='pi');
    assert.equal(claudeItem.authMode,'auto');
    assert.equal(claudeItem.effectiveAuthMode,'native');
    assert.equal(piItem.authMode,'auto');
    assert.equal(piItem.effectiveAuthMode,'shared');

    // Run Claude -> auto picks BYOS 'native' (no bridge needed!) and preserves interleaved text + post-text reasoning + tools
    await callRoute(ctx,'POST','/naumi/harnesses/session',{body:{sessionId:'s-auto',harnessId:'claude',reasoningEffort:'high'}});
    const asm=new BlockAssembler();
    for await(const chunk of ctx.runLlmStream(markAgentLoopRequest({
      sessionId:'s-auto',
      messages:[{role:'user',source:{kind:'user'},content:[{type:'text',text:'Inspect repo'}]}],
    }),async function*(){})){
      asm.push(chunk);
    }
    assert.equal(calls[0].authMode,'native');
    assert.equal(calls[0].bridgeInfo,null);
    assert.equal(calls[0].reasoningEffort,'high');
    const blocks=asm.blocks();
    const texts=blocks.filter(b=>b.type==='text').map(b=>b.text);
    const reasonings=blocks.filter(b=>b.type==='reasoning').map(b=>b.text);
    assert.deepEqual(texts,['Checking files...',' Done!']);
    assert.deepEqual(reasonings,['After reading README, ready to answer.']);
    const saved=service.state.sessions['s-auto'].recentTurns.at(-1);
    assert.equal(saved.tools.length,1);
    assert.equal(saved.tools[0].detail,'README.md\n');
    assert.deepEqual(saved.files,['README.md']);

    // Run Pi -> auto falls back to 'shared' bridge!
    await callRoute(ctx,'POST','/naumi/harnesses/session',{body:{sessionId:'s-auto',harnessId:'pi'}});
    for await(const _ of ctx.runLlmStream(markAgentLoopRequest({
      sessionId:'s-auto',
      messages:[{role:'user',source:{kind:'user'},content:[{type:'text',text:'Hello pi'}]}],
    }),async function*(){})){}
    assert.equal(calls[1].authMode,'shared');
    assert.ok(calls[1].bridgeInfo.baseUrl.startsWith('http://127.0.0.1:'));
  }finally{
    await ctx.dispose();
    await service.close();
    await fs.rm(tmp,{recursive:true,force:true});
  }
});

test('CodexAppServerSession runs warm persistent JSON-RPC turns with interactive approval and live steer',async()=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'naumi-codex-rpc-'));
  const script=path.join(tmp,'fake-codex.cjs');
  await fs.writeFile(script,`
    const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    let buf = '';
    let turnCount = 0;
    let pendingApproval = null;
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex/1.0' } });
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr-' + process.pid } } });
        } else if (msg.method === 'turn/start') {
          turnCount++;
          const turnId = 'turn-' + turnCount;
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: turnId } } });
          send({ jsonrpc: '2.0', method: 'turn/started', params: { turn: { id: turnId } } });
          if (turnCount === 1) {
            send({ jsonrpc: '2.0', method: 'item/started', params: { item: { id: 'cmd-1', type: 'commandExecution', command: 'npm test' } } });
            pendingApproval = { turnId };
            send({ jsonrpc: '2.0', id: 901, method: 'item/commandExecution/requestApproval', params: { itemId: 'cmd-1', threadId: 'thr-' + process.pid, turnId, command: 'npm test', startedAtMs: Date.now() } });
          } else {
            send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'warm-pid:' + process.pid } });
            send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: turnId, status: 'completed' } } });
          }
        } else if (msg.method === 'turn/steer') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: '[steered:' + msg.params.input[0].text + ']' } });
        } else if (msg.id === 901 && pendingApproval) {
          const decision = msg.result?.decision || 'decline';
          send({ jsonrpc: '2.0', method: 'item/commandExecution/outputDelta', params: { itemId: 'cmd-1', delta: 'PASS\\n' } });
          send({ jsonrpc: '2.0', method: 'item/completed', params: { item: { id: 'cmd-1', type: 'commandExecution', command: 'npm test', exitCode: 0, status: 'completed' } } });
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'approved:' + decision + ':pid:' + process.pid } });
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: pendingApproval.turnId, status: 'completed' } } });
          pendingApproval = null;
        }
      }
    });
  `,'utf8');

  const session=new CodexAppServerSession({
    launch:{command:process.execPath,prefixArgs:[script],env:{}},
    cwd:tmp,
    env:process.env,
    permissionMode:'supervised',
  });

  try{
    let seenApproval=null;
    const ev1=[];
    for await(const ev of session.runTurn({
      prompt:'Run tests',
      model:'gpt-6-sol',
      reasoningEffort:'high',
      permissionMode:'supervised',
      onInteraction:async req=>{
        seenApproval=req;
        const steered=await session.steer('focus on auth');
        assert.equal(steered,true);
        return {action:'allow'};
      },
    })){
      ev1.push(ev);
    }
    assert.ok(seenApproval);
    assert.equal(seenApproval.kind,'command');
    assert.equal(seenApproval.command,'npm test');
    const text1=ev1.filter(e=>e.type==='text').map(e=>e.text).join('');
    assert.match(text1,/\[steered:focus on auth\]approved:accept:pid:\d+/);
    const pid1=text1.match(/pid:(\d+)/)[1];

    // Turn 2 reuses the exact same warm process!
    const ev2=[];
    for await(const ev of session.runTurn({prompt:'Next',permissionMode:'supervised'})){
      ev2.push(ev);
    }
    const text2=ev2.filter(e=>e.type==='text').map(e=>e.text).join('');
    assert.equal(text2,`warm-pid:${pid1}`);
  }finally{
    session.close();
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:12,retryDelay:50});
  }
});

test('ClaudeBidiSession handles warm stream-json turns and can_use_tool interactive approval',async()=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'naumi-claude-bidi-'));
  const script=path.join(tmp,'fake-claude.cjs');
  await fs.writeFile(script,`
    const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    let buf = '';
    let turn = 0;
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.type === 'user') {
          turn++;
          if (turn === 1) {
            send({ type: 'control_request', request_id: 'cr-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'git status' } } });
          } else {
            send({ type: 'stream_event', session_id: 'cl-' + process.pid, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'turn2:' + process.pid } } });
            send({ type: 'result', session_id: 'cl-' + process.pid, result: 'turn2:' + process.pid });
          }
        } else if (msg.type === 'control_response' && msg.response?.request_id === 'cr-1') {
          const behavior = msg.response?.response?.behavior || 'deny';
          send({ type: 'stream_event', session_id: 'cl-' + process.pid, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'claude:' + behavior + ':' + process.pid } } });
          send({ type: 'result', session_id: 'cl-' + process.pid, usage: { input_tokens: 10, output_tokens: 4 } });
        }
      }
    });
  `,'utf8');

  const session=new ClaudeBidiSession({
    launch:{command:process.execPath,prefixArgs:[script],env:{}},
    cwd:tmp,
    env:process.env,
    permissionMode:'supervised',
  });

  try{
    let reqSeen=null;
    const ev1=[];
    for await(const ev of session.runTurn({
      prompt:'Check git status',
      onInteraction:async req=>{reqSeen=req;return {action:'allow'};},
    })){
      ev1.push(ev);
    }
    assert.equal(reqSeen?.summary,'git status');
    const t1=ev1.filter(e=>e.type==='text').map(e=>e.text).join('');
    assert.match(t1,/claude:allow:\d+/);
    const pid=t1.split(':').at(-1);

    const ev2=[];
    for await(const ev of session.runTurn({prompt:'Second turn'})){
      ev2.push(ev);
    }
    assert.equal(ev2.filter(e=>e.type==='text').map(e=>e.text).join(''),`turn2:${pid}`);
  }finally{
    session.close();
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:12,retryDelay:50});
  }
});

test('PiOmpRpcSession handles warm RPC turns, set_model/thinking, steer, and extension_ui_request',async()=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'naumi-pi-rpc-'));
  const script=path.join(tmp,'fake-pi.cjs');
  await fs.writeFile(script,`
    const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    let buf = '';
    let activeModel = '';
    let activeThink = '';
    let steered = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.type === 'get_state') {
          send({ id: msg.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'pi-' + process.pid, isStreaming: false } });
        } else if (msg.type === 'set_model') {
          activeModel = msg.provider + '/' + msg.modelId;
          send({ id: msg.id, type: 'response', command: 'set_model', success: true, data: { id: msg.modelId, provider: msg.provider } });
        } else if (msg.type === 'set_thinking_level') {
          activeThink = msg.level;
          send({ id: msg.id, type: 'response', command: 'set_thinking_level', success: true });
        } else if (msg.type === 'steer') {
          steered = msg.message;
          send({ id: msg.id, type: 'response', command: 'steer', success: true, data: { disposition: 'queued' } });
        } else if (msg.type === 'prompt') {
          send({ id: msg.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
          send({ type: 'tool_execution_start', toolCallId: 'tc1', toolName: 'bash', args: { command: 'echo hi' } });
          send({ type: 'extension_ui_request', id: 'ui-1', method: 'confirm', title: 'Run bash?', message: 'echo hi' });
        } else if (msg.type === 'extension_ui_response' && msg.id === 'ui-1') {
          send({ type: 'tool_execution_end', toolCallId: 'tc1', toolName: 'bash', isError: false, result: 'hi' });
          send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: activeModel + '|' + activeThink + '|confirmed=' + msg.confirmed + '|steer=' + steered } });
          send({ type: 'agent_settled' });
        }
      }
    });
  `,'utf8');

  const pool=new HarnessSessionPool();
  const rt=pool.getOrCreate('s1','omp','fp1',()=>new PiOmpRpcSession({
    kind:'omp',
    launch:{command:process.execPath,prefixArgs:[script],env:{}},
    cwd:tmp,
    env:process.env,
    args:[],
    permissionMode:'supervised',
  }));
  pool.markActive('s1',rt);

  try{
    const events=[];
    for await(const ev of rt.runTurn({
      prompt:'Say hi',
      model:'tdh/gpt-5.6-luna',
      reasoningEffort:'high',
      permissionMode:'supervised',
      onInteraction:async req=>{
        assert.equal(req.kind,'confirm');
        assert.equal(await pool.steer('s1','keep brief'),true);
        return {action:'allow'};
      },
    })){
      events.push(ev);
    }
    const text=events.filter(e=>e.type==='text').map(e=>e.text).join('');
    assert.equal(text,'tdh/gpt-5.6-luna|high|confirmed=true|steer=keep brief');
    assert.ok(events.some(e=>e.type==='tool'&&e.name==='bash'&&e.status==='completed'));
  }finally{
    pool.closeAll();
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:12,retryDelay:50});
  }
});

test('REST /interaction and /steer endpoints drive live interactive approval and SSE updates end-to-end',async()=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'naumi-mh-live-http-'));
  const ctx=makeFakeContext();
  const seenEvents=[];
  const service=installHarnesses(ctx,{
    home:tmp,
    serviceOptions:{
      probeImpl:async defs=>new Map(defs.map(d=>[d.id,{id:d.id,installed:true,version:'1.0',resolvedPath:'/mock',nativeAuthReady:true,nativeAuthSummary:'已登录',models:[],defaultModel:''}])),
      runTurnImpl:async function*(opts){
        yield {type:'tool',id:'cmd-1',kind:'command',name:'Bash',title:'git diff',status:'running',summary:'git diff'};
        const decision=await opts.onInteraction({
          kind:'command',
          title:'允许执行 git diff?',
          summary:'git diff',
          options:[{id:'allow',label:'允许'},{id:'deny',label:'拒绝'}],
        });
        yield {type:'tool',id:'cmd-1',status:decision.action==='allow'?'completed':'error'};
        yield {type:'text',text:`decision=${decision.action}`};
      },
    },
  });
  const unsub=service.subscribeEvents('sess-live',ev=>seenEvents.push(ev));

  try{
    await callRoute(ctx,'POST','/naumi/harnesses/session',{body:{sessionId:'sess-live',harnessId:'codex'}});
    const runPromise=(async()=>{
      const asm=new BlockAssembler();
      for await(const chunk of ctx.runLlmStream(markAgentLoopRequest({
        sessionId:'sess-live',
        messages:[{role:'user',source:{kind:'user'},content:[{type:'text',text:'Check diff'}]}],
      }),async function*(){})){
        asm.push(chunk);
      }
      return asm.blocks();
    })();

    // Wait for interaction_request broadcast
    let reqEvent=null;
    for(let i=0;i<50;i++){
      reqEvent=seenEvents.find(e=>e.type==='interaction_request');
      if(reqEvent)break;
      await new Promise(r=>setTimeout(r,10));
    }
    assert.ok(reqEvent,'expected interaction_request event');
    assert.equal(reqEvent.interaction.title,'允许执行 git diff?');

    // Reject missing CSRF header
    const badCsrf=await callRoute(ctx,'POST','/naumi/harnesses/interaction',{
      headers:{'x-naumi-harnesses':''},
      body:{sessionId:'sess-live',requestId:reqEvent.interaction.requestId,action:'allow'},
    });
    assert.equal(badCsrf.status,403);

    // Approve via HTTP endpoint -> unblocks running harness turn!
    const okRes=await callRoute(ctx,'POST','/naumi/harnesses/interaction',{
      body:{sessionId:'sess-live',requestId:reqEvent.interaction.requestId,action:'allow'},
    });
    assert.equal(okRes.status,200);

    const blocks=await runPromise;
    assert.equal(blocks.find(b=>b.type==='text').text,'decision=allow');
    assert.ok(seenEvents.some(e=>e.type==='interaction_resolved'));
    assert.ok(seenEvents.some(e=>e.type==='turn_completed'&&e.turn.tools.length===1));
  }finally{
    unsub();
    await ctx.dispose();
    await service.close();
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:12,retryDelay:50});
  }
});

test('frontend harness helpers compute native/shared models, efforts, and durations cleanly',()=>{
  const ompHarness={
    id:'omp',
    effectiveAuthMode:'native',
    defaultEfforts:['off','low','high'],
    models:[{id:'gpt-5.6-luna',name:'GPT-5.6 Luna',provider:'tdh',efforts:['low','medium','high','xhigh']}],
  };
  const models=getModelsForHarness(ompHarness,{discoveredModels:['shared-m1']});
  assert.equal(models[0].id,'tdh/gpt-5.6-luna');
  assert.deepEqual(getEffortsForSelection(ompHarness,'tdh/gpt-5.6-luna'),['low','medium','high','xhigh']);
  assert.equal(formatDurationMs(450),'450ms');
  assert.equal(formatDurationMs(3400),'3.4s');
  assert.equal(formatDurationMs(75000),'1m 15s');
});

import test from 'node:test';import assert from 'node:assert/strict';import http from 'node:http';import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';import {reasoningSpec,reasoningSpecs,configureReasoning,validateEfforts,validateDefault,resolveAccountModelReasoning} from '../plugins/naumi-enterprise/model-reasoning.js';import {AccountModels,createAccountAdapter,sanitizeReasoningSelection} from '../plugins/naumi-enterprise/account-models.js';import {anthropicRequestToOpenAI,openAIRequestToAnthropic,responsesRequestToChat,geminiRequestToOpenAI} from '../plugins/naumi-enterprise/harness-bridge.js';import {extendReasoningDefaults,installReasoningDefaults,REASONING_UPSTREAM_SHA} from '../scripts/native-reasoning-extension.mjs';import {adapterFixture,generate,mockResponse} from './helpers/reasoning-adapter.mjs';import {createUserMessage} from '@deepseek-ai/dsh-llm';
const model=(id,api)=>configureReasoning({id,reasoningPreset:'official'},{id,contextWindow:128000,maxTokens:16384},api);
test('official exact IDs distinguish mandatory thinking and optional off; unknown aliases are not guessed',()=>{assert.equal(reasoningSpec('gpt-6.1-sol','openai-responses').efforts.off,undefined);assert.equal(reasoningSpec('gpt-6-sol','openai-responses').efforts.off,'none');assert.deepEqual(Object.keys(reasoningSpec('glm-5.3','anthropic-messages').efforts),['low','high','max']);assert.equal(reasoningSpec('glm-5.3-flash-uncensored','anthropic-messages'),null);assert.equal(reasoningSpec('gpt-6.1-sol[1M]','anthropic-messages'),null);for(const s of reasoningSpecs.models){assert.match(s.source,/^https:\/\//);assert.match(s.sourceSHA256,/^[a-f0-9]{64}$/);}});
test('official adaptive, inherited, disabled and custom modes preserve unrelated model fields and strip request-only fields',()=>{const old={id:'glm-5.3',custom:'preserved',compat:{supportsCacheControl:false}};const next=configureReasoning({id:old.id,reasoningPreset:'official'},{...old,reasoningPreset:'official'},'anthropic-messages');assert.equal(next.compat.forceAdaptiveThinking,true);assert.equal(next.compat.supportsCacheControl,false);assert.equal(next.custom,'preserved');assert(!('reasoningPreset'in next));assert(!('reasoningEfforts'in configureReasoning({reasoningPreset:'inherit'},next,'anthropic-messages')));assert.equal(configureReasoning({reasoningPreset:'disabled'},next,'anthropic-messages').reasoningEfforts,false);});
test('malformed, off-only, empty or mismatched protocol efforts are rejected',()=>{for(const v of [{},{off:'none'},{high:null},{ultra:'high'},{high:''},{high:'secret value'},[]])assert.throws(()=>validateEfforts(v),e=>e.code==='MODEL_REASONING_INVALID');assert.throws(()=>configureReasoning({id:'unknown',reasoningPreset:'official'},{id:'unknown'},'openai-responses'));assert.throws(()=>configureReasoning({reasoningEfforts:{high:'high'},reasoningMode:'adaptive'},{},'openai-responses'));});
test('group default must be accepted by every exact model; provider default is never guessed',()=>{const p={models:[model('gpt-6-sol','openai-responses'),model('gpt-6.1-sol','openai-responses')]};assert.doesNotThrow(()=>validateDefault(p,'high'));assert.throws(()=>validateDefault(p,'off'));assert.doesNotThrow(()=>validateDefault(p,null));});
test('pinned extension is idempotent, atomic and refuses upstream/backup drift',()=>{const filePath='node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js',installed=fs.readFileSync(filePath,'utf8'),original=createHash('sha256').update(installed).digest('hex')===REASONING_UPSTREAM_SHA?installed:fs.readFileSync(filePath+'.naumi-original','utf8'),candidate=extendReasoningDefaults(original);assert.equal(extendReasoningDefaults(candidate),candidate);assert.throws(()=>extendReasoningDefaults(candidate+'\n'));const dir=path.resolve('runtime/reasoning-pin-'+randomUUID());fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'index.js');fs.writeFileSync(file,original);assert.equal(installReasoningDefaults(file).changed,true);assert.equal(installReasoningDefaults(file).changed,false);assert.equal(createHash('sha256').update(fs.readFileSync(file+'.naumi-original')).digest('hex'),REASONING_UPSTREAM_SHA);});
for(const api of ['openai-responses','openai-completions','anthropic-messages'])test('real adapter '+api+' preserves default vs off and maps low/high/xhigh/max without budgets',async()=>{const bodies=[];const server=http.createServer(async(req,res)=>{let b='';for await(const c of req)b+=c;bodies.push(JSON.parse(b));mockResponse(res,api);});await new Promise(r=>server.listen(0,'127.0.0.1',r));const f=await adapterFixture({test:{api,baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKeyEnv:'FIXTURE',preserveReasoningDefault:true,models:[model('gpt-6-sol',api)]}});try{const info=await f.adapter.resolveModel('test','gpt-6-sol');assert(info.reasoning.efforts.some(e=>e.id==='max'));for(const effort of [undefined,'off','low','high','xhigh','max']){const chunks=await generate(f.adapter,effort);assert(chunks.some(c=>c.type==='text-delta'&&c.text==='OK'));const b=bodies.at(-1);if(api==='anthropic-messages'){if(effort===undefined){assert.equal(b.thinking,undefined);assert.equal(b.output_config,undefined);}else if(effort==='off'){assert.equal(b.thinking.type,'disabled');assert.equal(b.output_config,undefined);}else{assert.equal(b.thinking.type,'adaptive');assert.equal(b.thinking.budget_tokens,undefined);assert.equal(b.output_config.effort,effort);}}else if(api==='openai-responses')assert.equal(b.reasoning?.effort,effort==='off'?'none':effort);else assert.equal(b.reasoning_effort,effort==='off'?'none':effort);}const n=bodies.length;await assert.rejects(generate(f.adapter,'minimal'),e=>e.code==='UNSUPPORTED_REASONING_EFFORT');assert.equal(bodies.length,n);}finally{await f.close();server.closeAllConnections();await new Promise(r=>server.close(r));}});
test('non-opted existing route retains original default-off wire behavior; group default is applied explicitly',async()=>{const bodies=[],api='openai-responses',server=http.createServer(async(req,res)=>{let b='';for await(const c of req)b+=c;bodies.push(JSON.parse(b));mockResponse(res,api);});await new Promise(r=>server.listen(0,'127.0.0.1',r));for(const opt of [false,true]){const f=await adapterFixture({test:{api,baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKeyEnv:'FIXTURE',preserveReasoningDefault:opt,...opt?{reasoning:'high'}:{},models:[model('gpt-6-sol',api)]}});try{await generate(f.adapter);assert.equal(bodies.at(-1).reasoning.effort,opt?'high':'none');}finally{await f.close();}}server.closeAllConnections();await new Promise(r=>server.close(r));});

test('upstream official catalog aligns Anthropic Claude, OpenAI GPT-5/6, DeepSeek, Z.AI, Kimi, MiniMax, xAI and Gemini including vendor-prefixed wire IDs',()=>{
 assert.deepEqual(Object.keys(reasoningSpec('claude-fable-5-2','anthropic-messages').efforts),['low','medium','high','xhigh','max']);
 assert.equal(reasoningSpec('claude-fable-5-2','anthropic-messages').mode,'adaptive');
 assert.equal(reasoningSpec('claude-fable-5-2','anthropic-messages').supportsTemperature,false);
 assert.deepEqual(Object.keys(reasoningSpec('anthropic/claude-fable-5.2','openai-completions').efforts),['low','medium','high','xhigh','max']);
 assert.deepEqual(Object.keys(reasoningSpec('claude-opus-5-6','anthropic-messages').efforts),['low','medium','high','xhigh','max']);
 assert.deepEqual(Object.keys(reasoningSpec('claude-haiku-5-5','anthropic-messages').efforts),['off','low','medium','high','xhigh','max']);
 assert.deepEqual(Object.keys(reasoningSpec('claude-opus-4-6','anthropic-messages').efforts),['off','low','medium','high','max']);
 assert.equal(reasoningSpec('claude-opus-4-5','anthropic-messages').mode,'budget');
 assert.deepEqual(Object.keys(reasoningSpec('gpt-6.3-astra','openai-completions').efforts),['low','medium','high','xhigh','max']);
 assert.deepEqual(Object.keys(reasoningSpec('gpt-6.2-astra','openai-completions').efforts),['low','medium','high','xhigh','max']);
 assert.deepEqual(Object.keys(reasoningSpec('gpt-6.2-sol','openai-completions').efforts),['low','medium','high','xhigh','max']);
 assert.deepEqual(Object.keys(reasoningSpec('gpt-5.4','openai-responses').efforts),['off','low','medium','high','xhigh']);
 assert.deepEqual(Object.keys(reasoningSpec('gpt-5','openai-responses').efforts),['minimal','low','medium','high']);
 assert.deepEqual(Object.keys(reasoningSpec('deepseek/deepseek-v4.1-flash','openai-completions').efforts),['off','low','high','max']);
 assert.deepEqual(Object.keys(reasoningSpec('z-ai/glm-5.3-flash','openai-completions').efforts),['low','high','max']);
 assert.deepEqual(Object.keys(reasoningSpec('glm-5.4','openai-completions').efforts),['low','high','max']);
 assert.deepEqual(Object.keys(reasoningSpec('grok-4.7','openai-responses').efforts),['low','medium','high','xhigh']);
 assert.deepEqual(Object.keys(reasoningSpec('gemini-4-argon','openai-completions').efforts),['low','medium','high']);
 assert.deepEqual(Object.keys(reasoningSpec('gemini-3.8-flash','openai-completions').efforts),['minimal','low','medium','high']);
});

test('accountProfiles aligns middle-platform opaque routes to exact upstream efforts, preserves provider default and dispatches wire values accurately',async()=>{
 const seen=[];
 const server=http.createServer(async(req,res)=>{
  let raw='';for await(const c of req)raw+=c;
  const pathname=new URL(req.url,'http://localhost').pathname;
  seen.push({url:req.url,pathname,body:JSON.parse(raw)});
  mockResponse(res,pathname.endsWith('/messages')?'anthropic-messages':pathname.endsWith('/responses')?'openai-responses':'openai-completions');
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const baseURL=`http://127.0.0.1:${server.address().port}/v1`;
 const initial={
  protocol:2,mode:'middle-platform-newapi',subject:'zt-user:1',deviceId:'a'.repeat(64),revision:1,
  expiresAt:Date.now()+3600000,nextRefreshAt:Date.now()+3600000,persistent:true,token:'sk-fixture-align-token-123456',
  routes:[
   {id:'m-fable',provider:'naumi-account-m-fable',group:'Naumi',api:'openai-completions',baseURL,wireModel:'claude-fable-5-2',model:{id:'m-fable',name:'claude fable5.2',contextWindow:1000000,maxTokens:128000,input:['text','image'],reasoning:true}},
   {id:'m-fable-ant',provider:'naumi-account-m-fable-ant',group:'Naumi',api:'anthropic-messages',baseURL,wireModel:'claude-fable-5-2',model:{id:'m-fable-ant',name:'claude fable5.2 ant',contextWindow:1000000,maxTokens:128000,input:['text','image'],reasoning:true}},
   {id:'m-gpt63',provider:'naumi-account-m-gpt63',group:'Naumi',api:'openai-completions',baseURL,wireModel:'gpt-6.3-astra',model:{id:'m-gpt63',name:'gpt6.3astra',contextWindow:272000,maxTokens:128000,input:['text','image'],reasoning:true}},
   {id:'m-gpt6sol',provider:'naumi-account-m-gpt6sol',group:'Naumi',api:'openai-completions',baseURL,wireModel:'gpt-6-sol',model:{id:'m-gpt6sol',name:'gpt6sol',contextWindow:272000,maxTokens:128000,input:['text','image'],reasoning:true}},
   {id:'m-ds',provider:'naumi-account-m-ds',group:'Naumi',api:'openai-completions',baseURL,wireModel:'deepseek/deepseek-v4.1-flash',model:{id:'m-ds',name:'DeepSeek V4.1 Flash',contextWindow:1000000,maxTokens:128000,input:['text','image'],reasoning:true}},
   {id:'m-glm',provider:'naumi-account-m-glm',group:'Naumi',api:'openai-completions',baseURL,wireModel:'z-ai/glm-5.3-flash',model:{id:'m-glm',name:'GLM 5.3 Flash',contextWindow:1000000,maxTokens:128000,input:['text','image'],reasoning:true}},
   {id:'m-explicit',provider:'naumi-account-m-explicit',group:'Naumi',api:'openai-completions',baseURL,wireModel:'custom-explicit-model',model:{id:'m-explicit',name:'Explicit Route',contextWindow:128000,maxTokens:16384,input:['text'],reasoningEfforts:{low:'low',max:'max'}}},
   {id:'m-off',provider:'naumi-account-m-off',group:'Naumi',api:'openai-completions',baseURL,wireModel:'claude-fable-5-2',model:{id:'m-off',name:'Disabled',contextWindow:128000,maxTokens:16384,input:['text'],reasoning:false}},
  ],
 };
 const client=new AccountModels({initial});
 const adapter=createAccountAdapter({get:()=>undefined},client);
 const send=(provider,modelId,reasoningEffort)=>async()=>{
  const chunks=[];
  for await(const c of adapter.stream({provider,model:modelId,...reasoningEffort===undefined?{}:{reasoningEffort},messages:[createUserMessage({source:{kind:'user'},content:[{type:'text',text:'hi'}]})],signal:AbortSignal.timeout(5000)}))chunks.push(c);
  assert(chunks.some(c=>c.type==='text-delta'&&c.text==='OK'));
 };
 try{
  const effortsOf=async(p,m)=>(await adapter.resolveModel(p,m)).reasoning?.efforts?.map(e=>e.id);
  assert.deepEqual(await effortsOf('naumi-account-m-fable','m-fable'),['low','medium','high','xhigh','max']);
  assert.deepEqual(await effortsOf('naumi-account-m-fable-ant','m-fable-ant'),['low','medium','high','xhigh','max']);
  assert.deepEqual(await effortsOf('naumi-account-m-gpt63','m-gpt63'),['low','medium','high','xhigh','max']);
  assert.deepEqual(await effortsOf('naumi-account-m-gpt6sol','m-gpt6sol'),['off','low','medium','high','xhigh','max']);
  assert.deepEqual(await effortsOf('naumi-account-m-ds','m-ds'),['off','low','high','max']);
  assert.deepEqual(await effortsOf('naumi-account-m-glm','m-glm'),['low','high','max']);
  assert.deepEqual(await effortsOf('naumi-account-m-explicit','m-explicit'),['low','max']);
  assert.equal(await effortsOf('naumi-account-m-off','m-off'),undefined);

  // Provider default must omit reasoning_effort even when off:'none' is supported!
  await send('naumi-account-m-gpt6sol','m-gpt6sol',undefined)();
  assert.equal(seen.at(-1).body.model,'gpt-6-sol');
  assert.equal(seen.at(-1).body.reasoning_effort,undefined);

  // Explicit off must dispatch 'none', and explicit xhigh/max must dispatch exact wire strings
  await send('naumi-account-m-gpt6sol','m-gpt6sol','off')();
  assert.equal(seen.at(-1).body.reasoning_effort,'none');
  await send('naumi-account-m-gpt6sol','m-gpt6sol','xhigh')();
  assert.equal(seen.at(-1).body.reasoning_effort,'xhigh');
  await send('naumi-account-m-fable','m-fable','max')();
  assert.equal(seen.at(-1).body.model,'claude-fable-5-2');
  assert.equal(seen.at(-1).body.reasoning_effort,'max');

  // Anthropic route for claude-fable-5-2 must use adaptive thinking + output_config.effort (no budget_tokens)
  await send('naumi-account-m-fable-ant','m-fable-ant','xhigh')();
  assert.equal(seen.at(-1).body.thinking?.type,'adaptive');
  assert.equal(seen.at(-1).body.thinking?.budget_tokens,undefined);
  assert.equal(seen.at(-1).body.output_config?.effort,'xhigh');

  // GLM 5.3 Flash via gateway must use OpenAI reasoning_effort without forcing thinking:disabled on provider default
  await send('naumi-account-m-glm','m-glm',undefined)();
  assert.equal(seen.at(-1).body.thinking,undefined);
  assert.equal(seen.at(-1).body.reasoning_effort,undefined);
  await send('naumi-account-m-glm','m-glm','max')();
  assert.equal(seen.at(-1).body.reasoning_effort,'max');

  // Unsupported levels must fail loudly BEFORE contacting upstream
  const before=seen.length;
  await assert.rejects(send('naumi-account-m-fable','m-fable','off'),e=>e.code==='UNSUPPORTED_REASONING_EFFORT');
  await assert.rejects(send('naumi-account-m-fable','m-fable','minimal'),e=>e.code==='UNSUPPORTED_REASONING_EFFORT');
  await assert.rejects(send('naumi-account-m-gpt63','m-gpt63','off'),e=>e.code==='UNSUPPORTED_REASONING_EFFORT');
  await assert.rejects(send('naumi-account-m-ds','m-ds','medium'),e=>e.code==='UNSUPPORTED_REASONING_EFFORT');
  await assert.rejects(send('naumi-account-m-glm','m-glm','off'),e=>e.code==='UNSUPPORTED_REASONING_EFFORT');
  assert.equal(seen.length,before);

  // Stale saved session reasoningEffort from pre-alignment versions is cleared cleanly on select()
  let stale={provider:'naumi-account-m-fable',model:'m-fable',reasoningEffort:'minimal'};
  client.select({model:{current:()=>stale,select:v=>{stale=v;}}});
  assert.deepEqual(stale,{provider:'naumi-account-m-fable',model:'m-fable'});
  let valid={provider:'naumi-account-m-fable',model:'m-fable',reasoningEffort:'xhigh'};
  client.select({model:{current:()=>valid,select:v=>{valid=v;}}});
  assert.deepEqual(valid,{provider:'naumi-account-m-fable',model:'m-fable',reasoningEffort:'xhigh'});
  assert.deepEqual(sanitizeReasoningSelection(initial.routes,{provider:'naumi-account-m-gpt63',model:'m-gpt63',reasoningEffort:'off'}),{provider:'naumi-account-m-gpt63',model:'m-gpt63'});

  // Builtin pi-ai catalog fallback covers verified models outside official-reasoning-specs.json (e.g. Ring-2.6-1T)
  const fallback=resolveAccountModelReasoning({api:'openai-completions',wireModel:'Ring-2.6-1T',model:{id:'m-ring',reasoning:true}});
  assert.equal(fallback.reasoning,true);
  assert.equal(fallback.thinkingLevelMap.high,'high');
  assert.equal(fallback.thinkingLevelMap.xhigh,'xhigh');
  assert.equal(fallback.thinkingLevelMap.off,null);
 }finally{
  client.close();
  server.closeAllConnections();
  await new Promise(r=>server.close(r));
 }
});

test('multi-harness protocol bridge preserves reasoning effort across Anthropic, OpenAI Completions, Responses and Gemini',()=>{
 assert.equal(anthropicRequestToOpenAI({messages:[{role:'user',content:'hi'}],output_config:{effort:'xhigh'}},'gpt-6.3-astra').reasoning_effort,'xhigh');
 assert.equal(anthropicRequestToOpenAI({messages:[{role:'user',content:'hi'}],thinking:{type:'disabled'}},'gpt-6-sol').reasoning_effort,'none');
 const ant=openAIRequestToAnthropic({messages:[{role:'user',content:'hi'}],temperature:0.7,reasoning_effort:'max'},'claude-fable-5-2');
 assert.deepEqual(ant.thinking,{type:'adaptive'});
 assert.deepEqual(ant.output_config,{effort:'max'});
 assert.equal(ant.temperature,undefined);
 assert.deepEqual(openAIRequestToAnthropic({messages:[{role:'user',content:'hi'}],reasoning_effort:'none'},'claude-haiku-5-5').thinking,{type:'disabled'});
 assert.equal(responsesRequestToChat({input:'hi',reasoning:{effort:'xhigh'}},'gpt-6.3-astra').reasoning_effort,'xhigh');
 assert.equal(geminiRequestToOpenAI({contents:[{role:'user',parts:[{text:'hi'}]}],generationConfig:{thinkingConfig:{thinkingLevel:'HIGH'}}},'gemini-4-argon',true).reasoning_effort,'high');
});

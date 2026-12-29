import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {LlmError,resolveRetryPolicy,resolveImageAttachmentAccess} from '@deepseek-ai/dsh-llm';
import {PiAiAdapter} from '@deepseek-ai/dsh-llm-pi-ai';
import {appendPluginRecord} from '@deepseek-ai/dsh-session';
import {createProvider,envApiKeyAuth,InMemoryCredentialStore,defaultProviderAuthContext} from '@earendil-works/pi-ai';
import {openAICompletionsApi} from '@earendil-works/pi-ai/api/openai-completions.lazy';
import {openAIResponsesApi} from '@earendil-works/pi-ai/api/openai-responses.lazy';
import {anthropicMessagesApi} from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import {providerOutputOptions,OUTPUT_POLICY} from './model-output-policy.js';
import {resolveAccountModelReasoning,supportedThinkingLevels} from './model-reasoning.js';
import {ModelRequestTrace} from './model-request-trace.js';
export const NO_RETRY=resolveRetryPolicy({mode:'normal',maxRetries:0},'naumi-account-models-none');
export const ACCOUNT_RETRY_POLICY=resolveRetryPolicy({
 mode:'normal',
 maxRetries:3,
 retryableCodes:[
  'EMPTY_RESPONSE',
  'RATE_LIMIT',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
  'MODEL_RATE_LIMITED',
  'MODEL_UPSTREAM_UNAVAILABLE',
  'MODEL_CONNECTION_UNKNOWN',
  'MODEL_STREAM_INCOMPLETE',
  'ACCOUNT_MODEL_REFRESH_TIMEOUT',
  'ACCOUNT_MODEL_UNAVAILABLE',
  'ACCOUNT_MODEL_PROVISION_FAILED',
 ],
 backoff:{initialDelayMs:1500,maxDelayMs:15000,jitterRatio:0.2},
},'naumi-account-models');
const TRANSIENT_REFRESH_CODES=new Set(['ACCOUNT_MODEL_REFRESH_TIMEOUT','ACCOUNT_MODEL_UNAVAILABLE','ACCOUNT_MODEL_PROVISION_FAILED']);
const MP_SYNC_SIGNAL_FILE='account-models-sync.json';
const MP_SYNC_POLL_MS=15000;
const wait=ms=>new Promise(resolve=>{const t=setTimeout(resolve,ms);t.unref?.();});
const fail=(code,message=code)=>{throw new LlmError(message,code);};
const REFRESH_ERROR_MESSAGES={
 ACCOUNT_MODEL_LOGIN_REQUIRED:'企业账号登录态已失效，请重新登录。',
 ACCOUNT_MODEL_ACCOUNT_DISABLED:'当前企业账号已停用，请联系管理员。',
 ACCOUNT_MODEL_REFRESH_TIMEOUT:'模型凭据刷新超时，请稍后重试。',
 ACCOUNT_MODEL_UNAVAILABLE:'模型配置服务暂不可用，请稍后重试。',
 ACCOUNT_MODEL_PROVISION_FAILED:'模型配置服务暂时繁忙，请稍后重试。',
};
function classifyRefreshError(error){
 if(error instanceof LlmError&&/^ACCOUNT_MODEL_[A-Z_]+$/.test(error.code)){
  const mapped=REFRESH_ERROR_MESSAGES[error.code];
  return mapped&&error.message===error.code?new LlmError(mapped,error.code,{cause:error}):error;
 }
 const msg=String(error?.message??'');
 if(/^ACCOUNT_MODEL_[A-Z_]+$/.test(msg))return new LlmError(REFRESH_ERROR_MESSAGES[msg]??msg,msg,{cause:error});
 if(error?.name==='TimeoutError'||error?.name==='AbortError'||/aborted due to timeout|timed?\s*out/i.test(msg)){
  return new LlmError(REFRESH_ERROR_MESSAGES.ACCOUNT_MODEL_REFRESH_TIMEOUT,'ACCOUNT_MODEL_REFRESH_TIMEOUT',{cause:error});
 }
 return new LlmError(REFRESH_ERROR_MESSAGES.ACCOUNT_MODEL_UNAVAILABLE,'ACCOUNT_MODEL_UNAVAILABLE',{cause:error});
}
export function sanitizeReasoningSelection(routes,selection){
 if(!selection?.reasoningEffort||!Array.isArray(routes))return selection;
 const route=routes.find(r=>r.provider===selection.provider&&r.model?.id===selection.model);
 if(!route)return selection;
 const resolved=resolveAccountModelReasoning(route);
 const supported=supportedThinkingLevels({reasoning:resolved.reasoning,thinkingLevelMap:resolved.thinkingLevelMap});
 if(supported.includes(selection.reasoningEffort))return selection;
 return {provider:selection.provider,model:selection.model};
}
export function accountProfiles(value,_retiredProxy,outputPolicy,retryPolicy=ACCOUNT_RETRY_POLICY){
 return new Map(value.routes.map(r=>{
  const resolvedReasoning=resolveAccountModelReasoning(r);
  const m={...r.model,provider:r.provider,baseUrl:r.baseURL,api:r.api,reasoning:resolvedReasoning.reasoning,...(resolvedReasoning.thinkingLevelMap?{thinkingLevelMap:resolvedReasoning.thinkingLevelMap}:{}),...(resolvedReasoning.compat?{compat:resolvedReasoning.compat}:{}),cost:r.model.cost??{input:0,output:0,cacheRead:0,cacheWrite:0}};
  const api=({'openai-completions':openAICompletionsApi,'openai-responses':openAIResponsesApi,'anthropic-messages':anthropicMessagesApi})[r.api];
  if(!api)fail('ACCOUNT_MODEL_PROTOCOL_INVALID');
  const native=api(),dispatch=model=>r.wireModel?{...model,id:r.wireModel}:model,options=v=>providerOutputOptions(r.api,v,outputPolicy);
  const transport=r.wireModel||outputPolicy?{...native,stream:(model,context,v)=>native.stream(dispatch(model),context,options(v)),streamSimple:(model,context,v)=>native.streamSimple(dispatch(model),context,options(v))}:native;
  const piProvider=createProvider({id:r.provider,name:r.group,baseUrl:r.baseURL,models:[m],auth:{apiKey:envApiKeyAuth('Naumi account credential',[])},api:transport});
  return[r.provider,{provider:r.provider,displayName:r.group,api:r.api,baseURL:r.baseURL,...(resolvedReasoning.preserveReasoningDefault?{preserveReasoningDefault:true}:{}),streamIdleTimeoutMs:300000,maxRequestImageBytes:8*1024*1024,maxRequestImages:15,imageOffloadCountQuantum:5,requestImagePixelBudget:4194304,requestImageMaxBytes:1048576,retryPolicy,piProvider,modelErrors:new Map(),configuredMaxTokens:new Map(outputPolicy===OUTPUT_POLICY&&['openai-completions','openai-responses'].includes(r.api)?[]:[[m.id,m.maxTokens]])}];
 }));
}
export class AccountModels{
 constructor({initial,home,request=fetch,clock=Date.now,onChange=()=>{},retryDelays=[400,1200],refreshTimeoutMs=20000,outageCooldownMs=5*60*1000}){Object.assign(this,{value:initial,home,request,clock,onChange,retryDelays,refreshTimeoutMs,outageCooldownMs});this.flight=null;this.enabled=true;this.lastRefresh=clock();this.lastFailedRefresh=0;this.lastSignalStamp=0;this.recovery=initial?.recovery??null;this.retired=initial?.recovery?.retired??[];this.trace=home&&initial?.mode==='middle-platform-newapi'?new ModelRequestTrace({home,client:this}):null;}
 allowed(v){return !!v&&this.value.routes.some(r=>r.provider===v.provider&&r.model.id===v.model);}
 isMiddlePlatformDirect(){return this.value?.mode==='middle-platform-newapi'&&typeof this.value?.token==='string'&&this.value.token.startsWith('sk-');}
 hasPersistentCredential(){return this.isMiddlePlatformDirect()&&(this.value?.persistent===true||!Number.isSafeInteger(this.value?.graceUntil));}
 resolveSelection(v){
  if(this.allowed(v))return v;
  const retired=this.retired.find(r=>r.provider===v?.provider&&r.model===v?.model);
  if(retired&&this.allowed(retired.replacement))return {...retired.replacement};
  const same=this.value.routes.find(r=>r.model.id===v?.model);
  if(same)return {provider:same.provider,model:same.model.id};
  const fallback=this.recovery?.fallback;
  if(fallback&&this.allowed(fallback))return {...fallback};
  const first=this.value.routes[0];
  return first?{provider:first.provider,model:first.model.id}:v;
 }
 select(agent){
  const v=agent.model.current();
  if(this.allowed(v)){
   const cleaned=sanitizeReasoningSelection(this.value.routes,v);
   if(cleaned!==v)agent.model.select(cleaned);
   return;
  }
  const selected=this.resolveSelection(v);
  if(!selected)return;
  const retired=this.retired.find(r=>r.provider===v?.provider&&r.model===v?.model);
  agent.model.select(selected);
  if(retired&&agent.session?.append){
   const targetRoute=this.value.routes.find(r=>r.provider===selected.provider&&r.model.id===selected.model);
   if(targetRoute)appendPluginRecord(agent.session,'plugin:naumi/model-retirement',{version:1,revision:String(this.value.revision??1),fromName:retired.name,toName:targetRoute.model.name,reason:'retired',historyPreserved:true});
  }
 }
 close(){this.trace?.close();}
 _hasGraceRemaining(now){
  if(this.value?.mode==='middle-platform-newapi'&&this.value?.persistent===true)return true;
  const hardDeadline=this.value?.mode==='middle-platform-newapi'&&Number.isSafeInteger(this.value.graceUntil)
   ?Math.max(this.value.graceUntil,this.value.expiresAt)
   :this.value.expiresAt;
  return hardDeadline>now;
 }
 async _fetchBootstrapOnce(d,{cachedOnly=false}={}){
  const headers={Authorization:'Bearer '+d.token,...(cachedOnly?{'Content-Type':'application/json'}:{})};
  const body=cachedOnly?JSON.stringify({cachedOnly:true,force:false}):undefined;
  const res=await this.request(`http://127.0.0.1:${d.port}/models/bootstrap`,{method:'POST',redirect:'error',headers,...(body!==undefined?{body}:{}),signal:AbortSignal.timeout(this.refreshTimeoutMs)});
  let text=await res.text();
  if(text.length>524288)fail('ACCOUNT_MODEL_RESPONSE_INVALID');
  let v;try{v=JSON.parse(text);}catch{fail('ACCOUNT_MODEL_RESPONSE_INVALID');}
  if(!res.ok||!v.ok)fail(/^ACCOUNT_MODEL_[A-Z_]+$/.test(v.error)?v.error:'ACCOUNT_MODEL_UNAVAILABLE');
  v=v.data;
  const validExpiry=v?.mode==='middle-platform-newapi'&&v?.persistent===true?true:Math.max(v?.graceUntil??0,v?.expiresAt??0)>this.clock();
  if(!v||v.subject!==this.value.subject||v.deviceId!==this.value.deviceId||v.revision<this.value.revision||!validExpiry)fail('ACCOUNT_MODEL_RESPONSE_INVALID');
  return v;
 }
 triggerBackgroundRefresh(){
  const now=this.clock();
  if(!this.isMiddlePlatformDirect()||this.flight)return;
  const softDeadline=Number.isSafeInteger(this.value.nextRefreshAt)?this.value.nextRefreshAt:this.value.expiresAt;
  if(softDeadline>now+5000)return;
  if(this.lastFailedRefresh>0&&now-this.lastFailedRefresh<this.outageCooldownMs)return;
  void this.refresh().catch(()=>{});
 }
 pollSyncSignal(){
  if(!this.home||this.value?.mode!=='middle-platform-newapi'||this.flight)return;
  try{
   const sigFile=path.join(this.home,MP_SYNC_SIGNAL_FILE);
   if(!fs.existsSync(sigFile))return;
   const st=fs.lstatSync(sigFile);
   if(!st.isFile()||st.isSymbolicLink()||st.size>4096)return;
   if(st.mtimeMs<=this.lastSignalStamp)return;
   const sig=JSON.parse(fs.readFileSync(sigFile,'utf8'));
   this.lastSignalStamp=st.mtimeMs;
   if(sig?.version===1){
    void this.refresh({force:true,cachedOnly:true}).catch(()=>{});
   }
  }catch{}
 }
 async refresh({force=false,cachedOnly=false}={}){
  const now=this.clock();
  const isMP=this.value?.mode==='middle-platform-newapi';
  const softDeadline=isMP&&Number.isSafeInteger(this.value.nextRefreshAt)?this.value.nextRefreshAt:this.value.expiresAt;
  if(!force){
   if(isMP&&Number.isSafeInteger(this.value.nextRefreshAt)&&softDeadline>now+5000)return this.value;
   if(isMP&&this._hasGraceRemaining(now)&&this.lastFailedRefresh>0&&now-this.lastFailedRefresh<this.outageCooldownMs)return this.value;
   if(softDeadline>now+5000&&now-this.lastRefresh<60000)return this.value;
  }
  if(this.flight)return this.flight;
  const f=(async()=>{const file=path.join(this.home,'naumi-desktop-bridge.json');if(!fs.existsSync(file)){if(this._hasGraceRemaining(this.clock()))return this.value;fail('ACCOUNT_MODEL_CREDENTIAL_EXPIRED');}
  if(fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>65536)fail('ACCOUNT_MODEL_BRIDGE_INVALID');const d=JSON.parse(fs.readFileSync(file));if(d.version!==1||!Number.isInteger(d.port)||d.port<1||d.port>65535||!/^[a-f0-9]{64}$/.test(d.token))fail('ACCOUNT_MODEL_BRIDGE_INVALID');
  const delays=cachedOnly?[]:(Array.isArray(this.retryDelays)?this.retryDelays:[]);
  let lastError=null;
  for(let attempt=0;attempt<=delays.length;attempt++){
   if(attempt>0)await wait(delays[attempt-1]);
   try{
    const v=await this._fetchBootstrapOnce(d,{cachedOnly});
    const changed=JSON.stringify(this.value.routes)!==JSON.stringify(v.routes)||this.value.token!==v.token;
    this.value=v;this.recovery=v.recovery??this.recovery;this.retired=this.recovery?.retired??[];this.lastRefresh=this.clock();this.lastFailedRefresh=0;
    if(changed)this.onChange();
    return v;
   }catch(raw){
    const err=classifyRefreshError(raw);
    lastError=err;
    if(!TRANSIENT_REFRESH_CODES.has(err.code))throw err;
   }
  }
  // Keep working during middle-platform outages while within grace (or persistent long-lived token);
  // record cooldown so chat turns stay zero-latency while background ticks probe quietly.
  if(this._hasGraceRemaining(this.clock())){this.lastFailedRefresh=this.clock();return this.value;}
  throw lastError;
  })();this.flight=f;try{return await f;}finally{if(this.flight===f)this.flight=null;}}
}
export function createAccountAdapter(ctx,client){
 const directOutput=client.mode==='bundled'||client.value?.mode==='middle-platform-newapi';
 const sendDeviceHeader=client.mode!=='bundled'&&client.value?.mode!=='middle-platform-newapi';
 const adapter=new PiAiAdapter({profiles:()=>accountProfiles(client.value,undefined,directOutput?OUTPUT_POLICY:undefined,ACCOUNT_RETRY_POLICY),resolveApiKey:async provider=>{
  // Hot path decoupling: for middle-platform direct api.tdhcodex.com tokens, NEVER block
  // an active model request on middle-platform network refresh. Use the already-provisioned
  // personal sk-... key immediately and trigger background refresh asynchronously if due.
  if(client.isMiddlePlatformDirect?.()){
   client.triggerBackgroundRefresh?.();
   return client.resolveApiKey?client.resolveApiKey(provider):client.value.token;
  }
  await client.refresh();
  return client.resolveApiKey?client.resolveApiKey(provider):client.value.token;
 },auth:{credentials:new InMemoryCredentialStore(),authContext:defaultProviderAuthContext()},prepareHeaders:(_req,headers)=>{if(sendDeviceHeader)headers.set('X-Naumi-Device',client.value.deviceId);headers.set('X-Naumi-Request-Id',client.trace?.dispatch(_req)??randomUUID());return headers;},resolveAttachments:()=>ctx.get('attachments'),resolveImageAccess:(attachments,ref)=>resolveImageAttachmentAccess(attachments,p=>ctx.get('fs')?.processPathFromHostPath(p),ref)});
 if(!directOutput||!client.trace)return adapter;
 client.trace.correlate=sessionId=>{const agents=ctx.get('agents'),agent=agents?.get?.(sessionId),session=agent?.session;if(!session)return {};const boundary=agents.turnBoundaryOf?.(session);return{sessionSeq:session.seq,turnStartSeq:boundary?.openTurnStartSeq??null,turn:boundary?.lastTurn??null};};
 const stream=adapter.stream.bind(adapter),prepare=adapter.prepareCall.bind(adapter);
 adapter.stream=options=>client.trace.observe(options,()=>stream(options));
 adapter.prepareCall=async(...args)=>{const call=await prepare(...args);return{...call,stream:options=>client.trace.observe(options,()=>call.stream(options))};};
 return adapter;
}
export function installAccountModels(ctx,{config=process.env.NAUMI_ACCOUNT_MODELS_CONFIG,home=process.env.DSH_HOME}={}){
 if(!config)return;if(fs.lstatSync(config).isSymbolicLink()||fs.statSync(config).size>524288)fail('ACCOUNT_MODEL_CONFIG_INVALID');const initial={...JSON.parse(fs.readFileSync(config)),token:process.env.NAUMI_ACCOUNT_MODELS_TOKEN};delete process.env.NAUMI_ACCOUNT_MODELS_CONFIG;delete process.env.NAUMI_ACCOUNT_MODELS_TOKEN;
 return ctx.inject(['llm','agents','agentDefaultModel'],scope=>{
  return installModelClient(scope,new AccountModels({initial,home}),'naumiAccountModels');
 });
}

export function installModelClient(scope,client,serviceName){
 const adapter=createAccountAdapter(scope,client);scope.provide(serviceName,client);let registration;
 const register=()=>{const ids=client.value.routes.map(r=>r.provider);if(registration)registration.replace(ids);else registration=scope.llm.registerAdapter(ids,adapter);};client.onChange=register;register();scope.effect(()=>()=>{client.onChange=()=>{};registration?.();});
 scope.on('agent/created',({agent})=>client.select(agent));scope.on('ready',async()=>{const current=scope.agentDefaultModel.currentSelection();if(!client.allowed(current)){const r=client.value.routes.find(r=>r.model.id===current?.model)??client.value.routes[0];await scope.agentDefaultModel.saveSelection(client.resolveSelection?.(current)??{provider:r.provider,model:r.model.id});}else{const cleaned=sanitizeReasoningSelection(client.value.routes,current);if(cleaned!==current)await scope.agentDefaultModel.saveSelection(cleaned);}for(const a of scope.agents.list())client.select(a);});
 scope.on('llm/stream',async function*(options,next){
  if(client.isMiddlePlatformDirect?.()){
   // Never block or abort user turns because the middle platform is unreachable.
   client.triggerBackgroundRefresh?.();
  }else{
   try{await client.refresh();}catch(error){
    const err=classifyRefreshError(error);
    if(!TRANSIENT_REFRESH_CODES.has(err.code)||!client.allowed(options))throw err;
    // Defer expired-but-transient refresh errors to adapterStream.resolveApiKey()
    // so dsh-llm turns them into a terminal failure chunk that dsh-llm-retry can recover.
   }
  }
  if(!client.allowed(options))fail(client.mode==='bundled'?'BUNDLED_MODEL_ROUTE_DENIED':'ACCOUNT_MODEL_ROUTE_DENIED');
  yield* next();
 });
 scope.effect(()=>()=>client.close?.());
 if(client.mode==='bundled')return;
 const intervalMs=client.value?.mode==='middle-platform-newapi'?15*60*1000:60000;
 const timer=setInterval(()=>client.refresh().catch(()=>{}),intervalMs);timer.unref?.();scope.effect(()=>()=>clearInterval(timer));
 if(client.value?.mode==='middle-platform-newapi'&&client.home){
  const sigTimer=setInterval(()=>client.pollSyncSignal(),MP_SYNC_POLL_MS);sigTimer.unref?.();scope.effect(()=>()=>clearInterval(sigTimer));
 }
}

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {fork} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {ProxyAgent,fetch as proxyFetch} from 'undici';
import policy from './model-proxy-policy.cjs';

export class ModelProxy {
 constructor({config,core,home,test=false,interfaceName}){policy.validate(config,{test});Object.assign(this,{config,core,home,test,interfaceName});this.flight=null;this.child=null;this.agent=null;this.closed=false;this.failure=null;this.health=new Map();}
 matches(route){const match=this.config.routes.find(r=>r.provider===route.provider&&r.model===route.model.id);if(match&&match.origin!==new URL(route.baseURL).origin)throw Error('MODEL_PROXY_ROUTE_DRIFT');return !!match;}
 fetchFor(route){if(!this.matches(route))return undefined;return async(url,init={})=>{
  const u=new URL(url),base=new URL(route.baseURL);if(u.origin!==base.origin||u.username||u.password||!['/chat/completions','/responses','/messages'].some(p=>u.pathname===base.pathname.replace(/\/$/,'')+p)||init.method?.toUpperCase()!=='POST')throw Error('MODEL_PROXY_TARGET_DENIED');
  if(this.closed)throw Error('MODEL_PROXY_CLOSED');init.signal?.throwIfAborted();
  const ready=this.start().then(()=>this.warm(base.origin));let cancel;
  try{await (init.signal?Promise.race([ready,new Promise((_,reject)=>{cancel=()=>reject(init.signal.reason);init.signal.addEventListener('abort',cancel,{once:true});})]):ready);}finally{if(cancel)init.signal.removeEventListener('abort',cancel);}
  init.signal?.throwIfAborted();if(this.failure||this.closed)throw Error(this.failure??'MODEL_PROXY_CLOSED');
  // No retry/hedged POST; a changed node affects only a subsequent connection.
  return proxyFetch(url,{...init,dispatcher:this.agent,redirect:'error'});
 };}
 warm(origin){const previous=this.health.get(origin);if(previous?.readyAt>Date.now()-60000)return Promise.resolve();if(previous?.flight)return previous.flight;
  const state={flight:null,readyAt:0};state.flight=(async()=>{for(let i=0;i<2;i++){try{if(this.closed||this.failure)throw Error('MODEL_PROXY_UNAVAILABLE');const r=await proxyFetch(origin+'/v1/models',{method:'GET',dispatcher:this.agent,redirect:'error',signal:AbortSignal.timeout(10000)});const reader=r.body?.getReader();let bytes=0;if(reader)try{for(;;){const v=await reader.read();if(v.done)break;bytes+=v.value.length;if(bytes>65536){await reader.cancel();throw Error('MODEL_PROXY_HEALTH_SIZE');}}}finally{reader.releaseLock();}if(![200,401,403,404].includes(r.status))throw Error('MODEL_PROXY_UNAVAILABLE');state.readyAt=Date.now();return;}catch{if(i===1||this.closed||this.failure)throw Error('MODEL_PROXY_UNAVAILABLE');}}})().finally(()=>{state.flight=null;});this.health.set(origin,state);return state.flight;
 }
 start(){if(this.closed)return Promise.reject(Error('MODEL_PROXY_CLOSED'));if(this.failure){if(this.child?.exitCode===null)return Promise.reject(Error(this.failure));this.failure=null;this.flight=null;this.agent=null;this.health.clear();}if(this.flight)return this.flight;
  this.flight=new Promise((resolve,reject)=>{
   const password=randomBytes(32).toString('hex'),env={...process.env};delete env.NODE_OPTIONS;delete env.ELECTRON_RUN_AS_NODE;
   const child=fork(fileURLToPath(new URL('./model-proxy-supervisor.cjs',import.meta.url)),[],{execPath:process.execPath,windowsHide:true,detached:true,env,stdio:['ignore','ignore','ignore','ipc']});this.child=child;
   const timer=setTimeout(()=>failed('MODEL_PROXY_START_TIMEOUT'),15000);
   const failed=code=>{clearTimeout(timer);this.failure=code;reject(Error(code));if(child.connected)child.send({action:'stop'});};
   child.once('error',()=>failed('MODEL_PROXY_START_FAILED'));
   child.once('exit',()=>{clearTimeout(timer);if(!this.closed){this.failure='MODEL_PROXY_CORE_EXITED';this.agent?.destroy().catch(()=>{});}reject(Error(this.closed?'MODEL_PROXY_CLOSED':this.failure));});
   child.on('message',m=>{if(m?.type==='failed')failed(m.code);if(m?.type==='ready'){clearTimeout(timer);if(this.closed||this.failure){if(child.connected)child.send({action:'stop'});reject(Error(this.failure??'MODEL_PROXY_CLOSED'));return;}this.agent=new ProxyAgent({uri:'http://127.0.0.1:'+m.port,token:'Basic '+Buffer.from('naumi:'+password).toString('base64'),connections:4,pipelining:1,allowH2:false,requestTls:{rejectUnauthorized:true},connectTimeout:12000});this.ready={pid:m.pid,supervisorPid:child.pid,port:m.port};resolve(this.ready);}});
   child.send({action:'start',core:this.core,home:this.home,config:this.config,password,test:this.test,interfaceName:this.interfaceName});
  });return this.flight;
 }
 async dispose(){if(this.closed)return;this.closed=true;await this.agent?.destroy().catch(()=>{});const child=this.child;if(child&&child.exitCode===null){await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('MODEL_PROXY_STOP_PENDING')),15000);child.once('exit',()=>{clearTimeout(timer);resolve();});if(child.connected)child.send({action:'stop'});});}}
}
export function loadModelProxy({catalog,config=process.env.NAUMI_MODEL_PROXY_CONFIG,home=process.env.DSH_HOME}={}){
 if(!config)return null;const root=path.dirname(path.dirname(config));
 const manifest=JSON.parse(fs.readFileSync(path.join(root,'runtime-manifest.json'))),bytes=fs.readFileSync(config);
 if(fs.lstatSync(config).isSymbolicLink()||!manifest.modelProxy||createHash('sha256').update(bytes).digest('hex')!==manifest.modelProxy.sha256)throw Error('MODEL_PROXY_RESOURCE_INVALID');
 let value=JSON.parse(bytes);const test=process.env.NAUMI_TEST==='1'&&!!process.env.NAUMI_MODEL_PROXY_TEST_FIXTURE;
 if(test)value=JSON.parse(fs.readFileSync(process.env.NAUMI_MODEL_PROXY_TEST_FIXTURE));
 policy.validate(value,{catalog,test});
 return new ModelProxy({config:value,core:path.join(root,'bin/model-proxy/mihomo.exe'),home,test,interfaceName:test?process.env.NAUMI_MODEL_PROXY_TEST_INTERFACE:undefined});
}

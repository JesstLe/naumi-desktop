import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {z} from 'zod';
import {isAgentLoopRequest} from '@deepseek-ai/dsh-llm';
import {appendPluginRecord} from '@deepseek-ai/dsh-session';
import {BUILTIN_HARNESSES,BUILTIN_HARNESS_MAP,probeAllHarnesses,probeHarness} from './harness-catalog.js';
import {HarnessProtocolBridge} from './harness-bridge.js';
import {runExternalHarnessTurn,buildCrossHarnessPrompt} from './harness-runners.js';

const STATE_FILE='naumi-harnesses.json';
const SHARED_CREDENTIAL_KEY='NAUMI_HARNESS_SHARED_API_KEY';
const MAX_BODY_BYTES=131072;
const MAX_CUSTOM_ACP=32;
const MAX_TRACKED_SESSIONS=500;

const protocols=z.enum(['auto','openai-completions','openai-responses','anthropic-messages','gemini']);
const permissionPolicies=z.enum(['follow-session','auto','bypass','plan','supervised']);
const authModes=z.enum(['shared','native']);

const sharedConfigSchema=z.object({
  credentialSource:z.enum(['inherit-naumi','shared-custom']).optional(),
  sharedBaseURL:z.string().trim().max(2048).optional(),
  apiKey:z.string().trim().max(16000).optional(),
  clearApiKey:z.boolean().optional(),
  sharedProtocol:protocols.optional(),
  sharedDefaultModel:z.string().trim().max(256).optional(),
  forceSharedModel:z.boolean().optional(),
  defaultHarness:z.string().trim().min(1).max(80).optional(),
  defaultPermissionMode:permissionPolicies.optional(),
}).strict();

const sessionSelectSchema=z.object({
  sessionId:z.string().trim().min(1).max(200),
  harnessId:z.string().trim().min(1).max(80),
  modelOverride:z.string().trim().max(256).optional(),
  resetRemoteSession:z.boolean().optional(),
}).strict();

const harnessConfigSchema=z.object({
  harnessId:z.string().trim().min(1).max(80),
  authMode:authModes.optional(),
  binaryPath:z.string().trim().max(1024).optional(),
  defaultModel:z.string().trim().max(256).optional(),
  extraArgs:z.array(z.string().max(512)).max(32).optional(),
  enabled:z.boolean().optional(),
}).strict();

const customAcpAddSchema=z.object({
  action:z.literal('add'),
  slug:z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{0,47}$/i),
  name:z.string().trim().min(1).max(80),
  command:z.string().trim().min(1).max(512),
  args:z.array(z.string().max(512)).max(32).optional().default([]),
  description:z.string().trim().max(240).optional().default(''),
  defaultModel:z.string().trim().max(256).optional().default(''),
}).strict();

const customAcpRemoveSchema=z.object({
  action:z.literal('remove'),
  id:z.string().trim().min(1).max(80),
}).strict();

const discoverSchema=z.object({
  baseURL:z.string().trim().max(2048).optional(),
  apiKey:z.string().trim().max(16000).optional(),
  protocol:protocols.optional(),
}).strict();

const testSchema=z.object({
  harnessId:z.string().trim().min(1).max(80).optional().default(''),
}).strict();

function makeError(code,status=400,message=code){
  return Object.assign(new Error(message),{code,status});
}

export function validateSharedBaseURL(raw){
  const v=String(raw??'').trim();
  if(!v)return '';
  let u;
  try{u=new URL(v);}catch{throw makeError('HARNESS_URL_INVALID',400,'API URL 格式无效，请填写 http(s):// 地址');}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash){
    throw makeError('HARNESS_URL_INVALID',400,'API URL 仅支持纯净的 http(s):// 基础地址');
  }
  return u.href.replace(/\/+$/,'');
}

export function maskSecret(key){
  const s=String(key??'').trim();
  if(!s)return '';
  if(s.length<=8)return '****';
  return `${s.slice(0,4)}***${s.slice(-4)}`;
}

function defaultState(){
  return {
    version:1,
    credentialSource:'inherit-naumi',
    sharedBaseURL:'',
    sharedProtocol:'auto',
    sharedDefaultModel:'',
    sharedKeyMask:'',
    sharedKeyRef:SHARED_CREDENTIAL_KEY,
    forceSharedModel:false,
    discoveredModels:[],
    defaultHarness:'naumi',
    defaultPermissionMode:'follow-session',
    harnessOverrides:{},
    customAcpAgents:[],
    sessions:{},
  };
}

/**
 * Extract the latest user turn text, attachment file paths, and prior history from Naumi's canonical messages array.
 */
export function extractTurnFromMessages(messages=[]){
  let lastUserIdx=-1;
  for(let i=messages.length-1;i>=0;i--){
    const m=messages[i];
    if(m?.role==='user'&&m?.source?.kind!=='runtime-context'&&m?.source?.kind!=='model-selection'){
      lastUserIdx=i;
      break;
    }
  }
  if(lastUserIdx<0){
    for(let i=messages.length-1;i>=0;i--){
      if(messages[i]?.role==='user'){lastUserIdx=i;break;}
    }
  }
  if(lastUserIdx<0)return {latestText:'',attachments:[],priorMessages:[]};

  const latestMsg=messages[lastUserIdx];
  const texts=[];
  const attachments=[];
  for(const block of latestMsg.content??[]){
    if(block?.type==='text'&&typeof block.text==='string'){
      texts.push(block.text);
    }else if(block?.type==='file'&&block.attachment?.name){
      attachments.push(block.attachment.name);
    }else if(block?.type==='image'&&block.attachment?.name){
      attachments.push(block.attachment.name);
    }
  }
  const prior=messages
    .slice(0,lastUserIdx)
    .filter(m=>m&&(m.role==='user'||m.role==='assistant')&&m.source?.kind!=='runtime-context'&&m.source?.kind!=='model-selection');

  return {
    latestText:texts.join('\n').trim(),
    attachments,
    priorMessages:prior,
  };
}

/**
 * Multi-Harness Control Plane Service:
 * - Stores ONE global shared Key + Base URL (or transparently inherits active Naumi credentials)
 * - Runs a local loopback multi-protocol bridge so every CLI shares that single Key + URL
 * - Manages per-session harness selection, native CLI session resume, and cross-harness context carry-over
 */
export class MultiHarnessService{
  constructor(ctx,{home=process.env.DSH_HOME||path.join(os.homedir(),'.naumi'),fetchImpl=fetch,runTurnImpl=runExternalHarnessTurn,probeImpl=probeAllHarnesses,probeOneImpl=probeHarness}={}){
    this.ctx=ctx;
    this.home=home;
    this.fetchImpl=fetchImpl;
    this.runTurnImpl=runTurnImpl;
    this.probeImpl=probeImpl;
    this.probeOneImpl=probeOneImpl;
    this.statePath=path.join(home,STATE_FILE);
    this.runtimeRoot=path.join(home,'naumi-harnesses-runtime');
    this.state=this._loadState();
    this.probeCache=new Map();
    this.probeAt=0;
    this.probeFlight=null;
    this.fallbackSecret=''; // Only used in unit tests when ctx.credentials is absent
    this.bridge=new HarnessProtocolBridge({
      resolveUpstream:()=>this.resolveActiveUpstream(),
      fetchImpl:this.fetchImpl,
    });
  }

  _loadState(){
    try{
      if(!fs.existsSync(this.statePath))return defaultState();
      const raw=JSON.parse(fs.readFileSync(this.statePath,'utf8'));
      const base=defaultState();
      return {
        ...base,
        ...raw,
        harnessOverrides:raw?.harnessOverrides&&typeof raw.harnessOverrides==='object'?raw.harnessOverrides:{},
        customAcpAgents:Array.isArray(raw?.customAcpAgents)?raw.customAcpAgents:[],
        sessions:raw?.sessions&&typeof raw.sessions==='object'?raw.sessions:{},
        discoveredModels:Array.isArray(raw?.discoveredModels)?raw.discoveredModels:[],
      };
    }catch{
      return defaultState();
    }
  }

  async _saveState(){
    // Prune oldest session bindings beyond MAX_TRACKED_SESSIONS
    const entries=Object.entries(this.state.sessions);
    if(entries.length>MAX_TRACKED_SESSIONS){
      entries.sort((a,b)=>(b[1]?.updatedAt??0)-(a[1]?.updatedAt??0));
      this.state.sessions=Object.fromEntries(entries.slice(0,MAX_TRACKED_SESSIONS));
    }
    await fsp.mkdir(path.dirname(this.statePath),{recursive:true});
    const tmp=this.statePath+'.tmp.'+process.pid+'.'+Date.now();
    await fsp.writeFile(tmp,JSON.stringify(this.state,null,2),'utf8');
    await fsp.rename(tmp,this.statePath);
  }

  allDefinitions(){
    const customs=(this.state.customAcpAgents??[]).map(a=>({
      id:a.id,
      name:a.name,
      shortName:a.name.slice(0,14),
      category:'custom-acp',
      protocol:'acp',
      commands:[a.command],
      acpArgs:Array.isArray(a.args)?a.args:[],
      versionArgs:['--version'],
      description:a.description||`自定义 ACP 引擎（${a.command}）`,
      supportsSharedAuth:true,
      supportsNativeAuth:true,
      supportsResume:true,
      supportsWorktree:true,
      accent:'#475569',
      custom:true,
      command:a.command,
      args:Array.isArray(a.args)?a.args:[],
    }));
    return [...BUILTIN_HARNESSES,...customs];
  }

  findDefinition(harnessId){
    return BUILTIN_HARNESS_MAP.get(harnessId)??this.allDefinitions().find(d=>d.id===harnessId)??null;
  }

  async ensureProbed({force=false}={}){
    const now=Date.now();
    if(!force&&this.probeCache.size>0&&now-this.probeAt<60000)return this.probeCache;
    if(this.probeFlight)return this.probeFlight;
    this.probeFlight=(async()=>{
      const map=await this.probeImpl(this.allDefinitions(),{overrides:this.state.harnessOverrides});
      this.probeCache=map;
      this.probeAt=Date.now();
      return map;
    })().finally(()=>{this.probeFlight=null;});
    return this.probeFlight;
  }

  async _readCustomSharedKey(){
    const creds=this.ctx?.get?.('credentials')??this.ctx?.credentials;
    if(creds?.resolve){
      try{
        const resolved=await creds.resolve(this.state.sharedKeyRef||SHARED_CREDENTIAL_KEY);
        if(resolved?.value)return resolved.value;
      }catch{}
    }
    return this.fallbackSecret||'';
  }

  async _writeCustomSharedKey(value){
    const creds=this.ctx?.get?.('credentials')??this.ctx?.credentials;
    if(creds?.set){
      await creds.set(this.state.sharedKeyRef||SHARED_CREDENTIAL_KEY,value);
    }else{
      this.fallbackSecret=value;
    }
    this.state.sharedKeyMask=maskSecret(value);
  }

  async _clearCustomSharedKey(){
    const creds=this.ctx?.get?.('credentials')??this.ctx?.credentials;
    if(creds?.unset){
      await creds.unset(this.state.sharedKeyRef||SHARED_CREDENTIAL_KEY).catch(()=>{});
    }
    this.fallbackSecret='';
    this.state.sharedKeyMask='';
  }

  /**
   * Resolve Naumi's currently active built-in credential (middle-platform AccountModels, BundledModels, or user llm-pi-ai).
   * Managed account keys/URLs stay strictly server-side inside the bridge and are NEVER leaked to the UI.
   */
  async _resolveInheritedNaumiCredential(sessionId=''){
    const account=this.ctx?.get?.('naumiBundledModels')??this.ctx?.get?.('naumiAccountModels');
    const agent=sessionId?this.ctx?.get?.('agents')?.get?.(sessionId):null;
    const selection=agent?.model?.current?.()??this.ctx?.get?.('agentDefaultModel')?.currentSelection?.()??null;

    if(account?.value?.routes?.length){
      const routes=account.value.routes;
      const route=(selection&&routes.find(r=>r.provider===selection.provider&&r.model.id===selection.model))
        ??(selection&&routes.find(r=>r.model.id===selection.model))
        ??routes[0];
      if(route){
        if(account.isMiddlePlatformDirect?.()){
          account.triggerBackgroundRefresh?.();
        }else if(account.refresh){
          await account.refresh().catch(()=>{});
        }
        const apiKey=account.resolveApiKey
          ?await account.resolveApiKey(route.provider)
          :account.value.token;
        if(apiKey&&route.baseURL){
          return {
            source:'inherit-naumi',
            managed:true,
            baseURL:route.baseURL,
            apiKey,
            protocol:route.api||'auto',
            defaultModel:route.wireModel||route.model.id,
            displayModelName:route.model.name||route.model.id,
            models:routes.map(r=>r.wireModel||r.model.id),
          };
        }
      }
    }

    // Fallback: user-configured llm-pi-ai custom provider in Naumi Settings
    const settings=this.ctx?.get?.('settings')??this.ctx?.settings;
    const creds=this.ctx?.get?.('credentials')??this.ctx?.credentials;
    if(settings?.describe&&creds?.resolve){
      try{
        const ns=settings.describe({redactSecrets:true}).find(n=>n.ns==='llm-pi-ai');
        const providers=ns?.value?.providers??{};
        const entries=Object.entries(providers);
        const matched=(selection&&providers[selection.provider])?[selection.provider,providers[selection.provider]]:entries.find(([,p])=>p?.baseURL&&p?.apiKeyEnv);
        if(matched){
          const [,prov]=matched;
          const resolved=prov.apiKeyEnv?await creds.resolve(prov.apiKeyEnv):null;
          if(resolved?.value&&prov.baseURL){
            const modelId=(selection&&selection.provider===matched[0]&&selection.model)
              ||prov.models?.[0]?.id
              ||'';
            return {
              source:'inherit-naumi',
              managed:false,
              baseURL:prov.baseURL,
              apiKey:resolved.value,
              protocol:prov.api||'auto',
              defaultModel:modelId,
              displayModelName:prov.displayName||matched[0],
              models:(prov.models??[]).map(m=>m.id),
            };
          }
        }
      }catch{}
    }
    return null;
  }

  /**
   * Resolve the single active shared upstream `{ baseURL, apiKey, protocol, defaultModel, forceModel, models }`.
   */
  async resolveActiveUpstream(sessionId=''){
    if(this.state.credentialSource==='shared-custom'){
      const apiKey=await this._readCustomSharedKey();
      if(this.state.sharedBaseURL&&apiKey){
        return {
          source:'shared-custom',
          managed:false,
          baseURL:this.state.sharedBaseURL,
          apiKey,
          protocol:this.state.sharedProtocol||'auto',
          defaultModel:this.state.sharedDefaultModel||'',
          forceModel:Boolean(this.state.forceSharedModel),
          models:this.state.discoveredModels??[],
        };
      }
    }
    const inherited=await this._resolveInheritedNaumiCredential(sessionId);
    if(inherited){
      return {
        ...inherited,
        defaultModel:this.state.sharedDefaultModel||inherited.defaultModel,
        forceModel:Boolean(this.state.forceSharedModel),
      };
    }
    // If inherit-naumi was selected but unavailable, still fall back to shared-custom if user configured one
    const customKey=await this._readCustomSharedKey();
    if(this.state.sharedBaseURL&&customKey){
      return {
        source:'shared-custom',
        managed:false,
        baseURL:this.state.sharedBaseURL,
        apiKey:customKey,
        protocol:this.state.sharedProtocol||'auto',
        defaultModel:this.state.sharedDefaultModel||'',
        forceModel:Boolean(this.state.forceSharedModel),
        models:this.state.discoveredModels??[],
      };
    }
    return null;
  }

  resolveSessionHarness(sessionId){
    const rec=sessionId?this.state.sessions?.[sessionId]:null;
    const chosen=rec?.harnessId||this.state.defaultHarness||'naumi';
    return this.findDefinition(chosen)?chosen:'naumi';
  }

  resolveSessionModelOverride(sessionId,harnessId){
    const rec=sessionId?this.state.sessions?.[sessionId]:null;
    if(rec?.modelOverride)return rec.modelOverride;
    const ov=this.state.harnessOverrides?.[harnessId];
    if(ov?.defaultModel)return ov.defaultModel;
    return this.state.sharedDefaultModel||'';
  }

  resolvePermissionMode(sessionId){
    if(this.state.defaultPermissionMode&&this.state.defaultPermissionMode!=='follow-session'){
      return this.state.defaultPermissionMode;
    }
    const agent=sessionId?this.ctx?.get?.('agents')?.get?.(sessionId):null;
    try{
      const presets=this.ctx?.get?.('permissionPresets');
      const cur=presets?.current?.(agent?.session)??presets?.active?.(agent?.session);
      if(cur==='danger-full-access'||cur==='bypass')return 'bypass';
      if(cur==='plan'||cur==='read-only')return 'plan';
    }catch{}
    return 'auto';
  }

  async getSnapshot({sessionId='',forceProbe=false}={}){
    const probes=await this.ensureProbed({force:forceProbe});
    const customKeyPresent=Boolean(await this._readCustomSharedKey());
    const inherited=await this._resolveInheritedNaumiCredential(sessionId);
    const activeUpstream=await this.resolveActiveUpstream(sessionId);

    const harnesses=this.allDefinitions().map(def=>{
      const probe=probes.get(def.id)??{installed:def.id==='naumi',version:def.id==='naumi'?'built-in':'',resolvedPath:''};
      const ov=this.state.harnessOverrides?.[def.id]??{};
      const authMode=def.id==='naumi'
        ?'shared'
        :(ov.authMode==='native'&&def.supportsNativeAuth?'native':'shared');
      return {
        ...def,
        installed:Boolean(probe.installed),
        version:probe.version||'',
        resolvedPath:probe.resolvedPath||'',
        authMode,
        binaryPath:ov.binaryPath||'',
        defaultModel:ov.defaultModel||'',
        extraArgs:Array.isArray(ov.extraArgs)?ov.extraArgs:[],
        enabled:ov.enabled!==false,
      };
    });

    const sessionRecord=sessionId?(this.state.sessions?.[sessionId]??null):null;
    const activeHarnessId=this.resolveSessionHarness(sessionId);
    const isManagedInherit=Boolean(inherited?.managed);

    return {
      ok:true,
      defaultHarness:this.state.defaultHarness||'naumi',
      defaultPermissionMode:this.state.defaultPermissionMode||'follow-session',
      shared:{
        credentialSource:this.state.credentialSource||'inherit-naumi',
        // Never leak managed account URL/key! Only echo user's own shared-custom baseURL & masked preview.
        sharedBaseURL:this.state.sharedBaseURL||'',
        sharedProtocol:this.state.sharedProtocol||'auto',
        sharedDefaultModel:this.state.sharedDefaultModel||'',
        forceSharedModel:Boolean(this.state.forceSharedModel),
        hasCustomKey:customKeyPresent,
        customKeyMask:customKeyPresent?(this.state.sharedKeyMask||'****'):'',
        discoveredModels:this.state.discoveredModels??[],
        inheritedAvailable:Boolean(inherited),
        inheritedManaged:isManagedInherit,
        inheritedSummary:inherited
          ?(isManagedInherit?`已自动共享企业中台当前模型凭据（${inherited.displayModelName}）`:`已自动共享当前模型连接（${inherited.displayModelName}）`)
          :'当前未检测到可自动复用的 Naumi 凭据',
        effectiveReady:Boolean(activeUpstream),
        effectiveSource:activeUpstream?.source||'none',
        bridgePort:this.bridge.port||0,
      },
      session:sessionId?{
        sessionId,
        harnessId:activeHarnessId,
        modelOverride:sessionRecord?.modelOverride||'',
        remoteSessionId:sessionRecord?.remoteSessions?.[activeHarnessId]||'',
      }:null,
      harnesses,
      customAcpAgents:this.state.customAcpAgents??[],
    };
  }

  async updateSharedConfig(raw){
    const parsed=sharedConfigSchema.parse(raw);
    if(parsed.sharedBaseURL!==undefined){
      this.state.sharedBaseURL=validateSharedBaseURL(parsed.sharedBaseURL);
    }
    if(parsed.sharedProtocol!==undefined)this.state.sharedProtocol=parsed.sharedProtocol;
    if(parsed.sharedDefaultModel!==undefined)this.state.sharedDefaultModel=parsed.sharedDefaultModel;
    if(parsed.forceSharedModel!==undefined)this.state.forceSharedModel=parsed.forceSharedModel;
    if(parsed.defaultPermissionMode!==undefined)this.state.defaultPermissionMode=parsed.defaultPermissionMode;
    if(parsed.defaultHarness!==undefined){
      if(!this.findDefinition(parsed.defaultHarness))throw makeError('HARNESS_UNKNOWN',404,'未知的 Harness 引擎');
      this.state.defaultHarness=parsed.defaultHarness;
    }
    if(parsed.clearApiKey){
      await this._clearCustomSharedKey();
    }else if(parsed.apiKey){
      if(/[\r\n\u0000-\u001f\u007f]/.test(parsed.apiKey))throw makeError('HARNESS_KEY_INVALID',400,'API Key 包含非法控制字符');
      await this._writeCustomSharedKey(parsed.apiKey);
    }
    if(parsed.credentialSource!==undefined){
      this.state.credentialSource=parsed.credentialSource;
    }else if(parsed.apiKey||parsed.sharedBaseURL){
      // Setting custom key/URL activates shared-custom automatically so it takes effect right away
      const hasKey=Boolean(await this._readCustomSharedKey());
      if(this.state.sharedBaseURL&&hasKey)this.state.credentialSource='shared-custom';
    }
    // Reset bridge protocol probe cache when upstream URL/protocol changes
    this.bridge.capabilities.clear();
    await this._saveState();
    return this.getSnapshot();
  }

  async updateSessionHarness(raw){
    const parsed=sessionSelectSchema.parse(raw);
    if(!this.findDefinition(parsed.harnessId))throw makeError('HARNESS_UNKNOWN',404,'未知的 Harness 引擎');
    const prev=this.state.sessions[parsed.sessionId]??{harnessId:'naumi',modelOverride:'',remoteSessions:{}};
    const remoteSessions={...(prev.remoteSessions??{})};
    if(parsed.resetRemoteSession)delete remoteSessions[parsed.harnessId];
    this.state.sessions[parsed.sessionId]={
      harnessId:parsed.harnessId,
      modelOverride:parsed.modelOverride!==undefined?parsed.modelOverride:(prev.modelOverride||''),
      remoteSessions,
      updatedAt:Date.now(),
    };
    await this._saveState();
    return this.getSnapshot({sessionId:parsed.sessionId});
  }

  async updateHarnessConfig(raw){
    const parsed=harnessConfigSchema.parse(raw);
    if(!this.findDefinition(parsed.harnessId))throw makeError('HARNESS_UNKNOWN',404,'未知的 Harness 引擎');
    const prev=this.state.harnessOverrides[parsed.harnessId]??{};
    this.state.harnessOverrides[parsed.harnessId]={
      ...prev,
      ...(parsed.authMode!==undefined?{authMode:parsed.authMode}:{}),
      ...(parsed.binaryPath!==undefined?{binaryPath:parsed.binaryPath}:{}),
      ...(parsed.defaultModel!==undefined?{defaultModel:parsed.defaultModel}:{}),
      ...(parsed.extraArgs!==undefined?{extraArgs:parsed.extraArgs}:{}),
      ...(parsed.enabled!==undefined?{enabled:parsed.enabled}:{}),
    };
    await this._saveState();
    if(parsed.binaryPath!==undefined){
      const def=this.findDefinition(parsed.harnessId);
      const probed=await this.probeOneImpl(def,{binaryOverride:parsed.binaryPath});
      this.probeCache.set(def.id,probed);
    }
    return this.getSnapshot();
  }

  async manageCustomAcp(raw){
    if(raw?.action==='remove'){
      const parsed=customAcpRemoveSchema.parse(raw);
      this.state.customAcpAgents=(this.state.customAcpAgents??[]).filter(a=>a.id!==parsed.id);
      if(this.state.defaultHarness===parsed.id)this.state.defaultHarness='naumi';
      delete this.state.harnessOverrides[parsed.id];
      this.probeCache.delete(parsed.id);
      await this._saveState();
      return this.getSnapshot();
    }
    const parsed=customAcpAddSchema.parse(raw);
    if((this.state.customAcpAgents??[]).length>=MAX_CUSTOM_ACP){
      throw makeError('HARNESS_ACP_LIMIT',400,`最多添加 ${MAX_CUSTOM_ACP} 个自定义 ACP 引擎`);
    }
    const id=`acp:${parsed.slug.toLowerCase()}`;
    const next={
      id,
      name:parsed.name,
      command:parsed.command,
      args:parsed.args,
      description:parsed.description,
      defaultModel:parsed.defaultModel,
    };
    const list=(this.state.customAcpAgents??[]).filter(a=>a.id!==id);
    list.push(next);
    this.state.customAcpAgents=list;
    if(parsed.defaultModel){
      this.state.harnessOverrides[id]={...(this.state.harnessOverrides[id]??{}),defaultModel:parsed.defaultModel};
    }
    await this._saveState();
    await this.ensureProbed({force:true});
    return this.getSnapshot();
  }

  async discoverSharedModels(raw,{signal}={}){
    const parsed=discoverSchema.parse(raw??{});
    const baseURL=validateSharedBaseURL(parsed.baseURL||this.state.sharedBaseURL);
    const apiKey=parsed.apiKey||(await this._readCustomSharedKey());
    if(!baseURL)throw makeError('HARNESS_URL_REQUIRED',400,'请先填写全局 API URL');
    if(!apiKey)throw makeError('HARNESS_KEY_REQUIRED',400,'请先填写全局 API Key');
    const cleanBase=baseURL.replace(/\/+$/,'');
    const candidates=/\/v1$/i.test(cleanBase)
      ?[cleanBase+'/models']
      :[cleanBase+'/v1/models',cleanBase+'/models'];
    const headers={
      accept:'application/json',
      authorization:'Bearer '+apiKey,
      'x-api-key':apiKey,
      'anthropic-version':'2023-06-01',
    };
    const timeout=AbortSignal.timeout(12000);
    const combined=signal?AbortSignal.any([timeout,signal]):timeout;
    let lastStatus=0;
    for(const url of candidates){
      const res=await this.fetchImpl(url,{method:'GET',headers,redirect:'manual',signal:combined});
      lastStatus=res.status;
      if(!res.ok){
        await res.body?.cancel();
        if(res.status===401||res.status===403)throw makeError('HARNESS_DISCOVERY_AUTH',502,'API Key 鉴权失败（401/403）');
        continue;
      }
      const data=await res.json();
      const rows=Array.isArray(data?.data)?data.data:(Array.isArray(data?.models)?data.models:[]);
      const ids=[...new Set(rows.map(r=>typeof r==='string'?r:String(r?.id||r?.name||'')).filter(Boolean))].slice(0,200);
      this.state.discoveredModels=ids;
      if(!this.state.sharedDefaultModel&&ids.length)this.state.sharedDefaultModel=ids[0];
      await this._saveState();
      return {ok:true,models:ids};
    }
    throw makeError('HARNESS_DISCOVERY_FAILED',502,lastStatus?`接口返回 HTTP ${lastStatus}，可手动填写模型 ID`:'拉取模型列表失败，可手动填写模型 ID');
  }

  async testHarness(raw){
    const parsed=testSchema.parse(raw??{});
    const bridgeInfo=await this.bridge.ensureStarted();
    const upstream=await this.resolveActiveUpstream();
    let probe=null;
    if(parsed.harnessId&&parsed.harnessId!=='naumi'){
      const def=this.findDefinition(parsed.harnessId);
      if(!def)throw makeError('HARNESS_UNKNOWN',404,'未知的 Harness 引擎');
      probe=await this.probeOneImpl(def,{binaryOverride:this.state.harnessOverrides?.[def.id]?.binaryPath||''});
      this.probeCache.set(def.id,probe);
    }
    let upstreamReachable=false;
    let upstreamStatus=0;
    let upstreamMessage='';
    if(upstream){
      try{
        const r=await this.fetchImpl(`${bridgeInfo.baseUrl}/v1/models`,{
          method:'GET',
          headers:{Authorization:'Bearer '+bridgeInfo.token},
          signal:AbortSignal.timeout(8000),
        });
        upstreamStatus=r.status;
        upstreamReachable=r.ok;
        await r.body?.cancel();
      }catch(err){
        upstreamMessage=String(err?.message||err);
      }
    }
    return {
      ok:true,
      bridgeReady:Boolean(bridgeInfo.port),
      bridgePort:bridgeInfo.port,
      credentialReady:Boolean(upstream),
      credentialSource:upstream?.source||'none',
      upstreamReachable,
      upstreamStatus,
      upstreamMessage,
      probe,
    };
  }

  /**
   * Execute an external harness turn and adapt its normalized events into native Naumi `dsh-llm`
   * stream chunks so Naumi's native conversation UI, checkpoints, diff review, Side Chat, stop button,
   * and desktop alerts all work identically across every harness!
   */
  async *executeStreamForSession(options){
    const sessionId=options.sessionId;
    const harnessId=this.resolveSessionHarness(sessionId);
    const def=this.findDefinition(harnessId);
    if(!def||def.id==='naumi')return;

    const agent=this.ctx?.get?.('agents')?.get?.(sessionId);
    const cwd=agent?.session?.header?.cwd||process.cwd();
    const override=this.state.harnessOverrides?.[harnessId]??{};
    const authMode=override.authMode==='native'&&def.supportsNativeAuth?'native':'shared';
    const permissionMode=this.resolvePermissionMode(sessionId);

    const sessionRec=this.state.sessions[sessionId]??{harnessId,modelOverride:'',remoteSessions:{}};
    const existingRemoteId=sessionRec.remoteSessions?.[harnessId]||'';

    const {latestText,attachments,priorMessages}=extractTurnFromMessages(options.messages??[]);
    if(!latestText){
      yield {type:'finish',reason:{kind:'error',failure:{code:'HARNESS_EMPTY_PROMPT',message:'未检测到有效的用户输入内容'}}};
      return;
    }

    // Cross-harness mid-thread continuity: if this harness hasn't seen this thread yet and there is prior history,
    // pass a clean bounded context block so switching from Naumi/Claude/Codex/Pi/OMP mid-thread is seamless!
    const effectivePrompt=existingRemoteId
      ?latestText
      :buildCrossHarnessPrompt(latestText,priorMessages,attachments);

    let bridgeInfo=null;
    let upstream=null;
    if(authMode==='shared'){
      upstream=await this.resolveActiveUpstream(sessionId);
      if(!upstream){
        yield {
          type:'finish',
          reason:{
            kind:'error',
            failure:{
              code:'HARNESS_CREDENTIAL_MISSING',
              message:`当前未配置全局共享 API Key 与 URL，无法启动 ${def.name}。请点击输入框左侧引擎按钮 →「配置共享 Key & URL」一次配置即可全引擎通用。`,
            },
          },
        };
        return;
      }
      bridgeInfo=await this.bridge.ensureStarted();
    }

    const explicitModel=this.resolveSessionModelOverride(sessionId,harnessId);
    const fallbackOptModel=options.model&&options.model!=='configure-model'?options.model:'';
    const effectiveModel=explicitModel||upstream?.defaultModel||fallbackOptModel||'';
    const startedAt=Date.now();

    let reasoningIndex=-1;
    let textIndex=-1;
    let nextIndex=0;
    let reasoningOpen=false;
    let textOpen=false;
    let reasoningText='';
    let bodyText='';
    let hasVisibleOutput=false;
    let toolCount=0;
    let latestRemoteId=existingRemoteId;

    const openReasoning=function*(){
      if(!reasoningOpen){
        reasoningIndex=nextIndex++;
        reasoningOpen=true;
        yield {type:'block-start',index:reasoningIndex,blockType:'reasoning'};
      }
    };
    const closeReasoning=function*(){
      if(reasoningOpen){
        reasoningOpen=false;
        yield {type:'block-end',index:reasoningIndex,block:{type:'reasoning',text:reasoningText}};
      }
    };
    const openText=function*(){
      if(!textOpen){
        if(reasoningOpen)yield* closeReasoning();
        textIndex=nextIndex++;
        textOpen=true;
        yield {type:'block-start',index:textIndex,blockType:'text'};
      }
    };
    const closeText=function*(){
      if(textOpen){
        textOpen=false;
        yield {type:'block-end',index:textIndex,block:{type:'text',text:bodyText}};
      }
    };

    try{
      // Emit subtle engine header inside collapsible reasoning block so user knows which harness ran
      yield* openReasoning();
      const authTag=authMode==='shared'?'共享 Key':'CLI 原生登录';
      const headerLine=`[${def.name}${effectiveModel?` · ${effectiveModel}`:''} · ${authTag}]\n`;
      reasoningText+=headerLine;
      yield {
        type:'reasoning-delta',
        index:reasoningIndex,
        text:headerLine,
      };

      const stream=this.runTurnImpl({
        def,
        cwd,
        prompt:effectivePrompt,
        model:effectiveModel,
        reasoningEffort:options.reasoningEffort,
        sessionId,
        remoteSessionId:existingRemoteId,
        permissionMode,
        authMode,
        bridgeInfo,
        upstream,
        runtimeRoot:this.runtimeRoot,
        binaryOverride:override.binaryPath||'',
        extraArgs:Array.isArray(override.extraArgs)?override.extraArgs:[],
        signal:options.signal,
      });

      for await(const ev of stream){
        if(options.signal?.aborted)break;
        if(ev.type==='session'&&ev.remoteSessionId){
          latestRemoteId=ev.remoteSessionId;
          continue;
        }
        if(ev.type==='reasoning'&&ev.text){
          if(!textOpen){
            yield* openReasoning();
            reasoningText+=ev.text;
            yield {type:'reasoning-delta',index:reasoningIndex,text:ev.text};
          }
          continue;
        }
        if(ev.type==='tool'){
          toolCount++;
          const line=`▸ ${ev.name||'tool'}${ev.summary?`: ${ev.summary}`:''}${ev.status?` (${ev.status})`:''}\n`;
          if(!textOpen){
            yield* openReasoning();
            reasoningText+=line;
            yield {type:'reasoning-delta',index:reasoningIndex,text:line};
          }
          continue;
        }
        if(ev.type==='text'&&ev.text){
          hasVisibleOutput=true;
          yield* openText();
          bodyText+=ev.text;
          yield {type:'text-delta',index:textIndex,text:ev.text};
          continue;
        }
        if(ev.type==='usage'&&ev.usage){
          yield {
            type:'usage',
            usage:{
              inputTokens:Number(ev.usage.inputTokens??0),
              outputTokens:Number(ev.usage.outputTokens??0),
            },
          };
        }
      }

      if(options.signal?.aborted){
        yield {type:'finish',reason:{kind:'aborted',failure:{code:'ABORTED',message:`已停止 ${def.name} 执行`}}};
        return;
      }

      if(!hasVisibleOutput){
        yield* openText();
        const fallbackMsg=`（${def.name} 已完成执行，无额外文本回复）`;
        bodyText+=fallbackMsg;
        yield {type:'text-delta',index:textIndex,text:fallbackMsg};
      }
      yield* closeReasoning();
      yield* closeText();

      // Persist remote CLI session ID for seamless native resume on the next turn
      if(latestRemoteId&&latestRemoteId!==existingRemoteId){
        const cur=this.state.sessions[sessionId]??{harnessId,modelOverride:'',remoteSessions:{}};
        this.state.sessions[sessionId]={
          ...cur,
          harnessId,
          remoteSessions:{...(cur.remoteSessions??{}),[harnessId]:latestRemoteId},
          updatedAt:Date.now(),
        };
        await this._saveState().catch(()=>{});
      }

      if(agent?.session?.append){
        try{
          appendPluginRecord(agent.session,'plugin:naumi/harness-turn',{
            version:1,
            harnessId,
            harnessName:def.name,
            model:effectiveModel,
            authMode,
            durationMs:Date.now()-startedAt,
            toolCount,
            remoteSessionId:latestRemoteId||undefined,
          });
        }catch{}
      }

      yield {type:'finish',reason:{kind:'stop'}};
    }catch(err){
      if(options.signal?.aborted){
        yield {type:'finish',reason:{kind:'aborted',failure:{code:'ABORTED',message:`已停止 ${def.name} 执行`}}};
        return;
      }
      yield {
        type:'finish',
        reason:{
          kind:'error',
          failure:{
            code:'HARNESS_EXECUTION_FAILED',
            message:`${def.name} 执行失败：${err?.message||String(err)}`,
          },
        },
      };
    }
  }

  async close(){
    await this.bridge.close();
  }
}

async function readJsonBody(req){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??'')){
    throw makeError('HARNESS_JSON_REQUIRED',415,'请求体必须为 application/json');
  }
  let bytes=0,text='';
  for await(const chunk of req){
    bytes+=chunk.length;
    if(bytes>MAX_BODY_BYTES)throw makeError('HARNESS_BODY_TOO_LARGE',413,'请求体过大');
    text+=chunk;
  }
  try{return text?JSON.parse(text):{};}catch{throw makeError('HARNESS_INVALID_JSON',400,'JSON 格式无效');}
}

/**
 * Install Multi-Harness Control Plane into Naumi Host:
 * - Intercepts `llm/stream` BEFORE built-in route checks (`prepend: true`) ONLY for active agent turns
 *   whose session has switched to a non-`naumi` harness (`claude`, `codex`, `pi`, `omp`, `opencode`, `cursor`, `gemini`, `copilot`, `kiro`, `fx`, `muse`, `antigravity`, `acp:*`).
 * - Exposes owner-only, CSRF-protected `/naumi/harnesses*` endpoints.
 */
export function installHarnesses(ctx,{home=process.env.DSH_HOME,serviceOptions={}}={}){
  return ctx.inject(['webServer','connection','llm'],scope=>{
    const service=new MultiHarnessService(scope,{...(home?{home}:{}),...serviceOptions});
    scope.provide('naumiHarnesses',service);
    scope.effect(()=>()=>{void service.close();});

    // Native turn stream hook — 100% transparent when harness === 'naumi' or non-agent-loop helper call!
    scope.on('llm/stream',async function*(options,next){
      if(!isAgentLoopRequest(options)||!options?.sessionId){
        yield* next();
        return;
      }
      const harnessId=service.resolveSessionHarness(options.sessionId);
      if(!harnessId||harnessId==='naumi'){
        yield* next();
        return;
      }
      yield* service.executeStreamForSession(options);
    },{prepend:true});

    const admitOwner=(req,res)=>{
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Content-Type','application/json; charset=utf-8');
      const admission=scope.connection.admit(req);
      if('rejection' in admission){
        res.writeHead(admission.rejection).end(JSON.stringify({error:'AUTH_REQUIRED'}));
        return false;
      }
      if(admission.peer.principal.kind!=='owner'){
        res.writeHead(403).end(JSON.stringify({error:'OWNER_REQUIRED'}));
        return false;
      }
      return true;
    };

    const verifyCsrf=req=>{
      if(req.headers['x-naumi-harnesses']!=='1')return false;
      if(req.headers.origin&&![`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin))return false;
      return true;
    };

    const send=(res,status,body)=>{
      if(!res.destroyed)res.writeHead(status).end(JSON.stringify(body));
    };

    const handleErr=(res,err)=>{
      const status=err?.status??(err?.name==='ZodError'?400:500);
      send(res,status,{error:err?.code||'HARNESS_REQUEST_FAILED',message:err?.message||'请求处理失败'});
    };

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      if(req.method!=='GET'){res.setHeader('Allow','GET');send(res,405,{error:'METHOD_NOT_ALLOWED'});return;}
      try{
        const u=new URL(req.url,'http://localhost');
        const sessionId=u.searchParams.get('sessionId')||'';
        const forceProbe=u.searchParams.get('refresh')==='1';
        send(res,200,await service.getSnapshot({sessionId,forceProbe}));
      }catch(err){handleErr(res,err);}
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses/probe',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      if(req.method!=='POST'){res.setHeader('Allow','POST');send(res,405,{error:'METHOD_NOT_ALLOWED'});return;}
      if(!verifyCsrf(req)){send(res,403,{error:'SAME_ORIGIN_REQUIRED'});return;}
      try{
        const u=new URL(req.url,'http://localhost');
        const sessionId=u.searchParams.get('sessionId')||'';
        send(res,200,await service.getSnapshot({sessionId,forceProbe:true}));
      }catch(err){handleErr(res,err);}
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses/shared-config',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      if(req.method!=='POST'){res.setHeader('Allow','POST');send(res,405,{error:'METHOD_NOT_ALLOWED'});return;}
      if(!verifyCsrf(req)){send(res,403,{error:'SAME_ORIGIN_REQUIRED'});return;}
      try{
        const body=await readJsonBody(req);
        send(res,200,await service.updateSharedConfig(body));
      }catch(err){handleErr(res,err);}
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses/session',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      if(req.method!=='POST'){res.setHeader('Allow','POST');send(res,405,{error:'METHOD_NOT_ALLOWED'});return;}
      if(!verifyCsrf(req)){send(res,403,{error:'SAME_ORIGIN_REQUIRED'});return;}
      try{
        const body=await readJsonBody(req);
        send(res,200,await service.updateSessionHarness(body));
      }catch(err){handleErr(res,err);}
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses/harness-config',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      if(req.method!=='POST'){res.setHeader('Allow','POST');send(res,405,{error:'METHOD_NOT_ALLOWED'});return;}
      if(!verifyCsrf(req)){send(res,403,{error:'SAME_ORIGIN_REQUIRED'});return;}
      try{
        const body=await readJsonBody(req);
        send(res,200,await service.updateHarnessConfig(body));
      }catch(err){handleErr(res,err);}
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses/custom-acp',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      if(req.method!=='POST'){res.setHeader('Allow','POST');send(res,405,{error:'METHOD_NOT_ALLOWED'});return;}
      if(!verifyCsrf(req)){send(res,403,{error:'SAME_ORIGIN_REQUIRED'});return;}
      try{
        const body=await readJsonBody(req);
        send(res,200,await service.manageCustomAcp(body));
      }catch(err){handleErr(res,err);}
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses/discover-models',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      if(req.method!=='POST'){res.setHeader('Allow','POST');send(res,405,{error:'METHOD_NOT_ALLOWED'});return;}
      if(!verifyCsrf(req)){send(res,403,{error:'SAME_ORIGIN_REQUIRED'});return;}
      const ac=new AbortController();
      const onClose=()=>{if(!res.writableEnded)ac.abort();};
      res.on('close',onClose);
      try{
        const body=await readJsonBody(req);
        send(res,200,await service.discoverSharedModels(body,{signal:ac.signal}));
      }catch(err){handleErr(res,err);}
      finally{res.off('close',onClose);}
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses/test',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      if(req.method!=='POST'){res.setHeader('Allow','POST');send(res,405,{error:'METHOD_NOT_ALLOWED'});return;}
      if(!verifyCsrf(req)){send(res,403,{error:'SAME_ORIGIN_REQUIRED'});return;}
      try{
        const body=await readJsonBody(req);
        send(res,200,await service.testHarness(body));
      }catch(err){handleErr(res,err);}
    }}));

    return service;
  });
}

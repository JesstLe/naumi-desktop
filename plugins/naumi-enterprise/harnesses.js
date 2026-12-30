import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {isAgentLoopRequest} from '@deepseek-ai/dsh-llm';
import {appendPluginRecord} from '@deepseek-ai/dsh-session';
import {
  BUILTIN_HARNESSES,
  BUILTIN_HARNESS_MAP,
  probeAllHarnesses,
  probeHarness,
  resolveEffectiveAuthMode,
} from './harness-catalog.js';
import {HarnessProtocolBridge} from './harness-bridge.js';
import {HarnessSessionPool} from './harness-persistent.js';
import {runExternalHarnessTurn,buildCrossHarnessPrompt} from './harness-runners.js';

const STATE_FILE='naumi-harnesses.json';
const SHARED_CREDENTIAL_KEY='NAUMI_HARNESS_SHARED_API_KEY';
const MAX_BODY_BYTES=131072;
const MAX_CUSTOM_ACP=32;
const MAX_TRACKED_SESSIONS=500;
const MAX_RECENT_TURNS_PER_SESSION=24;
const MAX_TOOLS_PER_TURN=60;

const protocols=z.enum(['auto','openai-completions','openai-responses','anthropic-messages','gemini']);
const permissionPolicies=z.enum(['follow-session','auto','bypass','plan','supervised']);
const sessionPermissionOverrides=z.enum(['','follow-session','auto','bypass','plan','supervised']);
const authModes=z.enum(['auto','shared','native']);
const effortLevels=z.enum(['','off','minimal','low','medium','high','xhigh','max','auto']);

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
  reasoningEffort:effortLevels.optional(),
  permissionOverride:sessionPermissionOverrides.optional(),
  authMode:authModes.optional(),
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

const interactionReplySchema=z.object({
  sessionId:z.string().trim().min(1).max(200),
  requestId:z.string().trim().min(1).max(200),
  action:z.enum(['allow','allow-session','deny','cancel','submit']),
  value:z.string().max(16000).optional(),
  answers:z.record(z.string(),z.union([z.string(),z.array(z.string())])).optional(),
}).strict();

const steerSchema=z.object({
  sessionId:z.string().trim().min(1).max(200),
  message:z.string().trim().min(1).max(16000),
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
    version:2,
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

function sanitizeTurnForPublic(turn){
  if(!turn)return null;
  return {
    turnId:turn.turnId,
    sessionId:turn.sessionId,
    userTurnNumber:turn.userTurnNumber||0,
    sessionSeqAtStart:turn.sessionSeqAtStart||0,
    sessionSeqAtEnd:turn.sessionSeqAtEnd||0,
    harnessId:turn.harnessId,
    harnessName:turn.harnessName,
    accent:turn.accent,
    model:turn.model,
    effort:turn.effort||'',
    authMode:turn.authMode,
    runtimeProtocol:turn.runtimeProtocol||'',
    supportsSteer:Boolean(turn.supportsSteer),
    status:turn.status,
    startedAt:turn.startedAt,
    completedAt:turn.completedAt||0,
    durationMs:turn.durationMs||(turn.completedAt?turn.completedAt-turn.startedAt:Date.now()-turn.startedAt),
    usage:turn.usage||null,
    files:Array.isArray(turn.files)?turn.files.slice(0,40):[],
    tools:(turn.tools??[]).map(t=>({
      id:t.id,
      kind:t.kind||'tool',
      name:t.name||'tool',
      title:t.title||t.name||'tool',
      status:t.status||'completed',
      summary:t.summary||'',
      detail:t.detail||'',
      files:Array.isArray(t.files)?t.files:[],
      exitCode:t.exitCode,
      startedAt:t.startedAt||0,
      endedAt:t.endedAt||0,
    })),
  };
}

function sanitizeInteractionForPublic(item){
  return {
    requestId:item.requestId,
    sessionId:item.sessionId,
    harnessId:item.harnessId,
    harnessName:item.harnessName,
    kind:item.kind||'permission',
    title:item.title||'需要你的确认',
    summary:item.summary||'',
    detail:item.detail||'',
    command:item.command||'',
    cwd:item.cwd||'',
    files:Array.isArray(item.files)?item.files:[],
    options:Array.isArray(item.options)?item.options:[],
    questions:Array.isArray(item.questions)?item.questions:[],
    placeholder:item.placeholder||'',
    createdAt:item.createdAt,
  };
}

/**
 * Multi-Harness Control Plane Service (T3 Code-grade architecture + Naumi Shared Key/URL):
 * - Smart BYOS-first (`authMode: 'auto'`): uses native CLI login/models when signed in, falls back to shared bridge automatically
 * - Persistent bidirectional runtimes (`codex app-server`, Claude bidi `stream-json`, Pi/OMP `--mode rpc`) with live steer & approvals
 * - Real-time SSE tool timeline + persisted completed-turn execution records for `conversation.chat.turnTail`
 */
export class MultiHarnessService{
  constructor(ctx,{home=process.env.DSH_HOME||path.join(os.homedir(),'.naumi'),fetchImpl=fetch,runTurnImpl=runExternalHarnessTurn,probeImpl=probeAllHarnesses,probeOneImpl=probeHarness,pool=null}={}){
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
    this.pool=pool??new HarnessSessionPool();
    this.activeTurns=new Map(); // sessionId -> live turn object
    this.pendingInteractions=new Map(); // requestId -> { ...publicFields, resolve }
    this.sseClients=new Set(); // { sessionId, send }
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
        version:2,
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

  _broadcast(sessionId,event){
    for(const client of this.sseClients){
      if(!client.sessionId||client.sessionId===sessionId){
        try{client.send(event);}catch{}
      }
    }
  }

  subscribeEvents(sessionId,send){
    const entry={sessionId:sessionId||'',send};
    this.sseClients.add(entry);
    return ()=>{this.sseClients.delete(entry);};
  }

  allDefinitions(){
    const customs=(this.state.customAcpAgents??[]).map(a=>({
      id:a.id,
      name:a.name,
      shortName:a.name.slice(0,14),
      category:'custom-acp',
      featured:false,
      protocol:'acp',
      runtimeProtocol:'acp',
      commands:[a.command],
      acpArgs:Array.isArray(a.args)?a.args:[],
      versionArgs:['--version'],
      description:a.description||`自定义 ACP 引擎（${a.command}）`,
      supportsSharedAuth:true,
      supportsNativeAuth:true,
      supportsResume:true,
      supportsWorktree:true,
      supportsPersistentSession:false,
      supportsInteractiveApproval:true,
      supportsSteer:false,
      defaultEfforts:[],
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
    if(!force&&this.probeCache.size>0&&now-this.probeAt<300000)return this.probeCache;
    if(this.probeFlight)return this.probeFlight;
    this.probeFlight=(async()=>{
      const map=await this.probeImpl(this.allDefinitions(),{overrides:this.state.harnessOverrides});
      this.probeCache=map;
      this.probeAt=Date.now();
      this._broadcast('',{type:'probe_updated'});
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

  resolveSessionModelOverride(sessionId,harnessId,effectiveAuthMode='shared'){
    const rec=sessionId?this.state.sessions?.[sessionId]:null;
    if(rec?.modelOverride)return rec.modelOverride;
    const ov=this.state.harnessOverrides?.[harnessId];
    if(ov?.defaultModel)return ov.defaultModel;
    if(effectiveAuthMode==='native'){
      const probe=this.probeCache.get(harnessId);
      if(probe?.defaultModel)return probe.defaultModel;
      return '';
    }
    return this.state.sharedDefaultModel||'';
  }

  resolveSessionEffort(sessionId,optionsEffort=''){
    const rec=sessionId?this.state.sessions?.[sessionId]:null;
    if(rec?.reasoningEffort)return rec.reasoningEffort;
    return typeof optionsEffort==='string'?optionsEffort:'';
  }

  resolvePermissionMode(sessionId){
    const rec=sessionId?this.state.sessions?.[sessionId]:null;
    if(rec?.permissionOverride&&rec.permissionOverride!=='follow-session'){
      return rec.permissionOverride;
    }
    if(this.state.defaultPermissionMode&&this.state.defaultPermissionMode!=='follow-session'){
      return this.state.defaultPermissionMode;
    }
    const agent=sessionId?this.ctx?.get?.('agents')?.get?.(sessionId):null;
    try{
      const presets=this.ctx?.get?.('permissionPresets');
      const cur=presets?.current?.(agent?.session)??presets?.active?.(agent?.session);
      if(cur==='danger-full-access'||cur==='bypass')return 'bypass';
      if(cur==='plan'||cur==='read-only')return 'plan';
      if(cur==='ask'||cur==='supervised'||cur==='default')return 'supervised';
    }catch{}
    return 'auto';
  }

  getPendingInteractionsForSession(sessionId=''){
    const list=[];
    for(const item of this.pendingInteractions.values()){
      if(!sessionId||item.sessionId===sessionId){
        list.push(sanitizeInteractionForPublic(item));
      }
    }
    return list;
  }

  async getSnapshot({sessionId='',forceProbe=false}={}){
    const probes=await this.ensureProbed({force:forceProbe});
    const customKeyPresent=Boolean(await this._readCustomSharedKey());
    const inherited=await this._resolveInheritedNaumiCredential(sessionId);
    const activeUpstream=await this.resolveActiveUpstream(sessionId);
    const sharedReady=Boolean(activeUpstream);

    const harnesses=this.allDefinitions().map(def=>{
      const probe=probes.get(def.id)??{
        installed:def.id==='naumi',
        version:def.id==='naumi'?'built-in':'',
        resolvedPath:'',
        nativeAuthReady:def.id==='naumi',
        nativeAuthSummary:def.id==='naumi'?'内置引擎':'未安装',
        models:[],
        defaultModel:'',
      };
      const ov=this.state.harnessOverrides?.[def.id]??{};
      const configuredAuth=def.id==='naumi'
        ?'shared'
        :(ov.authMode==='native'||ov.authMode==='shared'||ov.authMode==='auto'?ov.authMode:'auto');
      const effectiveAuthMode=resolveEffectiveAuthMode(configuredAuth,{
        nativeAuthReady:Boolean(probe.nativeAuthReady),
        sharedReady,
        supportsNativeAuth:def.supportsNativeAuth,
      });
      return {
        ...def,
        installed:Boolean(probe.installed),
        version:probe.version||'',
        resolvedPath:probe.resolvedPath||'',
        nativeAuthReady:Boolean(probe.nativeAuthReady),
        nativeAuthSummary:probe.nativeAuthSummary||'',
        models:Array.isArray(probe.models)?probe.models:[],
        discoveredDefaultModel:probe.defaultModel||'',
        authMode:configuredAuth,
        effectiveAuthMode,
        binaryPath:ov.binaryPath||'',
        defaultModel:ov.defaultModel||'',
        extraArgs:Array.isArray(ov.extraArgs)?ov.extraArgs:[],
        enabled:ov.enabled!==false,
      };
    });

    const sessionRecord=sessionId?(this.state.sessions?.[sessionId]??null):null;
    const activeHarnessId=this.resolveSessionHarness(sessionId);
    const isManagedInherit=Boolean(inherited?.managed);
    const liveTurn=sessionId?sanitizeTurnForPublic(this.activeTurns.get(sessionId)):null;
    const recentTurns=sessionId&&Array.isArray(sessionRecord?.recentTurns)
      ?sessionRecord.recentTurns.slice(-MAX_RECENT_TURNS_PER_SESSION)
      :[];

    return {
      ok:true,
      defaultHarness:this.state.defaultHarness||'naumi',
      defaultPermissionMode:this.state.defaultPermissionMode||'follow-session',
      shared:{
        credentialSource:this.state.credentialSource||'inherit-naumi',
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
        effectiveReady:sharedReady,
        effectiveSource:activeUpstream?.source||'none',
        bridgePort:this.bridge.port||0,
      },
      session:sessionId?{
        sessionId,
        harnessId:activeHarnessId,
        modelOverride:sessionRecord?.modelOverride||'',
        reasoningEffort:sessionRecord?.reasoningEffort||'',
        permissionOverride:sessionRecord?.permissionOverride||'',
        remoteSessionId:sessionRecord?.remoteSessions?.[activeHarnessId]||'',
        activeTurn:liveTurn,
        pendingInteractions:this.getPendingInteractionsForSession(sessionId),
        recentTurns,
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
      const hasKey=Boolean(await this._readCustomSharedKey());
      if(this.state.sharedBaseURL&&hasKey)this.state.credentialSource='shared-custom';
    }
    this.bridge.capabilities.clear();
    await this._saveState();
    return this.getSnapshot();
  }

  async updateSessionHarness(raw){
    const parsed=sessionSelectSchema.parse(raw);
    if(!this.findDefinition(parsed.harnessId))throw makeError('HARNESS_UNKNOWN',404,'未知的 Harness 引擎');
    const prev=this.state.sessions[parsed.sessionId]??{harnessId:'naumi',modelOverride:'',reasoningEffort:'',permissionOverride:'',remoteSessions:{},recentTurns:[]};
    const remoteSessions={...(prev.remoteSessions??{})};
    if(parsed.resetRemoteSession){
      delete remoteSessions[parsed.harnessId];
      this.pool.resetSession(parsed.sessionId,parsed.harnessId);
    }
    const switchedEngine=prev.harnessId!==parsed.harnessId;
    if(parsed.authMode!==undefined&&parsed.harnessId!=='naumi'){
      const curOv=this.state.harnessOverrides[parsed.harnessId]??{};
      this.state.harnessOverrides[parsed.harnessId]={...curOv,authMode:parsed.authMode};
      this.pool.resetSession(parsed.sessionId,parsed.harnessId);
    }
    this.state.sessions[parsed.sessionId]={
      ...prev,
      harnessId:parsed.harnessId,
      modelOverride:parsed.modelOverride!==undefined?parsed.modelOverride:(switchedEngine?'':(prev.modelOverride||'')),
      reasoningEffort:parsed.reasoningEffort!==undefined?parsed.reasoningEffort:(switchedEngine?'':(prev.reasoningEffort||'')),
      permissionOverride:parsed.permissionOverride!==undefined?parsed.permissionOverride:(prev.permissionOverride||''),
      remoteSessions,
      recentTurns:Array.isArray(prev.recentTurns)?prev.recentTurns:[],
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

  requestUserInteraction(sessionId,def,req,signal){
    return new Promise(resolve=>{
      const requestId=randomUUID();
      let settled=false;
      const finish=decision=>{
        if(settled)return;
        settled=true;
        signal?.removeEventListener('abort',onAbort);
        this.pendingInteractions.delete(requestId);
        this._broadcast(sessionId,{type:'interaction_resolved',sessionId,requestId});
        resolve(decision);
      };
      const onAbort=()=>finish({action:'cancel'});
      signal?.addEventListener('abort',onAbort,{once:true});

      const record={
        requestId,
        sessionId,
        harnessId:def.id,
        harnessName:def.name,
        createdAt:Date.now(),
        ...req,
        resolve:finish,
      };
      this.pendingInteractions.set(requestId,record);
      this._broadcast(sessionId,{
        type:'interaction_request',
        sessionId,
        interaction:sanitizeInteractionForPublic(record),
      });
    });
  }

  resolveInteraction(raw){
    const parsed=interactionReplySchema.parse(raw);
    const pending=this.pendingInteractions.get(parsed.requestId);
    if(!pending||pending.sessionId!==parsed.sessionId){
      throw makeError('HARNESS_INTERACTION_NOT_FOUND',404,'该审批或提问请求已失效或已完成');
    }
    pending.resolve({
      action:parsed.action,
      value:parsed.value,
      answers:parsed.answers,
    });
    return {ok:true,requestId:parsed.requestId};
  }

  async steerSession(raw){
    const parsed=steerSchema.parse(raw);
    const sent=await this.pool.steer(parsed.sessionId,parsed.message);
    if(!sent){
      throw makeError('HARNESS_STEER_UNAVAILABLE',409,'当前会话没有支持实时插话（Steer）的运行中引擎');
    }
    const turn=this.activeTurns.get(parsed.sessionId);
    if(turn){
      turn.tools.push({
        id:`steer_${Date.now()}`,
        kind:'steer',
        name:'Steer',
        title:'实时引导插话',
        status:'completed',
        summary:parsed.message.slice(0,200),
        detail:parsed.message,
        files:[],
        startedAt:Date.now(),
        endedAt:Date.now(),
      });
      this._broadcast(parsed.sessionId,{type:'turn_update',sessionId:parsed.sessionId,turn:sanitizeTurnForPublic(turn)});
    }
    return {ok:true,steered:true};
  }

  _recordToolEvent(turn,ev){
    if(ev.type==='tool_delta'){
      const existing=turn.tools.find(t=>t.id===ev.id);
      if(existing&&ev.delta){
        const next=(existing.detail||'')+ev.delta;
        existing.detail=next.length>2400?next.slice(-2400):next;
        this._broadcast(turn.sessionId,{type:'turn_update',sessionId:turn.sessionId,turn:sanitizeTurnForPublic(turn)});
      }
      return;
    }
    const id=String(ev.id||`tool_${turn.tools.length+1}`);
    const existing=turn.tools.find(t=>t.id===id);
    const now=Date.now();
    if(existing){
      if(ev.kind)existing.kind=ev.kind;
      if(ev.name)existing.name=ev.name;
      if(ev.title)existing.title=ev.title;
      if(ev.status)existing.status=ev.status;
      if(ev.summary)existing.summary=ev.summary;
      if(ev.detail)existing.detail=String(ev.detail).slice(-2400);
      if(Array.isArray(ev.files)&&ev.files.length){
        existing.files=[...new Set([...(existing.files??[]),...ev.files])];
      }
      if(typeof ev.exitCode==='number')existing.exitCode=ev.exitCode;
      if(ev.status==='completed'||ev.status==='error')existing.endedAt=now;
    }else if(turn.tools.length<MAX_TOOLS_PER_TURN){
      turn.tools.push({
        id,
        kind:ev.kind||'tool',
        name:ev.name||'tool',
        title:ev.title||ev.name||'tool',
        status:ev.status||'running',
        summary:ev.summary||'',
        detail:ev.detail?String(ev.detail).slice(-2400):'',
        files:Array.isArray(ev.files)?[...new Set(ev.files)]:[],
        exitCode:typeof ev.exitCode==='number'?ev.exitCode:undefined,
        startedAt:now,
        endedAt:(ev.status==='completed'||ev.status==='error')?now:0,
      });
    }
    if(Array.isArray(ev.files)){
      for(const f of ev.files){
        if(f&&!turn.files.includes(f))turn.files.push(f);
      }
    }
    this._broadcast(turn.sessionId,{type:'turn_update',sessionId:turn.sessionId,turn:sanitizeTurnForPublic(turn)});
  }

  /**
   * Execute an external harness turn and adapt its normalized events into native Naumi `dsh-llm`
   * stream chunks while broadcasting structured live tool cards & interactive approvals via SSE.
   */
  async *executeStreamForSession(options){
    const sessionId=options.sessionId;
    const harnessId=this.resolveSessionHarness(sessionId);
    const def=this.findDefinition(harnessId);
    if(!def||def.id==='naumi')return;

    const agent=this.ctx?.get?.('agents')?.get?.(sessionId);
    const cwd=agent?.session?.header?.cwd||process.cwd();
    const override=this.state.harnessOverrides?.[harnessId]??{};
    const configuredAuth=override.authMode==='native'||override.authMode==='shared'||override.authMode==='auto'
      ?override.authMode
      :'auto';

    // Ensure probe cache has native auth status when resolving 'auto'
    if(configuredAuth==='auto'&&!this.probeCache.has(harnessId)){
      await this.ensureProbed().catch(()=>{});
    }
    const probe=this.probeCache.get(harnessId);
    const upstreamCandidate=await this.resolveActiveUpstream(sessionId);
    const authMode=resolveEffectiveAuthMode(configuredAuth,{
      nativeAuthReady:Boolean(probe?.nativeAuthReady),
      sharedReady:Boolean(upstreamCandidate),
      supportsNativeAuth:def.supportsNativeAuth,
    });

    const permissionMode=this.resolvePermissionMode(sessionId);
    const sessionRec=this.state.sessions[sessionId]??{harnessId,modelOverride:'',reasoningEffort:'',permissionOverride:'',remoteSessions:{},recentTurns:[]};
    const existingRemoteId=sessionRec.remoteSessions?.[harnessId]||'';

    const {latestText,attachments,priorMessages}=extractTurnFromMessages(options.messages??[]);
    if(!latestText){
      yield {type:'finish',reason:{kind:'error',failure:{code:'HARNESS_EMPTY_PROMPT',message:'未检测到有效的用户输入内容'}}};
      return;
    }

    const effectivePrompt=existingRemoteId
      ?latestText
      :buildCrossHarnessPrompt(latestText,priorMessages,attachments);

    let bridgeInfo=null;
    let upstream=null;
    if(authMode==='shared'){
      upstream=upstreamCandidate;
      if(!upstream){
        yield {
          type:'finish',
          reason:{
            kind:'error',
            failure:{
              code:'HARNESS_CREDENTIAL_MISSING',
              message:`当前未检测到 ${def.name} 的本机登录态，且未配置全局共享 API Key 与 URL。请先在终端登录该 CLI，或点击输入框左侧引擎按钮 →「配置共享 Key & URL」。`,
            },
          },
        };
        return;
      }
      bridgeInfo=await this.bridge.ensureStarted();
    }

    const explicitModel=this.resolveSessionModelOverride(sessionId,harnessId,authMode);
    const fallbackOptModel=options.model&&options.model!=='configure-model'?options.model:'';
    const effectiveModel=explicitModel||(authMode==='shared'?upstream?.defaultModel:'')||fallbackOptModel||'';
    const effectiveEffort=this.resolveSessionEffort(sessionId,options.reasoningEffort);
    const startedAt=Date.now();
    const turnId=randomUUID();

    const userTurnNumber=(options.messages??[]).filter(m=>m?.role==='user'&&m?.source?.kind!=='runtime-context'&&m?.source?.kind!=='model-selection').length;
    const sessionSeqAtStart=Number(agent?.session?.tail?.seq??agent?.session?.lastSeq??0)||0;
    const liveTurn={
      turnId,
      sessionId,
      userTurnNumber,
      sessionSeqAtStart,
      sessionSeqAtEnd:0,
      harnessId,
      harnessName:def.name,
      accent:def.accent||'#4f46e5',
      model:effectiveModel,
      effort:effectiveEffort,
      authMode,
      runtimeProtocol:def.runtimeProtocol||def.protocol,
      supportsSteer:Boolean(def.supportsSteer&&def.supportsPersistentSession),
      status:'running',
      startedAt,
      completedAt:0,
      durationMs:0,
      usage:null,
      files:[],
      tools:[],
    };
    this.activeTurns.set(sessionId,liveTurn);
    this._broadcast(sessionId,{type:'turn_update',sessionId,turn:sanitizeTurnForPublic(liveTurn)});

    let reasoningIndex=-1;
    let textIndex=-1;
    let nextIndex=0;
    let reasoningOpen=false;
    let textOpen=false;
    let reasoningText='';
    let bodyText='';
    let hasVisibleOutput=false;
    let latestRemoteId=existingRemoteId;

    const openReasoning=function*(){
      if(!reasoningOpen){
        if(textOpen){
          textOpen=false;
          yield {type:'block-end',index:textIndex,block:{type:'text',text:bodyText}};
          bodyText='';
        }
        reasoningIndex=nextIndex++;
        reasoningOpen=true;
        reasoningText='';
        yield {type:'block-start',index:reasoningIndex,blockType:'reasoning'};
      }
    };
    const closeReasoning=function*(){
      if(reasoningOpen){
        reasoningOpen=false;
        yield {type:'block-end',index:reasoningIndex,block:{type:'reasoning',text:reasoningText}};
        reasoningText='';
      }
    };
    const openText=function*(){
      if(!textOpen){
        if(reasoningOpen)yield* closeReasoning();
        textIndex=nextIndex++;
        textOpen=true;
        bodyText='';
        yield {type:'block-start',index:textIndex,blockType:'text'};
      }
    };
    const closeText=function*(){
      if(textOpen){
        textOpen=false;
        yield {type:'block-end',index:textIndex,block:{type:'text',text:bodyText}};
        bodyText='';
      }
    };

    const onInteraction=req=>this.requestUserInteraction(sessionId,def,req,options.signal);

    try{
      const stream=this.runTurnImpl({
        def,
        pool:this.pool,
        cwd,
        prompt:effectivePrompt,
        model:effectiveModel,
        reasoningEffort:effectiveEffort,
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
        onInteraction,
      });

      for await(const ev of stream){
        if(options.signal?.aborted)break;
        if(ev.type==='session'&&ev.remoteSessionId){
          latestRemoteId=ev.remoteSessionId;
          continue;
        }
        if(ev.type==='reasoning'&&ev.text){
          // Never drop reasoning even when interleaved after text!
          yield* openReasoning();
          reasoningText+=ev.text;
          yield {type:'reasoning-delta',index:reasoningIndex,text:ev.text};
          continue;
        }
        if(ev.type==='tool'||ev.type==='tool_delta'){
          this._recordToolEvent(liveTurn,ev);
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
          liveTurn.usage={
            inputTokens:Number(ev.usage.inputTokens??0),
            outputTokens:Number(ev.usage.outputTokens??0),
          };
          yield {type:'usage',usage:liveTurn.usage};
        }
      }

      if(options.signal?.aborted){
        liveTurn.status='aborted';
        liveTurn.completedAt=Date.now();
        liveTurn.durationMs=liveTurn.completedAt-startedAt;
        yield* closeReasoning();
        yield* closeText();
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

      liveTurn.status='completed';
      liveTurn.completedAt=Date.now();
      liveTurn.durationMs=liveTurn.completedAt-startedAt;
      liveTurn.sessionSeqAtEnd=Number(agent?.session?.tail?.seq??agent?.session?.lastSeq??0)||0;
      // Mark any still-running tools as completed on clean turn end
      for(const t of liveTurn.tools){
        if(t.status==='running'){t.status='completed';t.endedAt=liveTurn.completedAt;}
      }

      const publicTurn=sanitizeTurnForPublic(liveTurn);
      const cur=this.state.sessions[sessionId]??{harnessId,modelOverride:'',reasoningEffort:'',permissionOverride:'',remoteSessions:{},recentTurns:[]};
      const prevTurns=Array.isArray(cur.recentTurns)?cur.recentTurns:[];
      const nextTurns=[...prevTurns,publicTurn].slice(-MAX_RECENT_TURNS_PER_SESSION);
      this.state.sessions[sessionId]={
        ...cur,
        harnessId,
        remoteSessions:{...(cur.remoteSessions??{}),...(latestRemoteId?{[harnessId]:latestRemoteId}:{})},
        recentTurns:nextTurns,
        updatedAt:Date.now(),
      };
      await this._saveState().catch(()=>{});

      if(agent?.session?.append){
        try{
          appendPluginRecord(agent.session,'plugin:naumi/harness-turn',{
            version:2,
            ...publicTurn,
            toolCount:publicTurn.tools.length,
            remoteSessionId:latestRemoteId||undefined,
          });
        }catch{}
      }

      this._broadcast(sessionId,{type:'turn_completed',sessionId,turn:publicTurn});
      yield {type:'finish',reason:{kind:'stop'}};
    }catch(err){
      liveTurn.status=options.signal?.aborted?'aborted':'error';
      liveTurn.completedAt=Date.now();
      liveTurn.durationMs=liveTurn.completedAt-startedAt;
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
    }finally{
      if(this.activeTurns.get(sessionId)===liveTurn){
        this.activeTurns.delete(sessionId);
      }
      for(const [reqId,pending] of [...this.pendingInteractions.entries()]){
        if(pending.sessionId===sessionId){
          pending.resolve({action:'cancel'});
          this.pendingInteractions.delete(reqId);
        }
      }
      this._broadcast(sessionId,{type:'turn_idle',sessionId,turnId});
    }
  }

  async close(){
    this.pool.closeAll();
    for(const pending of this.pendingInteractions.values()){
      try{pending.resolve({action:'cancel'});}catch{}
    }
    this.pendingInteractions.clear();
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
 * - Mounts `/naumi/harnesses*` REST & SSE endpoints on `['webServer', 'connection']` immediately (zero dependency on `llm` readiness).
 * - Mounts `llm/stream` interceptor on `['llm']` independently (`prepend: true`).
 */
export function installHarnesses(ctx,{home=process.env.DSH_HOME,serviceOptions={}}={}){
  const service=new MultiHarnessService(ctx,{...(home?{home}:{}),...serviceOptions});
  const warmTimer=serviceOptions.probeImpl
    ?null
    :setTimeout(()=>{void service.ensureProbed().catch(()=>{});},80);
  warmTimer?.unref?.();
  ctx.effect?.(()=>()=>{
    if(warmTimer)clearTimeout(warmTimer);
    void service.close();
  });

  ctx.inject(['llm'],llmScope=>{
    service.ctx=llmScope;
    llmScope.provide?.('naumiHarnesses',service);
    llmScope.on('llm/stream',async function*(options,next){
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
  });

  ctx.inject(['webServer','connection'],scope=>{
    if(!service.ctx)service.ctx=scope;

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

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses/events',handler:(req,res)=>{
      const admission=scope.connection.admit(req);
      if('rejection' in admission){
        res.writeHead(admission.rejection,{'Content-Type':'application/json'}).end(JSON.stringify({error:'AUTH_REQUIRED'}));
        return;
      }
      if(admission.peer.principal.kind!=='owner'){
        res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'OWNER_REQUIRED'}));
        return;
      }
      if(req.method!=='GET'){
        res.writeHead(405,{'Allow':'GET'}).end();
        return;
      }
      const u=new URL(req.url,'http://localhost');
      const sessionId=u.searchParams.get('sessionId')||'';
      res.writeHead(200,{
        'Content-Type':'text/event-stream; charset=utf-8',
        'Cache-Control':'no-cache, no-transform',
        'Connection':'keep-alive',
        'X-Accel-Buffering':'no',
      });
      const push=obj=>{
        if(!res.destroyed&&!res.writableEnded){
          res.write(`data: ${JSON.stringify(obj)}\n\n`);
          res.flush?.();
        }
      };
      const rec=sessionId?(service.state.sessions?.[sessionId]??null):null;
      push({
        type:'hello',
        sessionId,
        activeTurn:sessionId?sanitizeTurnForPublic(service.activeTurns.get(sessionId)):null,
        pendingInteractions:service.getPendingInteractionsForSession(sessionId),
        recentTurns:Array.isArray(rec?.recentTurns)?rec.recentTurns.slice(-MAX_RECENT_TURNS_PER_SESSION):[],
      });
      const unsub=service.subscribeEvents(sessionId,push);
      const ping=setInterval(()=>{
        if(!res.destroyed&&!res.writableEnded){
          res.write(': ping\n\n');
          res.flush?.();
        }
      },25000);
      ping.unref?.();
      req.on('close',()=>{
        clearInterval(ping);
        unsub();
      });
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

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses/interaction',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      if(req.method!=='POST'){res.setHeader('Allow','POST');send(res,405,{error:'METHOD_NOT_ALLOWED'});return;}
      if(!verifyCsrf(req)){send(res,403,{error:'SAME_ORIGIN_REQUIRED'});return;}
      try{
        const body=await readJsonBody(req);
        send(res,200,service.resolveInteraction(body));
      }catch(err){handleErr(res,err);}
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/harnesses/steer',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      if(req.method!=='POST'){res.setHeader('Allow','POST');send(res,405,{error:'METHOD_NOT_ALLOWED'});return;}
      if(!verifyCsrf(req)){send(res,403,{error:'SAME_ORIGIN_REQUIRED'});return;}
      try{
        const body=await readJsonBody(req);
        send(res,200,await service.steerSession(body));
      }catch(err){handleErr(res,err);}
    }}));
  });

  return service;
}

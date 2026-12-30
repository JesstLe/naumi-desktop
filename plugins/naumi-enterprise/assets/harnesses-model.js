export const HARNESS_OPEN_EVENT='naumi:harness-open';
export const HARNESS_SHARED_MODAL_EVENT='naumi:harness-shared-modal';

export const AUTH_MODE_OPTIONS=Object.freeze([
  {value:'auto',label:'智能自动',hint:'本机已登录走原生 CLI（BYOS），未登录自动回退共享 Key'},
  {value:'native',label:'CLI 登录',hint:'始终复用本机 CLI 登录态、订阅、Skills 与 MCP'},
  {value:'shared',label:'共享 Key',hint:'始终使用 Naumi 全局共享 Key & URL 本地协议桥接'},
]);

export const PROTOCOL_OPTIONS=Object.freeze([
  {value:'auto',label:'自动适配（推荐 · 自动兼容 OpenAI / Anthropic / Responses / Gemini）'},
  {value:'openai-completions',label:'OpenAI Chat Completions (/v1/chat/completions)'},
  {value:'openai-responses',label:'OpenAI Responses (/v1/responses)'},
  {value:'anthropic-messages',label:'Anthropic Messages (/v1/messages)'},
  {value:'gemini',label:'Google Gemini (/v1beta/models)'},
]);

export const PERMISSION_OPTIONS=Object.freeze([
  {value:'follow-session',label:'跟随当前会话权限预设'},
  {value:'auto',label:'自动编辑放行（危险操作询问）'},
  {value:'supervised',label:'逐步审批（命令与修改均确认）'},
  {value:'bypass',label:'Bypass 全放行（跳过所有确认）'},
  {value:'plan',label:'只读规划（Plan / Read-only）'},
]);

export const EFFORT_LABELS=Object.freeze({
  '':'默认',
  off:'关闭',
  none:'关闭',
  minimal:'极简',
  low:'低',
  medium:'中',
  high:'高',
  xhigh:'超高',
  max:'最大',
  auto:'自动',
});

export const RUNTIME_PROTOCOL_LABELS=Object.freeze({
  native:'内置',
  'app-server':'App-Server',
  'stream-json-bidi':'双向流',
  rpc:'RPC 常驻',
  jsonl:'JSONL',
  acp:'ACP',
});

export const TOOL_KIND_LABELS=Object.freeze({
  command:'命令',
  file:'文件',
  search:'检索',
  mcp:'MCP',
  subagent:'子代理',
  steer:'引导',
  tool:'工具',
});

export const HARNESS_INSTALL_HINTS=Object.freeze({
  claude:'npm i -g @anthropic-ai/claude-code',
  codex:'npm i -g @openai/codex',
  pi:'npm i -g @earendil-works/pi-coding-agent',
  omp:'npm i -g @oh-my-pi/pi-coding-agent',
  opencode:'https://opencode.ai',
  cursor:'https://cursor.com/cli',
  gemini:'npm i -g @google/gemini-cli',
  copilot:'npm i -g @github/copilot',
  kiro:'https://kiro.dev/cli',
  fx:'https://github.com/t3-oss',
  muse:'https://musecode.dev',
  antigravity:'agy CLI',
});

const ERROR_LABELS={
  AUTH_REQUIRED:'请重新连接工作台',
  OWNER_REQUIRED:'仅本机所有者可修改多引擎配置',
  SAME_ORIGIN_REQUIRED:'跨源请求已被安全拦截',
  HARNESS_URL_INVALID:'API URL 格式无效，请填写纯净的 http(s):// 地址',
  HARNESS_KEY_INVALID:'API Key 包含非法字符',
  HARNESS_URL_REQUIRED:'请先填写全局 API URL',
  HARNESS_KEY_REQUIRED:'请先填写全局 API Key',
  HARNESS_UNKNOWN:'未找到目标 Harness 引擎',
  HARNESS_ACP_LIMIT:'自定义 ACP 引擎数量已达上限',
  HARNESS_DISCOVERY_AUTH:'API Key 鉴权失败（401/403）',
  HARNESS_DISCOVERY_FAILED:'拉取模型列表失败，请检查地址或手动输入模型 ID',
  HARNESS_INTERACTION_NOT_FOUND:'该审批或提问请求已失效或已完成',
  HARNESS_STEER_UNAVAILABLE:'当前没有支持实时引导的运行中引擎',
};

export function harnessErrorLabel(err){
  if(!err)return '操作失败';
  if(err.code&&ERROR_LABELS[err.code])return ERROR_LABELS[err.code];
  return err.message||ERROR_LABELS[err.error]||'操作失败';
}

export function formatDurationMs(ms){
  const n=Math.max(0,Number(ms||0));
  if(n<1000)return `${Math.round(n)}ms`;
  const sec=n/1000;
  if(sec<60)return `${sec.toFixed(sec<10?1:0)}s`;
  const min=Math.floor(sec/60);
  const rem=Math.round(sec%60);
  return `${min}m${rem?` ${rem}s`:''}`;
}

export function getModelsForHarness(harness,shared){
  if(!harness||harness.id==='naumi')return [];
  const list=[];
  const seen=new Set();
  const push=(id,name,provider='',efforts=[])=>{
    const key=String(id||'').trim();
    if(!key||seen.has(key))return;
    seen.add(key);
    list.push({id:key,name:name||key,provider,efforts:Array.isArray(efforts)?efforts:[]});
  };
  if(harness.effectiveAuthMode==='native'){
    for(const m of harness.models??[]){
      const fullId=harness.id==='omp'&&m.provider&&!String(m.id).includes('/')?`${m.provider}/${m.id}`:m.id;
      push(fullId,m.name||fullId,m.provider||'',m.efforts??harness.defaultEfforts??[]);
    }
  }else{
    for(const id of shared?.discoveredModels??[]){
      push(id,id,'shared',harness.defaultEfforts??[]);
    }
    if(shared?.sharedDefaultModel){
      push(shared.sharedDefaultModel,shared.sharedDefaultModel,'shared',harness.defaultEfforts??[]);
    }
    for(const m of harness.models??[]){
      push(m.id,m.name||m.id,m.provider||'',m.efforts??harness.defaultEfforts??[]);
    }
  }
  if(harness.defaultModel){
    push(harness.defaultModel,harness.defaultModel,'override',harness.defaultEfforts??[]);
  }
  return list;
}

export function getEffortsForSelection(harness,modelId=''){
  if(!harness||harness.id==='naumi')return [];
  const matched=(harness.models??[]).find(m=>{
    const full=m.provider&&!String(m.id).includes('/')?`${m.provider}/${m.id}`:m.id;
    return m.id===modelId||full===modelId;
  });
  if(matched?.efforts?.length)return matched.efforts;
  return Array.isArray(harness.defaultEfforts)?harness.defaultEfforts:[];
}

async function callJson(path,body=null,{signal}={}){
  const res=await fetch(path,{
    credentials:'same-origin',
    cache:'no-store',
    signal,
    ...(body!==null?{
      method:'POST',
      headers:{'Content-Type':'application/json','x-naumi-harnesses':'1'},
      body:JSON.stringify(body),
    }:{}),
  });
  let data={};
  try{data=await res.json();}catch{}
  if(!res.ok){
    throw Object.assign(new Error(data.message||ERROR_LABELS[data.error]||'请求失败'),{
      status:res.status,
      code:data.error||'',
    });
  }
  return data;
}

export const harnessApi={
  get:(sessionId='',{refresh=false,signal}={})=>{
    const qs=new URLSearchParams();
    if(sessionId)qs.set('sessionId',sessionId);
    if(refresh)qs.set('refresh','1');
    const suffix=qs.toString()?`?${qs.toString()}`:'';
    return callJson(`/naumi/harnesses${suffix}`,null,{signal});
  },
  probe:(sessionId='')=>callJson(`/naumi/harnesses/probe${sessionId?`?sessionId=${encodeURIComponent(sessionId)}`:''}`,{}),
  saveShared:payload=>callJson('/naumi/harnesses/shared-config',payload),
  selectSession:payload=>callJson('/naumi/harnesses/session',payload),
  saveHarness:payload=>callJson('/naumi/harnesses/harness-config',payload),
  customAcp:payload=>callJson('/naumi/harnesses/custom-acp',payload),
  discoverModels:(payload,{signal}={})=>callJson('/naumi/harnesses/discover-models',payload,{signal}),
  test:(harnessId='')=>callJson('/naumi/harnesses/test',{harnessId}),
  replyInteraction:payload=>callJson('/naumi/harnesses/interaction',payload),
  steer:payload=>callJson('/naumi/harnesses/steer',payload),
};

/**
 * Shared reactive store for Hero engine bar, Composer switcher, Live Tool/Approval Dock,
 * Completed TurnTail cards, Settings section, and Quick Shared Key Modal.
 */
let singleton=null;
export function harnessStore(){
  if(singleton)return singleton;
  let state={
    loading:false,
    loaded:false,
    error:'',
    defaultHarness:'naumi',
    defaultPermissionMode:'follow-session',
    shared:null,
    harnesses:[
      {id:'naumi',name:'Naumi 原生',shortName:'Naumi',featured:true,accent:'#4f46e5',installed:true,authMode:'shared',effectiveAuthMode:'shared',models:[],defaultEfforts:[]},
      {id:'claude',name:'Claude Code',shortName:'Claude',featured:true,accent:'#d97706',installed:true,authMode:'auto',effectiveAuthMode:'native',models:[],defaultEfforts:['low','medium','high','max']},
      {id:'codex',name:'Codex CLI',shortName:'Codex',featured:true,accent:'#059669',installed:true,authMode:'auto',effectiveAuthMode:'native',models:[],defaultEfforts:['none','minimal','low','medium','high','xhigh']},
      {id:'pi',name:'Pi',shortName:'Pi',featured:true,accent:'#0284c7',installed:true,authMode:'auto',effectiveAuthMode:'shared',models:[],defaultEfforts:['off','minimal','low','medium','high','xhigh','max']},
      {id:'omp',name:'OMP (Oh My Pi)',shortName:'OMP',featured:true,accent:'#7c3aed',installed:true,authMode:'auto',effectiveAuthMode:'native',models:[],defaultEfforts:['off','minimal','low','medium','high','xhigh','max','auto']},
    ],
    customAcpAgents:[],
    sessionBindings:{},
    activeTurnsBySession:{},
    interactionsBySession:{},
    recentTurnsBySession:{},
  };
  const listeners=new Set();
  const sseRefs=new Map(); // sessionId -> { count, source }
  const emit=()=>{for(const fn of listeners)fn();};

  const applySnapshot=(snap,sessionId='')=>{
    if(!snap||!snap.ok)return;
    const nextBindings={...state.sessionBindings};
    const nextActive={...state.activeTurnsBySession};
    const nextInter={...state.interactionsBySession};
    const nextRecent={...state.recentTurnsBySession};
    if(snap.session?.sessionId){
      const sid=snap.session.sessionId;
      nextBindings[sid]=snap.session;
      nextActive[sid]=snap.session.activeTurn??null;
      nextInter[sid]=Array.isArray(snap.session.pendingInteractions)?snap.session.pendingInteractions:[];
      if(Array.isArray(snap.session.recentTurns))nextRecent[sid]=snap.session.recentTurns;
    }else if(sessionId){
      nextBindings[sessionId]={
        sessionId,
        harnessId:snap.defaultHarness||'naumi',
        modelOverride:'',
        reasoningEffort:'',
        permissionOverride:'',
        remoteSessionId:'',
      };
    }
    state={
      ...state,
      loading:false,
      loaded:true,
      error:'',
      defaultHarness:snap.defaultHarness||'naumi',
      defaultPermissionMode:snap.defaultPermissionMode||'follow-session',
      shared:snap.shared??state.shared,
      harnesses:Array.isArray(snap.harnesses)?snap.harnesses:state.harnesses,
      customAcpAgents:Array.isArray(snap.customAcpAgents)?snap.customAcpAgents:state.customAcpAgents,
      sessionBindings:nextBindings,
      activeTurnsBySession:nextActive,
      interactionsBySession:nextInter,
      recentTurnsBySession:nextRecent,
    };
    emit();
  };

  const handleSseEvent=(sessionId,ev)=>{
    if(!ev||typeof ev!=='object')return;
    const sid=ev.sessionId||sessionId;
    if(!sid)return;
    if(ev.type==='hello'){
      state={
        ...state,
        activeTurnsBySession:{...state.activeTurnsBySession,[sid]:ev.activeTurn??null},
        interactionsBySession:{...state.interactionsBySession,[sid]:Array.isArray(ev.pendingInteractions)?ev.pendingInteractions:[]},
        recentTurnsBySession:{...state.recentTurnsBySession,[sid]:Array.isArray(ev.recentTurns)?ev.recentTurns:(state.recentTurnsBySession[sid]??[])},
      };
      emit();
      return;
    }
    if(ev.type==='turn_update'&&ev.turn){
      state={
        ...state,
        activeTurnsBySession:{...state.activeTurnsBySession,[sid]:ev.turn},
      };
      emit();
      return;
    }
    if(ev.type==='turn_completed'&&ev.turn){
      const prev=state.recentTurnsBySession[sid]??[];
      const next=[...prev.filter(t=>t.turnId!==ev.turn.turnId),ev.turn].slice(-24);
      state={
        ...state,
        activeTurnsBySession:{...state.activeTurnsBySession,[sid]:null},
        recentTurnsBySession:{...state.recentTurnsBySession,[sid]:next},
      };
      emit();
      return;
    }
    if(ev.type==='turn_idle'){
      const cur=state.activeTurnsBySession[sid];
      if(!cur||!ev.turnId||cur.turnId===ev.turnId){
        state={
          ...state,
          activeTurnsBySession:{...state.activeTurnsBySession,[sid]:null},
        };
        emit();
      }
      return;
    }
    if(ev.type==='interaction_request'&&ev.interaction){
      const prev=state.interactionsBySession[sid]??[];
      const next=[...prev.filter(x=>x.requestId!==ev.interaction.requestId),ev.interaction];
      state={
        ...state,
        interactionsBySession:{...state.interactionsBySession,[sid]:next},
      };
      emit();
      return;
    }
    if(ev.type==='probe_updated'){
      void singleton.load(sid).catch(()=>{});
      return;
    }
    if(ev.type==='interaction_resolved'&&ev.requestId){
      const prev=state.interactionsBySession[sid]??[];
      const next=prev.filter(x=>x.requestId!==ev.requestId);
      state={
        ...state,
        interactionsBySession:{...state.interactionsBySession,[sid]:next},
      };
      emit();
    }
  };

  let inflight=null;
  singleton={
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    getSnapshot(){return state;},
    retainEvents(sessionId){
      if(!sessionId||typeof EventSource==='undefined')return ()=>{};
      let entry=sseRefs.get(sessionId);
      if(!entry){
        const source=new EventSource(`/naumi/harnesses/events?sessionId=${encodeURIComponent(sessionId)}`,{withCredentials:true});
        source.onmessage=e=>{
          try{handleSseEvent(sessionId,JSON.parse(e.data));}catch{}
        };
        entry={count:0,source};
        sseRefs.set(sessionId,entry);
      }
      entry.count++;
      let released=false;
      return ()=>{
        if(released)return;
        released=true;
        const cur=sseRefs.get(sessionId);
        if(!cur)return;
        cur.count--;
        if(cur.count<=0){
          try{cur.source.close();}catch{}
          sseRefs.delete(sessionId);
        }
      };
    },
    async load(sessionId='',{refresh=false}={}){
      if(inflight&&!refresh&&!sessionId)return inflight;
      state={...state,loading:true,error:''};
      emit();
      const job=(async()=>{
        try{
          const snap=await harnessApi.get(sessionId,{refresh});
          applySnapshot(snap,sessionId);
          return snap;
        }catch(err){
          state={...state,loading:false,error:harnessErrorLabel(err)};
          emit();
          throw err;
        }
      })();
      if(!sessionId)inflight=job.finally(()=>{inflight=null;});
      return job;
    },
    async probe(sessionId=''){
      state={...state,loading:true,error:''};
      emit();
      try{
        const snap=await harnessApi.probe(sessionId);
        applySnapshot(snap,sessionId);
        return snap;
      }catch(err){
        state={...state,loading:false,error:harnessErrorLabel(err)};
        emit();
        throw err;
      }
    },
    async saveShared(payload){
      const snap=await harnessApi.saveShared(payload);
      applySnapshot(snap);
      return snap;
    },
    async selectSession(sessionId,harnessId,{modelOverride,reasoningEffort,permissionOverride,authMode,resetRemoteSession}={}){
      const snap=await harnessApi.selectSession({
        sessionId,
        harnessId,
        ...(modelOverride!==undefined?{modelOverride}:{}),
        ...(reasoningEffort!==undefined?{reasoningEffort}:{}),
        ...(permissionOverride!==undefined?{permissionOverride}:{}),
        ...(authMode!==undefined?{authMode}:{}),
        ...(resetRemoteSession?{resetRemoteSession:true}:{}),
      });
      applySnapshot(snap,sessionId);
      return snap;
    },
    async saveHarness(payload){
      const snap=await harnessApi.saveHarness(payload);
      applySnapshot(snap);
      return snap;
    },
    async customAcp(payload){
      const snap=await harnessApi.customAcp(payload);
      applySnapshot(snap);
      return snap;
    },
    async replyInteraction(payload){
      return harnessApi.replyInteraction(payload);
    },
    async steer(sessionId,message){
      return harnessApi.steer({sessionId,message});
    },
    resolveForSession(sessionId){
      const binding=sessionId?state.sessionBindings[sessionId]:null;
      const harnessId=binding?.harnessId||state.defaultHarness||'naumi';
      const harness=state.harnesses.find(h=>h.id===harnessId)??state.harnesses[0]??{
        id:'naumi',name:'Naumi 原生',shortName:'Naumi',accent:'#4f46e5',installed:true,authMode:'shared',effectiveAuthMode:'shared',models:[],defaultEfforts:[],
      };
      return {
        harness,
        binding,
        activeTurn:sessionId?(state.activeTurnsBySession[sessionId]??null):null,
        interactions:sessionId?(state.interactionsBySession[sessionId]??[]):[],
        recentTurns:sessionId?(state.recentTurnsBySession[sessionId]??[]):[],
      };
    },
  };
  return singleton;
}

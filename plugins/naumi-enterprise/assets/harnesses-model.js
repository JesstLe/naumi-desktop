export const HARNESS_OPEN_EVENT='naumi:harness-open';
export const HARNESS_SHARED_MODAL_EVENT='naumi:harness-shared-modal';

export const PROTOCOL_OPTIONS=Object.freeze([
  {value:'auto',label:'自动适配（推荐 · 自动兼容 OpenAI / Anthropic / Responses / Gemini）'},
  {value:'openai-completions',label:'OpenAI Chat Completions (/v1/chat/completions)'},
  {value:'openai-responses',label:'OpenAI Responses (/v1/responses)'},
  {value:'anthropic-messages',label:'Anthropic Messages (/v1/messages)'},
  {value:'gemini',label:'Google Gemini (/v1beta/models)'},
]);

export const PERMISSION_OPTIONS=Object.freeze([
  {value:'follow-session',label:'跟随当前会话权限预设'},
  {value:'auto',label:'自动编辑放行（Accept Edits / Auto）'},
  {value:'bypass',label:'Bypass 全放行（跳过所有确认）'},
  {value:'plan',label:'只读规划（Plan / Read-only）'},
  {value:'supervised',label:'保守非交互（仅安全工具）'},
]);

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
};

export function harnessErrorLabel(err){
  if(!err)return '操作失败';
  if(err.code&&ERROR_LABELS[err.code])return ERROR_LABELS[err.code];
  return err.message||ERROR_LABELS[err.error]||'操作失败';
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
};

/**
 * Shared reactive store so composer pills (main chat + Side Chat), settings section, and quick modal stay in sync.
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
    harnesses:[],
    customAcpAgents:[],
    sessionBindings:{}, // sessionId -> { harnessId, modelOverride, remoteSessionId }
  };
  const listeners=new Set();
  const emit=()=>{for(const fn of listeners)fn();};
  const applySnapshot=(snap,sessionId='')=>{
    if(!snap||!snap.ok)return;
    const nextBindings={...state.sessionBindings};
    if(snap.session?.sessionId){
      nextBindings[snap.session.sessionId]=snap.session;
    }else if(sessionId){
      nextBindings[sessionId]={
        sessionId,
        harnessId:snap.defaultHarness||'naumi',
        modelOverride:'',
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
    };
    emit();
  };

  let inflight=null;
  singleton={
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    getSnapshot(){return state;},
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
    async selectSession(sessionId,harnessId,{modelOverride,resetRemoteSession}={}){
      const snap=await harnessApi.selectSession({
        sessionId,
        harnessId,
        ...(modelOverride!==undefined?{modelOverride}:{}),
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
    resolveForSession(sessionId){
      const binding=sessionId?state.sessionBindings[sessionId]:null;
      const harnessId=binding?.harnessId||state.defaultHarness||'naumi';
      const harness=state.harnesses.find(h=>h.id===harnessId)??state.harnesses[0]??{
        id:'naumi',name:'Naumi 原生',shortName:'Naumi',accent:'#4f46e5',installed:true,authMode:'shared',
      };
      return {harness,binding};
    },
  };
  return singleton;
}

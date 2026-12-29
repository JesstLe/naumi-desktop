/**
 * Client-side API helpers & view-model utilities for Naumi Skydive
 * (floating command bar + CUA safety takeover modes & emergency stop).
 */

export const SKYDIVE_OPEN_EVENT='naumi:skydive-toggle';

export const SKYDIVE_MODES=[
  {id:'bypass',label:'Bypass',danger:true,hint:'全放行模式：跳过所有步骤确认与高危快捷键拦截，并同步免审批权限（仍支持 Ctrl+Shift+Esc 急停与动鼠标暂停）'},
  {id:'drive',label:'接管',hint:'正常执行桌面键鼠操作，遇到高危快捷键仍会拦截确认'},
  {id:'confirm',label:'确认',hint:'每步操作前在屏幕高亮预演，等待放行后再执行'},
  {id:'guide',label:'引导',hint:'只在屏幕高亮标注目标位置，绝不抢占鼠标与键盘'},
];

async function jsonRequest(url,{method='GET',body,signal,fetcher=globalThis.fetch}={}){
  const res=await fetcher(url,{
    method,
    credentials:'same-origin',
    cache:'no-store',
    signal,
    headers:{
      'x-naumi-skydive':'1',
      ...(body!==undefined?{'Content-Type':'application/json'}:{}),
    },
    ...(body!==undefined?{body:JSON.stringify(body)}:{}),
  });
  let data=null;
  try{data=await res.json();}catch{}
  if(!res.ok){
    const err=new Error(data?.error||`HTTP_${res.status}`);
    err.status=res.status;
    err.code=data?.error;
    throw err;
  }
  return data;
}

export const skydiveApi={
  state:opts=>jsonRequest('/naumi/skydive',opts),
  setMode:(mode,opts)=>jsonRequest('/naumi/skydive/mode',{...opts,method:'POST',body:{mode}}),
  pause:(reason='user',opts)=>jsonRequest('/naumi/skydive/pause',{...opts,method:'POST',body:{reason}}),
  resume:opts=>jsonRequest('/naumi/skydive/resume',{...opts,method:'POST',body:{}}),
  confirm:(id,decision,opts)=>jsonRequest('/naumi/skydive/confirm',{...opts,method:'POST',body:{id,decision}}),
  dispatch:(payload,opts)=>jsonRequest('/naumi/skydive/dispatch',{...opts,method:'POST',body:payload}),
};

export function skydiveStatusText(st){
  if(!st)return '就绪 · 按 Alt+Space 随时唤起桌面悬浮指挥条';
  if(st.paused){
    if(st.pauseReason==='physical_input')return '检测到手动移动鼠标，已自动急停暂停接管';
    if(st.pauseReason==='hotkey')return '已通过快捷键急停 · 点击「恢复」继续';
    return '已急停暂停桌面接管 · 点击「恢复」继续';
  }
  if(st.pendingConfirm)return `等待确认：${st.pendingConfirm.summary}`;
  if(st.busy&&st.activeAction?.summary)return `执行中：${st.activeAction.summary}`;
  if(st.recentSteps?.[0]?.summary)return st.recentSteps[0].summary;
  if(st.mode==='bypass')return 'Bypass 全放行模式 · 跳过确认与高危拦截 · 随时按 Ctrl+Shift+Esc 急停';
  if(st.mode==='guide')return '屏幕引导模式 · 仅高亮指引，绝不抢占鼠标';
  if(st.mode==='confirm')return '逐步确认模式 · 每步点击前等待确认';
  return '就绪 · 直接对当前屏幕下发桌面操作指令';
}

export function skydiveErrorLabel(err){
  const code=err?.code??err?.message??'';
  const map={
    SKYDIVE_NO_TARGET_SESSION:'请先打开一个会话或创建主 Bot 后再下发桌面指令。',
    SKYDIVE_TARGET_UNAVAILABLE:'目标会话暂未就绪，请切换到对话或刷新后重试。',
    SKYDIVE_CONFIRM_NOT_FOUND:'该桌面操作确认已过期或已处理。',
    SKYDIVE_INVALID_MODE:'无效的桌面控制模式。',
  };
  return map[code]||'桌面控制请求未完成，请稍后重试。';
}

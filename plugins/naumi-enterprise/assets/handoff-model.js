/**
 * Client-side Structured Handoff helpers & event bus.
 */

export const HANDOFF_OPEN_EVENT='naumi:handoff-open';

export function openHandoffModal({sessionId='',title=''}={}){
  if(typeof window!=='undefined'){
    window.dispatchEvent(new CustomEvent(HANDOFF_OPEN_EVENT,{detail:{sessionId,title}}));
  }
}

export async function requestHandoffBrief({sessionId,mode='auto',focus=''},{fetcher=globalThis.fetch,signal}={}){
  const res=await fetcher('/naumi/handoff/prepare',{
    method:'POST',
    credentials:'same-origin',
    cache:'no-store',
    signal,
    headers:{
      'Content-Type':'application/json',
      'x-naumi-handoff':'1',
    },
    body:JSON.stringify({
      sessionId,
      mode,
      ...(focus?.trim()?{focus:focus.trim()}:{}),
    }),
  });
  let payload=null;
  try{payload=await res.json();}catch{}
  if(!res.ok){
    const err=new Error(payload?.error||`HTTP_${res.status}`);
    err.status=res.status;
    err.code=payload?.error;
    throw err;
  }
  return payload;
}

export function composeHandoffDeliveryMessage({brief='',sourceTitle='',extraNote=''}={}){
  const parts=[];
  parts.push(sourceTitle?`以下是来自「${sourceTitle}」的结构化任务交接，请直接承接继续推进：`:'以下是上一阶段的结构化任务交接，请直接承接继续推进：');
  parts.push('');
  parts.push(String(brief??'').trim());
  if(extraNote&&extraNote.trim()){
    parts.push('');
    parts.push(`补充要求：${extraNote.trim()}`);
  }
  return parts.join('\n').trim();
}

export function handoffErrorLabel(error){
  const code=error?.code??error?.message??'';
  if(code==='HANDOFF_SESSION_NOT_FOUND')return '未找到源会话记录，请刷新后重试。';
  if(code==='HANDOFF_SAME_ORIGIN_REQUIRED')return '请求来源校验未通过，请刷新页面重试。';
  if(code==='HANDOFF_INVALID_REQUEST')return '交接参数不合法。';
  return '交接整理暂不可用，你可以直接手动编辑交接内容。';
}

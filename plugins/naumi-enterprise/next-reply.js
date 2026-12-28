import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {BlockAssembler,createUserMessage} from '@deepseek-ai/dsh-llm';
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths';

const OSC_SEQUENCE=/(?:\u001B\]|\u009D)(?:(?!\u0007|\u001B\\)[\s\S])*(?:\u0007|\u001B\\|$)/gu;
const CSI_SEQUENCE=/(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/gu;
const ESC_SEQUENCE=/\u001B[@-_]/gu;
const CONTROL_CHAR=/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;
const DIRECTIONAL_CHAR=/[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu;
const THINK_BLOCK=/<think>[\s\S]*?<\/think>/giu;
const UNCLOSED_THINK=/<think>[\s\S]*$/iu;
const META_PREFIX=/^(?:(?:以下是|这里有|建议|候选|推荐|你可以|接下来可以|Here are|Suggested|Next |Follow-?ups?|Candidates?).*[:：]$|(?:以下是|这里有|建议(?:你)?(?:下一[句步轮]|回复|提问)|候选(?:回复|问题|建议)?|推荐(?:回复|提问)|你可以(?:问|说|回复)|Here are|Suggested|Next (?:messages?|replies|prompts?|questions?)|Follow-?ups?|Candidates?)\s*$)/iu;
const ASSISTANT_VOICE=/^(?:好的，?我(?:来|马上|现在)?(?:帮你|为你|给你)|当然，?我(?:来|可以)|没问题，?我(?:来|马上)|Sure,?\s+I(?:'ll| can| will)|I(?:'d| would) be happy to|Let me help you)/iu;

const DEFAULT_TIMEOUT_MS=12000;
const DEFAULT_MAX_CONCURRENT=2;
const DEFAULT_MAX_INPUT_BYTES=6000;
const DEFAULT_MAX_OUTPUT_TOKENS=256;
const DEFAULT_MAX_CANDIDATES=3;
const MAX_CANDIDATE_CHARS=96;
const MAX_CACHE_ENTRIES=128;

const sessionIdSchema=z.string().trim().min(1).max(200);
const roomIdSchema=z.uuid();
const postBodySchema=z.discriminatedUnion('action',[
  z.object({action:z.literal('refresh'),sessionId:sessionIdSchema.optional(),roomId:roomIdSchema.optional()}).strict(),
  z.object({action:z.literal('dismiss'),sessionId:sessionIdSchema.optional(),roomId:roomIdSchema.optional(),turnKey:z.string().min(1).max(200)}).strict(),
]).refine(v=>Boolean(v.sessionId)!==Boolean(v.roomId),{message:'NEXT_REPLY_TARGET_REQUIRED'});
const settingsBodySchema=z.object({enabled:z.boolean()}).strict();

export function cleanText(input){
  return String(input??'')
    .replace(OSC_SEQUENCE,'')
    .replace(CSI_SEQUENCE,'')
    .replace(ESC_SEQUENCE,'')
    .replace(CONTROL_CHAR,'')
    .replace(DIRECTIONAL_CHAR,'')
    .replace(/\s+/gu,' ')
    .trim();
}

function truncateUtf8(input,maxBytes){
  if(Buffer.byteLength(input,'utf8')<=maxBytes)return input;
  let used=0,out='';
  for(const ch of input){
    const bytes=Buffer.byteLength(ch,'utf8');
    if(used+bytes>maxBytes)break;
    out+=ch;
    used+=bytes;
  }
  return out.trimEnd();
}

function truncateChars(input,maxChars){
  const chars=[...input];
  return chars.length>maxChars?chars.slice(0,maxChars).join('').trimEnd():input;
}

const turnEndReasonKind=reason=>typeof reason==='string'?reason:typeof reason?.kind==='string'?reason.kind:null;

function textFromBlocks(blocks){
  if(!Array.isArray(blocks))return '';
  const parts=[];
  for(const block of blocks){
    if(block?.type==='text'&&typeof block.text==='string'&&block.text.trim())parts.push(block.text.trim());
  }
  return parts.join('\n').trim();
}

/**
 * Extract bounded, clean recent dialogue turns from a live DSH session event log.
 * Never returns raw secrets, images, or full tool payloads.
 */
export function extractSessionContext(events,{maxTurns=6,maxBytes=DEFAULT_MAX_INPUT_BYTES}={}){
  if(!Array.isArray(events)||!events.length)return null;
  let lastTurnEnd=null;
  const turns=[];
  let currentTurn=null;
  for(const event of events){
    if(!event||typeof event!=='object')continue;
    if(event.type==='user/message'){
      if(event.data?.source?.kind!=='user')continue;
      const text=cleanText(textFromBlocks(event.data?.content));
      if(!text)continue;
      turns.push({role:'user',seq:event.seq,text});
      currentTurn=null;
    }else if(event.type==='assistant/message'){
      if(event.data?.interrupted)continue;
      const msg=event.data?.message;
      const text=cleanText(textFromBlocks(msg?.content));
      const toolCalls=Array.isArray(msg?.content)
        ?msg.content.filter(b=>b?.type==='tool-call'&&typeof b.name==='string').map(b=>b.name)
        :[];
      if(!text&&!toolCalls.length)continue;
      if(currentTurn&&currentTurn.role==='assistant'&&currentTurn.turn===event.data?.turn){
        if(text)currentTurn.text=currentTurn.text?`${currentTurn.text}\n${text}`:text;
        for(const name of toolCalls)if(!currentTurn.tools.includes(name))currentTurn.tools.push(name);
        currentTurn.seq=event.seq;
      }else{
        currentTurn={role:'assistant',turn:event.data?.turn??null,seq:event.seq,text,tools:[...new Set(toolCalls)]};
        turns.push(currentTurn);
      }
    }else if(event.type==='turn/end'){
      lastTurnEnd={seq:event.seq,turn:event.data?.turn??null,reason:turnEndReasonKind(event.data?.reason)};
    }
  }
  const hasUser=turns.some(t=>t.role==='user');
  const lastAssistant=[...turns].reverse().find(t=>t.role==='assistant'&&t.text);
  if(!hasUser||!lastAssistant)return null;
  // Require the latest turn to end with an assistant message rather than an unanswered user prompt.
  const lastTurn=turns.at(-1);
  if(!lastTurn||lastTurn.role!=='assistant'||!lastTurn.text)return null;
  const recent=turns.slice(-maxTurns*2);
  const formatted=[];
  let budget=maxBytes;
  for(let i=recent.length-1;i>=0;i--){
    const item=recent[i];
    const perItemCap=i===recent.length-1?Math.min(2200,budget):Math.min(1200,budget);
    if(perItemCap<80)break;
    const text=truncateUtf8(item.text,perItemCap);
    if(!text)continue;
    const entry={role:item.role,text,...item.tools?.length?{tools:item.tools.slice(0,6)}:{}};
    const cost=Buffer.byteLength(JSON.stringify(entry),'utf8')+4;
    if(cost>budget&&formatted.length>0)break;
    formatted.unshift(entry);
    budget=Math.max(0,budget-cost);
  }
  if(!formatted.length)return null;
  const turnKey=`seq:${lastTurnEnd?.seq??lastAssistant.seq}:${lastAssistant.seq}`;
  return {scope:'session',turnKey,messages:formatted,lastTurnReason:lastTurnEnd?.reason??null};
}

/**
 * Extract bounded recent timeline from a Naumi BotGroup room.
 */
export function extractGroupContext(roomData,bots,{maxPosts=5,maxBytes=DEFAULT_MAX_INPUT_BYTES}={}){
  if(!roomData?.room||!Array.isArray(roomData.posts)||!roomData.posts.length)return null;
  const botMap=new Map((bots??[]).map(b=>[b.id,b]));
  const members=(roomData.room.members??[])
    .map(m=>botMap.get(m.botId))
    .filter(b=>b&&b.status==='active')
    .map(b=>b.name);
  const recentPosts=roomData.posts.slice(-maxPosts);
  const lastPost=recentPosts.at(-1);
  if(!lastPost)return null;
  const replies=Array.isArray(lastPost.replies)?lastPost.replies:[];
  const anyActive=replies.some(r=>['queued','starting','sent'].includes(r.state));
  const completedReplies=replies.filter(r=>r.state==='completed'&&cleanText(r.text));
  if(anyActive||!completedReplies.length)return null;

  const entries=[];
  for(const post of recentPosts){
    const userText=cleanText(post.text);
    if(userText)entries.push({role:'user',text:userText});
    for(const reply of post.replies??[]){
      if(reply.state!=='completed')continue;
      const text=cleanText(reply.text);
      if(!text)continue;
      const speaker=botMap.get(reply.botId)?.name??'成员';
      entries.push({role:'assistant',speaker,text});
    }
  }
  if(!entries.length||entries.at(-1).role!=='assistant')return null;
  const formatted=[];
  let budget=maxBytes;
  for(let i=entries.length-1;i>=0;i--){
    const item=entries[i];
    const cap=i===entries.length-1?Math.min(2000,budget):Math.min(1000,budget);
    if(cap<80)break;
    const text=truncateUtf8(item.text,cap);
    if(!text)continue;
    const entry={role:item.role,...item.speaker?{speaker:item.speaker}:{},text};
    const cost=Buffer.byteLength(JSON.stringify(entry),'utf8')+4;
    if(cost>budget&&formatted.length>0)break;
    formatted.unshift(entry);
    budget=Math.max(0,budget-cost);
  }
  if(!formatted.length)return null;
  const replyStamp=completedReplies.map(r=>`${r.id}:${r.updatedAt??r.state}`).join(',');
  const turnKey=`room:${roomData.room.id}:post:${lastPost.seq}:${replyStamp}`;
  return {
    scope:'room',
    turnKey,
    roomName:cleanText(roomData.room.name),
    members,
    messages:formatted,
  };
}

/**
 * Parse and sanitize 1..N predicted next-user-message candidates from raw model output.
 */
export function parsePredictionCandidates(rawText,{maxCandidates=DEFAULT_MAX_CANDIDATES,maxChars=MAX_CANDIDATE_CHARS}={}){
  if(typeof rawText!=='string'||!rawText.trim())return [];
  let text=rawText
    .replace(THINK_BLOCK,'')
    .replace(UNCLOSED_THINK,'')
    .replace(OSC_SEQUENCE,'')
    .replace(CSI_SEQUENCE,'')
    .replace(ESC_SEQUENCE,'')
    .replace(CONTROL_CHAR,'')
    .replace(DIRECTIONAL_CHAR,'')
    .trim();
  const fenced=text.match(/```(?:json)?\s*([\s\S]*?)```/iu);
  if(fenced?.[1])text=fenced[1].trim();

  let rawItems=null;
  const tryJson=input=>{
    try{
      const parsed=JSON.parse(input);
      if(Array.isArray(parsed))return parsed;
      if(parsed&&typeof parsed==='object'){
        const list=parsed.candidates??parsed.suggestions??parsed.replies??parsed.items;
        if(Array.isArray(list))return list;
      }
    }catch{}
    return null;
  };
  rawItems=tryJson(text);
  if(!rawItems){
    const start=text.indexOf('['),end=text.lastIndexOf(']');
    if(start>=0&&end>start)rawItems=tryJson(text.slice(start,end+1));
  }
  if(!rawItems){
    rawItems=text
      .split(/\r?\n/u)
      .map(line=>line.trim())
      .filter(Boolean)
      .map(line=>line.replace(/^(?:[-*•·]|\d+[.)、]|\(\d+\)|\[?\d+\]?)\s*/u,''))
      .filter(line=>line&&!META_PREFIX.test(line));
  }

  const seen=new Set();
  const out=[];
  for(const item of rawItems){
    const raw=typeof item==='string'?item:typeof item?.text==='string'?item.text:typeof item?.prompt==='string'?item.prompt:'';
    if(!raw)continue;
    let value=cleanText(raw)
      .replace(/^["'“‘「『`]+|["'”’」』`]+$/gu,'')
      .replace(/^(?:[-*•·]|\d+[.)、])\s*/u,'')
      .trim();
    if(!value||META_PREFIX.test(value)||ASSISTANT_VOICE.test(value))continue;
    value=truncateChars(value,maxChars);
    if([...value].length<2)continue;
    const norm=value.toLocaleLowerCase();
    if(seen.has(norm))continue;
    seen.add(norm);
    out.push({id:`c-${out.length+1}`,text:value});
    if(out.length>=maxCandidates)break;
  }
  return out;
}

export function buildPredictionPrompt(context){
  const isGroup=context.scope==='room';
  const system=[
    'You predict what the human user is most likely to type next into the chat input box.',
    'Return ONLY a valid JSON array of 1 to 3 short strings, ranked most likely first, e.g. ["...", "..."].',
    'Write strictly from the USER\'s first-person perspective (what the user will send next), NEVER from the assistant\'s perspective.',
    'Match the language used by the user in the conversation.',
    'Ground every candidate directly in the latest assistant response: answer open questions, approve/execute a proposed next step, request a concrete detail/verification, or ask for the natural next deliverable.',
    'Keep each candidate concise and scannable on a single line (ideally 8-28 CJK characters or 4-14 English words, no markdown, no numbering, no quotes, no explanation).',
    'Avoid empty filler like "谢谢" or "好的" unless the assistant explicitly asked for a yes/no confirmation.',
    ...isGroup&&context.members?.length?[
      `This is a group chat ("${context.roomName}") with active members: ${context.members.join(', ')}. You may optionally prefix a candidate with "@成员名 " when naturally addressing a specific member.`
    ]:[],
    'If no helpful next message can be inferred, return [].',
  ].join('\n');

  const payload=isGroup
    ?{group:context.roomName,members:context.members,recentMessages:context.messages}
    :{recentMessages:context.messages};
  const input=`Predict 1 to 3 likely next user messages from this recent conversation JSON:\n${JSON.stringify(payload)}`;
  return {system,input};
}

/**
 * Account-local preference store for automatic next-reply prediction.
 */
export class NextReplySettingsStore{
  constructor(file){
    this.file=file;
    this.value={version:1,enabled:true};
    this.load();
  }
  load(){
    if(!this.file)return;
    try{
      if(!fs.existsSync(this.file))return;
      const st=fs.lstatSync(this.file);
      if(st.isSymbolicLink()||!st.isFile()||st.size>8192)return;
      const parsed=JSON.parse(fs.readFileSync(this.file,'utf8'));
      if(typeof parsed?.enabled==='boolean')this.value={version:1,enabled:parsed.enabled};
    }catch{}
  }
  get(){return {enabled:this.value.enabled};}
  set(enabled){
    const next={version:1,enabled:Boolean(enabled)};
    if(this.file){
      const dir=path.dirname(this.file);
      fs.mkdirSync(dir,{recursive:true});
      const temp=`${this.file}.${randomUUID()}.tmp`;
      try{
        fs.writeFileSync(temp,JSON.stringify(next,null,2)+'\n',{flag:'wx',mode:0o600});
        fs.renameSync(temp,this.file);
      }finally{
        if(fs.existsSync(temp))try{fs.unlinkSync(temp);}catch{}
      }
    }
    this.value=next;
    return this.get();
  }
}

const selectLowestReasoningEffort=model=>model?.reasoning?.efforts?.[0]?.id;
const isUnconfiguredRoute=route=>!route||!route.provider||!route.model||(route.provider==='naumi-custom'&&route.model==='configure-model');

export class NextReplyService{
  constructor(ctx,{settingsStore,getBots=()=>null,timeoutMs=DEFAULT_TIMEOUT_MS,maxConcurrent=DEFAULT_MAX_CONCURRENT,maxOutputTokens=DEFAULT_MAX_OUTPUT_TOKENS,autoDelayMs=80}={}){
    this.ctx=ctx;
    this.settings=settingsStore??new NextReplySettingsStore(null);
    this.getBots=getBots;
    this.timeoutMs=timeoutMs;
    this.maxConcurrent=maxConcurrent;
    this.maxOutputTokens=maxOutputTokens;
    this.autoDelayMs=autoDelayMs;
    this.entries=new Map();
    this.active=new Map();
    this.pendingTimers=new Map();
    this.queue=[];
    this.runningCount=0;
    this.closed=false;
    this.lifetime=new AbortController();
    this.inFlight=new Set();
  }

  getSettings(){return this.settings.get();}

  setEnabled(enabled){
    const next=this.settings.set(enabled);
    if(!next.enabled){
      for(const key of [...this.pendingTimers.keys(),...this.active.keys()])this.abortKey(key,'NEXT_REPLY_DISABLED');
      this.queue.length=0;
      for(const [key,entry] of this.entries){
        if(entry.status==='pending'){
          this.entries.set(key,{...entry,status:'disabled',candidates:[],updatedAt:new Date().toISOString()});
        }
      }
    }
    return next;
  }

  touchCache(key,value){
    if(this.entries.has(key))this.entries.delete(key);
    this.entries.set(key,value);
    while(this.entries.size>MAX_CACHE_ENTRIES){
      const oldest=this.entries.keys().next().value;
      if(oldest===key)break;
      if(!this.active.has(oldest))this.entries.delete(oldest);
      else break;
    }
  }

  stateFor(scope,id){
    const key=`${scope}:${id}`;
    const enabled=this.settings.get().enabled;
    const entry=this.entries.get(key);
    if(!enabled){
      return {enabled:false,scope,key:id,turnKey:entry?.turnKey??null,status:'disabled',candidates:[],updatedAt:entry?.updatedAt??null};
    }
    if(!entry){
      return {enabled:true,scope,key:id,turnKey:null,status:'idle',candidates:[],updatedAt:null};
    }
    return {
      enabled:true,
      scope,
      key:id,
      turnKey:entry.turnKey,
      status:entry.dismissed?'idle':entry.status,
      candidates:entry.dismissed?[]:entry.candidates,
      dismissed:Boolean(entry.dismissed),
      updatedAt:entry.updatedAt,
    };
  }

  dismiss(scope,id,turnKey){
    const key=`${scope}:${id}`;
    const entry=this.entries.get(key);
    if(entry&&entry.turnKey===turnKey){
      this.touchCache(key,{...entry,dismissed:true,updatedAt:new Date().toISOString()});
    }else if(!entry){
      this.touchCache(key,{scope,id,turnKey,status:'idle',candidates:[],dismissed:true,revision:1,updatedAt:new Date().toISOString()});
    }
    return this.stateFor(scope,id);
  }

  clearForNewTurn(scope,id){
    const key=`${scope}:${id}`;
    this.abortKey(key,'NEXT_REPLY_SUPERSEDED');
    const prev=this.entries.get(key);
    const revision=(prev?.revision??0)+1;
    this.touchCache(key,{scope,id,turnKey:null,status:'idle',candidates:[],dismissed:false,revision,updatedAt:new Date().toISOString()});
  }

  disposeSession(sessionId){
    const key=`session:${sessionId}`;
    this.abortKey(key,'NEXT_REPLY_SESSION_DISPOSED');
    this.entries.delete(key);
  }

  abortKey(key,reason){
    const timer=this.pendingTimers.get(key);
    if(timer){
      clearTimeout(timer);
      this.pendingTimers.delete(key);
    }
    const active=this.active.get(key);
    if(active){
      this.active.delete(key);
      active.controller.abort(new Error(reason));
    }
    for(let i=this.queue.length-1;i>=0;i--){
      if(this.queue[i].key===key){
        const item=this.queue.splice(i,1)[0];
        item.controller.abort(new Error(reason));
      }
    }
  }

  isEligibleAutoSession(session){
    if(!session||this.closed)return false;
    if(session.header?.origin==='subagent')return false;
    if((session.header?.delegationDepth??0)>0)return false;
    const bots=this.getBots?.();
    if(bots?.directory?.groupSessionOwner?.(session.id))return false;
    try{
      const tasks=bots?.getTasks?.()?.store?.read?.()?.tasks??[];
      if(tasks.some(t=>t.targetSessionId===session.id))return false;
    }catch{}
    return true;
  }

  resolveRoute(session){
    const candidates=[];
    const headerConfig=session?.requestHeader?.()?.config;
    if(headerConfig?.provider&&headerConfig?.model)candidates.push({provider:headerConfig.provider,model:headerConfig.model});
    try{
      const agent=session?.id?this.ctx.get?.('agents')?.get?.(session.id):null;
      const current=agent?.model?.current?.();
      if(current?.provider&&current?.model)candidates.push({provider:current.provider,model:current.model});
    }catch{}
    try{
      const def=this.ctx.get?.('agentDefaultModel')?.currentSelection?.();
      if(def?.provider&&def?.model)candidates.push({provider:def.provider,model:def.model});
    }catch{}

    const managed=this.ctx.get?.('naumiBundledModels')??this.ctx.get?.('naumiAccountModels');
    const policy=this.ctx.get?.('naumiModelPolicy');

    for(const raw of candidates){
      if(isUnconfiguredRoute(raw))continue;
      if(managed){
        if(managed.allowed(raw))return {provider:raw.provider,model:raw.model};
        const resolved=managed.resolveSelection?.(raw);
        if(resolved&&!isUnconfiguredRoute(resolved)&&managed.allowed(resolved))return {provider:resolved.provider,model:resolved.model};
        continue;
      }
      if(policy){
        if(!policy.state?.ready)return null;
        if(policy.allowed(raw))return {provider:raw.provider,model:raw.model};
        const remapped=policy.remap?.(raw);
        if(remapped&&!isUnconfiguredRoute(remapped)&&policy.allowed(remapped))return {provider:remapped.provider,model:remapped.model};
        continue;
      }
      return {provider:raw.provider,model:raw.model};
    }

    if(managed){
      const first=managed.value?.routes?.[0];
      if(first?.provider&&first?.model?.id)return {provider:first.provider,model:first.model.id};
    }
    if(policy?.state?.ready&&policy.defaultSelection&&!isUnconfiguredRoute(policy.defaultSelection)){
      return {provider:policy.defaultSelection.provider,model:policy.defaultSelection.model};
    }
    return null;
  }

  triggerSession(session,{force=false}={}){
    if(this.closed)return this.stateFor('session',session?.id??'');
    if(!this.settings.get().enabled)return this.stateFor('session',session.id);
    if(!force&&!this.isEligibleAutoSession(session))return this.stateFor('session',session.id);
    const context=extractSessionContext(session.snapshotEvents());
    if(!context)return this.stateFor('session',session.id);
    if(!force&&context.lastTurnReason&&context.lastTurnReason!=='completed')return this.stateFor('session',session.id);
    const route=this.resolveRoute(session);
    if(!route){
      const key=`session:${session.id}`;
      const prev=this.entries.get(key);
      this.touchCache(key,{scope:'session',id:session.id,turnKey:context.turnKey,status:'unavailable',candidates:[],dismissed:false,revision:(prev?.revision??0)+1,updatedAt:new Date().toISOString()});
      return this.stateFor('session',session.id);
    }
    return this.schedule({scope:'session',id:session.id,sessionId:session.id,context,route,force});
  }

  triggerGroup(roomId,{force=false}={}){
    if(this.closed)return this.stateFor('room',roomId);
    if(!this.settings.get().enabled)return this.stateFor('room',roomId);
    const bots=this.getBots?.();
    const groups=bots?.getGroups?.();
    if(!groups)return this.stateFor('room',roomId);
    let roomData;
    try{roomData=groups.read(roomId);}catch{return this.stateFor('room',roomId);}
    const botList=bots.directory?.list?.()?.bots??[];
    const context=extractGroupContext(roomData,botList);
    if(!context)return this.stateFor('room',roomId);
    // Find an active member session to read its model route, falling back to default selection.
    let routeSession=null;
    const sessions=this.ctx.get?.('sessions');
    for(const m of roomData.room.members??[]){
      const s=sessions?.get?.(m.sessionId);
      if(s?.requestHeader?.()?.config){routeSession=s;break;}
      if(s&&!routeSession)routeSession=s;
    }
    const route=this.resolveRoute(routeSession);
    if(!route){
      const key=`room:${roomId}`;
      const prev=this.entries.get(key);
      this.touchCache(key,{scope:'room',id:roomId,turnKey:context.turnKey,status:'unavailable',candidates:[],dismissed:false,revision:(prev?.revision??0)+1,updatedAt:new Date().toISOString()});
      return this.stateFor('room',roomId);
    }
    return this.schedule({scope:'room',id:roomId,sessionId:routeSession?.id??roomId,context,route,force});
  }

  schedule({scope,id,sessionId,context,route,force}){
    const key=`${scope}:${id}`;
    const existing=this.entries.get(key);
    if(!force&&existing&&existing.turnKey===context.turnKey&&['pending','ready'].includes(existing.status)){
      return this.stateFor(scope,id);
    }
    this.abortKey(key,'NEXT_REPLY_RESCHEDULED');
    const revision=(existing?.revision??0)+1;
    const controller=new AbortController();
    this.touchCache(key,{
      scope,
      id,
      turnKey:context.turnKey,
      status:'pending',
      candidates:force?(existing?.candidates??[]):[],
      dismissed:false,
      revision,
      updatedAt:new Date().toISOString(),
    });
    const job={key,scope,id,sessionId,context,route,revision,controller};
    const enqueue=()=>{
      this.pendingTimers.delete(key);
      if(this.closed||controller.signal.aborted)return;
      const cur=this.entries.get(key);
      if(!cur||cur.revision!==revision||!this.settings.get().enabled)return;
      this.queue.push(job);
      this.pump();
    };
    if(!force&&this.autoDelayMs>0){
      const timer=setTimeout(enqueue,this.autoDelayMs);
      timer.unref?.();
      this.pendingTimers.set(key,timer);
    }else{
      enqueue();
    }
    return this.stateFor(scope,id);
  }

  pump(){
    while(!this.closed&&this.runningCount<this.maxConcurrent&&this.queue.length>0){
      const job=this.queue.shift();
      if(!job||job.controller.signal.aborted)continue;
      const current=this.entries.get(job.key);
      if(!current||current.revision!==job.revision)continue;
      this.runningCount++;
      this.active.set(job.key,job);
      const task=this.execute(job).finally(()=>{
        if(this.active.get(job.key)===job)this.active.delete(job.key);
        this.runningCount=Math.max(0,this.runningCount-1);
        this.pump();
      });
      this.inFlight.add(task);
      task.finally(()=>this.inFlight.delete(task));
    }
  }

  async execute(job){
    const llm=this.ctx.get?.('llm');
    if(!llm?.prepareCall){
      this.commit(job,'unavailable',[]);
      return;
    }
    const timeout=AbortSignal.timeout(this.timeoutMs);
    const signal=AbortSignal.any([job.controller.signal,this.lifetime.signal,timeout]);
    try{
      signal.throwIfAborted();
      const {system,input}=buildPredictionPrompt(job.context);
      const messages=[createUserMessage({
        content:[{type:'text',text:input}],
        source:{kind:'naumi-next-reply'},
      })];
      const call=await llm.prepareCall(
        {provider:job.route.provider,model:job.route.model,maxTokens:this.maxOutputTokens},
        signal,
        (controls,model)=>{
          const effort=selectLowestReasoningEffort(model);
          return {...controls,...effort===undefined?{}:{reasoningEffort:effort}};
        }
      );
      signal.throwIfAborted();
      const options={
        ...call.config,
        messages,
        system,
        sessionId:job.sessionId,
        purpose:'next-reply-prediction',
        signal,
      };
      const assembler=new BlockAssembler();
      for await(const chunk of call.stream(options)){
        signal.throwIfAborted();
        assembler.push(chunk);
      }
      signal.throwIfAborted();
      const finish=assembler.finish;
      if(finish?.kind==='error'||finish?.kind==='aborted'){
        this.commit(job,'error',[]);
        return;
      }
      const rawText=assembler.blocks().filter(b=>b.type==='text').map(b=>b.text).join('\n');
      const candidates=parsePredictionCandidates(rawText);
      this.commit(job,candidates.length?'ready':'idle',candidates);
    }catch{
      if(job.controller.signal.aborted||this.lifetime.signal.aborted)return;
      this.commit(job,'error',[]);
    }
  }

  commit(job,status,candidates){
    if(this.closed||job.controller.signal.aborted)return;
    const current=this.entries.get(job.key);
    if(!current||current.revision!==job.revision)return;
    if(!this.settings.get().enabled){
      this.touchCache(job.key,{...current,status:'disabled',candidates:[],updatedAt:new Date().toISOString()});
      return;
    }
    this.touchCache(job.key,{
      ...current,
      status,
      candidates,
      updatedAt:new Date().toISOString(),
    });
  }

  async close(){
    this.closed=true;
    this.lifetime.abort(new Error('NEXT_REPLY_SERVICE_CLOSED'));
    for(const key of [...this.pendingTimers.keys(),...this.active.keys()])this.abortKey(key,'NEXT_REPLY_SERVICE_CLOSED');
    this.queue.length=0;
    while(this.inFlight.size>0)await Promise.allSettled([...this.inFlight]);
    this.entries.clear();
  }
}

export function installNextReply(ctx,{getBots=()=>null,home=process.env.DSH_HOME,timeoutMs=DEFAULT_TIMEOUT_MS,maxConcurrent=DEFAULT_MAX_CONCURRENT}={}){
  return ctx.inject(['webServer','connection','sessions'],scope=>{
    let settingsFile=null;
    try{
      const baseHome=home||resolveDshHome();
      if(baseHome)settingsFile=path.join(baseHome,'naumi','next-reply-settings.json');
    }catch{}
    const settingsStore=new NextReplySettingsStore(settingsFile);
    const service=new NextReplyService(scope,{settingsStore,getBots,timeoutMs,maxConcurrent});
    scope.provide?.('naumiNextReply',service);

    const handleGroupMemberTurnEnd=sessionId=>{
      const bots=getBots?.();
      const groups=bots?.getGroups?.();
      const member=groups?.store?.member?.(sessionId);
      if(!member?.roomId)return false;
      // Group reply persistence settles asynchronously inside BotGroupService.kick();
      // schedule a short deferred check so completed reply text is already recorded.
      const timer=setTimeout(()=>{
        if(!service.closed)service.triggerGroup(member.roomId);
      },120);
      timer.unref?.();
      return true;
    };

    scope.on('session/event',(session,event)=>{
      if(!session||!event)return;
      if(event.type==='turn/start'){
        service.clearForNewTurn('session',session.id);
        const member=getBots?.()?.getGroups?.()?.store?.member?.(session.id);
        if(member?.roomId)service.clearForNewTurn('room',member.roomId);
        return;
      }
      if(event.type==='user/message'&&event.data?.source?.kind==='user'){
        service.clearForNewTurn('session',session.id);
        return;
      }
      if(event.type==='turn/end'){
        if(turnEndReasonKind(event.data?.reason)!=='completed')return;
        if(handleGroupMemberTurnEnd(session.id))return;
        service.triggerSession(session);
      }
    });

    scope.on('agent/status',({agent,status})=>{
      if(status==='idle'&&agent?.id)handleGroupMemberTurnEnd(agent.id);
    });

    scope.on('session/disposed',session=>{
      if(session?.id)service.disposeSession(session.id);
    });

    const admitOwner=(req,res)=>{
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('X-Naumi-Next-Reply','1');
      const admission=scope.connection.admit(req);
      if('rejection'in admission){res.writeHead(admission.rejection).end();return false;}
      if(admission.peer.principal.kind!=='owner'){res.writeHead(403).end();return false;}
      res.setHeader('Content-Type','application/json; charset=utf-8');
      return true;
    };

    const verifySameOrigin=req=>req.headers['x-naumi-next-reply']==='1'&&(!req.headers.origin||[`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin));

    const readJson=async req=>{
      let bytes=0;
      const chunks=[];
      for await(const chunk of req){
        bytes+=chunk.length;
        if(bytes>16384)throw Object.assign(new Error('NEXT_REPLY_BODY_TOO_LARGE'),{status:413});
        chunks.push(chunk);
      }
      try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
      catch{throw Object.assign(new Error('NEXT_REPLY_INVALID_JSON'),{status:400});}
    };

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/next-reply',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(status,body)=>{if(!res.destroyed)res.writeHead(status).end(JSON.stringify(body));};
      try{
        if(req.method==='GET'){
          const query=new URL(req.url??'/','http://localhost').searchParams;
          const sessionId=query.get('sessionId');
          const roomId=query.get('roomId');
          if((sessionId&&roomId)||(!sessionId&&!roomId)){send(400,{error:'NEXT_REPLY_TARGET_REQUIRED'});return;}
          if(sessionId){
            if(!sessionIdSchema.safeParse(sessionId).success){send(400,{error:'NEXT_REPLY_INVALID_SESSION'});return;}
            send(200,service.stateFor('session',sessionId));
            return;
          }
          if(!roomIdSchema.safeParse(roomId).success){send(400,{error:'NEXT_REPLY_INVALID_ROOM'});return;}
          send(200,service.stateFor('room',roomId));
          return;
        }
        if(req.method!=='POST'){res.setHeader('Allow','GET, POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'NEXT_REPLY_SAME_ORIGIN_REQUIRED'});return;}
        const body=await readJson(req);
        const parsed=postBodySchema.safeParse(body);
        if(!parsed.success){send(400,{error:'NEXT_REPLY_INVALID_REQUEST'});return;}
        const input=parsed.data;
        if(input.action==='dismiss'){
          const scopeKind=input.sessionId?'session':'room';
          send(200,service.dismiss(scopeKind,input.sessionId??input.roomId,input.turnKey));
          return;
        }
        if(input.sessionId){
          const session=scope.sessions.get(input.sessionId);
          if(!session){send(404,{error:'NEXT_REPLY_SESSION_NOT_FOUND'});return;}
          send(200,service.triggerSession(session,{force:true}));
          return;
        }
        send(200,service.triggerGroup(input.roomId,{force:true}));
      }catch(error){
        send(error?.status??500,{error:error?.message??'NEXT_REPLY_UNAVAILABLE'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/next-reply/settings',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(status,body)=>{if(!res.destroyed)res.writeHead(status).end(JSON.stringify(body));};
      try{
        if(req.method==='GET'){send(200,service.getSettings());return;}
        if(req.method!=='POST'){res.setHeader('Allow','GET, POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'NEXT_REPLY_SAME_ORIGIN_REQUIRED'});return;}
        const body=await readJson(req);
        const parsed=settingsBodySchema.safeParse(body);
        if(!parsed.success){send(400,{error:'NEXT_REPLY_INVALID_REQUEST'});return;}
        send(200,service.setEnabled(parsed.data.enabled));
      }catch(error){
        send(error?.status??500,{error:error?.message??'NEXT_REPLY_UNAVAILABLE'});
      }
    }}));

    scope.effect(()=>()=>service.close());
  });
}

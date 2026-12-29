import {z} from 'zod';
import {BlockAssembler,createUserMessage} from '@deepseek-ai/dsh-llm';

function selectLowestReasoningEffort(model){
  const nativeEfforts=Array.isArray(model?.reasoning?.efforts)?model.reasoning.efforts.map(e=>e?.id).filter(Boolean):[];
  const legacyEfforts=Array.isArray(model?.reasoningEfforts)?model.reasoningEfforts:[];
  const efforts=nativeEfforts.length?nativeEfforts:legacyEfforts;
  if(!efforts.length)return undefined;
  return ['off','none','minimal','low'].find(e=>efforts.includes(e))??efforts[0];
}

const MAX_BODY_BYTES=16384;
const MAX_PROMPT_BYTES=14000;
const MAX_OUTPUT_TOKENS=1024;
const DEFAULT_TIMEOUT_MS=15000;

const THINK_BLOCK=/<think>[\s\S]*?<\/think>/giu;
const UNCLOSED_THINK=/<think>[\s\S]*$/iu;
const CONTROL_CHAR=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu;

const sessionIdSchema=z.string().trim().min(1).max(200);
const prepareBodySchema=z.object({
  sessionId:sessionIdSchema,
  mode:z.enum(['auto','fast']).optional().default('auto'),
  focus:z.string().max(400).optional(),
}).strict();

function cleanText(raw){
  if(typeof raw!=='string')return '';
  return raw
    .replace(THINK_BLOCK,'')
    .replace(UNCLOSED_THINK,'')
    .replace(CONTROL_CHAR,'')
    .replace(/\r\n/g,'\n')
    .trim();
}

function truncateChars(text,max){
  const chars=[...String(text??'')];
  return chars.length<=max?chars.join(''):`${chars.slice(0,Math.max(1,max-1)).join('')}…`;
}

function extractTextBlocks(content){
  if(typeof content==='string')return cleanText(content);
  if(!Array.isArray(content))return '';
  const parts=[];
  for(const block of content){
    if(block?.type==='text'&&typeof block.text==='string'){
      const t=cleanText(block.text);
      if(t)parts.push(t);
    }
  }
  return parts.join('\n').trim();
}

function isUnconfiguredRoute(route){
  return !route?.provider||!route?.model||route.model==='configure-model';
}

/**
 * Extract structured facts from durable session events:
 * - Ordered user/assistant messages (skipping system-inject noise)
 * - Touched / presented file paths
 * - Last turn status
 */
export function extractSessionHandoffFacts(events=[]){
  const messages=[];
  const files=new Set();
  let turnCount=0;
  let lastTurnReason='completed';

  for(const ev of events??[]){
    if(!ev||typeof ev!=='object')continue;
    if(ev.type==='turn/start'){
      turnCount++;
      continue;
    }
    if(ev.type==='turn/end'){
      const reason=ev.data?.reason;
      lastTurnReason=typeof reason==='string'?reason:typeof reason?.kind==='string'?reason.kind:'completed';
      continue;
    }
    if(ev.type==='user/message'){
      const srcKind=ev.data?.source?.kind;
      if(srcKind&&srcKind!=='user')continue;
      const text=extractTextBlocks(ev.data?.content);
      if(text)messages.push({role:'user',text});
      continue;
    }
    if(ev.type==='assistant/message'||ev.type==='assistant/turn'){
      const text=extractTextBlocks(ev.data?.content??ev.data?.message?.content);
      if(text)messages.push({role:'assistant',text});
      // Scan tool calls for file paths
      const blocks=Array.isArray(ev.data?.content)?ev.data.content:[];
      for(const b of blocks){
        if(b?.type==='tool_use'||b?.type==='toolCall'){
          const args=b.input??b.arguments??{};
          for(const key of ['path','filePath','file','target','destination']){
            if(typeof args?.[key]==='string'&&args[key].trim())files.add(args[key].trim());
          }
          if(Array.isArray(args?.files)){
            for(const f of args.files){
              if(typeof f==='string'&&f.trim())files.add(f.trim());
              else if(typeof f?.path==='string'&&f.path.trim())files.add(f.path.trim());
            }
          }
        }
      }
      continue;
    }
    if(ev.type==='tool/call'||ev.type==='tool/result'){
      const args=ev.data?.arguments??ev.data?.input??{};
      for(const key of ['path','filePath','file']){
        if(typeof args?.[key]==='string'&&args[key].trim())files.add(args[key].trim());
      }
      if(Array.isArray(args?.files)){
        for(const f of args.files){
          if(typeof f?.path==='string'&&f.path.trim())files.add(f.path.trim());
        }
      }
    }
  }

  return {
    turns:Math.max(turnCount,messages.filter(m=>m.role==='user').length),
    messages,
    files:[...files].slice(0,20),
    lastTurnReason,
  };
}

/**
 * Deterministic, always-available structured Chinese handoff brief (works offline / without LLM).
 */
export function buildDeterministicHandoff(facts,{title='',focus=''}={}){
  const msgs=facts?.messages??[];
  const userMsgs=msgs.filter(m=>m.role==='user');
  const assistantMsgs=msgs.filter(m=>m.role==='assistant');
  const firstUser=userMsgs[0]?.text??'';
  const lastUser=userMsgs.at(-1)?.text??'';
  const lastAssistant=assistantMsgs.at(-1)?.text??'';
  const recentHighlights=assistantMsgs.slice(-3).map(m=>`- ${truncateChars(m.text.replace(/\s+/g,' '),160)}`);

  const lines=[];
  lines.push('## 任务目标');
  if(title)lines.push(`- 原对话：${title}`);
  if(firstUser)lines.push(`- 初始诉求：${truncateChars(firstUser.replace(/\s+/g,' '),220)}`);
  if(lastUser&&lastUser!==firstUser)lines.push(`- 最新焦点：${truncateChars(lastUser.replace(/\s+/g,' '),220)}`);
  if(!firstUser&&!title)lines.push('- 接续上一段对话继续推进。');

  lines.push('');
  lines.push('## 已完成进展与关键结论');
  if(recentHighlights.length){
    lines.push(...recentHighlights);
  }else{
    lines.push('- 尚无完整回复记录，请结合上下文继续处理。');
  }

  if((facts?.files??[]).length>0){
    lines.push('');
    lines.push('## 涉及文件与产物');
    for(const f of facts.files.slice(0,12)){
      lines.push(`- \`${f}\``);
    }
  }

  lines.push('');
  lines.push('## 下一步待办与约束');
  if(focus&&focus.trim()){
    lines.push(`- 重点交接要求：${focus.trim()}`);
  }
  if(facts?.lastTurnReason&&facts.lastTurnReason!=='completed'){
    lines.push(`- 原会话上一轮结束状态：${facts.lastTurnReason}，请先核对现场再继续。`);
  }
  if(lastAssistant){
    lines.push('- 请基于以上结论直接承接下一步执行，避免重复已完成工作。');
  }else{
    lines.push('- 请直接响应上述目标并推进落地。');
  }

  return lines.join('\n').trim();
}

export function buildHandoffLlmPrompt(facts,{title='',focus=''}={}){
  const system=[
    '你是一个精准的任务交接整理助手。',
    '请将给定历史对话压缩为一份清晰、可直接交给下一位同事或新会话接力执行的中文结构化交接单（Markdown）。',
    '必须包含以下四个二级标题（如无涉及文件可省略第三节）：',
    '## 任务目标',
    '## 已完成进展与关键结论',
    '## 涉及文件与产物',
    '## 下一步待办与约束',
    '要求：忠于原文事实、不编造未核验结果、精炼紧凑（总字数控制在 500 字以内）、不泄露密钥或令牌。',
  ].join('\n');

  const formatted=[];
  let budget=MAX_PROMPT_BYTES;
  const msgs=facts.messages??[];
  for(let i=msgs.length-1;i>=0;i--){
    const m=msgs[i];
    const cap=i>=msgs.length-2?2400:1000;
    const text=truncateChars(m.text,cap);
    const row=`[${m.role==='user'?'用户':'助手'}] ${text}`;
    const cost=Buffer.byteLength(row,'utf8')+2;
    if(cost>budget&&formatted.length>0)break;
    formatted.unshift(row);
    budget=Math.max(0,budget-cost);
  }

  const inputParts=[];
  if(title)inputParts.push(`原对话标题：${title}`);
  if(focus&&focus.trim())inputParts.push(`用户指定的交接重点：${focus.trim()}`);
  if(facts.files?.length)inputParts.push(`提及的文件：${facts.files.join(', ')}`);
  inputParts.push('对话记录：');
  inputParts.push(formatted.join('\n\n'));

  return {system,input:inputParts.join('\n')};
}

export function sanitizeHandoffMarkdown(raw){
  const text=cleanText(raw)
    .replace(/^```(?:markdown|md)?\s*/iu,'')
    .replace(/\s*```$/u,'')
    .trim();
  return truncateChars(text,4000);
}

export class HandoffService{
  constructor(ctx,{timeoutMs=DEFAULT_TIMEOUT_MS}={}){
    this.ctx=ctx;
    this.timeoutMs=timeoutMs;
    this.lifetime=new AbortController();
  }

  resolveRoute(session){
    const candidates=[];
    const sessionModel=session?.model;
    if(sessionModel?.provider&&sessionModel?.model)candidates.push(sessionModel);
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

  async readSessionData(sessionId){
    const live=this.ctx.sessions?.get?.(sessionId);
    if(live){
      const events=typeof live.snapshotEvents==='function'?live.snapshotEvents():[];
      return {
        session:live,
        title:live.title||'',
        events,
      };
    }
    const persistence=this.ctx.get?.('sessionPersistence');
    if(persistence?.read){
      const loaded=await persistence.read(sessionId).catch(()=>null);
      if(loaded){
        return {
          session:null,
          title:loaded.header?.title||'',
          events:Array.isArray(loaded.events)?loaded.events:[],
        };
      }
    }
    return null;
  }

  async prepare({sessionId,mode='auto',focus=''}={}){
    const data=await this.readSessionData(sessionId);
    if(!data){
      throw Object.assign(new Error('HANDOFF_SESSION_NOT_FOUND'),{status:404});
    }
    const facts=extractSessionHandoffFacts(data.events);
    const deterministic=buildDeterministicHandoff(facts,{title:data.title,focus});

    if(mode==='fast'||facts.messages.length===0){
      return {
        ok:true,
        sessionId,
        title:data.title||'未命名对话',
        source:'deterministic',
        brief:deterministic,
        stats:{turns:facts.turns,files:facts.files.length},
      };
    }

    const llm=this.ctx.get?.('llm');
    const route=this.resolveRoute(data.session);
    if(!llm?.prepareCall||!route){
      return {
        ok:true,
        sessionId,
        title:data.title||'未命名对话',
        source:'deterministic',
        brief:deterministic,
        stats:{turns:facts.turns,files:facts.files.length},
      };
    }

    const signal=AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(this.timeoutMs)]);
    try{
      const {system,input}=buildHandoffLlmPrompt(facts,{title:data.title,focus});
      const messages=[createUserMessage({
        content:[{type:'text',text:input}],
        source:{kind:'naumi-handoff'},
      })];
      const call=await llm.prepareCall(
        {provider:route.provider,model:route.model,maxTokens:MAX_OUTPUT_TOKENS},
        signal,
        (controls,model)=>{
          const effort=selectLowestReasoningEffort(model);
          return {...controls,...effort===undefined?{}:{reasoningEffort:effort}};
        },
      );
      const assembler=new BlockAssembler();
      for await(const chunk of call.stream({
        ...call.config,
        messages,
        system,
        sessionId,
        purpose:'naumi-structured-handoff',
        signal,
      })){
        signal.throwIfAborted();
        assembler.push(chunk);
      }
      const raw=assembler.blocks().filter(b=>b.type==='text').map(b=>b.text).join('\n');
      const brief=sanitizeHandoffMarkdown(raw);
      if(brief&&brief.length>=20){
        return {
          ok:true,
          sessionId,
          title:data.title||'未命名对话',
          source:'llm',
          brief,
          stats:{turns:facts.turns,files:facts.files.length},
        };
      }
    }catch{
      // Fall back cleanly to deterministic summary whenever model call times out or errors.
    }

    return {
      ok:true,
      sessionId,
      title:data.title||'未命名对话',
      source:'deterministic',
      brief:deterministic,
      stats:{turns:facts.turns,files:facts.files.length},
    };
  }

  close(){
    this.lifetime.abort(new Error('HANDOFF_SERVICE_CLOSED'));
  }
}

export function installHandoff(ctx,{timeoutMs=DEFAULT_TIMEOUT_MS}={}){
  return ctx.inject(['webServer','connection','sessions'],scope=>{
    const service=new HandoffService(scope,{timeoutMs});

    const admitOwner=(req,res)=>{
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('X-Naumi-Handoff','1');
      const admission=scope.connection.admit(req);
      if('rejection'in admission){res.writeHead(admission.rejection).end();return false;}
      if(admission.peer.principal.kind!=='owner'){res.writeHead(403).end();return false;}
      res.setHeader('Content-Type','application/json; charset=utf-8');
      return true;
    };

    const verifySameOrigin=req=>req.headers['x-naumi-handoff']==='1'&&(!req.headers.origin||[`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin));

    const readJson=async req=>{
      let bytes=0;
      const chunks=[];
      for await(const chunk of req){
        bytes+=chunk.length;
        if(bytes>MAX_BODY_BYTES)throw Object.assign(new Error('HANDOFF_BODY_TOO_LARGE'),{status:413});
        chunks.push(chunk);
      }
      try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
      catch{throw Object.assign(new Error('HANDOFF_INVALID_JSON'),{status:400});}
    };

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/handoff/prepare',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(status,body)=>{if(!res.destroyed)res.writeHead(status).end(JSON.stringify(body));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'HANDOFF_SAME_ORIGIN_REQUIRED'});return;}
        const body=await readJson(req);
        const parsed=prepareBodySchema.safeParse(body);
        if(!parsed.success){send(400,{error:'HANDOFF_INVALID_REQUEST'});return;}
        const result=await service.prepare(parsed.data);
        send(200,result);
      }catch(error){
        send(error?.status??500,{error:error?.message??'HANDOFF_UNAVAILABLE'});
      }
    }}));

    scope.effect(()=>()=>service.close());
  });
}

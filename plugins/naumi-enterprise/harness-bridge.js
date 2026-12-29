import http from 'node:http';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';

const MAX_BODY_BYTES=32*1024*1024;

function trimSlashes(url){
  return String(url??'').trim().replace(/\/+$/,'');
}

function stripTrailingV1(url){
  return trimSlashes(url).replace(/\/v1$/i,'');
}

function ensureTrailingV1(url){
  const clean=trimSlashes(url);
  if(/\/v\d+(?:beta\d*)?$/i.test(clean))return clean;
  return clean+'/v1';
}

function safeTokenEquals(a,b){
  const bufA=Buffer.from(String(a??''),'utf8');
  const bufB=Buffer.from(String(b??''),'utf8');
  if(bufA.length===0||bufA.length!==bufB.length)return false;
  return timingSafeEqual(bufA,bufB);
}

function extractBridgeToken(req,urlObj){
  const auth=String(req.headers.authorization??'').trim();
  if(/^Bearer\s+/i.test(auth))return auth.replace(/^Bearer\s+/i,'').trim();
  const xApi=String(req.headers['x-api-key']??'').trim();
  if(xApi)return xApi;
  const goog=String(req.headers['x-goog-api-key']??'').trim();
  if(goog)return goog;
  const q=urlObj.searchParams.get('key');
  if(q)return q.trim();
  return '';
}

async function readBody(req){
  let total=0;
  const chunks=[];
  for await(const chunk of req){
    total+=chunk.length;
    if(total>MAX_BODY_BYTES)throw Object.assign(new Error('REQUEST_BODY_TOO_LARGE'),{status:413});
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function writeJson(res,status,body){
  if(res.destroyed||res.writableEnded)return;
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(body));
}

function writeSseEvent(res,eventName,data){
  if(res.destroyed||res.writableEnded)return;
  if(eventName)res.write(`event: ${eventName}\n`);
  res.write(`data: ${typeof data==='string'?data:JSON.stringify(data)}\n\n`);
}

async function pipeUpstreamResponse(upstream,res){
  const headers={};
  for(const [k,v] of upstream.headers.entries()){
    const low=k.toLowerCase();
    if(['transfer-encoding','connection','keep-alive','content-length','content-encoding'].includes(low))continue;
    headers[k]=v;
  }
  res.writeHead(upstream.status,headers);
  if(!upstream.body){res.end();return;}
  const reader=upstream.body.getReader();
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(res.destroyed||res.writableEnded)break;
      res.write(Buffer.from(value));
    }
  }finally{
    await reader.cancel().catch(()=>{});
    if(!res.destroyed&&!res.writableEnded)res.end();
  }
}

async function* iterateSseJson(body){
  if(!body)return;
  const reader=body.getReader();
  const decoder=new TextDecoder();
  let buf='';
  let currentEvent='';
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      buf+=decoder.decode(value,{stream:true});
      const lines=buf.split(/\r?\n/);
      buf=lines.pop()??'';
      for(const rawLine of lines){
        const line=rawLine.trimEnd();
        if(line===''){
          currentEvent='';
          continue;
        }
        if(line.startsWith('event:')){
          currentEvent=line.slice(6).trim();
          continue;
        }
        if(line.startsWith('data:')){
          const payload=line.slice(5).trim();
          if(payload==='[DONE]'){
            yield {event:currentEvent,done:true,data:null};
            continue;
          }
          try{
            yield {event:currentEvent,done:false,data:JSON.parse(payload)};
          }catch{}
        }
      }
    }
    if(buf.trim().startsWith('data:')){
      const payload=buf.trim().slice(5).trim();
      if(payload&&payload!=='[DONE]'){
        try{yield {event:currentEvent,done:false,data:JSON.parse(payload)};}catch{}
      }
    }
  }finally{
    await reader.cancel().catch(()=>{});
  }
}

function resolveEffectiveModel(requestedModel,upstream){
  const reqModel=String(requestedModel??'').trim();
  if(upstream.forceModel&&upstream.defaultModel)return upstream.defaultModel;
  if(!reqModel)return upstream.defaultModel||'gpt-4o';
  // If user configured a shared defaultModel and the CLI requested its own internal placeholder/alias,
  // honor explicit model names unless forceModel is enabled.
  return reqModel;
}

// ── Protocol Conversion Helpers ──────────────────────────────────────────────

/** Convert Anthropic Messages API request -> OpenAI Chat Completions request. */
export function anthropicRequestToOpenAI(body,effectiveModel){
  const messages=[];
  if(typeof body.system==='string'&&body.system.trim()){
    messages.push({role:'system',content:body.system});
  }else if(Array.isArray(body.system)){
    const text=body.system.map(b=>typeof b==='string'?b:(b?.text??'')).filter(Boolean).join('\n\n');
    if(text)messages.push({role:'system',content:text});
  }

  for(const msg of body.messages??[]){
    const role=msg.role==='assistant'?'assistant':'user';
    if(typeof msg.content==='string'){
      messages.push({role,content:msg.content});
      continue;
    }
    if(!Array.isArray(msg.content))continue;

    if(role==='assistant'){
      const textParts=[];
      const toolCalls=[];
      for(const block of msg.content){
        if(!block||typeof block!=='object')continue;
        if(block.type==='text'&&block.text)textParts.push(block.text);
        else if(block.type==='tool_use'){
          toolCalls.push({
            id:block.id||`call_${randomUUID().slice(0,8)}`,
            type:'function',
            function:{
              name:block.name||'tool',
              arguments:typeof block.input==='string'?block.input:JSON.stringify(block.input??{}),
            },
          });
        }
      }
      const out={role:'assistant',content:textParts.length?textParts.join(''):null};
      if(toolCalls.length)out.tool_calls=toolCalls;
      if(out.content!==null||toolCalls.length)messages.push(out);
    }else{
      const contentParts=[];
      for(const block of msg.content){
        if(!block||typeof block!=='object')continue;
        if(block.type==='tool_result'){
          const text=typeof block.content==='string'
            ?block.content
            :Array.isArray(block.content)
              ?block.content.map(c=>c?.text??JSON.stringify(c)).join('\n')
              :JSON.stringify(block.content??'');
          messages.push({
            role:'tool',
            tool_call_id:block.tool_use_id||'call_0',
            content:text,
          });
        }else if(block.type==='text'){
          contentParts.push({type:'text',text:String(block.text??'')});
        }else if(block.type==='image'&&block.source?.type==='base64'){
          contentParts.push({
            type:'image_url',
            image_url:{url:`data:${block.source.media_type||'image/png'};base64,${block.source.data}`},
          });
        }
      }
      if(contentParts.length){
        const onlyText=contentParts.every(p=>p.type==='text');
        messages.push({
          role:'user',
          content:onlyText?contentParts.map(p=>p.text).join('\n'):contentParts,
        });
      }
    }
  }

  const out={
    model:effectiveModel,
    messages,
    stream:Boolean(body.stream),
  };
  if(Number.isFinite(body.max_tokens)&&body.max_tokens>0)out.max_tokens=body.max_tokens;
  if(typeof body.temperature==='number')out.temperature=body.temperature;
  if(typeof body.top_p==='number')out.top_p=body.top_p;
  if(Array.isArray(body.stop_sequences)&&body.stop_sequences.length)out.stop=body.stop_sequences;
  if(Array.isArray(body.tools)&&body.tools.length){
    out.tools=body.tools
      .filter(t=>t&&t.name)
      .map(t=>({
        type:'function',
        function:{
          name:t.name,
          description:t.description??'',
          parameters:t.input_schema??{type:'object',properties:{}},
        },
      }));
  }
  if(body.tool_choice){
    if(body.tool_choice.type==='any')out.tool_choice='required';
    else if(body.tool_choice.type==='tool'&&body.tool_choice.name){
      out.tool_choice={type:'function',function:{name:body.tool_choice.name}};
    }else if(body.tool_choice.type==='none'){
      out.tool_choice='none';
    }else{
      out.tool_choice='auto';
    }
  }
  if(body.thinking?.type==='disabled'){
    out.reasoning_effort='none';
  }else if(typeof body.output_config?.effort==='string'&&body.output_config.effort.trim()){
    out.reasoning_effort=body.output_config.effort.trim().toLowerCase();
  }
  if(out.stream)out.stream_options={include_usage:true};
  return out;
}

function mapFinishReasonOpenAIToAnthropic(reason){
  if(reason==='tool_calls'||reason==='function_call')return 'tool_use';
  if(reason==='length')return 'max_tokens';
  return 'end_turn';
}

/** Convert non-streaming OpenAI Chat Completions JSON -> Anthropic Messages JSON. */
export function openAIResponseToAnthropic(data,requestedModel){
  const choice=data?.choices?.[0];
  const msg=choice?.message??{};
  const content=[];
  const reasoning=msg.reasoning_content??msg.reasoning;
  if(typeof reasoning==='string'&&reasoning){
    content.push({type:'thinking',thinking:reasoning});
  }
  if(typeof msg.content==='string'&&msg.content){
    content.push({type:'text',text:msg.content});
  }
  if(Array.isArray(msg.tool_calls)){
    for(const tc of msg.tool_calls){
      let input={};
      try{input=tc.function?.arguments?JSON.parse(tc.function.arguments):{};}catch{input={raw:tc.function?.arguments??''};}
      content.push({
        type:'tool_use',
        id:tc.id||`toolu_${randomUUID().slice(0,12)}`,
        name:tc.function?.name||'tool',
        input,
      });
    }
  }
  if(!content.length)content.push({type:'text',text:''});
  return {
    id:data?.id||`msg_${randomUUID().slice(0,16)}`,
    type:'message',
    role:'assistant',
    model:requestedModel||data?.model||'shared',
    content,
    stop_reason:mapFinishReasonOpenAIToAnthropic(choice?.finish_reason),
    stop_sequence:null,
    usage:{
      input_tokens:data?.usage?.prompt_tokens??0,
      output_tokens:data?.usage?.completion_tokens??0,
    },
  };
}

/** Stream OpenAI Chat Completions SSE -> Anthropic Messages SSE. */
async function streamOpenAIToAnthropic(upstream,res,requestedModel){
  res.writeHead(200,{
    'Content-Type':'text/event-stream; charset=utf-8',
    'Cache-Control':'no-cache',
    Connection:'keep-alive',
  });
  const msgId=`msg_${randomUUID().replaceAll('-','').slice(0,20)}`;
  let nextBlockIndex=0;
  let thinkingIdx=-1;
  let textIdx=-1;
  const toolBlocks=new Map(); // openai tool_call index -> { blockIdx, id, name }
  let stopReason='end_turn';
  let inputTokens=0;
  let outputTokens=0;

  const closeThinking=()=>{
    if(thinkingIdx>=0){
      writeSseEvent(res,'content_block_stop',{type:'content_block_stop',index:thinkingIdx});
      thinkingIdx=-1;
    }
  };
  const closeText=()=>{
    if(textIdx>=0){
      writeSseEvent(res,'content_block_stop',{type:'content_block_stop',index:textIdx});
      textIdx=-1;
    }
  };

  writeSseEvent(res,'message_start',{
    type:'message_start',
    message:{
      id:msgId,
      type:'message',
      role:'assistant',
      content:[],
      model:requestedModel||'shared',
      stop_reason:null,
      stop_sequence:null,
      usage:{input_tokens:0,output_tokens:0},
    },
  });

  for await(const frame of iterateSseJson(upstream.body)){
    if(res.destroyed||res.writableEnded)break;
    if(frame.done||!frame.data)continue;
    const chunk=frame.data;
    if(chunk.usage){
      if(Number.isFinite(chunk.usage.prompt_tokens))inputTokens=chunk.usage.prompt_tokens;
      if(Number.isFinite(chunk.usage.completion_tokens))outputTokens=chunk.usage.completion_tokens;
    }
    const choice=chunk.choices?.[0];
    if(!choice)continue;
    const delta=choice.delta??{};
    const reasoning=delta.reasoning_content??delta.reasoning;
    if(typeof reasoning==='string'&&reasoning){
      if(thinkingIdx<0){
        thinkingIdx=nextBlockIndex++;
        writeSseEvent(res,'content_block_start',{
          type:'content_block_start',
          index:thinkingIdx,
          content_block:{type:'thinking',thinking:''},
        });
      }
      writeSseEvent(res,'content_block_delta',{
        type:'content_block_delta',
        index:thinkingIdx,
        delta:{type:'thinking_delta',thinking:reasoning},
      });
    }
    if(typeof delta.content==='string'&&delta.content){
      closeThinking();
      if(textIdx<0){
        textIdx=nextBlockIndex++;
        writeSseEvent(res,'content_block_start',{
          type:'content_block_start',
          index:textIdx,
          content_block:{type:'text',text:''},
        });
      }
      writeSseEvent(res,'content_block_delta',{
        type:'content_block_delta',
        index:textIdx,
        delta:{type:'text_delta',text:delta.content},
      });
    }
    if(Array.isArray(delta.tool_calls)){
      closeThinking();
      closeText();
      for(const tc of delta.tool_calls){
        const k=Number.isInteger(tc.index)?tc.index:0;
        let state=toolBlocks.get(k);
        if(!state){
          state={
            blockIdx:nextBlockIndex++,
            id:tc.id||`toolu_${randomUUID().slice(0,12)}`,
            name:tc.function?.name||'tool',
          };
          toolBlocks.set(k,state);
          writeSseEvent(res,'content_block_start',{
            type:'content_block_start',
            index:state.blockIdx,
            content_block:{type:'tool_use',id:state.id,name:state.name,input:{}},
          });
        }
        const argsDelta=tc.function?.arguments;
        if(typeof argsDelta==='string'&&argsDelta){
          writeSseEvent(res,'content_block_delta',{
            type:'content_block_delta',
            index:state.blockIdx,
            delta:{type:'input_json_delta',partial_json:argsDelta},
          });
        }
      }
    }
    if(choice.finish_reason){
      stopReason=mapFinishReasonOpenAIToAnthropic(choice.finish_reason);
    }
  }

  closeThinking();
  closeText();
  for(const state of toolBlocks.values()){
    writeSseEvent(res,'content_block_stop',{type:'content_block_stop',index:state.blockIdx});
  }
  writeSseEvent(res,'message_delta',{
    type:'message_delta',
    delta:{stop_reason:stopReason,stop_sequence:null},
    usage:{output_tokens:outputTokens,input_tokens:inputTokens},
  });
  writeSseEvent(res,'message_stop',{type:'message_stop'});
  if(!res.destroyed&&!res.writableEnded)res.end();
}

/** Convert OpenAI Chat Completions request -> Anthropic Messages API request. */
export function openAIRequestToAnthropic(body,effectiveModel){
  const systemParts=[];
  const messages=[];
  for(const msg of body.messages??[]){
    if(msg.role==='system'||msg.role==='developer'){
      const t=typeof msg.content==='string'
        ?msg.content
        :Array.isArray(msg.content)?msg.content.map(c=>c?.text??'').join('\n'):'';
      if(t)systemParts.push(t);
      continue;
    }
    if(msg.role==='tool'){
      const block={type:'tool_result',tool_use_id:msg.tool_call_id||'call_0',content:String(msg.content??'')};
      const prev=messages.at(-1);
      if(prev&&prev.role==='user'&&Array.isArray(prev.content)){
        prev.content.push(block);
      }else{
        messages.push({role:'user',content:[block]});
      }
      continue;
    }
    if(msg.role==='assistant'){
      const blocks=[];
      if(typeof msg.content==='string'&&msg.content)blocks.push({type:'text',text:msg.content});
      if(Array.isArray(msg.tool_calls)){
        for(const tc of msg.tool_calls){
          let input={};
          try{input=tc.function?.arguments?JSON.parse(tc.function.arguments):{};}catch{}
          blocks.push({type:'tool_use',id:tc.id||`toolu_${randomUUID().slice(0,10)}`,name:tc.function?.name||'tool',input});
        }
      }
      if(blocks.length)messages.push({role:'assistant',content:blocks});
      continue;
    }
    // user
    if(typeof msg.content==='string'){
      messages.push({role:'user',content:msg.content});
    }else if(Array.isArray(msg.content)){
      const blocks=[];
      for(const part of msg.content){
        if(part?.type==='text')blocks.push({type:'text',text:String(part.text??'')});
        else if(part?.type==='image_url'&&typeof part.image_url?.url==='string'){
          const m=part.image_url.url.match(/^data:([^;]+);base64,(.+)$/);
          if(m)blocks.push({type:'image',source:{type:'base64',media_type:m[1],data:m[2]}});
        }
      }
      if(blocks.length)messages.push({role:'user',content:blocks});
    }
  }
  const out={
    model:effectiveModel,
    max_tokens:Number.isFinite(body.max_tokens)&&body.max_tokens>0
      ?body.max_tokens
      :(Number.isFinite(body.max_completion_tokens)&&body.max_completion_tokens>0?body.max_completion_tokens:8192),
    messages,
    stream:Boolean(body.stream),
  };
  if(systemParts.length)out.system=systemParts.join('\n\n');
  if(typeof body.temperature==='number')out.temperature=body.temperature;
  const openAiEffort=typeof body.reasoning_effort==='string'
    ?body.reasoning_effort.trim().toLowerCase()
    :(typeof body.reasoning?.effort==='string'?body.reasoning.effort.trim().toLowerCase():'');
  if(openAiEffort==='none'||openAiEffort==='off'||body.thinking?.type==='disabled'){
    out.thinking={type:'disabled'};
  }else if(['minimal','low','medium','high','xhigh','max'].includes(openAiEffort)){
    out.thinking={type:'adaptive'};
    out.output_config={effort:openAiEffort==='minimal'?'low':openAiEffort};
    delete out.temperature;
  }
  if(Array.isArray(body.tools)&&body.tools.length){
    out.tools=body.tools
      .filter(t=>t?.function?.name)
      .map(t=>({
        name:t.function.name,
        description:t.function.description??'',
        input_schema:t.function.parameters??{type:'object',properties:{}},
      }));
  }
  return out;
}

/** Convert non-streaming Anthropic Messages JSON -> OpenAI Chat Completions JSON. */
export function anthropicResponseToOpenAI(data,requestedModel){
  const textParts=[];
  const thinkingParts=[];
  const toolCalls=[];
  for(const b of data?.content??[]){
    if(b?.type==='text'&&b.text)textParts.push(b.text);
    else if(b?.type==='thinking'&&b.thinking)thinkingParts.push(b.thinking);
    else if(b?.type==='tool_use'){
      toolCalls.push({
        id:b.id||`call_${randomUUID().slice(0,10)}`,
        type:'function',
        function:{name:b.name||'tool',arguments:JSON.stringify(b.input??{})},
      });
    }
  }
  const finishReason=data?.stop_reason==='tool_use'?'tool_calls':data?.stop_reason==='max_tokens'?'length':'stop';
  const message={
    role:'assistant',
    content:textParts.length?textParts.join(''):(toolCalls.length?null:''),
    ...(thinkingParts.length?{reasoning_content:thinkingParts.join('')}:{}),
    ...(toolCalls.length?{tool_calls:toolCalls}:{}),
  };
  return {
    id:data?.id||`chatcmpl_${randomUUID().slice(0,16)}`,
    object:'chat.completion',
    created:Math.floor(Date.now()/1000),
    model:requestedModel||data?.model||'shared',
    choices:[{index:0,message,finish_reason:finishReason}],
    usage:{
      prompt_tokens:data?.usage?.input_tokens??0,
      completion_tokens:data?.usage?.output_tokens??0,
      total_tokens:(data?.usage?.input_tokens??0)+(data?.usage?.output_tokens??0),
    },
  };
}

/** Stream Anthropic Messages SSE -> OpenAI Chat Completions SSE. */
async function streamAnthropicToOpenAI(upstream,res,requestedModel){
  res.writeHead(200,{
    'Content-Type':'text/event-stream; charset=utf-8',
    'Cache-Control':'no-cache',
    Connection:'keep-alive',
  });
  const id=`chatcmpl_${randomUUID().replaceAll('-','').slice(0,20)}`;
  const created=Math.floor(Date.now()/1000);
  const model=requestedModel||'shared';
  const toolIndexByBlock=new Map();
  let nextToolIdx=0;
  let finishReason='stop';
  let inputTokens=0;
  let outputTokens=0;

  const emitChunk=(delta,finish=null,usage=null)=>{
    writeSseEvent(res,'',{
      id,
      object:'chat.completion.chunk',
      created,
      model,
      choices:[{index:0,delta,finish_reason:finish}],
      ...(usage?{usage}:{}),
    });
  };

  emitChunk({role:'assistant',content:''});

  for await(const frame of iterateSseJson(upstream.body)){
    if(res.destroyed||res.writableEnded)break;
    const ev=frame.data;
    if(!ev)continue;
    if(ev.type==='message_start'&&ev.message?.usage){
      inputTokens=ev.message.usage.input_tokens??0;
    }else if(ev.type==='content_block_start'){
      if(ev.content_block?.type==='tool_use'){
        const ti=nextToolIdx++;
        toolIndexByBlock.set(ev.index,ti);
        emitChunk({
          tool_calls:[{
            index:ti,
            id:ev.content_block.id||`call_${randomUUID().slice(0,8)}`,
            type:'function',
            function:{name:ev.content_block.name||'tool',arguments:''},
          }],
        });
      }
    }else if(ev.type==='content_block_delta'){
      const d=ev.delta;
      if(d?.type==='text_delta'&&d.text)emitChunk({content:d.text});
      else if(d?.type==='thinking_delta'&&d.thinking)emitChunk({reasoning_content:d.thinking});
      else if(d?.type==='input_json_delta'&&d.partial_json){
        const ti=toolIndexByBlock.get(ev.index)??0;
        emitChunk({tool_calls:[{index:ti,function:{arguments:d.partial_json}}]});
      }
    }else if(ev.type==='message_delta'){
      if(ev.delta?.stop_reason==='tool_use')finishReason='tool_calls';
      else if(ev.delta?.stop_reason==='max_tokens')finishReason='length';
      if(ev.usage?.output_tokens!==undefined)outputTokens=ev.usage.output_tokens;
    }
  }

  emitChunk({},finishReason,{prompt_tokens:inputTokens,completion_tokens:outputTokens,total_tokens:inputTokens+outputTokens});
  if(!res.destroyed&&!res.writableEnded)res.write('data: [DONE]\n\n');
  if(!res.destroyed&&!res.writableEnded)res.end();
}

/** Convert OpenAI Responses API request -> OpenAI Chat Completions request (for Codex CLI against Completions-only gateways). */
export function responsesRequestToChat(body,effectiveModel){
  const messages=[];
  if(typeof body.instructions==='string'&&body.instructions.trim()){
    messages.push({role:'system',content:body.instructions});
  }
  const input=body.input;
  if(typeof input==='string'){
    messages.push({role:'user',content:input});
  }else if(Array.isArray(input)){
    for(const item of input){
      if(!item||typeof item!=='object')continue;
      if(item.type==='function_call'){
        messages.push({
          role:'assistant',
          content:null,
          tool_calls:[{
            id:item.call_id||item.id||`call_${randomUUID().slice(0,8)}`,
            type:'function',
            function:{
              name:item.name||'tool',
              arguments:typeof item.arguments==='string'?item.arguments:JSON.stringify(item.arguments??{}),
            },
          }],
        });
        continue;
      }
      if(item.type==='function_call_output'){
        messages.push({
          role:'tool',
          tool_call_id:item.call_id||'call_0',
          content:typeof item.output==='string'?item.output:JSON.stringify(item.output??''),
        });
        continue;
      }
      const role=item.role==='developer'?'system':(item.role||'user');
      if(typeof item.content==='string'){
        messages.push({role,content:item.content});
      }else if(Array.isArray(item.content)){
        const parts=[];
        for(const p of item.content){
          if(typeof p==='string')parts.push({type:'text',text:p});
          else if(p?.type==='input_text'||p?.type==='output_text'||p?.type==='text'){
            parts.push({type:'text',text:String(p.text??'')});
          }else if(p?.type==='input_image'&&p.image_url){
            parts.push({type:'image_url',image_url:{url:typeof p.image_url==='string'?p.image_url:p.image_url.url}});
          }
        }
        if(parts.length){
          const onlyText=parts.every(p=>p.type==='text');
          messages.push({role,content:onlyText?parts.map(p=>p.text).join('\n'):parts});
        }
      }
    }
  }
  const out={
    model:effectiveModel,
    messages,
    stream:Boolean(body.stream),
  };
  if(Number.isFinite(body.max_output_tokens)&&body.max_output_tokens>0)out.max_tokens=body.max_output_tokens;
  if(typeof body.temperature==='number')out.temperature=body.temperature;
  if(Array.isArray(body.tools)&&body.tools.length){
    const fnTools=body.tools
      .filter(t=>t?.type==='function'&&(t.name||t.function?.name))
      .map(t=>({
        type:'function',
        function:{
          name:t.name??t.function.name,
          description:t.description??t.function?.description??'',
          parameters:t.parameters??t.function?.parameters??{type:'object',properties:{}},
        },
      }));
    if(fnTools.length)out.tools=fnTools;
  }
  if(typeof body.reasoning?.effort==='string'&&body.reasoning.effort.trim()){
    out.reasoning_effort=body.reasoning.effort.trim().toLowerCase();
  }
  if(out.stream)out.stream_options={include_usage:true};
  return out;
}

/** Convert non-streaming OpenAI Chat Completions JSON -> OpenAI Responses JSON. */
export function chatResponseToResponses(data,requestedModel){
  const choice=data?.choices?.[0];
  const msg=choice?.message??{};
  const output=[];
  if(typeof msg.content==='string'&&msg.content){
    output.push({
      id:`msg_${randomUUID().slice(0,12)}`,
      type:'message',
      status:'completed',
      role:'assistant',
      content:[{type:'output_text',text:msg.content,annotations:[]}],
    });
  }
  for(const tc of msg.tool_calls??[]){
    output.push({
      id:`fc_${randomUUID().slice(0,12)}`,
      type:'function_call',
      status:'completed',
      call_id:tc.id||`call_${randomUUID().slice(0,10)}`,
      name:tc.function?.name||'tool',
      arguments:tc.function?.arguments??'{}',
    });
  }
  return {
    id:`resp_${randomUUID().replaceAll('-','').slice(0,20)}`,
    object:'response',
    created_at:Math.floor(Date.now()/1000),
    status:'completed',
    model:requestedModel||data?.model||'shared',
    output,
    output_text:typeof msg.content==='string'?msg.content:'',
    usage:{
      input_tokens:data?.usage?.prompt_tokens??0,
      output_tokens:data?.usage?.completion_tokens??0,
      total_tokens:data?.usage?.total_tokens??0,
    },
  };
}

/** Stream OpenAI Chat Completions SSE -> OpenAI Responses SSE (for Codex CLI). */
async function streamChatToResponses(upstream,res,requestedModel){
  res.writeHead(200,{
    'Content-Type':'text/event-stream; charset=utf-8',
    'Cache-Control':'no-cache',
    Connection:'keep-alive',
  });
  const respId=`resp_${randomUUID().replaceAll('-','').slice(0,20)}`;
  const msgItemId=`msg_${randomUUID().replaceAll('-','').slice(0,16)}`;
  const createdAt=Math.floor(Date.now()/1000);
  const model=requestedModel||'shared';
  let seq=0;
  let textStarted=false;
  let fullText='';
  let inputTokens=0;
  let outputTokens=0;
  const toolCalls=new Map(); // idx -> { itemId, callId, name, args, outIdx }
  let nextOutputIndex=0;
  let textOutputIndex=-1;

  const emit=(type,payload)=>writeSseEvent(res,type,{type,sequence_number:seq++,...payload});

  const baseResponse={
    id:respId,
    object:'response',
    created_at:createdAt,
    status:'in_progress',
    model,
    output:[],
  };
  emit('response.created',{response:baseResponse});
  emit('response.in_progress',{response:baseResponse});

  for await(const frame of iterateSseJson(upstream.body)){
    if(res.destroyed||res.writableEnded)break;
    if(frame.done||!frame.data)continue;
    const chunk=frame.data;
    if(chunk.usage){
      if(Number.isFinite(chunk.usage.prompt_tokens))inputTokens=chunk.usage.prompt_tokens;
      if(Number.isFinite(chunk.usage.completion_tokens))outputTokens=chunk.usage.completion_tokens;
    }
    const delta=chunk.choices?.[0]?.delta??{};
    if(typeof delta.content==='string'&&delta.content){
      if(!textStarted){
        textStarted=true;
        textOutputIndex=nextOutputIndex++;
        emit('response.output_item.added',{
          output_index:textOutputIndex,
          item:{id:msgItemId,type:'message',status:'in_progress',role:'assistant',content:[]},
        });
        emit('response.content_part.added',{
          item_id:msgItemId,
          output_index:textOutputIndex,
          content_index:0,
          part:{type:'output_text',text:'',annotations:[]},
        });
      }
      fullText+=delta.content;
      emit('response.output_text.delta',{
        item_id:msgItemId,
        output_index:textOutputIndex,
        content_index:0,
        delta:delta.content,
      });
    }
    if(Array.isArray(delta.tool_calls)){
      for(const tc of delta.tool_calls){
        const k=Number.isInteger(tc.index)?tc.index:0;
        let st=toolCalls.get(k);
        if(!st){
          st={
            itemId:`fc_${randomUUID().slice(0,12)}`,
            callId:tc.id||`call_${randomUUID().slice(0,10)}`,
            name:tc.function?.name||'tool',
            args:'',
            outIdx:nextOutputIndex++,
          };
          toolCalls.set(k,st);
          emit('response.output_item.added',{
            output_index:st.outIdx,
            item:{id:st.itemId,type:'function_call',status:'in_progress',call_id:st.callId,name:st.name,arguments:''},
          });
        }
        if(typeof tc.function?.arguments==='string'&&tc.function.arguments){
          st.args+=tc.function.arguments;
          emit('response.function_call_arguments.delta',{
            item_id:st.itemId,
            output_index:st.outIdx,
            delta:tc.function.arguments,
          });
        }
      }
    }
  }

  const finalOutput=[];
  if(textStarted){
    emit('response.output_text.done',{item_id:msgItemId,output_index:textOutputIndex,content_index:0,text:fullText});
    const part={type:'output_text',text:fullText,annotations:[]};
    emit('response.content_part.done',{item_id:msgItemId,output_index:textOutputIndex,content_index:0,part});
    const item={id:msgItemId,type:'message',status:'completed',role:'assistant',content:[part]};
    emit('response.output_item.done',{output_index:textOutputIndex,item});
    finalOutput.push(item);
  }
  for(const st of toolCalls.values()){
    emit('response.function_call_arguments.done',{item_id:st.itemId,output_index:st.outIdx,arguments:st.args});
    const item={id:st.itemId,type:'function_call',status:'completed',call_id:st.callId,name:st.name,arguments:st.args};
    emit('response.output_item.done',{output_index:st.outIdx,item});
    finalOutput.push(item);
  }
  emit('response.completed',{
    response:{
      id:respId,
      object:'response',
      created_at:createdAt,
      status:'completed',
      model,
      output:finalOutput,
      output_text:fullText,
      usage:{input_tokens:inputTokens,output_tokens:outputTokens,total_tokens:inputTokens+outputTokens},
    },
  });
  if(!res.destroyed&&!res.writableEnded)res.end();
}

/** Convert Gemini generateContent request -> OpenAI Chat Completions request. */
export function geminiRequestToOpenAI(body,effectiveModel,stream){
  const messages=[];
  const sysParts=body?.systemInstruction?.parts??body?.system_instruction?.parts??[];
  const sysText=sysParts.map(p=>p?.text??'').filter(Boolean).join('\n');
  if(sysText)messages.push({role:'system',content:sysText});
  for(const turn of body?.contents??[]){
    const role=turn.role==='model'?'assistant':'user';
    const textParts=[];
    const toolCalls=[];
    for(const p of turn.parts??[]){
      if(typeof p?.text==='string')textParts.push(p.text);
      else if(p?.functionCall){
        toolCalls.push({
          id:`call_${randomUUID().slice(0,8)}`,
          type:'function',
          function:{name:p.functionCall.name||'tool',arguments:JSON.stringify(p.functionCall.args??{})},
        });
      }else if(p?.functionResponse){
        messages.push({
          role:'tool',
          tool_call_id:p.functionResponse.id||p.functionResponse.name||'call_0',
          content:JSON.stringify(p.functionResponse.response??{}),
        });
      }
    }
    if(role==='assistant'){
      if(textParts.length||toolCalls.length){
        messages.push({role:'assistant',content:textParts.join('')||null,...(toolCalls.length?{tool_calls:toolCalls}:{})});
      }
    }else if(textParts.length){
      messages.push({role:'user',content:textParts.join('\n')});
    }
  }
  const out={model:effectiveModel,messages,stream:Boolean(stream)};
  const gemThinking=body?.generationConfig?.thinkingConfig?.thinkingLevel??body?.generation_config?.thinking_config?.thinking_level;
  if(typeof gemThinking==='string'&&gemThinking.trim()){
    out.reasoning_effort=gemThinking.trim().toLowerCase();
  }
  const tools=[];
  for(const t of body?.tools??[]){
    for(const fn of t?.functionDeclarations??t?.function_declarations??[]){
      if(fn?.name){
        tools.push({
          type:'function',
          function:{
            name:fn.name,
            description:fn.description??'',
            parameters:fn.parameters??{type:'object',properties:{}},
          },
        });
      }
    }
  }
  if(tools.length)out.tools=tools;
  if(out.stream)out.stream_options={include_usage:true};
  return out;
}

/** Convert non-streaming OpenAI Chat Completions JSON -> Gemini generateContent JSON. */
export function openAIResponseToGemini(data){
  const msg=data?.choices?.[0]?.message??{};
  const parts=[];
  if(typeof msg.content==='string'&&msg.content)parts.push({text:msg.content});
  for(const tc of msg.tool_calls??[]){
    let args={};
    try{args=tc.function?.arguments?JSON.parse(tc.function.arguments):{};}catch{}
    parts.push({functionCall:{name:tc.function?.name||'tool',args}});
  }
  if(!parts.length)parts.push({text:''});
  return {
    candidates:[{
      content:{role:'model',parts},
      finishReason:'STOP',
      index:0,
    }],
    usageMetadata:{
      promptTokenCount:data?.usage?.prompt_tokens??0,
      candidatesTokenCount:data?.usage?.completion_tokens??0,
      totalTokenCount:data?.usage?.total_tokens??0,
    },
  };
}

async function streamOpenAIToGemini(upstream,res,isSse){
  if(isSse){
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache',Connection:'keep-alive'});
  }else{
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-cache'});
    res.write('[');
  }
  let first=true;
  const toolAcc=new Map();
  for await(const frame of iterateSseJson(upstream.body)){
    if(res.destroyed||res.writableEnded)break;
    if(frame.done||!frame.data)continue;
    const choice=frame.data.choices?.[0];
    const delta=choice?.delta??{};
    if(typeof delta.content==='string'&&delta.content){
      const payload={candidates:[{content:{role:'model',parts:[{text:delta.content}]},index:0}]};
      if(isSse)writeSseEvent(res,'',payload);
      else{res.write((first?'':',')+JSON.stringify(payload));first=false;}
    }
    if(Array.isArray(delta.tool_calls)){
      for(const tc of delta.tool_calls){
        const k=Number.isInteger(tc.index)?tc.index:0;
        const st=toolAcc.get(k)??{name:tc.function?.name||'tool',args:''};
        if(tc.function?.name)st.name=tc.function.name;
        if(tc.function?.arguments)st.args+=tc.function.arguments;
        toolAcc.set(k,st);
      }
    }
    if(choice?.finish_reason){
      const parts=[];
      for(const st of toolAcc.values()){
        let args={};
        try{args=st.args?JSON.parse(st.args):{};}catch{}
        parts.push({functionCall:{name:st.name,args}});
      }
      const payload={
        candidates:[{content:{role:'model',parts:parts.length?parts:[{text:''}]},finishReason:'STOP',index:0}],
        ...(frame.data.usage?{usageMetadata:{
          promptTokenCount:frame.data.usage.prompt_tokens??0,
          candidatesTokenCount:frame.data.usage.completion_tokens??0,
          totalTokenCount:frame.data.usage.total_tokens??0,
        }}:{}),
      };
      if(isSse)writeSseEvent(res,'',payload);
      else{res.write((first?'':',')+JSON.stringify(payload));first=false;}
    }
  }
  if(!isSse&&!res.destroyed&&!res.writableEnded)res.write(']');
  if(!res.destroyed&&!res.writableEnded)res.end();
}

/**
 * Local loopback HTTP bridge (127.0.0.1:<ephemeral-port>) that lets EVERY CLI harness
 * (Claude Code, Codex, Pi, OMP, OpenCode, Gemini, Cursor, ACP) share ONE single Key + Base URL
 * without ever writing the real master key to disk, with automatic cross-protocol translation.
 */
export class HarnessProtocolBridge{
  constructor({resolveUpstream,fetchImpl=fetch}={}){
    this.resolveUpstream=resolveUpstream;
    this.fetchImpl=fetchImpl;
    this.token='naumi-bridge-'+randomBytes(24).toString('hex');
    this.server=null;
    this.port=0;
    this.startPromise=null;
    // Per-origin capability cache in `auto` mode so fallback only probes once
    this.capabilities=new Map(); // origin -> { anthropicNative?: boolean, responsesNative?: boolean }
  }

  get baseUrl(){
    return this.port?`http://127.0.0.1:${this.port}`:'';
  }

  async ensureStarted(){
    if(this.server&&this.port)return {baseUrl:this.baseUrl,token:this.token,port:this.port};
    if(this.startPromise)return this.startPromise;
    this.startPromise=(async()=>{
      const server=http.createServer((req,res)=>{
        void this.handleRequest(req,res).catch(err=>{
          writeJson(res,err?.status??502,{error:{message:err?.message||'BRIDGE_INTERNAL_ERROR',type:'bridge_error'}});
        });
      });
      await new Promise((resolve,reject)=>{
        server.once('error',reject);
        server.listen(0,'127.0.0.1',()=>{
          server.off('error',reject);
          resolve();
        });
      });
      const addr=server.address();
      this.server=server;
      this.port=addr.port;
      server.unref?.();
      return {baseUrl:this.baseUrl,token:this.token,port:this.port};
    })().finally(()=>{this.startPromise=null;});
    return this.startPromise;
  }

  async close(){
    const s=this.server;
    this.server=null;
    this.port=0;
    if(!s)return;
    await new Promise(resolve=>s.close(()=>resolve()));
  }

  _cap(baseURL){
    let origin=baseURL;
    try{origin=new URL(baseURL).origin;}catch{}
    let entry=this.capabilities.get(origin);
    if(!entry){entry={};this.capabilities.set(origin,entry);}
    return entry;
  }

  async handleRequest(req,res){
    const urlObj=new URL(req.url||'/','http://127.0.0.1');
    const supplied=extractBridgeToken(req,urlObj);
    if(!safeTokenEquals(supplied,this.token)){
      writeJson(res,401,{error:{message:'Invalid bridge token',type:'authentication_error'}});
      return;
    }

    const upstream=await this.resolveUpstream?.();
    if(!upstream||!upstream.baseURL||!upstream.apiKey){
      writeJson(res,503,{error:{message:'Naumi 全局共享 Key 或 API URL 尚未配置，请先在「多引擎 Harness」设置中配置一次。',type:'configuration_error'}});
      return;
    }

    const ac=new AbortController();
    const onClose=()=>{if(!res.writableEnded)ac.abort();};
    res.on('close',onClose);
    let pathname=urlObj.pathname.replace(/\/+$/,'');
    let effectiveUpstream=upstream;
    // Support `/m/<encodedModel>/...` prefix so CLIs with client-side model allowlists (e.g. Claude Code / Gemini CLI)
    // can send a CLI-recognized model name while our bridge routes to the user's actual shared model cleanly!
    const modelPrefixMatch=pathname.match(/^\/m\/([^/]+)(\/.*)$/);
    if(modelPrefixMatch){
      const forcedModel=decodeURIComponent(modelPrefixMatch[1]);
      pathname=modelPrefixMatch[2];
      if(forcedModel){
        effectiveUpstream={...upstream,defaultModel:forcedModel,forceModel:true};
      }
    }
    try{
      if(req.method==='GET'&&(pathname==='/v1/models'||pathname==='/models')){
        await this.handleModels(effectiveUpstream,res,ac.signal);
        return;
      }
      if(req.method!=='POST'){
        writeJson(res,405,{error:{message:'Method not allowed'}});
        return;
      }
      const rawBuf=await readBody(req);
      let body={};
      try{body=rawBuf.length?JSON.parse(rawBuf.toString('utf8')):{};}catch{
        writeJson(res,400,{error:{message:'Invalid JSON body'}});
        return;
      }

      if(pathname==='/v1/chat/completions'||pathname==='/chat/completions'){
        await this.handleOpenAIChat(body,effectiveUpstream,res,ac.signal);
        return;
      }
      if(pathname==='/v1/responses'||pathname==='/responses'){
        await this.handleOpenAIResponses(body,effectiveUpstream,res,ac.signal);
        return;
      }
      if(pathname==='/v1/messages/count_tokens'||pathname==='/messages/count_tokens'){
        const est=Math.max(1,Math.ceil(JSON.stringify(body).length/4));
        writeJson(res,200,{input_tokens:est});
        return;
      }
      if(pathname==='/v1/messages'||pathname==='/messages'){
        await this.handleAnthropicMessages(body,req.headers,effectiveUpstream,res,ac.signal);
        return;
      }
      const geminiMatch=pathname.match(/^\/v1beta\/models\/([^/:]+):(generateContent|streamGenerateContent)$/);
      if(geminiMatch){
        await this.handleGemini(geminiMatch[1],geminiMatch[2],urlObj,body,effectiveUpstream,res,ac.signal);
        return;
      }
      writeJson(res,404,{error:{message:`Unsupported bridge path: ${pathname}`}});
    }finally{
      res.off('close',onClose);
    }
  }

  async handleModels(upstream,res,signal){
    const fallbackIds=[...new Set([upstream.defaultModel,...(upstream.models??[])].filter(Boolean))];
    const base=ensureTrailingV1(upstream.baseURL);
    try{
      const headers={accept:'application/json',authorization:'Bearer '+upstream.apiKey,'x-api-key':upstream.apiKey,'anthropic-version':'2023-06-01',...(upstream.headers??{})};
      const r=await this.fetchImpl(base+'/models',{method:'GET',headers,signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])});
      if(r.ok){
        const data=await r.json();
        if(Array.isArray(data?.data)){
          writeJson(res,200,data);
          return;
        }
      }else{
        await r.body?.cancel();
      }
    }catch{}
    writeJson(res,200,{
      object:'list',
      data:(fallbackIds.length?fallbackIds:['default']).map(id=>({id,object:'model',owned_by:'naumi-shared'})),
    });
  }

  async _fetchOpenAIChat(openAIBody,upstream,signal){
    const url=ensureTrailingV1(upstream.baseURL)+'/chat/completions';
    return this.fetchImpl(url,{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        Accept:openAIBody.stream?'text/event-stream':'application/json',
        Authorization:'Bearer '+upstream.apiKey,
        ...(upstream.headers??{}),
      },
      body:JSON.stringify(openAIBody),
      signal,
    });
  }

  async _fetchAnthropicMessages(anthBody,incomingHeaders,upstream,signal){
    const url=stripTrailingV1(upstream.baseURL)+'/v1/messages';
    const headers={
      'Content-Type':'application/json',
      Accept:anthBody.stream?'text/event-stream':'application/json',
      'x-api-key':upstream.apiKey,
      Authorization:'Bearer '+upstream.apiKey,
      'anthropic-version':String(incomingHeaders?.['anthropic-version']||'2023-06-01'),
      ...(upstream.headers??{}),
    };
    if(incomingHeaders?.['anthropic-beta'])headers['anthropic-beta']=String(incomingHeaders['anthropic-beta']);
    return this.fetchImpl(url,{method:'POST',headers,body:JSON.stringify(anthBody),signal});
  }

  async handleOpenAIChat(body,upstream,res,signal){
    const model=resolveEffectiveModel(body.model,upstream);
    if(upstream.protocol==='anthropic-messages'){
      const anthReq=openAIRequestToAnthropic(body,model);
      const up=await this._fetchAnthropicMessages(anthReq,{},upstream,signal);
      if(!up.ok){await pipeUpstreamResponse(up,res);return;}
      if(anthReq.stream){await streamAnthropicToOpenAI(up,res,body.model||model);return;}
      writeJson(res,200,anthropicResponseToOpenAI(await up.json(),body.model||model));
      return;
    }
    const payload={...body,model};
    const up=await this._fetchOpenAIChat(payload,upstream,signal);
    await pipeUpstreamResponse(up,res);
  }

  async handleOpenAIResponses(body,upstream,res,signal){
    const model=resolveEffectiveModel(body.model,upstream);
    const cap=this._cap(upstream.baseURL);
    const tryNative=upstream.protocol==='openai-responses'||(upstream.protocol==='auto'&&cap.responsesNative!==false);
    if(tryNative){
      const url=ensureTrailingV1(upstream.baseURL)+'/responses';
      const up=await this.fetchImpl(url,{
        method:'POST',
        headers:{
          'Content-Type':'application/json',
          Accept:body.stream?'text/event-stream':'application/json',
          Authorization:'Bearer '+upstream.apiKey,
          ...(upstream.headers??{}),
        },
        body:JSON.stringify({...body,model}),
        signal,
      });
      if(up.ok||upstream.protocol==='openai-responses'||![404,405,501].includes(up.status)){
        if(up.ok)cap.responsesNative=true;
        await pipeUpstreamResponse(up,res);
        return;
      }
      await up.body?.cancel();
      cap.responsesNative=false;
    }
    // Fallback: translate OpenAI Responses <-> Chat Completions (or Anthropic via Chat)
    const chatReq=responsesRequestToChat(body,model);
    if(upstream.protocol==='anthropic-messages'){
      // Translate Responses -> Chat -> Anthropic -> Chat -> Responses (non-streaming/streaming)
      const anthReq=openAIRequestToAnthropic(chatReq,model);
      const up=await this._fetchAnthropicMessages(anthReq,{},upstream,signal);
      if(!up.ok){await pipeUpstreamResponse(up,res);return;}
      if(!body.stream){
        const chatJson=anthropicResponseToOpenAI(await up.json(),body.model||model);
        writeJson(res,200,chatResponseToResponses(chatJson,body.model||model));
        return;
      }
      // Stream Anthropic -> Responses directly
      await this._streamAnthropicToResponses(up,res,body.model||model);
      return;
    }
    const up=await this._fetchOpenAIChat(chatReq,upstream,signal);
    if(!up.ok){await pipeUpstreamResponse(up,res);return;}
    if(body.stream){await streamChatToResponses(up,res,body.model||model);return;}
    writeJson(res,200,chatResponseToResponses(await up.json(),body.model||model));
  }

  async _streamAnthropicToResponses(upstream,res,requestedModel){
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache',Connection:'keep-alive'});
    const respId=`resp_${randomUUID().replaceAll('-','').slice(0,20)}`;
    const msgItemId=`msg_${randomUUID().replaceAll('-','').slice(0,16)}`;
    const createdAt=Math.floor(Date.now()/1000);
    let seq=0,textStarted=false,fullText='',inputTokens=0,outputTokens=0;
    const emit=(type,payload)=>writeSseEvent(res,type,{type,sequence_number:seq++,...payload});
    const base={id:respId,object:'response',created_at:createdAt,status:'in_progress',model:requestedModel,output:[]};
    emit('response.created',{response:base});
    for await(const frame of iterateSseJson(upstream.body)){
      const ev=frame.data;
      if(!ev)continue;
      if(ev.type==='message_start'&&ev.message?.usage)inputTokens=ev.message.usage.input_tokens??0;
      if(ev.type==='content_block_delta'&&ev.delta?.type==='text_delta'&&ev.delta.text){
        if(!textStarted){
          textStarted=true;
          emit('response.output_item.added',{output_index:0,item:{id:msgItemId,type:'message',status:'in_progress',role:'assistant',content:[]}});
          emit('response.content_part.added',{item_id:msgItemId,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
        }
        fullText+=ev.delta.text;
        emit('response.output_text.delta',{item_id:msgItemId,output_index:0,content_index:0,delta:ev.delta.text});
      }
      if(ev.type==='message_delta'&&ev.usage?.output_tokens!==undefined)outputTokens=ev.usage.output_tokens;
    }
    const finalOutput=[];
    if(textStarted){
      emit('response.output_text.done',{item_id:msgItemId,output_index:0,content_index:0,text:fullText});
      const part={type:'output_text',text:fullText,annotations:[]};
      emit('response.content_part.done',{item_id:msgItemId,output_index:0,content_index:0,part});
      const item={id:msgItemId,type:'message',status:'completed',role:'assistant',content:[part]};
      emit('response.output_item.done',{output_index:0,item});
      finalOutput.push(item);
    }
    emit('response.completed',{response:{id:respId,object:'response',created_at:createdAt,status:'completed',model:requestedModel,output:finalOutput,output_text:fullText,usage:{input_tokens:inputTokens,output_tokens:outputTokens,total_tokens:inputTokens+outputTokens}}});
    if(!res.destroyed&&!res.writableEnded)res.end();
  }

  async handleAnthropicMessages(body,incomingHeaders,upstream,res,signal){
    const model=resolveEffectiveModel(body.model,upstream);
    const cap=this._cap(upstream.baseURL);
    const tryNative=upstream.protocol==='anthropic-messages'||(upstream.protocol==='auto'&&cap.anthropicNative!==false);
    if(tryNative){
      const up=await this._fetchAnthropicMessages({...body,model},incomingHeaders,upstream,signal);
      if(up.ok||upstream.protocol==='anthropic-messages'||![400,404,405,501].includes(up.status)){
        if(up.ok)cap.anthropicNative=true;
        await pipeUpstreamResponse(up,res);
        return;
      }
      await up.body?.cancel();
      cap.anthropicNative=false;
    }
    const openAIReq=anthropicRequestToOpenAI(body,model);
    const up=await this._fetchOpenAIChat(openAIReq,upstream,signal);
    if(!up.ok){await pipeUpstreamResponse(up,res);return;}
    if(openAIReq.stream){await streamOpenAIToAnthropic(up,res,body.model||model);return;}
    writeJson(res,200,openAIResponseToAnthropic(await up.json(),body.model||model));
  }

  async handleGemini(pathModel,action,urlObj,body,upstream,res,signal){
    const stream=action==='streamGenerateContent';
    const isSse=urlObj.searchParams.get('alt')==='sse';
    const model=resolveEffectiveModel(decodeURIComponent(pathModel),upstream);
    if(upstream.protocol==='gemini'){
      const base=trimSlashes(upstream.baseURL).replace(/\/v1beta$/i,'');
      const qs=urlObj.search?urlObj.search:'';
      const up=await this.fetchImpl(`${base}/v1beta/models/${encodeURIComponent(model)}:${action}${qs}`,{
        method:'POST',
        headers:{'Content-Type':'application/json','x-goog-api-key':upstream.apiKey,...(upstream.headers??{})},
        body:JSON.stringify(body),
        signal,
      });
      await pipeUpstreamResponse(up,res);
      return;
    }
    const openAIReq=geminiRequestToOpenAI(body,model,stream);
    const up=await this._fetchOpenAIChat(openAIReq,upstream,signal);
    if(!up.ok){await pipeUpstreamResponse(up,res);return;}
    if(stream){await streamOpenAIToGemini(up,res,isSse);return;}
    writeJson(res,200,openAIResponseToGemini(await up.json()));
  }
}

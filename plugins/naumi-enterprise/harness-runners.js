import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {resolveCliLaunch} from './harness-catalog.js';
import {runAcpTurn,killProcessTree} from './harness-acp.js';
import {CodexAppServerSession,ClaudeBidiSession,PiOmpRpcSession} from './harness-persistent.js';
import {resolveAccountModelReasoning} from './model-reasoning.js';

function sessionHash(id){
  return createHash('sha256').update(String(id||'default')).digest('hex').slice(0,16);
}

function cleanRuntimeEnv(baseEnv=process.env,launchEnv={},useLocalBridge=false){
  const env={...baseEnv,...launchEnv};
  if(String(env.TERM??'').toLowerCase()==='dumb')delete env.TERM;
  if(useLocalBridge){
    // Ensure child CLIs (reqwest / undici / bun / node) connect straight to 127.0.0.1 loopback bridge
    // instead of routing localhost through Windows/corporate HTTP proxies (which causes 502 Bad Gateway).
    const existing=String(env.NO_PROXY||env.no_proxy||'').trim();
    const loopback='127.0.0.1,localhost,::1';
    env.NO_PROXY=existing?`${loopback},${existing}`:loopback;
    env.no_proxy=env.NO_PROXY;
    for(const k of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy']){
      delete env[k];
    }
  }
  return env;
}

/**
 * Format prior Naumi session messages as a compact handoff context block when a user
 * switches to a different harness mid-thread (just like T3 Code cross-provider thread continuity).
 */
export function buildCrossHarnessPrompt(latestUserPrompt,priorMessages=[],attachments=[]){
  const parts=[];
  const historyLines=[];
  const recent=priorMessages.slice(-12);
  for(const m of recent){
    if(!m||!['user','assistant'].includes(m.role))continue;
    const text=(m.content??[])
      .filter(b=>b?.type==='text'&&typeof b.text==='string')
      .map(b=>b.text.trim())
      .filter(Boolean)
      .join('\n');
    if(!text)continue;
    const clipped=text.length>1500?text.slice(0,1500)+'…':text;
    historyLines.push(`[${m.role==='assistant'?'Assistant':'User'}]\n${clipped}`);
  }
  if(historyLines.length){
    parts.push('<prior_conversation_context>\n以下为同一会话此前由其他引擎产生的对话上下文，请在此基础上无缝继续：\n\n'+historyLines.join('\n\n')+'\n</prior_conversation_context>');
  }
  if(attachments.length){
    parts.push('<attached_files>\n'+attachments.map(p=>`- ${p}`).join('\n')+'\n</attached_files>');
  }
  parts.push(String(latestUserPrompt||'').trim());
  return parts.filter(Boolean).join('\n\n');
}

async function* readJsonLines(child,signal){
  let buf='';
  let stderrTail='';
  let exited=false;
  let exitCode=0;
  let spawnErr=null;
  const queue=[];
  let wake=null;

  const push=item=>{
    queue.push(item);
    if(wake){const fn=wake;wake=null;fn();}
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    buf+=chunk;
    const lines=buf.split(/\r?\n/);
    buf=lines.pop()??'';
    for(const line of lines){
      const trimmed=line.trim();
      if(trimmed)push({kind:'line',line:trimmed});
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',chunk=>{
    stderrTail=(stderrTail+chunk).slice(-4000);
  });
  child.once('error',err=>{
    spawnErr=err;
    exited=true;
    push({kind:'end'});
  });
  child.once('exit',code=>{
    if(buf.trim()){
      push({kind:'line',line:buf.trim()});
      buf='';
    }
    exitCode=code??0;
    exited=true;
    push({kind:'end'});
  });

  const onAbort=()=>killProcessTree(child);
  signal?.addEventListener('abort',onAbort,{once:true});

  try{
    while(true){
      while(queue.length){
        const item=queue.shift();
        if(item.kind==='end')continue;
        let parsed=null;
        if(item.line.startsWith('{')){
          try{parsed=JSON.parse(item.line);}catch{}
        }
        yield {raw:item.line,json:parsed};
      }
      if(exited)break;
      await new Promise(resolve=>{wake=resolve;});
    }
    if(spawnErr&&!signal?.aborted)throw spawnErr;
    if(exitCode!==0&&!signal?.aborted){
      throw new Error(`CLI exited with code ${exitCode}${stderrTail?`: ${stderrTail.trim().slice(-500)}`:''}`);
    }
  }finally{
    signal?.removeEventListener('abort',onAbort);
    killProcessTree(child);
  }
}

// ── Isolated Runtime Config Writers (NEVER touch user's ~/.pi, ~/.omp, ~/.config/opencode!) ──

async function ensurePiConfigDir(runtimeRoot,sessionId,bridgeInfo,model){
  const root=path.join(runtimeRoot,'pi',sessionHash(sessionId));
  const sessionDir=path.join(root,'sessions');
  await fs.mkdir(sessionDir,{recursive:true});
  const resolved=resolveAccountModelReasoning({api:'openai-completions',wireModel:model,model:{id:model,reasoning:true}});
  const modelsJson={
    providers:{
      'naumi-shared':{
        baseUrl:`${bridgeInfo.baseUrl}/v1`,
        api:'openai-completions',
        apiKey:'$NAUMI_HARNESS_API_KEY',
        models:[{
          id:model,
          name:model,
          reasoning:resolved.reasoning,
          ...(resolved.thinkingLevelMap?{thinkingLevelMap:resolved.thinkingLevelMap}:{}),
          input:['text','image'],
          contextWindow:128000,
          maxTokens:16384,
        }],
      },
    },
  };
  await fs.writeFile(path.join(root,'models.json'),JSON.stringify(modelsJson,null,2),'utf8');
  return {agentDir:root,sessionDir};
}

async function ensureOmpConfigDir(runtimeRoot,sessionId,bridgeInfo,model){
  const root=path.join(runtimeRoot,'omp',sessionHash(sessionId));
  const sessionDir=path.join(root,'sessions');
  await fs.mkdir(sessionDir,{recursive:true});
  const resolved=resolveAccountModelReasoning({api:'openai-completions',wireModel:model,model:{id:model,reasoning:true}});
  const safeModel=JSON.stringify(model);
  const modelsYml=[
    'providers:',
    '  naumi-shared:',
    `    baseUrl: ${bridgeInfo.baseUrl}/v1`,
    '    api: openai-completions',
    '    apiKey: NAUMI_HARNESS_API_KEY',
    '    models:',
    `      - id: ${safeModel}`,
    `        name: ${safeModel}`,
    `        reasoning: ${resolved.reasoning}`,
    '        contextWindow: 128000',
    '        maxTokens: 16384',
    '',
  ].join('\n');
  await fs.writeFile(path.join(root,'models.yml'),modelsYml,'utf8');
  await fs.writeFile(path.join(root,'models.json'),JSON.stringify({
    providers:{
      'naumi-shared':{
        baseUrl:`${bridgeInfo.baseUrl}/v1`,
        api:'openai-completions',
        apiKey:'$NAUMI_HARNESS_API_KEY',
        models:[{id:model,name:model,reasoning:resolved.reasoning,...(resolved.thinkingLevelMap?{thinkingLevelMap:resolved.thinkingLevelMap}:{}),input:['text','image'],contextWindow:128000,maxTokens:16384}],
      },
    },
  },null,2),'utf8');
  return {agentDir:root,sessionDir};
}

async function ensureOpenCodeConfigFile(runtimeRoot,bridgeInfo,model){
  const root=path.join(runtimeRoot,'opencode');
  await fs.mkdir(root,{recursive:true});
  const cfgPath=path.join(root,'opencode.json');
  const cfg={
    $schema:'https://opencode.ai/config.json',
    provider:{
      'naumi-shared':{
        npm:'@ai-sdk/openai-compatible',
        name:'Naumi Shared',
        options:{
          baseURL:`${bridgeInfo.baseUrl}/v1`,
          apiKey:'{env:NAUMI_HARNESS_API_KEY}',
        },
        models:{
          [model]:{name:model},
        },
      },
    },
    model:`naumi-shared/${model}`,
  };
  await fs.writeFile(cfgPath,JSON.stringify(cfg,null,2),'utf8');
  return cfgPath;
}

// ── Per-Harness Concrete Runners ─────────────────────────────────────────────

async function ensureClaudeConfigDir(runtimeRoot,sessionId){
  const dir=path.join(runtimeRoot,'claude',sessionHash(sessionId));
  await fs.mkdir(dir,{recursive:true});
  return dir;
}

async function ensureGeminiConfigDir(runtimeRoot,sessionId){
  const homeDir=path.join(runtimeRoot,'gemini',sessionHash(sessionId));
  const dotGemini=path.join(homeDir,'.gemini');
  await fs.mkdir(dotGemini,{recursive:true});
  await fs.writeFile(
    path.join(dotGemini,'settings.json'),
    JSON.stringify({security:{auth:{selectedType:'gemini-api-key'}}},null,2),
    'utf8',
  );
  return homeDir;
}

/** 1. Claude Code CLI (`claude -p --output-format stream-json --verbose --include-partial-messages`) */
async function* runClaudeTurn(opts){
  const {launch,cwd,prompt,model,reasoningEffort,sessionId,remoteSessionId,permissionMode,authMode,bridgeInfo,runtimeRoot,extraArgs=[],signal}=opts;
  const args=['-p','--output-format','stream-json','--verbose','--include-partial-messages'];
  if(remoteSessionId)args.push('--resume',remoteSessionId);
  if(typeof reasoningEffort==='string'&&reasoningEffort&&reasoningEffort!=='off'){
    const claudeEffort=reasoningEffort==='minimal'?'low':reasoningEffort;
    if(['low','medium','high','xhigh','max'].includes(claudeEffort))args.push('--effort',claudeEffort);
  }

  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  if(authMode==='shared'&&bridgeInfo){
    // Isolate CLAUDE_CONFIG_DIR so Claude Code strictly uses our shared bridge key/URL
    // instead of falling back to user's personal ~/.claude OAuth login or settings.json overrides.
    const cfgDir=await ensureClaudeConfigDir(runtimeRoot,sessionId);
    env.CLAUDE_CONFIG_DIR=cfgDir;
    delete env.ANTHROPIC_AUTH_TOKEN;
    const wireModel=model&&/^claude-(?:sonnet|opus|haiku)-4-(?:[6-9]|\d{2})/i.test(model)?model:'claude-sonnet-4-6';
    env.ANTHROPIC_BASE_URL=model
      ?`${bridgeInfo.baseUrl}/m/${encodeURIComponent(model)}`
      :bridgeInfo.baseUrl;
    env.ANTHROPIC_API_KEY=bridgeInfo.token;
    env.ANTHROPIC_MODEL=wireModel;
    env.ANTHROPIC_DEFAULT_SONNET_MODEL=wireModel;
    env.ANTHROPIC_DEFAULT_OPUS_MODEL=wireModel;
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL=wireModel;
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1';
    env.DISABLE_TELEMETRY='1';
    args.push('--model',wireModel);
  }else if(model){
    args.push('--model',model);
  }

  if(permissionMode==='bypass'){
    args.push('--permission-mode','bypassPermissions','--dangerously-skip-permissions');
  }else if(permissionMode==='plan'){
    args.push('--permission-mode','plan');
  }else if(permissionMode==='auto'){
    args.push('--permission-mode','acceptEdits');
  }else{
    args.push('--permission-mode','dontAsk');
  }
  if(extraArgs.length)args.push(...extraArgs);

  const child=spawn(launch.command,[...launch.prefixArgs,...args],{
    cwd,env,stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true,
  });
  child.stdin.write(prompt);
  child.stdin.end();

  let streamedText=false;
  let streamedThinking=false;
  for await(const {json} of readJsonLines(child,signal)){
    if(!json)continue;
    if(json.session_id)yield {type:'session',remoteSessionId:String(json.session_id)};
    if(json.type==='stream_event'&&json.event){
      const ev=json.event;
      if(ev.type==='content_block_delta'&&ev.delta){
        if(ev.delta.type==='text_delta'&&ev.delta.text){
          streamedText=true;
          yield {type:'text',text:ev.delta.text};
        }else if(ev.delta.type==='thinking_delta'&&ev.delta.thinking){
          streamedThinking=true;
          yield {type:'reasoning',text:ev.delta.thinking};
        }
      }else if(ev.type==='content_block_start'&&ev.content_block?.type==='tool_use'){
        yield {type:'tool',id:ev.content_block.id||'',name:ev.content_block.name||'tool',status:'running',summary:`调用 ${ev.content_block.name||'tool'}`};
      }
      continue;
    }
    if(json.type==='assistant'&&Array.isArray(json.message?.content)){
      for(const b of json.message.content){
        if(b.type==='tool_use'){
          yield {type:'tool',id:b.id||'',name:b.name||'tool',status:'running',summary:`调用 ${b.name||'tool'}`};
        }else if(b.type==='thinking'&&b.thinking&&!streamedThinking){
          yield {type:'reasoning',text:b.thinking};
        }else if(b.type==='text'&&b.text&&!streamedText){
          streamedText=true;
          yield {type:'text',text:b.text};
        }
      }
      continue;
    }
    if(json.type==='result'){
      if(json.is_error){
        throw new Error(String(json.result||json.error||'Claude Code execution failed'));
      }
      if(!streamedText&&typeof json.result==='string'&&json.result){
        yield {type:'text',text:json.result};
      }
      if(json.usage){
        yield {type:'usage',usage:{
          inputTokens:json.usage.input_tokens??0,
          outputTokens:json.usage.output_tokens??0,
        }};
      }
    }
  }
}

/** 2. Codex CLI (`codex exec --json --skip-git-repo-check ... -`) */
async function* runCodexTurn(opts){
  const {launch,cwd,prompt,model,reasoningEffort,remoteSessionId,permissionMode,authMode,bridgeInfo,extraArgs=[],signal}=opts;
  const args=['exec'];
  if(remoteSessionId){
    args.push('resume',remoteSessionId);
  }
  args.push('--json','--skip-git-repo-check');
  if(!remoteSessionId)args.push('-C',cwd);
  if(model)args.push('--model',model);
  if(typeof reasoningEffort==='string'&&reasoningEffort){
    const codexEffort=reasoningEffort==='off'?'none':reasoningEffort;
    if(['none','minimal','low','medium','high','xhigh','max'].includes(codexEffort))args.push('--effort',codexEffort);
  }

  if(permissionMode==='bypass'){
    args.push('--dangerously-bypass-approvals-and-sandbox');
  }else if(permissionMode==='plan'){
    if(!remoteSessionId)args.push('-s','read-only');
  }else{
    if(!remoteSessionId)args.push('-s','workspace-write');
  }

  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  if(authMode==='shared'&&bridgeInfo){
    env.NAUMI_HARNESS_API_KEY=bridgeInfo.token;
    env.OPENAI_API_KEY=bridgeInfo.token;
    env.OPENAI_BASE_URL=`${bridgeInfo.baseUrl}/v1`;
    args.push(
      '-c','model_provider="naumi_shared"',
      '-c','model_providers.naumi_shared.name="Naumi Shared"',
      '-c',`model_providers.naumi_shared.base_url="${bridgeInfo.baseUrl}/v1"`,
      '-c','model_providers.naumi_shared.env_key="NAUMI_HARNESS_API_KEY"',
      '-c','model_providers.naumi_shared.wire_api="responses"',
    );
  }
  if(extraArgs.length)args.push(...extraArgs);
  args.push('-');

  const child=spawn(launch.command,[...launch.prefixArgs,...args],{
    cwd,env,stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true,
  });
  child.stdin.write(prompt);
  child.stdin.end();

  const emittedItemText=new Map();
  for await(const {json} of readJsonLines(child,signal)){
    if(!json)continue;
    if(json.type==='thread.started'&&json.thread_id){
      yield {type:'session',remoteSessionId:String(json.thread_id)};
      continue;
    }
    if((json.type==='item.started'||json.type==='item.updated'||json.type==='item.completed')&&json.item){
      const item=json.item;
      const itemId=String(item.id||item.type);
      if(item.type==='agent_message'||item.type==='message'){
        const full=typeof item.text==='string'?item.text:'';
        const prev=emittedItemText.get(itemId)||'';
        if(full.length>prev.length){
          emittedItemText.set(itemId,full);
          yield {type:'text',text:full.slice(prev.length)};
        }
      }else if(item.type==='reasoning'){
        const full=typeof item.text==='string'?item.text:'';
        const prev=emittedItemText.get('r:'+itemId)||'';
        if(full.length>prev.length){
          emittedItemText.set('r:'+itemId,full);
          yield {type:'reasoning',text:full.slice(prev.length)};
        }
      }else if(['command_execution','mcp_tool_call','file_change','web_search'].includes(item.type)){
        const summary=item.command||item.tool||item.query||item.type;
        yield {
          type:'tool',
          id:itemId,
          name:item.type,
          status:json.type==='item.completed'?'completed':'running',
          summary:String(summary).slice(0,160),
        };
      }
      continue;
    }
    if(json.type==='turn.completed'&&json.usage){
      yield {type:'usage',usage:{
        inputTokens:json.usage.input_tokens??0,
        outputTokens:json.usage.output_tokens??0,
      }};
      continue;
    }
    if(json.type==='turn.failed'||json.type==='error'){
      const msg=json.error?.message||json.message||'Codex execution failed';
      throw new Error(String(msg));
    }
  }
}

/** Shared JSONL parser for Pi (`pi --mode json`) and OMP (`omp --mode json`) */
async function* parsePiStyleStream(child,signal){
  let streamedText=false;
  let streamedThinking=false;
  for await(const {json,raw} of readJsonLines(child,signal)){
    if(!json){
      // Fallback: if CLI emitted plain stdout lines (non-JSON), don't silently drop them
      if(raw&&!raw.startsWith('Warning:'))yield {type:'text',text:raw+'\n'};
      continue;
    }
    if(json.type==='session'&&json.id){
      yield {type:'session',remoteSessionId:String(json.id)};
      continue;
    }
    if(json.type==='message_update'&&json.assistantMessageEvent){
      const ev=json.assistantMessageEvent;
      if(ev.type==='text_delta'&&ev.delta){
        streamedText=true;
        yield {type:'text',text:ev.delta};
      }else if(ev.type==='thinking_delta'&&ev.delta){
        streamedThinking=true;
        yield {type:'reasoning',text:ev.delta};
      }else if(ev.type==='toolcall_start'){
        const name=ev.partial?.content?.[ev.contentIndex]?.name||ev.toolName||'tool';
        yield {type:'tool',name,status:'running',summary:`调用 ${name}`};
      }
      continue;
    }
    if(json.type==='tool_execution_start'){
      yield {type:'tool',id:json.toolCallId||'',name:json.toolName||'tool',status:'running',summary:`执行 ${json.toolName||'tool'}`};
      continue;
    }
    if(json.type==='tool_execution_end'){
      yield {type:'tool',id:json.toolCallId||'',name:json.toolName||'tool',status:json.isError?'error':'completed',summary:`完成 ${json.toolName||'tool'}`};
      continue;
    }
    if(json.type==='message_end'&&json.message?.role==='assistant'){
      if(json.message.errorMessage){
        throw new Error(String(json.message.errorMessage));
      }
      if(!streamedText&&Array.isArray(json.message.content)){
        for(const b of json.message.content){
          if(b.type==='text'&&b.text){streamedText=true;yield {type:'text',text:b.text};}
          else if(b.type==='thinking'&&b.thinking&&!streamedThinking){yield {type:'reasoning',text:b.thinking};}
        }
      }
      if(json.message.usage){
        yield {type:'usage',usage:{
          inputTokens:json.message.usage.input??json.message.usage.inputTokens??0,
          outputTokens:json.message.usage.output??json.message.usage.outputTokens??0,
        }};
      }
    }
  }
}

/** 3. Pi Coding Agent (`pi --mode json -p ...`) */
async function* runPiTurn(opts){
  const {launch,cwd,prompt,model,reasoningEffort,sessionId,remoteSessionId,permissionMode,authMode,bridgeInfo,runtimeRoot,extraArgs=[],signal}=opts;
  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  const args=['--mode','json','-p'];
  const effectiveModel=model||'default';

  if(authMode==='shared'&&bridgeInfo){
    const {agentDir,sessionDir}=await ensurePiConfigDir(runtimeRoot,sessionId,bridgeInfo,effectiveModel);
    env.NAUMI_HARNESS_API_KEY=bridgeInfo.token;
    env.PI_OFFLINE='1';
    args.push('--agent-dir',agentDir,'--session-dir',sessionDir,'--provider','naumi-shared','--model',effectiveModel);
  }else if(model){
    args.push('--model',model);
  }
  if(typeof reasoningEffort==='string'&&['off','minimal','low','medium','high','xhigh','max'].includes(reasoningEffort)){
    args.push('--thinking',reasoningEffort);
  }

  const piSessionKey=remoteSessionId||`naumi-${sessionHash(sessionId)}`;
  args.push('--session-id',piSessionKey);
  if(permissionMode==='plan')args.push('--tools','read,grep,find,ls');
  else args.push('--approve');
  if(extraArgs.length)args.push(...extraArgs);
  args.push('--',prompt);

  yield {type:'session',remoteSessionId:piSessionKey};
  const child=spawn(launch.command,[...launch.prefixArgs,...args],{
    cwd,env,stdio:['ignore','pipe','pipe'],shell:false,windowsHide:true,
  });
  yield* parsePiStyleStream(child,signal);
}

/** 4. OMP / Oh My Pi (`omp --mode json -p ...`) */
async function* runOmpTurn(opts){
  const {launch,cwd,prompt,model,reasoningEffort,sessionId,remoteSessionId,permissionMode,authMode,bridgeInfo,runtimeRoot,extraArgs=[],signal}=opts;
  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  const args=['--mode','json','-p','--cwd',cwd,'--no-pty','--no-title'];
  const effectiveModel=model||'default';

  if(authMode==='shared'&&bridgeInfo){
    const {agentDir,sessionDir}=await ensureOmpConfigDir(runtimeRoot,sessionId,bridgeInfo,effectiveModel);
    env.PI_CODING_AGENT_DIR=agentDir;
    env.NAUMI_HARNESS_API_KEY=bridgeInfo.token;
    env.OPENAI_API_KEY=bridgeInfo.token;
    env.OPENAI_BASE_URL=`${bridgeInfo.baseUrl}/v1`;
    args.push('--session-dir',sessionDir,'--provider','naumi-shared','--model',`naumi-shared/${effectiveModel}`);
  }else if(model){
    args.push('--model',model);
  }
  if(typeof reasoningEffort==='string'&&['off','minimal','low','medium','high','xhigh','max'].includes(reasoningEffort)){
    args.push(`--thinking=${reasoningEffort}`);
  }

  if(remoteSessionId)args.push('--resume',remoteSessionId);
  if(permissionMode==='bypass'){
    args.push('--auto-approve','--approval-mode','yolo');
  }else if(permissionMode==='plan'){
    args.push('--tools','read,grep,glob');
  }else{
    args.push('--auto-approve','--approval-mode','write');
  }
  if(extraArgs.length)args.push(...extraArgs);
  args.push(prompt);

  const child=spawn(launch.command,[...launch.prefixArgs,...args],{
    cwd,env,stdio:['ignore','pipe','pipe'],shell:false,windowsHide:true,
  });
  yield* parsePiStyleStream(child,signal);
}

/** 5. OpenCode CLI (`opencode run --format json ...`) */
async function* runOpenCodeTurn(opts){
  const {launch,cwd,prompt,model,remoteSessionId,permissionMode,authMode,bridgeInfo,runtimeRoot,extraArgs=[],signal}=opts;
  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  const effectiveModel=model||'default';
  const args=['run','--format','json','--dir',cwd];

  if(authMode==='shared'&&bridgeInfo){
    const cfgPath=await ensureOpenCodeConfigFile(runtimeRoot,bridgeInfo,effectiveModel);
    env.OPENCODE_CONFIG=cfgPath;
    env.NAUMI_HARNESS_API_KEY=bridgeInfo.token;
    args.push('--model',`naumi-shared/${effectiveModel}`);
  }else if(model){
    args.push('--model',model);
  }

  if(remoteSessionId)args.push('-s',remoteSessionId);
  if(permissionMode==='bypass'||permissionMode==='auto')args.push('--auto');
  if(extraArgs.length)args.push(...extraArgs);
  args.push(prompt);

  const child=spawn(launch.command,[...launch.prefixArgs,...args],{
    cwd,env,stdio:['ignore','pipe','pipe'],shell:false,windowsHide:true,
  });

  for await(const {json} of readJsonLines(child,signal)){
    if(!json)continue;
    if(json.sessionID)yield {type:'session',remoteSessionId:String(json.sessionID)};
    const part=json.part??json;
    if(json.type==='text'&&typeof part.text==='string'&&part.text){
      yield {type:'text',text:part.text};
    }else if(json.type==='reasoning'&&typeof part.text==='string'&&part.text){
      yield {type:'reasoning',text:part.text};
    }else if(json.type==='tool_use'){
      const name=part.tool||part.name||'tool';
      yield {type:'tool',id:part.callID||'',name,status:part.state?.status||'completed',summary:`工具 ${name}`};
    }else if(json.type==='step_finish'&&part.tokens){
      yield {type:'usage',usage:{
        inputTokens:part.tokens.input??0,
        outputTokens:part.tokens.output??0,
      }};
    }else if(json.type==='error'){
      throw new Error(String(json.error?.message||json.message||'OpenCode execution failed'));
    }
  }
}

/** 6. Cursor Agent CLI (`cursor-agent -p --output-format stream-json --stream-partial-output`) */
async function* runCursorTurn(opts){
  const {launch,cwd,prompt,model,remoteSessionId,permissionMode,authMode,upstream,extraArgs=[],signal}=opts;
  const env=cleanRuntimeEnv(process.env,launch.env);
  const args=['-p','--output-format','stream-json','--stream-partial-output','--trust','--workspace',cwd];
  if(model)args.push('--model',model);
  if(remoteSessionId)args.push('--resume',remoteSessionId);
  if(permissionMode==='bypass'||permissionMode==='auto')args.push('--force');
  else if(permissionMode==='plan')args.push('--mode','plan');
  if(authMode==='shared'&&upstream?.apiKey){
    env.CURSOR_API_KEY=upstream.apiKey;
    if(upstream.baseURL&&/cursor/i.test(upstream.baseURL))env.CURSOR_API_ENDPOINT=upstream.baseURL;
  }
  if(extraArgs.length)args.push(...extraArgs);
  args.push(prompt);

  const child=spawn(launch.command,[...launch.prefixArgs,...args],{
    cwd,env,stdio:['ignore','pipe','pipe'],shell:false,windowsHide:true,
  });
  let streamed=false;
  for await(const {json} of readJsonLines(child,signal)){
    if(!json)continue;
    if(json.session_id)yield {type:'session',remoteSessionId:String(json.session_id)};
    if(json.type==='assistant'&&Array.isArray(json.message?.content)){
      for(const b of json.message.content){
        if(b.type==='text'&&b.text){streamed=true;yield {type:'text',text:b.text};}
      }
    }else if(json.type==='tool_call'){
      const name=json.tool_call?.name||json.subtype||'tool';
      yield {type:'tool',name,status:json.subtype==='completed'?'completed':'running',summary:String(name)};
    }else if(json.type==='result'){
      if(json.is_error)throw new Error(String(json.result||'Cursor Agent execution failed'));
      if(!streamed&&typeof json.result==='string'&&json.result)yield {type:'text',text:json.result};
    }
  }
}

/** 7. Gemini CLI (`gemini -p <prompt> -o stream-json --skip-trust`) */
async function* runGeminiTurn(opts){
  const {launch,cwd,prompt,model,sessionId,remoteSessionId,permissionMode,authMode,bridgeInfo,runtimeRoot,extraArgs=[],signal}=opts;
  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  const args=['-p',prompt,'-o','stream-json','--skip-trust'];

  if(authMode==='shared'&&bridgeInfo){
    // Isolate GEMINI_CLI_HOME with selectedType=gemini-api-key so Gemini CLI uses the shared bridge
    // cleanly instead of popping up an interactive browser OAuth prompt from ~/.gemini/settings.json.
    const gemHome=await ensureGeminiConfigDir(runtimeRoot,sessionId);
    const wireModel=model&&/^gemini-/i.test(model)?model:'gemini-2.5-flash';
    env.GEMINI_CLI_HOME=gemHome;
    env.GEMINI_API_KEY=bridgeInfo.token;
    env.GOOGLE_GEMINI_BASE_URL=model
      ?`${bridgeInfo.baseUrl}/m/${encodeURIComponent(model)}`
      :bridgeInfo.baseUrl;
    args.push('-m',wireModel);
  }else if(model){
    args.push('-m',model);
  }

  if(remoteSessionId)args.push('-r',remoteSessionId);
  if(permissionMode==='bypass'||permissionMode==='auto')args.push('--approval-mode','yolo');
  else if(permissionMode==='plan')args.push('--approval-mode','plan');
  else args.push('--approval-mode','auto_edit');
  if(extraArgs.length)args.push(...extraArgs);

  const child=spawn(launch.command,[...launch.prefixArgs,...args],{
    cwd,env,stdio:['ignore','pipe','pipe'],shell:false,windowsHide:true,
  });
  for await(const {json} of readJsonLines(child,signal)){
    if(!json)continue;
    if(json.session_id)yield {type:'session',remoteSessionId:String(json.session_id)};
    if(json.type==='message'&&json.role==='assistant'&&typeof json.content==='string'&&json.content){
      yield {type:'text',text:json.content};
    }else if(json.type==='tool_use'){
      yield {type:'tool',id:json.tool_id||'',name:json.tool_name||'tool',status:'running',summary:`调用 ${json.tool_name||'tool'}`};
    }else if(json.type==='tool_result'){
      yield {type:'tool',id:json.tool_id||'',name:json.tool_name||'tool',status:json.status||'completed',summary:`工具结果`};
    }else if(json.type==='result'&&json.stats){
      yield {type:'usage',usage:{
        inputTokens:json.stats.input_tokens??0,
        outputTokens:json.stats.output_tokens??0,
      }};
    }else if(json.type==='error'){
      throw new Error(String(json.message||json.error||'Gemini CLI execution failed'));
    }
  }
}

/** 8. Universal ACP Driver (Copilot, Kiro, FX, Muse, Antigravity, and Custom ACP Agents) */
async function* runGenericAcpHarness(opts){
  const {def,launch,cwd,prompt,model,remoteSessionId,permissionMode,authMode,bridgeInfo,extraArgs=[],signal,onInteraction=null}=opts;
  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  if(authMode==='shared'&&bridgeInfo){
    env.NAUMI_HARNESS_API_KEY=bridgeInfo.token;
    env.OPENAI_API_KEY=bridgeInfo.token;
    env.OPENAI_BASE_URL=`${bridgeInfo.baseUrl}/v1`;
    env.ANTHROPIC_API_KEY=bridgeInfo.token;
    env.ANTHROPIC_AUTH_TOKEN=bridgeInfo.token;
    env.ANTHROPIC_BASE_URL=bridgeInfo.baseUrl;
    env.GEMINI_API_KEY=bridgeInfo.token;
    env.GOOGLE_GEMINI_BASE_URL=bridgeInfo.baseUrl;
  }
  const acpArgs=[...(def.acpArgs??[]),...extraArgs];
  yield* runAcpTurn({
    launch,
    args:acpArgs,
    cwd,
    env,
    prompt,
    model,
    remoteSessionId,
    permissionMode,
    signal,
    onInteraction,
  });
}

async function* runPersistentCodex(opts){
  const {pool,sessionId,launch,cwd,prompt,model,reasoningEffort,remoteSessionId,permissionMode,authMode,bridgeInfo,extraArgs=[],signal,onInteraction=null}=opts;
  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  if(authMode==='shared'&&bridgeInfo){
    env.NAUMI_HARNESS_API_KEY=bridgeInfo.token;
    env.OPENAI_API_KEY=bridgeInfo.token;
    env.OPENAI_BASE_URL=`${bridgeInfo.baseUrl}/v1`;
  }
  const fp=JSON.stringify([cwd,authMode,bridgeInfo?.baseUrl||'',permissionMode,launch.resolvedPath,extraArgs]);
  const rt=pool
    ?pool.getOrCreate(sessionId,'codex',fp,()=>new CodexAppServerSession({launch,cwd,env,extraArgs,authMode,bridgeInfo,permissionMode}))
    :new CodexAppServerSession({launch,cwd,env,extraArgs,authMode,bridgeInfo,permissionMode});
  pool?.markActive(sessionId,rt);
  let yieldedAny=false;
  try{
    for await(const ev of rt.runTurn({prompt,model,reasoningEffort,permissionMode,remoteSessionId,signal,onInteraction})){
      yieldedAny=true;
      yield ev;
    }
  }catch(err){
    if(!yieldedAny&&!signal?.aborted&&/timed out|not supported|unknown command|ENOENT/i.test(String(err?.message||err))){
      // Fallback to codex exec --json if older binary lacks app-server
      rt.close();
      yield* runCodexTurn(opts);
      return;
    }
    throw err;
  }finally{
    pool?.clearActive(sessionId,rt);
    if(!pool)rt.close();
  }
}

async function* runPersistentClaude(opts){
  const {pool,sessionId,launch,cwd,prompt,model,reasoningEffort,remoteSessionId,permissionMode,authMode,bridgeInfo,runtimeRoot,extraArgs=[],signal,onInteraction=null}=opts;
  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  let wireModel=model;
  if(authMode==='shared'&&bridgeInfo){
    const cfgDir=await ensureClaudeConfigDir(runtimeRoot,sessionId);
    env.CLAUDE_CONFIG_DIR=cfgDir;
    delete env.ANTHROPIC_AUTH_TOKEN;
    wireModel=model&&/^claude-(?:sonnet|opus|haiku)-4-(?:[6-9]|\d{2})/i.test(model)?model:'claude-sonnet-4-6';
    env.ANTHROPIC_BASE_URL=model
      ?`${bridgeInfo.baseUrl}/m/${encodeURIComponent(model)}`
      :bridgeInfo.baseUrl;
    env.ANTHROPIC_API_KEY=bridgeInfo.token;
    env.ANTHROPIC_MODEL=wireModel;
    env.ANTHROPIC_DEFAULT_SONNET_MODEL=wireModel;
    env.ANTHROPIC_DEFAULT_OPUS_MODEL=wireModel;
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL=wireModel;
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1';
    env.DISABLE_TELEMETRY='1';
  }
  const fp=JSON.stringify([cwd,authMode,bridgeInfo?.baseUrl||'',permissionMode,wireModel,reasoningEffort,launch.resolvedPath,extraArgs]);
  const rt=pool
    ?pool.getOrCreate(sessionId,'claude',fp,()=>new ClaudeBidiSession({launch,cwd,env,model:wireModel,reasoningEffort,remoteSessionId,permissionMode,extraArgs}))
    :new ClaudeBidiSession({launch,cwd,env,model:wireModel,reasoningEffort,remoteSessionId,permissionMode,extraArgs});
  pool?.markActive(sessionId,rt);
  try{
    yield* rt.runTurn({prompt,signal,onInteraction});
  }finally{
    pool?.clearActive(sessionId,rt);
    if(!pool)rt.close();
  }
}

async function* runPersistentPi(opts){
  const {pool,sessionId,launch,cwd,prompt,model,reasoningEffort,remoteSessionId,permissionMode,authMode,bridgeInfo,runtimeRoot,extraArgs=[],signal,onInteraction=null}=opts;
  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  const effectiveModel=model||'default';
  const args=['--mode','rpc'];
  if(authMode==='shared'&&bridgeInfo){
    const {agentDir,sessionDir}=await ensurePiConfigDir(runtimeRoot,sessionId,bridgeInfo,effectiveModel);
    env.NAUMI_HARNESS_API_KEY=bridgeInfo.token;
    env.PI_OFFLINE='1';
    args.push('--agent-dir',agentDir,'--session-dir',sessionDir,'--provider','naumi-shared','--model',effectiveModel);
  }else if(model){
    args.push('--model',model);
  }
  if(typeof reasoningEffort==='string'&&['off','minimal','low','medium','high','xhigh','max'].includes(reasoningEffort)){
    args.push('--thinking',reasoningEffort);
  }
  const piSessionKey=remoteSessionId||`naumi-${sessionHash(sessionId)}`;
  args.push('--session-id',piSessionKey);
  if(permissionMode==='plan')args.push('--tools','read,grep,find,ls');
  else args.push('--approve');
  if(extraArgs.length)args.push(...extraArgs);

  const fp=JSON.stringify([cwd,authMode,bridgeInfo?.baseUrl||'',permissionMode,authMode==='shared'?effectiveModel:'',launch.resolvedPath,extraArgs]);
  const rt=pool
    ?pool.getOrCreate(sessionId,'pi',fp,()=>new PiOmpRpcSession({kind:'pi',launch,cwd,env,args,permissionMode}))
    :new PiOmpRpcSession({kind:'pi',launch,cwd,env,args,permissionMode});
  pool?.markActive(sessionId,rt);
  yield {type:'session',remoteSessionId:piSessionKey};
  try{
    yield* rt.runTurn({prompt,model:authMode==='shared'?`naumi-shared/${effectiveModel}`:model,reasoningEffort,permissionMode,signal,onInteraction});
  }finally{
    pool?.clearActive(sessionId,rt);
    if(!pool)rt.close();
  }
}

async function* runPersistentOmp(opts){
  const {pool,sessionId,launch,cwd,prompt,model,reasoningEffort,remoteSessionId,permissionMode,authMode,bridgeInfo,runtimeRoot,extraArgs=[],signal,onInteraction=null}=opts;
  const env=cleanRuntimeEnv(process.env,launch.env,authMode==='shared'&&Boolean(bridgeInfo));
  const effectiveModel=model||'default';
  const args=['--mode','rpc','--cwd',cwd,'--no-pty','--no-title'];
  if(authMode==='shared'&&bridgeInfo){
    const {agentDir,sessionDir}=await ensureOmpConfigDir(runtimeRoot,sessionId,bridgeInfo,effectiveModel);
    env.PI_CODING_AGENT_DIR=agentDir;
    env.NAUMI_HARNESS_API_KEY=bridgeInfo.token;
    env.OPENAI_API_KEY=bridgeInfo.token;
    env.OPENAI_BASE_URL=`${bridgeInfo.baseUrl}/v1`;
    args.push('--session-dir',sessionDir,'--provider','naumi-shared','--model',`naumi-shared/${effectiveModel}`);
  }else if(model){
    args.push('--model',model);
  }
  if(typeof reasoningEffort==='string'&&['off','minimal','low','medium','high','xhigh','max','auto'].includes(reasoningEffort)){
    args.push(`--thinking=${reasoningEffort}`);
  }
  if(remoteSessionId)args.push('--resume',remoteSessionId);
  if(permissionMode==='bypass'){
    args.push('--approval-mode','yolo');
  }else if(permissionMode==='plan'){
    args.push('--tools','read,grep,glob');
  }else if(permissionMode==='supervised'){
    args.push('--approval-mode','always-ask');
  }else{
    args.push('--approval-mode','write');
  }
  if(extraArgs.length)args.push(...extraArgs);

  const fp=JSON.stringify([cwd,authMode,bridgeInfo?.baseUrl||'',permissionMode,authMode==='shared'?effectiveModel:'',launch.resolvedPath,extraArgs]);
  const rt=pool
    ?pool.getOrCreate(sessionId,'omp',fp,()=>new PiOmpRpcSession({kind:'omp',launch,cwd,env,args,permissionMode}))
    :new PiOmpRpcSession({kind:'omp',launch,cwd,env,args,permissionMode});
  pool?.markActive(sessionId,rt);
  try{
    yield* rt.runTurn({prompt,model:authMode==='shared'?`naumi-shared/${effectiveModel}`:model,reasoningEffort,permissionMode,signal,onInteraction});
  }finally{
    pool?.clearActive(sessionId,rt);
    if(!pool)rt.close();
  }
}

/**
 * Unified dispatcher: resolves binary launch spec and runs the selected harness turn,
 * using persistent bidirectional runtimes for Codex / Claude / Pi / OMP (with interactive approval & steer)
 * and structured JSONL/ACP drivers for OpenCode / Cursor / Gemini / ACP agents.
 */
export async function* runExternalHarnessTurn(options){
  const {def,binaryOverride='',env=process.env,preferPersistent=true}=options;
  const candidates=binaryOverride?.trim()?[binaryOverride.trim()]:(def.commands??[]);
  let launch=null;
  for(const cand of candidates){
    launch=resolveCliLaunch(cand,env);
    if(launch)break;
  }
  if(!launch){
    throw new Error(`未在本机找到 ${def.name} CLI（尝试命令：${candidates.join(', ')||'未配置'}）。请先安装该 CLI 或在「多引擎 Harness」设置中指定可执行文件路径。`);
  }
  const ctx={...options,launch};
  switch(def.id){
    case 'claude':
      if(preferPersistent){yield* runPersistentClaude(ctx);return;}
      yield* runClaudeTurn(ctx);return;
    case 'codex':
      if(preferPersistent){yield* runPersistentCodex(ctx);return;}
      yield* runCodexTurn(ctx);return;
    case 'pi':
      if(preferPersistent){yield* runPersistentPi(ctx);return;}
      yield* runPiTurn(ctx);return;
    case 'omp':
      if(preferPersistent){yield* runPersistentOmp(ctx);return;}
      yield* runOmpTurn(ctx);return;
    case 'opencode':yield* runOpenCodeTurn(ctx);return;
    case 'cursor':yield* runCursorTurn(ctx);return;
    case 'gemini':yield* runGeminiTurn(ctx);return;
    default:yield* runGenericAcpHarness(ctx);return;
  }
}

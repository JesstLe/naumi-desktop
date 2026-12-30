import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {PRODUCT_VERSION} from './product-version.js';

/**
 * Cleanly terminate a child process and its Windows process tree without leaking orphan processes.
 */
export function killProcessTree(child){
  if(!child||child.exitCode!==null||child.killed)return;
  if(process.platform==='win32'&&Number.isInteger(child.pid)&&child.pid>0){
    try{
      execFile('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{});
    }catch{}
  }
  try{child.kill('SIGTERM');}catch{}
  const t=setTimeout(()=>{
    try{if(child.exitCode===null)child.kill('SIGKILL');}catch{}
  },1500);
  t.unref?.();
}

function isInsideDir(root,candidate){
  const rel=path.relative(path.resolve(root),path.resolve(candidate));
  return rel===''||(!rel.startsWith('..')&&!path.isAbsolute(rel));
}

function pickAcpPermissionOption(options,permissionMode){
  if(!Array.isArray(options)||!options.length)return null;
  const allowAll=permissionMode==='bypass'||permissionMode==='auto';
  if(allowAll){
    return options.find(o=>o?.kind==='allow_always')
      ??options.find(o=>o?.kind==='allow_once')
      ??options.find(o=>/allow|approve|accept/i.test(String(o?.optionId??o?.name??'')))
      ??options[0];
  }
  // Read-only / plan / supervised fallback: reject mutating requests safely in non-interactive ACP turn
  return options.find(o=>o?.kind==='reject_once')
    ??options.find(o=>o?.kind==='reject_always')
    ??options.find(o=>/reject|deny|cancel/i.test(String(o?.optionId??o?.name??'')))
    ??options.at(-1);
}

/**
 * Execute one turn against any Agent Client Protocol (ACP) compliant CLI over JSON-RPC 2.0 stdio
 * (compatible with Kiro, FX, Antigravity, Copilot ACP, Muse, OMP ACP, Gemini ACP, and custom ACP agents).
 */
export async function* runAcpTurn({
  launch,
  args=[],
  cwd,
  env,
  prompt,
  model='',
  remoteSessionId='',
  permissionMode='auto',
  signal,
  onInteraction=null,
  initTimeoutMs=20000,
}){
  const child=spawn(launch.command,[...launch.prefixArgs,...args],{
    cwd,
    env,
    stdio:['pipe','pipe','pipe'],
    shell:false,
    windowsHide:true,
  });

  let nextId=1;
  const pending=new Map(); // id -> { resolve, reject, timer }
  const eventQueue=[];
  let notifyWaiter=null;
  let stderrTail='';
  let ended=false;
  let fatalError=null;

  const pushEvent=ev=>{
    eventQueue.push(ev);
    if(notifyWaiter){
      const fn=notifyWaiter;
      notifyWaiter=null;
      fn();
    }
  };

  const writeMsg=obj=>{
    if(child.stdin.destroyed||child.stdin.writableEnded)return;
    child.stdin.write(JSON.stringify(obj)+'\n');
  };

  const sendRequest=(method,params,timeoutMs=0)=>new Promise((resolve,reject)=>{
    const id=nextId++;
    let timer=null;
    if(timeoutMs>0){
      timer=setTimeout(()=>{
        pending.delete(id);
        reject(new Error(`ACP request "${method}" timed out after ${timeoutMs}ms`));
      },timeoutMs);
      timer.unref?.();
    }
    pending.set(id,{resolve,reject,timer});
    writeMsg({jsonrpc:'2.0',id,method,params});
  });

  const handleServerRequest=async msg=>{
    const {id,method,params={}}=msg;
    try{
      if(method==='session/request_permission'){
        const toolName=params.toolCall?.title||params.toolCall?.name||'tool';
        let chosen=null;
        if(onInteraction&&(permissionMode==='supervised'||permissionMode==='plan')){
          const opts=Array.isArray(params.options)?params.options:[];
          const resp=await onInteraction({
            kind:'permission',
            title:`ACP Agent 请求权限：${toolName}`,
            summary:String(params.toolCall?.title||toolName),
            options:opts.map(o=>({id:String(o.optionId),label:String(o.name||o.kind||o.optionId)})),
          });
          if(resp?.value){
            chosen=opts.find(o=>String(o.optionId)===String(resp.value))??null;
          }else if(resp?.action==='allow'||resp?.action==='allow-session'){
            chosen=pickAcpPermissionOption(opts,'auto');
          }else{
            chosen=pickAcpPermissionOption(opts,'plan');
          }
        }else{
          chosen=pickAcpPermissionOption(params.options,permissionMode);
        }
        pushEvent({type:'tool',kind:'tool',name:toolName,title:toolName,status:chosen?.kind?.startsWith('allow')?'completed':'error',summary:`权限决策：${chosen?.name||chosen?.kind||'auto'}`});
        if(chosen?.optionId){
          writeMsg({jsonrpc:'2.0',id,result:{outcome:{outcome:'selected',optionId:chosen.optionId}}});
        }else{
          writeMsg({jsonrpc:'2.0',id,result:{outcome:{outcome:'cancelled'}}});
        }
        return;
      }
      if(method==='fs/read_text_file'){
        const target=path.resolve(cwd,String(params.path??''));
        if(!isInsideDir(cwd,target))throw new Error('Path outside workspace cwd');
        const content=await fs.readFile(target,'utf8');
        writeMsg({jsonrpc:'2.0',id,result:{content}});
        return;
      }
      if(method==='fs/write_text_file'){
        if(permissionMode==='plan')throw new Error('Write disabled in plan mode');
        const target=path.resolve(cwd,String(params.path??''));
        if(!isInsideDir(cwd,target))throw new Error('Path outside workspace cwd');
        await fs.mkdir(path.dirname(target),{recursive:true});
        await fs.writeFile(target,String(params.content??''),'utf8');
        writeMsg({jsonrpc:'2.0',id,result:{}});
        return;
      }
      writeMsg({jsonrpc:'2.0',id,error:{code:-32601,message:`Unsupported client method: ${method}`}});
    }catch(err){
      writeMsg({jsonrpc:'2.0',id,error:{code:-32000,message:String(err?.message||err)}});
    }
  };

  const handleNotification=msg=>{
    if(msg.method!=='session/update')return;
    const upd=msg.params?.update??msg.params??{};
    const kind=upd.sessionUpdate||upd.type||'';
    if(kind==='agent_message_chunk'){
      const text=typeof upd.content==='string'?upd.content:(upd.content?.text??'');
      if(text)pushEvent({type:'text',text});
    }else if(kind==='agent_thought_chunk'){
      const text=typeof upd.content==='string'?upd.content:(upd.content?.text??'');
      if(text)pushEvent({type:'reasoning',text});
    }else if(kind==='tool_call'||kind==='tool_call_update'){
      const name=upd.title||upd.toolName||upd.kind||'tool';
      const status=upd.status||(kind==='tool_call'?'running':'completed');
      pushEvent({type:'tool',id:upd.toolCallId||'',name,status,summary:upd.title||''});
    }
  };

  let lineBuf='';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    lineBuf+=chunk;
    const lines=lineBuf.split(/\r?\n/);
    lineBuf=lines.pop()??'';
    for(const line of lines){
      const trimmed=line.trim();
      if(!trimmed||!trimmed.startsWith('{'))continue;
      let msg;
      try{msg=JSON.parse(trimmed);}catch{continue;}
      if(msg.id!==undefined&&(Object.hasOwn(msg,'result')||Object.hasOwn(msg,'error'))){
        const p=pending.get(msg.id);
        if(p){
          pending.delete(msg.id);
          if(p.timer)clearTimeout(p.timer);
          if(msg.error)p.reject(new Error(msg.error.message||JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
      }else if(msg.id!==undefined&&typeof msg.method==='string'){
        void handleServerRequest(msg);
      }else if(typeof msg.method==='string'){
        handleNotification(msg);
      }
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data',chunk=>{
    stderrTail=(stderrTail+chunk).slice(-4000);
  });

  const failAll=err=>{
    for(const p of pending.values()){
      if(p.timer)clearTimeout(p.timer);
      p.reject(err);
    }
    pending.clear();
  };

  child.once('error',err=>{
    fatalError=err;
    ended=true;
    failAll(err);
    pushEvent({type:'_done'});
  });
  child.once('exit',(code,sig)=>{
    if(!ended&&code&&code!==0){
      fatalError=new Error(`ACP process exited with code ${code}${sig?` (${sig})`:''}${stderrTail?`: ${stderrTail.trim().slice(-400)}`:''}`);
      failAll(fatalError);
    }
    ended=true;
    pushEvent({type:'_done'});
  });

  let acpSessionId='';
  const onAbort=()=>{
    if(acpSessionId){
      try{writeMsg({jsonrpc:'2.0',method:'session/cancel',params:{sessionId:acpSessionId}});}catch{}
    }
    killProcessTree(child);
  };
  signal?.addEventListener('abort',onAbort,{once:true});

  // Drive ACP handshake & prompt in background while yielding events live
  const driver=(async()=>{
    try{
      await sendRequest('initialize',{
        protocolVersion:1,
        clientCapabilities:{fs:{readTextFile:true,writeTextFile:permissionMode!=='plan'},terminal:false},
        clientInfo:{name:'naumi-desktop',version:PRODUCT_VERSION},
      },initTimeoutMs);

      if(remoteSessionId){
        try{
          await sendRequest('session/load',{sessionId:remoteSessionId,cwd,mcpServers:[]},15000);
          acpSessionId=remoteSessionId;
        }catch{
          acpSessionId='';
        }
      }
      if(!acpSessionId){
        const created=await sendRequest('session/new',{cwd,mcpServers:[]},20000);
        acpSessionId=String(created?.sessionId||'');
      }
      if(acpSessionId){
        pushEvent({type:'session',remoteSessionId:acpSessionId});
      }
      if(model&&acpSessionId){
        try{
          await sendRequest('session/set_model',{sessionId:acpSessionId,modelId:model},8000);
        }catch{}
      }
      const res=await sendRequest('session/prompt',{
        sessionId:acpSessionId,
        prompt:[{type:'text',text:prompt}],
      });
      if(res?.usage){
        pushEvent({type:'usage',usage:{
          inputTokens:res.usage.inputTokens??res.usage.input_tokens??0,
          outputTokens:res.usage.outputTokens??res.usage.output_tokens??0,
        }});
      }
    }catch(err){
      if(!signal?.aborted)fatalError=err;
    }finally{
      ended=true;
      try{child.stdin.end();}catch{}
      await Promise.race([
        new Promise(resolve=>{if(child.exitCode!==null)resolve();else child.once('exit',resolve);}),
        new Promise(resolve=>setTimeout(resolve,300)),
      ]);
      killProcessTree(child);
      pushEvent({type:'_done'});
    }
  })();

  try{
    while(true){
      while(eventQueue.length){
        const ev=eventQueue.shift();
        if(ev.type==='_done')continue;
        yield ev;
      }
      if(ended)break;
      await new Promise(resolve=>{notifyWaiter=resolve;});
    }
    await driver;
    if(fatalError&&!signal?.aborted)throw fatalError;
  }finally{
    signal?.removeEventListener('abort',onAbort);
    killProcessTree(child);
  }
}

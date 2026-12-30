import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {PRODUCT_VERSION} from './product-version.js';
import {killProcessTree} from './harness-acp.js';

const DEFAULT_IDLE_MS=10*60*1000;

/**
 * Strict LF-only JSONL reader (never splits on Unicode U+2028/U+2029 inside JSON strings).
 */
export function attachLfJsonlReader(stream,onRecord){
  let buf='';
  stream.setEncoding('utf8');
  stream.on('data',chunk=>{
    buf+=chunk;
    let nl;
    while((nl=buf.indexOf('\n'))>=0){
      const raw=buf.slice(0,nl).replace(/\r$/,'');
      buf=buf.slice(nl+1);
      const trimmed=raw.trim();
      if(!trimmed)continue;
      let json=null;
      if(trimmed.startsWith('{')){
        try{json=JSON.parse(trimmed);}catch{}
      }
      onRecord({raw:trimmed,json});
    }
  });
  stream.on('end',()=>{
    const trimmed=buf.replace(/\r$/,'').trim();
    buf='';
    if(!trimmed)return;
    let json=null;
    if(trimmed.startsWith('{')){
      try{json=JSON.parse(trimmed);}catch{}
    }
    onRecord({raw:trimmed,json});
  });
}

function classifyToolKind(name=''){
  const low=String(name).toLowerCase();
  if(/(bash|shell|exec|command|terminal|run_)/.test(low))return 'command';
  if(/(edit|write|patch|file_change|apply_patch|read|cat|view)/.test(low))return 'file';
  if(/(grep|glob|find|search|web_search|ls|list)/.test(low))return 'search';
  if(/(mcp|__)/.test(low))return 'mcp';
  if(/(agent|task|subagent)/.test(low))return 'subagent';
  return 'tool';
}

function summarizeToolInput(name='',input={}){
  if(!input||typeof input!=='object')return {summary:'',files:[],detail:''};
  const cmd=input.command||input.cmd||input.script;
  const filePath=input.file_path||input.filePath||input.path||input.target_file;
  const pattern=input.pattern||input.query||input.search||input.glob;
  const files=filePath?[String(filePath)]:[];
  if(cmd){
    return {summary:String(cmd).slice(0,200),files,detail:String(cmd).slice(0,2000)};
  }
  if(filePath){
    return {summary:String(filePath),files,detail:input.old_string||input.new_string||input.content?JSON.stringify(input).slice(0,1200):String(filePath)};
  }
  if(pattern){
    return {summary:String(pattern).slice(0,180),files,detail:JSON.stringify(input).slice(0,800)};
  }
  const str=JSON.stringify(input);
  return {summary:str==='{}'?'':str.slice(0,160),files,detail:str==='{}'?'':str.slice(0,1000)};
}

function clipTail(text,max=2400){
  const s=String(text??'');
  return s.length>max?s.slice(-max):s;
}

class AsyncEventChannel{
  constructor(){
    this.queue=[];
    this.waiter=null;
    this.closed=false;
    this.error=null;
  }
  push(ev){
    if(this.closed)return;
    this.queue.push(ev);
    if(this.waiter){const w=this.waiter;this.waiter=null;w();}
  }
  finish(err=null){
    if(this.closed)return;
    this.error=err;
    this.closed=true;
    if(this.waiter){const w=this.waiter;this.waiter=null;w();}
  }
  async *[Symbol.asyncIterator](){
    while(true){
      while(this.queue.length){
        yield this.queue.shift();
      }
      if(this.closed)break;
      await new Promise(resolve=>{this.waiter=resolve;});
    }
    if(this.error)throw this.error;
  }
}

// ── 1. Codex CLI Persistent App-Server Runtime (`codex app-server`) ──────────

export class CodexAppServerSession{
  constructor({launch,cwd,env,extraArgs=[],authMode='native',bridgeInfo=null,permissionMode='auto'}){
    this.launch=launch;
    this.cwd=cwd;
    this.env=env;
    this.extraArgs=extraArgs;
    this.authMode=authMode;
    this.bridgeInfo=bridgeInfo;
    this.permissionMode=permissionMode;
    this.child=null;
    this.nextId=1;
    this.pending=new Map();
    this.stderrTail='';
    this.initialized=false;
    this.closed=false;
    this.threadId='';
    this.activeTurnId='';
    this.activeChannel=null;
    this.activeInteractionHandler=null;
    this.autoApprovedSession=false;
    this.lastUsedAt=Date.now();
  }

  get alive(){
    return Boolean(this.child&&this.child.exitCode===null&&!this.closed);
  }

  _write(obj){
    if(!this.child||this.child.stdin.destroyed||this.child.stdin.writableEnded)return;
    this.child.stdin.write(JSON.stringify(obj)+'\n');
  }

  _request(method,params={},timeoutMs=25000){
    return new Promise((resolve,reject)=>{
      if(!this.alive){reject(new Error('Codex app-server is not running'));return;}
      const id=this.nextId++;
      let timer=null;
      if(timeoutMs>0){
        timer=setTimeout(()=>{
          this.pending.delete(id);
          reject(new Error(`Codex app-server "${method}" timed out after ${timeoutMs}ms`));
        },timeoutMs);
        timer.unref?.();
      }
      this.pending.set(id,{resolve,reject,timer});
      this._write({jsonrpc:'2.0',id,method,params});
    });
  }

  _failAll(err){
    for(const p of this.pending.values()){
      if(p.timer)clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    if(this.activeChannel){
      const ch=this.activeChannel;
      this.activeChannel=null;
      this.activeTurnId='';
      ch.finish(err);
    }
  }

  async ensureStarted(){
    if(this.alive&&this.initialized)return;
    const args=['app-server'];
    if(this.authMode==='shared'&&this.bridgeInfo){
      args.push(
        '-c','model_provider="naumi_shared"',
        '-c','model_providers.naumi_shared.name="Naumi Shared"',
        '-c',`model_providers.naumi_shared.base_url="${this.bridgeInfo.baseUrl}/v1"`,
        '-c','model_providers.naumi_shared.env_key="NAUMI_HARNESS_API_KEY"',
        '-c','model_providers.naumi_shared.wire_api="responses"',
      );
    }
    if(this.extraArgs.length)args.push(...this.extraArgs);

    this.closed=false;
    this.child=spawn(this.launch.command,[...this.launch.prefixArgs,...args],{
      cwd:this.cwd,
      env:this.env,
      stdio:['pipe','pipe','pipe'],
      shell:false,
      windowsHide:true,
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data',d=>{this.stderrTail=clipTail(this.stderrTail+d,4000);});
    this.child.once('error',err=>{
      this.initialized=false;
      this._failAll(err);
    });
    this.child.once('exit',code=>{
      this.initialized=false;
      if(!this.closed){
        const err=new Error(`Codex app-server exited (code ${code})${this.stderrTail?`: ${this.stderrTail.trim().slice(-400)}`:''}`);
        this._failAll(err);
      }
    });

    attachLfJsonlReader(this.child.stdout,({json})=>{
      if(!json)return;
      if(json.id!==undefined&&(Object.hasOwn(json,'result')||Object.hasOwn(json,'error'))){
        const p=this.pending.get(json.id);
        if(p){
          this.pending.delete(json.id);
          if(p.timer)clearTimeout(p.timer);
          if(json.error)p.reject(new Error(json.error.message||JSON.stringify(json.error)));
          else p.resolve(json.result);
        }
        return;
      }
      if(json.id!==undefined&&typeof json.method==='string'){
        void this._handleServerRequest(json);
        return;
      }
      if(typeof json.method==='string'){
        this._handleNotification(json);
      }
    });

    await this._request('initialize',{
      clientInfo:{name:'naumi-desktop',version:PRODUCT_VERSION},
      capabilities:{experimentalApi:true},
    },15000);
    this._write({jsonrpc:'2.0',method:'initialized',params:{}});
    this.initialized=true;
  }

  async _handleServerRequest(msg){
    const {id,method,params={}}=msg;
    try{
      if(method==='item/commandExecution/requestApproval'||method==='execCommandApproval'){
        const command=Array.isArray(params.command)?params.command.join(' '):String(params.command||'');
        if(this.permissionMode==='bypass'||this.autoApprovedSession){
          this._write({jsonrpc:'2.0',id,result:{decision:'accept'}});
          return;
        }
        const decision=await this._askInteraction({
          kind:'command',
          title:'Codex 请求执行命令',
          summary:command.slice(0,220),
          detail:params.reason?`${params.reason}\n\n$ ${command}`:`$ ${command}`,
          command,
          cwd:params.cwd||this.cwd,
          options:[
            {id:'allow',label:'允许一次',tone:'primary'},
            {id:'allow-session',label:'本会话总是允许'},
            {id:'deny',label:'拒绝',tone:'danger'},
          ],
        });
        const mapped=decision?.action==='allow-session'
          ?(this.autoApprovedSession=true,'acceptForSession')
          :(decision?.action==='allow'?'accept':(decision?.action==='cancel'?'cancel':'decline'));
        this._write({jsonrpc:'2.0',id,result:{decision:mapped}});
        return;
      }
      if(method==='item/fileChange/requestApproval'||method==='applyPatchApproval'){
        const files=params.fileChanges&&typeof params.fileChanges==='object'?Object.keys(params.fileChanges):[];
        if(this.permissionMode==='bypass'||this.permissionMode==='auto'||this.autoApprovedSession){
          this._write({jsonrpc:'2.0',id,result:{decision:'accept'}});
          return;
        }
        const decision=await this._askInteraction({
          kind:'file_change',
          title:'Codex 请求修改文件',
          summary:files.length?files.join(', '):(params.grantRoot||'工作区文件变更'),
          detail:params.reason||files.join('\n'),
          files,
          options:[
            {id:'allow',label:'允许修改',tone:'primary'},
            {id:'allow-session',label:'本会话总是允许'},
            {id:'deny',label:'拒绝',tone:'danger'},
          ],
        });
        const mapped=decision?.action==='allow-session'
          ?(this.autoApprovedSession=true,'acceptForSession')
          :(decision?.action==='allow'?'accept':(decision?.action==='cancel'?'cancel':'decline'));
        this._write({jsonrpc:'2.0',id,result:{decision:mapped}});
        return;
      }
      if(method==='item/tool/requestUserInput'){
        const questions=Array.isArray(params.questions)?params.questions:[];
        const resp=await this._askInteraction({
          kind:'question',
          title:'Codex 需要你的确认或输入',
          summary:questions[0]?.question||questions[0]?.header||'请补充信息',
          questions:questions.map((q,idx)=>({
            id:String(q.id||`q_${idx}`),
            header:String(q.header||''),
            question:String(q.question||''),
            options:Array.isArray(q.options)?q.options.map(o=>({
              label:String(o.label||o),
              description:String(o.description||''),
            })):[],
            isOther:Boolean(q.isOther),
          })),
        });
        const answers={};
        if(resp?.answers&&typeof resp.answers==='object'){
          for(const [qId,val] of Object.entries(resp.answers)){
            const arr=Array.isArray(val)?val.map(String):(val?[String(val)]:[]);
            answers[qId]={answers:arr};
          }
        }else if(resp?.value){
          const firstId=String(questions[0]?.id||'q_0');
          answers[firstId]={answers:[String(resp.value)]};
        }
        this._write({jsonrpc:'2.0',id,result:{answers}});
        return;
      }
      if(method==='item/permissions/requestApproval'){
        if(this.permissionMode==='bypass'||this.autoApprovedSession){
          this._write({jsonrpc:'2.0',id,result:{permissions:params.permissions??{},scope:'session'}});
          return;
        }
        const decision=await this._askInteraction({
          kind:'permission',
          title:'Codex 请求额外沙箱权限',
          summary:params.reason||'请求扩展文件系统或网络访问权限',
          detail:JSON.stringify(params.permissions??{},null,2),
          options:[
            {id:'allow',label:'允许一次',tone:'primary'},
            {id:'allow-session',label:'本会话允许'},
            {id:'deny',label:'拒绝',tone:'danger'},
          ],
        });
        const granted=decision?.action==='allow'||decision?.action==='allow-session';
        this._write({jsonrpc:'2.0',id,result:{
          permissions:granted?(params.permissions??{}):{},
          scope:decision?.action==='allow-session'?'session':'turn',
        }});
        return;
      }
      this._write({jsonrpc:'2.0',id,error:{code:-32601,message:`Unsupported server request: ${method}`}});
    }catch(err){
      this._write({jsonrpc:'2.0',id,error:{code:-32000,message:String(err?.message||err)}});
    }
  }

  async _askInteraction(req){
    if(this.activeInteractionHandler){
      return this.activeInteractionHandler(req);
    }
    return {action:this.permissionMode==='plan'||this.permissionMode==='supervised'?'deny':'allow'};
  }

  _handleNotification(msg){
    const ch=this.activeChannel;
    const {method,params={}}=msg;
    if(!ch)return;

    if(method==='turn/started'&&params.turn?.id){
      this.activeTurnId=String(params.turn.id);
      return;
    }
    if(method==='item/agentMessage/delta'&&typeof params.delta==='string'&&params.delta){
      ch.push({type:'text',text:params.delta});
      return;
    }
    if((method==='item/reasoning/summaryTextDelta'||method==='item/reasoning/textDelta')&&typeof params.delta==='string'&&params.delta){
      ch.push({type:'reasoning',text:params.delta});
      return;
    }
    if(method==='item/started'||method==='item/completed'){
      const item=params.item;
      if(!item)return;
      const done=method==='item/completed';
      const itemId=String(item.id||item.type||randomUUID());
      if(item.type==='commandExecution'||item.type==='command_execution'){
        const cmd=Array.isArray(item.command)?item.command.join(' '):String(item.command||'shell');
        ch.push({
          type:'tool',
          id:itemId,
          kind:'command',
          name:'Bash',
          title:cmd.slice(0,96),
          status:done?(item.status==='failed'||(typeof item.exitCode==='number'&&item.exitCode!==0)?'error':'completed'):'running',
          summary:cmd.slice(0,220),
          detail:item.aggregatedOutput?clipTail(item.aggregatedOutput,2000):'',
          exitCode:typeof item.exitCode==='number'?item.exitCode:undefined,
        });
      }else if(item.type==='fileChange'||item.type==='file_change'){
        const changes=Array.isArray(item.changes)?item.changes:[];
        const files=changes.map(c=>String(c.path||c.filePath||'')).filter(Boolean);
        const diffPreview=changes.map(c=>c.diff||'').filter(Boolean).join('\n').slice(0,2400);
        ch.push({
          type:'tool',
          id:itemId,
          kind:'file',
          name:'Edit',
          title:files.length?`修改 ${files[0]}${files.length>1?` 等 ${files.length} 个文件`:''}`:'文件变更',
          status:done?(item.status==='failed'?'error':'completed'):'running',
          summary:files.join(', ')||'文件变更',
          files,
          detail:diffPreview,
        });
      }else if(item.type==='mcpToolCall'||item.type==='mcp_tool_call'){
        const toolName=item.tool||item.name||'mcp';
        ch.push({
          type:'tool',
          id:itemId,
          kind:'mcp',
          name:String(toolName),
          title:`MCP · ${toolName}`,
          status:done?(item.status==='failed'?'error':'completed'):'running',
          summary:item.server?`${item.server}/${toolName}`:String(toolName),
        });
      }else if(item.type==='webSearch'||item.type==='web_search'){
        ch.push({
          type:'tool',
          id:itemId,
          kind:'search',
          name:'WebSearch',
          title:String(item.query||'网络检索').slice(0,96),
          status:done?'completed':'running',
          summary:String(item.query||''),
        });
      }
      return;
    }
    if(method==='item/commandExecution/outputDelta'&&params.itemId&&typeof params.delta==='string'){
      ch.push({type:'tool_delta',id:String(params.itemId),delta:params.delta});
      return;
    }
    if((method==='item/fileChange/outputDelta'||method==='item/fileChange/patchUpdated')&&params.itemId){
      const delta=typeof params.delta==='string'?params.delta:(typeof params.patch==='string'?params.patch:'');
      if(delta)ch.push({type:'tool_delta',id:String(params.itemId),delta});
      return;
    }
    if(method==='thread/tokenUsage/updated'&&params.tokenUsage){
      const last=params.tokenUsage.last||params.tokenUsage.total||params.tokenUsage;
      ch.push({type:'usage',usage:{
        inputTokens:Number(last.inputTokens??last.input_tokens??0),
        outputTokens:Number(last.outputTokens??last.output_tokens??0),
      }});
      return;
    }
    if(method==='turn/completed'){
      const turn=params.turn??{};
      this.activeTurnId='';
      this.activeChannel=null;
      this.lastUsedAt=Date.now();
      if(turn.status==='failed'){
        ch.finish(new Error(String(turn.error?.message||'Codex turn failed')));
      }else{
        ch.finish(null);
      }
      return;
    }
    if(method==='error'&&params.willRetry===false){
      const errMsg=String(params.error?.message||params.message||'Codex app-server error');
      this.activeTurnId='';
      this.activeChannel=null;
      ch.finish(new Error(errMsg));
    }
  }

  _mapPolicy(permissionMode){
    if(permissionMode==='bypass'){
      return {approvalPolicy:'never',sandbox:'danger-full-access',sandboxPolicy:{type:'dangerFullAccess'}};
    }
    if(permissionMode==='plan'){
      return {approvalPolicy:'untrusted',sandbox:'read-only',sandboxPolicy:{type:'readOnly',networkAccess:false}};
    }
    if(permissionMode==='supervised'){
      return {approvalPolicy:'on-request',sandbox:'workspace-write',sandboxPolicy:undefined};
    }
    return {approvalPolicy:'on-request',sandbox:'workspace-write',sandboxPolicy:undefined};
  }

  async *runTurn({prompt,model='',reasoningEffort='',permissionMode='auto',remoteSessionId='',signal,onInteraction=null}){
    await this.ensureStarted();
    this.permissionMode=permissionMode;
    this.activeInteractionHandler=onInteraction;
    this.lastUsedAt=Date.now();
    const {approvalPolicy,sandbox,sandboxPolicy}=this._mapPolicy(permissionMode);

    if(!this.threadId){
      if(remoteSessionId){
        try{
          const resumed=await this._request('thread/resume',{
            threadId:remoteSessionId,
            cwd:this.cwd,
            ...(model?{model}:{}),
            approvalPolicy,
            sandbox,
          },20000);
          this.threadId=String(resumed?.thread?.id||remoteSessionId);
        }catch{
          this.threadId='';
        }
      }
      if(!this.threadId){
        const started=await this._request('thread/start',{
          cwd:this.cwd,
          ...(model?{model}:{}),
          ...(this.authMode==='shared'&&this.bridgeInfo?{modelProvider:'naumi_shared'}:{}),
          approvalPolicy,
          sandbox,
        },20000);
        this.threadId=String(started?.thread?.id||'');
      }
    }
    if(this.threadId){
      yield {type:'session',remoteSessionId:this.threadId};
    }

    const channel=new AsyncEventChannel();
    this.activeChannel=channel;

    const onAbort=()=>{
      void this.abort();
      channel.finish(null);
    };
    signal?.addEventListener('abort',onAbort,{once:true});

    try{
      const codexEffort=reasoningEffort==='off'?'none':reasoningEffort;
      const validEffort=typeof codexEffort==='string'&&['none','minimal','low','medium','high','xhigh'].includes(codexEffort)
        ?codexEffort
        :'';
      const startedTurn=await this._request('turn/start',{
        threadId:this.threadId,
        input:[{type:'text',text:prompt}],
        ...(model?{model}:{}),
        ...(validEffort?{effort:validEffort}:{}),
        approvalPolicy,
        ...(sandboxPolicy?{sandboxPolicy}:{}),
      },25000);
      if(startedTurn?.turn?.id)this.activeTurnId=String(startedTurn.turn.id);

      for await(const ev of channel){
        yield ev;
      }
    }finally{
      signal?.removeEventListener('abort',onAbort);
      this.activeInteractionHandler=null;
      if(this.activeChannel===channel)this.activeChannel=null;
      this.lastUsedAt=Date.now();
    }
  }

  async steer(message){
    if(!this.alive||!this.threadId||!this.activeTurnId)return false;
    await this._request('turn/steer',{
      threadId:this.threadId,
      expectedTurnId:this.activeTurnId,
      input:[{type:'text',text:String(message)}],
    },10000);
    return true;
  }

  async abort(){
    if(!this.alive||!this.threadId||!this.activeTurnId)return;
    try{
      await this._request('turn/interrupt',{threadId:this.threadId,turnId:this.activeTurnId},5000);
    }catch{}
  }

  close(){
    this.closed=true;
    this.initialized=false;
    this._failAll(new Error('Session closed'));
    if(this.child){
      try{this.child.stdin.end();}catch{}
      killProcessTree(this.child);
      this.child=null;
    }
  }
}

// ── 2. Claude Code Persistent Bidirectional stream-json Session ──────────────

export class ClaudeBidiSession{
  constructor({launch,cwd,env,model='',reasoningEffort='',remoteSessionId='',permissionMode='auto',extraArgs=[]}){
    this.launch=launch;
    this.cwd=cwd;
    this.env=env;
    this.model=model;
    this.reasoningEffort=reasoningEffort;
    this.remoteSessionId=remoteSessionId;
    this.permissionMode=permissionMode;
    this.extraArgs=extraArgs;
    this.child=null;
    this.closed=false;
    this.stderrTail='';
    this.activeChannel=null;
    this.activeInteractionHandler=null;
    this.autoApprovedSession=false;
    this.streamedText=false;
    this.streamedThinking=false;
    this.toolBlocks=new Map(); // content_block index -> { id, name, inputJson }
    this.lastUsedAt=Date.now();
  }

  get alive(){
    return Boolean(this.child&&this.child.exitCode===null&&!this.closed);
  }

  _write(obj){
    if(!this.child||this.child.stdin.destroyed||this.child.stdin.writableEnded)return;
    this.child.stdin.write(JSON.stringify(obj)+'\n');
  }

  ensureStarted(){
    if(this.alive)return;
    const args=[
      '-p',
      '--input-format','stream-json',
      '--output-format','stream-json',
      '--verbose',
      '--include-partial-messages',
    ];
    if(this.remoteSessionId)args.push('--resume',this.remoteSessionId);
    if(this.model)args.push('--model',this.model);
    if(typeof this.reasoningEffort==='string'&&this.reasoningEffort&&this.reasoningEffort!=='off'){
      const e=this.reasoningEffort==='minimal'?'low':this.reasoningEffort;
      if(['low','medium','high','xhigh','max'].includes(e))args.push('--effort',e);
    }

    if(this.permissionMode==='bypass'){
      args.push('--permission-mode','bypassPermissions','--dangerously-skip-permissions');
    }else if(this.permissionMode==='plan'){
      args.push('--permission-mode','plan');
    }else if(this.permissionMode==='auto'){
      args.push('--permission-mode','acceptEdits','--permission-prompts','host');
    }else{
      args.push('--permission-mode','default','--permission-prompts','host');
    }
    if(this.extraArgs.length)args.push(...this.extraArgs);

    this.closed=false;
    this.child=spawn(this.launch.command,[...this.launch.prefixArgs,...args],{
      cwd:this.cwd,
      env:this.env,
      stdio:['pipe','pipe','pipe'],
      shell:false,
      windowsHide:true,
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data',d=>{this.stderrTail=clipTail(this.stderrTail+d,4000);});
    this.child.once('error',err=>{
      if(this.activeChannel){
        const ch=this.activeChannel;this.activeChannel=null;ch.finish(err);
      }
    });
    this.child.once('exit',code=>{
      if(!this.closed&&this.activeChannel){
        const ch=this.activeChannel;this.activeChannel=null;
        ch.finish(code&&code!==0?new Error(`Claude Code exited with code ${code}${this.stderrTail?`: ${this.stderrTail.trim().slice(-400)}`:''}`):null);
      }
    });

    attachLfJsonlReader(this.child.stdout,({json})=>{
      if(!json)return;
      this._handleMessage(json);
    });
  }

  async _handleControlRequest(msg){
    const reqId=msg.request_id||msg.id;
    const req=msg.request??{};
    if(req.subtype==='can_use_tool'){
      const toolName=String(req.tool_name||req.toolName||'tool');
      const input=req.input&&typeof req.input==='object'?req.input:{};
      const sendAllow=(updatedInput=input)=>{
        this._write({
          type:'control_response',
          response:{subtype:'success',request_id:reqId,response:{behavior:'allow',updatedInput}},
        });
      };
      const sendDeny=(message='用户拒绝了该工具操作')=>{
        this._write({
          type:'control_response',
          response:{subtype:'success',request_id:reqId,response:{behavior:'deny',message}},
        });
      };

      if(this.permissionMode==='bypass'||this.autoApprovedSession){
        sendAllow();
        return;
      }

      const info=summarizeToolInput(toolName,input);
      if(toolName==='AskUserQuestion'&&Array.isArray(input.questions)){
        const resp=await this.activeInteractionHandler?.({
          kind:'question',
          title:'Claude Code 向你提问',
          summary:input.questions[0]?.question||'请选择或输入回答',
          questions:input.questions.map((q,idx)=>({
            id:String(q.id||q.header||`q_${idx}`),
            header:String(q.header||''),
            question:String(q.question||''),
            options:Array.isArray(q.options)?q.options.map(o=>({
              label:String(o.label||o),
              description:String(o.description||''),
            })):[],
            multiSelect:Boolean(q.multiSelect),
          })),
        });
        if(resp&&resp.action!=='cancel'&&resp.action!=='deny'){
          sendAllow({...input,answers:resp.answers??(resp.value?{answer:resp.value}:{})});
        }else{
          sendDeny('用户取消了提问回复');
        }
        return;
      }

      const decision=await this.activeInteractionHandler?.({
        kind:classifyToolKind(toolName),
        title:`Claude Code 请求使用 ${toolName}`,
        summary:info.summary||toolName,
        detail:info.detail,
        files:info.files,
        options:[
          {id:'allow',label:'允许一次',tone:'primary'},
          {id:'allow-session',label:'本会话总是允许'},
          {id:'deny',label:'拒绝',tone:'danger'},
        ],
      });
      if(decision?.action==='allow-session'){
        this.autoApprovedSession=true;
        sendAllow();
      }else if(decision?.action==='allow'){
        sendAllow();
      }else{
        sendDeny('用户拒绝了该工具操作');
      }
    }
  }

  _handleMessage(json){
    if(json.type==='control_request'){
      void this._handleControlRequest(json);
      return;
    }
    const ch=this.activeChannel;
    if(!ch)return;
    if(json.session_id){
      this.remoteSessionId=String(json.session_id);
      ch.push({type:'session',remoteSessionId:this.remoteSessionId});
    }
    if(json.type==='stream_event'&&json.event){
      const ev=json.event;
      if(ev.type==='content_block_start'&&ev.content_block?.type==='tool_use'){
        const id=String(ev.content_block.id||`tu_${ev.index}`);
        const name=String(ev.content_block.name||'tool');
        this.toolBlocks.set(ev.index,{id,name,inputJson:''});
        ch.push({
          type:'tool',
          id,
          kind:classifyToolKind(name),
          name,
          title:name,
          status:'running',
          summary:`调用 ${name}`,
        });
      }else if(ev.type==='content_block_delta'&&ev.delta){
        if(ev.delta.type==='text_delta'&&ev.delta.text){
          this.streamedText=true;
          ch.push({type:'text',text:ev.delta.text});
        }else if(ev.delta.type==='thinking_delta'&&ev.delta.thinking){
          this.streamedThinking=true;
          ch.push({type:'reasoning',text:ev.delta.thinking});
        }else if(ev.delta.type==='input_json_delta'&&typeof ev.delta.partial_json==='string'){
          const tb=this.toolBlocks.get(ev.index);
          if(tb)tb.inputJson+=ev.delta.partial_json;
        }
      }else if(ev.type==='content_block_stop'){
        const tb=this.toolBlocks.get(ev.index);
        if(tb){
          this.toolBlocks.delete(ev.index);
          try{
            const parsed=tb.inputJson?JSON.parse(tb.inputJson):{};
            const info=summarizeToolInput(tb.name,parsed);
            if(info.summary){
              ch.push({
                type:'tool',
                id:tb.id,
                kind:classifyToolKind(tb.name),
                name:tb.name,
                title:`${tb.name} · ${info.summary.slice(0,72)}`,
                status:'running',
                summary:info.summary,
                detail:info.detail,
                files:info.files,
              });
            }
          }catch{}
        }
      }
      return;
    }
    if(json.type==='assistant'&&Array.isArray(json.message?.content)){
      for(const b of json.message.content){
        if(b.type==='tool_use'){
          const info=summarizeToolInput(b.name,b.input);
          ch.push({
            type:'tool',
            id:String(b.id||randomUUID()),
            kind:classifyToolKind(b.name),
            name:String(b.name||'tool'),
            title:info.summary?`${b.name} · ${info.summary.slice(0,72)}`:String(b.name||'tool'),
            status:'running',
            summary:info.summary||`调用 ${b.name||'tool'}`,
            detail:info.detail,
            files:info.files,
          });
        }else if(b.type==='thinking'&&b.thinking&&!this.streamedThinking){
          ch.push({type:'reasoning',text:b.thinking});
        }else if(b.type==='text'&&b.text&&!this.streamedText){
          this.streamedText=true;
          ch.push({type:'text',text:b.text});
        }
      }
      return;
    }
    if(json.type==='user'&&Array.isArray(json.message?.content)){
      for(const b of json.message.content){
        if(b.type==='tool_result'&&b.tool_use_id){
          const outText=typeof b.content==='string'
            ?b.content
            :(Array.isArray(b.content)?b.content.map(x=>x?.text||'').join('\n'):'');
          ch.push({
            type:'tool',
            id:String(b.tool_use_id),
            status:b.is_error?'error':'completed',
            detail:clipTail(outText,2000),
          });
        }
      }
      return;
    }
    if(json.type==='result'){
      this.activeChannel=null;
      this.lastUsedAt=Date.now();
      if(json.is_error){
        ch.finish(new Error(String(json.result||json.error||'Claude Code execution failed')));
        return;
      }
      if(!this.streamedText&&typeof json.result==='string'&&json.result){
        ch.push({type:'text',text:json.result});
      }
      if(json.usage){
        ch.push({type:'usage',usage:{
          inputTokens:Number(json.usage.input_tokens??0),
          outputTokens:Number(json.usage.output_tokens??0),
        }});
      }
      ch.finish(null);
    }
  }

  async *runTurn({prompt,signal,onInteraction=null}){
    this.ensureStarted();
    this.streamedText=false;
    this.streamedThinking=false;
    this.toolBlocks.clear();
    this.activeInteractionHandler=onInteraction;
    this.lastUsedAt=Date.now();

    const channel=new AsyncEventChannel();
    this.activeChannel=channel;

    const onAbort=()=>{
      void this.abort();
      channel.finish(null);
    };
    signal?.addEventListener('abort',onAbort,{once:true});

    try{
      this._write({
        type:'user',
        message:{role:'user',content:prompt},
      });
      for await(const ev of channel){
        yield ev;
      }
    }finally{
      signal?.removeEventListener('abort',onAbort);
      this.activeInteractionHandler=null;
      if(this.activeChannel===channel)this.activeChannel=null;
      this.lastUsedAt=Date.now();
    }
  }

  async abort(){
    if(!this.alive)return;
    try{
      this._write({
        type:'control_request',
        request_id:randomUUID(),
        request:{subtype:'interrupt'},
      });
    }catch{}
  }

  close(){
    this.closed=true;
    if(this.activeChannel){
      const ch=this.activeChannel;this.activeChannel=null;ch.finish(null);
    }
    if(this.child){
      try{this.child.stdin.end();}catch{}
      killProcessTree(this.child);
      this.child=null;
    }
  }
}

// ── 3. Pi & OMP Persistent RPC Runtime (`pi --mode rpc` / `omp --mode rpc`) ─

export class PiOmpRpcSession{
  constructor({kind='pi',launch,cwd,env,args=[],permissionMode='auto'}){
    this.kind=kind; // 'pi' | 'omp'
    this.launch=launch;
    this.cwd=cwd;
    this.env=env;
    this.args=args;
    this.permissionMode=permissionMode;
    this.child=null;
    this.closed=false;
    this.nextId=1;
    this.pending=new Map();
    this.stderrTail='';
    this.activeChannel=null;
    this.activeInteractionHandler=null;
    this.streamedText=false;
    this.streamedThinking=false;
    this.settleTimer=null;
    this.lastModelKey='';
    this.lastThinking='';
    this.lastUsedAt=Date.now();
  }

  get alive(){
    return Boolean(this.child&&this.child.exitCode===null&&!this.closed);
  }

  _write(obj){
    if(!this.child||this.child.stdin.destroyed||this.child.stdin.writableEnded)return;
    this.child.stdin.write(JSON.stringify(obj)+'\n');
  }

  _command(payload,timeoutMs=15000){
    return new Promise((resolve,reject)=>{
      if(!this.alive){reject(new Error(`${this.kind.toUpperCase()} RPC is not running`));return;}
      const id=`req-${this.nextId++}`;
      let timer=null;
      if(timeoutMs>0){
        timer=setTimeout(()=>{
          this.pending.delete(id);
          reject(new Error(`${this.kind.toUpperCase()} RPC "${payload.type}" timed out`));
        },timeoutMs);
        timer.unref?.();
      }
      this.pending.set(id,{resolve,reject,timer});
      this._write({id,...payload});
    });
  }

  _failAll(err){
    clearTimeout(this.settleTimer);
    for(const p of this.pending.values()){
      if(p.timer)clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    if(this.activeChannel){
      const ch=this.activeChannel;this.activeChannel=null;ch.finish(err);
    }
  }

  async ensureStarted(){
    if(this.alive)return;
    this.closed=false;
    this.child=spawn(this.launch.command,[...this.launch.prefixArgs,...this.args],{
      cwd:this.cwd,
      env:this.env,
      stdio:['pipe','pipe','pipe'],
      shell:false,
      windowsHide:true,
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data',d=>{this.stderrTail=clipTail(this.stderrTail+d,4000);});
    this.child.once('error',err=>this._failAll(err));
    this.child.once('exit',code=>{
      if(!this.closed){
        this._failAll(new Error(`${this.kind.toUpperCase()} RPC exited (code ${code})${this.stderrTail?`: ${this.stderrTail.trim().slice(-400)}`:''}`));
      }
    });

    attachLfJsonlReader(this.child.stdout,({json})=>{
      if(!json)return;
      if(json.type==='response'&&json.id){
        const p=this.pending.get(String(json.id));
        if(p){
          this.pending.delete(String(json.id));
          if(p.timer)clearTimeout(p.timer);
          if(json.success===false)p.reject(new Error(String(json.error||`${json.command||'rpc'} failed`)));
          else p.resolve(json.data);
        }
        return;
      }
      if(json.type==='extension_ui_request'){
        void this._handleExtensionUiRequest(json);
        return;
      }
      this._handleEvent(json);
    });

    // Warm handshake: get_state ensures RPC loop is live
    const st=await this._command({type:'get_state'},12000);
    if(st?.sessionId&&this.activeChannel){
      this.activeChannel.push({type:'session',remoteSessionId:String(st.sessionId)});
    }
    this.sessionIdFromRpc=st?.sessionId?String(st.sessionId):'';
  }

  async _handleExtensionUiRequest(msg){
    const {id,method}=msg;
    if(['notify','setStatus','setWidget','setTitle','set_editor_text'].includes(method)){
      if(method==='notify'&&msg.message&&this.activeChannel){
        this.activeChannel.push({
          type:'tool',
          id:`notify_${id||Date.now()}`,
          kind:'tool',
          name:this.kind.toUpperCase(),
          title:String(msg.message).slice(0,120),
          status:msg.notifyType==='error'?'error':'completed',
          summary:String(msg.message),
        });
      }
      return;
    }
    if(method==='confirm'){
      if(this.permissionMode==='bypass'){
        this._write({type:'extension_ui_response',id,confirmed:true});
        return;
      }
      const resp=await this.activeInteractionHandler?.({
        kind:'confirm',
        title:String(msg.title||`${this.kind.toUpperCase()} 请求确认`),
        summary:String(msg.message||msg.title||''),
        detail:String(msg.message||''),
        options:[
          {id:'allow',label:'确认',tone:'primary'},
          {id:'deny',label:'拒绝',tone:'danger'},
        ],
      });
      this._write({type:'extension_ui_response',id,confirmed:resp?.action==='allow'||resp?.action==='allow-session'});
      return;
    }
    if(method==='select'){
      const opts=Array.isArray(msg.options)?msg.options.map(String):[];
      const resp=await this.activeInteractionHandler?.({
        kind:'select',
        title:String(msg.title||`${this.kind.toUpperCase()} 请选择`),
        summary:opts.slice(0,3).join(' / '),
        options:opts.map(o=>({id:o,label:o})),
      });
      if(resp?.value){
        this._write({type:'extension_ui_response',id,value:String(resp.value)});
      }else{
        this._write({type:'extension_ui_response',id,cancelled:true});
      }
      return;
    }
    if(method==='input'||method==='editor'){
      const resp=await this.activeInteractionHandler?.({
        kind:'input',
        title:String(msg.title||`${this.kind.toUpperCase()} 请求输入`),
        summary:String(msg.placeholder||'请输入内容'),
        detail:String(msg.prefill||''),
        placeholder:String(msg.placeholder||''),
      });
      if(resp?.value!==undefined&&resp.action!=='cancel'){
        this._write({type:'extension_ui_response',id,value:String(resp.value)});
      }else{
        this._write({type:'extension_ui_response',id,cancelled:true});
      }
    }
  }

  _finishTurn(err=null){
    clearTimeout(this.settleTimer);
    this.settleTimer=null;
    const ch=this.activeChannel;
    this.activeChannel=null;
    this.lastUsedAt=Date.now();
    if(ch)ch.finish(err);
  }

  _handleEvent(json){
    const ch=this.activeChannel;
    if(!ch)return;
    if(json.type==='session'&&json.id){
      ch.push({type:'session',remoteSessionId:String(json.id)});
      return;
    }
    if(json.type==='message_update'&&json.assistantMessageEvent){
      const ev=json.assistantMessageEvent;
      if(ev.type==='text_delta'&&ev.delta){
        this.streamedText=true;
        ch.push({type:'text',text:ev.delta});
      }else if(ev.type==='thinking_delta'&&ev.delta){
        this.streamedThinking=true;
        ch.push({type:'reasoning',text:ev.delta});
      }else if(ev.type==='toolcall_start'){
        const partial=ev.partial?.content?.[ev.contentIndex];
        const name=String(partial?.name||ev.toolName||'tool');
        const id=String(partial?.id||`tc_${ev.contentIndex}_${Date.now()}`);
        ch.push({type:'tool',id,kind:classifyToolKind(name),name,title:name,status:'running',summary:`准备调用 ${name}`});
      }
      return;
    }
    if(json.type==='tool_execution_start'){
      const name=String(json.toolName||'tool');
      const info=summarizeToolInput(name,json.args);
      ch.push({
        type:'tool',
        id:String(json.toolCallId||randomUUID()),
        kind:classifyToolKind(name),
        name,
        title:info.summary?`${name} · ${info.summary.slice(0,72)}`:name,
        status:'running',
        summary:info.summary||`执行 ${name}`,
        detail:info.detail,
        files:info.files,
      });
      return;
    }
    if(json.type==='tool_execution_update'&&json.toolCallId){
      const text=typeof json.partialResult==='string'
        ?json.partialResult
        :(Array.isArray(json.partialResult?.content)?json.partialResult.content.map(c=>c?.text||'').join('\n'):'');
      if(text)ch.push({type:'tool_delta',id:String(json.toolCallId),delta:text});
      return;
    }
    if(json.type==='tool_execution_end'){
      const name=String(json.toolName||'tool');
      const outText=typeof json.result==='string'
        ?json.result
        :(Array.isArray(json.result?.content)?json.result.content.map(c=>c?.text||'').join('\n'):'');
      ch.push({
        type:'tool',
        id:String(json.toolCallId||randomUUID()),
        kind:classifyToolKind(name),
        name,
        status:json.isError?'error':'completed',
        detail:clipTail(outText,2000),
      });
      return;
    }
    if(json.type==='message_end'&&json.message?.role==='assistant'){
      if(json.message.errorMessage){
        this._finishTurn(new Error(String(json.message.errorMessage)));
        return;
      }
      if(!this.streamedText&&Array.isArray(json.message.content)){
        for(const b of json.message.content){
          if(b.type==='text'&&b.text){this.streamedText=true;ch.push({type:'text',text:b.text});}
          else if(b.type==='thinking'&&b.thinking&&!this.streamedThinking){ch.push({type:'reasoning',text:b.thinking});}
        }
      }
      if(json.message.usage){
        ch.push({type:'usage',usage:{
          inputTokens:Number(json.message.usage.input??json.message.usage.inputTokens??0),
          outputTokens:Number(json.message.usage.output??json.message.usage.outputTokens??0),
        }});
      }
      return;
    }
    if(json.type==='agent_settled'){
      this._finishTurn(null);
      return;
    }
    if(json.type==='agent_end'){
      // Pi emits agent_settled right after agent_end; OMP may stop at agent_end.
      // Check idle after a brief grace window so auto-retry/steering isn't cut short.
      clearTimeout(this.settleTimer);
      this.settleTimer=setTimeout(async()=>{
        if(!this.activeChannel)return;
        try{
          const st=await this._command({type:'get_state'},4000);
          if(!st?.isStreaming&&!st?.isCompacting){
            this._finishTurn(null);
          }
        }catch{
          this._finishTurn(null);
        }
      },250);
      this.settleTimer.unref?.();
    }
  }

  async _applyModelAndThinking(model,reasoningEffort){
    if(model&&model!==this.lastModelKey){
      let provider='';
      let modelId=model;
      const slash=model.indexOf('/');
      if(slash>0){
        provider=model.slice(0,slash);
        modelId=model.slice(slash+1);
      }else{
        try{
          const avail=await this._command({type:'get_available_models'},6000);
          const list=Array.isArray(avail?.models)?avail.models:(Array.isArray(avail)?avail:[]);
          const found=list.find(m=>m?.id===model||`${m?.provider}/${m?.id}`===model);
          if(found){provider=String(found.provider||'');modelId=String(found.id||model);}
        }catch{}
      }
      if(provider&&modelId){
        try{
          await this._command({type:'set_model',provider,modelId},8000);
          this.lastModelKey=model;
        }catch{}
      }
    }
    if(reasoningEffort&&reasoningEffort!==this.lastThinking){
      try{
        await this._command({type:'set_thinking_level',level:reasoningEffort},6000);
        this.lastThinking=reasoningEffort;
      }catch{}
    }
  }

  async *runTurn({prompt,model='',reasoningEffort='',permissionMode='auto',signal,onInteraction=null}){
    await this.ensureStarted();
    this.permissionMode=permissionMode;
    this.activeInteractionHandler=onInteraction;
    this.streamedText=false;
    this.streamedThinking=false;
    this.lastUsedAt=Date.now();
    if(this.sessionIdFromRpc){
      yield {type:'session',remoteSessionId:this.sessionIdFromRpc};
    }

    await this._applyModelAndThinking(model,reasoningEffort);

    const channel=new AsyncEventChannel();
    this.activeChannel=channel;

    const onAbort=()=>{
      void this.abort();
      this._finishTurn(null);
    };
    signal?.addEventListener('abort',onAbort,{once:true});

    try{
      const resp=await this._command({type:'prompt',message:prompt},20000);
      if(resp?.disposition==='handled'){
        this._finishTurn(null);
      }
      for await(const ev of channel){
        yield ev;
      }
    }finally{
      signal?.removeEventListener('abort',onAbort);
      this.activeInteractionHandler=null;
      if(this.activeChannel===channel)this.activeChannel=null;
      clearTimeout(this.settleTimer);
      this.lastUsedAt=Date.now();
    }
  }

  async steer(message){
    if(!this.alive)return false;
    await this._command({type:'steer',message:String(message)},8000);
    return true;
  }

  async abort(){
    if(!this.alive)return;
    try{
      await this._command({type:'abort'},5000);
    }catch{}
  }

  close(){
    this.closed=true;
    this._failAll(new Error('Session closed'));
    if(this.child){
      try{this.child.stdin.end();}catch{}
      killProcessTree(this.child);
      this.child=null;
    }
  }
}

// ── 4. Persistent Session Pool (idle reaping + live steer/abort routing) ─────

export class HarnessSessionPool{
  constructor({idleMs=DEFAULT_IDLE_MS}={}){
    this.idleMs=idleMs;
    this.entries=new Map(); // `${sessionId}:${harnessId}` -> { fingerprint, runtime }
    this.activeBySession=new Map(); // sessionId -> runtime
    this.reaper=setInterval(()=>this.reapIdle(),60000);
    this.reaper.unref?.();
  }

  getOrCreate(sessionId,harnessId,fingerprint,factory){
    const key=`${sessionId}:${harnessId}`;
    const existing=this.entries.get(key);
    if(existing&&existing.fingerprint===fingerprint&&existing.runtime.alive){
      existing.runtime.lastUsedAt=Date.now();
      return existing.runtime;
    }
    if(existing){
      try{existing.runtime.close();}catch{}
      this.entries.delete(key);
    }
    const runtime=factory();
    this.entries.set(key,{fingerprint,runtime});
    return runtime;
  }

  markActive(sessionId,runtime){
    if(sessionId&&runtime)this.activeBySession.set(sessionId,runtime);
  }

  clearActive(sessionId,runtime){
    if(this.activeBySession.get(sessionId)===runtime){
      this.activeBySession.delete(sessionId);
    }
  }

  async steer(sessionId,message){
    const rt=this.activeBySession.get(sessionId);
    if(!rt||typeof rt.steer!=='function')return false;
    return rt.steer(message);
  }

  resetSession(sessionId,harnessId=''){
    for(const [key,entry] of [...this.entries.entries()]){
      if(key.startsWith(`${sessionId}:`)&&(!harnessId||key===`${sessionId}:${harnessId}`)){
        try{entry.runtime.close();}catch{}
        this.entries.delete(key);
      }
    }
  }

  reapIdle(){
    const now=Date.now();
    for(const [key,entry] of [...this.entries.entries()]){
      const isBusy=[...this.activeBySession.values()].includes(entry.runtime);
      if(!isBusy&&now-(entry.runtime.lastUsedAt||0)>this.idleMs){
        try{entry.runtime.close();}catch{}
        this.entries.delete(key);
      }
    }
  }

  closeAll(){
    clearInterval(this.reaper);
    this.activeBySession.clear();
    for(const entry of this.entries.values()){
      try{entry.runtime.close();}catch{}
    }
    this.entries.clear();
  }
}

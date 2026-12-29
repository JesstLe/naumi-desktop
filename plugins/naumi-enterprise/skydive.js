import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {freezeMessage} from '@deepseek-ai/dsh-llm';

const MAX_BODY_BYTES=32768;
const MAX_STEPS=16;
const CONFIRM_TIMEOUT_MS=90000;

const modeSchema=z.object({mode:z.enum(['bypass','drive','confirm','guide'])}).strict();
const pauseSchema=z.object({reason:z.enum(['user','hotkey','physical_input']).optional().default('user')}).strict();
const confirmSchema=z.object({
  id:z.string().trim().min(1).max(80),
  decision:z.enum(['allow','reject']),
}).strict();
const dispatchSchema=z.object({
  text:z.string().trim().min(1).max(8000),
  sessionId:z.string().trim().max(200).optional().default(''),
  targetBotId:z.string().trim().max(200).optional().default(''),
  mode:z.enum(['bypass','drive','confirm','guide']).optional(),
}).strict();

const DANGEROUS_KEYS=new Set(['delete','del']);
const DANGEROUS_HOTKEYS=[
  ['alt','f4'],
  ['ctrl','w'],
  ['ctrl','q'],
  ['win','l'],
  ['cmd','q'],
  ['shift','delete'],
  ['ctrl','alt','delete'],
];

/** Detect high-risk desktop shortcuts/actions that require explicit confirmation even in Drive mode. */
export function isHighRiskCuaAction(action,args={}){
  if(action==='hotkey'&&Array.isArray(args.keys)){
    const norm=args.keys.map(k=>String(k).toLowerCase().trim());
    for(const combo of DANGEROUS_HOTKEYS){
      if(combo.every(k=>norm.includes(k)))return true;
    }
  }
  if(action==='press_key'&&DANGEROUS_KEYS.has(String(args.key??'').toLowerCase().trim())){
    return true;
  }
  return false;
}

/** Human-readable Chinese summary for a CUA desktop action shown in the Floating Bar & Screen Marker. */
export function formatCuaActionSummary(action,args={}){
  const pt=Number.isFinite(args.x)&&Number.isFinite(args.y)?` (${Math.round(args.x)}, ${Math.round(args.y)})`:'';
  switch(action){
    case 'click':return `单击${pt}`;
    case 'double_click':return `双击${pt}`;
    case 'right_click':return `右键点击${pt}`;
    case 'type_text':{
      const preview=String(args.text??'').replace(/\s+/g,' ').trim();
      const short=preview.length>28?preview.slice(0,27)+'…':preview;
      return `输入文字「${short||'…'}」${pt}`;
    }
    case 'press_key':return `按键 ${args.key??''}${pt}`;
    case 'hotkey':return `快捷键 ${(args.keys??[]).join('+')}${pt}`;
    case 'scroll':return `向${{up:'上',down:'下',left:'左',right:'右'}[args.direction]??''}滚动${pt}`;
    case 'drag':return `拖拽 (${Math.round(args.from_x??0)}, ${Math.round(args.from_y??0)}) → (${Math.round(args.to_x??0)}, ${Math.round(args.to_y??0)})`;
    default:return String(action);
  }
}

/**
 * Skydive Control Plane sitting directly atop Naumi's native Rust CUA runtime:
 * - 3 modes: `drive` (execute), `confirm` (dry-run preview & confirm before input), `guide` (visual highlight only, zero mouse hijack)
 * - Emergency pause/stop (`user`, `hotkey`, `physical_input`) aborting in-flight CUA actions & owning turns cleanly
 * - Live screen coordinate highlights + recent step feed for Electron Floating Bar & Click-Through Screen Marker
 */
export class SkydiveController{
  constructor({cuaRuntime=null,onCancelSession=null,clock=Date.now,confirmTimeoutMs=CONFIRM_TIMEOUT_MS}={}){
    this.cuaRuntime=cuaRuntime;
    this.onCancelSession=onCancelSession;
    this.clock=clock;
    this.confirmTimeoutMs=confirmTimeoutMs;

    this.mode='drive';
    this.paused=false;
    this.pauseReason=null;
    this.busy=false;
    this.activeSessionId='';
    this.activeAction=null;
    this.pendingConfirm=null; // { id, sessionId, action, summary, x, y, width, height, highRisk, createdAt }
    this.pendingWaiter=null;  // { id, resolve }
    this.highlight=null;      // { id, x, y, width, height, label, mode, expiresAt }
    this.recentSteps=[];
  }

  attachRuntime(runtime){
    this.cuaRuntime=runtime;
    runtime?.setGuard?.(this);
  }

  recordStep(entry){
    this.recentSteps.unshift({
      id:randomUUID().slice(0,8),
      at:new Date(this.clock()).toISOString(),
      ...entry,
    });
    if(this.recentSteps.length>MAX_STEPS)this.recentSteps.length=MAX_STEPS;
  }

  setHighlight({x,y,width,height,label,mode,ttlMs=4500}){
    if(!Number.isFinite(x)||!Number.isFinite(y))return;
    this.highlight={
      id:randomUUID().slice(0,8),
      x:Math.round(x),
      y:Math.round(y),
      width:Number.isFinite(width)?width:null,
      height:Number.isFinite(height)?height:null,
      label:String(label||''),
      mode:mode||this.mode,
      expiresAt:this.clock()+ttlMs,
    };
  }

  setMode(nextMode){
    if(!['bypass','drive','confirm','guide'].includes(nextMode))throw Object.assign(new Error('SKYDIVE_INVALID_MODE'),{status:400});
    this.mode=nextMode;
    const labels={
      bypass:'Bypass 全放行模式（跳过确认与高危拦截）',
      drive:'接管模式',
      confirm:'逐步确认模式',
      guide:'屏幕引导模式',
    };
    this.recordStep({kind:'mode',summary:`已切换至${labels[nextMode]}`});
    return this.snapshot();
  }

  emergencyStop(reason='user'){
    this.paused=true;
    this.pauseReason=reason;
    const ownerSession=this.activeSessionId||this.cuaRuntime?.lease?.owner||'';
    if(this.pendingWaiter){
      const w=this.pendingWaiter;
      this.pendingWaiter=null;
      this.pendingConfirm=null;
      w.resolve('reject');
    }
    this.highlight=null;
    this.busy=false;
    this.activeAction=null;
    this.cuaRuntime?.emergencyAbort?.();
    if(ownerSession&&typeof this.onCancelSession==='function'){
      try{this.onCancelSession(ownerSession,reason);}catch{}
    }
    const reasonText=reason==='physical_input'
      ?'检测到手动移动鼠标，已自动急停暂停'
      :reason==='hotkey'
        ?'快捷键触发急停，已暂停桌面接管'
        :'用户手动急停，已暂停桌面接管';
    this.recordStep({kind:'pause',reason,summary:reasonText});
    return this.snapshot();
  }

  resume(){
    this.paused=false;
    this.pauseReason=null;
    this.recordStep({kind:'resume',summary:'已恢复桌面接管就绪状态'});
    return this.snapshot();
  }

  resolveConfirm(id,decision){
    if(!this.pendingWaiter||this.pendingWaiter.id!==id){
      throw Object.assign(new Error('SKYDIVE_CONFIRM_NOT_FOUND'),{status:404});
    }
    const w=this.pendingWaiter;
    this.pendingWaiter=null;
    this.pendingConfirm=null;
    w.resolve(decision);
    this.recordStep({
      kind:'confirm',
      decision,
      summary:decision==='allow'?'已确认放行此桌面操作':'已拒绝此桌面操作',
    });
    return this.snapshot();
  }

  /**
   * Called by `CuaRuntime.perform` immediately before dispatching a physical OS input action.
   */
  async beforeInput(sessionId,{action,args={},input={},observation={}},signal){
    const summary=formatCuaActionSummary(action,args);
    const ptX=Number.isFinite(args.x)?args.x:Number.isFinite(args.to_x)?args.to_x:args.from_x;
    const ptY=Number.isFinite(args.y)?args.y:Number.isFinite(args.to_y)?args.to_y:args.from_y;

    if(this.paused){
      this.recordStep({kind:'blocked',action,summary:`已拦截（处于暂停急停状态）：${summary}`});
      throw Error('CUA_SKYDIVE_PAUSED');
    }

    this.activeSessionId=sessionId;
    this.busy=true;
    this.activeAction={action,summary,x:Number.isFinite(ptX)?ptX:null,y:Number.isFinite(ptY)?ptY:null,at:this.clock()};

    // 1. Guide mode: never move mouse or type; only render click-through screen highlight & guide user!
    if(this.mode==='guide'){
      this.setHighlight({
        x:ptX,y:ptY,width:observation.width,height:observation.height,
        label:`引导：${summary}`,mode:'guide',ttlMs:9000,
      });
      this.recordStep({kind:'guide',action,x:ptX??null,y:ptY??null,summary:`屏幕引导：${summary}`});
      this.busy=false;
      this.activeAction=null;
      const guidedInfo={
        guided:true,
        mode:'guide',
        physicalInputSkipped:true,
        action,
        summary,
        ...(Number.isFinite(ptX)&&Number.isFinite(ptY)?{x:ptX,y:ptY}:{}),
        message:'当前处于「屏幕引导模式」，已在屏幕上高亮目标位置供用户自行点击，未执行物理键鼠操作。',
      };
      return {
        intercept:true,
        response:{
          content:[{type:'text',text:JSON.stringify(guidedInfo)}],
          structuredContent:guidedInfo,
        },
      };
    }

    // 2. Confirm (Dry-run) mode OR high-risk shortcut in Drive mode (skipped in explicit Bypass mode)
    const highRisk=isHighRiskCuaAction(action,args);
    if(this.mode!=='bypass'&&(this.mode==='confirm'||highRisk)){
      const id=randomUUID().slice(0,12);
      this.pendingConfirm={
        id,
        sessionId,
        action,
        summary,
        highRisk,
        x:Number.isFinite(ptX)?ptX:null,
        y:Number.isFinite(ptY)?ptY:null,
        width:observation.width??null,
        height:observation.height??null,
        createdAt:new Date(this.clock()).toISOString(),
      };
      this.setHighlight({
        x:ptX,y:ptY,width:observation.width,height:observation.height,
        label:`待确认：${summary}`,mode:'confirm',ttlMs:this.confirmTimeoutMs,
      });
      this.recordStep({kind:'awaiting',action,summary:`等待确认：${summary}`});

      const decision=await new Promise(resolve=>{
        let settled=false;
        const done=val=>{
          if(settled)return;
          settled=true;
          clearTimeout(timer);
          signal?.removeEventListener?.('abort',onAbort);
          if(this.pendingWaiter?.id===id){
            this.pendingWaiter=null;
            this.pendingConfirm=null;
          }
          resolve(val);
        };
        const onAbort=()=>done('reject');
        const timer=setTimeout(()=>done('reject'),this.confirmTimeoutMs);
        timer.unref?.();
        signal?.addEventListener?.('abort',onAbort,{once:true});
        if(signal?.aborted){done('reject');return;}
        this.pendingWaiter={id,resolve:done};
      });

      if(this.paused){
        throw Error('CUA_SKYDIVE_PAUSED');
      }
      if(decision!=='allow'){
        this.highlight=null;
        this.busy=false;
        this.activeAction=null;
        throw Error('CUA_SKYDIVE_REJECTED');
      }
    }

    // 3. Proceeding to real physical CUA input -> show live execution pulse marker
    this.setHighlight({
      x:ptX,y:ptY,width:observation.width,height:observation.height,
      label:this.mode==='bypass'?`Bypass · ${summary}`:summary,
      mode:this.mode==='bypass'?'bypass':'drive',
      ttlMs:3500,
    });
    return {intercept:false};
  }

  onActionResult(_sessionId,{action,input={},ok,error}){
    const summary=formatCuaActionSummary(action,input);
    this.recordStep({
      kind:ok?'action':'error',
      action,
      summary:ok?`已执行：${summary}`:`执行未确认：${summary}${error?' ('+error+')':''}`,
    });
  }

  onIdle(){
    this.busy=false;
    this.activeAction=null;
  }

  snapshot(){
    const now=this.clock();
    const activeHighlight=this.highlight&&this.highlight.expiresAt>now?this.highlight:null;
    if(!activeHighlight)this.highlight=null;
    return {
      mode:this.mode,
      paused:this.paused,
      pauseReason:this.pauseReason,
      busy:this.busy,
      activeSessionId:this.activeSessionId,
      activeAction:this.activeAction,
      pendingConfirm:this.pendingConfirm,
      highlight:activeHighlight,
      recentSteps:this.recentSteps.slice(0,MAX_STEPS),
      driverConnected:Boolean(this.cuaRuntime?.connected),
    };
  }
}

export function installSkydive(ctx,{getCuaRuntime,getBots}={}){
  return ctx.inject(['webServer','connection','sessions','agents'],scope=>{
    const controller=new SkydiveController({
      onCancelSession:sessionId=>{
        const agent=scope.agents.get?.(sessionId);
        if(agent&&agent.status==='running'){
          try{agent.cancel({kind:'user'},{keepInbox:false});}catch{}
        }
      },
    });

    const runtime=getCuaRuntime?.()??scope.get?.('naumiCuaRuntime');
    if(runtime)controller.attachRuntime(runtime);
    scope.provide?.('naumiSkydive',controller);

    const admitOwner=(req,res)=>{
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('X-Naumi-Skydive','1');
      const admission=scope.connection.admit(req);
      if('rejection'in admission){res.writeHead(admission.rejection).end();return false;}
      if(admission.peer.principal.kind!=='owner'){res.writeHead(403).end();return false;}
      res.setHeader('Content-Type','application/json; charset=utf-8');
      return true;
    };

    const verifySameOrigin=req=>req.headers['x-naumi-skydive']==='1'&&(!req.headers.origin||[`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin));

    const readJson=async req=>{
      let bytes=0;const chunks=[];
      for await(const chunk of req){
        bytes+=chunk.length;
        if(bytes>MAX_BODY_BYTES)throw Object.assign(new Error('SKYDIVE_BODY_TOO_LARGE'),{status:413});
        chunks.push(chunk);
      }
      if(!chunks.length)return {};
      try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
      catch{throw Object.assign(new Error('SKYDIVE_INVALID_JSON'),{status:400});}
    };

    const listTargets=()=>{
      const botCtx=getBots?.();
      const bots=(botCtx?.directory?.list?.().bots??[])
        .filter(b=>b.status==='active'&&b.homeSessionId)
        .map(b=>({kind:'bot',id:b.id,sessionId:b.homeSessionId,name:b.name,isPrimary:b.id===botCtx?.directory?.primary?.()?.id}));
      const liveSessions=(scope.agents.list?.()??[]).slice(0,12).map(a=>({
        kind:'session',
        id:a.id,
        sessionId:a.id,
        name:a.session?.title||'当前会话',
        running:a.status==='running',
      }));
      return {bots,liveSessions};
    };

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/skydive',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      if(req.method!=='GET'){res.setHeader('Allow','GET');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
      const rt=controller.cuaRuntime??getCuaRuntime?.()??scope.get?.('naumiCuaRuntime');
      if(rt&&!controller.cuaRuntime)controller.attachRuntime(rt);
      send(200,{ok:true,...controller.snapshot(),targets:listTargets()});
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/skydive/mode',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'SKYDIVE_SAME_ORIGIN_REQUIRED'});return;}
        const body=modeSchema.parse(await readJson(req));
        send(200,{ok:true,...controller.setMode(body.mode),targets:listTargets()});
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'SKYDIVE_MODE_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/skydive/pause',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'SKYDIVE_SAME_ORIGIN_REQUIRED'});return;}
        const body=pauseSchema.parse(await readJson(req));
        send(200,{ok:true,...controller.emergencyStop(body.reason),targets:listTargets()});
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'SKYDIVE_PAUSE_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/skydive/resume',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'SKYDIVE_SAME_ORIGIN_REQUIRED'});return;}
        send(200,{ok:true,...controller.resume(),targets:listTargets()});
      }catch(err){
        send(err?.status??500,{error:err?.message??'SKYDIVE_RESUME_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/skydive/confirm',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'SKYDIVE_SAME_ORIGIN_REQUIRED'});return;}
        const body=confirmSchema.parse(await readJson(req));
        send(200,{ok:true,...controller.resolveConfirm(body.id,body.decision),targets:listTargets()});
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'SKYDIVE_CONFIRM_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/skydive/dispatch',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'SKYDIVE_SAME_ORIGIN_REQUIRED'});return;}
        const body=dispatchSchema.parse(await readJson(req));
        if(body.mode)controller.setMode(body.mode);
        if(controller.paused)controller.resume();

        const botCtx=getBots?.();
        const taskService=botCtx?.getTasks?.()??botCtx?.tasks??scope.get?.('naumiBotTasks');
        const botRuntime=taskService?.runtime;
        let targetSessionId=body.sessionId;
        if(!targetSessionId&&body.targetBotId){
          const found=botCtx?.directory?.list?.().bots?.find(b=>b.id===body.targetBotId&&b.status==='active');
          if(found?.homeSessionId)targetSessionId=found.homeSessionId;
        }
        if(!targetSessionId){
          targetSessionId=botCtx?.directory?.primary?.()?.homeSessionId||scope.agents.list?.()?.[0]?.id||'';
        }
        if(!targetSessionId){
          send(404,{error:'SKYDIVE_NO_TARGET_SESSION'});
          return;
        }

        const modeHint=controller.mode==='guide'
          ?'[Skydive 屏幕引导模式：请先用 naumi_cua observe 查看当前屏幕，然后给出需要点击的位置坐标与清晰步骤；系统会自动在屏幕高亮指引，不抢占用户鼠标]\n'
          :controller.mode==='confirm'
            ?'[Skydive 逐步确认模式：请先用 naumi_cua observe 查看当前屏幕，每步操作前会等待用户在悬浮框确认后执行]\n'
            :controller.mode==='bypass'
              ?'[Skydive Bypass 全放行模式：用户已显式开启免确认全速执行，请直接通过 naumi_cua 观察并连续完成以下桌面任务]\n'
              :'[Skydive 桌面接管指令：请先用 naumi_cua observe 查看当前屏幕并完成以下桌面任务]\n';
        const promptText=modeHint+body.text;
        const messageId=randomUUID();

        let liveAgent=scope.agents.get?.(targetSessionId);
        // Wake cold/dormant Bot or persisted session automatically so Skydive works even before the Bot tab is opened.
        if(!liveAgent&&typeof botRuntime?.ensure==='function'){
          try{
            liveAgent=await botRuntime.ensure(targetSessionId);
          }catch(wakeErr){
            liveAgent=scope.agents.get?.(targetSessionId)??null;
            if(!liveAgent&&typeof botRuntime?.deliver!=='function'){
              send(502,{error:wakeErr?.message||'SKYDIVE_TARGET_WAKE_FAILED'});
              return;
            }
          }
        }
        if(!liveAgent&&typeof scope.agents.resume==='function'){
          try{
            const resumed=await scope.agents.resume({resumeSessionId:targetSessionId});
            liveAgent=resumed?.agent??scope.agents.get?.(targetSessionId)??null;
          }catch{}
        }

        let bypassPresetApplied=false;
        if(controller.mode==='bypass'&&liveAgent?.session){
          try{
            const presets=scope.get?.('permissionPresets');
            const approval=scope.get?.('approval');
            if(presets?.names?.includes?.('danger-full-access')&&typeof presets.apply==='function'){
              presets.apply(liveAgent.session,'danger-full-access',policy=>{
                approval?.setPolicy?.(liveAgent,policy);
              });
              bypassPresetApplied=true;
            }
          }catch{}
        }

        if(liveAgent&&typeof liveAgent.followup==='function'){
          const msg=freezeMessage({id:messageId,role:'user',source:{kind:'user'},content:[{type:'text',text:promptText}]});
          liveAgent.followup(msg);
          await scope.sessions.flush?.(liveAgent.session);
        }else if(typeof botRuntime?.deliver==='function'){
          await botRuntime.deliver({
            sessionId:targetSessionId,
            messageId,
            fromUser:true,
            text:promptText,
            mode:'followup',
          });
        }else{
          send(404,{error:'SKYDIVE_TARGET_UNAVAILABLE'});
          return;
        }

        controller.activeSessionId=targetSessionId;
        controller.recordStep({kind:'dispatch',summary:`已下发指令：${body.text.slice(0,40)}`});
        send(200,{ok:true,sessionId:targetSessionId,messageId,bypassPresetApplied,...controller.snapshot(),targets:listTargets()});
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'SKYDIVE_DISPATCH_FAILED'});
      }
    }}));

    scope.effect(()=>()=>{
      if(controller.pendingWaiter){
        controller.pendingWaiter.resolve('reject');
        controller.pendingWaiter=null;
      }
    });
  });
}

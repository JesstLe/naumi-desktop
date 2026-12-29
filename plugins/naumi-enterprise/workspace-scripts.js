import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {z} from 'zod';

const MAX_BODY_BYTES=16384;
const MAX_LOG_CHARS=48000;
const MAX_SCRIPTS=40;
const MAX_RECENT_RUNS=12;

const sessionIdSchema=z.string().trim().min(1).max(200);
const scriptEntrySchema=z.object({
  id:z.string().trim().min(1).max(80).optional(),
  name:z.string().trim().min(1).max(60),
  command:z.string().trim().min(1).max(500),
  description:z.string().trim().max(160).optional().default(''),
}).strict();

const saveBodySchema=z.object({
  sessionId:sessionIdSchema,
  action:z.enum(['upsert','delete']),
  script:scriptEntrySchema.optional(),
  scriptId:z.string().trim().min(1).max(80).optional(),
}).strict();

const runBodySchema=z.object({
  sessionId:sessionIdSchema,
  scriptId:z.string().trim().min(1).max(120),
}).strict();

const stopBodySchema=z.object({
  runId:z.string().trim().min(1).max(120),
}).strict();

function writeAtomic(file,content){
  const tmp=`${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp,content,'utf8');
  fs.renameSync(tmp,file);
}

/**
 * Load user-configured scripts from `<cwd>/naumi.json` + auto-discovered `package.json` scripts.
 */
export function loadWorkspaceScripts(cwd){
  if(!cwd||!fs.existsSync(cwd)){
    return {cwd:cwd||'',configured:[],discovered:[]};
  }
  const root=path.resolve(cwd);
  const configured=[];
  const naumiPath=path.join(root,'naumi.json');
  if(fs.existsSync(naumiPath)&&!fs.lstatSync(naumiPath).isSymbolicLink()){
    try{
      const parsed=JSON.parse(fs.readFileSync(naumiPath,'utf8'));
      const raw=Array.isArray(parsed?.scripts)?parsed.scripts:[];
      for(const item of raw.slice(0,MAX_SCRIPTS)){
        if(!item||typeof item.name!=='string'||typeof item.command!=='string')continue;
        configured.push({
          id:typeof item.id==='string'&&item.id.trim()?item.id.trim():`custom:${item.name.trim()}`,
          name:item.name.trim(),
          command:item.command.trim(),
          description:typeof item.description==='string'?item.description.trim():'',
          source:'naumi.json',
        });
      }
    }catch{}
  }

  const discovered=[];
  const pkgPath=path.join(root,'package.json');
  if(fs.existsSync(pkgPath)&&!fs.lstatSync(pkgPath).isSymbolicLink()){
    try{
      const pkg=JSON.parse(fs.readFileSync(pkgPath,'utf8'));
      if(pkg?.scripts&&typeof pkg.scripts==='object'){
        for(const [name,cmd] of Object.entries(pkg.scripts).slice(0,24)){
          if(typeof cmd!=='string'||!cmd.trim())continue;
          discovered.push({
            id:`pkg:${name}`,
            name,
            command:`npm run ${name}`,
            description:cmd.trim().slice(0,120),
            source:'package.json',
          });
        }
      }
    }catch{}
  }

  return {cwd:root,configured,discovered};
}

/** Persist add/update/delete of a custom script in `<cwd>/naumi.json` while preserving other fields. */
export function mutateWorkspaceScript(cwd,{action,script,scriptId}){
  if(!cwd||!fs.existsSync(cwd))throw Object.assign(new Error('SCRIPTS_WORKSPACE_MISSING'),{status:404});
  const root=path.resolve(cwd);
  const naumiPath=path.join(root,'naumi.json');
  if(fs.existsSync(naumiPath)&&fs.lstatSync(naumiPath).isSymbolicLink()){
    throw Object.assign(new Error('SCRIPTS_SYMLINK_FORBIDDEN'),{status:400});
  }
  let doc={};
  if(fs.existsSync(naumiPath)){
    try{
      const parsed=JSON.parse(fs.readFileSync(naumiPath,'utf8'));
      if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))doc=parsed;
    }catch{}
  }
  const existing=Array.isArray(doc.scripts)?doc.scripts.filter(s=>s&&typeof s.name==='string'&&typeof s.command==='string'):[];
  let next;
  if(action==='delete'){
    if(!scriptId)throw Object.assign(new Error('SCRIPTS_ID_REQUIRED'),{status:400});
    next=existing.filter(s=>(s.id||`custom:${s.name}`)!==scriptId);
  }else{
    if(!script)throw Object.assign(new Error('SCRIPTS_PAYLOAD_REQUIRED'),{status:400});
    const id=script.id||`custom-${randomUUID().slice(0,8)}`;
    const entry={id,name:script.name,command:script.command,description:script.description??''};
    const idx=existing.findIndex(s=>(s.id||`custom:${s.name}`)===id);
    if(idx>=0){
      next=[...existing];
      next[idx]=entry;
    }else{
      if(existing.length>=MAX_SCRIPTS)throw Object.assign(new Error('SCRIPTS_LIMIT_EXCEEDED'),{status:400});
      next=[...existing,entry];
    }
  }
  doc={...doc,scripts:next};
  writeAtomic(naumiPath,JSON.stringify(doc,null,2)+'\n');
  return loadWorkspaceScripts(root);
}

/** Bounded in-memory script process manager with tree-kill support on Windows & POSIX. */
export class WorkspaceScriptRunner{
  constructor(){
    this.runs=new Map(); // runId -> runRecord
    this.procs=new Map(); // runId -> ChildProcess
  }

  start({cwd,script}){
    const runId=`run-${randomUUID().slice(0,10)}`;
    const record={
      runId,
      cwd:path.resolve(cwd),
      scriptId:script.id,
      name:script.name,
      command:script.command,
      status:'running',
      exitCode:null,
      startedAt:new Date().toISOString(),
      endedAt:null,
      output:'',
    };
    this.runs.set(runId,record);
    this.prune();

    const child=spawn(script.command,{
      cwd:record.cwd,
      shell:true,
      windowsHide:true,
      env:{...process.env},
    });
    this.procs.set(runId,child);

    const append=chunk=>{
      const text=typeof chunk==='string'?chunk:chunk.toString('utf8');
      record.output=(record.output+text).slice(-MAX_LOG_CHARS);
    };
    child.stdout?.on('data',append);
    child.stderr?.on('data',append);
    child.on('error',err=>{
      append(`\n[error] ${err?.message??String(err)}\n`);
      if(record.status==='running'){
        record.status='failed';
        record.exitCode=-1;
        record.endedAt=new Date().toISOString();
      }
      this.procs.delete(runId);
    });
    child.on('close',code=>{
      if(record.status==='running'){
        record.status=code===0?'completed':'failed';
      }
      record.exitCode=code;
      record.endedAt=new Date().toISOString();
      this.procs.delete(runId);
    });

    return this.publicRun(record);
  }

  stop(runId){
    const record=this.runs.get(runId);
    if(!record)throw Object.assign(new Error('SCRIPT_RUN_NOT_FOUND'),{status:404});
    const child=this.procs.get(runId);
    if(child&&record.status==='running'){
      record.status='stopped';
      record.endedAt=new Date().toISOString();
      const killTree=()=>{
        try{
          if(process.platform==='win32'&&child.pid){
            const tk=path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe');
            execFile(fs.existsSync(tk)?tk:'taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{
              try{child.kill();}catch{}
            });
          }else{
            child.kill('SIGTERM');
          }
        }catch{}
      };
      killTree();
      this.procs.delete(runId);
    }
    return this.publicRun(record);
  }

  listForCwd(cwd){
    const target=cwd?path.resolve(cwd):'';
    return [...this.runs.values()]
      .filter(r=>!target||r.cwd===target)
      .sort((a,b)=>b.startedAt.localeCompare(a.startedAt))
      .slice(0,MAX_RECENT_RUNS)
      .map(r=>this.publicRun(r));
  }

  publicRun(r){
    return {
      runId:r.runId,
      scriptId:r.scriptId,
      name:r.name,
      command:r.command,
      status:r.status,
      exitCode:r.exitCode,
      startedAt:r.startedAt,
      endedAt:r.endedAt,
      output:r.output,
    };
  }

  prune(){
    if(this.runs.size<=MAX_RECENT_RUNS*2)return;
    const finished=[...this.runs.values()]
      .filter(r=>r.status!=='running')
      .sort((a,b)=>a.startedAt.localeCompare(b.startedAt));
    for(const old of finished.slice(0,Math.max(0,this.runs.size-MAX_RECENT_RUNS))){
      this.runs.delete(old.runId);
    }
  }

  close(){
    for(const runId of [...this.procs.keys()]){
      try{this.stop(runId);}catch{}
    }
  }
}

export function installWorkspaceScripts(ctx){
  return ctx.inject(['webServer','connection','sessions'],scope=>{
    const runner=new WorkspaceScriptRunner();

    const resolveCwd=async sessionId=>{
      const live=scope.sessions.get?.(sessionId);
      const liveCwd=live?.header?.cwd||live?.cwd||live?.workingDirectory||'';
      if(liveCwd)return liveCwd;
      const agentCwd=scope.get?.('agents')?.get?.(sessionId)?.session?.header?.cwd||'';
      if(agentCwd)return agentCwd;
      const persistence=scope.get?.('sessionPersistence');
      if(persistence?.stat&&persistence?.open){
        const stat=await persistence.stat(sessionId).catch(()=>null);
        if(!stat)return '';
        const handle=await persistence.open(sessionId,'read').catch(()=>null);
        if(!handle)return '';
        try{return handle.header?.cwd||'';}
        finally{await handle.close?.().catch(()=>{});}
      }
      const loaded=persistence?.read?await persistence.read(sessionId).catch(()=>null):null;
      return loaded?.header?.cwd||'';
    };

    const admitOwner=(req,res)=>{
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('X-Naumi-Scripts','1');
      const admission=scope.connection.admit(req);
      if('rejection'in admission){res.writeHead(admission.rejection).end();return false;}
      if(admission.peer.principal.kind!=='owner'){res.writeHead(403).end();return false;}
      res.setHeader('Content-Type','application/json; charset=utf-8');
      return true;
    };

    const verifySameOrigin=req=>req.headers['x-naumi-scripts']==='1'&&(!req.headers.origin||[`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin));

    const readJson=async req=>{
      let bytes=0;const chunks=[];
      for await(const chunk of req){
        bytes+=chunk.length;
        if(bytes>MAX_BODY_BYTES)throw Object.assign(new Error('SCRIPTS_BODY_TOO_LARGE'),{status:413});
        chunks.push(chunk);
      }
      try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
      catch{throw Object.assign(new Error('SCRIPTS_INVALID_JSON'),{status:400});}
    };

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/workspace-scripts',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      if(req.method!=='GET'){res.setHeader('Allow','GET');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
      const sid=new URL(req.url,'http://localhost').searchParams.get('sessionId')??'';
      if(!sessionIdSchema.safeParse(sid).success){send(400,{error:'SCRIPTS_INVALID_SESSION'});return;}
      const cwd=await resolveCwd(sid);
      const catalog=loadWorkspaceScripts(cwd);
      send(200,{ok:true,...catalog,runs:runner.listForCwd(cwd)});
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/workspace-scripts/save',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'SCRIPTS_SAME_ORIGIN_REQUIRED'});return;}
        const body=saveBodySchema.parse(await readJson(req));
        const cwd=await resolveCwd(body.sessionId);
        const updated=mutateWorkspaceScript(cwd,body);
        send(200,{ok:true,...updated,runs:runner.listForCwd(cwd)});
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'SCRIPTS_SAVE_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/workspace-scripts/run',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'SCRIPTS_SAME_ORIGIN_REQUIRED'});return;}
        const body=runBodySchema.parse(await readJson(req));
        const cwd=await resolveCwd(body.sessionId);
        const catalog=loadWorkspaceScripts(cwd);
        const found=[...catalog.configured,...catalog.discovered].find(s=>s.id===body.scriptId);
        if(!found){send(404,{error:'SCRIPTS_NOT_FOUND'});return;}
        const run=runner.start({cwd,script:found});
        send(200,{ok:true,run});
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'SCRIPTS_RUN_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/workspace-scripts/stop',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'SCRIPTS_SAME_ORIGIN_REQUIRED'});return;}
        const body=stopBodySchema.parse(await readJson(req));
        send(200,{ok:true,run:runner.stop(body.runId)});
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'SCRIPTS_STOP_FAILED'});
      }
    }}));

    scope.effect(()=>()=>runner.close());
  });
}

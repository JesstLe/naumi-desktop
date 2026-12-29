import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths';

const MAX_BODY_BYTES=16384;
const MAX_SCAN_FILES=600;
const MAX_FILE_BYTES=2*1024*1024; // 2MB per tracked text/asset file
const MAX_CHECKPOINTS_PER_SESSION=40;
const IGNORED_DIRS=new Set([
  '.git','node_modules','dist','build','.next','.nuxt','.cache','.turbo',
  '.venv','venv','__pycache__','runtime','tmp','coverage','.dsh','out',
]);

const sessionIdSchema=z.string().trim().min(1).max(200);
const revertSchema=z.object({
  sessionId:sessionIdSchema,
  checkpointId:z.string().trim().min(1).max(120),
  mode:z.enum(['files-and-chat','files-only','chat-only']).default('files-and-chat'),
}).strict();
const undoSchema=z.object({
  sessionId:sessionIdSchema,
}).strict();

function sha256(buf){
  return createHash('sha256').update(buf).digest('hex');
}

function safeRelPath(rel){
  if(typeof rel!=='string'||!rel)return null;
  const norm=rel.replace(/\\/g,'/').replace(/^\/+/,'');
  if(!norm||norm.includes('\0'))return null;
  const parts=norm.split('/');
  if(parts.some(p=>!p||p==='.'||p==='..'||IGNORED_DIRS.has(p)))return null;
  return norm;
}

function resolveInsideCwd(cwd,rel){
  const clean=safeRelPath(rel);
  if(!clean)return null;
  const root=path.resolve(cwd);
  const full=path.resolve(root,clean);
  if(full===root||!full.startsWith(root+path.sep))return null;
  return {rel:clean,full};
}

function writeAtomic(file,content){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const tmp=`${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp,content);
  fs.renameSync(tmp,file);
}

/**
 * Capture a bounded, symlink-safe manifest of files under `cwd`, storing file contents
 * deduplicated by SHA-256 in `blobsDir`.
 */
export function captureWorkspaceSnapshot(cwd,blobsDir,{maxFiles=MAX_SCAN_FILES,maxFileBytes=MAX_FILE_BYTES}={}){
  const manifest={};
  let truncated=false;
  let count=0;
  if(!cwd||!fs.existsSync(cwd))return {manifest,truncated};
  const root=path.resolve(cwd);
  if(blobsDir)fs.mkdirSync(blobsDir,{recursive:true});

  const walk=(dir,prefix)=>{
    if(truncated)return;
    let entries;
    try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{return;}
    entries.sort((a,b)=>a.name.localeCompare(b.name));
    for(const entry of entries){
      if(truncated)return;
      if(entry.isSymbolicLink())continue;
      const rel=prefix?`${prefix}/${entry.name}`:entry.name;
      const full=path.join(dir,entry.name);
      if(entry.isDirectory()){
        if(IGNORED_DIRS.has(entry.name))continue;
        walk(full,rel);
        continue;
      }
      if(!entry.isFile())continue;
      if(++count>maxFiles){truncated=true;return;}
      let stat;
      try{stat=fs.lstatSync(full);}catch{continue;}
      if(stat.isSymbolicLink()||stat.size>maxFileBytes)continue;
      let buf;
      try{buf=fs.readFileSync(full);}catch{continue;}
      const hash=sha256(buf);
      if(blobsDir){
        const blobPath=path.join(blobsDir,hash);
        if(!fs.existsSync(blobPath)){
          try{writeAtomic(blobPath,buf);}catch{}
        }
      }
      manifest[rel]={sha256:hash,size:buf.length};
    }
  };
  walk(root,'');
  return {manifest,truncated};
}

/** Compute exact file-level diff between two manifests. */
export function diffManifests(before={},after={}){
  const changed=[];
  const keys=new Set([...Object.keys(before),...Object.keys(after)]);
  for(const rel of [...keys].sort()){
    const b=before[rel];
    const a=after[rel];
    if(!b&&a)changed.push({path:rel,kind:'added'});
    else if(b&&!a)changed.push({path:rel,kind:'deleted'});
    else if(b&&a&&b.sha256!==a.sha256)changed.push({path:rel,kind:'modified'});
  }
  return changed;
}

/**
 * Restore `cwd` to `targetManifest` relative to `currentManifest`, strictly confined inside `cwd`.
 */
export function restoreManifestFiles(cwd,targetManifest,currentManifest,blobsDir){
  let restoredCount=0,deletedCount=0,skippedCount=0;
  const changes=diffManifests(currentManifest,targetManifest);
  for(const ch of changes){
    const target=resolveInsideCwd(cwd,ch.path);
    if(!target){skippedCount++;continue;}
    if(ch.kind==='deleted'){
      // File exists now but did not exist in targetManifest -> delete it safely
      try{
        const st=fs.lstatSync(target.full);
        if(!st.isSymbolicLink()&&st.isFile()){
          fs.unlinkSync(target.full);
          deletedCount++;
        }else{
          skippedCount++;
        }
      }catch{
        skippedCount++;
      }
      continue;
    }
    const desired=targetManifest[ch.path];
    const blobPath=desired?.sha256&&blobsDir?path.join(blobsDir,desired.sha256):null;
    if(!blobPath||!fs.existsSync(blobPath)){skippedCount++;continue;}
    try{
      if(fs.existsSync(target.full)&&fs.lstatSync(target.full).isSymbolicLink()){
        skippedCount++;
        continue;
      }
      const bytes=fs.readFileSync(blobPath);
      writeAtomic(target.full,bytes);
      restoredCount++;
    }catch{
      skippedCount++;
    }
  }
  return {restoredCount,deletedCount,skippedCount};
}

function lastUserPromptPreview(events=[]){
  for(let i=events.length-1;i>=0;i--){
    const ev=events[i];
    if(ev?.type==='user/message'&&(!ev.data?.source?.kind||ev.data.source.kind==='user')){
      const content=ev.data?.content;
      const raw=typeof content==='string'?content:Array.isArray(content)?content.filter(b=>b?.type==='text').map(b=>b.text).join(' '):'';
      const clean=raw.replace(/\s+/g,' ').trim();
      if(clean)return clean.length>90?clean.slice(0,89)+'…':clean;
    }
  }
  return '';
}

function computeBeforeSeq(events=[]){
  for(let i=events.length-1;i>=0;i--){
    if(events[i]?.type==='turn/end'&&Number.isSafeInteger(events[i].seq))return events[i].seq;
  }
  for(let i=events.length-1;i>=0;i--){
    if(events[i]?.type==='user/message'&&Number.isSafeInteger(events[i].seq)){
      return events[i].seq>0?events[i].seq-1:null;
    }
  }
  return null;
}

function latestSeq(events=[]){
  let max=0;
  for(const ev of events){
    if(Number.isFinite(ev?.seq)&&ev.seq>max)max=ev.seq;
  }
  return max;
}

/**
 * Durable per-session Turn Checkpoint store backed by JSON + deduplicated content-addressed blobs.
 */
export class CheckpointStore{
  constructor(rootDir){
    this.rootDir=rootDir;
    this.blobsDir=rootDir?path.join(rootDir,'blobs'):null;
    this.sessionsDir=rootDir?path.join(rootDir,'sessions'):null;
    this.memory=new Map();
    this.inFlight=new Map(); // sessionId -> { turn, beforeSeq, cwd, promptPreview, beforeManifest, truncated }
  }

  sessionFile(sessionId){
    if(!this.sessionsDir)return null;
    const safe=createHash('sha256').update(String(sessionId)).digest('hex').slice(0,32);
    return path.join(this.sessionsDir,`${safe}.json`);
  }

  load(sessionId){
    if(this.memory.has(sessionId))return this.memory.get(sessionId);
    const file=this.sessionFile(sessionId);
    let data={sessionId,cwd:'',checkpoints:[],safety:null};
    if(file&&fs.existsSync(file)){
      try{
        const parsed=JSON.parse(fs.readFileSync(file,'utf8'));
        if(parsed&&typeof parsed==='object'&&Array.isArray(parsed.checkpoints)){
          data={
            sessionId,
            cwd:typeof parsed.cwd==='string'?parsed.cwd:'',
            checkpoints:parsed.checkpoints,
            safety:parsed.safety??null,
          };
        }
      }catch{}
    }
    this.memory.set(sessionId,data);
    return data;
  }

  save(sessionId,data){
    this.memory.set(sessionId,data);
    const file=this.sessionFile(sessionId);
    if(file){
      try{writeAtomic(file,JSON.stringify(data,null,2));}catch{}
    }
  }

  onTurnStart(sessionId,{cwd,events=[]}={}){
    if(!sessionId||!cwd)return;
    const snap=captureWorkspaceSnapshot(cwd,this.blobsDir);
    const existing=this.load(sessionId);
    const turn=(existing.checkpoints.at(-1)?.turn??0)+1;
    this.inFlight.set(sessionId,{
      turn,
      beforeSeq:computeBeforeSeq(events),
      cwd,
      promptPreview:lastUserPromptPreview(events),
      beforeManifest:snap.manifest,
      truncated:snap.truncated,
    });
  }

  onTurnEnd(sessionId,{cwd,events=[],reason='completed'}={}){
    const started=this.inFlight.get(sessionId);
    this.inFlight.delete(sessionId);
    if(!started)return null;
    const effectiveCwd=cwd||started.cwd;
    const after=captureWorkspaceSnapshot(effectiveCwd,this.blobsDir);
    const changedFiles=diffManifests(started.beforeManifest,after.manifest);
    const data=this.load(sessionId);
    const cp={
      id:`cp-${started.turn}-${randomUUID().slice(0,8)}`,
      turn:started.turn,
      beforeSeq:started.beforeSeq,
      afterSeq:latestSeq(events),
      createdAt:new Date().toISOString(),
      reason:typeof reason==='string'?reason:String(reason?.kind??'completed'),
      promptPreview:started.promptPreview||lastUserPromptPreview(events)||`第 ${started.turn} 轮`,
      cwd:effectiveCwd,
      changedFiles,
      beforeManifest:started.beforeManifest,
      afterManifest:after.manifest,
      truncated:Boolean(started.truncated||after.truncated),
    };
    const nextCheckpoints=[...data.checkpoints,cp].slice(-MAX_CHECKPOINTS_PER_SESSION);
    const nextData={...data,cwd:effectiveCwd,checkpoints:nextCheckpoints};
    this.save(sessionId,nextData);
    return cp;
  }

  listPublic(sessionId){
    const data=this.load(sessionId);
    return {
      sessionId,
      cwd:data.cwd,
      checkpoints:data.checkpoints.map(cp=>({
        id:cp.id,
        turn:cp.turn,
        beforeSeq:cp.beforeSeq,
        afterSeq:cp.afterSeq,
        createdAt:cp.createdAt,
        reason:cp.reason,
        promptPreview:cp.promptPreview,
        changedFiles:cp.changedFiles,
        truncated:cp.truncated,
      })),
      hasUndoSafety:Boolean(data.safety?.manifest),
      safetyCreatedAt:data.safety?.createdAt??null,
    };
  }

  revert({sessionId,checkpointId,mode='files-and-chat',cwdOverride=''}={}){
    const data=this.load(sessionId);
    const cp=data.checkpoints.find(c=>c.id===checkpointId);
    if(!cp)throw Object.assign(new Error('CHECKPOINT_NOT_FOUND'),{status:404});
    const cwd=cwdOverride||cp.cwd||data.cwd;

    if(mode==='chat-only'){
      return {
        ok:true,
        mode,
        checkpointId:cp.id,
        turn:cp.turn,
        beforeSeq:cp.beforeSeq,
        restoredCount:0,
        deletedCount:0,
        skippedCount:0,
        hasUndoSafety:Boolean(data.safety?.manifest),
      };
    }

    if(!cwd||!fs.existsSync(cwd)){
      throw Object.assign(new Error('CHECKPOINT_WORKSPACE_MISSING'),{status:400});
    }

    // Always capture a pre-revert safety snapshot so user can undo the file restore cleanly!
    const current=captureWorkspaceSnapshot(cwd,this.blobsDir);
    const safety={
      id:'safety-'+randomUUID().slice(0,8),
      createdAt:new Date().toISOString(),
      cwd,
      manifest:current.manifest,
    };
    const result=restoreManifestFiles(cwd,cp.beforeManifest,current.manifest,this.blobsDir);
    this.save(sessionId,{...data,cwd,safety});
    return {
      ok:true,
      mode,
      checkpointId:cp.id,
      turn:cp.turn,
      beforeSeq:cp.beforeSeq,
      ...result,
      safetyId:safety.id,
      hasUndoSafety:true,
    };
  }

  undoLastRevert(sessionId){
    const data=this.load(sessionId);
    const safety=data.safety;
    if(!safety?.manifest||!safety.cwd||!fs.existsSync(safety.cwd)){
      throw Object.assign(new Error('CHECKPOINT_NO_SAFETY_SNAPSHOT'),{status:404});
    }
    const current=captureWorkspaceSnapshot(safety.cwd,this.blobsDir);
    const result=restoreManifestFiles(safety.cwd,safety.manifest,current.manifest,this.blobsDir);
    this.save(sessionId,{...data,safety:null});
    return {
      ok:true,
      ...result,
      hasUndoSafety:false,
    };
  }
}

export function installCheckpoints(ctx,{home=process.env.DSH_HOME,rootDir=null}={}){
  return ctx.inject(['webServer','connection','sessions'],scope=>{
    let dir=rootDir;
    if(!dir){
      try{
        const baseHome=home||resolveDshHome();
        if(baseHome)dir=path.join(baseHome,'naumi','checkpoints');
      }catch{}
    }
    const store=new CheckpointStore(dir);
    scope.provide?.('naumiCheckpoints',store);

    scope.on('session/event',(session,event)=>{
      if(!session?.id||!event)return;
      const cwd=session.header?.cwd||session.cwd||session.workingDirectory||'';
      if(!cwd)return;
      const events=typeof session.snapshotEvents==='function'?session.snapshotEvents():[];
      if(event.type==='turn/start'){
        store.onTurnStart(session.id,{cwd,events});
      }else if(event.type==='turn/end'){
        store.onTurnEnd(session.id,{cwd,events,reason:event.data?.reason});
      }
    });

    const admitOwner=(req,res)=>{
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('X-Naumi-Checkpoints','1');
      const admission=scope.connection.admit(req);
      if('rejection'in admission){res.writeHead(admission.rejection).end();return false;}
      if(admission.peer.principal.kind!=='owner'){res.writeHead(403).end();return false;}
      res.setHeader('Content-Type','application/json; charset=utf-8');
      return true;
    };

    const verifySameOrigin=req=>req.headers['x-naumi-checkpoints']==='1'&&(!req.headers.origin||[`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin));

    const readJson=async req=>{
      let bytes=0;const chunks=[];
      for await(const chunk of req){
        bytes+=chunk.length;
        if(bytes>MAX_BODY_BYTES)throw Object.assign(new Error('CHECKPOINT_BODY_TOO_LARGE'),{status:413});
        chunks.push(chunk);
      }
      try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
      catch{throw Object.assign(new Error('CHECKPOINT_INVALID_JSON'),{status:400});}
    };

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/checkpoints',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      if(req.method!=='GET'){res.setHeader('Allow','GET');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
      const sid=new URL(req.url,'http://localhost').searchParams.get('sessionId')??'';
      if(!sessionIdSchema.safeParse(sid).success){send(400,{error:'CHECKPOINT_INVALID_SESSION'});return;}
      send(200,{ok:true,...store.listPublic(sid)});
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/checkpoints/revert',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'CHECKPOINT_SAME_ORIGIN_REQUIRED'});return;}
        const body=revertSchema.parse(await readJson(req));
        const live=scope.sessions.get?.(body.sessionId);
        const liveCwd=live?.header?.cwd||live?.cwd||scope.get?.('agents')?.get?.(body.sessionId)?.session?.header?.cwd||'';
        const result=store.revert({...body,cwdOverride:liveCwd});
        send(200,result);
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'CHECKPOINT_REVERT_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/checkpoints/undo',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'CHECKPOINT_SAME_ORIGIN_REQUIRED'});return;}
        const body=undoSchema.parse(await readJson(req));
        send(200,store.undoLastRevert(body.sessionId));
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'CHECKPOINT_UNDO_FAILED'});
      }
    }}));
  });
}

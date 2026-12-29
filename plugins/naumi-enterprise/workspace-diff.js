import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {z} from 'zod';

const execFileAsync=promisify(execFile);
const GIT_TIMEOUT_MS=15000;
const MAX_BUFFER=4*1024*1024;
const MAX_BODY_BYTES=32768;
const MAX_DIFF_LINES=1200;

const SECRET_FILE_RE=/(?:^|\/)(?:\.env(?:\.[^/]*)?|.*\.(?:pem|key|pfx|p12|vault)|id_rsa|id_ed25519|credentials\.json)$/i;

const sessionIdSchema=z.string().trim().min(1).max(200);
const relPathSchema=z.string().trim().min(1).max(400);
const discardSchema=z.object({sessionId:sessionIdSchema,path:relPathSchema}).strict();
const commitMsgSchema=z.object({sessionId:sessionIdSchema}).strict();
const commitSchema=z.object({
  sessionId:sessionIdSchema,
  message:z.string().trim().min(1).max(500),
  files:z.array(relPathSchema).max(200).optional(),
  push:z.boolean().optional().default(false),
  createPr:z.boolean().optional().default(false),
  prTitle:z.string().trim().max(180).optional(),
  prBody:z.string().max(4000).optional(),
}).strict();

async function runGit(cwd,args,{timeout=GIT_TIMEOUT_MS}={}){
  const {stdout,stderr}=await execFileAsync('git',args,{
    cwd,
    timeout,
    maxBuffer:MAX_BUFFER,
    windowsHide:true,
    env:{...process.env,GIT_TERMINAL_PROMPT:'0'},
  });
  return {stdout:String(stdout??''),stderr:String(stderr??'')};
}

export function normalizeRepoRelPath(raw){
  if(typeof raw!=='string')return null;
  const clean=raw.replace(/\\/g,'/').replace(/^\/+/,'').trim();
  if(!clean||clean.includes('\0')||clean.startsWith('-'))return null;
  const parts=clean.split('/');
  if(parts.some(p=>!p||p==='.'||p==='..'||p==='.git'))return null;
  return clean;
}

export function parseGitPorcelainV2(stdout=''){
  let branch='';
  let upstream='';
  let ahead=0;
  let behind=0;
  const files=[];

  for(const line of String(stdout).split(/\r?\n/)){
    if(!line)continue;
    if(line.startsWith('# branch.head ')){branch=line.slice('# branch.head '.length).trim();continue;}
    if(line.startsWith('# branch.upstream ')){upstream=line.slice('# branch.upstream '.length).trim();continue;}
    if(line.startsWith('# branch.ab ')){
      const m=/\+(\d+)\s+-(\d+)/.exec(line);
      if(m){ahead=Number(m[1]);behind=Number(m[2]);}
      continue;
    }
    if(line.startsWith('? ')){
      const filePath=line.slice(2).trim();
      if(filePath)files.push({path:filePath,status:'untracked',staged:false,added:0,deleted:0,binary:false});
      continue;
    }
    if(line.startsWith('1 ')||line.startsWith('2 ')){
      const parts=line.split(' ');
      const xy=parts[1]??'..';
      const idx=xy[0]??'.';
      const wt=xy[1]??'.';
      // Format 1 has 8 fixed space-separated fields before path; format 2 has 9 (score + tab-separated paths)
      const rawPath=line.startsWith('2 ')
        ?parts.slice(9).join(' ').split('\t')[0]
        :parts.slice(8).join(' ');
      if(!rawPath)continue;
      const code=wt!=='.'?wt:idx;
      const status=code==='A'?'added':code==='D'?'deleted':code==='R'?'renamed':'modified';
      files.push({path:rawPath,status,staged:idx!=='.',added:0,deleted:0,binary:false});
    }
  }
  return {branch,upstream,ahead,behind,files};
}

export function parseUnifiedDiff(diffText=''){
  const hunks=[];
  let current=null;
  let oldLine=0,newLine=0;
  let binary=false;
  let lineCount=0;
  let truncated=false;

  for(const rawLine of String(diffText).replace(/\r\n/g,'\n').split('\n')){
    if(rawLine.startsWith('Binary files ')||rawLine.startsWith('GIT binary patch')){
      binary=true;
      continue;
    }
    if(rawLine.startsWith('@@ ')){
      const m=/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/.exec(rawLine);
      if(m){
        oldLine=Number(m[1]);
        newLine=Number(m[2]);
        current={header:rawLine,lines:[]};
        hunks.push(current);
      }
      continue;
    }
    if(!current)continue;
    if(rawLine==='\\ No newline at end of file')continue;
    if(++lineCount>MAX_DIFF_LINES){truncated=true;break;}
    if(rawLine.startsWith('+')){
      current.lines.push({type:'add',oldLine:null,newLine:newLine++,text:rawLine.slice(1)});
    }else if(rawLine.startsWith('-')){
      current.lines.push({type:'del',oldLine:oldLine++,newLine:null,text:rawLine.slice(1)});
    }else if(rawLine.startsWith(' ')){
      current.lines.push({type:'context',oldLine:oldLine++,newLine:newLine++,text:rawLine.slice(1)});
    }
  }
  return {hunks,binary,truncated};
}

export function buildUntrackedFileDiff(text=''){
  const rawLines=String(text).replace(/\r\n/g,'\n').split('\n');
  const truncated=rawLines.length>MAX_DIFF_LINES;
  const slice=rawLines.slice(0,MAX_DIFF_LINES);
  return {
    binary:false,
    truncated,
    hunks:[{
      header:`@@ -0,0 +1,${slice.length} @@ (新文件)`,
      lines:slice.map((line,i)=>({type:'add',oldLine:null,newLine:i+1,text:line})),
    }],
  };
}

export function suggestCommitMessage(files=[]){
  if(!files.length)return 'chore: update workspace files';
  const added=files.filter(f=>f.status==='added'||f.status==='untracked').length;
  const deleted=files.filter(f=>f.status==='deleted').length;
  const modified=files.length-added-deleted;
  const prefix=added>0&&modified===0&&deleted===0?'feat':deleted>0&&added===0&&modified===0?'chore':'feat';
  const topNames=files.slice(0,3).map(f=>path.posix.basename(f.path)).join(', ');
  const suffix=files.length>3?` (+${files.length-3} files)`:'';
  return `${prefix}: update ${topNames}${suffix}`;
}

export async function inspectGitWorkspace(cwd){
  if(!cwd||!fs.existsSync(cwd)){
    return {isGitRepo:false,cwd:cwd||'',branch:'',upstream:'',ahead:0,behind:0,files:[],totals:{files:0,added:0,deleted:0}};
  }
  let repoRoot='';
  try{
    const top=await runGit(cwd,['rev-parse','--show-toplevel']);
    repoRoot=top.stdout.trim();
  }catch{
    return {isGitRepo:false,cwd,branch:'',upstream:'',ahead:0,behind:0,files:[],totals:{files:0,added:0,deleted:0}};
  }

  const st=await runGit(repoRoot,['status','--porcelain=v2','--branch','-uall']);
  const parsed=parseGitPorcelainV2(st.stdout);

  // Merge numstat from HEAD (fallback to working tree when repo has no commits yet)
  const statMap=new Map();
  const applyNumstat=out=>{
    for(const line of out.split(/\r?\n/)){
      if(!line)continue;
      const [a,d,filePath]=line.split('\t');
      if(!filePath)continue;
      if(a==='-'||d==='-')statMap.set(filePath,{added:0,deleted:0,binary:true});
      else statMap.set(filePath,{added:Number(a)||0,deleted:Number(d)||0,binary:false});
    }
  };
  try{
    const ns=await runGit(repoRoot,['diff','HEAD','--numstat']);
    applyNumstat(ns.stdout);
  }catch{
    try{
      const ns=await runGit(repoRoot,['diff','--numstat']);
      applyNumstat(ns.stdout);
    }catch{}
  }

  let totalAdded=0,totalDeleted=0;
  for(const f of parsed.files){
    const s=statMap.get(f.path);
    if(s){
      f.added=s.added;
      f.deleted=s.deleted;
      f.binary=s.binary;
    }else if(f.status==='untracked'){
      try{
        const full=path.resolve(repoRoot,f.path);
        const stFile=fs.lstatSync(full);
        if(!stFile.isSymbolicLink()&&stFile.isFile()&&stFile.size<=1024*1024){
          const buf=fs.readFileSync(full);
          if(buf.includes(0))f.binary=true;
          else f.added=buf.toString('utf8').split(/\r?\n/).length;
        }
      }catch{}
    }
    totalAdded+=f.added;
    totalDeleted+=f.deleted;
  }

  return {
    isGitRepo:true,
    cwd:repoRoot,
    branch:parsed.branch,
    upstream:parsed.upstream,
    ahead:parsed.ahead,
    behind:parsed.behind,
    files:parsed.files,
    totals:{files:parsed.files.length,added:totalAdded,deleted:totalDeleted},
  };
}

export async function inspectGitFileDiff(cwd,relPath){
  const clean=normalizeRepoRelPath(relPath);
  if(!clean)throw Object.assign(new Error('DIFF_INVALID_PATH'),{status:400});
  const top=await runGit(cwd,['rev-parse','--show-toplevel']);
  const repoRoot=top.stdout.trim();
  const full=path.resolve(repoRoot,clean);
  if(!full.startsWith(path.resolve(repoRoot)+path.sep))throw Object.assign(new Error('DIFF_PATH_OUTSIDE_REPO'),{status:400});

  const st=await runGit(repoRoot,['status','--porcelain=v1','--',clean]);
  const isUntracked=st.stdout.startsWith('?? ');
  if(isUntracked){
    if(!fs.existsSync(full))return {path:clean,status:'untracked',binary:false,truncated:false,hunks:[]};
    const stat=fs.lstatSync(full);
    if(stat.isSymbolicLink()||stat.size>1024*1024){
      return {path:clean,status:'untracked',binary:true,truncated:true,hunks:[]};
    }
    const buf=fs.readFileSync(full);
    if(buf.includes(0))return {path:clean,status:'untracked',binary:true,truncated:false,hunks:[]};
    return {path:clean,status:'untracked',...buildUntrackedFileDiff(buf.toString('utf8'))};
  }

  let diffText='';
  try{
    diffText=(await runGit(repoRoot,['diff','HEAD','--unified=3','--',clean])).stdout;
  }catch{
    diffText=(await runGit(repoRoot,['diff','--unified=3','--',clean])).stdout;
  }
  return {path:clean,status:'tracked',...parseUnifiedDiff(diffText)};
}

export async function discardGitFileChange(cwd,relPath){
  const clean=normalizeRepoRelPath(relPath);
  if(!clean)throw Object.assign(new Error('DIFF_INVALID_PATH'),{status:400});
  const top=await runGit(cwd,['rev-parse','--show-toplevel']);
  const repoRoot=top.stdout.trim();
  const full=path.resolve(repoRoot,clean);
  if(!full.startsWith(path.resolve(repoRoot)+path.sep))throw Object.assign(new Error('DIFF_PATH_OUTSIDE_REPO'),{status:400});

  const st=await runGit(repoRoot,['status','--porcelain=v1','--',clean]);
  if(st.stdout.startsWith('?? ')){
    if(fs.existsSync(full)&&!fs.lstatSync(full).isSymbolicLink()){
      fs.unlinkSync(full);
    }
    return {ok:true,path:clean,action:'deleted_untracked'};
  }
  // Unstage if staged, then restore working tree from HEAD
  try{await runGit(repoRoot,['reset','HEAD','--',clean]);}catch{}
  await runGit(repoRoot,['checkout','HEAD','--',clean]);
  return {ok:true,path:clean,action:'restored_tracked'};
}

export async function commitGitChanges(cwd,{message,files,push=false,createPr=false,prTitle='',prBody=''}={}){
  const top=await runGit(cwd,['rev-parse','--show-toplevel']);
  const repoRoot=top.stdout.trim();
  const status=await inspectGitWorkspace(repoRoot);
  if(!status.files.length)throw Object.assign(new Error('DIFF_NOTHING_TO_COMMIT'),{status:400});

  const selected=Array.isArray(files)&&files.length
    ?files.map(normalizeRepoRelPath).filter(Boolean)
    :status.files.map(f=>f.path);

  const safePaths=selected.filter(p=>!SECRET_FILE_RE.test(p));
  const blockedSecrets=selected.filter(p=>SECRET_FILE_RE.test(p));
  if(!safePaths.length){
    throw Object.assign(new Error(blockedSecrets.length?'DIFF_SECRET_FILE_BLOCKED':'DIFF_NOTHING_TO_COMMIT'),{status:400});
  }

  await runGit(repoRoot,['add','--',...safePaths]);
  const commitOut=await runGit(repoRoot,['commit','-m',message]);
  const sha=(await runGit(repoRoot,['rev-parse','--short','HEAD'])).stdout.trim();

  let pushed=false,pushError='';
  if(push){
    try{
      await runGit(repoRoot,['push','-u','origin',status.branch||'HEAD'],{timeout:30000});
      pushed=true;
    }catch(err){
      pushError=String(err?.stderr||err?.message||'推送失败').trim().slice(0,240);
    }
  }

  let prUrl='',prError='';
  if(createPr){
    if(!pushed&&push){
      prError='由于推送未成功，已跳过创建 PR。';
    }else{
      try{
        const {stdout}=await execFileAsync('gh',[
          'pr','create',
          '--title',prTitle||message.split('\n')[0],
          '--body',prBody||'Created via Naumi Diff Review.',
        ],{cwd:repoRoot,timeout:30000,windowsHide:true});
        prUrl=String(stdout??'').trim();
      }catch(err){
        prError=String(err?.stderr||err?.message||'未检测到已登录的 gh CLI，请在 GitHub 页面创建 PR。').trim().slice(0,240);
      }
    }
  }

  return {
    ok:true,
    sha,
    branch:status.branch,
    committedCount:safePaths.length,
    blockedSecrets,
    summary:commitOut.stdout.trim().split('\n')[0]??'',
    pushed,
    pushError,
    prUrl,
    prError,
  };
}

export function installWorkspaceDiff(ctx){
  return ctx.inject(['webServer','connection','sessions'],scope=>{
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
      res.setHeader('X-Naumi-Diff','1');
      const admission=scope.connection.admit(req);
      if('rejection'in admission){res.writeHead(admission.rejection).end();return false;}
      if(admission.peer.principal.kind!=='owner'){res.writeHead(403).end();return false;}
      res.setHeader('Content-Type','application/json; charset=utf-8');
      return true;
    };

    const verifySameOrigin=req=>req.headers['x-naumi-diff']==='1'&&(!req.headers.origin||[`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin));

    const readJson=async req=>{
      let bytes=0;const chunks=[];
      for await(const chunk of req){
        bytes+=chunk.length;
        if(bytes>MAX_BODY_BYTES)throw Object.assign(new Error('DIFF_BODY_TOO_LARGE'),{status:413});
        chunks.push(chunk);
      }
      try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
      catch{throw Object.assign(new Error('DIFF_INVALID_JSON'),{status:400});}
    };

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/workspace-diff',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='GET'){res.setHeader('Allow','GET');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        const sid=new URL(req.url,'http://localhost').searchParams.get('sessionId')??'';
        if(!sessionIdSchema.safeParse(sid).success){send(400,{error:'DIFF_INVALID_SESSION'});return;}
        const cwd=await resolveCwd(sid);
        const info=await inspectGitWorkspace(cwd);
        send(200,{ok:true,...info});
      }catch(err){
        send(err?.status??500,{error:err?.message??'DIFF_UNAVAILABLE'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/workspace-diff/file',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='GET'){res.setHeader('Allow','GET');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        const u=new URL(req.url,'http://localhost');
        const sid=u.searchParams.get('sessionId')??'';
        const rel=u.searchParams.get('path')??'';
        if(!sessionIdSchema.safeParse(sid).success){send(400,{error:'DIFF_INVALID_SESSION'});return;}
        const cwd=await resolveCwd(sid);
        if(!cwd){send(404,{error:'DIFF_WORKSPACE_NOT_FOUND'});return;}
        const diff=await inspectGitFileDiff(cwd,rel);
        send(200,{ok:true,...diff});
      }catch(err){
        send(err?.status??500,{error:err?.message??'DIFF_FILE_UNAVAILABLE'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/workspace-diff/discard',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'DIFF_SAME_ORIGIN_REQUIRED'});return;}
        const body=discardSchema.parse(await readJson(req));
        const cwd=await resolveCwd(body.sessionId);
        if(!cwd){send(404,{error:'DIFF_WORKSPACE_NOT_FOUND'});return;}
        send(200,await discardGitFileChange(cwd,body.path));
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'DIFF_DISCARD_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/workspace-diff/commit-message',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'DIFF_SAME_ORIGIN_REQUIRED'});return;}
        const body=commitMsgSchema.parse(await readJson(req));
        const cwd=await resolveCwd(body.sessionId);
        const info=await inspectGitWorkspace(cwd);
        send(200,{ok:true,message:suggestCommitMessage(info.files)});
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'DIFF_MESSAGE_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/workspace-diff/commit',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'DIFF_SAME_ORIGIN_REQUIRED'});return;}
        const body=commitSchema.parse(await readJson(req));
        const cwd=await resolveCwd(body.sessionId);
        if(!cwd){send(404,{error:'DIFF_WORKSPACE_NOT_FOUND'});return;}
        const result=await commitGitChanges(cwd,body);
        send(200,result);
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'DIFF_COMMIT_FAILED'});
      }
    }}));
  });
}

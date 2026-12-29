import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {z} from 'zod';

const execFileAsync=promisify(execFile);
const GIT_TIMEOUT_MS=20000;
const MAX_BUFFER=4*1024*1024;
const MAX_BODY_BYTES=16384;
const WORKTREE_CONTAINER='.naumi-worktrees';

const sessionIdSchema=z.string().trim().min(1).max(200);
const createSchema=z.object({
  sessionId:sessionIdSchema,
  branchName:z.string().trim().max(80).optional().default(''),
  baseRef:z.string().trim().max(80).optional().default(''),
}).strict();
const removeSchema=z.object({
  sessionId:sessionIdSchema,
  worktreePath:z.string().trim().min(1).max(600),
  force:z.boolean().optional().default(false),
  deleteBranch:z.boolean().optional().default(false),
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

function normComparePath(p){
  const resolved=path.resolve(String(p||''));
  return process.platform==='win32'?resolved.toLowerCase():resolved;
}

/** Validate a Git branch name strictly; returns clean branch name or null if invalid. */
export function sanitizeWorktreeBranch(raw){
  if(typeof raw!=='string')return null;
  const s=raw.trim();
  if(!s||s.length>80)return null;
  if(s.startsWith('-')||s.startsWith('/')||s.endsWith('/')||s.endsWith('.')||s.endsWith('.lock'))return null;
  if(/[\u0000-\u0020\u007f~^:?*[\]\\]/.test(s))return null;
  if(s.includes('..')||s.includes('//')||s.includes('@{'))return null;
  if(s.split('/').some(seg=>!seg||seg.startsWith('.')||seg.endsWith('.lock')))return null;
  return s;
}

function slugForFolder(branch){
  const clean=branch.replace(/[^a-zA-Z0-9._-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,48);
  return clean||'wt-'+randomUUID().slice(0,8);
}

/** Parse `git worktree list --porcelain` output into structured entries. */
export function parseGitWorktreePorcelain(stdout='',{currentCwd='',mainRoot=''}={}){
  const blocks=String(stdout).replace(/\r\n/g,'\n').trim().split(/\n\n+/).filter(Boolean);
  const currentNorm=currentCwd?normComparePath(currentCwd):'';
  const managedPrefix=mainRoot?normComparePath(path.join(mainRoot,WORKTREE_CONTAINER))+path.sep:'';

  return blocks.map((block,idx)=>{
    let wtPath='',head='',branch='',detached=false,bare=false,prunable=false;
    for(const line of block.split('\n')){
      if(line.startsWith('worktree '))wtPath=line.slice('worktree '.length).trim();
      else if(line.startsWith('HEAD '))head=line.slice('HEAD '.length).trim().slice(0,12);
      else if(line.startsWith('branch ')){
        const ref=line.slice('branch '.length).trim();
        branch=ref.startsWith('refs/heads/')?ref.slice('refs/heads/'.length):ref;
      }else if(line==='detached')detached=true;
      else if(line==='bare')bare=true;
      else if(line.startsWith('prunable'))prunable=true;
    }
    const resolvedPath=wtPath?path.resolve(wtPath):'';
    const normPath=resolvedPath?normComparePath(resolvedPath):'';
    return {
      path:resolvedPath,
      head,
      branch:branch||(detached?`detached@${head.slice(0,7)}`:'HEAD'),
      detached,
      bare,
      prunable,
      isMain:idx===0,
      isCurrent:Boolean(currentNorm&&normPath&&normPath===currentNorm),
      isManaged:Boolean(managedPrefix&&normPath.startsWith(managedPrefix)),
      dirtyCount:0,
    };
  }).filter(w=>w.path);
}

/** Resolve true main repository root & common `.git` dir even when called inside a child worktree. */
async function resolveRepoContext(cwd){
  if(!cwd||!fs.existsSync(cwd))return null;
  try{
    const top=(await runGit(cwd,['rev-parse','--show-toplevel'])).stdout.trim();
    const commonRaw=(await runGit(top,['rev-parse','--git-common-dir'])).stdout.trim();
    const commonGitDir=path.resolve(top,commonRaw);
    const listOut=(await runGit(top,['worktree','list','--porcelain'])).stdout;
    const rawList=parseGitWorktreePorcelain(listOut,{currentCwd:top});
    const mainRoot=rawList[0]?.path||top;
    return {currentTop:path.resolve(top),mainRoot:path.resolve(mainRoot),commonGitDir,listOut};
  }catch{
    return null;
  }
}

/** Idempotently add `.naumi-worktrees/` to `<commonGitDir>/info/exclude` so main repo stays clean. */
export function ensureWorktreeGitExclude(commonGitDir){
  const excludePath=path.join(commonGitDir,'info','exclude');
  fs.mkdirSync(path.dirname(excludePath),{recursive:true});
  const existing=fs.existsSync(excludePath)?fs.readFileSync(excludePath,'utf8'):'';
  const entry=`/${WORKTREE_CONTAINER}/`;
  if(existing.split(/\r?\n/).some(line=>line.trim()===entry||line.trim()===`${WORKTREE_CONTAINER}/`)){
    return false;
  }
  const next=(existing&&!existing.endsWith('\n')?existing+'\n':existing)+entry+'\n';
  fs.writeFileSync(excludePath,next,'utf8');
  return true;
}

/** Inspect Git worktrees for the workspace containing `cwd`. */
export async function inspectGitWorktrees(cwd){
  const repo=await resolveRepoContext(cwd);
  if(!repo){
    return {
      isGitRepo:false,
      repoRoot:'',
      currentCwd:cwd||'',
      currentBranch:'',
      isIsolatedWorktree:false,
      worktrees:[],
    };
  }
  const worktrees=parseGitWorktreePorcelain(repo.listOut,{
    currentCwd:repo.currentTop,
    mainRoot:repo.mainRoot,
  });

  // Count dirty entries per active worktree (bounded)
  await Promise.all(worktrees.slice(0,20).map(async wt=>{
    if(wt.bare||!fs.existsSync(wt.path))return;
    try{
      const st=await runGit(wt.path,['status','--porcelain=v1'],{timeout:6000});
      wt.dirtyCount=st.stdout.split(/\r?\n/).filter(Boolean).length;
    }catch{}
  }));

  const current=worktrees.find(w=>w.isCurrent)??worktrees[0]??null;
  return {
    isGitRepo:true,
    repoRoot:repo.mainRoot,
    currentCwd:repo.currentTop,
    currentBranch:current?.branch??'',
    isIsolatedWorktree:Boolean(current&&!current.isMain),
    worktrees,
  };
}

/** Create an isolated Git worktree under `<mainRepoRoot>/.naumi-worktrees/<slug>` on a new branch. */
export async function createGitWorktree(cwd,{branchName='',baseRef=''}={}){
  const repo=await resolveRepoContext(cwd);
  if(!repo)throw Object.assign(new Error('WORKTREE_NOT_GIT_REPO'),{status:400});

  const branch=branchName
    ?sanitizeWorktreeBranch(branchName)
    :`naumi/wt-${new Date().toISOString().slice(5,10).replace('-','')}-${randomUUID().slice(0,6)}`;
  if(!branch)throw Object.assign(new Error('WORKTREE_INVALID_BRANCH'),{status:400});

  let cleanBase='';
  if(baseRef){
    cleanBase=sanitizeWorktreeBranch(baseRef)||'';
    if(!cleanBase)throw Object.assign(new Error('WORKTREE_INVALID_BASE_REF'),{status:400});
  }

  // Ensure repo has at least one commit (HEAD exists)
  try{
    await runGit(repo.mainRoot,['rev-parse','--verify','HEAD']);
  }catch{
    throw Object.assign(new Error('WORKTREE_NO_COMMITS'),{status:400});
  }

  // Reject duplicate branch up-front with a clear code
  try{
    await runGit(repo.mainRoot,['show-ref','--verify','--quiet',`refs/heads/${branch}`]);
    throw Object.assign(new Error('WORKTREE_BRANCH_EXISTS'),{status:409});
  }catch(err){
    if(err?.message==='WORKTREE_BRANCH_EXISTS')throw err;
  }

  ensureWorktreeGitExclude(repo.commonGitDir);

  const container=path.join(repo.mainRoot,WORKTREE_CONTAINER);
  fs.mkdirSync(container,{recursive:true});
  let targetPath=path.join(container,slugForFolder(branch));
  if(fs.existsSync(targetPath)){
    targetPath=path.join(container,`${slugForFolder(branch)}-${randomUUID().slice(0,4)}`);
  }

  const args=['worktree','add','-b',branch,targetPath];
  if(cleanBase)args.push(cleanBase);
  try{
    await runGit(repo.mainRoot,args);
  }catch(err){
    const msg=String(err?.stderr||err?.message||'');
    if(/already exists/i.test(msg))throw Object.assign(new Error('WORKTREE_BRANCH_EXISTS'),{status:409});
    throw Object.assign(new Error('WORKTREE_CREATE_FAILED'),{status:500,detail:msg.slice(0,240)});
  }

  const head=(await runGit(targetPath,['rev-parse','--short','HEAD'])).stdout.trim();
  return {
    ok:true,
    worktreePath:path.resolve(targetPath),
    branch,
    head,
    repoRoot:repo.mainRoot,
  };
}

/** Safely remove a managed `.naumi-worktrees/*` Git worktree (never deletes main checkout or outside paths). */
export async function removeGitWorktree(cwd,{worktreePath,force=false,deleteBranch=false}={}){
  const repo=await resolveRepoContext(cwd);
  if(!repo)throw Object.assign(new Error('WORKTREE_NOT_GIT_REPO'),{status:400});

  const resolvedTarget=path.resolve(String(worktreePath||''));
  const managedRoot=path.resolve(repo.mainRoot,WORKTREE_CONTAINER);
  if(!normComparePath(resolvedTarget).startsWith(normComparePath(managedRoot)+path.sep)){
    throw Object.assign(new Error('WORKTREE_REMOVE_FORBIDDEN'),{status:403});
  }

  const info=await inspectGitWorktrees(repo.mainRoot);
  const matched=info.worktrees.find(w=>normComparePath(w.path)===normComparePath(resolvedTarget));
  if(!matched||matched.isMain){
    throw Object.assign(new Error('WORKTREE_NOT_FOUND'),{status:404});
  }

  if(matched.dirtyCount>0&&!force){
    throw Object.assign(new Error('WORKTREE_DIRTY_CONFIRM_REQUIRED'),{status:409,dirtyCount:matched.dirtyCount});
  }

  const removeArgs=['worktree','remove'];
  if(force)removeArgs.push('--force');
  removeArgs.push(resolvedTarget);
  await runGit(repo.mainRoot,removeArgs);

  let deletedBranch='';
  if(deleteBranch&&matched.branch&&!matched.detached){
    try{
      await runGit(repo.mainRoot,['branch',force?'-D':'-d',matched.branch]);
      deletedBranch=matched.branch;
    }catch{}
  }

  return {ok:true,removedPath:resolvedTarget,deletedBranch};
}

export function installWorktrees(ctx){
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
      res.setHeader('X-Naumi-Worktrees','1');
      const admission=scope.connection.admit(req);
      if('rejection'in admission){res.writeHead(admission.rejection).end();return false;}
      if(admission.peer.principal.kind!=='owner'){res.writeHead(403).end();return false;}
      res.setHeader('Content-Type','application/json; charset=utf-8');
      return true;
    };

    const verifySameOrigin=req=>req.headers['x-naumi-worktrees']==='1'&&(!req.headers.origin||[`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin));

    const readJson=async req=>{
      let bytes=0;const chunks=[];
      for await(const chunk of req){
        bytes+=chunk.length;
        if(bytes>MAX_BODY_BYTES)throw Object.assign(new Error('WORKTREE_BODY_TOO_LARGE'),{status:413});
        chunks.push(chunk);
      }
      try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
      catch{throw Object.assign(new Error('WORKTREE_INVALID_JSON'),{status:400});}
    };

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/worktrees',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='GET'){res.setHeader('Allow','GET');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        const sid=new URL(req.url,'http://localhost').searchParams.get('sessionId')??'';
        if(!sessionIdSchema.safeParse(sid).success){send(400,{error:'WORKTREE_INVALID_SESSION'});return;}
        const cwd=await resolveCwd(sid);
        const info=await inspectGitWorktrees(cwd);
        send(200,{ok:true,...info});
      }catch(err){
        send(err?.status??500,{error:err?.message??'WORKTREE_LIST_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/worktrees/create',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'WORKTREE_SAME_ORIGIN_REQUIRED'});return;}
        const body=createSchema.parse(await readJson(req));
        const cwd=await resolveCwd(body.sessionId);
        if(!cwd){send(404,{error:'WORKTREE_WORKSPACE_NOT_FOUND'});return;}
        const created=await createGitWorktree(cwd,{branchName:body.branchName,baseRef:body.baseRef});
        send(200,created);
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{error:err?.message??'WORKTREE_CREATE_FAILED'});
      }
    }}));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/worktrees/remove',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(s,b)=>{if(!res.destroyed)res.writeHead(s).end(JSON.stringify(b));};
      try{
        if(req.method!=='POST'){res.setHeader('Allow','POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!verifySameOrigin(req)){send(403,{error:'WORKTREE_SAME_ORIGIN_REQUIRED'});return;}
        const body=removeSchema.parse(await readJson(req));
        const cwd=await resolveCwd(body.sessionId);
        if(!cwd){send(404,{error:'WORKTREE_WORKSPACE_NOT_FOUND'});return;}
        const removed=await removeGitWorktree(cwd,{
          worktreePath:body.worktreePath,
          force:body.force,
          deleteBranch:body.deleteBranch,
        });
        send(200,removed);
      }catch(err){
        send(err?.status??(err?.name==='ZodError'?400:500),{
          error:err?.message??'WORKTREE_REMOVE_FAILED',
          ...(err?.dirtyCount?{dirtyCount:err.dirtyCount}:{}),
        });
      }
    }}));
  });
}

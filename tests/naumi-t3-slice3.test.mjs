import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {randomUUID} from 'node:crypto';

import {
  sanitizeWorktreeBranch,
  parseGitWorktreePorcelain,
  inspectGitWorktrees,
  createGitWorktree,
  removeGitWorktree,
  installWorktrees,
} from '../plugins/naumi-enterprise/worktrees.js';
import {
  isStatusCommand,
  formatRemoteProgressReport,
  selectDesktopApprovalTarget,
} from '../plugins/naumi-enterprise/im-remote.js';
import {
  worktreesApi,
  workspaceToolsErrorLabel,
} from '../plugins/naumi-enterprise/assets/workspace-tools-model.js';
import {createIMSettings} from '../plugins/naumi-enterprise/assets/im-settings.js';
import {imFixture} from './helpers/im-gateway.mjs';
import {auditPackage} from '../scripts/audit-enterprise-package.mjs';

function makeTempDir(prefix){
  return fs.mkdtempSync(path.join(os.tmpdir(),prefix));
}

function initTempGitRepo(){
  const dir=makeTempDir('naumi-wt-repo-');
  const git=(...args)=>execFileSync('git',args,{cwd:dir,windowsHide:true,stdio:'pipe'});
  git('init','-b','main');
  git('config','user.name','Naumi Test');
  git('config','user.email','naumi@example.test');
  fs.writeFileSync(path.join(dir,'README.md'),'# Repo\n','utf8');
  git('add','.');
  git('commit','-m','chore: init');
  return dir;
}

function createFakeScope(sessionsMap=new Map(),{principalKind='owner'}={}){
  const routes=new Map();
  const disposers=[];
  const services={
    webServer:{
      register(route){routes.set(route.path,route.handler);return ()=>routes.delete(route.path);},
    },
    connection:{admit(){return {peer:{principal:{kind:principalKind}}};}},
    sessions:{get(id){return sessionsMap.get(id);}},
  };
  const scope={
    ...services,
    get(name){return services[name];},
    effect(fn){const d=fn();if(typeof d==='function')disposers.push(d);},
    inject(_deps,cb){cb(scope);return ()=>disposers.splice(0).forEach(d=>{try{d();}catch{}});},
    routes,
  };
  return scope;
}

async function invokeRoute(handler,{method='GET',url='/',headers={},body=null}={}){
  const chunks=body===null?[]:[Buffer.from(JSON.stringify(body),'utf8')];
  const req=Readable.from(chunks);
  req.method=method;
  req.url=url;
  req.headers={host:'127.0.0.1:3080',...headers};
  let statusCode=200;
  let rawBody='';
  const res={
    destroyed:false,
    setHeader(){},
    writeHead(s){statusCode=s;return res;},
    end(payload=''){rawBody+=String(payload??'');res.destroyed=true;},
  };
  await handler(req,res);
  let json=null;
  try{json=rawBody?JSON.parse(rawBody):null;}catch{}
  return {status:statusCode,json};
}

// ── 1. Per-Thread Isolated Git Worktrees ──

test('worktrees: branch validator and porcelain parser enforce strict hygiene',()=>{
  assert.equal(sanitizeWorktreeBranch('feat/parallel-ui'),'feat/parallel-ui');
  assert.equal(sanitizeWorktreeBranch('naumi/wt-01'),'naumi/wt-01');
  assert.equal(sanitizeWorktreeBranch('-rf'),null);
  assert.equal(sanitizeWorktreeBranch('feat..evil'),null);
  assert.equal(sanitizeWorktreeBranch('has space'),null);
  assert.equal(sanitizeWorktreeBranch('branch.lock'),null);

  const mainRoot=path.resolve('/repo');
  const childPath=path.resolve('/repo/.naumi-worktrees/feat-a');
  const parsed=parseGitWorktreePorcelain([
    `worktree ${mainRoot}`,
    'HEAD 1111111111111111',
    'branch refs/heads/main',
    '',
    `worktree ${childPath}`,
    'HEAD 2222222222222222',
    'branch refs/heads/feat/a',
  ].join('\n'),{currentCwd:childPath,mainRoot});

  assert.equal(parsed.length,2);
  assert.equal(parsed[0].isMain,true);
  assert.equal(parsed[0].isCurrent,false);
  assert.equal(parsed[1].isMain,false);
  assert.equal(parsed[1].isCurrent,true);
  assert.equal(parsed[1].isManaged,true);
  assert.equal(parsed[1].branch,'feat/a');
});

test('worktrees: real git create, git-exclude hygiene, sibling creation, dirty guard, and safe remove',async()=>{
  const repo=initTempGitRepo();
  try{
    const baseInfo=await inspectGitWorktrees(repo);
    assert.equal(baseInfo.isGitRepo,true);
    assert.equal(baseInfo.isIsolatedWorktree,false);
    assert.equal(baseInfo.worktrees.length,1);

    const wt1=await createGitWorktree(repo,{branchName:'feat/worker-a'});
    assert.equal(wt1.ok,true);
    assert.equal(wt1.branch,'feat/worker-a');
    assert.ok(fs.existsSync(path.join(wt1.worktreePath,'README.md')));

    // Main repo git status remains completely clean thanks to .git/info/exclude!
    const mainStatus=execFileSync('git',['status','--porcelain'],{cwd:repo,encoding:'utf8',windowsHide:true}).trim();
    assert.equal(mainStatus,'');

    // Inspecting from inside wt1 marks it as an isolated worktree
    const childInfo=await inspectGitWorktrees(wt1.worktreePath);
    assert.equal(childInfo.isIsolatedWorktree,true);
    assert.equal(childInfo.currentBranch,'feat/worker-a');
    assert.equal(childInfo.worktrees.length,2);

    // Duplicate branch rejected cleanly
    await assert.rejects(
      ()=>createGitWorktree(repo,{branchName:'feat/worker-a'}),
      err=>err.message==='WORKTREE_BRANCH_EXISTS',
    );

    // Creating a 2nd worktree from inside wt1 places it cleanly under <mainRepo>/.naumi-worktrees/ (no nesting!)
    const wt2=await createGitWorktree(wt1.worktreePath,{branchName:'feat/worker-b'});
    assert.equal(path.dirname(wt2.worktreePath),path.join(repo,'.naumi-worktrees'));

    // Removing outside .naumi-worktrees/ (e.g. main repo) is strictly forbidden
    await assert.rejects(
      ()=>removeGitWorktree(repo,{worktreePath:repo,force:true}),
      err=>err.message==='WORKTREE_REMOVE_FORBIDDEN',
    );

    // Dirty worktree requires force confirmation
    fs.writeFileSync(path.join(wt1.worktreePath,'uncommitted.txt'),'draft\n','utf8');
    await assert.rejects(
      ()=>removeGitWorktree(repo,{worktreePath:wt1.worktreePath,force:false}),
      err=>err.message==='WORKTREE_DIRTY_CONFIRM_REQUIRED'&&err.dirtyCount===1,
    );

    // Forced remove cleans up wt1 cleanly
    const removed1=await removeGitWorktree(repo,{worktreePath:wt1.worktreePath,force:true,deleteBranch:true});
    assert.equal(removed1.ok,true);
    assert.equal(removed1.deletedBranch,'feat/worker-a');
    assert.equal(fs.existsSync(wt1.worktreePath),false);

    // HTTP route check
    const scope=createFakeScope(new Map([['sess-wt',{header:{cwd:repo}}]]));
    installWorktrees(scope);
    const listRes=await invokeRoute(scope.routes.get('/naumi/worktrees'),{
      method:'GET',
      url:'/naumi/worktrees?sessionId=sess-wt',
    });
    assert.equal(listRes.status,200);
    assert.equal(listRes.json.worktrees.length,2); // main + wt2

    const badCreate=await invokeRoute(scope.routes.get('/naumi/worktrees/create'),{
      method:'POST',
      url:'/naumi/worktrees/create',
      body:{sessionId:'sess-wt',branchName:'feat/no-header'},
    });
    assert.equal(badCreate.status,403);

    const rmRes=await invokeRoute(scope.routes.get('/naumi/worktrees/remove'),{
      method:'POST',
      url:'/naumi/worktrees/remove',
      headers:{'x-naumi-worktrees':'1',origin:'http://127.0.0.1:3080'},
      body:{sessionId:'sess-wt',worktreePath:wt2.worktreePath,force:false},
    });
    assert.equal(rmRes.status,200);
    assert.equal(rmRes.json.ok,true);
  }finally{
    fs.rmSync(repo,{recursive:true,force:true,maxRetries:8,retryDelay:50});
  }
});

// ── 2. IM Remote Progress & Opt-In Desktop Approval Forwarding ──

test('im-remote: status command matcher & progress report formatter',()=>{
  for(const cmd of ['/status','/STATUS','/progress','/进度','/状态','进度','任务进度','工作进度']){
    assert.equal(isStatusCommand(cmd),true,`expected status command: ${cmd}`);
  }
  for(const non of ['帮我看看项目进度如何优化','/stop','/answer 123 allow','hello']){
    assert.equal(isStatusCommand(non),false,`should not match status command: ${non}`);
  }

  const report=formatRemoteProgressReport({
    bots:[{id:'bot-a',name:'京东自营组长'},{id:'bot-b',name:'运营总监'}],
    tasks:[
      {id:'t1',targetBotId:'bot-a',targetSessionId:'s1',task:'巡检评价并汇总差评',status:'running'},
      {id:'t2',targetBotId:'bot-b',targetSessionId:'s2',task:'生成双十二复盘周报',status:'completed'},
    ],
    agents:[
      {id:'s1',status:'running',session:{title:'Bot任务'}},
      {id:'desktop-1',status:'running',session:{title:'修复登录态同步'}},
    ],
    openInteractions:[
      {id:'0123456789abcdef0123',type:'approval',state:'open'},
    ],
  });
  assert.match(report,/正在执行（1 个 Bot 任务 \/ 2 个活跃会话）/);
  assert.match(report,/京东自营组长.*巡检评价/);
  assert.match(report,/桌面会话.*修复登录态同步/);
  assert.match(report,/等待审批 \/ 确认（1 项）/);
  assert.match(report,/\/answer 0123456789abcdef0123 allow/);
  assert.match(report,/✅ \[运营总监\] 生成双十二复盘周报/);
});

test('im-service: /status & 进度 return live progress to paired user without calling LLM',async t=>{
  const f=imFixture(t);
  const connId=await f.connection();
  const binding=await f.pair(connId);

  f.tasks.push(
    {id:'task-1',targetBotId:'bot-a',targetSessionId:'worker-1',task:'核对竞品价格变动',status:'running'},
    {id:'task-2',targetBotId:'bot-b',targetSessionId:'worker-2',task:'整理昨日评价报告',status:'completed'},
  );

  await f.receive(connId,binding,'进度');
  assert.equal(f.deliveries.length,0,'/status should not trigger Bot LLM turn');
  const statusMsg=f.sends.find(s=>s.payload?.text?.includes('Naumi 实时工作进度'));
  assert.ok(statusMsg,'expected remote progress reply in IM outbox');
  assert.match(statusMsg.payload.text,/核对竞品价格变动/);
  assert.match(statusMsg.payload.text,/整理昨日评价报告/);

  // Stranger cannot query status
  await f.receive(connId,binding,'/status',{sender:{id:'unpaired-stranger'}});
  assert.equal(f.sends.filter(s=>s.payload?.text?.includes('Naumi 实时工作进度')).length,1);
});

test('im-interactions: opt-in desktop approval forwarding races cleanly with desktop UI and enforces direct binding',async t=>{
  const f=imFixture(t);
  const connId=await f.connection();
  const dmBinding=await f.pair(connId);

  // Group binding cannot enable desktop approval forwarding
  const room=f.groups.create({id:randomUUID(),name:'讨论群',botIds:f.bots.map(b=>b.id),defaultBotId:'bot-a'});
  const groupBinding=await f.pair(connId,{kind:'group',id:room.id});
  await assert.rejects(
    f.command({action:'binding-alerts',id:groupBinding.id,forwardDesktopApprovals:true}),
    /IM_DIRECT_BINDING_REQUIRED/,
  );

  // Default opt-in is OFF -> desktopApprovalTarget() is null
  assert.equal(selectDesktopApprovalTarget(f.store),null);
  assert.equal(f.service.desktopApprovalTarget(),null);

  // Build minimal fake agent ctx with waterfall-style approval/request listener
  const handlers=[];
  const fakeAgent={
    id:'desktop-session-1',
    ctx:{
      on(ev,fn){
        handlers.push({ev,fn});
        return ()=>{const i=handlers.findIndex(x=>x.fn===fn);if(i>=0)handlers.splice(i,1);};
      },
    },
  };
  const dispose=f.service.interactions.install(fakeAgent);
  const runApproval=(req,next)=>handlers.find(h=>h.ev==='approval/request').fn(req,next);

  // When opt-in is OFF, approval passes straight to next() and sends zero IM messages
  const offResult=await runApproval({agent:fakeAgent,toolName:'shell',reason:'ls'},()=>Promise.resolve('allowed-once'));
  assert.equal(offResult,'allowed-once');
  assert.equal(f.sends.filter(s=>s.payload?.text?.includes('桌面审批')).length,0);

  // Opt-in ON for direct binding
  await f.command({action:'binding-alerts',id:dmBinding.id,forwardDesktopApprovals:true});
  assert.equal(f.service.desktopApprovalTarget()?.bindingId,dmBinding.id);

  // Case A: Desktop UI unavailable ('unavailable') -> IM waits and remote /answer allow wins!
  const acA=new AbortController();
  const pendingA=runApproval(
    {agent:fakeAgent,toolName:'bash',reason:'运行构建脚本',signal:acA.signal},
    ()=>Promise.resolve('unavailable'),
  );
  await new Promise(r=>setTimeout(r,20));
  await f.service.kick();
  const pushedMsg=f.sends.find(s=>s.payload?.text?.includes('桌面审批 · bash'));
  assert.ok(pushedMsg,'desktop approval should be pushed to opted-in IM chat');
  const openRow=f.store.interactions().find(i=>i.state==='open');
  assert.ok(openRow);

  // Wrong sender rejected
  assert.equal(f.service.interactions.respond(connId,{chat:dmBinding.chat,sender:{id:'hacker'}},openRow.id,'allow'),false);
  // Real owner approves via /answer
  await f.receive(connId,dmBinding,`/answer ${openRow.id} allow`);
  assert.equal(await pendingA,'allowed-once');
  assert.equal(f.service.waiters.size,0);

  // Case B: Desktop UI answers first -> IM waiter is automatically cancelled and cleaned up!
  let resolveDesktop;
  const desktopPromise=new Promise(r=>{resolveDesktop=r;});
  const pendingB=runApproval(
    {agent:fakeAgent,toolName:'write_file',reason:'更新配置',signal:new AbortController().signal},
    ()=>desktopPromise,
  );
  await new Promise(r=>setTimeout(r,20));
  assert.equal(f.service.waiters.size,1);
  resolveDesktop('allowed-always');
  assert.equal(await pendingB,'allowed-always');
  await new Promise(r=>setTimeout(r,20));
  assert.equal(f.service.waiters.size,0,'losing IM waiter must be aborted & cleaned up');

  dispose();
});

// ── 3. Client Model, IM Settings UI & Enterprise Package Closure ──

test('Slice 3 client helpers, IM settings desktop-approval toggle, and enterprise audit pass',async()=>{
  assert.match(workspaceToolsErrorLabel({code:'WORKTREE_DIRTY_CONFIRM_REQUIRED'}),/未提交改动/);
  assert.match(workspaceToolsErrorLabel({code:'WORKTREE_BRANCH_EXISTS'}),/同名分支/);

  const calls=[];
  await worktreesApi.create({sessionId:'s1',branchName:'feat/x'},{
    fetcher:async(url,init)=>{calls.push({url,init});return {ok:true,status:200,json:async()=>({ok:true})};},
  });
  assert.equal(calls[0].init.headers['x-naumi-worktrees'],'1');

  // Verify IM settings shows 桌面审批推送 ONLY for active direct bindings
  const state=[{
    revision:2,
    connections:[{id:'c1',name:'飞书',platform:'feishu',appId:'cli_1',domain:'feishu',configured:true,enabled:true,state:'ready'}],
    bindings:[
      {id:'b-dm',connectionId:'c1',active:true,forwardDesktopApprovals:true,users:['u1'],chat:{kind:'direct',key:'u1',title:'我的飞书'},target:{kind:'bot',id:'bot-a'}},
      {id:'b-grp',connectionId:'c1',active:true,users:['u1'],chat:{kind:'group',key:'g1',title:'项目群'},target:{kind:'group',id:'grp-1'}},
    ],
    outbox:[],
    bots:[{id:'bot-a',name:'主管'}],
    groups:[{id:'grp-1',name:'项目群'}],
  }];
  let idx=0,rIdx=0;const refs=[];
  const React={
    Fragment:'fragment',
    createElement(type,props,...children){
      const flat={...props,children:children.flat(Infinity)};
      return typeof type==='function'?type(flat):{type,props:flat,children:flat.children};
    },
    useState(v){const i=idx++;if(!(i in state))state[i]=v;return [state[i],nv=>{state[i]=typeof nv==='function'?nv(state[i]):nv;}];},
    useEffect(){},
    useRef(v){const i=rIdx++;return refs[i]??={current:v};},
  };
  const root=createIMSettings(React)();
  const toggles=[];
  const walk=n=>{
    if(!n||typeof n!=='object')return;
    if(n.props?.className?.includes('nim-alert-toggle'))toggles.push(n);
    for(const c of n.children??[])walk(c);
  };
  walk(root);
  assert.equal(toggles.length,1,'only active direct binding renders desktop-approval push toggle');
  assert.equal(toggles[0].props['aria-pressed'],true);

  const audit=auditPackage(path.resolve('plugins/naumi-enterprise'));
  assert.equal(audit.status,'PASS',`auditPackage failed: ${JSON.stringify(audit)}`);
});

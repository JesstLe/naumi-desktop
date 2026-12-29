import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';

import {
  captureWorkspaceSnapshot,
  diffManifests,
  CheckpointStore,
  installCheckpoints,
} from '../plugins/naumi-enterprise/checkpoints.js';
import {
  normalizeRepoRelPath,
  parseGitPorcelainV2,
  parseUnifiedDiff,
  buildUntrackedFileDiff,
  suggestCommitMessage,
  inspectGitWorkspace,
  inspectGitFileDiff,
  discardGitFileChange,
  commitGitChanges,
  installWorkspaceDiff,
} from '../plugins/naumi-enterprise/workspace-diff.js';
import {
  loadWorkspaceScripts,
  mutateWorkspaceScript,
  WorkspaceScriptRunner,
  installWorkspaceScripts,
} from '../plugins/naumi-enterprise/workspace-scripts.js';
import {
  statusChipForGit,
  formatCheckpointTime,
  workspaceToolsErrorLabel,
  diffApi,
  checkpointsApi,
  scriptsApi,
} from '../plugins/naumi-enterprise/assets/workspace-tools-model.js';
import {auditPackage} from '../scripts/audit-enterprise-package.mjs';
import {scanRuntimeInventory} from '../desktop/scripts/prepare-runtime.mjs';

function makeTempDir(prefix){
  return fs.mkdtempSync(path.join(os.tmpdir(),prefix));
}

function createFakeScope(sessionsMap=new Map(),{principalKind='owner'}={}){
  const emitter=new EventEmitter();
  const routes=new Map();
  const disposers=[];
  const services={
    webServer:{
      register(route){
        routes.set(route.path,route.handler);
        return ()=>routes.delete(route.path);
      },
    },
    connection:{
      admit(){
        return {peer:{principal:{kind:principalKind}}};
      },
    },
    sessions:{
      get(id){return sessionsMap.get(id);},
    },
  };
  const scope={
    ...services,
    get(name){return services[name];},
    provide(name,val){services[name]=val;},
    on(event,fn){
      emitter.on(event,fn);
      return ()=>emitter.off(event,fn);
    },
    effect(fn){
      const d=fn();
      if(typeof d==='function')disposers.push(d);
    },
    inject(_deps,cb){
      cb(scope);
      return ()=>disposers.splice(0).forEach(d=>{try{d();}catch{}});
    },
    emit(event,...args){emitter.emit(event,...args);},
    routes,
  };
  return scope;
}

async function invokeRoute(handler,{method='GET',url='/',headers={},body=null}={}){
  const chunks=body===null?[]:[Buffer.from(typeof body==='string'?body:JSON.stringify(body),'utf8')];
  const req=Readable.from(chunks);
  req.method=method;
  req.url=url;
  req.headers={host:'127.0.0.1:3080',...headers};

  let statusCode=200;
  const resHeaders={};
  let rawBody='';
  const res={
    destroyed:false,
    setHeader(k,v){resHeaders[k.toLowerCase()]=v;},
    writeHead(s){statusCode=s;return res;},
    end(payload=''){rawBody+=String(payload??'');res.destroyed=true;},
  };
  await handler(req,res);
  let json=null;
  try{json=rawBody?JSON.parse(rawBody):null;}catch{}
  return {status:statusCode,headers:resHeaders,body:rawBody,json};
}

function initTempGitRepo(){
  const dir=makeTempDir('naumi-diff-repo-');
  const git=(...args)=>execFileSync('git',args,{cwd:dir,windowsHide:true,stdio:'pipe'});
  git('init','-b','main');
  git('config','user.name','Naumi Test');
  git('config','user.email','naumi@example.test');
  fs.writeFileSync(path.join(dir,'README.md'),'line 1\nline 2\nline 3\n','utf8');
  fs.mkdirSync(path.join(dir,'src'),{recursive:true});
  fs.writeFileSync(path.join(dir,'src','app.js'),'export const version = 1;\n','utf8');
  git('add','.');
  git('commit','-m','chore: initial commit');
  return dir;
}

// ── 1. Turn Checkpoints & Revert ──

test('checkpoints: snapshot ignores .git/node_modules, tracks turn diffs, reverts & undoes safely',()=>{
  const cwd=makeTempDir('naumi-cp-ws-');
  const storeRoot=makeTempDir('naumi-cp-store-');
  try{
    fs.mkdirSync(path.join(cwd,'.git'),{recursive:true});
    fs.writeFileSync(path.join(cwd,'.git','HEAD'),'ref: refs/heads/main\n');
    fs.mkdirSync(path.join(cwd,'node_modules','pkg'),{recursive:true});
    fs.writeFileSync(path.join(cwd,'node_modules','pkg','index.js'),'ignored');
    fs.writeFileSync(path.join(cwd,'notes.txt'),'v0\n');

    const snap=captureWorkspaceSnapshot(cwd,path.join(storeRoot,'blobs'));
    assert.deepEqual(Object.keys(snap.manifest),['notes.txt']);
    assert.equal(snap.truncated,false);

    const store=new CheckpointStore(storeRoot);
    const sid='session-cp-1';

    // Turn 1: modify notes.txt & add created.txt
    const turn1StartEvents=[
      {seq:0,type:'permission/preset',data:{}},
      {seq:1,type:'user/message',data:{content:'把 notes 改成 v1 并新建 created.txt',source:{kind:'user'}}},
      {seq:2,type:'turn/start',data:{turn:1}},
    ];
    store.onTurnStart(sid,{cwd,events:turn1StartEvents});
    fs.writeFileSync(path.join(cwd,'notes.txt'),'v1\n');
    fs.writeFileSync(path.join(cwd,'created.txt'),'hello world\n');
    const turn1EndEvents=[...turn1StartEvents,{seq:3,type:'turn/end',data:{turn:1,reason:'completed'}}];
    const cp1=store.onTurnEnd(sid,{cwd,events:turn1EndEvents,reason:'completed'});

    assert.equal(cp1.turn,1);
    assert.equal(cp1.beforeSeq,0);
    assert.equal(cp1.afterSeq,3);
    assert.deepEqual(cp1.changedFiles,[
      {path:'created.txt',kind:'added'},
      {path:'notes.txt',kind:'modified'},
    ]);

    // Turn 2: edit notes.txt -> v2
    const turn2StartEvents=[
      ...turn1EndEvents,
      {seq:4,type:'user/message',data:{content:'再升级到 v2',source:{kind:'user'}}},
      {seq:5,type:'turn/start',data:{turn:2}},
    ];
    store.onTurnStart(sid,{cwd,events:turn2StartEvents});
    fs.writeFileSync(path.join(cwd,'notes.txt'),'v2\n');
    const cp2=store.onTurnEnd(sid,{cwd,events:[...turn2StartEvents,{seq:6,type:'turn/end',data:{turn:2}}],reason:'completed'});
    assert.equal(cp2.turn,2);
    assert.equal(cp2.beforeSeq,3);

    // Reload persistence from disk
    const reloaded=new CheckpointStore(storeRoot);
    const pub=reloaded.listPublic(sid);
    assert.equal(pub.checkpoints.length,2);
    assert.equal(pub.hasUndoSafety,false);

    // chat-only revert keeps files intact
    const chatOnly=reloaded.revert({sessionId:sid,checkpointId:cp1.id,mode:'chat-only'});
    assert.equal(chatOnly.ok,true);
    assert.equal(chatOnly.beforeSeq,0);
    assert.equal(fs.readFileSync(path.join(cwd,'notes.txt'),'utf8'),'v2\n');

    // files-and-chat revert to before Turn 1 restores notes.txt=v0 and deletes created.txt
    const rev=reloaded.revert({sessionId:sid,checkpointId:cp1.id,mode:'files-and-chat'});
    assert.equal(rev.ok,true);
    assert.equal(rev.restoredCount,1);
    assert.equal(rev.deletedCount,1);
    assert.equal(rev.hasUndoSafety,true);
    assert.equal(fs.readFileSync(path.join(cwd,'notes.txt'),'utf8'),'v0\n');
    assert.equal(fs.existsSync(path.join(cwd,'created.txt')),false);

    // Undo last revert brings back v2 and created.txt cleanly!
    const undone=reloaded.undoLastRevert(sid);
    assert.equal(undone.ok,true);
    assert.equal(undone.hasUndoSafety,false);
    assert.equal(fs.readFileSync(path.join(cwd,'notes.txt'),'utf8'),'v2\n');
    assert.equal(fs.readFileSync(path.join(cwd,'created.txt'),'utf8'),'hello world\n');
  }finally{
    fs.rmSync(cwd,{recursive:true,force:true});
    fs.rmSync(storeRoot,{recursive:true,force:true});
  }
});

test('checkpoints: HTTP routes enforce owner & same-origin and hook session/event with header.cwd',async()=>{
  const cwd=makeTempDir('naumi-cp-http-ws-');
  const storeRoot=makeTempDir('naumi-cp-http-store-');
  try{
    fs.writeFileSync(path.join(cwd,'demo.txt'),'before\n');
    const events=[
      {seq:0,type:'user/message',data:{content:'修改 demo.txt',source:{kind:'user'}}},
      {seq:1,type:'turn/start',data:{turn:1}},
    ];
    const fakeSession={
      id:'sess-http-1',
      header:{cwd},
      snapshotEvents:()=>events,
    };
    const scope=createFakeScope(new Map([[fakeSession.id,fakeSession]]));
    installCheckpoints(scope,{rootDir:storeRoot});

    scope.emit('session/event',fakeSession,{type:'turn/start',data:{turn:1}});
    fs.writeFileSync(path.join(cwd,'demo.txt'),'after\n');
    events.push({seq:2,type:'turn/end',data:{turn:1,reason:'completed'}});
    scope.emit('session/event',fakeSession,{type:'turn/end',data:{turn:1,reason:'completed'}});

    const listRes=await invokeRoute(scope.routes.get('/naumi/checkpoints'),{
      method:'GET',
      url:'/naumi/checkpoints?sessionId=sess-http-1',
    });
    assert.equal(listRes.status,200);
    assert.equal(listRes.json.checkpoints.length,1);
    const cpId=listRes.json.checkpoints[0].id;

    // Missing same-origin header rejected
    const badRev=await invokeRoute(scope.routes.get('/naumi/checkpoints/revert'),{
      method:'POST',
      url:'/naumi/checkpoints/revert',
      body:{sessionId:'sess-http-1',checkpointId:cpId,mode:'files-only'},
    });
    assert.equal(badRev.status,403);

    // Valid revert succeeds
    const okRev=await invokeRoute(scope.routes.get('/naumi/checkpoints/revert'),{
      method:'POST',
      url:'/naumi/checkpoints/revert',
      headers:{'x-naumi-checkpoints':'1',origin:'http://127.0.0.1:3080'},
      body:{sessionId:'sess-http-1',checkpointId:cpId,mode:'files-only'},
    });
    assert.equal(okRev.status,200);
    assert.equal(fs.readFileSync(path.join(cwd,'demo.txt'),'utf8'),'before\n');

    // Undo restores after
    const okUndo=await invokeRoute(scope.routes.get('/naumi/checkpoints/undo'),{
      method:'POST',
      url:'/naumi/checkpoints/undo',
      headers:{'x-naumi-checkpoints':'1',origin:'http://127.0.0.1:3080'},
      body:{sessionId:'sess-http-1'},
    });
    assert.equal(okUndo.status,200);
    assert.equal(fs.readFileSync(path.join(cwd,'demo.txt'),'utf8'),'after\n');
  }finally{
    fs.rmSync(cwd,{recursive:true,force:true});
    fs.rmSync(storeRoot,{recursive:true,force:true});
  }
});

test('prepare-runtime: scanRuntimeInventory blocks naumi/checkpoints private data',()=>{
  assert.throws(
    ()=>scanRuntimeInventory([{path:'naumi/checkpoints/sessions/abc.json'}]),
    /RUNTIME_PRIVATE_FILE/,
  );
  assert.deepEqual(scanRuntimeInventory([{path:'node_modules/@naumi/dsh-enterprise/checkpoints.js'}]),{files:1,forbiddenPaths:0});
});

// ── 2. Inline Diff Review & One-Click Git Commit ──

test('workspace-diff: pure parsers, path guard, and commit message heuristics',()=>{
  assert.equal(normalizeRepoRelPath('src\\app.js'),'src/app.js');
  assert.equal(normalizeRepoRelPath('../secret.txt'),null);
  assert.equal(normalizeRepoRelPath('-rf'),null);
  assert.equal(normalizeRepoRelPath('.git/config'),null);

  const parsed=parseGitPorcelainV2([
    '# branch.head feat/demo',
    '# branch.upstream origin/feat/demo',
    '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 aaa bbb src/app.js',
    '? new-file.md',
  ].join('\n'));
  assert.equal(parsed.branch,'feat/demo');
  assert.equal(parsed.ahead,2);
  assert.equal(parsed.behind,1);
  assert.equal(parsed.files.length,2);
  assert.equal(parsed.files[0].status,'modified');
  assert.equal(parsed.files[1].status,'untracked');

  const diff=parseUnifiedDiff([
    'diff --git a/a.js b/a.js',
    '@@ -1,2 +1,3 @@',
    ' line1',
    '-old',
    '+new1',
    '+new2',
  ].join('\n'));
  assert.equal(diff.binary,false);
  assert.equal(diff.hunks.length,1);
  assert.deepEqual(diff.hunks[0].lines.map(l=>l.type),['context','del','add','add']);

  const untracked=buildUntrackedFileDiff('alpha\nbeta');
  assert.equal(untracked.hunks[0].lines.length,2);
  assert.match(suggestCommitMessage(parsed.files),/^feat: update app\.js, new-file\.md/);
});

test('workspace-diff: real git repo inspection, file diff, discard, and secret-file commit guard',async()=>{
  const repo=initTempGitRepo();
  try{
    fs.writeFileSync(path.join(repo,'src','app.js'),'export const version = 2;\nexport const ok = true;\n','utf8');
    fs.writeFileSync(path.join(repo,'added.txt'),'first\nsecond\n','utf8');
    fs.writeFileSync(path.join(repo,'.env'),'SECRET_KEY=topsecret\n','utf8');

    const summary=await inspectGitWorkspace(repo);
    assert.equal(summary.isGitRepo,true);
    assert.equal(summary.branch,'main');
    assert.equal(summary.files.length,3);
    const appRow=summary.files.find(f=>f.path==='src/app.js');
    assert.equal(appRow.added,2);
    assert.equal(appRow.deleted,1);

    const trackedDiff=await inspectGitFileDiff(repo,'src/app.js');
    assert.equal(trackedDiff.hunks.length,1);
    assert.ok(trackedDiff.hunks[0].lines.some(l=>l.type==='add'&&l.text.includes('version = 2')));

    const untrackedDiff=await inspectGitFileDiff(repo,'added.txt');
    assert.equal(untrackedDiff.status,'untracked');
    assert.equal(untrackedDiff.hunks[0].lines.length,3);

    // Commit only .env is blocked
    await assert.rejects(
      ()=>commitGitChanges(repo,{message:'bad',files:['.env']}),
      err=>err.message==='DIFF_SECRET_FILE_BLOCKED',
    );

    // Committing all skips .env cleanly while committing src/app.js and added.txt
    const committed=await commitGitChanges(repo,{message:'feat: bump app version'});
    assert.equal(committed.ok,true);
    assert.equal(committed.committedCount,2);
    assert.deepEqual(committed.blockedSecrets,['.env']);
    assert.ok(committed.sha.length>=7);

    // Discard untracked .env removes it; modify & discard tracked file restores HEAD
    await discardGitFileChange(repo,'.env');
    assert.equal(fs.existsSync(path.join(repo,'.env')),false);

    fs.writeFileSync(path.join(repo,'README.md'),'dirty\n','utf8');
    await discardGitFileChange(repo,'README.md');
    assert.equal(fs.readFileSync(path.join(repo,'README.md'),'utf8').replace(/\r\n/g,'\n'),'line 1\nline 2\nline 3\n');

    // HTTP route check
    const scope=createFakeScope(new Map([['sess-diff',{header:{cwd:repo}}]]));
    installWorkspaceDiff(scope);
    const res=await invokeRoute(scope.routes.get('/naumi/workspace-diff'),{
      method:'GET',
      url:'/naumi/workspace-diff?sessionId=sess-diff',
    });
    assert.equal(res.status,200);
    assert.equal(res.json.isGitRepo,true);
    assert.equal(res.json.files.length,0);
  }finally{
    fs.rmSync(repo,{recursive:true,force:true});
  }
});

// ── 3. Workspace Scripts (naumi.json + package.json) ──

test('workspace-scripts: loads naumi.json + package.json, mutates safely, runs & stops real processes',async()=>{
  const dir=makeTempDir('naumi-scripts-ws-');
  const runner=new WorkspaceScriptRunner();
  try{
    fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({
      name:'demo-pkg',
      scripts:{hello:'node -e "console.log(\'from-pkg\')"'},
    },null,2));
    fs.writeFileSync(path.join(dir,'naumi.json'),JSON.stringify({
      preserveMe:true,
      scripts:[],
    },null,2));

    const updated=mutateWorkspaceScript(dir,{
      action:'upsert',
      script:{id:'echo-ok',name:'打印测试',command:'node -e "console.log(\'NAUMI_SCRIPT_OK\')"',description:'验证执行'},
    });
    assert.equal(updated.configured.length,1);
    assert.equal(updated.discovered.length,1);
    // Preserved unrelated keys
    const rawDoc=JSON.parse(fs.readFileSync(path.join(dir,'naumi.json'),'utf8'));
    assert.equal(rawDoc.preserveMe,true);

    // Run real script and wait for completion
    const started=runner.start({cwd:dir,script:updated.configured[0]});
    const deadline=Date.now()+8000;
    let latest=started;
    while(Date.now()<deadline){
      latest=runner.listForCwd(dir).find(r=>r.runId===started.runId);
      if(latest&&latest.status!=='running')break;
      await new Promise(r=>setTimeout(r,60));
    }
    assert.equal(latest.status,'completed');
    assert.equal(latest.exitCode,0);
    assert.match(latest.output,/NAUMI_SCRIPT_OK/);

    // Long-running script can be stopped cleanly
    const sleeper=runner.start({
      cwd:dir,
      script:{id:'sleep',name:'长驻任务',command:'node -e "console.log(\'READY\'); setTimeout(()=>{}, 30000)"'},
    });
    const waitReady=Date.now()+4000;
    while(Date.now()<waitReady){
      const cur=runner.listForCwd(dir).find(r=>r.runId===sleeper.runId);
      if(cur?.output?.includes('READY'))break;
      await new Promise(r=>setTimeout(r,40));
    }
    const stopped=runner.stop(sleeper.runId);
    assert.equal(stopped.status,'stopped');
    // Wait briefly for OS process tree termination before releasing cwd handle on Windows
    const killDeadline=Date.now()+4000;
    while(Date.now()<killDeadline){
      const cur=runner.listForCwd(dir).find(r=>r.runId===sleeper.runId);
      if(cur&&cur.exitCode!==null)break;
      await new Promise(r=>setTimeout(r,50));
    }

    // Delete custom script
    const afterDelete=mutateWorkspaceScript(dir,{action:'delete',scriptId:'echo-ok'});
    assert.equal(afterDelete.configured.length,0);
    assert.equal(loadWorkspaceScripts(dir).discovered.length,1);

    // HTTP routes check
    const scope=createFakeScope(new Map([['sess-sc',{header:{cwd:dir}}]]));
    installWorkspaceScripts(scope);
    const listRes=await invokeRoute(scope.routes.get('/naumi/workspace-scripts'),{
      method:'GET',
      url:'/naumi/workspace-scripts?sessionId=sess-sc',
    });
    assert.equal(listRes.status,200);
    assert.equal(listRes.json.discovered[0].id,'pkg:hello');

    const badSave=await invokeRoute(scope.routes.get('/naumi/workspace-scripts/save'),{
      method:'POST',
      url:'/naumi/workspace-scripts/save',
      body:{sessionId:'sess-sc',action:'upsert',script:{name:'x',command:'echo 1'}},
    });
    assert.equal(badSave.status,403);
  }finally{
    runner.close();
    await new Promise(r=>setTimeout(r,200));
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:15,retryDelay:60});
  }
});

// ── 4. Client Model, Wiring & Enterprise Package Closure ──

test('workspace-tools-model: status chips, error labels & fetch headers',async()=>{
  assert.deepEqual(statusChipForGit('untracked'),{code:'A',label:'新增',tone:'add'});
  assert.deepEqual(statusChipForGit('deleted'),{code:'D',label:'删除',tone:'del'});
  assert.deepEqual(statusChipForGit('modified'),{code:'M',label:'修改',tone:'mod'});
  assert.ok(formatCheckpointTime('2026-12-29T08:00:00.000Z').length>0);
  assert.match(workspaceToolsErrorLabel({code:'DIFF_SECRET_FILE_BLOCKED'}),/敏感密钥/);

  const calls=[];
  const fetcher=async(url,init)=>{
    calls.push({url,init});
    return {ok:true,status:200,json:async()=>({ok:true})};
  };
  await diffApi.suggestMessage('s1',{fetcher});
  await checkpointsApi.undo('s1',{fetcher});
  await scriptsApi.stop('r1',{fetcher});
  assert.equal(calls[0].init.headers['x-naumi-diff'],'1');
  assert.equal(calls[1].init.headers['x-naumi-checkpoints'],'1');
  assert.equal(calls[2].init.headers['x-naumi-scripts'],'1');
});

test('enterprise wiring & package closure passes cleanly for Slice 2',()=>{
  const hostSrc=fs.readFileSync(path.resolve('plugins/naumi-enterprise/host.js'),'utf8');
  const clientSrc=fs.readFileSync(path.resolve('plugins/naumi-enterprise/client.js'),'utf8');
  for(const token of ['checkpoints.js','workspace-diff.js','workspace-scripts.js','workspace-tools.js','workspace-tools.css','workspace-tools-model.js']){
    assert.ok(hostSrc.includes(token),`host.js should wire ${token}`);
  }
  assert.ok(clientSrc.includes('installWorkspaceToolsUI'));

  const audit=auditPackage(path.resolve('plugins/naumi-enterprise'));
  assert.equal(audit.status,'PASS',`auditPackage failed: ${JSON.stringify(audit)}`);
});

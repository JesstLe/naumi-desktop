import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {BotDirectory,PrimaryBotService,createBotTools} from '../plugins/naumi-enterprise/bots.js';
import {taskFixture} from './helpers/bot-task-fixture.mjs';
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-management-')),directory=new BotDirectory(path.join(dir,'naumi/bots.json')),sessions=new Map(),workspaces=new Map(),created=[],tasks=[];
 const runtime={snapshot:async id=>sessions.get(id),async ensure(id,options){if(!sessions.has(id)){created.push({id,options});sessions.set(id,{header:{cwd:options.cwd},events:[]});}},deliver(){throw Error('NO_MODEL');}};
 const options={directory,getRuntime:()=>runtime,getTasks:()=>({store:{read:()=>({tasks})}}),workspaceRegistry:{async create(cwd,name){if(!workspaces.has(cwd))workspaces.set(cwd,{path:cwd,name,ids:[],async attachSession(id){if(!this.ids.includes(id))this.ids.push(id);}});return workspaces.get(cwd);}},agentPresets:{resolve:async()=>({id:'standard'}),presetForSession:()=>null},agentDefaultModel:{currentSelection:()=>({provider:'existing',model:'same-id'})}};
 const operations=new PrimaryBotService(options),root={id:'primary-home',session:{header:{cwd:dir}}},member={id:'child'};const ctx={agentPresets:options.agentPresets,agentTeams:{membership(agent){return{root:agent===member?root:agent,role:agent===member?'teammate':'lead'};}}};
 const tools=Object.fromEntries(createBotTools(ctx,directory,operations).map(t=>[t.name,t])),fields={name:'运营员工',kind:'agent',purpose:'内容规划与复核'},create=()=>operations.createBot({requestId:randomUUID(),expectedRevision:directory.list().revision,fields});
 const primary=async()=>{const bot=await directory.create({sessionId:root.id,cwd:dir},{name:'主助手',kind:'agent',purpose:'接待与协调'});await directory.choosePrimary(bot.id,directory.list().revision);return bot;};
 t.after(async()=>{await operations.tail;await directory.close();assert(dir.startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(dir,{recursive:true,force:true});});
 return{dir,directory,root,member,ctx,tools,fields,operations,options,runtime,sessions,workspaces,created,tasks,primary,create};
}
test('primary tool creates distinct employee/home/workspace without stealing caller identity or starting work',async t=>{
 const f=fixture(t),primary=await f.primary(),before=f.directory.primary(),bot=await f.tools.bot_create.execute({...f.fields,idempotencyKey:'hire-1'},{agent:f.root,callId:'call-1'});
 assert.notEqual(bot.id,primary.id);assert.notEqual(bot.homeSessionId,primary.homeSessionId);assert.notEqual(bot.cwd,primary.cwd);assert(bot.cwd.startsWith(path.join(f.dir,'naumi/workspaces')+path.sep));assert(fs.statSync(bot.cwd).isDirectory());assert.deepEqual(f.directory.primary(),before);assert.equal(f.directory.forSession(f.root.id).id,primary.id);assert.equal(f.directory.forSession(bot.homeSessionId).id,bot.id);assert.deepEqual(f.created[0].options.profile,{agentPreset:'standard',model:{provider:'existing',model:'same-id'},permissions:[]});assert.equal(f.workspaces.get(bot.cwd).ids[0],bot.homeSessionId);
});
test('manual and primary use one provisioning service, exact request retries are durable after restart',async t=>{
 const f=fixture(t);await f.primary();const input={requestId:randomUUID(),expectedRevision:f.directory.list().revision,fields:f.fields},bots=await Promise.all(Array.from({length:8},()=>f.operations.createBot(input)));
 assert.equal(new Set(bots.map(b=>b.id)).size,1);assert.equal(f.created.length,1);assert.equal(f.directory.list().bots.length,2);const reopened=new BotDirectory(f.directory.file);try{const again=await new PrimaryBotService({...f.options,directory:reopened}).createBot(input);assert.equal(again.id,bots[0].id);assert.equal(f.created.length,1);}finally{await reopened.close();}
});
test('different payload cannot reuse accepted key; name conflicts and stale revisions create no duplicate Session',async t=>{
 const f=fixture(t);await f.primary();const input={requestId:randomUUID(),expectedRevision:2,fields:f.fields};await f.operations.createBot(input);
 await assert.rejects(f.operations.createBot({...input,fields:{...f.fields,purpose:'changed'}}),/BOT_CREATION_REQUEST_CONFLICT/);
 await assert.rejects(f.operations.createBot({...input,requestId:randomUUID(),expectedRevision:4}),/BOT_NAME_EXISTS/);
 await assert.rejects(f.operations.createBot({...input,requestId:randomUUID(),fields:{...f.fields,name:'另一个'}}),/BOT_CONFLICT/);assert.equal(f.created.length,1);
});
test('ensure/registration/checkpoint failure is recoverable using the same reserved identity',async t=>{
 const f=fixture(t);await f.primary();const input={requestId:randomUUID(),expectedRevision:2,fields:f.fields},ensure=f.runtime.ensure;f.runtime.ensure=async()=>{throw Error('ENSURE_FAILURE');};await assert.rejects(f.operations.createBot(input),/ENSURE_FAILURE/);const pending=f.directory.list().creations[0];assert.equal(pending.state,'pending');assert.equal(f.directory.list().bots.length,1);
 f.runtime.ensure=ensure;const write=f.directory.write;f.directory.write=async next=>{if(next.creations[0].state==='completed')throw Error('COMMIT_FAILURE');return write(next);};await assert.rejects(f.operations.createBot(input),/COMMIT_FAILURE/);assert.equal(f.created.length,1);f.directory.write=write;const bot=await f.operations.createBot(input);assert.equal(bot.id,pending.botId);assert.equal(bot.homeSessionId,pending.sessionId);assert.equal(f.created.length,1);
});
test('first checkpoint failure performs no filesystem/native provisioning',async t=>{const f=fixture(t);await f.primary();f.directory.write=async()=>{throw Error('DISK');};await assert.rejects(f.create(),/DISK/);assert.equal(f.created.length,0);assert(!fs.existsSync(path.join(f.dir,'naumi/workspaces')));});
test('legacy thread creation cannot consume the last seat held by a durable employee reservation',async t=>{
 const f=fixture(t);await f.primary();await f.directory.transact(next=>{const example=next.bots[0];for(let i=0;i<998;i++)next.bots.push({...example,id:'existing-'+i,name:'已有员工'+i,homeSessionId:'old-'+i,sessionIds:['old-'+i]});return{bot:next.bots[0]};});
 const ensure=f.runtime.ensure;f.runtime.ensure=async()=>{throw Error('PENDING');};const input={requestId:randomUUID(),expectedRevision:f.directory.list().revision,fields:f.fields};await assert.rejects(f.operations.createBot(input),/PENDING/);
 await assert.rejects(f.directory.create({sessionId:'legacy-new',cwd:f.dir},{name:'抢占名额',kind:'agent',purpose:'legacy'}),/BOT_DIRECTORY_FULL/);f.runtime.ensure=ensure;await f.operations.createBot(input);assert.equal(f.directory.list().bots.length,1000);
});
test('primary manages a named target; ordinary employee and teammate cannot manage another Bot',async t=>{
 const f=fixture(t),primary=await f.primary(),bot=await f.create(),input={targetBotId:bot.id,expectedRevision:1,name:'新运营',purpose:'新的职责',avatarShape:'creator',avatarPalette:'pink'};
 const result=await f.tools.bot_update.execute(input,{agent:f.root});assert.equal(result.name,'新运营');assert.equal(result.appearance.palette,'pink');assert.equal(f.directory.primary().id,primary.id);assert.deepEqual(primary,f.directory.primary());
 await assert.rejects(Promise.resolve().then(()=>f.tools.bot_update.execute({...input,targetBotId:primary.id},{agent:{id:bot.homeSessionId}})),/BOT_PRIMARY_MANAGER_REQUIRED/);
 await assert.rejects(Promise.resolve().then(()=>f.tools.bot_update.execute(input,{agent:f.member})),/BOT_LEAD_REQUIRED/);
});
test('managed archive preserves files/Sessions, refuses active tasks and keeps primary enabled',async t=>{
 const f=fixture(t),primary=await f.primary(),bot=await f.create();fs.writeFileSync(path.join(bot.cwd,'file.md'),'retained');f.tasks.push({sourceBotId:primary.id,targetBotId:bot.id,status:'running'});
 await assert.rejects(f.operations.manageBot(bot.id,{expectedRevision:1,status:'archived'}),/BOT_BUSY/);f.tasks[0].status='completed';const archived=await f.operations.manageBot(bot.id,{expectedRevision:1,status:'archived'});assert.equal(archived.status,'archived');assert.deepEqual(archived.sessionIds,bot.sessionIds);assert.equal(fs.readFileSync(path.join(bot.cwd,'file.md'),'utf8'),'retained');await f.operations.manageBot(bot.id,{expectedRevision:2,status:'active'});await assert.rejects(f.operations.manageBot(primary.id,{expectedRevision:1,status:'archived'}),/BOT_PRIMARY_REQUIRED/);
});
test('primary identity in group reception may create/manage; no target identity may be supplied by the caller',async t=>{
 const f=fixture(t),primary=await f.primary();f.directory.groupSessionOwner=id=>id==='group-home'?primary.id:undefined;
 const bot=await f.tools.bot_create.execute({...f.fields,idempotencyKey:'group-create'},{agent:{id:'group-home'}});const edited=await f.tools.bot_update.execute({targetBotId:bot.id,expectedRevision:1,name:'群内创建的员工'},{agent:{id:'group-home'}});assert.equal(edited.id,bot.id);assert.equal(f.directory.forSession('group-home').id,primary.id);
});
test('account directories isolate provisioning receipts, names, management and dedicated workspaces',async t=>{const a=fixture(t),b=fixture(t);await a.primary();await b.primary();const first=await a.create(),second=await b.create();assert.notEqual(first.cwd,second.cwd);await assert.rejects(b.operations.manageBot(first.id,{expectedRevision:1,name:'cross-account'}),/BOT_NOT_FOUND/);});
test('manual plus uses a real form and shared owner API, not an AI draft or duplicate native editor',()=>{
 const sidebar=fs.readFileSync('plugins/naumi-enterprise/assets/bot-sidebar.js','utf8'),ui=fs.readFileSync('plugins/naumi-enterprise/assets/primary-bot.js','utf8');assert(sidebar.includes('new CustomEvent(CREATE_BOT_EVENT)'));assert(!sidebar.includes('startSession(undefined,{prompt:'));assert(ui.includes("action:'create'"));assert(ui.includes("'aria-label':'创建 Bot'"));assert(!ui.includes('contentEditable'));assert(!ui.includes('session.prompt'));
});
test('archiving while dispatch profile lookup is in flight cannot accept a task for the archived target',async()=>{
 const f=await taskFixture();try{let entered,release;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r),profile=f.runtime.profile;f.runtime.profile=async bot=>{entered();await gate;return profile(bot);};
 const pending=f.service.dispatch(f.sender,f.input());await ready;
 const management=new PrimaryBotService({directory:f.directory,getTasks:()=>f.service});await management.manageBot(f.targetBot.id,{expectedRevision:1,status:'archived'});release();await assert.rejects(pending,/BOT_ARCHIVED/);assert.equal(f.store.read().tasks.length,0);assert.equal(f.directory.forSession(f.sender.id).id,f.sourceBot.id);
 }finally{await f.cleanup();}
});

test('deleteBot removes non-primary Bot and creation receipt, frees name, archives sessions, unregisters only managed workspace, and preserves disk files',async t=>{
 const f=fixture(t),primary=await f.primary(),bot=await f.create();
 const archivedSessions=[],deletedWorkspaces=[];
 const ws=f.workspaces.get(bot.cwd);ws.id='ws-managed-1';ws.sessionIds=ws.ids;
 f.options.workspaceRegistry.list=()=>[...f.workspaces.values()];
 f.options.workspaceRegistry.archivedSessionIds=archivedSessions;
 f.options.workspaceRegistry.archiveSession=async sid=>{if(!archivedSessions.includes(sid))archivedSessions.push(sid);};
 f.options.workspaceRegistry.delete=async id=>{deletedWorkspaces.push(id);};
 const diskFile=path.join(bot.cwd,'keep-me.md');fs.writeFileSync(diskFile,'user deliverable');
 f.tasks.push({sourceBotId:primary.id,targetBotId:bot.id,targetSessionId:'hist-task-session',status:'completed'});
 const result=await f.operations.deleteBot(bot.id,1);
 assert.equal(result.deleted,true);assert.equal(result.bot.id,bot.id);
 assert.equal(f.directory.list().bots.length,1);assert.equal(f.directory.list().bots[0].id,primary.id);
 assert.equal((f.directory.list().creations??[]).length,0);
 assert.equal(fs.readFileSync(diskFile,'utf8'),'user deliverable','disk files must never be deleted');
 assert(archivedSessions.includes(bot.homeSessionId));assert(archivedSessions.includes('hist-task-session'));
 assert.deepEqual(deletedWorkspaces,['ws-managed-1']);
 // Reloading persisted bots.json must validate cleanly and allow reusing the deleted name.
 const reopened=new BotDirectory(f.directory.file);
 try{
  assert.equal(reopened.list().bots.length,1);
  const recreated=await new PrimaryBotService({...f.options,directory:reopened}).createBot({requestId:randomUUID(),expectedRevision:reopened.list().revision,fields:f.fields});
  assert.notEqual(recreated.id,bot.id);assert.equal(recreated.name,f.fields.name);
 }finally{await reopened.close();}
});

test('deleteBot refuses primary, stale revision, missing bot, active tasks, running sessions, and active group replies; never unregisters shared user workspace',async t=>{
 const f=fixture(t),primary=await f.primary(),bot=await f.create();
 const archivedSessions=[],deletedWorkspaces=[];
 let runningSession=null,activeGroupReply=false;
 f.runtime.isRunning=sid=>sid===runningSession;
 f.options.getGroups=()=>({store:{db:{prepare:()=>({get:()=>activeGroupReply?{1:1}:undefined})}}});
 f.options.workspaceRegistry.list=()=>[{id:'ws-shared',path:f.dir,sessionIds:['shared-session']}];
 f.options.workspaceRegistry.archivedSessionIds=archivedSessions;
 f.options.workspaceRegistry.archiveSession=async sid=>archivedSessions.push(sid);
 f.options.workspaceRegistry.delete=async id=>deletedWorkspaces.push(id);
 const ops=new PrimaryBotService(f.options);
 // Primary cannot be deleted
 await assert.rejects(ops.deleteBot(primary.id,1),/BOT_PRIMARY_REQUIRED/);
 // Stale revision & unknown ID
 await assert.rejects(ops.deleteBot(bot.id,99),/BOT_CONFLICT/);
 await assert.rejects(ops.deleteBot('bot-missing',1),/BOT_NOT_FOUND/);
 // Active task blocks deletion
 f.tasks.push({sourceBotId:primary.id,targetBotId:bot.id,status:'running'});
 await assert.rejects(ops.deleteBot(bot.id,1),/BOT_BUSY/);
 f.tasks[0].status='completed';
 // Active live session blocks deletion
 runningSession=bot.homeSessionId;
 await assert.rejects(ops.deleteBot(bot.id,1),/BOT_BUSY/);
 runningSession=null;
 // Active group reply blocks deletion
 activeGroupReply=true;
 await assert.rejects(ops.deleteBot(bot.id,1),/BOT_BUSY/);
 activeGroupReply=false;
 // Legacy Bot sharing user project workspace: sessions archived, shared workspace NOT deleted
 const legacy=await f.directory.create({sessionId:'legacy-home',cwd:f.dir},{name:'旧员工',kind:'agent',purpose:'共享目录'});
 await ops.deleteBot(legacy.id,1);
 assert(archivedSessions.includes('legacy-home'));
 assert.deepEqual(deletedWorkspaces,[],'shared user workspace must never be unregistered');
 // Archived Bot can also be deleted cleanly
 await ops.manageBot(bot.id,{expectedRevision:1,status:'archived'});
 const res=await ops.deleteBot(bot.id,2);
 assert.equal(res.deleted,true);assert.equal(res.bot.status,'archived');
});

test('bot_delete tool enforces primary Lead authority and rejects deleting self, ordinary callers, and teammates',async t=>{
 const f=fixture(t),primary=await f.primary(),bot=await f.create();
 await assert.rejects(Promise.resolve().then(()=>f.tools.bot_delete.execute({targetBotId:bot.id,expectedRevision:1},{agent:{id:bot.homeSessionId}})),/BOT_PRIMARY_MANAGER_REQUIRED/);
 await assert.rejects(Promise.resolve().then(()=>f.tools.bot_delete.execute({targetBotId:bot.id,expectedRevision:1},{agent:f.member})),/BOT_LEAD_REQUIRED/);
 await assert.rejects(Promise.resolve().then(()=>f.tools.bot_delete.execute({targetBotId:primary.id,expectedRevision:1},{agent:f.root})),/BOT_PRIMARY_REQUIRED/);
 const deleted=await f.tools.bot_delete.execute({targetBotId:bot.id,expectedRevision:1},{agent:f.root});
 assert.equal(deleted.deleted,true);assert.equal(deleted.bot.id,bot.id);
 assert.equal(f.directory.primary().id,primary.id);
});

test('deleting while dispatch profile lookup is in flight rejects the dispatch without leaving orphaned tasks',async()=>{
 const f=await taskFixture();try{const beforeCount=f.directory.list().bots.length;let entered,release;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r),profile=f.runtime.profile;f.runtime.profile=async bot=>{entered();await gate;return profile(bot);};
 const pending=f.service.dispatch(f.sender,f.input());await ready;
 const management=new PrimaryBotService({directory:f.directory,getTasks:()=>f.service});await management.deleteBot(f.targetBot.id,1);release();await assert.rejects(pending,/BOT_ARCHIVED|BOT_NOT_FOUND/);assert.equal(f.store.read().tasks.length,0);assert.equal(f.directory.list().bots.length,beforeCount-1);assert(!f.directory.list().bots.some(b=>b.id===f.targetBot.id));
 }finally{await f.cleanup();}
});

test('sidebar catalog deleteBot client, deleteBotError messages, and UI wiring cover non-primary deletion cleanly',async()=>{
 const {createBotCatalog,transientDragNotice}=await import('../plugins/naumi-enterprise/assets/bot-sidebar-model.js');
 const {deleteBotError,DELETE_BOT_EVENT}=await import('../plugins/naumi-enterprise/assets/primary-bot.js');
 const calls=[];let bots=[{id:'bot-p',name:'主助手',status:'active',revision:1},{id:'bot-2',name:'测试员',status:'active',revision:3}];
 const catalog=createBotCatalog({
  fetcher:async(url,init)=>{
   calls.push({url,method:init.method,body:init.body?JSON.parse(init.body):null,headers:init.headers});
   if(init.method==='POST'){
    const body=JSON.parse(init.body);
    assert.equal(body.action,'delete');assert.equal(body.botId,'bot-2');assert.equal(body.expectedRevision,3);
    bots=bots.filter(b=>b.id!==body.botId);
    return Response.json({deleted:true,bot:{id:'bot-2',name:'测试员'}});
   }
   return Response.json({version:1,revision:2,primaryBotId:'bot-p',bots});
  },
  eventSource:()=>({close(){}}),
  windowTarget:{addEventListener(){},removeEventListener(){}},
 });
 const unsub=catalog.subscribe(()=>{});
 try{
  await catalog.refresh();
  const res=await catalog.deleteBot(bots[1]);
  assert.equal(res.deleted,true);
  assert.equal(catalog.getSnapshot().bots.length,1);
 }finally{unsub();}
 assert.equal(deleteBotError(Error('BOT_PRIMARY_REQUIRED')),'主 Bot 不能删除。');
 assert.match(deleteBotError(Error('BOT_BUSY')),/进行中的任务或对话/);
 assert.match(deleteBotError(Error('BOT_CONFLICT')),/信息已更新/);
 assert.equal(deleteBotError(Error('BOT_NOT_FOUND')),'这个 Bot 已被删除。');
 let shown='';const timers=[];const notice=transientDragNotice(v=>{shown=v;},{schedule:(fn)=>{timers.push(fn);return timers.length;},cancel(){}});
 notice.set('已删除 测试员');assert.equal(shown,'已删除 测试员');assert.equal(timers.length,1);timers[0]();assert.equal(shown,'');
 const sidebar=fs.readFileSync('plugins/naumi-enterprise/assets/bot-sidebar.js','utf8');
 const primaryUi=fs.readFileSync('plugins/naumi-enterprise/assets/primary-bot.js','utf8');
 assert(sidebar.includes(DELETE_BOT_EVENT)||sidebar.includes('DELETE_BOT_EVENT'));
 assert(sidebar.includes("'删除 Bot'"));assert(sidebar.includes('!primary&&'));
 assert(primaryUi.includes("'aria-label':'删除 Bot'"));assert(primaryUi.includes('确认删除'));
});

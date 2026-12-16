import http from 'node:http';import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Context} from '@deepseek-ai/cordis';import SessionStore,{Session} from '@deepseek-ai/dsh-session';import * as persistence from '@deepseek-ai/dsh-session-persistence-jsonl';
import {ImportSources,readImportSnapshot,digest} from '../plugins/naumi-enterprise/session-import-source.js';import {SessionImporter,importSessionPlan,installSessionImport} from '../plugins/naumi-enterprise/session-import.js';import {writeImportSources,codexRecords} from './helpers/session-import-fixture.mjs';
async function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-import-')),sourcesData=writeImportSources(dir),ctx=new Context();const sm=ctx.plugin(SessionStore),pm=ctx.plugin(persistence,{root:path.join(dir,'sessions')});await pm.await();const sources=new ImportSources(sourcesData.roots),members=new Set(),workspace={id:'w1',path:dir,async attachSession(id){members.add(id);}};const services={sessionPersistence:ctx.sessionPersistence,workspaceRegistry:{get:id=>id==='w1'?workspace:undefined}},importer=new SessionImporter({ctx:services,home:dir,sources});const rows=(await importer.discover()).items;return{dir,ctx,...sourcesData,sources,services,importer,rows,members,async cleanup(){await pm.dispose();await sm.dispose();assert(dir.startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(dir,{recursive:true,force:true});}};}
const input=async(f,provider='codex')=>{const sourceId=f.rows.find(r=>r.provider===provider).id,p=await f.importer.preview({sourceId});return{sourceId,fingerprint:p.fingerprint,workspaceId:'w1',acknowledgePartial:true};};
test('discovery reads supported transcripts only and exposes no config or credentials',async()=>{const f=await fixture();try{fs.writeFileSync(path.join(f.dir,'codex/config.toml'),'DO_NOT_READ_KEY');const rows=await f.importer.discover();assert.equal(rows.items.length,2);assert(rows.items.every(r=>r.sourceSessionId&&r.id.length===64));assert(!JSON.stringify(rows).includes('DO_NOT_READ'));await assert.rejects(f.sources.resolve('../config.toml'),/SOURCE_NOT_FOUND/);await assert.rejects(f.importer.discover({limit:1000}),/INVALID_PAGE/);}finally{await f.cleanup();}});
test('Codex imports response_item once, preserves tool evidence and excludes privileged/config/encrypted records',async()=>{const f=await fixture();try{const p=await f.importer.preview({sourceId:f.rows.find(r=>r.provider==='codex').id});assert.equal(p.messageCount,4);assert.equal(p.messages[0].sourceId,'u1');assert.equal(p.messages[1].blocks[0].kind,'tool-call');assert.equal(p.messages[2].blocks[0].text,'original tool output');assert.equal(p.stats.reasoning,1);assert(!JSON.stringify(p).includes('DO_NOT_IMPORT'));assert(!JSON.stringify(p).includes('danger-full-access'));}finally{await f.cleanup();}});
test('Claude follows latest parentUuid branch through system bridge, omits sidechains/request blobs and marks attachments',async()=>{const f=await fixture();try{const p=await f.importer.preview({sourceId:f.rows.find(r=>r.provider==='claude').id});assert.deepEqual(p.messages.map(m=>m.sourceId),['root','a','tool','img']);assert.equal(p.stats.offBranch,2);assert.equal(p.stats.attachments,1);assert.equal(p.stats.reasoning,1);assert.equal(p.messages[2].blocks[0].isError,true);assert(!JSON.stringify(p).includes('DO_NOT_IMPORT'));assert(!JSON.stringify(p).includes('PRIVATE_THOUGHT'));assert(!JSON.stringify(p).includes('not-to-be-fetched'));}finally{await f.cleanup();}});
test('snapshot keeps incomplete UTF8 tail explicit and protects the original hash',async()=>{const f=await fixture();try{fs.appendFileSync(f.a,'{"type":"response_item","text":"尾行');const before=digest(fs.readFileSync(f.a)),p=await f.importer.preview({sourceId:f.rows.find(r=>r.provider==='codex').id});assert(p.incompleteTailBytes>0);assert.equal(p.fingerprint,before);assert.equal(p.completeBytes+p.incompleteTailBytes,p.snapshotBytes);assert.equal(digest(fs.readFileSync(f.a)),before);await assert.rejects(f.importer.perform({...await input(f),acknowledgePartial:false}),/ACKNOWLEDGEMENT_REQUIRED/);}finally{await f.cleanup();}});
test('malformed complete line rejects instead of silently dropping history',async()=>{const f=await fixture();try{fs.appendFileSync(f.a,'not-json\n');await assert.rejects(f.importer.preview({sourceId:f.rows.find(r=>r.provider==='codex').id}),/INVALID_JSON_LINE_/);assert.equal((await f.ctx.sessionPersistence.list()).length,0);}finally{await f.cleanup();}});
test('empty transcript and missing source identity reject explicitly',async()=>{const f=await fixture();try{fs.writeFileSync(f.a,JSON.stringify(codexRecords()[0])+'\n');await assert.rejects(f.importer.preview({sourceId:f.rows.find(r=>r.provider==='codex').id}),/NO_MESSAGES/);fs.writeFileSync(f.a,JSON.stringify(codexRecords()[1])+'\n');await assert.rejects(f.importer.preview({sourceId:f.rows.find(r=>r.provider==='codex').id}),/SOURCE_ID_MISSING/);}finally{await f.cleanup();}});
test('size budgets reject before importing and source remains unchanged',async()=>{const f=await fixture();try{const row=await f.sources.resolve(f.rows.find(r=>r.provider==='codex').id);await assert.rejects(readImportSnapshot(row,{maxBytes:10}),/SOURCE_TOO_LARGE/);await assert.rejects(readImportSnapshot(row,{maxHistoryBytes:10}),/HISTORY_TOO_LARGE/);}finally{await f.cleanup();}});
test('native durable import has no pending inbox, tool calls, model selection, permissions or Bot authority',async()=>{const f=await fixture();try{const before=digest(fs.readFileSync(f.a)),r=await f.importer.perform(await input(f));assert(f.members.has(r.sessionId));const h=await f.ctx.sessionPersistence.open(r.sessionId,'read');try{const {events}=await h.read(),restored=Session.create(r.sessionId,events,h.header);assert.equal(restored.deriveMessages().length,5);assert(events.every(e=>!['model/selection','permission/preset','sandbox/mode','approval/policy','tool/call','agent/inbox/spliced','request/header'].includes(e.type)));assert(restored.deriveMessages().every(m=>!m.content.some(b=>b.type==='tool-call')));assert(events.filter(e=>e.type==='user/message').every(e=>e.data.source.kind==='naumi-session-import'));assert(events.filter(e=>e.type==='turn/start').length===events.filter(e=>e.type==='turn/end').length);}finally{await h.close();}assert.equal(digest(fs.readFileSync(f.a)),before);}finally{await f.cleanup();}});
test('parallel and lost-response retries return one persisted native Session',async()=>{const f=await fixture();try{const v=await input(f),results=await Promise.all(Array.from({length:5},()=>f.importer.perform(v)));assert.equal(new Set(results.map(r=>r.sessionId)).size,1);assert.equal((await f.ctx.sessionPersistence.list()).length,1);assert.equal(results.filter(r=>r.existing).length,4);const next=new SessionImporter({ctx:f.services,home:f.dir,sources:new ImportSources(f.roots)});assert.equal((await next.perform(v)).sessionId,results[0].sessionId);}finally{await f.cleanup();}});
for(const point of ['after-plan','after-flush','after-attach'])test('restart/retry recovers '+point+' without duplicate history',async()=>{const f=await fixture();try{const v=await input(f);f.importer.fault=p=>{if(p===point)throw Error('SIMULATED_CRASH');};await assert.rejects(f.importer.perform(v),/SIMULATED_CRASH/);const next=new SessionImporter({ctx:f.services,home:f.dir,sources:new ImportSources(f.roots)}),r=await next.perform(v),h=await f.ctx.sessionPersistence.open(r.sessionId,'read');try{assert.equal((await h.read()).events.filter(e=>e.type==='user/message').length,2);}finally{await h.close();}assert.equal((await f.ctx.sessionPersistence.list()).length,1);}finally{await f.cleanup();}});
test('preview fingerprint blocks changed source; later source growth never silently replaces an imported session',async()=>{const f=await fixture();try{const v=await input(f);fs.appendFileSync(f.a,JSON.stringify({type:'event_msg',payload:{type:'progress'}})+'\n');await assert.rejects(f.importer.perform(v),/SOURCE_CHANGED/);const updated=await input(f),first=await f.importer.perform(updated);fs.appendFileSync(f.a,JSON.stringify(codexRecords()[1])+'\n');const newer=await input(f),again=await f.importer.perform(newer);assert.equal(again.sessionId,first.sessionId);assert(again.existing&&again.sourceChanged);assert.equal((await f.ctx.sessionPersistence.list()).length,1);}finally{await f.cleanup();}});
test('workspace validation precedes persistence and original cwd is not adopted',async()=>{const f=await fixture();try{const v=await input(f);await assert.rejects(f.importer.perform({...v,workspaceId:'missing'}),/WORKSPACE_NOT_FOUND/);assert.equal((await f.ctx.sessionPersistence.list()).length,0);const r=await f.importer.perform(v);assert.equal((await f.ctx.sessionPersistence.stat(r.sessionId)).header.cwd,f.dir);}finally{await f.cleanup();}});
test('tampered pending plan is retained and rejected without creating a session',async()=>{const f=await fixture();try{const v=await input(f);f.importer.fault=()=>{throw Error('STOP');};await assert.rejects(f.importer.perform(v),/STOP/);const root=path.join(f.dir,'naumi/session-import'),file=path.join(root,fs.readdirSync(root)[0],'plan.json'),plan=JSON.parse(fs.readFileSync(file));plan.events[0].data.title='tampered';fs.writeFileSync(file,JSON.stringify(plan));f.importer.fault=()=>{};await assert.rejects(f.importer.perform(v),/PLAN_INTEGRITY/);assert.equal((await f.ctx.sessionPersistence.list()).length,0);}finally{await f.cleanup();}});
test('native event plans preserve exact supported text and explicit source sequence mapping',async()=>{const f=await fixture();try{const row=await f.sources.resolve(f.rows.find(r=>r.provider==='codex').id),snapshot=await readImportSnapshot(row),plan=importSessionPlan(snapshot,'test-source-map',f.dir),native=Session.create(plan.sessionId,plan.events,plan.header);assert.equal(plan.mapping.length,4);assert(native.deriveMessages().some(m=>m.content.some(b=>b.type==='text'&&b.text==='整理活动方案，先保留来源')));assert.equal(plan.mapping[0].sourceId,'u1');assert.equal(plan.events[plan.mapping[0].seq].data.id,plan.mapping[0].messageId);}finally{await f.cleanup();}});
test('registered entry reuses native navigation; no parallel input, global interception or enterprise API',()=>{const dir='plugins/naumi-enterprise/',ui=fs.readFileSync(dir+'assets/session-import.js','utf8'),host=fs.readFileSync(dir+'host.js','utf8'),client=fs.readFileSync(dir+'client.js','utf8'),pkg=JSON.parse(fs.readFileSync(dir+'package.json'));assert(ui.includes('scope.uiWorkspace.openSession(result.sessionId)'));assert(ui.includes("name:'sidebar.footer.action'"));assert(!/contenteditable|session\/prompt|\.prototype\.|\/api\/management/.test(ui));assert(host.includes("assets.set('bot-overview.js'"));assert(client.includes("'naumi-bot-overview','naumi-session-import'"));assert(pkg.files.includes('bot-file-versions.js')&&pkg.files.includes('bot-deliverables.js')&&pkg.files.includes('session-import-source.js'));});
test('pending snapshot is previewable after source growth or removal and resumes its exact prior prefix',async()=>{const f=await fixture();try{const v=await input(f);f.importer.fault=p=>{if(p==='after-plan')throw Error('STOP');};await assert.rejects(f.importer.perform(v),/STOP/);fs.appendFileSync(f.a,JSON.stringify(codexRecords()[1])+'\n');let p=await f.importer.preview({sourceId:v.sourceId,workspaceId:'w1'});assert.equal(p.snapshotStatus,'pending');assert.equal(p.sourceStatus,'changed');assert.equal(p.fingerprint,v.fingerprint);fs.unlinkSync(f.a);p=await f.importer.preview({sourceId:v.sourceId,workspaceId:'w1'});assert.equal(p.sourceStatus,'unavailable');f.importer.fault=()=>{};const r=await f.importer.perform(v);assert.equal(r.messageCount,4);assert.equal((await f.ctx.sessionPersistence.list()).length,1);}finally{await f.cleanup();}});
test('existing imported snapshot stays distinguishable from externally updated source in preview',async()=>{const f=await fixture();try{const v=await input(f);await f.importer.perform(v);fs.appendFileSync(f.a,JSON.stringify(codexRecords()[1])+'\n');const p=await f.importer.preview({sourceId:v.sourceId,workspaceId:'w1'});assert.equal(p.snapshotStatus,'imported');assert.equal(p.sourceStatus,'changed');assert.equal(p.messageCount,4);assert.equal(p.fingerprint,v.fingerprint);}finally{await f.cleanup();}});
test('valid final JSON without newline is preserved rather than mistaken for a torn tail',async()=>{const f=await fixture();try{fs.writeFileSync(f.a,codexRecords().map(JSON.stringify).join('\n'));const p=await f.importer.preview({sourceId:f.rows.find(r=>r.provider==='codex').id});assert.equal(p.incompleteTailBytes,0);assert.equal(p.completeBytes,p.snapshotBytes);assert.equal(p.messageCount,4);}finally{await f.cleanup();}});
test('unknown response payload is visible in unsupported counts and requires acknowledgement',async()=>{const f=await fixture();try{fs.appendFileSync(f.a,JSON.stringify({type:'response_item',payload:{type:'future-message'}})+'\n');const v=await input(f),p=await f.importer.preview({sourceId:v.sourceId});assert.equal(p.stats.unsupported,1);await assert.rejects(f.importer.perform({...v,acknowledgePartial:false}),/ACKNOWLEDGEMENT_REQUIRED/);}finally{await f.cleanup();}});
test('same source can be imported into a separately selected workspace without borrowing original permissions',async()=>{const f=await fixture();try{const v=await input(f),a=await f.importer.perform(v),other=path.join(f.dir,'other');fs.mkdirSync(other);const old=f.services.workspaceRegistry.get;f.services.workspaceRegistry.get=id=>id==='w2'?{path:other,attachSession:async()=>{}}:old(id);const b=await f.importer.perform({...v,workspaceId:'w2'});assert.notEqual(a.sessionId,b.sessionId);assert.equal((await f.ctx.sessionPersistence.stat(b.sessionId)).header.cwd,other);}finally{await f.cleanup();}});
test('paging never changes source order or claims hidden records were rendered',async()=>{const f=await fixture();try{const sourceId=f.rows.find(r=>r.provider==='codex').id,a=await f.importer.preview({sourceId,limit:2}),b=await f.importer.preview({sourceId,offset:a.nextOffset,limit:2});assert.equal(a.messageCount,4);assert.equal(a.nextOffset,2);assert.equal(b.nextOffset,null);assert.deepEqual([...a.messages,...b.messages].map(m=>m.line),[2,6,7,8]);await assert.rejects(f.importer.preview({sourceId,offset:-1}),/INVALID_PAGE/);}finally{await f.cleanup();}});

test('owner HTTP route rejects guest, missing intent, foreign origin, oversized and malformed requests before source access',async()=>{const f=await fixture(),routes=new Map();let principal={kind:'owner'};const p=f.ctx.plugin({name:'import-route-services',apply(scope){scope.provide('workspaceRegistry',f.services.workspaceRegistry);scope.provide('connection',{admit:()=>({peer:{principal}})});scope.provide('webServer',{register:r=>{routes.set(r.path,r.handler);return()=>routes.delete(r.path);}});}}),h=f.ctx.plugin({name:'import-route',inject:['webServer','connection'],apply(scope){installSessionImport(scope,{home:f.dir,sources:f.sources});}});await h.await();const server=http.createServer((req,res)=>void routes.get('/naumi/session-import')(req,res));await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port,call=(body,headers={},method='POST')=>fetch(base+'/naumi/session-import',{method,headers:{'Content-Type':'application/json','x-naumi-import':'1',origin:base,...headers},...method==='POST'?{body:typeof body==='string'?body:JSON.stringify(body)}:{}});try{principal={kind:'guest'};assert.equal((await call({action:'discover'})).status,403);principal={kind:'owner'};assert.equal((await call({action:'discover'},{'x-naumi-import':''})).status,403);assert.equal((await call({action:'discover'},{origin:'https://wrong.invalid'})).status,403);assert.equal((await call({}, {},'GET')).status,405);assert.equal((await call('x'.repeat(9000))).status,413);assert.equal((await call('not-json')).status,400);assert.equal((await call({action:'discover',path:'C:/private'})).status,400);assert.equal((await call({action:'discover'})).status,200);assert.equal((await f.ctx.sessionPersistence.list()).length,0);}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await h.dispose();await p.dispose();await f.cleanup();}});
test('source discovery skips directory junctions and subagent logs',async()=>{const f=await fixture();try{const inside=path.join(f.dir,'codex/sessions'),external=path.join(f.dir,'external');fs.mkdirSync(external);fs.writeFileSync(path.join(external,'hidden.jsonl'),codexRecords().map(JSON.stringify).join('\n')+'\n');fs.symlinkSync(external,path.join(inside,'escape'),'junction');const sub=path.join(f.dir,'claude/projects/project/subagents');fs.mkdirSync(sub);fs.writeFileSync(path.join(sub,'agent.jsonl'),'{}\n');assert.equal((await f.importer.discover()).total,2);fs.unlinkSync(path.join(inside,'escape'));}finally{await f.cleanup();}});
test('bounded preview marks excerpts but native import keeps the entire supported text',async()=>{const f=await fixture();try{const records=codexRecords();records[1].payload.content[0].text='长文本'.repeat(10000);fs.writeFileSync(f.a,records.map(JSON.stringify).join('\n')+'\n');const sourceId=f.rows.find(r=>r.provider==='codex').id,p=await f.importer.preview({sourceId});assert(p.messages[0].blocks[0].previewTruncated);assert.equal(p.messages[0].blocks[0].text.length,16000);assert.equal(p.messages[0].blocks[0].sourceChars,30000);const r=await f.importer.perform({sourceId,fingerprint:p.fingerprint,workspaceId:'w1'}),h=await f.ctx.sessionPersistence.open(r.sessionId,'read');try{assert.equal((await h.read()).events.find(e=>e.type==='user/message'&&e.data.content[0].text.startsWith('长文本')).data.content[0].text.length,30000);}finally{await h.close();}}finally{await f.cleanup();}});

import {DatabaseSync} from 'node:sqlite';

function multiAgentFixture(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-import-multi-'));
 const projAlpha=path.join(dir,'projects','alpha-app');
 const projBeta=path.join(dir,'projects','beta-tools');
 fs.mkdirSync(projAlpha,{recursive:true});
 fs.mkdirSync(projBeta,{recursive:true});

 // 1. Codex with boilerplate AGENTS.md preamble + web_search_call + additional_tools
 const codexDir=path.join(dir,'codex','sessions','2026','12','16');
 fs.mkdirSync(codexDir,{recursive:true});
 const codexFile=path.join(codexDir,'rollout-alpha.jsonl');
 fs.writeFileSync(codexFile,[
  {type:'session_meta',timestamp:'2026-12-16T01:00:00Z',payload:{id:'codex-alpha-1',cwd:projAlpha}},
  {type:'response_item',payload:{type:'additional_tools',tools:[{name:'ignored'}]}},
  {type:'response_item',payload:{type:'message',id:'u0',role:'user',content:[{type:'input_text',text:'# AGENTS.md instructions for alpha-app\n\n<INSTRUCTIONS>rules</INSTRUCTIONS>'}]}},
  {type:'response_item',payload:{type:'message',id:'u1',role:'user',content:[{type:'input_text',text:'帮我把 alpha-app 迁移到 Naumi'}]}},
  {type:'response_item',payload:{type:'web_search_call',id:'ws1',action:{query:'naumi docs'}}},
  {type:'response_item',payload:{type:'message',id:'a1',role:'assistant',content:[{type:'output_text',text:'已完成 alpha-app 迁移方案。'}]}},
 ].map(JSON.stringify).join('\n')+'\n');

 // 2. OpenCode SQLite database (with top-level session + child subagent session that must be skipped)
 const ocDir=path.join(dir,'opencode');
 fs.mkdirSync(ocDir,{recursive:true});
 const ocDbPath=path.join(ocDir,'opencode.db');
 const db=new DatabaseSync(ocDbPath);
 db.exec(`
  CREATE TABLE session(id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT NOT NULL, title TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
  CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE TABLE part(id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
 `);
 const now=Date.now();
 db.prepare('INSERT INTO session VALUES(?,?,?,?,?,?,?)').run('oc-sess-1','p1',null,projBeta,'OpenCode 重构 beta-tools',now-5000,now-1000);
 db.prepare('INSERT INTO session VALUES(?,?,?,?,?,?,?)').run('oc-sub-1','p1','oc-sess-1',projBeta,'Subagent hidden',now-4000,now-2000);
 db.prepare('INSERT INTO message VALUES(?,?,?,?)').run('m1','oc-sess-1',now-4500,JSON.stringify({role:'user'}));
 db.prepare('INSERT INTO part VALUES(?,?,?,?,?)').run('p1','m1','oc-sess-1',now-4500,JSON.stringify({type:'text',text:'优化 beta-tools 打包脚本'}));
 db.prepare('INSERT INTO message VALUES(?,?,?,?)').run('m2','oc-sess-1',now-3500,JSON.stringify({role:'assistant'}));
 db.prepare('INSERT INTO part VALUES(?,?,?,?,?)').run('p2','m2','oc-sess-1',now-3400,JSON.stringify({type:'reasoning',text:'SECRET_OPENCODE_REASONING'}));
 db.prepare('INSERT INTO part VALUES(?,?,?,?,?)').run('p3','m2','oc-sess-1',now-3300,JSON.stringify({type:'tool',tool:'bash',callID:'call-oc-1',state:{status:'completed',input:{cmd:'npm run build'},output:'BUILD_OK'}}));
 db.prepare('INSERT INTO part VALUES(?,?,?,?,?)').run('p4','m2','oc-sess-1',now-3200,JSON.stringify({type:'text',text:'已优化并验证通过。'}));
 db.close();

 // 3. Antigravity brain transcript.jsonl
 const agDir=path.join(dir,'antigravity','conv-ag-123','.system_generated','logs');
 fs.mkdirSync(agDir,{recursive:true});
 fs.writeFileSync(path.join(agDir,'transcript.jsonl'),[
  {step_index:1,type:'USER_INPUT',created_at:'2026-12-16T02:00:00Z',cwd:projAlpha,content:'<USER_REQUEST>\n排查 Antigravity 会话导入\n</USER_REQUEST>\n<ADDITIONAL_METADATA>secret-meta</ADDITIONAL_METADATA>',media:[{mime_type:'image/png'}]},
  {step_index:2,type:'PLANNER_RESPONSE',created_at:'2026-12-16T02:00:05Z',thinking:'PRIVATE_AG_THOUGHT',tool_calls:[{name:'read_file',args:{Path:'foo.js'}}],content:'正在检查导入模块。'},
  {step_index:3,type:'GENERIC',created_at:'2026-12-16T02:00:06Z',status:'DONE',content:'file contents ok'},
  {step_index:4,type:'SYSTEM_MESSAGE',created_at:'2026-12-16T02:00:07Z',content:'internal notice'},
 ].map(JSON.stringify).join('\n')+'\n');

 // 4. Gemini CLI session-*.json
 const gemDir=path.join(dir,'gemini','proj-hash','chats');
 fs.mkdirSync(gemDir,{recursive:true});
 fs.writeFileSync(path.join(gemDir,'session-2026-12-16.json'),JSON.stringify({
  sessionId:'gem-sess-1',
  cwd:projBeta,
  startTime:'2026-12-16T03:00:00Z',
  messages:[
   {id:'g1',timestamp:'2026-12-16T03:00:01Z',type:'user',content:'帮我写 Gemini CLI 测试'},
   {id:'g2',timestamp:'2026-12-16T03:00:05Z',type:'gemini',thoughts:['PRIVATE_GEMINI_THOUGHT'],content:'好的，已生成测试。',toolCalls:[{id:'gt1',name:'write_file',args:{path:'a.test.js'},result:'written',status:'success'}]},
  ],
 }));

 // 5. Cline / Roo Code api_conversation_history.json
 const clineDir=path.join(dir,'cline','task-999');
 fs.mkdirSync(clineDir,{recursive:true});
 fs.writeFileSync(path.join(clineDir,'api_conversation_history.json'),JSON.stringify([
  {role:'user',content:[{type:'text',text:'<task>修复 Cline 表格导出</task>'}]},
  {role:'assistant',content:[{type:'thinking',thinking:'PRIVATE_CLINE_THINKING'},{type:'text',text:'已修复 CSV 编码。'}]},
 ]));

 const roots=[
  {provider:'codex',path:path.join(dir,'codex','sessions')},
  {provider:'opencode',path:ocDir},
  {provider:'antigravity',path:path.join(dir,'antigravity')},
  {provider:'gemini',path:path.join(dir,'gemini')},
  {provider:'cline',path:path.join(dir,'cline')},
 ];
 return{dir,projAlpha,projBeta,ocDbPath,roots};
}

test('multi-agent discovery and snapshot parsing support Codex smart titles, OpenCode SQLite, Antigravity, Gemini CLI and Cline',async()=>{
 const m=multiAgentFixture(),ctx=new Context();
 const sm=ctx.plugin(SessionStore),pm=ctx.plugin(persistence,{root:path.join(m.dir,'sessions')});
 await pm.await();
 const wsMap=new Map();
 let wsSeq=0;
 const registry={
  list:()=>[...wsMap.values()],
  get:id=>wsMap.get(id),
  async create(cwd,title){
   const real=fs.realpathSync(cwd);
   for(const w of wsMap.values())if(w.path.toLowerCase()===real.toLowerCase())return w;
   const id='ws-'+(++wsSeq);
   const w={id,workspaceId:id,path:real,title:title||path.basename(real),sessions:new Set(),async attachSession(sid){this.sessions.add(sid);}};
   wsMap.set(id,w);
   return w;
  },
 };
 const importer=new SessionImporter({ctx:{sessionPersistence:ctx.sessionPersistence,workspaceRegistry:registry},home:m.dir,sources:new ImportSources(m.roots)});
 try{
  const discovered=await importer.discover();
  assert.equal(discovered.total,5);
  assert.deepEqual(discovered.counts,{all:5,codex:1,claude:0,opencode:1,antigravity:1,gemini:1,cline:1});

  const codex=discovered.items.find(i=>i.provider==='codex');
  assert.equal(codex.title,'帮我把 alpha-app 迁移到 Naumi');
  assert.equal(codex.cwdExists,true);
  assert.equal(codex.cwdName,'alpha-app');
  const codexPrev=await importer.preview({sourceId:codex.id});
  assert.equal(codexPrev.stats.unsupported,0);
  assert(codexPrev.messages.some(msg=>msg.blocks.some(b=>b.kind==='tool-call'&&b.name==='web_search')));

  const oc=discovered.items.find(i=>i.provider==='opencode');
  assert.equal(oc.title,'OpenCode 重构 beta-tools');
  const ocPrev=await importer.preview({sourceId:oc.id});
  assert.equal(ocPrev.stats.reasoning,1);
  assert(!JSON.stringify(ocPrev).includes('SECRET_OPENCODE_REASONING'));
  assert(ocPrev.messages.some(msg=>msg.blocks.some(b=>b.kind==='tool-result'&&b.text==='BUILD_OK')));

  const ag=discovered.items.find(i=>i.provider==='antigravity');
  assert.equal(ag.title,'排查 Antigravity 会话导入');
  const agPrev=await importer.preview({sourceId:ag.id});
  assert.equal(agPrev.stats.reasoning,1);
  assert.equal(agPrev.stats.attachments,1);
  assert(!JSON.stringify(agPrev).includes('PRIVATE_AG_THOUGHT'));
  assert(!JSON.stringify(agPrev).includes('secret-meta'));

  const gem=discovered.items.find(i=>i.provider==='gemini');
  assert.equal(gem.title,'帮我写 Gemini CLI 测试');
  const gemPrev=await importer.preview({sourceId:gem.id});
  assert.equal(gemPrev.stats.reasoning,1);
  assert(!JSON.stringify(gemPrev).includes('PRIVATE_GEMINI_THOUGHT'));

  const cline=discovered.items.find(i=>i.provider==='cline');
  assert.equal(cline.title,'修复 Cline 表格导出');
  const clinePrev=await importer.preview({sourceId:cline.id});
  assert.equal(clinePrev.stats.reasoning,1);
  assert(!JSON.stringify(clinePrev).includes('PRIVATE_CLINE_THINKING'));

  // Provider filtering in discover
  const onlyOc=await importer.discover({provider:'opencode'});
  assert.equal(onlyOc.total,1);
  assert.equal(onlyOc.items[0].provider,'opencode');
 }finally{
  await pm.dispose();await sm.dispose();
  fs.rmSync(m.dir,{recursive:true,force:true});
 }
});

test('auto-create workspace from source cwd, batch-import, and link-workspaces create workspaces by original folder name without duplicates',async()=>{
 const m=multiAgentFixture(),ctx=new Context();
 const sm=ctx.plugin(SessionStore),pm=ctx.plugin(persistence,{root:path.join(m.dir,'sessions')});
 await pm.await();
 const wsMap=new Map();
 let wsSeq=0;
 const registry={
  list:()=>[...wsMap.values()],
  get:id=>wsMap.get(id),
  async create(cwd,title){
   const real=fs.realpathSync(cwd);
   for(const w of wsMap.values())if(w.path.toLowerCase()===real.toLowerCase())return w;
   const id='ws-'+(++wsSeq);
   const w={id,workspaceId:id,path:real,title:title||path.basename(real),sessions:new Set(),async attachSession(sid){this.sessions.add(sid);}};
   wsMap.set(id,w);
   return w;
  },
 };
 const fallbackDir=path.join(m.dir,'fallback');fs.mkdirSync(fallbackDir);
 const fallbackWs=await registry.create(fallbackDir,'默认工作区');
 const importer=new SessionImporter({ctx:{sessionPersistence:ctx.sessionPersistence,workspaceRegistry:registry},home:m.dir,sources:new ImportSources(m.roots)});
 try{
  const discovered=await importer.discover();
  const allIds=discovered.items.map(i=>i.id);

  // 1. linkWorkspaces registers alpha-app and beta-tools once each; cline (no cwd) is reported as skipped
  const linked=await importer.linkWorkspaces({sourceIds:allIds});
  assert.equal(linked.created,2);
  assert.equal(linked.existing,0);
  assert.equal(linked.unavailable,1);
  assert.deepEqual(linked.workspaces.map(w=>w.title).sort(),['alpha-app','beta-tools']);

  // Calling linkWorkspaces again reuses both workspaces without creating duplicates
  const linkedAgain=await importer.linkWorkspaces({sourceIds:allIds});
  assert.equal(linkedAgain.created,0);
  assert.equal(linkedAgain.existing,2);

  // 2. Discover now marks sessions with matchedWorkspaceId
  const afterLink=await importer.discover();
  assert(afterLink.items.find(i=>i.provider==='codex').matchedWorkspaceId);
  assert(afterLink.items.find(i=>i.provider==='opencode').matchedWorkspaceId);

  // 3. Batch import all 5 sessions (with fallback workspace for cline which has no cwd)
  const batch=await importer.batchImport({sourceIds:allIds,useSourceWorkspace:true,workspaceId:fallbackWs.id,acknowledgePartial:true});
  assert.equal(batch.total,5);
  assert.equal(batch.imported,5);
  assert.equal(batch.failed,0);
  assert.equal((await ctx.sessionPersistence.list()).length,5);

  // Re-running batch import is idempotent
  const batchAgain=await importer.batchImport({sourceIds:allIds,useSourceWorkspace:true,workspaceId:fallbackWs.id,acknowledgePartial:true});
  assert.equal(batchAgain.imported,0);
  assert.equal(batchAgain.existing,5);
  assert.equal((await ctx.sessionPersistence.list()).length,5);

  // 4. Single import with useSourceWorkspace and missing cwd rejects cleanly when no fallback given
  const cline=discovered.items.find(i=>i.provider==='cline');
  const clinePrev=await importer.preview({sourceId:cline.id});
  await assert.rejects(importer.perform({sourceId:cline.id,fingerprint:clinePrev.fingerprint,useSourceWorkspace:true}),/SOURCE_CWD_UNAVAILABLE/);
 }finally{
  await pm.dispose();await sm.dispose();
  fs.rmSync(m.dir,{recursive:true,force:true});
 }
});

test('valid Gemini and Cline files larger than metadata prefix remain selectable',async t=>{
 const m=multiAgentFixture();t.after(()=>fs.rmSync(m.dir,{recursive:true,force:true}));
 const sources=new ImportSources(m.roots);
 const rows=(await sources.scan()).items.filter(r=>['gemini','cline'].includes(r.provider));
 for(const row of rows){
  const data=JSON.parse(fs.readFileSync(row.file));
  (data.messages??data).push({role:'user',type:'user',content:'x'.repeat(2**21)});
  fs.writeFileSync(row.file,JSON.stringify(data));
 }
 const list=await new SessionImporter({ctx:{},home:m.dir,sources}).discover();
 for(const row of rows){
  const info=list.items.find(v=>v.id===row.id);
  assert(!info.unreadable);assert.equal((await readImportSnapshot(row)).messages.length,3);
 }
});
test('OpenCode applies source budget before loading messages',async t=>{
 const m=multiAgentFixture();t.after(()=>fs.rmSync(m.dir,{recursive:true,force:true}));
 const row=(await new ImportSources(m.roots).scan()).items.find(r=>r.provider==='opencode');
 await assert.rejects(readImportSnapshot(row,{maxBytes:10}),/IMPORT_SOURCE_TOO_LARGE/);
});
for(const mode of ['rejected partial','creation failure'])test('auto workspace: '+mode+' has no unintended writes',async t=>{
 const m=multiAgentFixture();t.after(()=>fs.rmSync(m.dir,{recursive:true,force:true}));
 const fallback={id:'f',path:m.dir};let attempts=0,statCalls=0;
 const registry={get:()=>fallback,list:()=>[fallback],create:async()=>{attempts++;throw Error('write failed')}};
 const importer=new SessionImporter({home:m.dir,ctx:{workspaceRegistry:registry,sessionPersistence:{stat(){statCalls++;throw Error('unexpected persistence')}}},sources:new ImportSources(m.roots)});
 const row=(await importer.discover({provider:'antigravity'})).items[0];
 const result=await importer.batchImport({sourceIds:[row.id],useSourceWorkspace:true,workspaceId:'f',acknowledgePartial:mode==='creation failure'});
 assert.equal(attempts,mode==='creation failure'?1:0);assert.equal(statCalls,0);
 assert.equal(result.failed,1);
 if(!attempts)assert.equal(result.results[0].error,'IMPORT_ACKNOWLEDGEMENT_REQUIRED');
});

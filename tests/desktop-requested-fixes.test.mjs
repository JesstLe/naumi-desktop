import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createRequire} from 'node:module';
import {Session} from '@deepseek-ai/dsh-session';
import {LlmError,createUserMessage} from '@deepseek-ai/dsh-llm';
import {managedSummary} from '../plugins/naumi-enterprise/managed-compaction.js';
import {BundledModels} from '../plugins/naumi-enterprise/bundled-models.js';
import {createAccountAdapter} from '../plugins/naumi-enterprise/account-models.js';
import {modelSwitchFailureMessage} from '../plugins/naumi-enterprise/agent-presentation.js';
const require=createRequire(import.meta.url),{BrowserExtensions}=require('../desktop/app/browser-extensions.cjs'),pack=require('../desktop/app/browser-extension-package.cjs');
const partition='persist:naumi-browser-'+'a'.repeat(32);
function pluginFixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-autoload-')),loaded=[];
 const p={...pack.inspectPackage({files:new Map([['manifest.json',Buffer.from(JSON.stringify({manifest_version:3,name:'店透视',version:'5.0.6',permissions:['storage'],background:{service_worker:'worker.js'}}))],['worker.js',Buffer.from('// synthetic fixture')]])}),builtin:'diantoushi',origin:'https://www.diantoushi.com/help.html'};
 const manager=new BrowserExtensions({root,builtinRoot:path.join(root,'shipped'),protectPath:()=>{},sessionFor:()=>({extensions:{loadExtension:async f=>{loaded.push(f);return{id:'fixture-extension'};},removeExtension:()=>{}}}),request:()=>{throw Error('NO_NETWORK_DURING_AUTOLOAD');}});
 // Only package IO is stubbed here; signed official bytes are tested in the EXE gate.
 manager.builtinPackage=()=>p;
 return {root,manager,p,loaded,async close(){await manager.close();fs.rmSync(root,{recursive:true,force:true});}};
}
test('fresh browser prepares and loads the bundled default without an install click or network',async()=>{const f=pluginFixture();try{await f.manager.prepare(partition);assert.equal(f.manager.snapshot().installed.length,1);assert.equal(f.manager.snapshot().installed[0].loaded,1);assert.equal(f.loaded.length,1);await f.manager.prepare(partition);assert.equal(f.loaded.length,1);}finally{await f.close();}});
test('concurrent browser opens install once and explicit disable/remove survive another startup',async()=>{const f=pluginFixture();try{await Promise.all([f.manager.prepare(partition),f.manager.prepare(partition)]);assert.equal(f.manager.read().revision,1);await f.manager.change(f.p.digest,'disable',1);f.manager.defaultsFlight=null;await f.manager.prepare(partition);assert.equal(f.manager.snapshot().installed[0].enabled,false);await f.manager.change(f.p.digest,'remove',2);f.manager.defaultsFlight=null;await f.manager.prepare(partition);assert.equal(f.manager.read().entries.length,0);assert.deepEqual(f.manager.read().suppressedBuiltins,['diantoushi']);await f.manager.install(f.p,3);assert.equal(f.manager.read().entries[0].enabled,true);assert.deepEqual(f.manager.read().suppressedBuiltins,[]);}finally{await f.close();}});
test('bundled package failure leaves the browser usable, reports failure and never falls through to a network download',async()=>{const f=pluginFixture();try{f.manager.builtinPackage=()=>{throw Error('BROWSER_PLUGIN_PACKAGE_CHANGED');};await f.manager.prepare(partition);assert.equal(f.manager.read().entries.length,0);assert.equal(f.manager.snapshot().catalog[0].error,'BROWSER_PLUGIN_PACKAGE_CHANGED');assert.equal(f.loaded.length,0);}finally{await f.close();}});
test('automatic defaults are account-local and a closed owner cannot commit',async()=>{const a=pluginFixture(),b=pluginFixture();try{await a.manager.prepare(partition);assert.equal(b.manager.read().entries.length,0);await b.manager.close();await assert.rejects(b.manager.prepare(partition),/ACCOUNT_CHANGED/);assert.equal(b.manager.read().entries.length,0);}finally{await a.close();await b.close();}});
test('signed official CRX loading rejects changed bytes and symlink sources',()=>{const f=pluginFixture();try{delete f.manager.builtinPackage;fs.mkdirSync(f.manager.builtinRoot);fs.writeFileSync(path.join(f.manager.builtinRoot,'diantoushi.crx'),'damaged');assert.throws(()=>f.manager.builtinPackage('diantoushi'),/PACKAGE_CHANGED/);assert.throws(()=>f.manager.builtinPackage('arbitrary'),/NOT_FOUND/);const link=path.join(f.root,'linked');fs.symlinkSync(f.manager.builtinRoot,link,'junction');f.manager.builtinRoot=link;assert.throws(()=>f.manager.builtinPackage('diantoushi'),/PATH_INVALID/);}finally{fs.rmSync(f.root,{recursive:true,force:true});}});
test('summary failure messages retain the cause category instead of claiming every error is authorization',()=>{for(const c of ['SERVER','NETWORK','TIMEOUT','MAX_TOKENS','CONTEXT_WINDOW_EXCEEDED','EMPTY_RESPONSE']){const e=new LlmError('internal detail','MODEL_SWITCH_COMPACTION_FAILED',{cause:new LlmError('secret upstream url',c)}),message=modelSwitchFailureMessage(e);assert(!message.includes('授权'));assert(!message.includes('secret'));assert(message.includes('历史已保留'));}assert(modelSwitchFailureMessage(new LlmError('x','MODEL_SWITCH_COMPACTION_FAILED',{cause:new LlmError('x','ACCOUNT_MODEL_ROUTE_DENIED')})).includes('权限异常'));});

test('model-switch summary uses the newly selected model even when the old catalog entry remains allowed',async()=>{
 const old={provider:'old',model:'old-model'},selected={provider:'new',model:'new-model'},session=Session.create('switch-fixture');session.append('request/header',{header:{config:old},reason:'initial'});const before=session.snapshotEvents(),seen=[];
 const client={mode:'bundled',refresh:async()=>{},allowed:r=>['old','new'].includes(r?.provider),value:{routes:[old,selected].map(r=>({provider:r.provider,model:{id:r.model,maxTokens:4096}}))}};
 const agent={session,options:old,model:{current:()=>selected},ctx:{get:()=>client,llm:{async *stream(r){seen.push(r);if(r.provider==='old')throw new LlmError('old provider unavailable','SERVER');yield{type:'text-delta',index:0,text:'LATEST_TASK complete step2; continue step3'};yield{type:'finish',reason:{kind:'stop'}};}}}};
 const result=await managedSummary({config:{maxTokens:2048,modelPolicies:[]}}, {messages:[createUserMessage({source:{kind:'user'},content:[{type:'text',text:'LATEST_TASK step2 complete'}]})]},agent,new AbortController().signal);
 assert.equal(result.provider,'new');assert.equal(seen.length,1);assert.equal(seen[0].purpose,'compaction');assert.deepEqual(session.snapshotEvents(),before);
});

test('bundled native adapter ignores retired built-in proxy configuration and uses the direct transport',async()=>{
 let seen=0;const server=http.createServer(async(req,res)=>{for await(const _ of req){}seen++;res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: '+JSON.stringify({id:'fixture',choices:[{index:0,delta:{content:'DIRECT_OK'},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({id:'fixture',choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{const client=new BundledModels({revision:'fixture',providers:{route:{api:'openai-completions',baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKeyEnv:'FIXTURE',models:[{id:'choice',contextWindow:128000,maxTokens:16384,input:['text']}]}},wireModels:{route:'wire'},refs:{FIXTURE:'synthetic'}});client.modelProxy={fetchFor(){throw Error('RETIRED_PROXY_CALLED');}};const adapter=createAccountAdapter({get:()=>undefined},client),chunks=[];for await(const c of adapter.stream({provider:'route',model:'choice',messages:[createUserMessage({source:{kind:'user'},content:[{type:'text',text:'synthetic direct'}]})]}))chunks.push(c);assert.equal(seen,1);assert(chunks.some(c=>c.type==='text-delta'&&c.text==='DIRECT_OK'));}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});

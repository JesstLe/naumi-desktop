'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {MiddlePlatformSession}=require('../app/middle-platform.cjs');
const {startBridge}=require('../app/tools.cjs');
const pat='naumi-pat-release-synthetic-only-123456789';
const vault={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'dpapi',encryptString:s=>Buffer.from(s).reverse(),decryptString:b=>Buffer.from(b).reverse().toString()};
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'naumi-mp-release-'));
const response=v=>new Response(JSON.stringify(v),{headers:{'content-type':'application/json'}});
test('PAT binding fails closed before network or disk when encryption is unavailable',async()=>{
 const home=temp();let calls=0;try{const m=new MiddlePlatformSession({home,fetcher:async()=>{calls++;return response({data:[]});}});await assert.rejects(m.connect({origin:'https://fixture.example',patToken:pat,autoSync:false}),/MIDDLE_PLATFORM_VAULT_UNAVAILABLE/);assert.equal(calls,0);assert(!fs.existsSync(m.configPath));}finally{fs.rmSync(home,{recursive:true,force:true});}
});
test('legacy plaintext PAT records are rejected instead of silently loaded',()=>{
 const home=temp();try{const m=new MiddlePlatformSession({home,safeStorage:vault});fs.writeFileSync(m.configPath,JSON.stringify({version:1,origin:'https://fixture.example',pat:{encrypted:false,value:pat}}));assert.equal(m.state().connected,false);assert.equal(m.state().lastError,'MIDDLE_PLATFORM_VAULT_UNAVAILABLE');}finally{fs.rmSync(home,{recursive:true,force:true});}
});
test('oversized response is cancelled while streaming without reading the full body',async()=>{
 const home=temp();let chunks=0,cancelled=false;try{const m=new MiddlePlatformSession({home,safeStorage:vault,fetcher:async()=>new Response(new ReadableStream({pull(c){chunks++;c.enqueue(new Uint8Array(1024*1024));if(chunks===20)c.close();},cancel(){cancelled=true;}}))});await assert.rejects(m._request('/api/open/v1/models',{originOverride:'https://fixture.example',patOverride:pat}),/MIDDLE_PLATFORM_RESPONSE_TOO_LARGE/);assert(chunks<20);assert(cancelled);assert.equal(m.running,0);}finally{fs.rmSync(home,{recursive:true,force:true});}
});
test('upstream error text never becomes a local error or exposes the PAT',async()=>{
 const home=temp();try{const m=new MiddlePlatformSession({home,safeStorage:vault,fetcher:async()=>new Response(JSON.stringify({msg:'echo '+pat}),{status:502})});await assert.rejects(m._request('/api/open/tools/invoke',{originOverride:'https://fixture.example',patOverride:pat}),e=>e.message==='MIDDLE_PLATFORM_HTTP_502'&&!e.message.includes(pat));}finally{fs.rmSync(home,{recursive:true,force:true});}
});
test('agent loopback can read state but cannot replace or remove the account binding',async()=>{
 const home=temp();let bridge;try{const m=new MiddlePlatformSession({home,safeStorage:vault});bridge=await startBridge({home,guests:{entries:()=>[],selected:()=>null},window:null,middlePlatform:m});const d=JSON.parse(fs.readFileSync(path.join(home,'naumi-desktop-bridge.json')));for(const action of ['connect','disconnect']){const r=await fetch(`http://127.0.0.1:${d.port}/middle-platform/request`,{method:'POST',headers:{authorization:'Bearer '+d.token,'content-type':'application/json'},body:JSON.stringify({action})});assert.equal(r.status,403);assert.equal((await r.json()).error,'MIDDLE_PLATFORM_BINDING_REQUIRES_DESKTOP');}const r=await fetch(`http://127.0.0.1:${d.port}/middle-platform/request`,{method:'POST',headers:{authorization:'Bearer '+d.token,'content-type':'application/json'},body:JSON.stringify({action:'state'})});assert.equal(r.status,200);}finally{await bridge?.close();fs.rmSync(home,{recursive:true,force:true});}
});
test('a saved draft is published only after its two assets have uploaded',async()=>{
 const {releaseCommands}=await import('../../scripts/publish-desktop-update.mjs');const commands=releaseCommands({existing:true,existingDraft:true,tag:'v0.4.29',notesFile:'notes',installer:'installer',manifest:'manifest'});assert.equal(commands.length,3);assert.equal(commands[1][1],'upload');assert.deepEqual(commands[2].slice(-2),['--draft=false','--latest']);
});

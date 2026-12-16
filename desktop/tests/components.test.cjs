'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {resolveRoutes}=require('../app/update-routes.cjs');
const {partition,newer,readIndex,sha}=require('../app/component-format.cjs');
const {createSlots}=require('../app/component-slots.cjs');
const {mountPath}=require('../app/component-stage.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
test('routes race real bytes only for identical newer releases',async()=>{
 const list=['https://slow','https://fast'],calls=[];
 let mirror='0.4.40';
 const fetcher=async(url,opts)=>{
  const v=url.startsWith(list[0])?mirror:'0.4.40';
  if(url.endsWith('latest.yml'))return new Response('version: '+v+'\npath: Naumi-Setup-'+v+'-x64.exe\nsha512: same\n');
  assert.equal(opts.headers.Range,'bytes=0-131071');calls.push(url);
  if(url.startsWith(list[0]))await new Promise(r=>setTimeout(r,60));
  return new Response(Buffer.alloc(131072),{status:206});
 };
 const run=current=>resolveRoutes({list,fetcher,current,timeout:500});
 assert.equal((await run('0.4.39'))[0].index,1);assert.equal(calls.length,2);
 await run('0.4.40');mirror='0.4.38';
 assert.equal((await run('0.4.39'))[0].index,1);assert.equal(calls.length,2);
});
test('component boundaries and Windows path collisions',()=>{
 const row=path=>({path,size:1,sha256:sha('x')});
 for(const s of ['../evil','node_modules/./file','node_modules/a\\b','defaults/aux.txt','defaults/a:stream','defaults/../../other'])
  assert.throws(()=>partition([row(s)]));
 assert.throws(()=>partition([row('defaults/A'),row('defaults/a')]));
 assert.equal(mountPath('node_modules/@deepseek-ai/dsh/lib/bin.js'),'node_modules/@deepseek-ai/dsh');
 assert.equal(mountPath('node_modules/@naumi/dsh-enterprise/host.js'),null);
 assert.equal(newer('0.4.10','0.4.9'),true);assert.equal(newer('0.4.10','0.4.10'),false);
});
test('signature binds exact target version, shell, installer and components',()=>{
 const {publicKey:key,privateKey}=crypto.generateKeyPairSync('ed25519');
 const part={bytes:10,sha256:sha('p'),content:sha('x')};
 const payload={protocol:1,product:'naumi-win-x64-middle-platform',version:'0.4.40',electron:'44',installerSHA512:'digest',parts:{client:part,inventory:part}};
 const signature=crypto.sign(null,Buffer.from(JSON.stringify(payload)),privateKey).toString('base64');
 const read=opts=>readIndex(JSON.stringify({signature,payload}),{...payload,key,...opts});
 assert.equal(read().version,'0.4.40');
 for(const opts of [{electron:'45'},{version:'0.4.41'},{installerSHA512:'changed'}])assert.throws(()=>read(opts),/INCOMPATIBLE/);
 part.bytes++;assert.throws(()=>read(),/SIGNATURE/);
});
test('damaged and interrupted candidates fall back without altering base',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-slots-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const installed=path.join(dir,'installed'),config={cache:dir,installed,baseVersion:'0.4.39',electron:'44'};
 for(const attempted of [false,true]){
  fs.writeFileSync(path.join(dir,'current.json'),JSON.stringify({baseVersion:'0.4.39',current:null,pending:{id:'../../bad',version:'0.4.40'},attempted}));
  const slots=createSlots(config);assert.equal(slots.start(),installed);assert.equal(slots.failed,'0.4.40');
  assert.equal(createSlots(config).start(),installed);
 }
});

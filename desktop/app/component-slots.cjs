'use strict';
const path=require('node:path');
const fs=process.versions.electron?require('original-fs'):require('node:fs');
const {atomic}=require('./profile.cjs');
const {plain,assertStartupAllowed}=require('./installer-state.cjs');
const {newer,readIndex,indexName,sha}=require('./component-format.cjs');
const idOK=id=>typeof id==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
function createSlots({cache,installed,baseVersion,electron}){
 const stateFile=path.join(cache,'current.json'),preparedFile=path.join(cache,'prepared.json');
 const log=(phase,fields={})=>{
  try{
   fs.mkdirSync(cache,{recursive:true});
   const file=path.join(cache,'timing.jsonl');
   if(fs.existsSync(file)&&fs.statSync(file).size>512*1024)fs.renameSync(file,file+'.previous');
   fs.appendFileSync(file,JSON.stringify({at:Date.now(),phase,...fields})+'\n');
  }catch{}
 };
 let state={baseVersion,current:null},trial=false;
 function select(slot){
  if(!slot)return installed;
  if(!idOK(slot.id)||!newer(slot.version,baseVersion))throw Error('COMPONENT_SLOT');
  const dir=path.join(cache,slot.id),file=rel=>fs.readFileSync(path.join(dir,rel));
  if(fs.lstatSync(dir).isSymbolicLink())throw Error('COMPONENT_SLOT_REDIRECT');
  const meta=readIndex(file(indexName),{version:slot.version,electron,installerSHA512:slot.installerSHA512});
  if(sha(file('app.asar'))!==meta.parts.client.content||file('backend/runtime-manifest.json').toString()!==meta.manifest||
     sha(file('backend/runtime-files.json'))!==meta.parts.inventory.content)throw Error('COMPONENT_SLOT_DAMAGED');
  return dir;
 }
 function rollback(reason){
  const failed=state.pending??state.current;
  state={baseVersion,current:state.pending?state.current:state.previous??null,failed:failed?.version};
  atomic(stateFile,state);trial=false;log('rollback',{reason,version:failed?.version});
 }
 function start(){
  const saved=plain(stateFile);
  if(!saved||saved.baseVersion!==baseVersion)return installed;
  state=saved;
  if(state.pending){
   if(state.attempted)rollback('interrupted');
   else{
    try{
     const dir=select(state.pending);
     state={...state,attempted:true};atomic(stateFile,state);trial=true;return dir;
    }catch{rollback('verification');}
   }
  }
  try{return select(state.current);}
  catch{rollback('damaged');return select(state.current);}
 }
 function prepared(version,installerSHA512){
  try{
   const slot=plain(preparedFile);
   if(slot?.version===version&&slot.installerSHA512===installerSHA512&&slot.baseVersion===baseVersion){
    select(slot);return slot;
   }
  }catch{log('prepared-invalid');}
  return null;
 }
 function remember(slot){
  atomic(preparedFile,{...slot,baseVersion});
 }
 function activate(slot){
  if(trial||state.pending||!newer(slot.version,state.current?.version??baseVersion))throw Error('COMPONENT_ORDER');
  select(slot);
  assertStartupAllowed(path.dirname(installed));
  const next={...state,pending:slot,attempted:false,started:Date.now()};
  atomic(stateFile,next);state=next;log('activate',{version:slot.version});
 }
 function confirm(){
  if(!trial)return;
  const {started,pending,current}=state;
  const next={baseVersion,current:pending,previous:current};
  atomic(stateFile,next);state=next;trial=false;
  log('ready',{version:pending.version,restartMs:Date.now()-started});
  // Only complete, signed slots created by this installation are disposable.
  void fs.promises.readdir(cache).then(async names=>{
   for(const name of names){
    if(!idOK(name)||[pending.id,current?.id].includes(name))continue;
    const dir=path.join(cache,name);
    if(!fs.lstatSync(dir).isSymbolicLink()&&fs.existsSync(path.join(dir,indexName)))
     await fs.promises.rm(dir,{recursive:true,force:true});
   }
  }).catch(()=>{});
 }
 return {start,activate,confirm,log,cache,installed,electron,prepared,remember,
  get active(){return state.current&&idOK(state.current.id)?path.join(cache,state.current.id):installed;},
  get failed(){return state.failed;},get trial(){return trial;},
  get version(){return (trial?state.pending:state.current)?.version??baseVersion;},
  reject(){if(!trial)return false;rollback('startup');return true;},
  cancel(){if(state.pending)rollback('launch');}};
}
module.exports={createSlots};

'use strict';
// This process owns only its child and its fresh, marked temporary directory.
// IPC EOF also cleans up after an abrupt backend exit; no service/TUN is installed.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),os=require('node:os');
const {spawn,execFileSync}=require('node:child_process'),{createHash}=require('node:crypto');
const {CORE,coreConfig}=require('./model-proxy-policy.cjs');
let child,dir,stopping=false,configured=false;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function stop(){if(stopping)return;stopping=true;if(child&&child.exitCode===null&&child.signalCode===null){await new Promise(resolve=>{child.once('close',resolve);child.kill();});}if(dir&&fs.existsSync(path.join(dir,'.naumi-owned'))&&!fs.lstatSync(dir).isSymbolicLink())fs.rmSync(dir,{recursive:true,force:true});if(process.connected)process.disconnect();}
process.once('disconnect',()=>stop().finally(()=>process.exit(0)));
process.on('message',async message=>{
 if(message?.action==='stop'){await stop();process.exit(0);return;}
 if(message?.action!=='start'||configured)return;configured=true;
 try{
  const {core,home,config,password,test,interfaceName}=message;
  if(process.platform!=='win32'||process.arch!=='x64'||!path.isAbsolute(core)||fs.lstatSync(core).isSymbolicLink()||createHash('sha256').update(fs.readFileSync(core)).digest('hex')!==CORE.sha256)throw Error('MODEL_PROXY_CORE_INVALID');
  if(!fs.statSync(home).isDirectory()||fs.lstatSync(home).isSymbolicLink())throw Error('MODEL_PROXY_HOME_INVALID');
  dir=fs.mkdtempSync(path.join(home,'.model-proxy-'));
  const sid=execFileSync('whoami.exe',['/user','/fo','csv','/nh'],{windowsHide:true,encoding:'utf8'}).match(/S-1-5-[\d-]+/)?.[0];if(!sid)throw Error('MODEL_PROXY_ACL');
  execFileSync('icacls.exe',[dir,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F'],{windowsHide:true,stdio:'ignore'});
  fs.writeFileSync(path.join(dir,'.naumi-owned'),'model-proxy-v1',{flag:'wx'});
  const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
  if(stopping)return;
  const conf=coreConfig(config,{port,password,test,interfaceName});fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify(conf),{flag:'wx',mode:0o600});
  const env={...process.env};for(const k of Object.keys(env))if(/^(?:NAUMI_|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|NODE_OPTIONS$|ELECTRON_RUN_AS_NODE$)/i.test(k))delete env[k];
  child=spawn(core,['-d',dir,'-f',path.join(dir,'config.json')],{cwd:dir,env,windowsHide:true,stdio:'ignore',detached:false});
  let startError;child.once('error',()=>startError=true);child.once('close',()=>{if(!stopping){process.send?.({type:'failed',code:'MODEL_PROXY_CORE_EXITED'});stop().finally(()=>process.exit(1));}});
  for(let i=0;i<100;i++){
   if(stopping||startError||child.exitCode!==null)throw Error('MODEL_PROXY_START_FAILED');
   const ready=await new Promise(resolve=>{const s=net.connect({host:'127.0.0.1',port});s.setTimeout(100);s.once('connect',()=>{s.destroy();resolve(true);});s.once('error',()=>resolve(false));s.once('timeout',()=>{s.destroy();resolve(false);});});
   if(ready){process.send?.({type:'ready',port,pid:child.pid});return;}await delay(100);
  }
  throw Error('MODEL_PROXY_START_TIMEOUT');
 }catch(e){process.send?.({type:'failed',code:/^MODEL_PROXY_[A-Z_]+$/.test(e.message)?e.message:'MODEL_PROXY_START_FAILED'});await stop();process.exit(1);}
});

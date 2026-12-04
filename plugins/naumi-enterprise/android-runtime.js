import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {execFile,spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {AndroidComponents,atomic,exclusive,noLinks,fileHash} from './android-components.js';

const delay=ms=>new Promise(r=>setTimeout(r,ms)),shellQuote=s=>"'"+String(s).replaceAll("'","'\\''")+"'";
const packageName=s=>typeof s==='string'&&/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(s);
export const androidHome=()=>path.join(process.env.DSH_HOME??path.join(os.homedir(),'.dsh'),'naumi','android');
export const ANDROID_ACTIONS=['status','devices','acquire','release','start','stop','snapshot','apps','launch','tap','swipe','key','text','rotate','install','push','pull','operation'];
export async function executeFile(command,args,{signal,timeout=20000,maxBuffer=12*1024*1024,encoding='utf8',env}={}){return new Promise((resolve,reject)=>execFile(command,args,{windowsHide:true,signal,timeout,maxBuffer,encoding,env},(e,stdout,stderr)=>{if(e)return reject(Object.assign(Error(signal?.aborted?'ANDROID_RESULT_UNKNOWN':'ANDROID_COMMAND_FAILED'),{exitCode:e.code,resultUnknown:!!e.killed||signal?.aborted,stderr:String(stderr).slice(-1500)}));resolve(stdout);}));}
export function parseDevices(text){return text.split(/\r?\n/).slice(1).flatMap(line=>{const m=/^(\S+)\s+(device|offline|unauthorized)\b(.*)$/.exec(line);return m?[{serial:m[1],state:m[2],model:/\bmodel:(\S+)/.exec(m[3])?.[1]??null}]:[];});}
export function pngSize(b){if(b.length<24||!b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('ANDROID_SCREENSHOT_INVALID');const width=b.readUInt32BE(16),height=b.readUInt32BE(20);if(width<1||height<1||width>8192||height>8192)throw Error('ANDROID_SCREENSHOT_INVALID');return{width,height};}
export function validateDevicePath(value){if(typeof value!=='string'||!/^\/sdcard\/Download\/Naumi\/[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/.test(value)||value.includes('..'))throw Error('ANDROID_DEVICE_PATH_DENIED');return value;}
export class AndroidRuntime{
 constructor({home=androidHome(),components=new AndroidComponents(),run=executeFile,spawnProcess=spawn,workingDirectory,clock=Date.now}={}){
  Object.assign(this,{home,components,run,spawnProcess,workingDirectory,clock});this.serial=Promise.resolve();this.frames=new Map();this.children=new Set();this.checks=new Map();const namespace=createHash('sha256').update(path.resolve(home).toLowerCase()).digest('hex');this.adbPort=16000+parseInt(namespace.slice(0,4),16)%20000;this.avdName='Naumi_'+namespace.slice(0,12);this.namespace=namespace;
 }
 config(){try{const v=JSON.parse(fs.readFileSync(noLinks(path.join(this.home,'config.json'),this.home)));if(v.version!==1||!Number.isInteger(v.revision)||v.revision<0||v.device!==null&&typeof v.device!=='string')throw Error();return v;}catch(e){if(e.code==='ENOENT')return{version:1,revision:0,device:null};throw Error('ANDROID_CONFIG_INVALID');}}
 env(){return{SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,PATH:process.env.PATH,ANDROID_ADB_SERVER_PORT:String(this.adbPort),ADB_SERVER_SOCKET:'tcp:127.0.0.1:'+this.adbPort,ANDROID_USER_HOME:path.join(this.home,'sdk-user'),ANDROID_EMULATOR_HOME:path.join(this.home,'emulator'),ANDROID_AVD_HOME:path.join(this.home,'avd'),ANDROID_SDK_ROOT:path.join(this.components.root,'sdk'),ANDROID_HOME:path.join(this.components.root,'sdk')};}
 async claimAdb(){if(this.adbClaimed)return;const release=exclusive(this.components.root,'adb-claims.lock');try{const file=noLinks(path.join(this.components.root,'ADB_OWNERS.json'),this.components.root);let owners={};if(fs.existsSync(file)){try{owners=JSON.parse(fs.readFileSync(file));if(!owners||typeof owners!=='object'||Array.isArray(owners))throw Error();}catch{throw Error('ANDROID_ADB_CLAIM_INVALID');}}for(let i=0;i<20000;i++){const key=String(this.adbPort);if(owners[key]===this.namespace){this.adbClaimed=true;return;}if(!owners[key]&&await available(this.adbPort)){owners[key]=this.namespace;atomic(file,owners);this.adbClaimed=true;return;}this.adbPort=16000+(this.adbPort-16000+1)%20000;}throw Error('ANDROID_ADB_PORT_BUSY');}finally{release();}}
 async adb(args,options={}){await this.claimAdb();const paths=await this.components.verify();fs.mkdirSync(path.join(this.home,'sdk-user'),{recursive:true});return this.run(paths.adb,['-P',String(this.adbPort),...args],{...options,env:this.env()});}
 async devices(){if(!this.components.installed())return[];return parseDevices(await this.adb(['devices','-l']));}
 async status(){const config=this.config(),components=this.components.status();let devices=[],deviceError=null;try{devices=await this.devices();}catch(e){deviceError=/^ANDROID_[A-Z_]+$/.test(e.message)?e.message:'ANDROID_DEVICE_QUERY_FAILED';}
  let managed=null;try{const v=JSON.parse(fs.readFileSync(noLinks(path.join(this.home,'managed.json'),this.home)));let state=devices.find(d=>d.serial===v.serial)?.state??'stopped';if(state==='device'){const name=await this.adb(['-s',v.serial,'emu','avd','name'],{timeout:3000});if(name.split(/\r?\n/)[0].trim()!==(v.avdName??this.avdName))state='identity_mismatch';}else if(state==='stopped'){try{process.kill(v.pid,0);state='starting';}catch{}}managed={serial:v.serial,pid:v.pid,state};}catch{}
  let lease=null;try{const v=this.lease();lease=v?{sessionId:v.sessionId,device:v.device,expiresAt:v.expiresAt}:null;}catch{}
  return{components,revision:config.revision,selectedDevice:config.device,devices,managed,lease,deviceError,starting:!!this.starting,persistentData:true,adbServerPort:this.adbPort};
 }
 lease(){try{const v=JSON.parse(fs.readFileSync(noLinks(path.join(this.home,'lease.json'),this.home)));return v.expiresAt>this.clock()?v:null;}catch(e){if(e.code==='ENOENT')return null;throw Error('ANDROID_LEASE_INVALID');}}
 async acquire(sessionId,device){if(typeof sessionId!=='string'||!sessionId||sessionId.length>200)throw Error('ANDROID_SESSION_REQUIRED');const release=exclusive(this.home,'lease.lock');try{const old=this.lease();if(old&&old.sessionId!==sessionId)throw Error('ANDROID_DEVICE_BUSY');const devices=await this.devices(),chosen=device??this.config().device;if(!devices.some(d=>d.serial===chosen&&d.state==='device'))throw Error('ANDROID_DEVICE_REQUIRED');if(old&&old.device!==chosen)throw Error('ANDROID_RELEASE_REQUIRED');const value={sessionId,device:chosen,expiresAt:this.clock()+600000};atomic(path.join(this.home,'lease.json'),value);const config=this.config();if(config.device!==chosen)atomic(path.join(this.home,'config.json'),{...config,device:chosen,revision:config.revision+1});return value;}finally{release();}}
 release(sessionId){const done=exclusive(this.home,'lease.lock');try{const lease=this.lease();if(lease&&lease.sessionId!==sessionId)throw Error('ANDROID_DEVICE_BUSY');if(fs.existsSync(path.join(this.home,'lease.json')))fs.unlinkSync(path.join(this.home,'lease.json'));this.frames.clear();return{released:true};}finally{done();}}
 async target(sessionId){const v=this.lease();if(!v||v.sessionId!==sessionId)throw Error('ANDROID_ACQUIRE_REQUIRED');if(!(await this.devices()).some(d=>d.serial===v.device&&d.state==='device'))throw Error('ANDROID_DEVICE_DISCONNECTED');atomic(path.join(this.home,'lease.json'),{...v,expiresAt:this.clock()+600000});return v.device;}
 async shell(device,args,options={}){return this.adb(['-s',device,'shell',args.map(shellQuote).join(' ')],options);}
 async snapshot(sessionId,{xml=true,signal}={}){const device=await this.target(sessionId),image=await this.adb(['-s',device,'exec-out','screencap','-p'],{signal,encoding:null}),size=pngSize(image);let hierarchy=null,hierarchyError=null;
  if(xml)try{const remote='/sdcard/Download/naumi-ui-'+randomUUID()+'.xml';try{await this.shell(device,['uiautomator','dump','--compressed',remote],{signal,timeout:12000});hierarchy=await this.shell(device,['cat',remote],{signal,maxBuffer:512*1024});}finally{await this.shell(device,['rm','-f',remote]).catch(()=>{});}}catch{hierarchyError='ANDROID_UI_TREE_UNAVAILABLE';}
  const observationId=randomUUID();this.frames.set(observationId,{device,sessionId,...size,at:this.clock()});for(const [k,v]of this.frames)if(this.clock()-v.at>30000||this.frames.size>40)this.frames.delete(k);
  return{device,observationId,...size,image:image.toString('base64'),mimeType:'image/png',hierarchy,hierarchyError};
 }
 observation(sessionId,id,device,points=[]){const v=this.frames.get(id);if(!v||v.sessionId!==sessionId||v.device!==device||this.clock()-v.at>30000)throw Error('ANDROID_OBSERVE_REQUIRED');for(const [x,y]of points)if(!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=v.width||y>=v.height)throw Error('ANDROID_POINT_INVALID');this.frames.delete(id);return v;}
 async workspaceFile(agent,input,{output=false}={}){if(typeof input!=='string'||!input||input.length>4096||!this.workingDirectory)throw Error('ANDROID_WORKSPACE_REQUIRED');const root=fs.realpathSync(await this.workingDirectory(agent)),file=noLinks(path.resolve(root,input),root);if(output){if(fs.existsSync(file))throw Error('ANDROID_OUTPUT_EXISTS');fs.mkdirSync(path.dirname(file),{recursive:true});}else if(!fs.statSync(file).isFile()||fs.statSync(file).size>256*1024*1024)throw Error('ANDROID_INPUT_INVALID');return file;}
 async initializeAvd(paths){const dir=path.join(this.home,'avd',this.avdName+'.avd');noLinks(dir,this.home);fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'config.ini');if(!fs.existsSync(file)){
   const cfg={'AvdId':this.avdName,'avd.ini.displayname':'Naumi Android','abi.type':'x86_64','hw.cpu.arch':'x86_64','hw.cpu.ncore':4,'hw.ramSize':2560,'hw.lcd.width':720,'hw.lcd.height':1280,'hw.lcd.density':320,'hw.keyboard':'yes','hw.gpu.enabled':'yes','hw.gpu.mode':'swiftshader','hw.mainKeys':'no','hw.audioInput':'no','hw.audioOutput':'no','hw.sdCard':'no','disk.dataPartition.size':'6442450944','image.sysdir.1':paths.image+path.sep,'tag.id':'default','tag.display':'Default','PlayStore.enabled':'false','showDeviceFrame':'no','fastboot.forceColdBoot':'yes','firstboot.bootFromDownloadableSnapshot':'no','firstboot.bootFromLocalSnapshot':'no','firstboot.saveToLocalSnapshot':'no'};
   fs.writeFileSync(file,Object.entries(cfg).map(([k,v])=>k+'='+v).join('\n')+'\n',{mode:0o600,flag:'wx'});fs.writeFileSync(path.join(this.home,'avd',this.avdName+'.ini'),'avd.ini.encoding=UTF-8\npath='+dir+'\ntarget=android-35\n',{mode:0o600,flag:'wx'});
  }return dir;
 }
 async start(){if(this.starting)return{pending:true};const paths=await this.components.verify(),status=await this.status();if(status.managed&&status.managed.state!=='stopped'){
  if(status.managed.state==='identity_mismatch')throw Error('ANDROID_MANAGED_IDENTITY_CHANGED');
  if(status.managed.state==='device'){const boot=await this.shell(status.managed.serial,['getprop','sys.boot_completed'],{timeout:3000});if(boot.trim()==='1')return status;}
  return{...status,pending:true};
 }
  const unlock=exclusive(this.home,'launch.lock');this.starting=true;
  try{
   for(const name of ['emulator','sdk-user','avd'])fs.mkdirSync(path.join(this.home,name),{recursive:true});
   const acceleration=await this.run(paths.emulator,['-accel-check'],{timeout:15000,env:this.env()}).catch(()=>null);if(!acceleration||!/\b(?:WHPX|AEHD|HAXM|Hypervisor).*usable|is installed and usable|is operational/i.test(acceleration))throw Error('ANDROID_VIRTUALIZATION_REQUIRED');
   const s=fs.statfsSync(this.home),data=path.join(this.home,'avd',this.avdName+'.avd','userdata-qemu.img'),minimum=fs.existsSync(data)?1024**3:8*1024**3;if(Number(s.bavail)*Number(s.bsize)<minimum)throw Error('ANDROID_DISK_SPACE');await this.initializeAvd(paths);
   let port;for(let p=5580;p<=5620;p+=2)if(p!==Number(status.managed?.serial?.split('-')[1])&&await available(p)&&await available(p+1)){port=p;break;}if(!port)throw Error('ANDROID_PORT_BUSY');
   const dir=path.join(this.home,'runs',randomUUID());fs.mkdirSync(dir,{recursive:true});const logFile=path.join(dir,'emulator.log');fs.writeFileSync(logFile,'',{flag:'wx',mode:0o600});let logged=0;
   const child=this.spawnProcess(paths.emulator,['-avd',this.avdName,'-port',String(port),'-no-window','-no-audio','-no-boot-anim','-no-snapshot','-no-metrics','-partition-size','2047','-gpu','swiftshader','-feature','-Vulkan,-QuickbootFileBacked','-accel','on'],{windowsHide:true,detached:true,env:this.env(),stdio:['ignore','pipe','pipe']});
   const output=b=>{if(logged>=2*1024*1024)return;const part=b.subarray(0,2*1024*1024-logged);fs.appendFileSync(logFile,part);logged+=part.length;};child.stdout.on('data',output);child.stderr.on('data',output);child.stdout.unref?.();child.stderr.unref?.();let failed=false;child.once('error',()=>{failed=true;});child.unref();this.children.add(child);child.once('exit',()=>this.children.delete(child));
   if(!child.pid)throw Error('ANDROID_START_FAILED');const serial='emulator-'+port;atomic(path.join(this.home,'managed.json'),{version:1,pid:child.pid,serial,port,avdName:this.avdName,run:path.basename(dir),startedAt:new Date().toISOString()});
   const deadline=this.clock()+120000;while(this.clock()<deadline){if(failed||child.exitCode!==null)throw Error('ANDROID_START_FAILED');let boot;try{boot=await this.shell(serial,['getprop','sys.boot_completed'],{timeout:3000});}catch{}if(boot?.trim()==='1'){const animation=await this.shell(serial,['getprop','init.svc.bootanim'],{timeout:3000});if(animation.trim()==='stopped'){await this.prepareInput(serial);await this.shell(serial,['input','keyevent','224']);return this.status();}}await delay(1000);}
   return{...await this.status(),pending:true};
  }finally{this.starting=false;unlock();}
 }
 async prepareInput(device){const apk=fileURLToPath(new URL('./android-input/naumi-input.apk',import.meta.url)),pin=JSON.parse(fs.readFileSync(new URL('./android-input/PIN.json',import.meta.url)));if(await fileHash(apk)!==pin.sha256)throw Error('ANDROID_INPUT_COMPONENT_CHANGED');
  await this.adb(['-s',device,'install','-r',apk],{timeout:30000});await this.shell(device,['ime','enable','com.naumi.android.input/.NaumiIME']);await this.shell(device,['ime','set','com.naumi.android.input/.NaumiIME']);
 }
 async perform(sessionId,args,{signal,agent}={}){
  if(args.action==='status')return this.status();if(args.action==='devices')return{devices:await this.devices()};if(args.action==='operation'){if(!/^[0-9a-f-]{36}$/i.test(args.operationId??''))throw Error('ANDROID_OPERATION_ID_REQUIRED');const v=JSON.parse(fs.readFileSync(noLinks(path.join(this.home,'operations',args.operationId+'.json'),this.home)));if(v.sessionId!==sessionId)throw Error('ANDROID_OPERATION_OWNER_REQUIRED');return v;}
  const perform=async()=>{const release=exclusive(this.home,'device-operation.lock');try{return await this.performLocked(sessionId,args,{signal,agent});}finally{release();}};const result=this.serial.then(perform);this.serial=result.catch(()=>{});return result;
 }
 async performLocked(sessionId,args,{signal,agent}={}){
  signal?.throwIfAborted();if(args.action==='start'){const lease=this.lease();if(lease&&lease.sessionId!==sessionId)throw Error('ANDROID_DEVICE_BUSY');return this.start();}if(args.action==='acquire')return this.acquire(sessionId,args.device);if(args.action==='release')return this.release(sessionId);
  if(args.action==='snapshot')return this.snapshot(sessionId,{xml:args.xml!==false,signal});const device=await this.target(sessionId);
  if(args.action==='apps'){const text=await this.shell(device,['pm','list','packages'],{signal});return{device,packages:text.split(/\r?\n/).filter(x=>x.startsWith('package:')).map(x=>x.slice(8))};}
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(args.operationId??''))throw Error('ANDROID_OPERATION_ID_REQUIRED');
  const receipt=noLinks(path.join(this.home,'operations',args.operationId+'.json'),this.home);if(fs.existsSync(receipt))throw Error('ANDROID_OPERATION_ALREADY_STARTED');
  let command,local,remote;
  if(args.action==='tap'){this.observation(sessionId,args.observationId,device,[[args.x,args.y]]);command=['input','tap',args.x,args.y];}
  else if(args.action==='swipe'){this.observation(sessionId,args.observationId,device,[[args.x,args.y],[args.toX,args.toY]]);command=['input','swipe',args.x,args.y,args.toX,args.toY,Math.max(100,Math.min(2000,args.duration??400))];}
  else if(args.action==='key'){const keys={back:4,home:3,recent:187,enter:66,delete:67,volumeUp:24,volumeDown:25};if(!keys[args.key])throw Error('ANDROID_KEY_INVALID');command=['input','keyevent',keys[args.key]];}
  else if(args.action==='launch'){if(!packageName(args.package))throw Error('ANDROID_PACKAGE_INVALID');command=['monkey','-p',args.package,'-c','android.intent.category.LAUNCHER','1'];}
  else if(args.action==='rotate'){if(!Number.isInteger(args.rotation)||args.rotation<0||args.rotation>3)throw Error('ANDROID_ROTATION_INVALID');command=['settings','put','system','user_rotation',args.rotation];}
  else if(args.action==='text'){this.observation(sessionId,args.observationId,device);if(typeof args.text!=='string'||!args.text||args.text.length>8192)throw Error('ANDROID_TEXT_INVALID');const ime=(await this.shell(device,['settings','get','secure','default_input_method'],{signal})).trim();if(ime==='com.naumi.android.input/.NaumiIME')command=['am','broadcast','-a','com.naumi.android.INPUT','-p','com.naumi.android.input','--es','b64',Buffer.from(args.text).toString('base64')];else{if(!/^[\x20-\x7e]+$/.test(args.text)||args.text.includes('%'))throw Error('ANDROID_UNICODE_INPUT_NOT_ENABLED');command=['input','text',args.text.replaceAll(' ','%s')];}}
  else if(args.action==='stop'){const v=JSON.parse(fs.readFileSync(noLinks(path.join(this.home,'managed.json'),this.home)));if(v.serial!==device)throw Error('ANDROID_MANAGED_ONLY');const name=await this.adb(['-s',device,'emu','avd','name'],{signal,timeout:3000});if(name.split(/\r?\n/)[0].trim()!==(v.avdName??this.avdName))throw Error('ANDROID_MANAGED_ONLY');command=null;}
  else if(args.action==='install'){local=args.upload??await this.workspaceFile(agent,args.file);if(args.upload)noLinks(local,path.join(this.home,'uploads'));if(!local.toLowerCase().endsWith('.apk'))throw Error('ANDROID_APK_REQUIRED');}
  else if(args.action==='push'){local=await this.workspaceFile(agent,args.file);remote=validateDevicePath(args.remote);}
  else if(args.action==='pull'){local=await this.workspaceFile(agent,args.file,{output:true});remote=validateDevicePath(args.remote);}
  else throw Error('ANDROID_ACTION_INVALID');

  const intent={operationId:args.operationId,sessionId,action:args.action,device,status:'UNKNOWN',at:new Date().toISOString()};atomic(receipt,intent);
  // No text, XML, local file content or screenshots enter the durable journal.
  try{
   let output;
   if(args.action==='stop'){await this.shell(device,['sync'],{signal});output=await this.shell(device,['reboot','-p'],{signal,timeout:15000});let stopped=false;for(let i=0;i<30;i++){if((await this.status()).managed?.state==='stopped'){stopped=true;break;}await delay(1000);}if(!stopped)throw Error('ANDROID_STOP_PENDING');}
   else if(args.action==='install'){output=await this.adb(['-s',device,'install','-r',local],{signal,timeout:60000});if(!/\bSuccess\b/.test(output))throw Error('ANDROID_INSTALL_FAILED');}
   else if(args.action==='push'){await this.shell(device,['mkdir','-p','/sdcard/Download/Naumi'],{signal});output=await this.adb(['-s',device,'push',local,remote],{signal,timeout:60000});}
   else if(args.action==='pull'){const partial=local+'.'+args.operationId+'.partial';if(fs.existsSync(partial))throw Error('ANDROID_OUTPUT_EXISTS');await this.adb(['-s',device,'pull',remote,partial],{signal,timeout:60000});fs.linkSync(partial,local);fs.unlinkSync(partial);output='saved';}
   else {if(args.action==='rotate')await this.shell(device,['settings','put','system','accelerometer_rotation','0'],{signal});output=await this.shell(device,command,{signal,timeout:15000});if(args.action==='text'&&command[0]==='am'&&!/Broadcast completed: result=0\b/.test(output))throw Error('ANDROID_INPUT_NOT_COMMITTED');}
   const result={...intent,status:'COMPLETE',completedAt:new Date().toISOString()};atomic(receipt,result);return{...result,...args.action==='pull'?{file:local,sha256:await fileHash(local)}:{}};
  }catch(e){atomic(receipt,{...intent,error:/^ANDROID_[A-Z_]+$/.test(e.message)?e.message:'ANDROID_COMMAND_FAILED',exitCode:e.exitCode??null});throw Object.assign(Error('ANDROID_RESULT_UNKNOWN'),{operationId:args.operationId});}
 }
 close(){/* User data/devices survive service reload; no global adb kill-server or emulator force-stop. */}
}
async function available(port){return new Promise(resolve=>{const s=net.createServer();s.once('error',()=>resolve(false));s.listen(port,'127.0.0.1',()=>s.close(()=>resolve(true)));});}

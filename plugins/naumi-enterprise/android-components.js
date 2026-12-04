import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolveOperationsPython} from './operations-python.js';

export const ANDROID_PIN=JSON.parse(fs.readFileSync(new URL('./android-runtime-pin.json',import.meta.url)));
export const pinSHA256=createHash('sha256').update(JSON.stringify(ANDROID_PIN)).digest('hex');
export const inventoryDigest=files=>createHash('sha256').update(JSON.stringify([...files].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0))).digest('hex');
export const componentHome=()=>process.env.NAUMI_ANDROID_COMPONENTS??path.join(process.env.LOCALAPPDATA??path.join(os.homedir(),'.local','share'),'Naumi','components','android',pinSHA256.slice(0,16));
export const atomic=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});fs.renameSync(temp,file);};
export function noLinks(file,root){const base=path.resolve(root),p=path.resolve(file),rel=path.relative(base,p);if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('ANDROID_PATH_DENIED');let q=p;for(;;){if(fs.existsSync(q)&&fs.lstatSync(q).isSymbolicLink())throw Error('ANDROID_LINK_DENIED');if(q===base)break;q=path.dirname(q);}return p;}
export async function fileHash(file){const h=createHash('sha256');for await(const b of fs.createReadStream(file))h.update(b);return h.digest('hex');}
const alive=pid=>{try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}};
export function exclusive(root,name='operation.lock'){
 fs.mkdirSync(root,{recursive:true});noLinks(root,root);const file=noLinks(path.join(root,name),root);
 for(let n=0;n<2;n++)try{const fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({pid:process.pid,id:randomUUID()}));return()=>{fs.closeSync(fd);fs.unlinkSync(file);};}catch(e){if(e.code!=='EEXIST')throw e;let v;try{v=JSON.parse(fs.readFileSync(file));}catch{throw Error('ANDROID_BUSY');}if(!Number.isInteger(v.pid)||v.pid<1||alive(v.pid))throw Error('ANDROID_BUSY');fs.unlinkSync(file);}
 throw Error('ANDROID_BUSY');
}
export function componentPaths(root=componentHome()) {return{root,adb:path.join(root,'sdk/platform-tools/adb.exe'),emulator:path.join(root,'sdk/emulator/emulator.exe'),image:path.join(root,'sdk/system-images/android-35/default/x86_64')};}
export class AndroidComponents{
 constructor({root=componentHome(),fetcher=fetch,extract,platform=process.platform,arch=process.arch}={}){Object.assign(this,{root,fetcher,extract,platform,arch});this.state={phase:'idle',received:0,total:ANDROID_PIN.archives.reduce((n,a)=>n+a.bytes,0)};this.verified=new Map();}
 installed(){try{const v=JSON.parse(fs.readFileSync(noLinks(path.join(this.root,'INSTALLED.json'),this.root)));return v.pin===pinSHA256&&Array.isArray(v.files)&&v.files.length>20&&v.files.every(f=>typeof f.path==='string'&&Number.isSafeInteger(f.bytes)&&f.bytes>0&&/^[a-f0-9]{64}$/.test(f.sha256))&&inventoryDigest(v.files)===ANDROID_PIN.inventorySHA256&&Object.values(componentPaths(this.root)).slice(1).every(fs.existsSync);}catch{return false;}}
 status(){return{installed:this.installed(),platformSupported:this.platform==='win32'&&this.arch==='x64',...this.state,downloadBytes:ANDROID_PIN.archives.reduce((n,a)=>n+a.bytes,0),licenseURL:'https://developer.android.com/studio/terms',licenseSHA256:ANDROID_PIN.licenseSHA256,androidVersion:15,api:35,googlePlay:false};}
 async verify(){if(!this.installed())throw Error('ANDROID_COMPONENTS_REQUIRED');const manifest=JSON.parse(fs.readFileSync(noLinks(path.join(this.root,'INSTALLED.json'),this.root)));for(const f of manifest.files){const file=noLinks(path.join(this.root,'sdk',f.path),this.root),s=fs.statSync(file),stamp=s.size+':'+s.mtimeMs+':'+s.ino;if(s.size!==f.bytes)throw Error('ANDROID_COMPONENT_CHANGED');if(this.verified.get(file)!==stamp){if(await fileHash(file)!==f.sha256)throw Error('ANDROID_COMPONENT_CHANGED');this.verified.set(file,stamp);}}return componentPaths(this.root);}
 async download(a,file,signal){
  if(fs.existsSync(file)){if(fs.statSync(file).size===a.bytes&&await fileHash(file)===a.sha256){this.state.received+=a.bytes;return;}throw Error('ANDROID_DOWNLOAD_CHANGED');}
  const u=new URL(a.url);if(u.origin!=='https://dl.google.com'||!u.pathname.startsWith('/android/repository/'))throw Error('ANDROID_DOWNLOAD_SOURCE');
  const partial=file+'.partial';noLinks(partial,this.root);let offset=fs.existsSync(partial)?fs.statSync(partial).size:0;if(offset>a.bytes)throw Error('ANDROID_DOWNLOAD_CHANGED');
  if(offset===a.bytes){if(await fileHash(partial)!==a.sha256){fs.unlinkSync(partial);throw Error('ANDROID_DOWNLOAD_CHECKSUM');}fs.renameSync(partial,file);this.state.received+=offset;return;}
  const response=await this.fetcher(u,{redirect:'error',headers:offset?{Range:'bytes='+offset+'-'}:{},signal:AbortSignal.any([signal,AbortSignal.timeout(1800000)])});if(!response.ok)throw Error('ANDROID_DOWNLOAD_FAILED');
  if(offset&&response.status===206){if(!response.headers.get('content-range')?.startsWith('bytes '+offset+'-'))throw Error('ANDROID_DOWNLOAD_RANGE');}else if(offset){offset=0;fs.truncateSync(partial,0);}
  const hash=createHash('sha256');if(offset)for await(const b of fs.createReadStream(partial))hash.update(b);this.state.received+=offset;
  const fd=fs.openSync(partial,offset?'a':fs.existsSync(partial)?'w':'wx',0o600);let count=offset;
  try{for await(const chunk of response.body){signal.throwIfAborted();count+=chunk.length;if(count>a.bytes)throw Error('ANDROID_DOWNLOAD_SIZE');fs.writeSync(fd,chunk);hash.update(chunk);this.state.received+=chunk.length;}}finally{fs.closeSync(fd);}
  if(count!==a.bytes)throw Error('ANDROID_DOWNLOAD_CHECKSUM');if(hash.digest('hex')!==a.sha256){fs.unlinkSync(partial);throw Error('ANDROID_DOWNLOAD_CHECKSUM');}fs.renameSync(partial,file);
 }
 setup(accepted){
  if(accepted!==ANDROID_PIN.licenseSHA256)throw Error('ANDROID_LICENSE_REQUIRED');if(this.platform!=='win32'||this.arch!=='x64')throw Error('ANDROID_PLATFORM_UNSUPPORTED');
  if(this.job)return this.status();if(this.installed())return this.status();
  const release=exclusive(this.root,'install.lock');this.controller=new AbortController();this.state={phase:'downloading',received:0,total:ANDROID_PIN.archives.reduce((n,a)=>n+a.bytes,0)};
  // Completion is explicitly observed through status. A disconnected UI never restarts this job.
  this.job=this.install(this.controller.signal).then(()=>{this.state.phase='ready';}).catch(e=>{this.state.phase=e.name==='AbortError'?'cancelled':'failed';this.state.error=/^ANDROID_[A-Z_]+$/.test(e.message)?e.message:'ANDROID_SETUP_FAILED';}).finally(()=>{release();this.job=null;});return this.status();
 }
 async install(signal){
  const free=fs.statfsSync(this.root);if(Number(free.bavail)*Number(free.bsize)<ANDROID_PIN.minimumFreeBytes)throw Error('ANDROID_DISK_SPACE');
  const stage=noLinks(path.join(this.root,'stage-'+randomUUID()),this.root);fs.mkdirSync(stage);const files=[];
  try{
  atomic(path.join(this.root,'LICENSE_ACCEPTED.json'),{sha256:ANDROID_PIN.licenseSHA256,at:new Date().toISOString()});
  for(const a of ANDROID_PIN.archives){
   signal.throwIfAborted();this.state.component=a.id;this.state.phase='downloading';const archive=noLinks(path.join(this.root,a.name),this.root);await this.download(a,archive,signal);this.state.phase='extracting';
   const target=path.join(stage,a.id);const extracted=this.extract?await this.extract(archive,target,a):await new Promise((resolve,reject)=>{const child=execFile(resolveOperationsPython(),['-I','-B',fileURLToPath(new URL('./android-archive.py',import.meta.url))],{windowsHide:true,signal,timeout:300000,maxBuffer:8*1024*1024},(error,stdout)=>{if(error)return reject(Error('ANDROID_EXTRACTION_FAILED'));try{resolve(JSON.parse(stdout));}catch{reject(Error('ANDROID_EXTRACTION_FAILED'));}});child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({archive,target,maxBytes:a.maxExtractedBytes}));});
   const source=path.join(target,a.prefix),dest=path.join(stage,'sdk',a.destination);noLinks(dest,stage);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.renameSync(source,dest);
   for(const f of extracted.files){if(f.path.startsWith(a.prefix+'/'))files.push({...f,path:path.posix.join(a.destination,f.path.slice(a.prefix.length+1))});}
   // Verified cache is owned and reconstructible. Remove only this exact completed transfer.
   fs.unlinkSync(archive);
  }
  signal.throwIfAborted();if(inventoryDigest(files)!==ANDROID_PIN.inventorySHA256)throw Error('ANDROID_INVENTORY_CHANGED');if(fs.existsSync(path.join(this.root,'sdk')))throw Error('ANDROID_INSTALL_CONFLICT');fs.renameSync(path.join(stage,'sdk'),path.join(this.root,'sdk'));atomic(path.join(this.root,'INSTALLED.json'),{pin:pinSHA256,files,at:new Date().toISOString()});
  }finally{
   // Only this invocation's exclusive, random extraction staging is disposable.
   const check=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=noLinks(path.join(d,e.name),stage);if(e.isDirectory())check(p);}};check(stage);fs.rmSync(stage,{recursive:true});
  }
 }
 cancel(){this.controller?.abort();return this.status();}
}

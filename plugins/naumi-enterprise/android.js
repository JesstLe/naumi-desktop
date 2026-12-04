import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {createMcpToolDefinition} from '@deepseek-ai/dsh-mcp-client';
import * as filesystemSkills from '@deepseek-ai/dsh-skill-filesystem';
import {AndroidRuntime,ANDROID_ACTIONS} from './android-runtime.js';
import {noLinks} from './android-components.js';
import {inspectCuaImageAdmission,requireCuaImageAdmission} from './cua-admission.js';

export const androidCommand=z.object({action:z.enum([...ANDROID_ACTIONS,'setup','cancel_setup']),sessionId:z.string().min(1).max(200).optional(),device:z.string().min(1).max(200).optional(),acceptedLicense:z.string().regex(/^[a-f0-9]{64}$/).optional(),operationId:z.string().uuid().optional(),observationId:z.string().uuid().optional(),x:z.number().int().nonnegative().optional(),y:z.number().int().nonnegative().optional(),toX:z.number().int().nonnegative().optional(),toY:z.number().int().nonnegative().optional(),duration:z.number().int().min(100).max(2000).optional(),rotation:z.number().int().min(0).max(3).optional(),text:z.string().min(1).max(8192).optional(),key:z.enum(['back','home','recent','enter','delete','volumeUp','volumeDown']).optional(),package:z.string().max(200).optional(),xml:z.boolean().optional()}).strict();
export function createAndroidHandler(scope,runtime){return async(req,res)=>{
 res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');
 const send=(s,v)=>{if(!res.destroyed)res.writeHead(s,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(v));};
 const admitted=scope.connection.admit(req);if('rejection'in admitted){send(admitted.rejection,{error:'AUTH_REQUIRED'});return;}if(admitted.peer.principal.kind!=='owner'){send(403,{error:'OWNER_REQUIRED'});return;}
 try{
  if(req.method==='GET'){send(200,{...await runtime.status(),toolRegistered:scope.tools.definitions().some(t=>t.name==='naumi_android')});return;}
  if(req.method!=='POST'){res.setHeader('Allow','GET, POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
  if(req.headers['x-naumi-android']!=='1'||req.headers.origin&&![`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin)){send(403,{error:'SAME_ORIGIN_REQUIRED'});return;}
  if(req.headers['content-type']==='application/vnd.android.package-archive'){
   const sessionId=req.headers['x-naumi-session'],operationId=req.headers['x-naumi-operation'];if(typeof sessionId!=='string'||sessionId.length>200||!z.string().uuid().safeParse(operationId).success){send(400,{error:'ANDROID_UPLOAD_INVALID'});return;}
   // Acquire is explicit, and checked BEFORE accepting any APK bytes.
   await runtime.target(sessionId);const dir=noLinks(path.join(runtime.home,'uploads'),runtime.home);fs.mkdirSync(dir,{recursive:true});const used=fs.readdirSync(dir).reduce((n,name)=>{const p=noLinks(path.join(dir,name),runtime.home),st=fs.statSync(p);return n+(st.isFile()?st.size:0);},0),free=fs.statfsSync(dir);if(used>256*1024*1024||Number(free.bavail)*Number(free.bsize)<1024**3)throw Error('ANDROID_DISK_SPACE');const file=noLinks(path.join(dir,operationId+'.apk'),runtime.home);const fd=fs.openSync(file,'wx',0o600);let size=0;
   try{for await(const b of req){size+=b.length;if(size>256*1024*1024)throw Error('ANDROID_UPLOAD_TOO_LARGE');fs.writeSync(fd,b);}}finally{fs.closeSync(fd);}
   if(size<4)throw Error('ANDROID_APK_REQUIRED');const result=await runtime.perform(sessionId,{action:'install',upload:file,operationId});if(result.status==='COMPLETE')fs.unlinkSync(file);send(200,result);return;
  }
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??'')){send(415,{error:'JSON_REQUIRED'});return;}
  const chunks=[];let size=0;for await(const b of req){size+=b.length;if(size>65536){send(413,{error:'ANDROID_BODY_TOO_LARGE'});return;}chunks.push(b);}
  let args;try{args=androidCommand.parse(JSON.parse(Buffer.concat(chunks)));}catch{send(400,{error:'ANDROID_INVALID_REQUEST'});return;}
  if(args.action==='setup'){send(202,runtime.components.setup(args.acceptedLicense));return;}
  if(args.action==='cancel_setup'){send(200,runtime.components.cancel());return;}
  if(!args.sessionId&&args.action!=='status'&&args.action!=='devices'&&args.action!=='start'){send(400,{error:'ANDROID_SESSION_REQUIRED'});return;}
  send(200,await runtime.perform(args.sessionId??'@ui',args));
 }catch(e){const code=/^ANDROID_[A-Z_]+$/.test(e.message)?e.message:'ANDROID_OPERATION_FAILED';send(code==='ANDROID_DEVICE_BUSY'||code==='ANDROID_BUSY'?409:code==='ANDROID_RESULT_UNKNOWN'?504:400,{error:code,...e.operationId?{operationId:e.operationId}:{}});}
};}
export function installAndroid(ctx,{runtime}={}){return ctx.inject(['tools','skills','webServer','connection','workingDirectory','agents'],scope=>{
 runtime??=new AndroidRuntime({workingDirectory:agent=>scope.workingDirectory.ensure(agent,new AbortController().signal)});
 scope.plugin(filesystemSkills,{providerName:'naumi-android',includeDefaultRoots:false,watch:false,customSkillDirs:[],bundledSkillDir:fileURLToPath(new URL('./android-skills/',import.meta.url))});
 const properties={action:{type:'string',enum:ANDROID_ACTIONS},device:{type:'string'},operationId:{type:'string'},observationId:{type:'string'},package:{type:'string'},file:{type:'string'},remote:{type:'string'},key:{type:'string'},text:{type:'string'},x:{type:'integer'},y:{type:'integer'},toX:{type:'integer'},toY:{type:'integer'},duration:{type:'integer'},rotation:{type:'integer',minimum:0,maximum:3}};
 const definition=createMcpToolDefinition(scope,{name:'naumi_android',rawName:'naumi_android',description:'Operate the built-in Android workspace or an explicitly selected authorized USB/wireless Android device. Read naumi-android skill. status/devices do not download or launch. start launches only Naumi’s managed emulator. acquire an exact device before operating; one conversation owns it until release/expiry. snapshot returns a real image and UI XML; use its one-use observationId and pixel coordinates for tap/swipe/text. Mutations require a new UUID operationId; UNKNOWN must be queried with operation, never replayed. Install/push/pull use explicit workspace files; no arbitrary shell. Preserve app data, account logins and other devices. A connected device is not proof an app is logged in or unrestricted.',inputSchema:{type:'object',additionalProperties:false,required:['action'],properties},call:async(args,exec)=>{
  const sessionId=exec.agent?.session?.id??exec.agent?.id;if(!sessionId)throw Error('ANDROID_SESSION_REQUIRED');if(args.action==='snapshot')requireCuaImageAdmission(await inspectCuaImageAdmission(scope,exec.agent,exec.signal));
  const value=await runtime.perform(sessionId,args,{signal:exec.signal,agent:exec.agent}),{image,...info}=value;return{content:[{type:'text',text:JSON.stringify(info)},...image?[{type:'image',data:image,mimeType:'image/png'}]:[]]};
 }});
 scope.effect(()=>scope.tools.register(definition));scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/android',handler:createAndroidHandler(scope,runtime)}));scope.effect(()=>()=>runtime.close());
});}

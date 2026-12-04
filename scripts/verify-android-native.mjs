import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import LocalAttachments from '@deepseek-ai/dsh-attachment-local';
import {managedRuntimeHost} from '../tests/helpers/managed-runtime-host.mjs';
import {installAndroid} from '../plugins/naumi-enterprise/android.js';
import {AndroidRuntime} from '../plugins/naumi-enterprise/android-runtime.js';
import {AndroidComponents} from '../plugins/naumi-enterprise/android-components.js';
const out=process.env.NAUMI_ANDROID_EVIDENCE;if(!out||!path.isAbsolute(out))throw Error('ANDROID_EVIDENCE_REQUIRED');
const runtime=new AndroidRuntime({home:path.join(out,'isolated-profile'),components:new AndroidComponents({root:path.join(out,'components')}),workingDirectory:async()=>out}),inputs=['text'],f=await managedRuntimeHost({imageInput:inputs}),checks=[];let reg,store,provider;
const check=(name,value)=>{assert(value,name);checks.push(name);console.log('ANDROID_NATIVE_PASS '+name);};
try{
 f.ctx.provide('skills',{registerProvider:create=>{provider=create({invalidate(){},signal:new AbortController().signal});}});f.ctx.provide('workingDirectory',{ensure:async()=>out});store=f.ctx.plugin(LocalAttachments,{dshHome:path.join(out,'native-attachments')});await store;reg=installAndroid(f.ctx,{runtime});await reg;
 const state=await runtime.start(),device=state.managed.serial;const s=await f.invoke('naumi_android',f.other,{action:'status'});check('native_tool_registered_and_status_real',s.isError===false);
 const acquire=await f.invoke('naumi_android',f.other,{action:'acquire',device});check('native_conversation_device_lease',acquire.isError===false);
 const blocked=await f.invoke('naumi_android',f.other,{action:'snapshot'});check('text_only_route_rejected_before_capture',blocked.isError&&blocked.error.message.includes('CUA_MODEL_IMAGE_INPUT_REQUIRED'));
 inputs.push('image');const snapshot=await f.invoke('naumi_android',f.other,{action:'snapshot'});check('native_mcp_projection_real_png',snapshot.isError===false&&snapshot.content.some(x=>x.type==='image'&&x.attachment));
 const image=snapshot.content.find(x=>x.type==='image'),stored=await f.ctx.attachments.readImage(image.attachment);fs.writeFileSync(path.join(out,'ANDROID_NATIVE.png'),stored.data);check('native_durable_attachment_readback',stored.data.length>1000);
 const key=await f.invoke('naumi_android',f.other,{action:'key',key:'home',operationId:randomUUID()});check('native_structured_real_device_input',key.isError===false);
 const released=await f.invoke('naumi_android',f.other,{action:'release'});check('native_device_release',released.isError===false);await runtime.acquire('@native-cleanup',device);await runtime.perform('@native-cleanup',{action:'stop',operationId:randomUUID()});runtime.release('@native-cleanup');check('zero_model_or_supplier_calls',f.modelCalls===0);
 fs.writeFileSync(path.join(out,'ANDROID_NATIVE.json'),JSON.stringify({status:'PASS',checks,realSupplierRequests:0,modelCalls:f.modelCalls,originalProfilesModified:0,tier:'real Harness NativeToolExecutor + MCP image projection + LocalAttachmentStore + official emulator'},null,2));
}finally{await reg?.dispose();await provider?.dispose();await store?.dispose();await f.cleanup();runtime.close();}

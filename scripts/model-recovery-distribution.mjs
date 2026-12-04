// Shared real-EXE recovery acceptance; all inference uses the loopback fixture.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {zstdDecompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
const sha=b=>createHash('sha256').update(b).digest('hex');
export function persistedSession(home,id){
 const root=path.join(home,'sessions'),relative=fs.readdirSync(root,{recursive:true}).find(p=>p.includes(id)&&/session\.v4\.jsonl(?:\.zstd)?$/.test(p));
 assert(relative,'RECOVERY_PERSISTED_SESSION_REQUIRED');const b=fs.readFileSync(path.join(root,relative));let bytes=b;
 if(relative.endsWith('.zstd')){let offset=0;const parts=[];while(offset<b.length){const r=zstdDecompressSync(b.subarray(offset),{info:true});parts.push(r.buffer);offset+=r.engine.bytesWritten;}bytes=Buffer.concat(parts);}
 return bytes.toString().trim().split('\n').map(JSON.parse);
}
export function assertPublicModelTerminal(terminal,id){
 const error=terminal.data.reason?.error;assert(error,'NATIVE_STRUCTURED_ERROR_REQUIRED');
 assert(Object.keys(error).every(k=>['message','code','status','requestId','providerRetryAfterMs'].includes(k)),'PUBLIC_ERROR_FIELDS');
 assert.equal(error.requestId,id);assert(error.message.includes(id),'NATIVE_ERROR_REFERENCE_REQUIRED');
 assert(!/PRIVATE_FAILURE_WIRE|fixture-embedded-only|model_not_found|native502/.test(JSON.stringify(error)),'PUBLIC_ERROR_LEAK');
}
export function recoveryFixture(catalog,previousCatalog,seen){
 const retired=catalog.recovery?.retired?.[0],failureSessions=[],proofs=[];let currentCase;
 const fallback=catalog.recovery?.fallback;
 const previousHasRetired=!!previousCatalog.providers[retired?.provider]?.models.some(m=>m.id===retired.model),previousRecovered=!!retired&&!previousHasRetired&&previousCatalog.recovery?.version===1&&previousCatalog.recovery.retired?.some(r=>r.provider===retired.provider&&r.model===retired.model&&r.replacement.provider===fallback.provider&&r.replacement.model===fallback.model);
 const valid=Object.entries(catalog.providers).find(([id])=>catalog.wireModels[id]==='gpt-6.2-astra')??Object.entries(catalog.providers).find(([id])=>id!==fallback?.provider);
 return {
  enabled:!!retired,
  async warm(page,rpc,workspaceId,prompt){
   if(!retired)return null;
   assert(previousHasRetired||previousRecovered,'PREVIOUS_RETIREMENT_POLICY_REQUIRED');
   const id=(await rpc(page,'session/create',{request:{workspaceId}})).sessionId;
   await rpc(page,'session/selectModel',{request:{sessionId:id,...(previousHasRetired?{provider:retired.provider,model:retired.model}:fallback)}});
   await prompt(page,rpc,id,'OUTPUT_POLICY_OLD_FIXTURE');
   const validId=(await rpc(page,'session/create',{request:{workspaceId}})).sessionId;
   await rpc(page,'session/selectModel',{request:{sessionId:validId,provider:valid[0],model:valid[1].models[0].id}});
   await prompt(page,rpc,validId,'OUTPUT_POLICY_OLD_FIXTURE');
   // Default changes do not override the prior Session. Only the explicit
   // retirement map may migrate that Session on the new runtime.
   const defaultId=(await rpc(page,'session/create',{request:{workspaceId}})).sessionId;await rpc(page,'session/selectModel',{request:{sessionId:defaultId,...fallback}});
   return{id,validId};
  },
  async resume(page,rpc,warm,prompt,home){
   if(!warm?.id)return false;
   const original=persistedSession(home,warm.id).filter(e=>e.type==='request/header');assert(original.length);
   const validOriginal=persistedSession(home,warm.validId).filter(e=>e.type==='request/header');
   const start=seen.length;await prompt(page,rpc,warm.id,'OUTPUT_POLICY_DEFAULT_FIXTURE');
   assert(seen.slice(start).some(r=>r.model===catalog.wireModels[fallback.provider]),'RETIRED_SESSION_MUST_SEND_FABLE');
   // Make an independent still-valid Session select Astra, then persist it for
   // another restart in the same case; this selection must never migrate.
   const validStart=seen.length;await prompt(page,rpc,warm.validId,'OUTPUT_POLICY_DEFAULT_FIXTURE');assert(seen.slice(validStart).some(r=>r.model===catalog.wireModels[valid[0]]),'VALID_SESSION_MUST_RETAIN_ASTRA');
   currentCase={home,...warm,original,validOriginal};return true;
  },
  async failures(page,rpc,workspaceId){
   if(!retired)return;
   for(const status of [503,502,429,401]){
    const sessionId=(await rpc(page,'session/create',{request:{workspaceId}})).sessionId;
    await rpc(page,'session/selectModel',{request:{sessionId,...fallback}});
    const before=await rpc(page,'session/state',{request:{sessionId}});
    await rpc(page,'session/prompt',{request:{sessionId,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'MODEL_RECOVERY_FAILURE_'+status+'_FIXTURE'}]}});
    const result=await rpc(page,'session/wait',{request:{sessionId,afterSeq:before.cursor,timeoutMs:30000,maxMessages:1}});
    assert.equal(result.reason,'idle');failureSessions.push({sessionId,status});
   }
  },
  response(body){
   const messages=body.messages??body.input??[],first=messages[0],text=JSON.stringify(messages);
   if(first?.role==='system'&&String(first.content).startsWith('Create a concise title for an AI coding-assistant session'))return null;
   const status=Number(text.match(/MODEL_RECOVERY_FAILURE_(\d{3})_FIXTURE/)?.[1]);
   if(![503,502,429,401].includes(status))return null;
   return{status,body:{error:{code:status===503?'model_not_found':status===429?'rate_limit':'upstream_error',message:'PRIVATE_FAILURE_WIRE fixture-embedded-only request id: 20261203101010native'+status},retry_after:60,ray_id:'abcdef1234'}};
  },
  closed(home){
   if(!retired)return;
   if(currentCase?.home===home){
    const events=persistedSession(home,currentCase.id),headers=events.filter(e=>e.type==='request/header');
    assert.deepEqual(headers.slice(0,currentCase.original.length),currentCase.original,'ORIGINAL_HEADERS_CHANGED');
    assert.equal(events.filter(e=>e.type==='plugin:naumi/model-retirement').length,previousHasRetired?1:0,'EXACT_NATIVE_RETIREMENT_RECORD_REQUIRED');
    assert.equal(headers.at(-1).data.header.config.model,fallback.model);
    const validEvents=persistedSession(home,currentCase.validId);assert.deepEqual(validEvents.filter(e=>e.type==='request/header').slice(0,currentCase.validOriginal.length),currentCase.validOriginal);
    assert(!validEvents.some(e=>e.type==='plugin:naumi/model-retirement'),'VALID_SELECTION_MUST_NOT_MIGRATE');
    proofs.push({retiredMigrated:previousHasRetired,previousRecoveredSelectionRetained:previousRecovered,originalHeadersSHA256:sha(JSON.stringify(currentCase.original)),originalHeadersPreserved:true,validModelPreserved:true,historyPreserved:true});
   }
   const file=path.join(home,'naumi/model-requests.sqlite'),db=new DatabaseSync(file,{readOnly:true});
   try{const rows=db.prepare('SELECT metadata FROM requests').all().map(r=>JSON.parse(r.metadata));
    for(const f of failureSessions.filter(f=>!f.verified)){
     const records=rows.filter(r=>r.sessionId===f.sessionId&&r.purpose!=='session-title');assert.equal(records.length,1,'NATIVE_ERROR_MUST_NOT_RETRY');const row=records[0];
     assert.equal(row.httpStatus,f.status);assert.equal(row.status,f.status===502?'UNKNOWN':f.status===429?'REJECTED_TEMPORARY':'REJECTED');
     assert.equal(row.upstreamRequestId,'20261203101010native'+f.status);assert(row.turn!==null&&row.turnStartSeq!==null&&row.sessionSeq!==null,'NATIVE_TURN_CORRELATION_REQUIRED');
     const events=persistedSession(home,f.sessionId),terminal=events.findLast(e=>e.type==='turn/end');assert(terminal,'NATIVE_TURN_END_REQUIRED');
     assertPublicModelTerminal(terminal,row.id);f.verified=true;
    }
   }finally{db.close();}
  },
  result(){
   if(!retired)return undefined;assert.equal(proofs.length,3,'THREE_ACTUAL_PREVIOUS_EXE_UPGRADES_REQUIRED');assert.equal(failureSessions.length,4);assert(failureSessions.every(f=>f.verified));
   return{retiredSessionUpgrades:previousHasRetired?proofs.length:0,previousRecoveredSessionUpgrades:previousRecovered?proofs.length:0,originalHeadersPreserved:true,validSelectionsPreserved:true,classifiedNativeFailures:4,traceCorrelated:true,automaticRetries:0,realSupplierInference:0,proofs};
  }
 };
}
export function assertModelRecoveryRelease(release,resource){
 if(!resource.modelRecovery)return;
 const backend=path.join(release,'win-unpacked/resources/backend'),receipt=JSON.parse(fs.readFileSync(path.join(release,'MODEL_PICKER_GATE.json'))),proof=receipt.modelTransportVerified?.modelRecovery;
 assert(resource.modelRecovery.version===1&&(proof?.retiredSessionUpgrades===3||proof?.previousRecoveredSessionUpgrades===3&&proof.proofs?.length===3&&proof.proofs.every(p=>p.previousRecoveredSelectionRetained&&p.retiredMigrated===false))&&proof.originalHeadersPreserved&&proof.validSelectionsPreserved&&proof.classifiedNativeFailures===4&&proof.traceCorrelated&&proof.automaticRetries===0&&proof.realSupplierInference===0,'MODEL_RECOVERY_GATE_REQUIRED');
 const hashes=Object.fromEntries(['bundled-models.js','model-failure.js','model-request-trace.js','account-models.js'].map(n=>[n,sha(fs.readFileSync(path.join(backend,'plugins/naumi-enterprise',n)))]));
 assert.deepEqual(receipt.modelRecoverySHA256,hashes,'MODEL_RECOVERY_SOURCE_PIN_REQUIRED');assert.equal(receipt.installerSHA256,sha(fs.readFileSync(path.join(release,'Naumi-Setup-'+resource.version+'-x64.exe'))));
}

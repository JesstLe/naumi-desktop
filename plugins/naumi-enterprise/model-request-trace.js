import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {DatabaseSync} from 'node:sqlite';
import {LlmError} from '@deepseek-ai/dsh-llm';
import {plainDirectory} from './commerce-data.js';
import {classifyModelFailure,publicModelFailure} from './model-failure.js';

const scalar=x=>typeof x==='string'?x.slice(0,160):null;
const position=x=>Number.isSafeInteger(x)&&x>=0?x:null;
/** Account-local metadata only. Dispatch is not proof of upstream acceptance. */
export class ModelRequestTrace {
 constructor({home,client}) {
  this.home=home;this.client=client;this.context=new AsyncLocalStorage();
  this.db=null;this.memory=new Map();
 }
 store() {
  if(this.db||!this.home)return this.db;
  const root=fs.realpathSync(this.home),dir=plainDirectory(root,path.join(root,'naumi'));
  const file=path.join(dir,'model-requests.sqlite');
  for(const suffix of ['','-wal','-shm'])if(fs.existsSync(file+suffix)&&
   (fs.lstatSync(file+suffix).isSymbolicLink()||!fs.statSync(file+suffix).isFile()))throw Error('MODEL_TRACE_LINK');
  const db=new DatabaseSync(file);
  try {
   fs.chmodSync(file,0o600);
   db.exec('PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,session_id TEXT,started TEXT NOT NULL,status TEXT NOT NULL,metadata TEXT NOT NULL);');
   for(const suffix of ['-wal','-shm'])if(fs.existsSync(file+suffix))fs.chmodSync(file+suffix,0o600);
  }catch(error){db.close();throw error;}
  return this.db=db;
 }
 clean(value) {
  const secrets=[...(this.client.keys?.values?.()??[]),...(typeof this.client.value?.token==='string'?[this.client.value.token]:[])];
  const walk=x=>typeof x==='string'?secrets.some(s=>s&&x.includes(s))?'[REDACTED]':x:
   Array.isArray(x)?x.map(walk):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).map(([k,v])=>[k,walk(v)])):x;
  return walk(value);
 }
 write(record) {
  const v=this.clean(record),db=this.store();
  if(db)db.prepare('INSERT INTO requests VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,metadata=excluded.metadata')
   .run(v.id,v.sessionId,v.started,v.status,JSON.stringify(v));
  else {this.memory.set(v.id,v);if(this.memory.size>128)this.memory.delete(this.memory.keys().next().value);}
 }
 dispatch(request) {
  const record=this.context.getStore();
  if(!record||record.provider!==request.provider||record.model!==request.model)throw new LlmError('本地请求关联异常，本次尚未发送。','MODEL_TRACE_UNAVAILABLE');
  // Persist UNKNOWN before allowing transport. A crash or a later disk failure
  // must not turn an in-flight request into a retryable NOT_SENT record.
  const dispatch={...record,status:'UNKNOWN',phase:'DISPATCH_STARTED',dispatched:true,dispatchAt:new Date().toISOString()};
  try{this.write(dispatch);}catch{throw new LlmError('本地请求记录暂不可用，本次尚未发送。','MODEL_TRACE_UNAVAILABLE');}
  Object.assign(record,dispatch);return record.id;
 }
 list() {
  const db=this.store();
  return db?db.prepare('SELECT metadata FROM requests ORDER BY started,id').all().map(r=>JSON.parse(r.metadata)):[...this.memory.values()];
 }
 async *observe(options,factory) {
  const route=this.client.value.routes.find(r=>r.provider===options.provider&&r.model.id===options.model);
  let correlation={};try{correlation=this.correlate?.(options.sessionId)??{};}catch{}
  const record={id:randomUUID(),sessionId:scalar(options.sessionId),provider:scalar(options.provider),model:scalar(options.model),
   displayName:scalar(route?.model.name),wireModel:scalar(route?.wireModel),purpose:scalar(options.purpose)??'conversation',
   sessionSeq:position(correlation.sessionSeq),turnStartSeq:position(correlation.turnStartSeq),turn:position(correlation.turn),
   sdkRequestId:scalar(options.requestId??options.attemptId),started:new Date().toISOString(),status:'PREPARED',phase:'PREPARED',dispatched:false};
  try{this.write(record);}catch{throw new LlmError('本地请求记录暂不可用，本次尚未发送。','MODEL_TRACE_UNAVAILABLE');}
  let iterator,exhausted=false,finished=false,terminal=false;
  try {
   options.signal?.throwIfAborted();
   iterator=this.context.run(record,()=>factory()[Symbol.asyncIterator]());
   for(;;) {
    const next=await this.context.run(record,()=>iterator.next());
    if(next.done){exhausted=true;break;}
    const chunk=next.value;
    if(chunk.type==='finish') {
     if(chunk.reason?.kind==='error'||chunk.reason?.kind==='aborted') {
      const failure=chunk.reason.failure??{};
      throw new LlmError(failure.message??'模型响应未完整返回。',chunk.reason.kind==='aborted'?'ABORTED':failure.code??'MODEL_STREAM_INCOMPLETE',{
       ...(Number.isInteger(failure.status)?{status:failure.status}:{}),
       ...(failure.providerRetryAfterMs?{providerRetryAfterMs:failure.providerRetryAfterMs}:{}),
       ...(failure.requestId?{requestId:failure.requestId}:{}),
       ...(Number.isSafeInteger(failure.offloadImages)&&failure.offloadImages>0?{offloadImages:failure.offloadImages}:{})});
     }
     finished=true;record.finish=chunk.reason?.kind??null;record.responseId=scalar(chunk.replayState?.response?.responseId);
    }
    yield chunk;
   }
   if(!finished)throw new LlmError('模型响应未完整结束。','MODEL_STREAM_INCOMPLETE');
   record.status=['stop','tool-calls'].includes(record.finish)?'COMPLETED':'COMPLETED_PARTIAL';
   record.phase='TERMINAL';record.completedAt=new Date().toISOString();
   // Keep an actual completed response usable even if final logging fails.
   // The durable dispatch record remains UNKNOWN, never false NOT_SENT.
   try{this.write(record);}catch{}terminal=true;
  }catch(error) {
   const failure=classifyModelFailure(error);
   record.status=record.dispatched?failure.outcome:'NOT_SENT';record.phase='TERMINAL';
   record.errorCode=failure.code;record.httpStatus=failure.status??null;
   record.upstreamRequestId=failure.requestId;record.cfRay=failure.rayId;record.retryAfterMs=failure.retryAfterMs??null;
   if(failure.offloadImages)record.offloadImages=failure.offloadImages;
   record.completedAt=new Date().toISOString();try{this.write(record);}catch{}terminal=true;
   throw publicModelFailure(error,record.id);
  }finally {
   if(!exhausted&&iterator?.return)try{await this.context.run(record,()=>iterator.return());}catch{}
   if(!terminal){record.status=finished?(['stop','tool-calls'].includes(record.finish)?'COMPLETED':'COMPLETED_PARTIAL'):record.dispatched?'CANCELLED_UNKNOWN':'CANCELLED_NOT_SENT';record.phase='TERMINAL';
    record.completedAt=new Date().toISOString();try{this.write(record);}catch{}}
  }
 }
 close(){this.db?.close();this.db=null;}
}

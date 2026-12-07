import test from 'node:test';
import assert from 'node:assert/strict';
import {BasicCompactionEngine} from '@deepseek-ai/dsh-compaction-basic';
import {Context} from '@deepseek-ai/cordis';
import {Session} from '@deepseek-ai/dsh-session';
import {LlmError,createUserMessage} from '@deepseek-ai/dsh-llm';
import {protectContextSummarizer,recoveryCheckpoint} from '../plugins/naumi-enterprise/context-recovery.js';

const old={provider:'old',model:'old-choice'},selected={provider:'new',model:'new-choice'};
const signal=()=>new AbortController().signal;
function fixture({mode='length',same=false,explicit=false,small=false,managed=true}={}){
 const session=Session.create('switch-context-fixture');
 session.append('request/header',{header:{config:old},reason:'initial'});
 const seen=[],client={mode:'bundled',refresh:async()=>{},allowed:r=>[old,selected].some(x=>x.provider===r?.provider&&x.model===r?.model),value:{routes:[old,selected].map(r=>({provider:r.provider,model:{id:r.model,maxTokens:4096,input:['text']}}))}};
 const llm={async *stream(request){seen.push(request);if(mode==='server')throw new LlmError('synthetic unavailable','SERVER');if(mode==='network')throw new LlmError('synthetic timeout','TIMEOUT');if(mode!=='empty')yield{type:'text-delta',index:0,text:'REMOTE_CHECKPOINT'};yield{type:'finish',reason:{kind:mode==='length'?'max-tokens':'stop'}};}};
 const engine=Object.create(BasicCompactionEngine.prototype);engine.config={modelPolicies:[],summarizationProvider:explicit?selected.provider:'',summarizationModel:explicit?selected.model:'',maxTokens:2048};engine.ctx={llm};
 const agent={session,options:old,model:{current:()=>same?old:selected},ctx:{llm,get:key=>managed&&key==='naumiBundledModels'?client:undefined,tools:{definitions:()=>[{name:'session_event_search'},{name:'session_event_read'}]}}};
 const input={messages:[{role:'system',content:[{type:'text',text:'OLD_SYSTEM_NOT_A_NEW_INSTRUCTION'}]},createUserMessage({source:{kind:'user'},content:[{type:'text',text:'ORIGINAL_TASK '+(small?'short':'historical material '.repeat(2500))}]}),{role:'tool',toolCallId:'receipt-1',content:[{type:'text',text:'RECEIPT job=J42 status=UNKNOWN file=C:/result.json'}]},createUserMessage({source:{kind:'user'},content:[{type:'text',text:'LATEST_TASK stage2 completed; next stage3; do not replay J42'}]})],tools:[{name:'old_tool',description:'historical only',parameters:{}}]};
 return{session,seen,client,llm,engine,agent,input};
}

for(const mode of ['length','server','network','empty'])test('long model switch uses a durable-data handoff instead of a '+mode+'-prone remote summary',async()=>{
 const f=fixture({mode}),before=JSON.stringify(f.session.snapshotEvents()),inputBefore=JSON.stringify(f.input),undo=protectContextSummarizer(f.engine);
 try{const result=await f.engine.summarize(f.input,f.agent,signal());assert.equal(result.provider,'naumi-local');assert.equal(f.seen.length,0,'switch handoff must not dispatch an auxiliary summary');const text=result.summary[0].text;assert(text.includes('LATEST_TASK'));assert(text.includes('RECEIPT job=J42 status=UNKNOWN'));assert(text.includes('并非完整语义摘要'));assert(text.includes('session_event_search'));assert(!text.includes('OLD_SYSTEM_NOT_A_NEW_INSTRUCTION'));assert(Buffer.byteLength(text)<=8192);assert.equal(JSON.stringify(f.input),inputBefore);assert.equal(JSON.stringify(f.session.snapshotEvents()),before);}finally{undo();}
});

test('switch checks fresh authorization and cancellation before producing any handoff',async()=>{
 for(const mode of ['revoked','refresh','cancel']){const f=fixture(),controller=new AbortController(),undo=protectContextSummarizer(f.engine);if(mode==='revoked')f.client.refresh=async()=>{f.client.allowed=()=>false;};if(mode==='refresh')f.client.refresh=async()=>{throw new LlmError('expired','ACCOUNT_MODEL_CREDENTIAL_EXPIRED');};if(mode==='cancel')controller.abort();try{await assert.rejects(f.engine.summarize(f.input,f.agent,controller.signal));assert.equal(f.seen.length,0);assert.equal(f.session.snapshotEvents().filter(e=>e.type==='compaction/summary').length,0);}finally{undo();}}
});

test('same-model and explicitly configured summarizers retain remote behavior and real failure',async()=>{
 for(const options of [{same:true},{explicit:true},{small:true}]){const f=fixture(options),undo=protectContextSummarizer(f.engine);try{await assert.rejects(f.engine.summarize(f.input,f.agent,signal()),e=>e.code==='MAX_TOKENS');assert.equal(f.seen.length,1);}finally{undo();}}
});

test('custom unmanaged engine, input identity and disposal keep the native summarizer',async()=>{
 const f=fixture({managed:false});let calls=0;const expected={summary:[{type:'text',text:'CUSTOM_CHECKPOINT'}]};f.engine.summarize=async(input,agent,s)=>{calls++;assert.equal(input,f.input);assert.equal(agent,f.agent);return expected;};const original=f.engine.summarize,undo=protectContextSummarizer(f.engine);assert.equal(await f.engine.summarize(f.input,f.agent,signal()),expected);assert.equal(calls,1);undo();assert.equal(f.engine.summarize,original);
});

test('handoff keeps bounded text receipts without replayable tool calls, hidden reasoning or images',()=>{
 const f=fixture();f.input.messages.splice(2,0,{role:'assistant',content:[{type:'reasoning',text:'HIDDEN_REASONING'},{type:'tool-call',id:'call',name:'execute',arguments:{command:'DO_NOT_REPLAY'}}]},{role:'tool',toolCallId:'image-receipt',content:[{type:'image',url:'PRIVATE_IMAGE'}]});const value=recoveryCheckpoint(f.input,f.agent);assert(value.includes('RECEIPT job=J42 status=UNKNOWN'));for(const text of ['HIDDEN_REASONING','DO_NOT_REPLAY','PRIVATE_IMAGE'])assert(!value.includes(text));
});

test('many large historical records cannot crowd the latest task and receipt out of a switch handoff',async()=>{
 const f=fixture(),undo=protectContextSummarizer(f.engine);f.input.messages=[];for(let i=0;i<12;i++)f.input.messages.push({role:'user',content:[{type:'text',text:'TASK_'+i+' '+('中文😀 ').repeat(600)}]},{role:'assistant',content:[{type:'text',text:'DONE_'+i+' '+('答复 ').repeat(600)}]},{role:'tool',content:[{type:'text',text:'RECEIPT_'+i+' status=UNKNOWN '+('receipt ').repeat(200)}]});
 try{const r=await f.engine.summarize(f.input,f.agent,signal()),text=r.summary[0].text;for(const s of ['TASK_0','TASK_11','DONE_11','RECEIPT_11 status=UNKNOWN'])assert(text.includes(s),s);assert(Buffer.byteLength(text)<=8192);assert(!text.includes('\ufffd'));assert.equal(f.seen.length,0);}finally{undo();}
});

test('local handoff never bypasses the native destination pressure-budget failure or commits a new header',async()=>{
 const c=new Context(),f=fixture();await c.plugin({apply(scope){scope.provide('llm',{resolveModelInfo:async()=>({context:{contextWindow:1024}})});scope.provide('tokenMeter',{measure:()=>({nodes:[],totalTokens:0})});scope.provide('sessions',{});}});const handle=c.plugin(BasicCompactionEngine,{auto:true,headroomTokens:4096,maxTokens:2048});await handle;const engine=c.get('compaction'),undo=protectContextSummarizer(engine),before=JSON.stringify(f.session.snapshotEvents());
 try{await assert.rejects(c.waterfall('agent/request',{agent:f.agent,signal:signal()},()=>selected),e=>e.code==='MODEL_SWITCH_COMPACTION_FAILED'&&e.cause?.message.includes('leaving no pressure budget'));assert.equal(f.seen.length,0);assert.equal(JSON.stringify(f.session.snapshotEvents()),before);}finally{undo();await handle.dispose();await c.fiber.dispose();}
});

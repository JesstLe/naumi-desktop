import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

export const digest=value=>createHash('sha256').update(value).digest('hex');
export function importError(code,status=400){throw Object.assign(Error('IMPORT_'+code),{status});}
const inside=(root,file)=>{const r=path.relative(root,file);return r!==''&&r!=='..'&&!r.startsWith('..'+path.sep)&&!path.isAbsolute(r);};
const BOILERPLATE_USER=/^(?:#\s*AGENTS\.md instructions\b|<environment_context\b|<permissions instructions\b|<INSTRUCTIONS\b|<user_instructions\b|<turn_aborted\b|<local-command-caveat\b|<command-name\b|<command-message\b)/i;
const cleanTitle=text=>String(text??'').replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi,'').replace(/<USER_SETTINGS>[\s\S]*?<\/USER_SETTINGS>/gi,'').replace(/<\/?(?:USER_REQUEST|task)>/gi,'').replace(/\s+/g,' ').trim().slice(0,72);
const cleanUserText=text=>String(text??'').replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi,'').replace(/<USER_SETTINGS>[\s\S]*?<\/USER_SETTINGS>/gi,'').replace(/<\/?USER_REQUEST>/gi,'').trim();
const isBoilerplateUser=text=>BOILERPLATE_USER.test(String(text??'').trim());
const isoTime=value=>{if(typeof value==='string'&&value)return value;if(typeof value==='number'&&Number.isFinite(value)&&value>0)return new Date(value>1e12?value:value*1000).toISOString();return '';};

function vscodeStorageBases(){
 const home=os.homedir(),out=[];
 if(process.env.APPDATA)out.push(path.join(process.env.APPDATA,'Code','User','globalStorage'),path.join(process.env.APPDATA,'Cursor','User','globalStorage'));
 if(process.platform==='darwin')out.push(path.join(home,'Library','Application Support','Code','User','globalStorage'));
 if(process.platform==='linux')out.push(path.join(home,'.config','Code','User','globalStorage'));
 return [...new Set(out)];
}

export function defaultImportRoots(){
 const home=os.homedir();
 const codex=process.env.CODEX_HOME||path.join(home,'.codex');
 const claude=process.env.CLAUDE_CONFIG_DIR||path.join(home,'.claude');
 const antigravity=process.env.ANTIGRAVITY_BRAIN_DIR||path.join(home,'.gemini','antigravity','brain');
 const gemini=process.env.GEMINI_CLI_HOME?path.join(process.env.GEMINI_CLI_HOME,'tmp'):path.join(home,'.gemini','tmp');
 const opencodeDirs=process.env.OPENCODE_DATA_DIR
  ?[process.env.OPENCODE_DATA_DIR]
  :[path.join(home,'.local','share','opencode'),...(process.env.LOCALAPPDATA?[path.join(process.env.LOCALAPPDATA,'opencode')]:[]),...(process.platform==='darwin'?[path.join(home,'Library','Application Support','opencode')]:[])];
 const clineDirs=process.env.CLINE_TASKS_DIR
  ?[process.env.CLINE_TASKS_DIR]
  :vscodeStorageBases().flatMap(base=>[path.join(base,'saoudrizwan.claude-dev','tasks'),path.join(base,'rooveterinaryinc.roo-cline','tasks')]);
 const roots=[
  {provider:'codex',path:path.join(codex,'sessions')},
  {provider:'codex',path:path.join(codex,'archived_sessions')},
  {provider:'claude',path:path.join(claude,'projects')},
  ...[...new Set(opencodeDirs)].map(p=>({provider:'opencode',path:p})),
  {provider:'antigravity',path:antigravity},
  {provider:'gemini',path:gemini},
  ...[...new Set(clineDirs)].map(p=>({provider:'cline',path:p})),
 ];
 return roots;
}

function pickBestTitle(messages,fallback='导入会话'){
 let first='';
 for(const m of messages){
  if(m.role!=='user')continue;
  const raw=m.blocks.filter(b=>b.kind==='text').map(b=>b.text).join(' ').trim();
  if(!raw)continue;
  if(!first)first=raw;
  if(!isBoilerplateUser(raw)){const t=cleanTitle(raw);if(t)return t;}
 }
 return cleanTitle(first)||fallback;
}

/** Discovery reads bounded metadata only. IDs resolve exclusively to regular files under known roots. */
export class ImportSources{
 constructor(roots=defaultImportRoots()){this.roots=roots;this.files=new Map();}
 async scan(){
  const files=[],warnings=[],seenIds=new Set();let visited=0;
  const pushRow=row=>{if(!seenIds.has(row.id)){seenIds.add(row.id);files.push(row);}};
  for(const spec of this.roots){
   let root;
   try{root=await fs.realpath(spec.path);}catch(e){if(e.code!=='ENOENT')warnings.push({provider:spec.provider,code:'ROOT_UNREADABLE'});continue;}
   if(spec.provider==='opencode'){
    const dbFile=path.join(root,'opencode.db');
    try{
     const lst=await fs.lstat(dbFile);
     if(!lst.isSymbolicLink()&&lst.isFile()){
      const real=await fs.realpath(dbFile);
      if(inside(root,real)){
       const stat=await fs.stat(real);
       const db=new DatabaseSync(real,{readOnly:true});
       try{
        const rows=db.prepare('SELECT id,directory,title,time_created,time_updated FROM session WHERE parent_id IS NULL ORDER BY time_updated DESC LIMIT 5000').all();
        for(const s of rows){
         if(typeof s.id!=='string'||!s.id)continue;
         const id=digest('opencode\0'+real+'\0'+s.id);
         pushRow({id,provider:'opencode',kind:'opencode-sqlite',root,file:real,sessionKey:s.id,sourceSessionId:s.id,cwd:typeof s.directory==='string'?s.directory:'',title:cleanTitle(s.title)||s.id.slice(0,72),sizeBytes:stat.size,modifiedAt:isoTime(s.time_updated)||isoTime(s.time_created)||stat.mtime.toISOString()});
        }
       }finally{db.close();}
      }
     }
    }catch(e){if(e.code!=='ENOENT')warnings.push({provider:'opencode',code:'DIRECTORY_UNREADABLE'});}
    continue;
   }
   if(spec.provider==='antigravity'){
    let entries;
    try{entries=await fs.readdir(root,{withFileTypes:true});}catch{warnings.push({provider:'antigravity',code:'DIRECTORY_UNREADABLE'});continue;}
    for(const e of entries){
     if(++visited>30000){warnings.push({code:'DISCOVERY_LIMIT'});break;}
     if(e.isSymbolicLink()||!e.isDirectory())continue;
     const logsDir=path.join(root,e.name,'.system_generated','logs');
     for(const name of ['transcript.jsonl','transcript_full.jsonl']){
      const candidate=path.join(logsDir,name);
      try{
       const lst=await fs.lstat(candidate);
       if(lst.isSymbolicLink()||!lst.isFile())continue;
       const real=await fs.realpath(candidate);
       if(!inside(root,real))continue;
       const stat=await fs.stat(real),id=digest('antigravity\0'+real);
       pushRow({id,provider:'antigravity',root,file:real,sourceSessionId:e.name,sizeBytes:stat.size,modifiedAt:stat.mtime.toISOString()});
       break;
      }catch{}
     }
    }
    continue;
   }
   if(spec.provider==='gemini'){
    let projects;
    try{projects=await fs.readdir(root,{withFileTypes:true});}catch{warnings.push({provider:'gemini',code:'DIRECTORY_UNREADABLE'});continue;}
    for(const p of projects){
     if(++visited>30000){warnings.push({code:'DISCOVERY_LIMIT'});break;}
     if(p.isSymbolicLink()||!p.isDirectory())continue;
     const chatsDir=path.join(root,p.name,'chats');
     let chatEntries;
     try{chatEntries=await fs.readdir(chatsDir,{withFileTypes:true});}catch{continue;}
     for(const c of chatEntries){
      if(++visited>30000){warnings.push({code:'DISCOVERY_LIMIT'});break;}
      if(c.isSymbolicLink()||!c.isFile()||!c.name.endsWith('.json'))continue;
      const file=path.join(chatsDir,c.name);
      try{
       const real=await fs.realpath(file);
       if(!inside(root,real))continue;
       const stat=await fs.stat(real),id=digest('gemini\0'+real);
       pushRow({id,provider:'gemini',root,file:real,sizeBytes:stat.size,modifiedAt:stat.mtime.toISOString()});
      }catch{}
     }
    }
    continue;
   }
   if(spec.provider==='cline'){
    let tasks;
    try{tasks=await fs.readdir(root,{withFileTypes:true});}catch{warnings.push({provider:'cline',code:'DIRECTORY_UNREADABLE'});continue;}
    for(const t of tasks){
     if(++visited>30000){warnings.push({code:'DISCOVERY_LIMIT'});break;}
     if(t.isSymbolicLink()||!t.isDirectory())continue;
     const file=path.join(root,t.name,'api_conversation_history.json');
     try{
      const lst=await fs.lstat(file);
      if(lst.isSymbolicLink()||!lst.isFile())continue;
      const real=await fs.realpath(file);
      if(!inside(root,real))continue;
      const stat=await fs.stat(real),id=digest('cline\0'+real);
      pushRow({id,provider:'cline',root,file:real,sourceSessionId:t.name,sizeBytes:stat.size,modifiedAt:stat.mtime.toISOString()});
     }catch{}
    }
    continue;
   }
   const walk=async(dir,depth)=>{
    if(depth>5)return;
    let entries;
    try{entries=await fs.readdir(dir,{withFileTypes:true});}catch{warnings.push({provider:spec.provider,code:'DIRECTORY_UNREADABLE'});return;}
    for(const e of entries){
     if(++visited>30000){warnings.push({code:'DISCOVERY_LIMIT'});return;}
     if(e.isSymbolicLink())continue;
     const file=path.join(dir,e.name);
     if(e.isDirectory()){if(!['subagents','node_modules','.git'].includes(e.name))await walk(file,depth+1);continue;}
     if(!e.isFile()||!e.name.endsWith('.jsonl'))continue;
     const real=await fs.realpath(file);if(!inside(root,real))continue;
     const stat=await fs.stat(real),id=digest(spec.provider+'\0'+real);
     pushRow({id,provider:spec.provider,root,file:real,sizeBytes:stat.size,modifiedAt:stat.mtime.toISOString()});
    }
   };
   await walk(root,0);
  }
  files.sort((a,b)=>b.modifiedAt.localeCompare(a.modifiedAt));
  this.files=new Map(files.map(f=>[f.id,f]));
  return{items:files,warnings};
 }
 async resolve(id){
  if(!/^[a-f0-9]{64}$/.test(id??''))importError('SOURCE_NOT_FOUND',404);
  if(!this.files.has(id))await this.scan();
  const row=this.files.get(id);if(!row)importError('SOURCE_NOT_FOUND',404);
  const real=await fs.realpath(row.file).catch(()=>null);
  if(!real||!inside(row.root,real)||real!==row.file||(await fs.lstat(row.file)).isSymbolicLink())importError('SOURCE_CHANGED',409);
  return row;
 }
 async metadata(row){
  if(row.kind==='opencode-sqlite'){
   return {id:row.id,provider:row.provider,sizeBytes:row.sizeBytes,modifiedAt:row.modifiedAt,title:row.title||row.sourceSessionId.slice(0,72),sourceSessionId:row.sourceSessionId,cwd:row.cwd||''};
  }
  let handle;
  try{
   handle=await fs.open(row.file,'r');
   // Discovery is bounded. Large JSON documents are parsed only on explicit
   // preview/import, never by parsing an incomplete prefix as a document.
   if((row.provider==='gemini'||row.provider==='cline')&&row.sizeBytes>2*1024*1024){
    const label=row.sourceSessionId||path.basename(row.file,'.json');
    return {id:row.id,provider:row.provider,sizeBytes:row.sizeBytes,modifiedAt:row.modifiedAt,
     title:label.slice(0,72),sourceSessionId:label,cwd:'',deferredMetadata:true};
   }
   const buffer=Buffer.alloc(Math.min(row.sizeBytes,2*1024*1024)),{bytesRead}=await handle.read(buffer,0,buffer.length,0);
   const text=buffer.subarray(0,bytesRead).toString('utf8');
   if(row.provider==='gemini'){
    const o=JSON.parse(text);
    const sourceSessionId=String(o?.sessionId??path.basename(row.file,'.json'));
    const cwd=typeof o?.cwd==='string'?o.cwd:'';
    let title='';
    for(const m of Array.isArray(o?.messages)?o.messages:[]){
     if(m?.type==='user'){
      const t=typeof m.content==='string'?m.content:Array.isArray(m.content)?m.content.filter(b=>typeof b==='string'||typeof b?.text==='string').map(b=>typeof b==='string'?b:b.text).join(' '):'';
      title=cleanTitle(t);if(title)break;
     }
    }
    return {id:row.id,provider:'gemini',sizeBytes:row.sizeBytes,modifiedAt:row.modifiedAt,title:title||path.basename(row.file,'.json').slice(0,72),sourceSessionId,cwd};
   }
   if(row.provider==='cline'){
    const arr=JSON.parse(text);
    let title='';
    for(const m of Array.isArray(arr)?arr:[]){
     if(m?.role==='user'){
      const t=typeof m.content==='string'?m.content:Array.isArray(m.content)?m.content.filter(b=>b?.type==='text'&&typeof b.text==='string').map(b=>b.text).join(' '):'';
      title=cleanTitle(t);if(title)break;
     }
    }
    return {id:row.id,provider:'cline',sizeBytes:row.sizeBytes,modifiedAt:row.modifiedAt,title:title||row.sourceSessionId.slice(0,72),sourceSessionId:row.sourceSessionId,cwd:''};
   }
   if(row.provider==='antigravity'){
    let title='',cwd='';
    for(const l of text.split('\n')){
     let o;try{o=JSON.parse(l);}catch{continue;}
     if(!cwd&&typeof o?.cwd==='string')cwd=o.cwd;
     if(!title&&o?.type==='USER_INPUT'&&typeof o.content==='string'){
      const cleaned=cleanTitle(o.content);
      if(cleaned){title=cleaned;break;}
     }
    }
    return {id:row.id,provider:'antigravity',sizeBytes:row.sizeBytes,modifiedAt:row.modifiedAt,title:title||row.sourceSessionId.slice(0,72),sourceSessionId:row.sourceSessionId,cwd};
   }
   let title='',fallbackTitle='',sourceSessionId='',cwd='';
   for(const l of text.split('\n')){
    let o;try{o=JSON.parse(l);}catch{continue;}
    if(row.provider==='codex'&&o.type==='session_meta'){sourceSessionId=o.payload?.id??o.payload?.session_id??'';cwd=o.payload?.cwd??'';}
    else if(row.provider==='claude'){sourceSessionId||=o.sessionId??'';cwd||=o.cwd??'';}
    const m=row.provider==='codex'&&o.type==='response_item'?o.payload:row.provider==='claude'&&o.type==='user'?o.message:null;
    if(!title&&m?.role==='user'){
     const raw=typeof m.content==='string'?m.content:m.content?.filter(b=>['text','input_text'].includes(b.type)).map(b=>b.text).join(' ');
     const cleaned=cleanTitle(raw);
     if(cleaned){
      if(!fallbackTitle)fallbackTitle=cleaned;
      if(!isBoilerplateUser(raw)){title=cleaned;if(sourceSessionId)break;}
     }
    }
   }
   return {id:row.id,provider:row.provider,sizeBytes:row.sizeBytes,modifiedAt:row.modifiedAt,title:title||fallbackTitle||path.basename(row.file,'.jsonl').slice(0,72),sourceSessionId,cwd};
  }catch{return{id:row.id,provider:row.provider,sizeBytes:row.sizeBytes,modifiedAt:row.modifiedAt,title:'读取失败',unreadable:true};}finally{await handle?.close();}
 }
}

/** Only transcript fields enter normalized history; config, request blobs and encrypted reasoning never do. */
function blocks(content,stats){
 if(typeof content==='string')return content.trim()?[{kind:'text',text:content}]:[];
 const out=[];
 for(const b of Array.isArray(content)?content:[]){
  if(typeof b==='string'){if(b.trim())out.push({kind:'text',text:b});continue;}
  if(!b||typeof b!=='object'){stats.unsupported++;continue;}
  if(['text','input_text','output_text'].includes(b.type)&&typeof b.text==='string')out.push({kind:'text',text:b.text});
  else if(b.type==='tool_use')out.push({kind:'tool-call',id:String(b.id??''),name:String(b.name??''),text:typeof b.input==='string'?b.input:JSON.stringify(b.input??{})});
  else if(b.type==='tool_result'){const inner=blocks(b.content,stats);out.push({kind:'tool-result',id:String(b.tool_use_id??''),isError:b.is_error===true,text:inner.map(x=>x.text??'['+x.kind+']').join('\n')});}
  else if(['thinking','redacted_thinking','reasoning'].includes(b.type))stats.reasoning++;
  else{stats.attachments++;out.push({kind:'attachment',mediaType:String(b.type??'unknown'),text:'[历史附件：'+String(b.type??'unknown')+'，未读取本地文件或远端资源]'});}
 }
 return out;
}

function readOpenCodeSnapshot(row,{maxBytes=512*1024*1024,maxHistoryBytes=64*1024*1024}={}){
 const db=new DatabaseSync(row.file,{readOnly:true});
 try{
  db.exec('BEGIN');
  // Reject over-budget source data before materialising any large records.
  let rawBytes=0;
  for(const table of ['message','part']){
   rawBytes+=db.prepare('SELECT COALESCE(SUM(length(CAST(data AS BLOB))),0) AS bytes FROM '+table+' WHERE session_id=?').get(row.sessionKey).bytes;
   if(rawBytes>maxBytes)importError('SOURCE_TOO_LARGE',413);
  }
  const session=db.prepare('SELECT id,directory,title,time_created,time_updated FROM session WHERE id=?').get(row.sessionKey);
  if(!session)importError('SOURCE_CHANGED',409);
  const msgs=db.prepare('SELECT id,time_created,data FROM message WHERE session_id=? ORDER BY time_created,id');
  const parts=db.prepare('SELECT id,message_id,time_created,data FROM part WHERE session_id=? ORDER BY time_created,id');
  const hash=createHash('sha256');
  let snapshotBytes=0;
  const consume=text=>{
   snapshotBytes+=Buffer.byteLength(text);
   if(snapshotBytes>maxBytes)importError('SOURCE_TOO_LARGE',413);
   hash.update(text);
  };
  // Keep the byte order of JSON.stringify({session,msgs,parts}) for receipts
  // made before 0.4.37, without holding either table as a JS array.
  consume('{"session":'+JSON.stringify(session));
  for(const [name,stmt] of [['msgs',msgs],['parts',parts]]){
   consume(',"'+name+'":[');
   let first=true;
   for(const value of stmt.iterate(row.sessionKey)){
    if(!first)consume(',');
    consume(JSON.stringify(value));first=false;
   }
   consume(']');
  }
  consume('}');
  const partRows=db.prepare('SELECT id,message_id,data FROM part WHERE session_id=? AND message_id IS NOT NULL ORDER BY message_id COLLATE BINARY,time_created,id').iterate(row.sessionKey);
  let part=partRows.next();
  function* partsFor(id){
   while(!part.done&&Buffer.compare(Buffer.from(part.value.message_id),Buffer.from(id))<0)part=partRows.next();
   while(!part.done&&part.value.message_id===id){
    yield part.value;
    part=partRows.next();
   }
  }
  const records=[],stats={metadata:0,reasoning:0,attachments:0,unsupported:0,offBranch:0};
  let historyBytes=0,line=0;
  // Merge by message ID, then restore source chronology before exposing it.
  const ordered=db.prepare('SELECT id,time_created,data,ROW_NUMBER() OVER (ORDER BY time_created,id) AS ordinal FROM message WHERE session_id=? ORDER BY id COLLATE BINARY');
  for(const m of ordered.iterate(row.sessionKey)){
   line=m.ordinal;
   let mData;try{mData=JSON.parse(m.data);}catch{stats.unsupported++;continue;}
   const role=mData?.role==='user'?'user':mData?.role==='assistant'?'assistant':null;
   if(!role){stats.metadata++;continue;}
   const b=[];
   for(const p of partsFor(m.id)){
    let pData;try{pData=JSON.parse(p.data);}catch{stats.unsupported++;continue;}
    if(pData?.type==='text'&&typeof pData.text==='string'){if(pData.text.trim())b.push({kind:'text',text:pData.text});}
    else if(pData?.type==='reasoning')stats.reasoning++;
    else if(pData?.type==='tool'){
     const callId=String(pData.callID??p.id),name=String(pData.tool??'tool'),st=pData.state??{};
     b.push({kind:'tool-call',id:callId,name,text:typeof st.input==='string'?st.input:JSON.stringify(st.input??{})});
     if(st.output!==undefined||st.error!==undefined){
      const outText=typeof st.output==='string'?st.output:st.output!==undefined?JSON.stringify(st.output):String(st.error??'');
      b.push({kind:'tool-result',id:callId,isError:st.status==='error'||st.error!==undefined,text:outText});
     }
    }else if(['step-start','step-finish','patch','snapshot','compaction'].includes(pData?.type))stats.metadata++;
    else if(['file','image','audio','video'].includes(pData?.type)){stats.attachments++;b.push({kind:'attachment',mediaType:String(pData.type),text:'[历史附件：'+String(pData.type)+'，未读取本地文件或远端资源]'});}
    else stats.unsupported++;
   }
   if(!b.length)continue;
   const item={sourceId:String(m.id),line,time:isoTime(m.time_created),role,blocks:b};
   historyBytes+=Buffer.byteLength(JSON.stringify(item));
   if(historyBytes>maxHistoryBytes)importError('HISTORY_TOO_LARGE',413);
   records.push(item);
  }
  if(!records.length)importError('NO_MESSAGES');
  records.sort((a,b)=>a.line-b.line);
  const title=cleanTitle(session.title)||pickBestTitle(records);
  return{version:1,provider:'opencode',sourceId:row.id,sourceSessionId:session.id,cwd:typeof session.directory==='string'?session.directory:'',startedAt:isoTime(session.time_created),title,fingerprint:hash.digest('hex'),snapshotBytes,completeBytes:snapshotBytes,incompleteTailBytes:0,stats,messages:records};
 }finally{db.close();}
}

async function readJsonFileSnapshot(row,{maxBytes=512*1024*1024,maxHistoryBytes=64*1024*1024}={}){
 const handle=await fs.open(row.file,'r');
 let raw;
 try{
  const before=await handle.stat();
  if(!before.isFile())importError('NOT_REGULAR_FILE');
  if(before.size>maxBytes)importError('SOURCE_TOO_LARGE',413);
  raw=await handle.readFile();
  const after=await handle.stat();
  if(after.size<before.size||after.ino!==before.ino)importError('SOURCE_CHANGED',409);
 }finally{await handle.close();}
 const hash=digest(raw),snapshotBytes=raw.length;
 let parsed;try{parsed=JSON.parse(raw.toString('utf8'));}catch{importError('INVALID_JSON_LINE_1');}
 const records=[],stats={metadata:0,reasoning:0,attachments:0,unsupported:0,offBranch:0};
 let historyBytes=0;
 const pushItem=(role,b,sourceId,line,time)=>{
  if(!b.length)return;
  const item={sourceId:String(sourceId),line,time:isoTime(time),role,blocks:b};
  historyBytes+=Buffer.byteLength(JSON.stringify(item));
  if(historyBytes>maxHistoryBytes)importError('HISTORY_TOO_LARGE',413);
  records.push(item);
 };
 if(row.provider==='gemini'){
  if(!parsed||typeof parsed!=='object'||!Array.isArray(parsed.messages))importError('INVALID_RECORD');
  const sourceSessionId=String(parsed.sessionId??path.basename(row.file,'.json'));
  const cwd=typeof parsed.cwd==='string'?parsed.cwd:'';
  const startedAt=isoTime(parsed.startTime);
  parsed.messages.forEach((m,i)=>{
   if(!m||typeof m!=='object'){stats.unsupported++;return;}
   if(m.type==='user'){pushItem('user',blocks(m.content,stats),m.id??`msg-${i+1}`,i+1,m.timestamp);}
   else if(['gemini','model','assistant'].includes(m.type)){
    if(Array.isArray(m.thoughts)&&m.thoughts.length)stats.reasoning+=m.thoughts.length;
    const b=blocks(m.content,stats);
    for(const tc of Array.isArray(m.toolCalls)?m.toolCalls:[]){
     const id=String(tc.id??`tc-${i+1}`);
     b.push({kind:'tool-call',id,name:String(tc.name??'tool'),text:typeof tc.args==='string'?tc.args:JSON.stringify(tc.args??{})});
     if(tc.result!==undefined){
      const resText=typeof tc.result==='string'?tc.result:JSON.stringify(tc.result);
      b.push({kind:'tool-result',id,isError:tc.status==='error',text:resText});
     }
    }
    pushItem('assistant',b,m.id??`msg-${i+1}`,i+1,m.timestamp);
   }else stats.metadata++;
  });
  if(!sourceSessionId)importError('SOURCE_ID_MISSING');
  if(!records.length)importError('NO_MESSAGES');
  return{version:1,provider:'gemini',sourceId:row.id,sourceSessionId,cwd,startedAt,title:pickBestTitle(records),fingerprint:hash,snapshotBytes,completeBytes:snapshotBytes,incompleteTailBytes:0,stats,messages:records};
 }
 // cline / roo
 if(!Array.isArray(parsed))importError('INVALID_RECORD');
 parsed.forEach((m,i)=>{
  if(!m||typeof m!=='object'){stats.unsupported++;return;}
  if(!['user','assistant'].includes(m.role)){stats.metadata++;return;}
  pushItem(m.role,blocks(m.content,stats),`msg-${i+1}`,i+1,m.ts??m.timestamp??'');
 });
 const sourceSessionId=String(row.sourceSessionId??path.basename(path.dirname(row.file)));
 if(!sourceSessionId)importError('SOURCE_ID_MISSING');
 if(!records.length)importError('NO_MESSAGES');
 return{version:1,provider:'cline',sourceId:row.id,sourceSessionId,cwd:'',startedAt:'',title:pickBestTitle(records),fingerprint:hash,snapshotBytes,completeBytes:snapshotBytes,incompleteTailBytes:0,stats,messages:records};
}

export async function readImportSnapshot(row,{maxBytes=512*1024*1024,maxHistoryBytes=64*1024*1024}={}){
 if(row.kind==='opencode-sqlite')return readOpenCodeSnapshot(row,{maxBytes,maxHistoryBytes});
 if(row.provider==='gemini'||row.provider==='cline')return readJsonFileSnapshot(row,{maxBytes,maxHistoryBytes});
 const handle=await fs.open(row.file,'r');let snapshotBytes=0,tail=Buffer.alloc(0),lineNumber=0,completeBytes=0,historyBytes=0;const hash=createHash('sha256'),records=[],nodes=new Map(),stats={metadata:0,reasoning:0,attachments:0,unsupported:0,offBranch:0},meta={sourceSessionId:row.provider==='antigravity'?String(row.sourceSessionId??''):'',cwd:'',startedAt:''};let leaf=null;
 const add=(o,role,content,id)=>{const b=blocks(content,stats);if(!b.length)return;const item={sourceId:String(id??'line-'+lineNumber),line:lineNumber,time:String(o.timestamp??o.created_at??''),role,blocks:b};historyBytes+=Buffer.byteLength(JSON.stringify(item));if(historyBytes>maxHistoryBytes)importError('HISTORY_TOO_LARGE',413);records.push(item);};
 const parse=line=>{lineNumber++;let o;try{o=JSON.parse(line.toString('utf8'));}catch{importError('INVALID_JSON_LINE_'+lineNumber);}if(!o||typeof o!=='object')importError('INVALID_RECORD');
  if(row.provider==='codex'){const p=o.payload;if(o.type==='session_meta'){meta.sourceSessionId=String(p?.id??p?.session_id??'');meta.cwd=String(p?.cwd??'');meta.startedAt=String(o.timestamp??'');return;}
   if(o.type==='response_item'&&p){if(p.type==='message'&&['user','assistant'].includes(p.role))add(o,p.role,p.content,p.id);
    else if(['function_call','custom_tool_call'].includes(p.type))add(o,'assistant',[{type:'tool_use',id:p.call_id,name:p.name,input:p.arguments??p.input??''}],p.id??p.call_id);
    else if(['function_call_output','custom_tool_call_output'].includes(p.type))add(o,'assistant',[{type:'tool_result',tool_use_id:p.call_id,content:typeof p.output==='string'?p.output:JSON.stringify(p.output??'')}],p.id??p.call_id);
    else if(p.type==='web_search_call')add(o,'assistant',[{type:'tool_use',id:p.id??`ws-${lineNumber}`,name:'web_search',input:p.action??p.query??{}}],p.id??`ws-${lineNumber}`);
    else if(p.type==='reasoning')stats.reasoning++;
    else if(p.type==='additional_tools'||p.type==='message'&&['system','developer'].includes(p.role))stats.metadata++;
    else stats.unsupported++;
   }else if(o.type==='compacted'&&typeof p?.message==='string')add(o,'assistant','[来源压缩摘要]\n'+p.message,'compacted-'+lineNumber);else stats.metadata++;
  }else if(row.provider==='antigravity'){
   meta.startedAt||=isoTime(o.created_at);
   if(!meta.cwd&&typeof o.cwd==='string')meta.cwd=o.cwd;
   const sid=o.step_index!==undefined?`step-${o.step_index}`:`line-${lineNumber}`;
   if(o.type==='USER_INPUT'){
    const b=[];
    const txt=cleanUserText(o.content??'');
    if(txt)b.push({kind:'text',text:txt});
    for(const med of Array.isArray(o.media)?o.media:[]){stats.attachments++;b.push({kind:'attachment',mediaType:String(med?.mime_type??med?.type??'media'),text:'[历史附件：'+String(med?.mime_type??med?.type??'media')+'，未读取本地文件或远端资源]'});}
    if(b.length){const item={sourceId:sid,line:lineNumber,time:isoTime(o.created_at),role:'user',blocks:b};historyBytes+=Buffer.byteLength(JSON.stringify(item));if(historyBytes>maxHistoryBytes)importError('HISTORY_TOO_LARGE',413);records.push(item);}
   }else if(o.type==='PLANNER_RESPONSE'){
    if(o.thinking)stats.reasoning++;
    const b=[];
    for(const tc of Array.isArray(o.tool_calls)?o.tool_calls:[]){b.push({kind:'tool-call',id:String(tc.id??sid),name:String(tc.name??'tool'),text:typeof tc.args==='string'?tc.args:JSON.stringify(tc.args??{})});}
    if(typeof o.content==='string'&&o.content.trim())b.push({kind:'text',text:o.content});
    if(b.length){const item={sourceId:sid,line:lineNumber,time:isoTime(o.created_at),role:'assistant',blocks:b};historyBytes+=Buffer.byteLength(JSON.stringify(item));if(historyBytes>maxHistoryBytes)importError('HISTORY_TOO_LARGE',413);records.push(item);}
   }else if(o.type==='GENERIC'&&typeof o.content==='string'&&o.content.trim()){
    const item={sourceId:sid,line:lineNumber,time:isoTime(o.created_at),role:'assistant',blocks:[{kind:'tool-result',id:sid,isError:o.status==='ERROR',text:o.content}]};
    historyBytes+=Buffer.byteLength(JSON.stringify(item));if(historyBytes>maxHistoryBytes)importError('HISTORY_TOO_LARGE',413);records.push(item);
   }else if(o.type==='ERROR_MESSAGE'&&typeof o.content==='string'&&o.content.trim()){
    add(o,'assistant','[历史错误] '+o.content,sid);
   }else stats.metadata++;
  }else{
   meta.sourceSessionId||=String(o.sessionId??'');meta.cwd||=String(o.cwd??'');meta.startedAt||=String(o.timestamp??'');
   if(o.uuid&&!o.isSidechain){if(nodes.has(o.uuid))importError('DUPLICATE_SOURCE_ID');nodes.set(o.uuid,{parent:o.parentUuid??null,line:lineNumber});if(['user','assistant'].includes(o.type))leaf=o.uuid;}
   if(o.isSidechain){stats.offBranch++;return;}if(['user','assistant'].includes(o.type)&&o.message){if(!['user','assistant'].includes(o.message.role??o.type))importError('INVALID_ROLE');add(o,o.message.role??o.type,o.message.content,o.uuid);}
   else stats.metadata++;
  }};
 try{const before=await handle.stat();if(!before.isFile())importError('NOT_REGULAR_FILE');snapshotBytes=before.size;if(snapshotBytes>maxBytes)importError('SOURCE_TOO_LARGE',413);let offset=0;
  while(offset<snapshotBytes){const b=Buffer.alloc(Math.min(256*1024,snapshotBytes-offset)),{bytesRead}=await handle.read(b,0,b.length,offset);if(!bytesRead)importError('SOURCE_CHANGED',409);offset+=bytesRead;hash.update(b.subarray(0,bytesRead));tail=Buffer.concat([tail,b.subarray(0,bytesRead)]);let start=0,end;
   while((end=tail.indexOf(10,start))>=0){const line=tail.subarray(start,end);completeBytes+=end-start+1;if(line.toString('utf8').trim())parse(line);start=end+1;}tail=tail.subarray(start);if(tail.length>16*1024*1024)importError('LINE_TOO_LARGE',413);
  }
  if(tail.length){let complete=false;try{JSON.parse(tail.toString('utf8'));complete=true;}catch{}if(complete){parse(tail);completeBytes+=tail.length;tail=Buffer.alloc(0);}}
  const after=await handle.stat();if(after.size<snapshotBytes||after.ino!==before.ino)importError('SOURCE_CHANGED',409);
 }finally{await handle.close();}
 let messages=records;
 if(row.provider==='claude'&&leaf){const chain=new Set(),seen=new Set();let current=leaf;while(current&&nodes.has(current)){if(seen.has(current))importError('SOURCE_BRANCH_CYCLE');seen.add(current);const n=nodes.get(current);chain.add(n.line);current=n.parent;}
  messages=records.filter(r=>chain.has(r.line));stats.offBranch+=records.length-messages.length;
 }
 if(!meta.sourceSessionId)importError('SOURCE_ID_MISSING');if(!messages.length)importError('NO_MESSAGES');const title=pickBestTitle(messages);
 return{version:1,provider:row.provider,sourceId:row.id,...meta,title,fingerprint:hash.digest('hex'),snapshotBytes,completeBytes,incompleteTailBytes:tail.length,stats,messages};
}

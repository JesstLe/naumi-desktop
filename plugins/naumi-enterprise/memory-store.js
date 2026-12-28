import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {assertPublicText,memoryKinds} from './employee-store.js';

export const MEMORY_KINDS=memoryKinds;
export const MEMORY_SCOPES=['user','workspace','bot'];
export const EXTRACT_MODES=['auto','candidate'];

const PRIVATE_KEY_RE=/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/iu;
const TEMP_PHRASE_RE=/(?:这一次|这次|本次|暂时|仅此|临时|先这样|以下是|引用|他说|她说|just this once|for now|temporarily)/iu;
const CONTROL_CHAR=/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;
const DIRECTIONAL_CHAR=/[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu;

const fail=code=>{throw Error(code);};
const clone=v=>structuredClone(v);
const canonicalJson=value=>JSON.stringify(value,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v);

export function cleanMemoryText(input){
  return String(input??'')
    .replace(CONTROL_CHAR,'')
    .replace(DIRECTIONAL_CHAR,'')
    .replace(/\s+/gu,' ')
    .trim();
}

export function assertSafeMemoryText(value){
  const text=String(value??'');
  assertPublicText(text);
  if(PRIVATE_KEY_RE.test(text))fail('MEM_SECRET_PATTERN');
}

export function normalizeWorkspacePath(cwd){
  const resolved=path.resolve(String(cwd??''));
  return process.platform==='win32'?resolved.toLowerCase():resolved;
}

export function workspaceScopeKey(cwd){
  if(!cwd||typeof cwd!=='string'||!cwd.trim())return null;
  const norm=normalizeWorkspacePath(cwd);
  return 'ws:'+createHash('sha256').update(norm).digest('hex').slice(0,24);
}

export function workspaceDisplayName(cwd){
  if(!cwd||typeof cwd!=='string')return '工作区';
  const base=path.basename(path.resolve(cwd));
  return base||cwd;
}

export function normalizeForDedup(text){
  return cleanMemoryText(text).toLocaleLowerCase().replace(/[。！!？?，,.;；:："'“”‘’`]/gu,'').trim();
}

/**
 * Parse explicit standalone user remember / forget commands.
 * Rejects multi-line pastes, quoted third-party statements, temporary requests, and secrets.
 */
export function parseExplicitMemoryInstruction(rawText){
  const text=String(rawText??'').trim();
  if(!text||text.length>1000||/[\r\n]/.test(text)||TEMP_PHRASE_RE.test(text))return null;

  const forgetMatch=text.match(/^(?:忘记|忘掉)(?:我的|全局|工作区|本项目)?(?:记忆|偏好)[：:]\s*(.{1,500})$/u);
  if(forgetMatch){
    assertSafeMemoryText(text);
    return {action:'forget',targetScope:'auto',text:cleanMemoryText(forgetMatch[1])};
  }

  const globalMatch=text.match(/^(?:全局记住|记住关于我|记住我的(?:偏好|习惯|信息|背景))[：:]\s*(.{2,500})[。！!]?$/u);
  if(globalMatch){
    assertSafeMemoryText(text);
    const body=cleanMemoryText(globalMatch[1]);
    const kind=/(?:偏好|习惯)/u.test(text)?'preference':'fact';
    return {action:'remember',targetScope:'user',kind,text:body};
  }

  const wsMatch=text.match(/^(?:(?:在本工作区|工作区|本项目|当前项目|这个项目)记住|记住(?:本项目|当前项目|这个项目))[：:]\s*(.{2,500})[。！!]?$/u);
  if(wsMatch){
    assertSafeMemoryText(text);
    const body=cleanMemoryText(wsMatch[1]);
    const kind=/(?:流程|规范|步骤|必须|发布前|提交前|测试|构建|检查|规则|命令|执行)/u.test(body)?'procedure':'fact';
    return {action:'remember',targetScope:'workspace',kind,text:body};
  }

  const genericMatch=text.match(/^记住(?:一下)?[：:]\s*(.{2,500})[。！!]?$/u);
  if(genericMatch){
    assertSafeMemoryText(text);
    const body=cleanMemoryText(genericMatch[1]);
    const looksProject=/(?:本项目|这个项目|当前项目|仓库|目录|端口|命令|接口|脚本|分支|工作区|repo|project|workspace|build|test)/iu.test(body);
    return {
      action:'remember',
      targetScope:looksProject?'workspace':'user',
      kind:/(?:以后|偏好|习惯|喜欢|不要|尽量|默认|输出|汇报|语气|格式)/u.test(body)?'preference':'fact',
      text:body,
    };
  }

  return null;
}

const sourceSchema=z.object({
  kind:z.enum(['owner','user','auto','proposal','agent','move']),
  sessionId:z.string().max(200).optional(),
  messageId:z.string().max(200).optional(),
  quote:z.string().max(2000).optional(),
  note:z.string().max(500).optional(),
}).strict();

const createSchema=z.object({
  scope:z.enum(['user','workspace']),
  scopeId:z.string().min(1).max(200),
  kind:z.enum(MEMORY_KINDS).default('fact'),
  text:z.string().trim().min(1).max(4000),
  status:z.enum(['active','candidate']).default('active'),
  pinned:z.boolean().default(false),
  operationId:z.string().min(1).max(200).optional(),
}).strict();

const updateSchema=z.object({
  id:z.string().min(1).max(200),
  expectedRevision:z.number().int().positive(),
  operationId:z.string().min(1).max(200).optional(),
  patch:z.object({
    kind:z.enum(MEMORY_KINDS).optional(),
    text:z.string().trim().min(1).max(4000).optional(),
    status:z.enum(['active','candidate','rejected','deleted']).optional(),
    pinned:z.boolean().optional(),
  }).strict(),
}).strict();

const settingsPatchSchema=z.object({
  enabled:z.boolean().optional(),
  autoExtract:z.boolean().optional(),
  extractMode:z.enum(EXTRACT_MODES).optional(),
}).strict();

const DEFAULT_SETTINGS=Object.freeze({enabled:true,autoExtract:true,extractMode:'auto'});

/**
 * Local-only SQLite store for Global (`user`) and Workspace (`workspace`) memory layers,
 * memory settings, and per-Bot global-inheritance preferences.
 * Bot-owned memory remains exclusively in EmployeeStore (`employees.sqlite`).
 */
export class MemoryStore{
  constructor(file,{clock=()=>new Date()}={}){
    this.file=file;
    this.clock=clock;
    this.closed=false;
    if(file!==':memory:'){
      fs.mkdirSync(path.dirname(file),{recursive:true});
      for(const suffix of ['','-wal','-shm']){
        const p=file+suffix;
        if(fs.existsSync(p)&&(fs.lstatSync(p).isSymbolicLink()||!fs.statSync(p).isFile()))fail('MEM_STORAGE_LINK');
      }
    }
    try{
      this.db=new DatabaseSync(file);
      this.db.exec('PRAGMA busy_timeout=3000;');
      const ver=this.db.prepare('PRAGMA user_version').get().user_version;
      if(ver!==0&&ver!==1)fail('MEM_SCHEMA_UNSUPPORTED');
      if(ver===0&&this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().length)fail('MEM_SCHEMA_UNSUPPORTED');
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS workspaces(scope_key TEXT PRIMARY KEY, path TEXT NOT NULL, label TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS bot_preferences(bot_id TEXT PRIMARY KEY, inherit_global INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS memories(
          id TEXT PRIMARY KEY,
          scope TEXT NOT NULL CHECK(scope IN ('user','workspace')),
          scope_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          text TEXT NOT NULL,
          status TEXT NOT NULL,
          pinned INTEGER NOT NULL DEFAULT 0,
          revision INTEGER NOT NULL,
          source_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_memories_scope ON memories(scope, scope_id, status);
        CREATE TABLE IF NOT EXISTS events(
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          memory_id TEXT NOT NULL,
          scope TEXT NOT NULL,
          scope_id TEXT NOT NULL,
          action TEXT NOT NULL,
          revision INTEGER NOT NULL,
          json TEXT NOT NULL,
          occurred_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS operations(
          operation_id TEXT PRIMARY KEY,
          digest TEXT NOT NULL,
          result TEXT NOT NULL
        );
        PRAGMA user_version=1;
        COMMIT;`);
      if(this.db.prepare('PRAGMA quick_check').get().quick_check!=='ok')fail('MEM_STORAGE_CORRUPT');
      if(file!==':memory:'){
        try{fs.chmodSync(file,0o600);}catch{}
        for(const suffix of ['-wal','-shm'])if(fs.existsSync(file+suffix))try{fs.chmodSync(file+suffix,0o600);}catch{}
      }
    }catch(error){
      this.db?.close();
      throw Error(/^MEM_/.test(error.message)?error.message:'MEM_STORAGE_UNAVAILABLE',{cause:error});
    }
  }

  ready(){if(this.closed)fail('MEM_STORE_CLOSED');}
  now(){return this.clock().toISOString();}

  rowToMemory(row){
    if(!row)return null;
    return {
      id:row.id,
      scope:row.scope,
      scopeId:row.scope_id,
      kind:row.kind,
      text:row.text,
      status:row.status,
      pinned:Boolean(row.pinned),
      revision:row.revision,
      source:JSON.parse(row.source_json),
      createdAt:row.created_at,
      updatedAt:row.updated_at,
    };
  }

  getSettings(){
    this.ready();
    const row=this.db.prepare("SELECT value FROM settings WHERE key='config'").get();
    if(!row)return {...DEFAULT_SETTINGS};
    try{
      const parsed=JSON.parse(row.value);
      return {
        enabled:typeof parsed?.enabled==='boolean'?parsed.enabled:DEFAULT_SETTINGS.enabled,
        autoExtract:typeof parsed?.autoExtract==='boolean'?parsed.autoExtract:DEFAULT_SETTINGS.autoExtract,
        extractMode:EXTRACT_MODES.includes(parsed?.extractMode)?parsed.extractMode:DEFAULT_SETTINGS.extractMode,
      };
    }catch{
      return {...DEFAULT_SETTINGS};
    }
  }

  updateSettings(patch){
    this.ready();
    const clean=settingsPatchSchema.parse(patch);
    const next={...this.getSettings(),...clean};
    this.db.prepare("INSERT INTO settings(key,value) VALUES('config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(JSON.stringify(next));
    return next;
  }

  getBotInheritGlobal(botId){
    this.ready();
    if(!botId)return true;
    const row=this.db.prepare('SELECT inherit_global FROM bot_preferences WHERE bot_id=?').get(botId);
    return row?Boolean(row.inherit_global):true;
  }

  setBotInheritGlobal(botId,inheritGlobal){
    this.ready();
    z.string().min(1).max(200).parse(botId);
    const flag=Boolean(inheritGlobal)?1:0;
    this.db.prepare('INSERT INTO bot_preferences(bot_id,inherit_global,updated_at) VALUES(?,?,?) ON CONFLICT(bot_id) DO UPDATE SET inherit_global=excluded.inherit_global,updated_at=excluded.updated_at')
      .run(botId,flag,this.now());
    return {botId,inheritGlobal:Boolean(flag)};
  }

  registerWorkspace(cwd,label){
    this.ready();
    const scopeKey=workspaceScopeKey(cwd);
    if(!scopeKey)return null;
    const resolved=path.resolve(cwd);
    const display=cleanMemoryText(label||workspaceDisplayName(resolved))||'工作区';
    this.db.prepare('INSERT INTO workspaces(scope_key,path,label,updated_at) VALUES(?,?,?,?) ON CONFLICT(scope_key) DO UPDATE SET path=excluded.path,label=excluded.label,updated_at=excluded.updated_at')
      .run(scopeKey,resolved,display,this.now());
    return {scopeId:scopeKey,path:resolved,label:display};
  }

  workspaceByKey(scopeId){
    this.ready();
    const row=this.db.prepare('SELECT scope_key,path,label,updated_at FROM workspaces WHERE scope_key=?').get(scopeId);
    return row?{scopeId:row.scope_key,path:row.path,label:row.label,updatedAt:row.updated_at}:null;
  }

  listWorkspaces(){
    this.ready();
    const rows=this.db.prepare('SELECT scope_key,path,label,updated_at FROM workspaces ORDER BY updated_at DESC, label ASC').all();
    const counts=new Map();
    for(const r of this.db.prepare("SELECT scope_id, status, count(*) AS n FROM memories WHERE scope='workspace' AND status IN ('active','candidate') GROUP BY scope_id, status").all()){
      const c=counts.get(r.scope_id)??{active:0,candidate:0};
      c[r.status]=r.n;
      counts.set(r.scope_id,c);
    }
    return rows.map(r=>({
      scopeId:r.scope_key,
      path:r.path,
      label:r.label,
      updatedAt:r.updated_at,
      activeCount:counts.get(r.scope_key)?.active??0,
      candidateCount:counts.get(r.scope_key)?.candidate??0,
    }));
  }

  get(id){
    this.ready();
    return this.rowToMemory(this.db.prepare('SELECT * FROM memories WHERE id=?').get(id));
  }

  hasDuplicate(scope,scopeId,text){
    this.ready();
    const norm=normalizeForDedup(text);
    if(!norm)return true;
    const rows=this.db.prepare("SELECT text FROM memories WHERE scope=? AND scope_id=? AND status IN ('active','candidate')").all(scope,scopeId);
    for(const row of rows){
      const existing=normalizeForDedup(row.text);
      if(!existing)continue;
      if(existing===norm)return true;
      if(norm.length>=8&&existing.length>=8&&(existing.includes(norm)||norm.includes(existing)))return true;
    }
    return false;
  }

  mutate(operationId,action,payload,actor,fn){
    this.ready();
    z.string().min(1).max(200).parse(operationId);
    const parsedActor=sourceSchema.parse(actor);
    if(parsedActor.quote)assertSafeMemoryText(parsedActor.quote);
    const digest=createHash('sha256').update(canonicalJson({action,payload,actor:parsedActor})).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const prev=this.db.prepare('SELECT digest,result FROM operations WHERE operation_id=?').get(operationId);
      if(prev){
        if(prev.digest!==digest)fail('MEM_IDEMPOTENCY_CONFLICT');
        this.db.exec('COMMIT');
        return JSON.parse(prev.result);
      }
      const result=fn(parsedActor);
      this.db.prepare('INSERT INTO operations(operation_id,digest,result) VALUES(?,?,?)').run(operationId,digest,JSON.stringify(result));
      this.db.exec('COMMIT');
      return clone(result);
    }catch(error){
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  recordEvent(mem,action,actor){
    const occurredAt=this.now();
    this.db.prepare('INSERT INTO events(memory_id,scope,scope_id,action,revision,json,occurred_at) VALUES(?,?,?,?,?,?,?)')
      .run(mem.id,mem.scope,mem.scopeId,action,mem.revision,JSON.stringify({action,actor,value:mem}),occurredAt);
  }

  create(input,actor={kind:'owner'}){
    const parsed=createSchema.parse(input);
    const op=parsed.operationId||`mem-create-${randomUUID()}`;
    const text=cleanMemoryText(parsed.text);
    if(!text)fail('MEM_EMPTY_TEXT');
    assertSafeMemoryText(text);
    const scopeId=parsed.scope==='user'?'user':parsed.scopeId;
    return this.mutate(op,'memory_create',{...parsed,operationId:op,scopeId,text},actor,safeActor=>{
      const count=this.db.prepare('SELECT count(*) AS n FROM memories WHERE scope=? AND scope_id=?').get(parsed.scope,scopeId).n;
      if(count>=5000)fail('MEM_CAPACITY');
      const now=this.now();
      const item={
        id:'mem-'+randomUUID(),
        scope:parsed.scope,
        scopeId,
        kind:parsed.kind,
        text,
        status:parsed.status,
        pinned:parsed.pinned,
        revision:1,
        source:safeActor,
        createdAt:now,
        updatedAt:now,
      };
      this.db.prepare('INSERT INTO memories(id,scope,scope_id,kind,text,status,pinned,revision,source_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(item.id,item.scope,item.scopeId,item.kind,item.text,item.status,item.pinned?1:0,item.revision,JSON.stringify(item.source),item.createdAt,item.updatedAt);
      this.recordEvent(item,'memory_create',safeActor);
      return item;
    });
  }

  update(input,actor={kind:'owner'}){
    const parsed=updateSchema.parse(input);
    const op=parsed.operationId||`mem-update-${randomUUID()}`;
    if(!Object.keys(parsed.patch).length)fail('MEM_EMPTY_PATCH');
    if(parsed.patch.text!==undefined){
      const cleaned=cleanMemoryText(parsed.patch.text);
      if(!cleaned)fail('MEM_EMPTY_TEXT');
      assertSafeMemoryText(cleaned);
      parsed.patch.text=cleaned;
    }
    return this.mutate(op,'memory_update',{...parsed,operationId:op},actor,safeActor=>{
      const existing=this.get(parsed.id);
      if(!existing)fail('MEM_NOT_FOUND');
      if(existing.revision!==parsed.expectedRevision)fail('MEM_CONFLICT');
      if(existing.status==='deleted')fail('MEM_DELETED');
      const next={
        ...existing,
        ...parsed.patch,
        revision:existing.revision+1,
        updatedAt:this.now(),
      };
      this.db.prepare('UPDATE memories SET kind=?, text=?, status=?, pinned=?, revision=?, updated_at=? WHERE id=?')
        .run(next.kind,next.text,next.status,next.pinned?1:0,next.revision,next.updatedAt,next.id);
      this.recordEvent(next,'memory_update',safeActor);
      return next;
    });
  }

  forget({id,expectedRevision,operationId},actor={kind:'owner'}){
    return this.update({id,expectedRevision,operationId,patch:{status:'deleted'}},actor);
  }

  list({scope,scopeId,status='active',kind='all',query='',offset=0,limit=50}={}){
    this.ready();
    z.enum(['user','workspace']).parse(scope);
    const targetId=scope==='user'?'user':z.string().min(1).max(200).parse(scopeId);
    z.enum(['active','candidate','rejected','deleted','all']).parse(status);
    z.enum([...MEMORY_KINDS,'all']).parse(kind);
    z.string().max(300).parse(query);
    z.number().int().min(0).max(5000).parse(offset);
    z.number().int().min(1).max(100).parse(limit);

    const rows=status==='all'
      ?this.db.prepare("SELECT * FROM memories WHERE scope=? AND scope_id=? AND status!='deleted'").all(scope,targetId)
      :this.db.prepare('SELECT * FROM memories WHERE scope=? AND scope_id=? AND status=?').all(scope,targetId,status);
    const q=query.trim().toLocaleLowerCase();
    const tokens=q?q.split(/\s+/u).filter(Boolean):[];
    return rows
      .map(r=>this.rowToMemory(r))
      .filter(m=>kind==='all'||m.kind===kind)
      .map(m=>({...m,_score:tokens.length?tokens.reduce((acc,t)=>acc+(m.text.toLocaleLowerCase().includes(t)?1:0),0):1}))
      .filter(m=>m._score>0)
      .sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b._score-a._score||b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id))
      .slice(offset,offset+limit)
      .map(({_score,...m})=>m);
  }

  counts(){
    this.ready();
    const rows=this.db.prepare("SELECT scope, status, count(*) AS n FROM memories WHERE status IN ('active','candidate') GROUP BY scope, status").all();
    const out={user:{active:0,candidate:0},workspace:{active:0,candidate:0}};
    for(const r of rows)if(out[r.scope])out[r.scope][r.status]=r.n;
    return out;
  }

  contextFor(scope,scopeId,{limit=10,maxChars=4200}={}){
    const items=this.list({scope,scopeId,status:'active',limit});
    if(!items.length)return [];
    const projected=items.map(m=>({id:m.id,kind:m.kind,text:m.text.slice(0,400)}));
    while(projected.length>0&&JSON.stringify(projected).length>maxChars)projected.pop();
    return projected;
  }

  close(){
    if(this.closed)return;
    this.closed=true;
    this.db.close();
  }
}

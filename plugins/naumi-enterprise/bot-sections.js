import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';

const MAX_SECTIONS=40;
const MAX_ITEMS_PER_SECTION=500;
const MAX_BODY_BYTES=16384;

const idStr=z.string().min(1).max(200);
const sectionName=z.string().trim().min(1).max(40);
const idList=z.array(idStr).max(MAX_ITEMS_PER_SECTION);

const sectionSchema=z.object({
  id:idStr,
  name:sectionName,
  collapsed:z.boolean().default(false),
  botIds:idList.default([]),
  roomIds:idList.default([]),
}).strict();

const storeSchema=z.object({
  version:z.literal(1),
  revision:z.number().int().nonnegative(),
  sections:z.array(sectionSchema).max(MAX_SECTIONS),
}).strict();

const commandSchema=z.discriminatedUnion('action',[
  z.object({
    action:z.literal('create'),
    name:sectionName,
    expectedRevision:z.number().int().nonnegative(),
    botIds:idList.optional(),
    roomIds:idList.optional(),
  }).strict(),
  z.object({
    action:z.literal('rename'),
    sectionId:idStr,
    name:sectionName,
    expectedRevision:z.number().int().nonnegative(),
  }).strict(),
  z.object({
    action:z.literal('toggle'),
    sectionId:idStr,
    collapsed:z.boolean(),
    expectedRevision:z.number().int().nonnegative(),
  }).strict(),
  z.object({
    action:z.literal('reorder'),
    sectionIds:z.array(idStr).min(1).max(MAX_SECTIONS),
    expectedRevision:z.number().int().nonnegative(),
  }).strict(),
  z.object({
    action:z.literal('assign'),
    sectionId:idStr.nullable(),
    botIds:idList.optional(),
    roomIds:idList.optional(),
    expectedRevision:z.number().int().nonnegative(),
  }).strict(),
  z.object({
    action:z.literal('delete'),
    sectionId:idStr,
    expectedRevision:z.number().int().nonnegative(),
  }).strict(),
]);

const fail=code=>{throw Error(code);};
const normName=name=>String(name??'').trim().toLocaleLowerCase();
const uniqueIds=list=>[...new Set((list??[]).filter(v=>typeof v==='string'&&v.trim()))];

function emptyState(){
  return {version:1,revision:0,sections:[]};
}

function assertNotSymlink(target){
  if(fs.existsSync(target)&&fs.lstatSync(target).isSymbolicLink())fail('BOT_SECTION_STORAGE_UNSAFE');
}

function cleanState(raw){
  const parsed=storeSchema.parse(raw);
  const seenBots=new Set(),seenRooms=new Set(),seenIds=new Set();
  const sections=[];
  for(const sec of parsed.sections){
    if(seenIds.has(sec.id))continue;
    seenIds.add(sec.id);
    const botIds=[];
    for(const id of uniqueIds(sec.botIds)){
      if(!seenBots.has(id)){seenBots.add(id);botIds.push(id);}
    }
    const roomIds=[];
    for(const id of uniqueIds(sec.roomIds)){
      if(!seenRooms.has(id)){seenRooms.add(id);roomIds.push(id);}
    }
    sections.push({
      id:sec.id,
      name:sec.name.trim(),
      collapsed:Boolean(sec.collapsed),
      botIds,
      roomIds,
    });
  }
  return {version:1,revision:parsed.revision,sections};
}

/**
 * Local-only durable store for Bot sidebar department/category sections.
 * Pure presentation grouping; never mutates Bot identities, workspaces, tasks, or group chats.
 */
export class BotSectionsStore{
  constructor(file){
    this.file=path.resolve(file);
    this.listeners=new Set();
    this.state=this.load();
  }

  subscribe(fn){
    this.listeners.add(fn);
    return()=>this.listeners.delete(fn);
  }

  notify(){
    for(const fn of this.listeners){
      try{fn(this.snapshot());}catch{}
    }
  }

  load(){
    try{
      assertNotSymlink(this.file);
      if(!fs.existsSync(this.file))return emptyState();
      const raw=JSON.parse(fs.readFileSync(this.file,'utf8'));
      return cleanState(raw);
    }catch(error){
      if(error?.message==='BOT_SECTION_STORAGE_UNSAFE')throw error;
      return emptyState();
    }
  }

  persist(next){
    const dir=path.dirname(this.file);
    fs.mkdirSync(dir,{recursive:true});
    assertNotSymlink(dir);
    assertNotSymlink(this.file);
    const temp=`${this.file}.${randomUUID()}.tmp`;
    try{
      fs.writeFileSync(temp,JSON.stringify(next,null,2)+'\n',{encoding:'utf8',mode:0o600,flag:'wx'});
      fs.renameSync(temp,this.file);
      try{fs.chmodSync(this.file,0o600);}catch{}
    }finally{
      if(fs.existsSync(temp))try{fs.unlinkSync(temp);}catch{}
    }
  }

  snapshot(){
    return structuredClone(this.state);
  }

  commit(expectedRevision,mutate){
    if(expectedRevision!==this.state.revision)fail('BOT_SECTION_CONFLICT');
    const draft=structuredClone(this.state);
    const extra=mutate(draft)??{};
    draft.revision=this.state.revision+1;
    const cleaned=cleanState(draft);
    this.persist(cleaned);
    this.state=cleaned;
    this.notify();
    return {...extra,state:this.snapshot()};
  }

  apply(rawCommand){
    const cmd=commandSchema.parse(rawCommand);
    if(cmd.action==='create'){
      return this.commit(cmd.expectedRevision,draft=>{
        if(draft.sections.length>=MAX_SECTIONS)fail('BOT_SECTION_LIMIT');
        const key=normName(cmd.name);
        if(draft.sections.some(s=>normName(s.name)===key))fail('BOT_SECTION_NAME_EXISTS');
        const addBots=new Set(uniqueIds(cmd.botIds));
        const addRooms=new Set(uniqueIds(cmd.roomIds));
        for(const s of draft.sections){
          if(addBots.size)s.botIds=s.botIds.filter(id=>!addBots.has(id));
          if(addRooms.size)s.roomIds=s.roomIds.filter(id=>!addRooms.has(id));
        }
        const section={
          id:'sec-'+randomUUID(),
          name:cmd.name.trim(),
          collapsed:false,
          botIds:[...addBots],
          roomIds:[...addRooms],
        };
        draft.sections.push(section);
        return {section:structuredClone(section)};
      });
    }

    if(cmd.action==='rename'){
      return this.commit(cmd.expectedRevision,draft=>{
        const target=draft.sections.find(s=>s.id===cmd.sectionId);
        if(!target)fail('BOT_SECTION_NOT_FOUND');
        const key=normName(cmd.name);
        if(draft.sections.some(s=>s.id!==target.id&&normName(s.name)===key))fail('BOT_SECTION_NAME_EXISTS');
        target.name=cmd.name.trim();
        return {section:structuredClone(target)};
      });
    }

    if(cmd.action==='toggle'){
      return this.commit(cmd.expectedRevision,draft=>{
        const target=draft.sections.find(s=>s.id===cmd.sectionId);
        if(!target)fail('BOT_SECTION_NOT_FOUND');
        target.collapsed=Boolean(cmd.collapsed);
        return {section:structuredClone(target)};
      });
    }

    if(cmd.action==='reorder'){
      return this.commit(cmd.expectedRevision,draft=>{
        const ids=uniqueIds(cmd.sectionIds);
        if(ids.length!==draft.sections.length||!ids.every(id=>draft.sections.some(s=>s.id===id)))fail('BOT_SECTION_INVALID_ORDER');
        const byId=new Map(draft.sections.map(s=>[s.id,s]));
        draft.sections=ids.map(id=>byId.get(id));
        return {};
      });
    }

    if(cmd.action==='assign'){
      return this.commit(cmd.expectedRevision,draft=>{
        const target=cmd.sectionId===null?null:draft.sections.find(s=>s.id===cmd.sectionId);
        if(cmd.sectionId!==null&&!target)fail('BOT_SECTION_NOT_FOUND');
        const moveBots=uniqueIds(cmd.botIds);
        const moveRooms=uniqueIds(cmd.roomIds);
        if(!moveBots.length&&!moveRooms.length)fail('BOT_SECTION_EMPTY_ASSIGN');
        const botSet=new Set(moveBots),roomSet=new Set(moveRooms);
        for(const s of draft.sections){
          if(botSet.size)s.botIds=s.botIds.filter(id=>!botSet.has(id));
          if(roomSet.size)s.roomIds=s.roomIds.filter(id=>!roomSet.has(id));
        }
        if(target){
          if(target.botIds.length+moveBots.length>MAX_ITEMS_PER_SECTION||target.roomIds.length+moveRooms.length>MAX_ITEMS_PER_SECTION)fail('BOT_SECTION_CAPACITY');
          target.botIds.push(...moveBots);
          target.roomIds.push(...moveRooms);
        }
        return target?{section:structuredClone(target)}:{};
      });
    }

    if(cmd.action==='delete'){
      return this.commit(cmd.expectedRevision,draft=>{
        const idx=draft.sections.findIndex(s=>s.id===cmd.sectionId);
        if(idx<0)fail('BOT_SECTION_NOT_FOUND');
        draft.sections.splice(idx,1);
        return {deleted:cmd.sectionId};
      });
    }

    fail('BOT_SECTION_INVALID_ACTION');
  }
}

export function installBotSections(ctx,{file,store}={}){
  return ctx.inject(['webServer','connection'],scope=>{
    const data=store??new BotSectionsStore(file??path.join(process.env.DSH_HOME??path.join(os.homedir(),'.dsh'),'naumi','bot-sections.json'));

    const admitOwner=(req,res)=>{
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('X-Naumi-Bot-Sections','1');
      const admission=scope.connection.admit(req);
      if('rejection'in admission){res.writeHead(admission.rejection).end();return false;}
      if(admission.peer.principal.kind!=='owner'){res.writeHead(403).end();return false;}
      res.setHeader('Content-Type','application/json; charset=utf-8');
      return true;
    };
    const sameOrigin=req=>req.headers['x-naumi-bot-sections']==='1'&&(!req.headers.origin||[`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin));

    scope.effect(()=>scope.webServer.register({kind:'exact',path:'/naumi/bot-sections',handler:async(req,res)=>{
      if(!admitOwner(req,res))return;
      const send=(status,body)=>{if(!res.destroyed)res.writeHead(status).end(JSON.stringify(body));};
      try{
        if(req.method==='GET'){send(200,data.snapshot());return;}
        if(req.method!=='POST'){res.setHeader('Allow','GET, POST');send(405,{error:'METHOD_NOT_ALLOWED'});return;}
        if(!sameOrigin(req)){send(403,{error:'BOT_SECTION_SAME_ORIGIN_REQUIRED'});return;}
        let bytes=0;const chunks=[];
        for await(const chunk of req){
          bytes+=chunk.length;
          if(bytes>MAX_BODY_BYTES){send(413,{error:'BOT_SECTION_BODY_TOO_LARGE'});return;}
          chunks.push(chunk);
        }
        let body;
        try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
        catch{send(400,{error:'BOT_SECTION_INVALID_JSON'});return;}
        send(200,data.apply(body));
      }catch(error){
        const code=error instanceof z.ZodError?'BOT_SECTION_INVALID_REQUEST':/^BOT_SECTION_[A-Z_]+$/.test(error?.message??'')?error.message:'BOT_SECTION_UNAVAILABLE';
        const status=/CONFLICT/.test(code)?409:/NOT_FOUND/.test(code)?404:/UNAVAILABLE|STORAGE/.test(code)?503:400;
        send(status,{error:code});
      }
    }}));
  });
}

/**
 * Global Command Palette (Ctrl+K / Cmd+K) model, extensible action registry, fuzzy scorer, and recents store.
 * Pure, DOM-free module so UI and Node unit tests share one authoritative ranking & filtering implementation.
 */

export const PALETTE_OPEN_EVENT='naumi:command-palette-open';
export const PALETTE_RECENTS_KEY='naumi.commandPalette.recents.v1';
const MAX_RECENTS=12;

const externalActions=new Map();
const actionListeners=new Set();
let actionRevision=0;
let actionSnapshot={revision:0,items:[]};

function publishActions(){
  actionRevision++;
  actionSnapshot={
    revision:actionRevision,
    items:[...externalActions.values()].sort((a,b)=>(a.order??100)-(b.order??100)||String(a.title).localeCompare(String(b.title))),
  };
  for(const fn of actionListeners)fn();
}

/**
 * Register a global action into the Command Palette (extensible by Side Chat, Handoff,
 * Checkpoints, Diff Review, Workspace Scripts, Worktrees, etc.).
 */
export function registerPaletteAction(action){
  if(!action||typeof action.id!=='string'||!action.id.trim())throw new Error('PALETTE_ACTION_ID_REQUIRED');
  const id=action.id.trim();
  const normalized={
    id,
    group:action.group||'action',
    title:String(action.title??id),
    subtitle:String(action.subtitle??''),
    keywords:Array.isArray(action.keywords)?action.keywords.map(String):[],
    shortcut:typeof action.shortcut==='string'?action.shortcut:'',
    icon:action.icon||'spark',
    order:Number.isFinite(action.order)?action.order:100,
    when:typeof action.when==='function'?action.when:null,
    run:typeof action.run==='function'?action.run:()=>{},
  };
  externalActions.set(id,normalized);
  publishActions();
  return()=>{
    if(externalActions.get(id)===normalized){
      externalActions.delete(id);
      publishActions();
    }
  };
}

export function subscribePaletteActions(listener){
  actionListeners.add(listener);
  return()=>actionListeners.delete(listener);
}

export function registeredPaletteActions(){
  return actionSnapshot;
}

export function openCommandPalette(detail={}){
  if(typeof window!=='undefined'){
    window.dispatchEvent(new CustomEvent(PALETTE_OPEN_EVENT,{detail}));
  }
}

export function readPaletteRecents(storage=typeof localStorage!=='undefined'?localStorage:null){
  try{
    const raw=storage?.getItem?.(PALETTE_RECENTS_KEY);
    if(!raw)return [];
    const parsed=JSON.parse(raw);
    return Array.isArray(parsed)?parsed.filter(v=>typeof v==='string'&&v.trim()).slice(0,MAX_RECENTS):[];
  }catch{
    return [];
  }
}

export function recordPaletteRecent(itemKey,storage=typeof localStorage!=='undefined'?localStorage:null){
  if(typeof itemKey!=='string'||!itemKey.trim())return [];
  const next=[itemKey.trim(),...readPaletteRecents(storage).filter(k=>k!==itemKey.trim())].slice(0,MAX_RECENTS);
  try{storage?.setItem?.(PALETTE_RECENTS_KEY,JSON.stringify(next));}catch{}
  return next;
}

/**
 * Deterministic multi-tier match score (higher = better; 0 = no match).
 * Supports multi-word space-separated queries and Chinese/English substring + subsequence matching.
 */
export function fuzzyMatchScore(query,primaryText='',extraText=''){
  const q=String(query??'').trim().toLocaleLowerCase();
  if(!q)return 1;
  const primary=String(primaryText??'').toLocaleLowerCase();
  const combined=`${primary} ${String(extraText??'').toLocaleLowerCase()}`.trim();
  if(!combined)return 0;

  const tokens=q.split(/\s+/).filter(Boolean);
  let total=0;
  for(const token of tokens){
    if(primary===token){
      total+=140;
      continue;
    }
    if(primary.startsWith(token)){
      total+=110;
      continue;
    }
    const idxPrimary=primary.indexOf(token);
    if(idxPrimary>=0){
      const boundary=idxPrimary===0||/[\s·\-_/()（）、]/.test(primary[idxPrimary-1]);
      total+=boundary?92:76;
      continue;
    }
    const idxCombined=combined.indexOf(token);
    if(idxCombined>=0){
      total+=54;
      continue;
    }
    // Ordered subsequence fallback for short English/pinyin abbreviations
    let p=0,gaps=0,last=-1;
    for(let i=0;i<token.length;i++){
      const found=combined.indexOf(token[i],p);
      if(found<0){p=-1;break;}
      if(last>=0)gaps+=found-last-1;
      last=found;
      p=found+1;
    }
    if(p<0)return 0;
    total+=Math.max(12,38-Math.min(26,gaps));
  }
  return total;
}

export const PALETTE_GROUP_LABELS={
  recent:'最近使用',
  action:'快捷操作',
  bot:'Bot 员工',
  group:'群聊',
  thread:'对话线程',
  page:'工作区页面',
};

const GROUP_ORDER={
  recent:0,
  action:1,
  bot:2,
  group:3,
  thread:4,
  page:5,
};

/**
 * Assemble, filter, and rank all Command Palette entries across Actions, Bots, Groups, Threads, and Pages.
 * Items with `canSideOpen: true` support Alt+Enter to open directly in right-sidebar Side Chat.
 */
export function buildPaletteItems({
  query='',
  actions=[],
  bots=[],
  rooms=[],
  sessionsById={},
  hiddenSessionIds=new Set(),
  pages=[],
  currentSessionId='',
  recents=[],
  maxPerGroup=12,
}={}){
  const q=String(query??'').trim();
  const hidden=hiddenSessionIds instanceof Set?hiddenSessionIds:new Set(hiddenSessionIds??[]);
  const recentRank=new Map((recents??[]).map((k,i)=>[k,MAX_RECENTS-i]));
  const raw=[];

  const push=(item,keywords='')=>{
    const score=fuzzyMatchScore(q,item.title,`${item.subtitle??''} ${keywords}`);
    if(score<=0)return;
    const recentBoost=recentRank.get(item.key)??0;
    raw.push({
      ...item,
      score:score+(q?recentBoost*2:recentBoost*6),
      recentRank:recentBoost,
    });
  };

  for(const act of actions??[]){
    push({
      key:'action:'+act.id,
      group:act.group||'action',
      kind:'action',
      id:act.id,
      title:act.title,
      subtitle:act.subtitle??'',
      shortcut:act.shortcut??'',
      icon:act.icon??'spark',
      canSideOpen:false,
      run:act.run,
    },(act.keywords??[]).join(' '));
  }

  const botSessionIds=new Set();
  for(const bot of bots??[]){
    if(!bot||bot.status==='archived')continue;
    if(bot.homeSessionId)botSessionIds.add(bot.homeSessionId);
    const sid=bot.homeSessionId||'';
    const isCurrent=Boolean(sid&&sid===currentSessionId);
    push({
      key:'bot:'+bot.id,
      group:'bot',
      kind:'bot',
      id:bot.id,
      bot,
      sessionId:sid,
      title:bot.name||'未命名 Bot',
      subtitle:isCurrent?'当前主对话':(bot.purpose||bot.role||'Bot 主聊天'),
      icon:'bot',
      canSideOpen:Boolean(sid&&!isCurrent),
      isCurrent,
    },`${bot.role??''} ${bot.purpose??''} bot 员工`);
  }

  for(const room of rooms??[]){
    if(!room?.id)continue;
    push({
      key:'group:'+room.id,
      group:'group',
      kind:'group',
      id:room.id,
      room,
      title:room.name||'未命名群聊',
      subtitle:`群聊 · ${(room.members??[]).length} 位成员`,
      icon:'users',
      canSideOpen:false,
    },'群聊 group');
  }

  const threads=[];
  for(const summary of Object.values(sessionsById??{})){
    const sid=typeof summary?.id==='string'?summary.id.trim():'';
    if(!sid||summary?.archived||botSessionIds.has(sid)||hidden.has(sid))continue;
    const title=summary.blank?'新对话':(summary.title?.trim()||'未命名对话');
    const isCurrent=sid===currentSessionId;
    threads.push({
      key:'thread:'+sid,
      group:'thread',
      kind:'thread',
      id:sid,
      sessionId:sid,
      title,
      subtitle:isCurrent?'当前主对话':(summary.blank?'空白线程':'对话线程'),
      icon:'chat',
      canSideOpen:!isCurrent,
      isCurrent,
      updatedAt:Number(summary.updatedAt??summary.createdAt??0),
    });
  }
  threads.sort((a,b)=>b.updatedAt-a.updatedAt||a.title.localeCompare(b.title));
  for(const thread of threads){
    push(thread,'线程 会话 thread');
  }

  for(const page of pages??[]){
    push({
      key:'page:'+page.id,
      group:'page',
      kind:'page',
      id:page.id,
      title:page.title,
      subtitle:page.subtitle??'',
      shortcut:page.shortcut??'',
      icon:page.icon??'grid',
      canSideOpen:false,
      run:page.run,
    },(page.keywords??[]).join(' '));
  }

  // Group and cap cleanly
  const buckets=new Map();
  for(const item of raw){
    const bucket=buckets.get(item.group)??[];
    bucket.push(item);
    buckets.set(item.group,bucket);
  }

  const sections=[];
  const orderedGroups=[...buckets.keys()].sort((a,b)=>(GROUP_ORDER[a]??99)-(GROUP_ORDER[b]??99));
  for(const group of orderedGroups){
    const list=buckets.get(group);
    if(q){
      list.sort((a,b)=>b.score-a.score||(b.updatedAt??0)-(a.updatedAt??0));
    }else if(group==='thread'||group==='bot'){
      list.sort((a,b)=>b.recentRank-a.recentRank||(b.updatedAt??0)-(a.updatedAt??0));
    }
    const capped=list.slice(0,q?maxPerGroup:group==='action'?8:6);
    if(capped.length){
      sections.push({
        group,
        label:PALETTE_GROUP_LABELS[group]??group,
        items:capped,
      });
    }
  }

  const flat=sections.flatMap(s=>s.items);
  return {sections,flat};
}

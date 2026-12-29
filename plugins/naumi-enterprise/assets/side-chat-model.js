/**
 * Side Chat (左右双侧对话) state model, canonical resource addressing, and shared open/swap helpers.
 * Pure, framework-agnostic logic so UI components and Node unit tests share one authoritative contract.
 */

export const SIDE_CHAT_ID='@naumi/dsh-side-chat';
export const SIDE_CHAT_KIND='sidechat';
export const SIDE_CHAT_PROTOCOL='sidechat';
export const SIDE_CHAT_ADDRESS_PREFIX='dsh-resource://sidechat/session/';
export const SIDE_CHAT_STORAGE_KEY='naumi.sideChat.v1';

/**
 * Build canonical side-chat resource address.
 * Keeping the URI strictly keyed by sessionId guarantees sidebarRight deduplicates tabs per session.
 */
export function sideChatAddress(sessionId){
  const id=normalizeSessionId(sessionId);
  if(!id)throw new Error('SIDE_CHAT_INVALID_SESSION');
  return SIDE_CHAT_ADDRESS_PREFIX+encodeURIComponent(id);
}

/** Parse a canonical side-chat resource address back into its target sessionId. */
export function parseSideChatAddress(value){
  if(typeof value!=='string'||!value)return undefined;
  let url;
  try{url=new URL(value);}catch{return undefined;}
  if(url.protocol!=='dsh-resource:'||url.hostname.toLowerCase()!==SIDE_CHAT_PROTOCOL)return undefined;
  const parts=url.pathname.split('/').filter(Boolean);
  if(parts.length!==2||parts[0]!=='session')return undefined;
  try{
    const id=decodeURIComponent(parts[1]).trim();
    return id||undefined;
  }catch{
    return undefined;
  }
}

export function normalizeSessionId(value){
  return typeof value==='string'?value.trim():'';
}

/**
 * Determine whether `targetSessionId` can be opened side-by-side beside `hostSessionId`.
 * Mounting the exact same sessionId in two simultaneous native Lexical editors is disallowed.
 */
export function canOpenInSideChat({targetSessionId,hostSessionId}){
  const target=normalizeSessionId(targetSessionId);
  const host=normalizeSessionId(hostSessionId);
  if(!target)return {allowed:false,reason:'INVALID_SESSION'};
  if(host&&target===host)return {allowed:false,reason:'SAME_AS_MAIN'};
  return {allowed:true,reason:null};
}

/** Find a Bot that owns `sessionId` as its home chat or managed workspace. */
export function findBotForSideChat(sessionId,bots=[]){
  const id=normalizeSessionId(sessionId);
  if(!id||!Array.isArray(bots))return null;
  return bots.find(bot=>bot?.homeSessionId===id)??null;
}

/** Resolve a human-readable display title for a session shown in Side Chat. */
export function resolveSideChatLabel({sessionId,sessionsById={},bots=[]}){
  const id=normalizeSessionId(sessionId);
  if(!id)return '侧聊';
  const bot=findBotForSideChat(id,bots);
  const summary=sessionsById?.[id];
  if(bot?.name)return bot.name;
  if(summary?.blank)return '新对话';
  const title=typeof summary?.title==='string'?summary.title.trim():'';
  return title||'未命名对话';
}

/** Check whether a session is currently open as a Side Chat tab in the active host surface. */
export function activeSideChatTab(openTabs=[],hostSessionId){
  const host=normalizeSessionId(hostSessionId);
  if(!host||!Array.isArray(openTabs))return null;
  for(const entry of openTabs){
    if(entry?.sessionId!==host)continue;
    if(entry?.kind!==SIDE_CHAT_KIND)continue;
    const targetId=parseSideChatAddress(entry?.contentId);
    if(targetId)return {...entry,targetSessionId:targetId};
  }
  return null;
}

/** Return all target sessionIds currently open as Side Chat tabs for `hostSessionId`. */
export function openSideChatSessionIds(openTabs=[],hostSessionId){
  const host=normalizeSessionId(hostSessionId);
  const ids=new Set();
  if(!host||!Array.isArray(openTabs))return ids;
  for(const entry of openTabs){
    if(entry?.sessionId!==host||entry?.kind!==SIDE_CHAT_KIND)continue;
    const targetId=parseSideChatAddress(entry?.contentId);
    if(targetId)ids.add(targetId);
  }
  return ids;
}

/**
 * Build searchable picker groups (Bots + recent ordinary threads) for Side Chat switcher / header menu.
 * Excludes the currently open left main session (`hostSessionId`) and hidden internal Bot/group sessions.
 */
export function buildSideChatPickerItems({
  sessionsById={},
  bots=[],
  hiddenSessionIds=new Set(),
  hostSessionId='',
  currentSideId='',
  query='',
  limit=24,
}={}){
  const host=normalizeSessionId(hostSessionId);
  const currentSide=normalizeSessionId(currentSideId);
  const q=String(query??'').trim().toLocaleLowerCase();
  const hidden=hiddenSessionIds instanceof Set?hiddenSessionIds:new Set(hiddenSessionIds??[]);

  const botItems=[];
  const seenSessions=new Set();
  for(const bot of bots??[]){
    if(!bot||bot.status==='archived')continue;
    const sid=normalizeSessionId(bot.homeSessionId);
    if(!sid||sid===host)continue;
    seenSessions.add(sid);
    const label=bot.name||'未命名 Bot';
    const summary=sessionsById?.[sid];
    const subtitle=summary?.title&&summary.title!==label?summary.title:'Bot 主聊天';
    if(q&&!`${label} ${subtitle}`.toLocaleLowerCase().includes(q))continue;
    botItems.push({
      kind:'bot',
      sessionId:sid,
      botId:bot.id,
      bot,
      label,
      subtitle,
      active:sid===currentSide,
      updatedAt:summary?.updatedAt??summary?.createdAt??0,
    });
  }

  const threadItems=[];
  for(const summary of Object.values(sessionsById??{})){
    const sid=normalizeSessionId(summary?.id);
    if(!sid||sid===host||seenSessions.has(sid)||hidden.has(sid))continue;
    if(summary?.archived)continue;
    const label=summary.blank?'新对话':(summary.title?.trim()||'未命名对话');
    if(q&&!label.toLocaleLowerCase().includes(q))continue;
    threadItems.push({
      kind:'thread',
      sessionId:sid,
      label,
      subtitle:summary.blank?'空白会话':'',
      active:sid===currentSide,
      updatedAt:Number(summary.updatedAt??summary.createdAt??0),
    });
  }
  threadItems.sort((a,b)=>b.updatedAt-a.updatedAt||a.label.localeCompare(b.label));

  return {
    bots:botItems.slice(0,limit),
    threads:threadItems.slice(0,limit),
  };
}

function readPersistedState(storage){
  try{
    const raw=storage?.getItem?.(SIDE_CHAT_STORAGE_KEY);
    if(!raw)return {pinnedSessionId:null,forks:{}};
    const parsed=JSON.parse(raw);
    const pinnedSessionId=normalizeSessionId(parsed?.pinnedSessionId)||null;
    const forks={};
    if(parsed?.forks&&typeof parsed.forks==='object'){
      for(const [k,v] of Object.entries(parsed.forks)){
        const id=normalizeSessionId(k);
        if(id&&v&&typeof v==='object'){
          forks[id]={
            parentSessionId:normalizeSessionId(v.parentSessionId)||null,
            createdAt:Number(v.createdAt)||0,
          };
        }
      }
    }
    return {pinnedSessionId,forks};
  }catch{
    return {pinnedSessionId:null,forks:{}};
  }
}

function writePersistedState(storage,state){
  try{
    storage?.setItem?.(SIDE_CHAT_STORAGE_KEY,JSON.stringify({
      pinnedSessionId:state.pinnedSessionId,
      forks:state.forks,
    }));
  }catch{}
}

/**
 * Lightweight store for cross-session Side Chat coordination (pin across main switches,
 * fork metadata badges, swap handoff queue, and auto-expiring inline notices).
 */
export function createSideChatStore({
  storage=typeof sessionStorage!=='undefined'?sessionStorage:null,
  schedule=fn=>setTimeout(fn,2800),
  cancel=id=>clearTimeout(id),
}={}){
  const initial=readPersistedState(storage);
  let snapshot={
    pinnedSessionId:initial.pinnedSessionId,
    forks:initial.forks,
    pendingOpen:null, // { hostSessionId, targetSessionId, float }
    notice:null,      // { text, tone, id }
  };
  const listeners=new Set();
  const suppressedUnpins=new Set();
  let noticeTimer=null;
  let noticeSeq=0;
  let boundContext=null;

  const emit=()=>{for(const fn of listeners)fn();};
  const persist=()=>writePersistedState(storage,snapshot);

  return {
    bindContext(runtimeCtx){
      boundContext=runtimeCtx??null;
      return()=>{if(boundContext===runtimeCtx)boundContext=null;};
    },
    getContext(){return boundContext;},
    subscribe(listener){
      listeners.add(listener);
      return()=>listeners.delete(listener);
    },
    getSnapshot(){return snapshot;},
    setPinned(sessionId){
      const next=normalizeSessionId(sessionId)||null;
      if(snapshot.pinnedSessionId===next)return;
      snapshot={...snapshot,pinnedSessionId:next};
      persist();
      emit();
    },
    clearPinnedIf(sessionId){
      const id=normalizeSessionId(sessionId);
      if(!id||snapshot.pinnedSessionId!==id)return false;
      if(suppressedUnpins.has(id))return false;
      snapshot={...snapshot,pinnedSessionId:null};
      persist();
      emit();
      return true;
    },
    suppressUnpinOnce(sessionId){
      const id=normalizeSessionId(sessionId);
      if(!id)return;
      suppressedUnpins.add(id);
      setTimeout(()=>suppressedUnpins.delete(id),1500);
    },
    markFork(sessionId,{parentSessionId=null}={}){
      const id=normalizeSessionId(sessionId);
      if(!id)return;
      const entries=Object.entries(snapshot.forks);
      if(entries.length>=60)entries.sort((a,b)=>(a[1].createdAt||0)-(b[1].createdAt||0)).splice(0,entries.length-59);
      const forks=Object.fromEntries(entries);
      forks[id]={parentSessionId:normalizeSessionId(parentSessionId)||null,createdAt:Date.now()};
      snapshot={...snapshot,forks};
      persist();
      emit();
    },
    isFork(sessionId){
      const id=normalizeSessionId(sessionId);
      return Boolean(id&&snapshot.forks[id]);
    },
    queueOpenForHost(hostSessionId,targetSessionId,{float=false}={}){
      const host=normalizeSessionId(hostSessionId);
      const target=normalizeSessionId(targetSessionId);
      if(!host||!target||host===target)return;
      snapshot={...snapshot,pendingOpen:{hostSessionId:host,targetSessionId:target,float:Boolean(float)}};
      emit();
    },
    consumeOpenForHost(hostSessionId){
      const host=normalizeSessionId(hostSessionId);
      if(!host||snapshot.pendingOpen?.hostSessionId!==host)return null;
      const pending=snapshot.pendingOpen;
      snapshot={...snapshot,pendingOpen:null};
      emit();
      return pending;
    },
    setNotice(text,tone='info'){
      if(noticeTimer!==null){cancel(noticeTimer);noticeTimer=null;}
      const clean=typeof text==='string'?text.trim():'';
      if(!clean){
        if(snapshot.notice!==null){snapshot={...snapshot,notice:null};emit();}
        return;
      }
      const id=++noticeSeq;
      snapshot={...snapshot,notice:{text:clean,tone,id}};
      emit();
      noticeTimer=schedule(()=>{
        noticeTimer=null;
        if(snapshot.notice?.id===id){
          snapshot={...snapshot,notice:null};
          emit();
        }
      });
    },
    dispose(){
      if(noticeTimer!==null){cancel(noticeTimer);noticeTimer=null;}
      suppressedUnpins.clear();
      listeners.clear();
    },
  };
}

let sharedStore=null;
export function sideChatStore(){
  sharedStore??=createSideChatStore();
  return sharedStore;
}

/**
 * Safely open `address` in `sidebarRight`, retrying briefly across frames if the newly selected
 * main session's right-sidebar surface has not finished React adoption yet.
 */
export function openSideChatResourceWhenReady(sidebarRight,address,options={},expectedHostId=null){
  let attempts=0;
  let cancelled=false;
  let rafId=null;
  const maxAttempts=24;

  const tryOpen=()=>{
    if(cancelled)return;
    const mounted=sidebarRight?.mounted?.getSnapshot?.();
    if(expectedHostId&&mounted!==expectedHostId){
      if(++attempts<maxAttempts){rafId=requestAnimationFrame(tryOpen);}
      return;
    }
    try{
      sidebarRight.openResource(address,options);
    }catch(err){
      if(++attempts<maxAttempts&&/no session surface is mounted/i.test(String(err?.message??''))){
        rafId=requestAnimationFrame(tryOpen);
      }
    }
  };

  tryOpen();
  return()=>{
    cancelled=true;
    if(rafId!==null&&typeof cancelAnimationFrame==='function')cancelAnimationFrame(rafId);
  };
}

function readService(ctx,name){
  if(!ctx)return undefined;
  try{
    const viaGet=typeof ctx.get==='function'?ctx.get(name):undefined;
    if(viaGet!==undefined)return viaGet;
  }catch{}
  try{
    return ctx[name];
  }catch{
    return undefined;
  }
}

/**
 * Unified public helper used by Thread rows, Bot rows, Task cards, Bot Overview, Group Chat,
 * and Header actions to open ANY session side-by-side in the right sidebar without replacing main.
 */
export function openSessionInSideChat(ctx,targetSessionId,options={}){
  const store=options.store??sideChatStore();
  const target=normalizeSessionId(targetSessionId);
  if(!target){
    store.setNotice('该会话暂未就绪','warn');
    return {ok:false,reason:'INVALID_SESSION'};
  }

  const bound=store.getContext?.();
  const sidebarRight=readService(ctx,'sidebarRight')??readService(bound,'sidebarRight');
  const uiWorkspace=readService(ctx,'uiWorkspace')??readService(bound,'uiWorkspace');
  const layout=readService(ctx,'layout')??readService(bound,'layout');
  const hostSessionId=normalizeSessionId(sidebarRight?.mounted?.getSnapshot?.());

  // No conversation/panel surface currently hosts a right sidebar (e.g. Workbench): fall back safely.
  if(!sidebarRight||!hostSessionId){
    if(options.fallbackToMain!==false&&uiWorkspace?.openSession){
      layout?.beginNavigation?.();
      uiWorkspace.openSession(target);
      return {ok:true,mode:'main_fallback',sessionId:target};
    }
    store.setNotice('请先打开一个主对话，再并列打开右侧会话','warn');
    return {ok:false,reason:'NO_HOST_SESSION'};
  }

  const verdict=canOpenInSideChat({targetSessionId:target,hostSessionId});
  if(!verdict.allowed){
    if(verdict.reason==='SAME_AS_MAIN'){
      store.setNotice('该会话已在左侧主区打开','info');
    }
    return {ok:false,reason:verdict.reason,sessionId:target};
  }

  const address=sideChatAddress(target);
  const openOpts={kind:SIDE_CHAT_KIND};
  if(options.replaceTab){
    openOpts.replaceTab=options.replaceTab;
  }else{
    openOpts.destination=options.float?'float':'sidebar';
  }

  try{
    sidebarRight.openResource(address,openOpts);
  }catch(err){
    if(/no session surface is mounted/i.test(String(err?.message??''))){
      openSideChatResourceWhenReady(sidebarRight,address,openOpts,hostSessionId);
    }else if(options.fallbackToMain!==false&&uiWorkspace?.openSession){
      ctx?.layout?.beginNavigation?.();
      uiWorkspace.openSession(target);
      return {ok:true,mode:'main_fallback',sessionId:target};
    }else{
      store.setNotice('侧栏打开失败，请重试','error');
      return {ok:false,reason:'OPEN_FAILED',error:err};
    }
  }

  if(options.markFork){
    store.markFork(target,{parentSessionId:hostSessionId});
  }
  if(options.pin===true){
    store.setPinned(target);
  }
  return {ok:true,mode:options.float?'float':'sidebar',sessionId:target,hostSessionId};
}

/**
 * Swap the left main conversation with the right Side Chat conversation cleanly.
 */
export function swapSideChatWithMain(ctx,{hostSessionId,targetSessionId,tabActions,float=false,store=sideChatStore()}={}){
  const host=normalizeSessionId(hostSessionId);
  const target=normalizeSessionId(targetSessionId);
  if(!host||!target||host===target)return {ok:false,reason:'INVALID_SWAP'};
  const uiWorkspace=ctx?.get?.('uiWorkspace')??ctx?.uiWorkspace;
  if(!uiWorkspace?.openSession)return {ok:false,reason:'WORKSPACE_UNAVAILABLE'};

  const wasPinned=store.getSnapshot().pinnedSessionId===target;
  store.suppressUnpinOnce(target);
  if(wasPinned)store.setPinned(host);
  store.queueOpenForHost(target,host,{float});
  try{tabActions?.close?.();}catch{}
  ctx?.layout?.beginNavigation?.();
  uiWorkspace.openSession(target);
  return {ok:true,nextMain:target,nextSide:host};
}

/**
 * Promote the right Side Chat session into the left main conversation and close the side tab.
 */
export function promoteSideChatToMain(ctx,{targetSessionId,tabActions,store=sideChatStore()}={}){
  const target=normalizeSessionId(targetSessionId);
  if(!target)return {ok:false,reason:'INVALID_SESSION'};
  const uiWorkspace=ctx?.get?.('uiWorkspace')??ctx?.uiWorkspace;
  if(!uiWorkspace?.openSession)return {ok:false,reason:'WORKSPACE_UNAVAILABLE'};

  store.clearPinnedIf(target);
  try{tabActions?.close?.();}catch{}
  ctx?.layout?.beginNavigation?.();
  uiWorkspace.openSession(target);
  return {ok:true,sessionId:target};
}

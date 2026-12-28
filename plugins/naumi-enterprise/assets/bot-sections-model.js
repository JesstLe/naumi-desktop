export const SECTIONS_CACHE_KEY='naumi.botSectionsCache.v1';

const ERROR_LABELS={
  BOT_SECTION_NAME_EXISTS:'已存在同名分组，请换一个名称',
  BOT_SECTION_LIMIT:'最多支持创建 40 个分组',
  BOT_SECTION_NOT_FOUND:'该分组已不存在，已自动刷新',
  BOT_SECTION_CONFLICT:'分组列表刚刚被更新，请重试',
  BOT_SECTION_INVALID_REQUEST:'分组名称需为 1–40 个字符',
  BOT_SECTION_INVALID_ORDER:'分组顺序已变化，请重试',
  BOT_SECTION_SAME_ORIGIN_REQUIRED:'仅支持在本机 Naumi 界面中修改分组',
  BOT_SECTION_AUTH_REQUIRED:'当前会话未授权，请刷新页面重试',
};

export function sectionErrorLabel(error){
  const code=typeof error==='string'?error:error?.code??error?.message??'';
  return ERROR_LABELS[code]||'分组保存未完成，请重试';
}

export function readCachedSections(storage=globalThis.localStorage){
  try{
    const parsed=JSON.parse(storage?.getItem(SECTIONS_CACHE_KEY)??'null');
    if(parsed&&parsed.version===1&&typeof parsed.revision==='number'&&Array.isArray(parsed.sections)){
      return {version:1,revision:parsed.revision,sections:parsed.sections};
    }
  }catch{}
  return {version:1,revision:0,sections:[]};
}

export function writeCachedSections(state,storage=globalThis.localStorage){
  try{
    storage?.setItem(SECTIONS_CACHE_KEY,JSON.stringify({
      version:1,
      revision:state.revision??0,
      sections:state.sections??[],
    }));
  }catch{}
}

/** Find which section currently owns a given Bot or Group Chat ID. */
export function sectionForItem(sections,kind,id){
  if(!Array.isArray(sections)||!id)return null;
  const field=kind==='group'?'roomIds':'botIds';
  return sections.find(s=>Array.isArray(s[field])&&s[field].includes(id))??null;
}

/**
 * Partition sidebar rows into:
 * - pinnedRows: user-pinned row and (when unassigned) the primary Bot
 * - sectionBlocks: user-defined collapsible department/category sections
 * - ungroupedRows: remaining Bots and group chats
 *
 * When there are no sections (or viewing archived Bots), returns flat rows untouched
 * so default UX has zero extra chrome.
 */
export function partitionSidebarRows({
  rows=[],
  sections=[],
  primaryBotId=null,
  search='',
  archived=false,
  getRowState=()=>'idle',
}={}){
  if(archived||!Array.isArray(sections)||sections.length===0){
    return {hasSections:false,pinnedRows:[],sectionBlocks:[],ungroupedRows:rows};
  }

  const query=String(search??'').trim().toLocaleLowerCase();
  const assignedBotToSection=new Map();
  const assignedRoomToSection=new Map();
  for(const sec of sections){
    for(const id of sec.botIds??[])if(!assignedBotToSection.has(id))assignedBotToSection.set(id,sec.id);
    for(const id of sec.roomIds??[])if(!assignedRoomToSection.has(id))assignedRoomToSection.set(id,sec.id);
  }

  const rowSectionId=row=>row.kind==='group'
    ?(assignedRoomToSection.get(row.id)??null)
    :(assignedBotToSection.get(row.id)??null);

  const matchesText=row=>!query||row.name.toLocaleLowerCase().includes(query);

  const pinnedRows=[];
  const pinnedIds=new Set();
  for(const row of rows){
    const isPrimaryUnassigned=row.kind==='bot'&&row.id===primaryBotId&&!assignedBotToSection.has(row.id);
    if(row.pinned||isPrimaryUnassigned){
      pinnedIds.add(`${row.kind}:${row.id}`);
      if(matchesText(row))pinnedRows.push(row);
    }
  }

  const bySection=new Map(sections.map(s=>[s.id,[]]));
  const ungroupedAll=[];
  for(const row of rows){
    if(pinnedIds.has(`${row.kind}:${row.id}`))continue;
    const secId=rowSectionId(row);
    if(secId&&bySection.has(secId))bySection.get(secId).push(row);
    else ungroupedAll.push(row);
  }

  const sectionBlocks=[];
  for(const sec of sections){
    const allMembers=bySection.get(sec.id)??[];
    const nameMatches=Boolean(query)&&sec.name.toLocaleLowerCase().includes(query);
    const visibleMembers=query?(nameMatches?allMembers:allMembers.filter(matchesText)):allMembers;
    if(query&&!nameMatches&&visibleMembers.length===0)continue;

    let runningCount=0,waitingCount=0;
    for(const row of allMembers){
      const st=getRowState(row);
      if(st==='waiting')waitingCount++;
      else if(st==='running'||st==='starting')runningCount++;
    }
    sectionBlocks.push({
      section:sec,
      rows:visibleMembers,
      totalCount:allMembers.length,
      collapsed:query?false:Boolean(sec.collapsed),
      runningCount,
      waitingCount,
    });
  }

  const ungroupedRows=query?ungroupedAll.filter(matchesText):ungroupedAll;
  return {
    hasSections:true,
    pinnedRows,
    sectionBlocks,
    ungroupedRows,
  };
}

/** Shared client catalog syncing sidebar sections with Host `/naumi/bot-sections`. */
export function createBotSectionsCatalog({
  fetcher=(...args)=>globalThis.fetch(...args),
  storage=globalThis.localStorage,
  windowTarget=globalThis.window,
}={}){
  const cached=readCachedSections(storage);
  let snapshot={status:'idle',version:1,revision:cached.revision,sections:cached.sections};
  const listeners=new Set();
  let started=false,pending=null,controller=null,epoch=0;

  const publish=next=>{
    snapshot=next;
    if(next.status==='ready')writeCachedSections(next,storage);
    for(const fn of listeners)fn();
  };

  const refresh=async()=>{
    if(pending)return pending;
    const gen=epoch;
    controller=new AbortController();
    pending=(async()=>{
      try{
        const res=await fetcher('/naumi/bot-sections',{
          method:'GET',
          credentials:'same-origin',
          cache:'no-store',
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]),
        });
        if(gen!==epoch)return snapshot;
        if(!res.ok){
          if(res.status===401||res.status===403)publish({...snapshot,status:'forbidden'});
          else publish({...snapshot,status:'error'});
          return snapshot;
        }
        const value=await res.json();
        if(gen!==epoch)return snapshot;
        if(value?.version!==1||!Array.isArray(value.sections))throw Error('BOT_SECTION_INVALID');
        publish({status:'ready',version:1,revision:value.revision,sections:value.sections});
        return snapshot;
      }catch(err){
        if(gen===epoch&&err?.name!=='AbortError')publish({...snapshot,status:'error'});
        return snapshot;
      }finally{
        if(gen===epoch)pending=null;
      }
    })();
    return pending;
  };

  const mutate=async body=>{
    const send=async expectedRevision=>{
      const res=await fetcher('/naumi/bot-sections',{
        method:'POST',
        credentials:'same-origin',
        cache:'no-store',
        headers:{'Content-Type':'application/json','x-naumi-bot-sections':'1'},
        body:JSON.stringify({...body,expectedRevision}),
        signal:AbortSignal.timeout(12000),
      });
      const data=await res.json().catch(()=>({}));
      if(!res.ok){
        const code=data?.error??(res.status===401||res.status===403?'BOT_SECTION_AUTH_REQUIRED':'BOT_SECTION_UNAVAILABLE');
        throw Object.assign(new Error(code),{code,status:res.status});
      }
      if(data?.state){
        publish({status:'ready',version:1,revision:data.state.revision,sections:data.state.sections});
      }else{
        await refresh();
      }
      return data;
    };

    try{
      if(snapshot.status==='idle')await refresh();
      return await send(snapshot.revision);
    }catch(error){
      // One automatic CAS retry if another window bumped revision (safe for idempotent UI actions).
      if(error?.code==='BOT_SECTION_CONFLICT'){
        await refresh();
        return await send(snapshot.revision);
      }
      throw error;
    }
  };

  const onFocus=()=>{if(started)void refresh();};
  const onStorage=e=>{
    if(e.key===SECTIONS_CACHE_KEY&&started)void refresh();
  };

  return {
    getSnapshot:()=>snapshot,
    subscribe(fn){
      listeners.add(fn);
      if(!started){
        started=true;
        epoch++;
        windowTarget?.addEventListener?.('focus',onFocus);
        windowTarget?.addEventListener?.('storage',onStorage);
        void refresh();
      }
      return()=>{
        listeners.delete(fn);
        if(!listeners.size){
          started=false;
          epoch++;
          controller?.abort();
          pending=null;
          windowTarget?.removeEventListener?.('focus',onFocus);
          windowTarget?.removeEventListener?.('storage',onStorage);
        }
      };
    },
    refresh,
    create:(name,{botIds,roomIds}={})=>mutate({action:'create',name,...(botIds?.length?{botIds}:{}),...(roomIds?.length?{roomIds}:{})}),
    rename:(sectionId,name)=>mutate({action:'rename',sectionId,name}),
    toggle:(sectionId,collapsed)=>mutate({action:'toggle',sectionId,collapsed}),
    reorder:sectionIds=>mutate({action:'reorder',sectionIds}),
    assign:(sectionId,{botIds,roomIds}={})=>mutate({action:'assign',sectionId,...(botIds?.length?{botIds}:{}),...(roomIds?.length?{roomIds}:{})}),
    remove:sectionId=>mutate({action:'delete',sectionId}),
  };
}

let shared;
export function botSectionsCatalog(){
  return shared??=createBotSectionsCatalog();
}

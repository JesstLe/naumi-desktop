export const KIND_LABELS={
  preference:'偏好',
  fact:'事实',
  procedure:'流程规范',
  experience:'经验',
  relationship:'协作关系',
};

export const SCOPE_LABELS={
  user:'我的记忆',
  workspace:'工作区记忆',
  bot:'Bot 记忆',
};

export const SOURCE_LABELS={
  owner:'手动添加',
  user:'对话指令',
  auto:'自动提炼',
  agent:'对话保存',
  move:'跨层迁移',
  proposal:'会话候选',
};

export const MEMORY_KINDS=['preference','fact','procedure','experience','relationship'];

export const ERROR_LABELS={
  MEM_EMPTY_TEXT:'记忆内容不能为空',
  MEM_INVALID_REQUEST:'请求参数无效，请检查后重试',
  MEM_NOT_FOUND:'该条记忆已不存在，请刷新列表',
  MEM_DELETED:'该条记忆已被删除',
  MEM_CONFLICT:'记忆内容已在别处更新，请刷新后重试',
  MEM_BOT_NOT_FOUND:'未找到对应的 Bot',
  MEM_BOT_ARCHIVED:'已归档的 Bot 不可修改记忆',
  MEM_BOT_STORE_UNAVAILABLE:'Bot 记忆存储暂不可用',
  MEM_WORKSPACE_REQUIRED:'请先选择一个工作区',
  MEM_WORKSPACE_NOT_FOUND:'未找到对应的工作区',
  MEM_MOVE_SAME_TARGET:'目标层级与当前一致，无需移动',
  MEM_DISABLED:'记忆功能已关闭，请先开启记忆',
  MEM_SAME_ORIGIN_REQUIRED:'仅支持在本机 Naumi 界面中修改记忆',
  MEM_SECRET_PATTERN:'出于安全保护，记忆不能包含密码、令牌、Cookie 或私钥',
  EMP_SECRET_PATTERN:'出于安全保护，记忆不能包含密码、令牌、Cookie 或 API 密钥',
  EMP_CONFLICT:'内容已更新，请刷新后重试',
  EMP_BOT_NOT_FOUND:'未找到对应的 Bot',
  EMP_BOT_ARCHIVED:'已归档的 Bot 不可修改记忆',
  EMP_MEMORY_DELETED:'该条记忆已被删除',
  EMP_AUTH_REQUIRED:'当前会话未授权，请重新打开 Naumi',
};

export function memoryErrorLabel(error){
  const code=typeof error==='string'?error:error?.code??error?.message??'';
  return ERROR_LABELS[code]||'记忆操作暂不可用，请稍后重试';
}

export function deriveAutoExtractChoice(settings){
  if(!settings?.autoExtract)return 'off';
  return settings.extractMode==='candidate'?'candidate':'auto';
}

export function patchForAutoExtractChoice(choice){
  if(choice==='off')return {autoExtract:false};
  return {autoExtract:true,extractMode:choice==='candidate'?'candidate':'auto'};
}

export function formatMemoryTime(iso){
  if(!iso)return '';
  const ts=Date.parse(iso);
  if(!Number.isFinite(ts))return '';
  const diff=Date.now()-ts;
  if(diff>=0&&diff<60_000)return '刚刚';
  if(diff>=0&&diff<3_600_000)return `${Math.floor(diff/60_000)} 分钟前`;
  if(diff>=0&&diff<86_400_000)return `${Math.floor(diff/3_600_000)} 小时前`;
  const d=new Date(ts);
  const pad=n=>String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function buildMoveTargets(summary,fromScope,fromScopeId){
  const targets=[];
  if(fromScope!=='user'){
    targets.push({scope:'user',scopeId:'user',label:'我的记忆（全局共享）'});
  }
  for(const ws of summary?.workspaces??[]){
    if(fromScope==='workspace'&&fromScopeId===ws.scopeId)continue;
    targets.push({scope:'workspace',scopeId:ws.scopeId,label:`工作区 · ${ws.label}`});
  }
  for(const bot of summary?.bots??[]){
    if(fromScope==='bot'&&fromScopeId===bot.id)continue;
    targets.push({scope:'bot',scopeId:bot.id,label:`Bot · ${bot.name}`});
  }
  return targets;
}

export function createMemoryClient(fetchImpl=(...args)=>globalThis.fetch(...args)){
  async function request(url,{method='GET',body,signal}={}){
    const response=await fetchImpl(url,{
      method,
      credentials:'same-origin',
      cache:'no-store',
      signal,
      ...(body!==undefined?{
        headers:{'content-type':'application/json','x-naumi-memory':'1'},
        body:JSON.stringify(body),
      }:{}),
    });
    let data={};
    try{data=await response.json();}catch{}
    if(!response.ok){
      const code=data?.error??(response.status===401||response.status===403?'EMP_AUTH_REQUIRED':'MEM_UNAVAILABLE');
      throw Object.assign(new Error(code),{code,status:response.status});
    }
    return data;
  }

  return {
    summary(signal){return request('/naumi/memory?view=summary',{signal});},
    list({scope='user',scopeId='',status='active',kind='all',query='',offset=0,limit=50}={},signal){
      const params=new URLSearchParams({view:'list',scope,status,kind,offset:String(offset),limit:String(limit)});
      if(scopeId)params.set('scopeId',scopeId);
      if(query)params.set('query',query);
      return request(`/naumi/memory?${params}`,{signal});
    },
    getSettings(signal){return request('/naumi/memory/settings',{signal});},
    updateSettings(patch){return request('/naumi/memory/settings',{method:'POST',body:patch});},
    create({scope,scopeId,kind='fact',text,status='active',pinned=false,operationId}){
      return request('/naumi/memory',{
        method:'POST',
        body:{
          action:'create',
          scope,
          ...(scope!=='user'&&scopeId?{scopeId}:{}),
          kind,
          text,
          status,
          pinned,
          ...(operationId?{operationId}:{}),
        },
      });
    },
    update({scope,scopeId,id,expectedRevision,patch,operationId}){
      return request('/naumi/memory',{
        method:'POST',
        body:{
          action:'update',
          scope,
          ...(scope!=='user'&&scopeId?{scopeId}:{}),
          id,
          expectedRevision,
          patch,
          ...(operationId?{operationId}:{}),
        },
      });
    },
    forget({scope,scopeId,id,expectedRevision,operationId}){
      return request('/naumi/memory',{
        method:'POST',
        body:{
          action:'forget',
          scope,
          ...(scope!=='user'&&scopeId?{scopeId}:{}),
          id,
          expectedRevision,
          ...(operationId?{operationId}:{}),
        },
      });
    },
    move({fromScope,fromScopeId,id,expectedRevision,toScope,toScopeId,operationId}){
      return request('/naumi/memory',{
        method:'POST',
        body:{
          action:'move',
          fromScope,
          ...(fromScope!=='user'&&fromScopeId?{fromScopeId}:{}),
          id,
          expectedRevision,
          toScope,
          ...(toScope!=='user'&&toScopeId?{toScopeId}:{}),
          ...(operationId?{operationId}:{}),
        },
      });
    },
    setBotInherit(botId,inheritGlobal){
      return request('/naumi/memory',{
        method:'POST',
        body:{action:'bot_inherit',botId,inheritGlobal:Boolean(inheritGlobal)},
      });
    },
    receipts(sessionId,signal){
      return request(`/naumi/memory/receipts?sessionId=${encodeURIComponent(sessionId)}`,{signal});
    },
    dismissReceipts(sessionId,turnKey){
      return request('/naumi/memory/receipts',{
        method:'POST',
        body:{action:'dismiss',sessionId,...(turnKey?{turnKey}:{})},
      });
    },
  };
}

export const EMPTY_RECEIPTS=Object.freeze({
  turnKey:null,
  items:Object.freeze([]),
  busyIds:Object.freeze({}),
  toast:'',
  error:'',
});

/**
 * Per-session receipt store for the inline composer notification pill.
 * Uses bounded short follow-up polls right after a turn completes to pick up
 * asynchronous post-turn extraction without any steady-state background polling.
 */
export function createMemoryReceiptStore({
  client=createMemoryClient(),
  pollDelaysMs=[320,1100,2400,4500],
  toastMs=1900,
}={}){
  const listeners=new Set();
  const entries=new Map();
  const timers=new Map();
  const toastTimers=new Map();
  const controllers=new Map();
  const retainers=new Map();
  let snapshot={entries:new Map()};

  const emit=()=>{
    snapshot={entries:new Map(entries)};
    for(const listener of listeners)listener();
  };

  const notifyChanged=()=>{
    if(typeof globalThis.dispatchEvent==='function'&&typeof CustomEvent==='function'){
      globalThis.dispatchEvent(new CustomEvent('naumi:memory-changed'));
    }
  };

  const clearPolls=sessionId=>{
    const list=timers.get(sessionId);
    if(list){
      for(const t of list)clearTimeout(t);
      timers.delete(sessionId);
    }
  };

  const abortFetch=sessionId=>{
    const ac=controllers.get(sessionId);
    if(ac){ac.abort();controllers.delete(sessionId);}
  };

  const setEntry=(sessionId,updater)=>{
    const cur=entries.get(sessionId)??{turnKey:null,items:[],busyIds:{},toast:'',error:''};
    const next=typeof updater==='function'?updater(cur):updater;
    entries.set(sessionId,next);
    emit();
    return next;
  };

  const showToast=(sessionId,message)=>{
    const prev=toastTimers.get(sessionId);
    if(prev)clearTimeout(prev);
    setEntry(sessionId,cur=>({...cur,toast:message,error:''}));
    const timer=setTimeout(()=>{
      toastTimers.delete(sessionId);
      setEntry(sessionId,cur=>cur.toast===message?{...cur,toast:''}:cur);
    },toastMs);
    timer.unref?.();
    toastTimers.set(sessionId,timer);
  };

  const fetchOnce=async sessionId=>{
    if(!sessionId)return null;
    abortFetch(sessionId);
    const ac=new AbortController();
    controllers.set(sessionId,ac);
    try{
      const data=await client.receipts(sessionId,ac.signal);
      if(controllers.get(sessionId)===ac)controllers.delete(sessionId);
      const items=Array.isArray(data?.items)?data.items:[];
      setEntry(sessionId,cur=>({
        ...cur,
        turnKey:data?.turnKey??null,
        items,
        error:'',
      }));
      return items;
    }catch(error){
      if(controllers.get(sessionId)===ac)controllers.delete(sessionId);
      if(error?.name==='AbortError')return null;
      return null;
    }
  };

  const sync=async(sessionId,{settleFollowUp=false}={})=>{
    if(!sessionId)return;
    clearPolls(sessionId);
    const first=await fetchOnce(sessionId);
    if(!settleFollowUp)return;
    // Schedule bounded short follow-ups to catch post-turn background extraction.
    const scheduled=[];
    for(const delay of pollDelaysMs){
      const timer=setTimeout(async()=>{
        if(!retainers.get(sessionId))return;
        const found=await fetchOnce(sessionId);
        // Stop remaining timers once an auto-extracted receipt arrives (non-explicit turnKey).
        if(found&&found.length>0&&found.some(i=>!String(i.turnKey??'').startsWith('explicit:'))){
          clearPolls(sessionId);
        }
      },delay);
      timer.unref?.();
      scheduled.push(timer);
    }
    if(first?.length&&first.some(i=>!String(i.turnKey??'').startsWith('explicit:'))){
      for(const t of scheduled)clearTimeout(t);
    }else{
      timers.set(sessionId,scheduled);
    }
  };

  const clearLocal=sessionId=>{
    if(!sessionId)return;
    clearPolls(sessionId);
    abortFetch(sessionId);
    const prevToast=toastTimers.get(sessionId);
    if(prevToast){clearTimeout(prevToast);toastTimers.delete(sessionId);}
    if(entries.has(sessionId)){
      entries.delete(sessionId);
      emit();
    }
  };

  const retain=sessionId=>{
    if(!sessionId)return()=>{};
    retainers.set(sessionId,(retainers.get(sessionId)??0)+1);
    return()=>{
      const next=(retainers.get(sessionId)??1)-1;
      if(next<=0){
        retainers.delete(sessionId);
        clearPolls(sessionId);
        abortFetch(sessionId);
      }else{
        retainers.set(sessionId,next);
      }
    };
  };

  const withItemBusy=async(sessionId,itemId,fn)=>{
    setEntry(sessionId,cur=>({...cur,busyIds:{...cur.busyIds,[itemId]:true},error:''}));
    try{
      return await fn();
    }catch(error){
      setEntry(sessionId,cur=>{
        const busyIds={...cur.busyIds};
        delete busyIds[itemId];
        return {...cur,busyIds,error:memoryErrorLabel(error)};
      });
      return null;
    }
  };

  const undo=(sessionId,item)=>withItemBusy(sessionId,item.id,async()=>{
    await client.forget({
      scope:item.scope,
      scopeId:item.scopeId,
      id:item.id,
      expectedRevision:item.revision,
    });
    setEntry(sessionId,cur=>{
      const busyIds={...cur.busyIds};
      delete busyIds[item.id];
      return {...cur,busyIds,items:cur.items.filter(i=>i.id!==item.id)};
    });
    showToast(sessionId,'已撤销该条记忆');
    notifyChanged();
    return true;
  });

  const accept=(sessionId,item)=>withItemBusy(sessionId,item.id,async()=>{
    const updated=await client.update({
      scope:item.scope,
      scopeId:item.scopeId,
      id:item.id,
      expectedRevision:item.revision,
      patch:{status:'active'},
    });
    setEntry(sessionId,cur=>{
      const busyIds={...cur.busyIds};
      delete busyIds[item.id];
      return {
        ...cur,
        busyIds,
        items:cur.items.map(i=>i.id===item.id?{...i,status:'active',revision:updated.revision}:i),
      };
    });
    notifyChanged();
    return updated;
  });

  const reject=(sessionId,item)=>withItemBusy(sessionId,item.id,async()=>{
    await client.update({
      scope:item.scope,
      scopeId:item.scopeId,
      id:item.id,
      expectedRevision:item.revision,
      patch:{status:'rejected'},
    });
    setEntry(sessionId,cur=>{
      const busyIds={...cur.busyIds};
      delete busyIds[item.id];
      return {...cur,busyIds,items:cur.items.filter(i=>i.id!==item.id)};
    });
    showToast(sessionId,'已忽略该条建议');
    notifyChanged();
    return true;
  });

  const dismiss=async sessionId=>{
    const cur=entries.get(sessionId);
    clearPolls(sessionId);
    setEntry(sessionId,c=>({...c,items:[],error:''}));
    try{
      await client.dismissReceipts(sessionId,cur?.turnKey??undefined);
    }catch{}
  };

  return {
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener);},
    getSnapshot(){return snapshot;},
    getSession(sessionId){return (sessionId&&snapshot.entries.get(sessionId))||EMPTY_RECEIPTS;},
    retain,
    sync,
    clearLocal,
    undo,
    accept,
    reject,
    dismiss,
  };
}

let sharedReceiptStore=null;
export function memoryReceiptStore(){
  if(!sharedReceiptStore)sharedReceiptStore=createMemoryReceiptStore();
  return sharedReceiptStore;
}

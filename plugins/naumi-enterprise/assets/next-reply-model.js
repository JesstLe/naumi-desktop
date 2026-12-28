export const EMPTY_TARGET=Object.freeze({
  enabled:true,
  status:'idle',
  turnKey:null,
  candidates:[],
  dismissed:false,
  updatedAt:null,
  manualError:false,
});

export function targetKey(scope,id){
  return `${scope}:${id}`;
}

export function cycleCandidateIndex(current,count,delta){
  if(!Number.isInteger(count)||count<=0)return 0;
  const base=Number.isInteger(current)&&current>=0&&current<count?current:0;
  return (base+delta%count+count)%count;
}

/**
 * Pure presentation predicate: determines what the input candidate bar renders.
 * Always hides while running, editing a non-empty draft, attaching files,
 * invoking slash commands, or having queued messages waiting.
 */
export function resolveCandidatePresentation({
  enabled=true,
  running=false,
  removed=false,
  disabled=false,
  draft='',
  attachmentCount=0,
  phase='plain',
  claimActive=false,
  queueLength=0,
  state=EMPTY_TARGET,
  showLoading=false,
}){
  if(!enabled||removed||disabled||running)return 'hidden';
  if(String(draft??'')!==''||attachmentCount>0||claimActive||(phase&&phase!=='plain')||queueLength>0)return 'hidden';
  if(!state||state.dismissed||state.status==='disabled')return 'hidden';
  if(Array.isArray(state.candidates)&&state.candidates.length>0)return 'candidates';
  if(state.status==='pending'&&showLoading)return 'loading';
  if(state.status==='error'&&state.manualError)return 'error';
  return 'hidden';
}

export function createNextReplyStore({
  fetchImpl=(...args)=>fetch(...args),
  pollIntervalMs=400,
  maxPolls=35,
  settleFollowUpMs=260,
  roomFollowUpMs=360,
}={}){
  const listeners=new Set();
  const targets=new Map();
  const subscribers=new Map();
  const polls=new Map();
  const followUps=new Map();
  const controllers=new Map();
  const manualPending=new Set();
  let settings={enabled:true,loaded:false,saving:false,error:''};
  let version=0;
  let snapshotCache={version,settings,targets};

  const emit=()=>{
    version+=1;
    snapshotCache={version,settings:{...settings},targets};
    for(const cb of listeners){
      try{cb();}catch{}
    }
  };

  const stopTimer=(map,key)=>{
    const timer=map.get(key);
    if(timer!==undefined){
      clearTimeout(timer);
      map.delete(key);
    }
  };

  const abortFetch=key=>{
    const ctrl=controllers.get(key);
    if(ctrl){
      controllers.delete(key);
      ctrl.abort();
    }
  };

  const setTarget=(key,next)=>{
    targets.set(key,Object.freeze(next));
    emit();
  };

  const getTarget=(scope,id)=>targets.get(targetKey(scope,id))??EMPTY_TARGET;

  const schedulePoll=(scope,id,attempt=0)=>{
    const key=targetKey(scope,id);
    stopTimer(polls,key);
    if((subscribers.get(key)??0)<=0||attempt>=maxPolls||!settings.enabled)return;
    const timer=setTimeout(()=>{
      polls.delete(key);
      if((subscribers.get(key)??0)<=0||!settings.enabled)return;
      if(typeof document!=='undefined'&&document.hidden){
        schedulePoll(scope,id,attempt);
        return;
      }
      void syncTarget(scope,id,{pollAttempt:attempt+1});
    },pollIntervalMs);
    polls.set(key,timer);
  };

  const applyServerPayload=(scope,id,data,{pollAttempt=0,settleFollowUp=false}={})=>{
    const key=targetKey(scope,id);
    if(typeof data?.enabled==='boolean'&&data.enabled!==settings.enabled){
      settings={...settings,enabled:data.enabled,loaded:true};
    }
    const status=typeof data?.status==='string'?data.status:'idle';
    const candidates=Array.isArray(data?.candidates)?data.candidates.filter(c=>typeof c?.text==='string'&&c.text.trim()):[];
    const dismissed=Boolean(data?.dismissed);
    const isManual=manualPending.has(key);
    if(status!=='pending')manualPending.delete(key);
    const prev=targets.get(key)??EMPTY_TARGET;
    const next={
      enabled:data?.enabled!==false,
      status,
      turnKey:typeof data?.turnKey==='string'?data.turnKey:null,
      candidates,
      dismissed,
      updatedAt:data?.updatedAt??null,
      manualError:status==='error'&&isManual,
    };
    setTarget(key,next);
    if(status==='pending'){
      stopTimer(followUps,key);
      schedulePoll(scope,id,pollAttempt);
    }else{
      stopTimer(polls,key);
      if(settleFollowUp&&status==='idle'&&!dismissed&&settings.enabled&&(subscribers.get(key)??0)>0){
        // Handle slight race where client observes turn end right before host marks pending.
        stopTimer(followUps,key);
        const delay=scope==='room'?roomFollowUpMs:settleFollowUpMs;
        const prevTurn=prev.turnKey;
        const timer=setTimeout(()=>{
          followUps.delete(key);
          if((subscribers.get(key)??0)<=0||!settings.enabled)return;
          const current=targets.get(key);
          if(current&&current.status==='idle'&&current.turnKey===prevTurn){
            void syncTarget(scope,id,{pollAttempt:0,settleFollowUp:false});
          }
        },delay);
        followUps.set(key,timer);
      }
    }
    return next;
  };

  const syncTarget=async(scope,id,{pollAttempt=0,settleFollowUp=false}={})=>{
    if(!id)return EMPTY_TARGET;
    const key=targetKey(scope,id);
    abortFetch(key);
    const ctrl=new AbortController();
    controllers.set(key,ctrl);
    const query=scope==='room'?`roomId=${encodeURIComponent(id)}`:`sessionId=${encodeURIComponent(id)}`;
    try{
      const res=await fetchImpl(`/naumi/next-reply?${query}`,{credentials:'same-origin',cache:'no-store',signal:ctrl.signal});
      if(ctrl.signal.aborted)return getTarget(scope,id);
      if(!res.ok)return getTarget(scope,id);
      const data=await res.json();
      if(ctrl.signal.aborted)return getTarget(scope,id);
      return applyServerPayload(scope,id,data,{pollAttempt,settleFollowUp});
    }catch{
      return getTarget(scope,id);
    }finally{
      if(controllers.get(key)===ctrl)controllers.delete(key);
    }
  };

  const refresh=async(scope,id)=>{
    if(!id||!settings.enabled)return EMPTY_TARGET;
    const key=targetKey(scope,id);
    stopTimer(polls,key);
    stopTimer(followUps,key);
    abortFetch(key);
    manualPending.add(key);
    const prev=getTarget(scope,id);
    setTarget(key,{...prev,status:'pending',dismissed:false,manualError:false});
    const ctrl=new AbortController();
    controllers.set(key,ctrl);
    const body=scope==='room'?{action:'refresh',roomId:id}:{action:'refresh',sessionId:id};
    try{
      const res=await fetchImpl('/naumi/next-reply',{
        method:'POST',
        credentials:'same-origin',
        cache:'no-store',
        headers:{'Content-Type':'application/json','x-naumi-next-reply':'1'},
        body:JSON.stringify(body),
        signal:ctrl.signal,
      });
      if(ctrl.signal.aborted)return getTarget(scope,id);
      if(!res.ok){
        manualPending.delete(key);
        const failed={...prev,status:'error',candidates:prev.candidates,dismissed:false,manualError:true};
        setTarget(key,failed);
        return failed;
      }
      const data=await res.json();
      if(ctrl.signal.aborted)return getTarget(scope,id);
      return applyServerPayload(scope,id,data,{pollAttempt:0,settleFollowUp:false});
    }catch{
      if(ctrl.signal.aborted)return getTarget(scope,id);
      manualPending.delete(key);
      const failed={...prev,status:'error',candidates:prev.candidates,dismissed:false,manualError:true};
      setTarget(key,failed);
      return failed;
    }finally{
      if(controllers.get(key)===ctrl)controllers.delete(key);
    }
  };

  const dismiss=async(scope,id)=>{
    if(!id)return EMPTY_TARGET;
    const key=targetKey(scope,id);
    stopTimer(polls,key);
    stopTimer(followUps,key);
    manualPending.delete(key);
    const prev=getTarget(scope,id);
    const optimistic={...prev,dismissed:true,candidates:[],manualError:false};
    setTarget(key,optimistic);
    if(!prev.turnKey)return optimistic;
    const body=scope==='room'
      ?{action:'dismiss',roomId:id,turnKey:prev.turnKey}
      :{action:'dismiss',sessionId:id,turnKey:prev.turnKey};
    try{
      await fetchImpl('/naumi/next-reply',{
        method:'POST',
        credentials:'same-origin',
        cache:'no-store',
        headers:{'Content-Type':'application/json','x-naumi-next-reply':'1'},
        body:JSON.stringify(body),
      });
    }catch{}
    return optimistic;
  };

  const clearLocal=(scope,id)=>{
    if(!id)return;
    const key=targetKey(scope,id);
    stopTimer(polls,key);
    stopTimer(followUps,key);
    abortFetch(key);
    manualPending.delete(key);
    if(targets.has(key)){
      setTarget(key,{...EMPTY_TARGET,enabled:settings.enabled});
    }
  };

  const fetchSettings=async()=>{
    try{
      const res=await fetchImpl('/naumi/next-reply/settings',{credentials:'same-origin',cache:'no-store'});
      if(!res.ok)return settings;
      const data=await res.json();
      settings={enabled:data?.enabled!==false,loaded:true,saving:false,error:''};
      emit();
    }catch{}
    return settings;
  };

  const setEnabled=async enabled=>{
    const prev=settings.enabled;
    settings={...settings,saving:true,error:''};
    emit();
    try{
      const res=await fetchImpl('/naumi/next-reply/settings',{
        method:'POST',
        credentials:'same-origin',
        cache:'no-store',
        headers:{'Content-Type':'application/json','x-naumi-next-reply':'1'},
        body:JSON.stringify({enabled:Boolean(enabled)}),
      });
      if(!res.ok)throw Error('SETTINGS_SAVE_FAILED');
      const data=await res.json();
      settings={enabled:data?.enabled!==false,loaded:true,saving:false,error:''};
      if(!settings.enabled){
        for(const key of [...polls.keys()])stopTimer(polls,key);
        for(const key of [...followUps.keys()])stopTimer(followUps,key);
        for(const key of [...controllers.keys()])abortFetch(key);
        manualPending.clear();
        for(const [key,entry] of targets){
          targets.set(key,Object.freeze({...entry,enabled:false,status:'disabled',candidates:[],manualError:false}));
        }
      }
      emit();
      return settings;
    }catch{
      settings={...settings,enabled:prev,saving:false,error:'设置保存失败，请稍后重试'};
      emit();
      throw Error('SETTINGS_SAVE_FAILED');
    }
  };

  const subscribe=cb=>{
    listeners.add(cb);
    return()=>listeners.delete(cb);
  };

  const retainTarget=(scope,id)=>{
    if(!id)return()=>{};
    const key=targetKey(scope,id);
    subscribers.set(key,(subscribers.get(key)??0)+1);
    return()=>{
      const next=(subscribers.get(key)??1)-1;
      if(next<=0){
        subscribers.delete(key);
        stopTimer(polls,key);
        stopTimer(followUps,key);
        abortFetch(key);
      }else{
        subscribers.set(key,next);
      }
    };
  };

  const dispose=()=>{
    for(const key of [...polls.keys()])stopTimer(polls,key);
    for(const key of [...followUps.keys()])stopTimer(followUps,key);
    for(const key of [...controllers.keys()])abortFetch(key);
    listeners.clear();
    subscribers.clear();
    manualPending.clear();
  };

  return {
    subscribe,
    getSnapshot:()=>snapshotCache,
    getTarget,
    retainTarget,
    syncTarget,
    refresh,
    dismiss,
    clearLocal,
    fetchSettings,
    setEnabled,
    dispose,
  };
}

let singleton=null;
export function nextReplyStore(){
  if(!singleton)singleton=createNextReplyStore();
  return singleton;
}

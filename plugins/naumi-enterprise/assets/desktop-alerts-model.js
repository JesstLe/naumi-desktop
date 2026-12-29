/**
 * Desktop Turn & Approval Alerts model:
 * Tracks live state transitions (running -> completed/error, none -> pendingInteraction,
 * and background Bot task completion/waiting/failure) with strict anti-spam baseline arming & cooldown.
 */

export const ALERTS_SETTINGS_KEY='naumi.desktopAlerts.v1';

export const DEFAULT_ALERT_SETTINGS={
  enabled:true,
  onlyWhenAway:true, // When focused on the EXACT same session, suppress redundant alert
  sound:true,
  onCompleted:true,
  onApproval:true,
  onError:true,
};

export function normalizeAlertSettings(raw){
  if(!raw||typeof raw!=='object')return {...DEFAULT_ALERT_SETTINGS};
  return {
    enabled:typeof raw.enabled==='boolean'?raw.enabled:DEFAULT_ALERT_SETTINGS.enabled,
    onlyWhenAway:typeof raw.onlyWhenAway==='boolean'?raw.onlyWhenAway:DEFAULT_ALERT_SETTINGS.onlyWhenAway,
    sound:typeof raw.sound==='boolean'?raw.sound:DEFAULT_ALERT_SETTINGS.sound,
    onCompleted:typeof raw.onCompleted==='boolean'?raw.onCompleted:DEFAULT_ALERT_SETTINGS.onCompleted,
    onApproval:typeof raw.onApproval==='boolean'?raw.onApproval:DEFAULT_ALERT_SETTINGS.onApproval,
    onError:typeof raw.onError==='boolean'?raw.onError:DEFAULT_ALERT_SETTINGS.onError,
  };
}

export function readAlertSettings(storage=typeof localStorage!=='undefined'?localStorage:null){
  try{
    const raw=storage?.getItem?.(ALERTS_SETTINGS_KEY);
    return raw?normalizeAlertSettings(JSON.parse(raw)):{...DEFAULT_ALERT_SETTINGS};
  }catch{
    return {...DEFAULT_ALERT_SETTINGS};
  }
}

export function writeAlertSettings(next,storage=typeof localStorage!=='undefined'?localStorage:null){
  const clean=normalizeAlertSettings(next);
  try{storage?.setItem?.(ALERTS_SETTINGS_KEY,JSON.stringify(clean));}catch{}
  return clean;
}

/**
 * Decide delivery channel for a newly emitted alert event based on user focus & settings:
 * - `'none'`: user is actively viewing that exact session and `onlyWhenAway` is enabled
 * - `'os'`: window is hidden / unfocused -> fire native desktop OS notification
 * - `'inapp'`: window is focused, but user is on a DIFFERENT session -> show clickable in-app banner
 */
export function selectAlertChannel({
  settings=DEFAULT_ALERT_SETTINGS,
  windowFocused=true,
  documentVisible=true,
  viewingSessionIds=new Set(),
  targetSessionId='',
  kind='completed',
}){
  if(!settings.enabled)return 'none';
  if(kind==='completed'&&!settings.onCompleted)return 'none';
  if(kind==='approval'&&!settings.onApproval)return 'none';
  if(kind==='error'&&!settings.onError)return 'none';

  const windowActive=Boolean(windowFocused&&documentVisible);
  const viewingSame=Boolean(targetSessionId&&viewingSessionIds.has(targetSessionId));

  if(!windowActive)return 'os';
  if(viewingSame&&settings.onlyWhenAway)return 'none';
  return 'inapp';
}

function pendingInteractionKey(pending){
  if(!pending)return '';
  if(typeof pending==='string')return pending;
  const kind=pending.kind??pending.type??'pending';
  const id=pending.id??pending.callId??pending.requestId??'';
  return `${kind}:${id}`;
}

/**
 * Stateful edge detector for session status & Bot background task status.
 * First snapshot arms the baseline (never fires for historical completed turns on page load).
 */
export function createAlertTracker({cooldownMs=4000,now=()=>Date.now()}={}){
  let armedSessions=false;
  let armedTasks=false;
  const prevSessions=new Map(); // sessionId -> { running, pendingKey }
  const prevTasks=new Map();    // taskId -> status
  const cooldowns=new Map();    // dedupeKey -> timestamp

  const shouldEmit=(dedupeKey)=>{
    const t=now();
    const last=cooldowns.get(dedupeKey);
    if(last!==undefined&&t-last<cooldownMs)return false;
    cooldowns.set(dedupeKey,t);
    if(cooldowns.size>120){
      for(const [k,v] of cooldowns){
        if(t-v>=cooldownMs*4)cooldowns.delete(k);
      }
    }
    return true;
  };

  return {
    /**
     * Observe native `sessionStatus` map (`Map<sessionId, { running, pendingInteraction, error? }>`).
     * Returns newly triggered alert descriptors: `{ id, kind, sessionId, title, body }`.
     */
    observeSessions(statusMap,{resolveTitle=(id)=>id||'对话'}={}){
      const alerts=[];
      const entries=statusMap instanceof Map
        ?[...statusMap.entries()]
        :statusMap&&typeof statusMap==='object'
          ?Object.entries(statusMap)
          :[];

      if(!armedSessions){
        for(const [sid,st] of entries){
          prevSessions.set(sid,{
            running:st?.running===true,
            pendingKey:pendingInteractionKey(st?.pendingInteraction),
          });
        }
        armedSessions=true;
        return alerts;
      }

      const activeIds=new Set();
      for(const [sid,st] of entries){
        activeIds.add(sid);
        const running=st?.running===true;
        const pKey=pendingInteractionKey(st?.pendingInteraction);
        const prev=prevSessions.get(sid);

        if(pKey&&pKey!==prev?.pendingKey){
          const label=resolveTitle(sid);
          const isApproval=st?.pendingInteraction?.kind==='approval'||/approval/i.test(pKey);
          const dedupe=`session:${sid}:approval:${pKey}`;
          if(shouldEmit(dedupe)){
            alerts.push({
              id:dedupe,
              kind:'approval',
              sessionId:sid,
              title:isApproval?`${label} · 等待审批`:`${label} · 需要你确认`,
              body:isApproval?'有工具操作正在等待你的授权确认，点击前往处理。':'AI 提出了需要你选择或确认的问题，点击查看。',
            });
          }
        }else if(prev?.running===true&&!running&&!pKey){
          const label=resolveTitle(sid);
          const hasError=Boolean(st?.error||st?.failed||st?.lastError);
          const kind=hasError?'error':'completed';
          const dedupe=`session:${sid}:${kind}`;
          if(shouldEmit(dedupe)){
            alerts.push({
              id:dedupe,
              kind,
              sessionId:sid,
              title:hasError?`${label} · 执行异常`:`${label} · 已完成回复`,
              body:hasError?'本轮对话执行遇到异常，点击查看详情。':'回复已生成完毕，点击查看结果。',
            });
          }
        }

        prevSessions.set(sid,{running,pendingKey:pKey});
      }

      for(const oldId of [...prevSessions.keys()]){
        if(!activeIds.has(oldId))prevSessions.delete(oldId);
      }
      return alerts;
    },

    /**
     * Observe Bot background tasks array from `taskActivity()`.
     */
    observeTasks(tasks=[],{resolveBotName=()=>'Bot'}={}){
      const alerts=[];
      if(!Array.isArray(tasks))return alerts;

      if(!armedTasks){
        for(const t of tasks){
          if(t?.id)prevTasks.set(t.id,t.status);
        }
        armedTasks=true;
        return alerts;
      }

      const activeTaskIds=new Set();
      for(const t of tasks){
        if(!t?.id)continue;
        activeTaskIds.add(t.id);
        const prev=prevTasks.get(t.id);
        const next=t.status;
        if(prev&&prev!==next){
          const botName=resolveBotName(t.targetBotId);
          const targetSessionId=t.targetSessionId||t.sourceSessionId||'';
          const subject=String(t.subject||'后台任务').slice(0,60);
          if(next==='waiting'){
            const dedupe=`task:${t.id}:waiting:${t.revision??0}`;
            if(shouldEmit(dedupe)){
              alerts.push({
                id:dedupe,
                kind:'approval',
                sessionId:targetSessionId,
                title:`${botName} · 任务待确认`,
                body:`「${subject}」正在等待你的确认。`,
              });
            }
          }else if(next==='completed'&&['queued','starting','running','waiting'].includes(prev)){
            const dedupe=`task:${t.id}:completed:${t.revision??0}`;
            if(shouldEmit(dedupe)){
              alerts.push({
                id:dedupe,
                kind:'completed',
                sessionId:targetSessionId,
                title:`${botName} · 后台任务已完成`,
                body:`「${subject}」已执行完毕，点击查看成果。`,
              });
            }
          }else if(['failed','interrupted'].includes(next)&&['queued','starting','running','waiting'].includes(prev)){
            const dedupe=`task:${t.id}:error:${t.revision??0}`;
            if(shouldEmit(dedupe)){
              alerts.push({
                id:dedupe,
                kind:'error',
                sessionId:targetSessionId,
                title:`${botName} · 任务执行异常`,
                body:`「${subject}」未能正常完成，点击排查。`,
              });
            }
          }
        }
        prevTasks.set(t.id,next);
      }

      for(const oldId of [...prevTasks.keys()]){
        if(!activeTaskIds.has(oldId))prevTasks.delete(oldId);
      }
      return alerts;
    },

    reset(){
      armedSessions=false;
      armedTasks=false;
      prevSessions.clear();
      prevTasks.clear();
      cooldowns.clear();
    },
  };
}

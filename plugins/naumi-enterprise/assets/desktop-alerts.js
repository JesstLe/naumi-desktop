import {botCatalog,currentSessionId} from './bot-sidebar-model.js';
import {taskActivity} from './bot-task-model.js';
import {openSideChatSessionIds,openSessionInSideChat,resolveSideChatLabel} from './side-chat-model.js';
import {
  ALERTS_SETTINGS_KEY,
  readAlertSettings,
  writeAlertSettings,
  selectAlertChannel,
  createAlertTracker,
} from './desktop-alerts-model.js';

function playSoftChime(kind='completed'){
  try{
    const AudioCtx=globalThis.AudioContext??globalThis.webkitAudioContext;
    if(!AudioCtx)return;
    const ac=new AudioCtx();
    const now=ac.currentTime;
    const notes=kind==='approval'?[659.25,880]:kind==='error'?[440,349.23]:[587.33,783.99];
    notes.forEach((freq,i)=>{
      const osc=ac.createOscillator();
      const gain=ac.createGain();
      osc.type='sine';
      osc.frequency.setValueAtTime(freq,now+i*0.11);
      gain.gain.setValueAtTime(0.0001,now+i*0.11);
      gain.gain.exponentialRampToValueAtTime(0.045,now+i*0.11+0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001,now+i*0.11+0.22);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now+i*0.11);
      osc.stop(now+i*0.11+0.24);
    });
    setTimeout(()=>{void ac.close().catch(()=>{});},700);
  }catch{}
}

/**
 * Install Desktop Turn & Approval Alerts:
 * - Native OS Notification (via naumiDesktop.notifyTurn or Web Notification) when window is backgrounded/unfocused
 * - Clickable non-blocking in-app alert stack (with "查看" and "并列" buttons) when focused on a DIFFERENT session
 * - General Settings panel section with granular switches & Test Notification button
 */
export function installDesktopAlertsUI(ctx,React,createPortal){
  return ctx.inject(['sessions','uiWorkspace','layout','slots'],scope=>mountAlerts(scope,React,createPortal));
}

function mountAlerts(ctx,React,createPortal){
  const h=React.createElement;
  const {useEffect,useRef,useState,useSyncExternalStore}=React;
  const botsSource=botCatalog();
  const activitySource=taskActivity();
  const disposers=[];
  const add=d=>{if(typeof d==='function')disposers.push(d);};

  // Shared reactive settings & in-app alert banner queue
  let settings=readAlertSettings();
  let banners=[];
  const listeners=new Set();
  const emit=()=>{for(const fn of listeners)fn();};
  const subscribe=fn=>{listeners.add(fn);return()=>listeners.delete(fn);};
  let stateSnap={settings,banners};
  const publish=()=>{stateSnap={settings,banners};emit();};
  const updateSettings=patch=>{
    settings=writeAlertSettings({...settings,...patch});
    publish();
  };
  const dismissBanner=id=>{
    const next=banners.filter(b=>b.uid!==id);
    if(next.length!==banners.length){banners=next;publish();}
  };
  const pushBanner=item=>{
    const uid=`a-${Date.now()}-${Math.random().toString(36).slice(2,7)}`;
    banners=[{...item,uid},...banners].slice(0,3);
    publish();
    const timer=setTimeout(()=>dismissBanner(uid),7500);
    return()=>clearTimeout(timer);
  };

  if(typeof window!=='undefined'){
    const onStorage=e=>{
      if(e.key===ALERTS_SETTINGS_KEY||e.key===null){
        settings=readAlertSettings();
        publish();
      }
    };
    window.addEventListener('storage',onStorage);
    add(()=>window.removeEventListener('storage',onStorage));
  }

  const jumpToSession=sessionId=>{
    if(!sessionId)return;
    try{
      ctx.layout.beginNavigation?.();
      ctx.uiWorkspace.openSession(sessionId);
    }catch(err){
      console.error('Naumi desktop alert jump:',err);
    }
  };

  // Clicking a native Electron OS notification wakes the window and jumps straight to the session
  const bridge=globalThis.naumiDesktop;
  if(bridge?.onNotificationFocus){
    add(bridge.onNotificationFocus(payload=>{
      if(payload?.sessionId)jumpToSession(payload.sessionId);
    }));
  }

  function deliverAlert(alert,{forceInApp=false,viewingSessionIds=new Set()}={}){
    const channel=forceInApp
      ?'inapp'
      :selectAlertChannel({
        settings,
        windowFocused:typeof document!=='undefined'?document.hasFocus():true,
        documentVisible:typeof document!=='undefined'?document.visibilityState==='visible':true,
        viewingSessionIds,
        targetSessionId:alert.sessionId,
        kind:alert.kind,
      });

    if(channel==='none')return;
    if(settings.sound)playSoftChime(alert.kind);

    if(channel==='os'){
      if(bridge?.notifyTurn){
        void bridge.notifyTurn({
          title:alert.title,
          body:alert.body,
          sessionId:alert.sessionId,
          kind:alert.kind,
          tag:alert.id,
        }).catch(()=>{});
        return;
      }
      if(typeof Notification==='function'&&Notification.permission==='granted'){
        try{
          const n=new Notification(alert.title,{body:alert.body,tag:alert.id});
          n.onclick=()=>{
            try{window.focus();}catch{}
            if(alert.sessionId)jumpToSession(alert.sessionId);
            n.close();
          };
          return;
        }catch{}
      }
      // If web Notification permission not granted, still display banner so user sees it on return
      pushBanner(alert);
      return;
    }

    pushBanner(alert);
  }

  // Headless observer + in-app floating alert banners mounted in shell.overlay
  function AlertsObserverAndStack({useSessions,useSessionStatus,usePanelInfo}){
    const sessions=useSessions(s=>s);
    const statusMap=useSessionStatus(s=>s);
    const panelId=usePanelInfo(s=>s.activePanelId);
    const jobs=useSyncExternalStore(activitySource.subscribe,activitySource.getSnapshot,activitySource.getSnapshot);
    const botsSnap=useSyncExternalStore(botsSource.subscribe,botsSource.getSnapshot,botsSource.getSnapshot);
    const uiState=useSyncExternalStore(subscribe,()=>stateSnap,()=>stateSnap);
    const trackerRef=useRef(null);
    trackerRef.current??=createAlertTracker();

    const mainSid=currentSessionId(sessions,panelId);
    const sidebarRight=ctx.get?.('sidebarRight');
    const viewingSet=()=>{
      const set=new Set();
      if(mainSid)set.add(mainSid);
      const openTabs=sidebarRight?.openTabs?.getSnapshot?.()??[];
      const hostId=sidebarRight?.mounted?.getSnapshot?.()||mainSid;
      for(const sid of openSideChatSessionIds(openTabs,hostId))set.add(sid);
      return set;
    };

    useEffect(()=>{
      const alerts=trackerRef.current.observeSessions(statusMap,{
        resolveTitle:sid=>resolveSideChatLabel({sessionId:sid,sessionsById:sessions.byId,bots:botsSnap.bots}),
      });
      if(!alerts.length)return;
      const viewing=viewingSet();
      for(const item of alerts)deliverAlert(item,{viewingSessionIds:viewing});
    },[statusMap]);

    useEffect(()=>{
      if(jobs.status!=='ready')return;
      const alerts=trackerRef.current.observeTasks(jobs.tasks,{
        resolveBotName:botId=>botsSnap.bots.find(b=>b.id===botId)?.name??'Bot',
      });
      if(!alerts.length)return;
      const viewing=viewingSet();
      for(const item of alerts)deliverAlert(item,{viewingSessionIds:viewing});
    },[jobs.revision,jobs.status]);

    if(!uiState.banners.length)return null;
    const stack=h('div',{className:'naumi-da-stack',role:'region','aria-label':'任务完成与待确认提醒'},
      uiState.banners.map(item=>h('article',{
        key:item.uid,
        className:'naumi-da-card',
        'data-alert-kind':item.kind,
        role:item.kind==='error'?'alert':'status',
      },
      h('div',{className:'naumi-da-head'},
        h('span',{className:'naumi-da-dot','aria-hidden':true}),
        h('strong',null,item.title),
        h('button',{
          type:'button',
          className:'naumi-da-close',
          'aria-label':'关闭提醒',
          onClick:()=>dismissBanner(item.uid),
        },'×'),
      ),
      h('p',{className:'naumi-da-body'},item.body),
      item.sessionId&&h('div',{className:'naumi-da-actions'},
        h('button',{
          type:'button',
          className:'naumi-da-btn is-primary',
          onClick:()=>{dismissBanner(item.uid);jumpToSession(item.sessionId);},
        },'前往查看'),
        h('button',{
          type:'button',
          className:'naumi-da-btn',
          onClick:()=>{dismissBanner(item.uid);openSessionInSideChat(ctx,item.sessionId);},
        },'右侧并列打开'),
      ))));

    return createPortal?createPortal(stack,document.body):stack;
  }

  add(ctx.slots.inject('shell.overlay',()=>ctx.slots.register({
    name:'shell.overlay',
    id:'naumi-desktop-alerts',
    order:96,
  },AlertsObserverAndStack)));

  // Native General Settings section
  function DesktopAlertsSettingsRow(){
    const ui=useSyncExternalStore(subscribe,()=>stateSnap,()=>stateSnap);
    const s=ui.settings;
    const [permHint,setPermHint]=useState('');

    const requestPermissionIfNeeded=async()=>{
      if(!bridge?.notifyTurn&&typeof Notification==='function'&&Notification.permission==='default'){
        const res=await Notification.requestPermission().catch(()=>'denied');
        if(res!=='granted')setPermHint('浏览器未授予系统通知权限，将在应用内弹出提醒。');
      }
    };

    const sendTest=async()=>{
      await requestPermissionIfNeeded();
      deliverAlert({
        id:'test-'+Date.now(),
        kind:'completed',
        sessionId:'',
        title:'Naumi 提醒测试',
        body:'后台对话完成或等待你确认审批时，会像这样及时提醒你。',
      },{forceInApp:true});
    };

    return h('div',{className:'naumi-da-settings','data-desktop-alerts-settings':true},
      h('div',{className:'naumi-da-settings-top'},
        h('div',null,
          h('div',{className:'naumi-da-settings-title'},'任务完成与待确认桌面提醒'),
          h('div',{className:'naumi-da-settings-desc'},'后台线程或 Bot 回复完成、等待工具审批或出现异常时发出系统弹窗与应用内提醒。'),
        ),
        h('button',{
          type:'button',
          role:'switch',
          'aria-checked':s.enabled,
          'aria-label':'开启任务完成与待确认桌面提醒',
          className:'naumi-nr-switch',
          onClick:()=>{
            const next=!s.enabled;
            updateSettings({enabled:next});
            if(next)void requestPermissionIfNeeded();
          },
        },h('span',{className:'naumi-nr-switch-thumb','aria-hidden':true})),
      ),
      s.enabled&&h('div',{className:'naumi-da-settings-opts'},
        h('label',{className:'naumi-da-check'},
          h('input',{type:'checkbox',checked:s.onlyWhenAway,onChange:e=>updateSettings({onlyWhenAway:e.target.checked})}),
          h('span',null,'仅在后台或离开当前会话时提醒（避免打扰正在看的对话）'),
        ),
        h('label',{className:'naumi-da-check'},
          h('input',{type:'checkbox',checked:s.sound,onChange:e=>updateSettings({sound:e.target.checked})}),
          h('span',null,'伴随柔和提示音'),
        ),
        h('div',{className:'naumi-da-kinds'},
          h('label',{className:'naumi-da-check'},
            h('input',{type:'checkbox',checked:s.onCompleted,onChange:e=>updateSettings({onCompleted:e.target.checked})}),
            h('span',null,'回复完成'),
          ),
          h('label',{className:'naumi-da-check'},
            h('input',{type:'checkbox',checked:s.onApproval,onChange:e=>updateSettings({onApproval:e.target.checked})}),
            h('span',null,'等待审批 / 提问'),
          ),
          h('label',{className:'naumi-da-check'},
            h('input',{type:'checkbox',checked:s.onError,onChange:e=>updateSettings({onError:e.target.checked})}),
            h('span',null,'执行异常'),
          ),
          h('button',{type:'button',className:'naumi-da-test-btn',onClick:()=>void sendTest()},'测试提醒'),
        ),
        permHint&&h('div',{className:'naumi-da-hint'},permHint),
      ),
    );
  }

  add(ctx.slots.inject('settings.general.item',()=>ctx.slots.register({
    name:'settings.general.item',
    id:'naumi-desktop-alerts-setting',
    order:17,
  },DesktopAlertsSettingsRow)));

  return()=>{
    for(const dispose of disposers.reverse()){
      try{dispose();}catch{}
    }
    listeners.clear();
  };
}

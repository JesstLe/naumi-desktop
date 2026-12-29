import {registerPaletteAction} from './command-palette-model.js';
import {
  SKYDIVE_OPEN_EVENT,
  SKYDIVE_MODES,
  skydiveApi,
  skydiveStatusText,
  skydiveErrorLabel,
} from './skydive-model.js';

const ICON_PATHS={
  float:'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Z M8 18h8 M12 14v4',
  grip:'M9 6h.01 M9 12h.01 M9 18h.01 M15 6h.01 M15 12h.01 M15 18h.01',
  stop:'M6 6h12v12H6Z',
  play:'m8 5 11 7-11 7V5Z',
  history:'M12 8v4l3 2 M3 12a9 9 0 1 0 3-6.7L3 8',
  close:'m6 6 12 12 M18 6 6 18',
};

export function installSkydiveUI(ctx,React,createPortal){
  return ctx.inject(['slots','sessions','uiWorkspace'],scope=>mountSkydive(scope,React,createPortal));
}

function mountSkydive(ctx,React,createPortal){
  const h=React.createElement;
  const {useEffect,useRef,useState}=React;
  const disposers=[];
  const add=d=>{if(typeof d==='function')disposers.push(d);};

  function SkyIcon({name,size=14}){
    return h('svg',{
      width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
      strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true,
    },h('path',{d:ICON_PATHS[name]??ICON_PATHS.float}));
  }

  function triggerSkydive({preferNative=true}={}){
    if(preferNative&&globalThis.naumiDesktop?.skydive?.toggle){
      void globalThis.naumiDesktop.skydive.toggle().catch(()=>{
        window.dispatchEvent(new CustomEvent(SKYDIVE_OPEN_EVENT,{detail:{toggle:true}}));
      });
      return;
    }
    window.dispatchEvent(new CustomEvent(SKYDIVE_OPEN_EVENT,{detail:{toggle:true}}));
  }

  // Register Ctrl+K Palette command
  add(registerPaletteAction({
    id:'skydive-overlay',
    title:'唤起 Skydive 桌面悬浮指挥框',
    subtitle:'Alt+Space 随时悬浮控屏 · Bypass / 接管 / 确认 / 屏幕引导四档模式 · 一键急停',
    keywords:['skydive','bypass','desktop','cua','float','overlay','悬浮框','全放行','控屏','桌面控制','急停'],
    icon:'spark',
    order:25,
    run:()=>triggerSkydive({preferNative:true}),
  }));

  // Floating bar + Header trigger component (mounted cleanly in conversation header so sidebar footer stays uncluttered!)
  function SkydiveSurface({sessionId}){
    const [open,setOpen]=useState(false);
    const [state,setState]=useState(null);
    const [prompt,setPrompt]=useState('');
    const [selectedTarget,setSelectedTarget]=useState('');
    const [showSteps,setShowSteps]=useState(false);
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [pos,setPos]=useState(null); // { x, y } custom drag coords
    const inputRef=useRef(null);
    const dragRef=useRef(null);

    const applyState=res=>{
      if(!res)return;
      setState(prev=>({...prev,...res,targets:res.targets??prev?.targets}));
    };

    const refresh=async({silent=true}={})=>{
      try{
        const res=await skydiveApi.state();
        applyState(res);
        if(res?.pendingConfirm&&!globalThis.naumiDesktop?.skydive)setOpen(true);
      }catch(err){
        if(!silent)setError(skydiveErrorLabel(err));
      }
    };

    // Listen for toggle event & keyboard shortcuts (when running outside Electron globalShortcut)
    useEffect(()=>{
      const onToggle=e=>{
        const detail=e?.detail||{};
        setOpen(prev=>detail.forceOpen?true:detail.forceClose?false:!prev);
      };
      const onKey=e=>{
        if(e.altKey&&!e.ctrlKey&&!e.metaKey&&e.code==='Space'&&!globalThis.naumiDesktop?.skydive){
          e.preventDefault();
          setOpen(v=>!v);
          return;
        }
        if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key==='Escape'){
          e.preventDefault();
          void skydiveApi.pause('hotkey').then(res=>{applyState(res);setOpen(true);}).catch(()=>{});
        }
      };
      window.addEventListener(SKYDIVE_OPEN_EVENT,onToggle);
      window.addEventListener('keydown',onKey);
      return()=>{
        window.removeEventListener(SKYDIVE_OPEN_EVENT,onToggle);
        window.removeEventListener('keydown',onKey);
      };
    },[]);

    useEffect(()=>{
      if(open){
        void refresh({silent:false});
        setTimeout(()=>inputRef.current?.focus(),20);
      }
    },[open]);

    // Light live poll while floating bar is open or CUA is running
    useEffect(()=>{
      if(!open&&!state?.busy&&!state?.pendingConfirm)return;
      const timer=setInterval(()=>void refresh({silent:true}),1200);
      return()=>clearInterval(timer);
    },[open,state?.busy,state?.pendingConfirm]);

    const onDragStart=e=>{
      if(e.button!==0)return;
      const box=e.currentTarget.closest('.naumi-sky-float');
      if(!box)return;
      const rect=box.getBoundingClientRect();
      dragRef.current={dx:e.clientX-rect.left,dy:e.clientY-rect.top,w:rect.width,h:rect.height};
      const onMove=ev=>{
        if(!dragRef.current)return;
        const nx=Math.max(10,Math.min(window.innerWidth-dragRef.current.w-10,ev.clientX-dragRef.current.dx));
        const ny=Math.max(10,Math.min(window.innerHeight-dragRef.current.h-10,ev.clientY-dragRef.current.dy));
        setPos({x:nx,y:ny});
      };
      const onUp=()=>{
        dragRef.current=null;
        window.removeEventListener('pointermove',onMove);
        window.removeEventListener('pointerup',onUp);
      };
      window.addEventListener('pointermove',onMove);
      window.addEventListener('pointerup',onUp);
    };

    const handleMode=async mode=>{
      setError('');
      try{applyState(await skydiveApi.setMode(mode));}
      catch(err){setError(skydiveErrorLabel(err));}
    };

    const handleStopOrResume=async()=>{
      setError('');
      try{
        const res=state?.paused?await skydiveApi.resume():await skydiveApi.pause('user');
        applyState(res);
      }catch(err){setError(skydiveErrorLabel(err));}
    };

    const handleConfirm=async decision=>{
      if(!state?.pendingConfirm)return;
      setError('');
      try{applyState(await skydiveApi.confirm(state.pendingConfirm.id,decision));}
      catch(err){setError(skydiveErrorLabel(err));}
    };

    const handleDispatch=async e=>{
      e.preventDefault();
      const text=prompt.trim();
      if(busy||!text)return;
      setBusy(true);setError('');
      try{
        const currentSid=sessionId||ctx.uiWorkspace?.currentSessionId?.()||'';
        const payload={text};
        if(selectedTarget.startsWith('bot:'))payload.targetBotId=selectedTarget.slice(4);
        else if(selectedTarget.startsWith('sess:'))payload.sessionId=selectedTarget.slice(5);
        else if(currentSid)payload.sessionId=currentSid;
        const res=await skydiveApi.dispatch(payload);
        setPrompt('');
        applyState(res);
      }catch(err){
        setError(skydiveErrorLabel(err));
      }finally{
        setBusy(false);
        inputRef.current?.focus();
      }
    };

    const dotState=state?.paused?'paused':state?.pendingConfirm?'confirm':state?.busy?'busy':state?.mode==='bypass'?'bypass':'idle';
    const bots=state?.targets?.bots??[];
    const liveSessions=state?.targets?.liveSessions??[];
    const hasNativeElectron=Boolean(globalThis.naumiDesktop?.skydive?.toggle);

    const pill=open&&createPortal(
      h('section',{
        className:'naumi-sky-float',
        role:'dialog',
        'aria-label':'Naumi Skydive 悬浮指挥框',
        'data-naumi-skydive':'true',
        'data-mode':state?.mode??'drive',
        'data-paused':String(Boolean(state?.paused)),
        style:pos?{left:`${pos.x}px`,top:`${pos.y}px`,transform:'none'}:undefined,
      },
      h('form',{className:'naumi-sky-row',onSubmit:handleDispatch},
        h('span',{
          className:'naumi-sky-handle',
          title:'按住拖动悬浮框位置',
          onPointerDown:onDragStart,
        },
        h(SkyIcon,{name:'grip',size:13}),
        h('span',{className:'naumi-sky-dot','data-state':dotState}),
        h('strong',null,'Skydive'),
        ),
        (bots.length>0||liveSessions.length>0)&&h('select',{
          className:'naumi-sky-target',
          'aria-label':'执行对象',
          value:selectedTarget,
          onChange:e=>setSelectedTarget(e.target.value),
        },
        h('option',{value:''},'当前会话 / 主 Bot'),
        ...bots.map(b=>h('option',{key:'bot:'+b.id,value:'bot:'+b.id},(b.isPrimary?'★ ':'')+b.name)),
        ...liveSessions
          .filter(s=>!bots.some(b=>b.sessionId===s.sessionId))
          .map(s=>h('option',{key:'sess:'+s.sessionId,value:'sess:'+s.sessionId},s.name)),
        ),
        h('input',{
          ref:inputRef,
          className:'naumi-sky-input',
          type:'text',
          placeholder:'输入桌面指令（Enter 发送）',
          value:prompt,
          disabled:busy,
          onChange:e=>setPrompt(e.target.value),
          onKeyDown:e=>{if(e.key==='Escape'){e.preventDefault();setOpen(false);}},
        }),
        h('div',{className:'naumi-sky-modes',role:'group','aria-label':'接管模式'},
          SKYDIVE_MODES.map(m=>h('button',{
            key:m.id,
            type:'button',
            className:'naumi-sky-mode'+(m.danger?' is-bypass':'')+((state?.mode??'drive')===m.id?' is-active':''),
            'aria-pressed':(state?.mode??'drive')===m.id,
            title:m.hint,
            onClick:()=>void handleMode(m.id),
          },m.label)),
        ),
        h('button',{
          type:'button',
          className:state?.paused?'naumi-sky-resume':'naumi-sky-stop',
          title:state?.paused?'恢复桌面接管':'紧急暂停桌面操作（Ctrl+Shift+Esc）',
          onClick:()=>void handleStopOrResume(),
        },h(SkyIcon,{name:state?.paused?'play':'stop',size:12}),state?.paused?'恢复':'急停'),
        h('button',{
          type:'button',
          className:'naumi-sky-icon-btn'+(showSteps?' is-active':''),
          title:'查看最近桌面步骤',
          onClick:()=>setShowSteps(v=>!v),
        },h(SkyIcon,{name:'history',size:14})),
        h('button',{
          type:'button',
          className:'naumi-sky-icon-btn',
          'aria-label':'收起悬浮框',
          title:'收起悬浮框',
          onClick:()=>setOpen(false),
        },h(SkyIcon,{name:'close',size:14})),
      ),
      state?.pendingConfirm&&h('div',{className:'naumi-sky-confirm',role:'alert'},
        h('div',{className:'naumi-sky-confirm-text'},
          h('strong',null,state.pendingConfirm.highRisk?'高危操作拦截 · 需确认':'预演确认 · 即将执行桌面操作'),
          h('span',null,state.pendingConfirm.summary),
        ),
        h('div',{className:'naumi-sky-confirm-btns'},
          h('button',{type:'button',className:'naumi-sky-allow',onClick:()=>void handleConfirm('allow')},'放行一次'),
          h('button',{type:'button',className:'naumi-sky-stop',onClick:()=>void handleConfirm('reject')},'拒绝'),
        ),
      ),
      error&&h('div',{className:'naumi-sky-error',role:'alert'},error),
      showSteps&&h('div',{className:'naumi-sky-steps'},
        (state?.recentSteps?.length??0)===0
          ?h('div',{className:'naumi-sky-steps-empty'},'暂无桌面操作记录。')
          :state.recentSteps.slice(0,6).map(step=>h('div',{key:step.id,className:'naumi-sky-step','data-kind':step.kind},
            h('span',null,step.summary),
          )),
      ),
      h('div',{className:'naumi-sky-foot'},
        h('span',{className:'naumi-sky-status'},skydiveStatusText(state)),
        h('span',{className:'naumi-sky-hint'},hasNativeElectron?'Alt+Space 全局唤起 · Ctrl+Shift+Esc 急停':'Ctrl+Shift+Esc 急停 · 鼠标抢占自动暂停'),
      ),
      ),
      document.body,
    );

    const hl=state?.highlight;
    const marker=open&&hl&&Number.isFinite(hl.x)&&Number.isFinite(hl.y)&&createPortal(
      h('div',{
        className:'naumi-sky-marker',
        'data-mode':hl.mode||'drive',
        style:{
          left:`${hl.width?Math.round((hl.x/hl.width)*100):50}%`,
          top:`${hl.height?Math.round((hl.y/hl.height)*100):50}%`,
        },
      },
      h('span',{className:'naumi-sky-marker-ring'}),
      h('span',{className:'naumi-sky-marker-tag'},hl.label||'目标位置'),
      ),
      document.body,
    );

    return h(React.Fragment,null,
      h('button',{
        type:'button',
        className:'naumi-browser-open naumi-sky-trigger',
        'aria-label':'打开 Skydive 桌面悬浮指挥框',
        title:'Skydive 桌面悬浮框（Alt+Space 全局唤起）',
        onClick:e=>triggerSkydive({preferNative:!e.shiftKey}),
      },
      h(SkyIcon,{name:'float',size:14}),
      '悬浮框',
      (state?.busy||state?.pendingConfirm||state?.paused)&&h('i',{className:'naumi-sky-trigger-dot','data-state':dotState}),
      ),
      pill,
      marker,
    );
  }

  add(ctx.slots.inject('conversation.session.header.actions',()=>ctx.slots.register({
    name:'conversation.session.header.actions',
    id:'naumi-skydive-float',
    order:82,
  },SkydiveSurface)));

  return()=>{
    for(const dispose of disposers.reverse()){
      try{dispose();}catch{}
    }
  };
}

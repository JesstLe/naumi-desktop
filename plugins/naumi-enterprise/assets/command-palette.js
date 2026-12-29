import {botCatalog,currentSessionId,threadOwnership} from './bot-sidebar-model.js';
import {createBotAvatar} from './bot-avatar.js';
import {groupCatalog} from './bot-chat-model.js';
import {taskActivity} from './bot-task-model.js';
import {openSessionInSideChat} from './side-chat-model.js';
import {openHandoffModal} from './handoff-model.js';
import {
  PALETTE_OPEN_EVENT,
  registeredPaletteActions,
  subscribePaletteActions,
  buildPaletteItems,
  readPaletteRecents,
  recordPaletteRecent,
} from './command-palette-model.js';

const ICONS={
  search:'M21 21l-4.35-4.35 M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z',
  spark:'M12 2.8 14.1 8.4 19.8 10.5 14.1 12.6 12 18.2 9.9 12.6 4.2 10.5 9.9 8.4Z',
  plus:'M12 5v14 M5 12h14',
  split:'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z M13 5v14',
  handoff:'M7 7h10l-3-3 M17 7l-3 3 M17 17H7l3 3 M7 17l3-3',
  chat:'M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.4 0-2.7-.3-3.9-.9L3 21l1.9-5.3A8.5 8.5 0 1 1 21 11.5Z',
  users:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M16 3a4 4 0 0 1 0 8 M22 21v-2a4 4 0 0 0-3-3.9 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  link:'m10 13 4-4 M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0 M16 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0',
  memory:'M12 3 3 7.5 12 12l9-4.5L12 3Z M3 12l9 4.5 9-4.5 M3 16.5 12 21l9-4.5',
  folder:'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z',
  terminal:'m4 17 6-6-6-6 M12 19h8',
  bell:'M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9 M13.73 21a2 2 0 0 1-3.46 0',
  diff:'M12 3v18 M5 8h4 M7 6v4 M15 16h4',
  clock:'M12 4a8 8 0 1 1-8 8 8 8 0 0 1 8-8z M12 8v5l3 2',
  play:'m8 5 11 7-11 7V5Z',
  branch:'M6 3v12 M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M18 9a9 9 0 0 1-9 9',
};

function isMac(){
  return typeof navigator!=='undefined'&&/Mac|iPhone|iPad/i.test(navigator.platform||navigator.userAgent||'');
}

function openNativeSettings(tabLabel){
  if(typeof document==='undefined')return;
  const selectTab=()=>{
    const dialog=document.querySelector('[data-shortcut-modal="settings"]');
    if(!dialog)return false;
    if(!tabLabel)return true;
    const btn=[...dialog.querySelectorAll('nav button')].find(b=>b.textContent?.trim()===tabLabel);
    if(btn&&btn.getAttribute('aria-current')!=='true')btn.click();
    return true;
  };
  if(selectTab())return;
  const trigger=document.querySelector('[data-slot="settings.trigger"]')?.closest?.('button')
    ??document.querySelector('[data-slot="settings.trigger"]')
    ??document.querySelector('aside button[aria-haspopup="dialog"]');
  trigger?.click();
  let tries=0;
  const tick=()=>{if(!selectTab()&&++tries<25)requestAnimationFrame(tick);};
  requestAnimationFrame(tick);
}

/**
 * Install Global Command Palette (Ctrl+K / Cmd+K) with full fuzzy search across
 * Actions, Bots, Groups, Threads & Pages, plus Alt+Enter direct Side Chat opening.
 */
export function installCommandPaletteUI(ctx,React,createPortal){
  return ctx.inject(['sessions','uiWorkspace','layout','slots'],scope=>mountPalette(scope,React,createPortal));
}

function mountPalette(ctx,React,createPortal){
  const h=React.createElement;
  const {useEffect,useMemo,useRef,useState,useSyncExternalStore}=React;
  const botsSource=botCatalog();
  const groupsSource=groupCatalog();
  const activitySource=taskActivity();
  const Avatar=createBotAvatar(React);
  const disposers=[];
  const add=d=>{if(typeof d==='function')disposers.push(d);};
  const shortcutText=isMac()?'⌘K':'Ctrl+K';

  function PaletteIcon({name,size=15}){
    return h('svg',{
      width:size,
      height:size,
      viewBox:'0 0 24 24',
      fill:'none',
      stroke:'currentColor',
      strokeWidth:1.75,
      strokeLinecap:'round',
      strokeLinejoin:'round',
      'aria-hidden':true,
    },h('path',{d:ICONS[name]??ICONS.spark}));
  }

  function emitToggle(){
    window.dispatchEvent(new CustomEvent(PALETTE_OPEN_EVENT,{detail:{toggle:true}}));
  }

  // Register shortcut in native Shortcuts catalog when available
  add(ctx.inject(['shortcuts'],scope=>scope.effect(()=>scope.shortcuts.register({
    id:'naumi.command-palette',
    label:()=>'全局命令面板',
    aliases:['command palette','search','quick open','命令面板','全局搜索'],
    defaults:{
      'desktop:macos':{code:'KeyK',modifiers:['primary']},
      'desktop:windows':{code:'KeyK',modifiers:['primary']},
      'desktop:linux':{code:'KeyK',modifiers:['primary']},
      'web:macos':{code:'KeyK',modifiers:['primary']},
      'web:windows':{code:'KeyK',modifiers:['primary']},
      'web:linux':{code:'KeyK',modifiers:['primary']},
    },
    run:()=>emitToggle(),
  }),'naumi-command-palette: shortcut')));

  // Fallback Ctrl+K / Cmd+K listener (covers focus inside editors & non-shortcut builds)
  if(typeof window!=='undefined'){
    const onGlobalKey=e=>{
      if(e.defaultPrevented||e.isComposing||e.keyCode===229)return;
      if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&(e.code==='KeyK'||e.key?.toLowerCase()==='k')){
        e.preventDefault();
        emitToggle();
      }
    };
    window.addEventListener('keydown',onGlobalKey);
    add(()=>window.removeEventListener('keydown',onGlobalKey));
  }

  function CommandPaletteOverlay({useSessions,usePanelInfo}){
    const [open,setOpen]=useState(false);
    const [query,setQuery]=useState('');
    const [activeIndex,setActiveIndex]=useState(0);
    const [recents,setRecents]=useState(()=>readPaletteRecents());
    const inputRef=useRef(null);
    const listRef=useRef(null);
    const priorFocus=useRef(null);

    const sessions=useSessions(s=>s);
    const panelId=usePanelInfo(s=>s.activePanelId);
    const activeSid=currentSessionId(sessions,panelId);
    const botsSnap=useSyncExternalStore(botsSource.subscribe,botsSource.getSnapshot,botsSource.getSnapshot);
    const groupsSnap=useSyncExternalStore(groupsSource.subscribe,groupsSource.getSnapshot,groupsSource.getSnapshot);
    const jobsSnap=useSyncExternalStore(activitySource.subscribe,activitySource.getSnapshot,activitySource.getSnapshot);
    const extActions=useSyncExternalStore(subscribePaletteActions,registeredPaletteActions,registeredPaletteActions);

    const hiddenIds=useMemo(()=>{
      const owned=threadOwnership(botsSnap,jobsSnap,groupsSnap,sessions,{items:[]});
      return new Set(owned.sessionIds);
    },[botsSnap,jobsSnap,groupsSnap,sessions]);

    useEffect(()=>{
      const onOpen=ev=>{
        const toggle=ev?.detail?.toggle===true;
        setOpen(prev=>{
          const next=toggle?!prev:true;
          if(next&&!prev){
            priorFocus.current=document.activeElement;
            setQuery(typeof ev?.detail?.query==='string'?ev.detail.query:'');
            setActiveIndex(0);
            setRecents(readPaletteRecents());
          }
          return next;
        });
      };
      window.addEventListener(PALETTE_OPEN_EVENT,onOpen);
      return()=>window.removeEventListener(PALETTE_OPEN_EVENT,onOpen);
    },[]);

    const close=()=>{
      setOpen(false);
      requestAnimationFrame(()=>{
        if(priorFocus.current?.isConnected)priorFocus.current.focus?.();
      });
    };

    useEffect(()=>{
      if(!open)return;
      requestAnimationFrame(()=>inputRef.current?.focus({preventScroll:true}));
    },[open]);

    const sidebarRight=ctx.get?.('sidebarRight');
    const mountedSessionId=sidebarRight?.mounted?.getSnapshot?.()||activeSid||'';

    const builtInActions=useMemo(()=>{
      const list=[
        {
          id:'new-thread',
          title:'新建对话线程',
          subtitle:'在当前工作区开启一条新会话',
          keywords:['new','session','chat','新建','会话'],
          icon:'plus',
          order:10,
          run:()=>{
            ctx.layout.beginNavigation?.();
            ctx.uiWorkspace.startSession?.();
          },
        },
        ...(mountedSessionId?[{
          id:'fork-side-chat',
          title:'基于当前对话开右侧旁聊',
          subtitle:'保留左侧主线上下文，在右侧并列追问不污染主会话',
          keywords:['fork','side chat','旁聊','分叉','双侧','并列'],
          icon:'split',
          order:20,
          run:async()=>{
            const childId=await ctx.sessions.fork({sessionId:mountedSessionId,increaseTitle:true});
            openSessionInSideChat(ctx,childId,{markFork:true});
          },
        },{
          id:'handoff-current',
          title:'一键整理并交接当前对话',
          subtitle:'压缩任务目标、结论、文件与待办，交接给新线程或指定 Bot',
          keywords:['handoff','交接','总结','转交','摘要'],
          icon:'handoff',
          order:25,
          run:()=>{
            const title=sessions.byId[mountedSessionId]?.title||'当前对话';
            openHandoffModal({sessionId:mountedSessionId,title});
          },
        }]:[]),
        {
          id:'open-browser',
          title:'打开内置浏览器',
          subtitle:'在右侧栏打开共享登录态的内置浏览器',
          keywords:['browser','web','浏览器','网页'],
          icon:'link',
          order:40,
          run:()=>{sidebarRight?.openTab?.('browser');},
        },
        {
          id:'open-files',
          title:'打开工作区文件树',
          subtitle:'在右侧栏查看当前工作区目录与文件',
          keywords:['files','explorer','文件','目录'],
          icon:'folder',
          order:45,
          run:()=>{sidebarRight?.openTab?.('files');},
        },
        {
          id:'open-terminal',
          title:'打开内置终端',
          subtitle:'在右侧栏启动或聚焦工作区终端',
          keywords:['terminal','shell','终端','命令行'],
          icon:'terminal',
          order:50,
          run:()=>{sidebarRight?.openTab?.('terminal');},
        },
        {
          id:'open-memory',
          title:'管理三层记忆（我的 / 工作区 / Bot）',
          subtitle:'查看、编辑、迁移或关闭自动记忆提取',
          keywords:['memory','记忆','偏好'],
          icon:'memory',
          order:60,
          run:()=>openNativeSettings('记忆'),
        },
        {
          id:'open-alerts-settings',
          title:'桌面完成与审批提醒设置',
          subtitle:'配置后台任务完成、待确认审批的系统弹窗与提示音',
          keywords:['notification','alert','sound','提醒','通知','声音'],
          icon:'bell',
          order:65,
          run:()=>openNativeSettings('通用'),
        },
      ];
      for(const act of extActions.items){
        if(act.when&&!act.when({ctx,sessionId:mountedSessionId,panelId}))continue;
        list.push(act);
      }
      return list;
    },[mountedSessionId,panelId,sessions.byId,extActions.revision]);

    const pages=useMemo(()=>[
      {id:'naumi-workbench',title:'工作台',subtitle:'企业协作与快捷入口',keywords:['home','workbench','工作台'],icon:'grid',run:()=>ctx.layout.selectPanel('naumi-workbench')},
      {id:'naumi-projects',title:'项目与需求',subtitle:'查看企业项目与任务需求',keywords:['projects','项目','需求'],icon:'grid',run:()=>ctx.layout.selectPanel('naumi-projects')},
      {id:'naumi-delivery',title:'交付中心',subtitle:'查看交付成果与审核记录',keywords:['delivery','交付'],icon:'grid',run:()=>ctx.layout.selectPanel('naumi-delivery')},
      {id:'naumi-design',title:'设计中心',subtitle:'创作与设计工具集合',keywords:['design','设计'],icon:'spark',run:()=>ctx.layout.selectPanel('naumi-design')},
      {id:'naumi-connections',title:'系统连接',subtitle:'外部连接与集成管理',keywords:['connections','系统连接'],icon:'link',run:()=>ctx.layout.selectPanel('naumi-connections')},
      {id:'plugins',title:'插件与 MCP',subtitle:'管理插件市场与 MCP 工具',keywords:['plugins','mcp','插件'],icon:'grid',run:()=>ctx.layout.selectPanel('plugins')},
      {id:'schedules',title:'自动化任务',subtitle:'管理定时触发的自动化日程',keywords:['schedule','cron','定时','自动化'],icon:'clock',run:()=>ctx.layout.selectPanel('schedules')},
      {id:'settings',title:'设置',subtitle:'模型、通用设置、记忆与快捷键',keywords:['settings','设置'],icon:'grid',run:()=>openNativeSettings('')},
    ],[]);

    const result=useMemo(()=>buildPaletteItems({
      query,
      actions:builtInActions,
      bots:botsSnap.bots,
      rooms:groupsSnap.rooms,
      sessionsById:sessions.byId,
      hiddenSessionIds:hiddenIds,
      pages,
      currentSessionId:mountedSessionId,
      recents,
    }),[query,builtInActions,botsSnap.bots,groupsSnap.rooms,sessions.byId,hiddenIds,pages,mountedSessionId,recents]);

    const clampedIndex=result.flat.length?Math.min(activeIndex,result.flat.length-1):0;
    const selectedItem=result.flat[clampedIndex]??null;

    useEffect(()=>{
      if(!open||!listRef.current)return;
      const el=listRef.current.querySelector(`[data-palette-index="${clampedIndex}"]`);
      el?.scrollIntoView?.({block:'nearest'});
    },[open,clampedIndex]);

    const execute=(item,{side=false}={})=>{
      if(!item)return;
      setRecents(recordPaletteRecent(item.key));
      close();
      if(side&&item.canSideOpen&&item.sessionId){
        openSessionInSideChat(ctx,item.sessionId);
        return;
      }
      if(item.kind==='action'||item.kind==='page'){
        void Promise.resolve(item.run?.({ctx,sessionId:mountedSessionId})).catch(err=>console.error('Naumi command palette:',err));
        return;
      }
      if(item.kind==='group'){
        groupsSource.select(ctx,item.id);
        return;
      }
      if(item.sessionId){
        ctx.layout.beginNavigation?.();
        ctx.uiWorkspace.openSession(item.sessionId);
      }
    };

    if(!open)return null;

    let flatCursor=0;
    const modal=h('div',{
      className:'naumi-cp-backdrop',
      'data-shortcut-modal':'naumi-command-palette',
      onMouseDown:e=>{if(e.target===e.currentTarget)close();},
    },
    h('div',{
      className:'naumi-cp-dialog',
      role:'dialog',
      'aria-modal':true,
      'aria-label':'全局命令面板',
      onKeyDown:e=>{
        if(e.key==='Escape'){e.preventDefault();close();return;}
        if(!result.flat.length)return;
        if(e.key==='ArrowDown'){e.preventDefault();setActiveIndex((clampedIndex+1)%result.flat.length);return;}
        if(e.key==='ArrowUp'){e.preventDefault();setActiveIndex((clampedIndex-1+result.flat.length)%result.flat.length);return;}
        if(e.key==='Home'){e.preventDefault();setActiveIndex(0);return;}
        if(e.key==='End'){e.preventDefault();setActiveIndex(result.flat.length-1);return;}
        if(e.key==='Enter'&&!e.isComposing){
          e.preventDefault();
          execute(selectedItem,{side:e.altKey&&selectedItem?.canSideOpen});
        }
      },
    },
    h('div',{className:'naumi-cp-input-row'},
      h('span',{className:'naumi-cp-search-icon'},h(PaletteIcon,{name:'search',size:16})),
      h('input',{
        ref:inputRef,
        type:'text',
        className:'naumi-cp-input',
        placeholder:'搜索线程、Bot、群聊或命令…',
        'aria-label':'搜索线程、Bot、群聊或命令',
        value:query,
        onChange:e=>{setQuery(e.target.value);setActiveIndex(0);},
      }),
      query&&h('button',{
        type:'button',
        className:'naumi-cp-clear',
        'aria-label':'清空搜索',
        onClick:()=>{setQuery('');setActiveIndex(0);inputRef.current?.focus();},
      },'×'),
      h('kbd',{className:'naumi-cp-kbd'},'Esc'),
    ),
    h('div',{ref:listRef,className:'naumi-cp-list',role:'listbox','aria-label':'匹配结果'},
      result.sections.map(section=>h('div',{key:section.group,className:'naumi-cp-group'},
        h('div',{className:'naumi-cp-heading'},section.label),
        section.items.map(item=>{
          const idx=flatCursor++;
          const active=idx===clampedIndex;
          return h('div',{
            key:item.key,
            className:'naumi-cp-row'+(active?' is-active':''),
            role:'option',
            'aria-selected':active,
            'data-palette-index':idx,
            onMouseEnter:()=>setActiveIndex(idx),
            onClick:e=>execute(item,{side:e.altKey&&item.canSideOpen}),
          },
          item.kind==='bot'&&item.bot
            ?h('span',{className:'naumi-cp-avatar'},h(Avatar,{bot:item.bot,staticPreview:true}))
            :h('span',{className:'naumi-cp-item-icon'},h(PaletteIcon,{name:item.icon,size:15})),
          h('span',{className:'naumi-cp-meta'},
            h('strong',null,item.title),
            item.subtitle&&h('small',null,item.subtitle),
          ),
          item.canSideOpen&&h('button',{
            type:'button',
            className:'naumi-cp-side-btn',
            title:'在右侧并列打开（Alt+Enter）',
            'aria-label':'在右侧并列打开 '+item.title,
            onClick:e=>{e.stopPropagation();execute(item,{side:true});},
          },h(PaletteIcon,{name:'split',size:13}),'并列'),
          item.shortcut&&h('kbd',{className:'naumi-cp-kbd'},item.shortcut),
          );
        }),
      )),
      result.flat.length===0&&h('div',{className:'naumi-cp-empty'},'没有匹配的命令、Bot 或会话'),
    ),
    h('footer',{className:'naumi-cp-footer'},
      h('span',null,h('kbd',null,'↑↓'),' 选择'),
      h('span',null,h('kbd',null,'Enter'),' 打开 / 执行'),
      h('span',{className:selectedItem?.canSideOpen?'is-accent':''},h('kbd',null,'Alt+Enter'),' 右侧并列打开'),
      h('span',{className:'naumi-cp-footer-right'},shortcutText),
    )));

    return createPortal?createPortal(modal,document.body):modal;
  }

  add(ctx.slots.inject('shell.overlay',()=>ctx.slots.register({
    name:'shell.overlay',
    id:'naumi-command-palette',
    order:98,
  },CommandPaletteOverlay)));

  // Subtle discoverable entry in sidebar footer (matches 导入会话 / 微信 weight)
  function FooterPaletteButton({wide}){
    return h('button',{
      type:'button',
      className:'naumi-cp-footer-trigger',
      'aria-label':'打开全局命令面板（'+shortcutText+'）',
      title:'全局命令面板（'+shortcutText+'）',
      onClick:()=>emitToggle(),
    },h(PaletteIcon,{name:'search',size:14}),wide&&h('kbd',{className:'naumi-cp-mini-kbd'},shortcutText));
  }
  add(ctx.slots.inject('sidebar.footer.action',()=>ctx.slots.register({
    name:'sidebar.footer.action',
    id:'naumi-command-palette-trigger',
    order:10,
  },FooterPaletteButton)));

  return()=>{
    for(const dispose of disposers.reverse()){
      try{dispose();}catch{}
    }
  };
}

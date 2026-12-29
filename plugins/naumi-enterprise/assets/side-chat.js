import {botCatalog,threadOwnership} from './bot-sidebar-model.js';
import {createBotAvatar} from './bot-avatar.js';
import {taskActivity} from './bot-task-model.js';
import {groupCatalog} from './bot-chat-model.js';
import {openHandoffModal} from './handoff-model.js';
import {
  SIDE_CHAT_ID,
  SIDE_CHAT_KIND,
  SIDE_CHAT_PROTOCOL,
  SIDE_CHAT_ADDRESS_PREFIX,
  sideChatAddress,
  parseSideChatAddress,
  resolveSideChatLabel,
  findBotForSideChat,
  openSideChatSessionIds,
  activeSideChatTab,
  buildSideChatPickerItems,
  sideChatStore,
  openSessionInSideChat,
  openSideChatResourceWhenReady,
  swapSideChatWithMain,
  promoteSideChatToMain,
} from './side-chat-model.js';

const SIDE_CHAT_ICONS={
  split:'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z M13 5v14',
  fork:'M6 5v6a3 3 0 0 0 3 3h6 M18 5v4 M15 11l3 3-3 3 M6 5a2 2 0 1 0 0-.01 M18 5a2 2 0 1 0 0-.01',
  plus:'M12 5v14 M5 12h14',
  pin:'M12 17v5 M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6Z',
  swap:'M7 7h11l-3-3 M17 17H6l3 3',
  promote:'M14 5h5v5 M19 5l-7 7 M10 7H6a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-4',
  float:'M8 4h11a1 1 0 0 1 1 1v11 M4 9h11a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z',
  dock:'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z M15 5v14',
  chevron:'m6 9 6 6 6-6',
  search:'M21 21l-4.35-4.35 M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z',
  chat:'M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.4 0-2.7-.3-3.9-.9L3 21l1.9-5.3A8.5 8.5 0 1 1 21 11.5Z',
  close:'m6 6 12 12 M18 6 6 18',
};

function waitForAbort(signal){
  if(signal?.aborted)return Promise.resolve();
  return new Promise(resolve=>{
    signal?.addEventListener('abort',()=>resolve(),{once:true});
  });
}

function createSideChatResourceProvider(sessions){
  return {
    protocol:SIDE_CHAT_PROTOCOL,
    async *open(resourceAddress,{signal}){
      const sessionId=parseSideChatAddress(resourceAddress);
      if(!sessionId){
        yield {ok:false,error:{message:'无效的会话地址'}};
        return;
      }
      if(signal?.aborted)return;
      if(!sessions.list.getSnapshot().byId[sessionId]){
        await sessions.refresh().catch(()=>{});
      }
      if(signal?.aborted)return;
      let reference;
      try{
        reference=sessions.retain(sessionId,{source:'sidebarChat',signal});
      }catch(err){
        yield {ok:false,error:{message:err?.message??'会话无法打开'}};
        return;
      }
      try{
        yield {ok:true,value:{sessionId,reference}};
        await waitForAbort(signal);
      }finally{
        reference.release();
      }
    },
  };
}

/**
 * Install Naumi Side Chat (左右双侧对话):
 * - Native embedded Conversation view inside right sidebar tabs (100% real SessionProvider + conversation.content)
 * - Side-by-side open from Thread list (hover button + context menu), Bot list, Task cards, Overview, Group chat & Header
 * - Fork-from-parent side chat, blank side chat, cross-session Pin, Swap left/right, Promote to main, Float/Dock toggle
 */
export function installSideChatUI(ctx,React,createPortal){
  return ctx.inject(
    ['sidebarRight','sidebarRightTabs','resources','sessions','uiWorkspace','layout','slots'],
    scope=>mountSideChat(scope,React,createPortal),
  );
}

function mountSideChat(ctx,React,createPortal){
  const h=React.createElement;
  const {useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore}=React;
  const store=sideChatStore();
  const botsSource=botCatalog();
  const activitySource=taskActivity();
  const groupsSource=groupCatalog();
  const Avatar=createBotAvatar(React);
  const disposers=[];
  const add=d=>{if(typeof d==='function')disposers.push(d);};
  add(store.bindContext(ctx));

  function SideIcon({name,size=15}){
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
    },h('path',{d:SIDE_CHAT_ICONS[name]??SIDE_CHAT_ICONS.split}));
  }

  function useHiddenSessionIds(sessions){
    const bots=useSyncExternalStore(botsSource.subscribe,botsSource.getSnapshot,botsSource.getSnapshot);
    const jobs=useSyncExternalStore(activitySource.subscribe,activitySource.getSnapshot,activitySource.getSnapshot);
    const rooms=useSyncExternalStore(groupsSource.subscribe,groupsSource.getSnapshot,groupsSource.getSnapshot);
    return useMemo(()=>{
      const owned=threadOwnership(bots,jobs,rooms,sessions,{items:[]});
      return new Set(owned.sessionIds);
    },[bots,jobs,rooms,sessions]);
  }

  /** Create a context-linked fork from hostSessionId or a fresh blank session, then open in Side Chat. */
  async function createSideSession(mode,{hostSessionId,replaceTab,float=false}={}){
    if(mode==='fork'){
      const sourceId=hostSessionId||ctx.sidebarRight.mounted.getSnapshot();
      if(!sourceId){
        store.setNotice('当前没有可分叉的主对话','warn');
        return null;
      }
      const childId=await ctx.sessions.fork({sessionId:sourceId,increaseTitle:true});
      openSessionInSideChat(ctx,childId,{replaceTab,float,markFork:true,store});
      return childId;
    }
    const sourceId=hostSessionId||ctx.sidebarRight.mounted.getSnapshot();
    const list=ctx.sessions.list.getSnapshot().byId;
    const cwd=sourceId?list[sourceId]?.cwd:undefined;
    const workspaces=ctx.get?.('workspaces')?.list?.getSnapshot?.()?.items??[];
    const matchingWs=cwd?workspaces.find(w=>w.path===cwd):workspaces[0];
    const createdId=await ctx.sessions.create(
      matchingWs?.workspaceId?{workspaceId:matchingWs.workspaceId}:cwd?{cwd}:{},
    );
    openSessionInSideChat(ctx,createdId,{replaceTab,float,store});
    return createdId;
  }

  // 1. Register native resource provider: dsh-resource://sidechat/session/<id>
  add(ctx.resources.register(createSideChatResourceProvider(ctx.sessions)));

  // 2. Register right-sidebar tab type
  add(ctx.sidebarRightTabs.register({
    id:SIDE_CHAT_ID,
    kind:SIDE_CHAT_KIND,
    patterns:[`${SIDE_CHAT_ADDRESS_PREFIX}**`],
    priority:'extension',
    canOpen:address=>parseSideChatAddress(address)!==undefined,
    title:address=>{
      const sessionId=parseSideChatAddress(address);
      const sessionsById=ctx.sessions.list.getSnapshot().byId;
      const bots=botsSource.getSnapshot().bots;
      return resolveSideChatLabel({sessionId,sessionsById,bots});
    },
  }));

  // 3. Live dynamic tab chip title
  function SideChatTabTitle({useTabInfo,useSessions,useSessionStatus}){
    const {tab}=useTabInfo();
    const targetId=parseSideChatAddress(tab.contentId);
    const sessionsById=useSessions(s=>s.byId);
    const status=useSessionStatus(s=>targetId?s.get(targetId):undefined);
    const bots=useSyncExternalStore(botsSource.subscribe,botsSource.getSnapshot,botsSource.getSnapshot).bots;
    const state=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const label=resolveSideChatLabel({sessionId:targetId,sessionsById,bots});
    const pinned=Boolean(targetId&&state.pinnedSessionId===targetId);
    const running=status?.running===true;
    return h('span',{className:'naumi-sc-chip-title','data-running':running||undefined,'data-pinned':pinned||undefined},
      running&&h('i',{className:'naumi-sc-chip-dot','aria-hidden':true}),
      h('span',{className:'naumi-sc-chip-text'},label),
      pinned&&h('span',{className:'naumi-sc-chip-pin',title:'已跨会话钉住','aria-hidden':true},h(SideIcon,{name:'pin',size:11})),
    );
  }
  add(ctx.slots.inject('sidebar.right.pane.tab.title',()=>ctx.slots.register({
    name:'sidebar.right.pane.tab.title',
    key:SIDE_CHAT_ID,
  },SideChatTabTitle)));

  // 4. Native embedded conversation panel (mirrors @deepseek-ai/dsh-client-ui-subagent exact pattern)
  function FixedChatConversationView(props){
    return h(React.Fragment,null,props.renderSlot('conversation.session',{view:'chat'}));
  }
  function EmbeddedConversationSlot({sessionId,useSession,useConversation,useSessions,renderFactorySlot}){
    const session=useSession(v=>v);
    const conv=useConversation(v=>v);
    const shellPhase=conv.activeTargets.size>0||!session.blank&&!session.awaitingFirstTurn||session.running
      ?'active'
      :session.promptAttempted?'engaging':'blank';
    const summaryBlank=useSessions(state=>state.byId[sessionId]?.blank);
    const settling=shellPhase==='blank'&&session.openState==='loading'&&summaryBlank!==true;
    const hero=shellPhase==='blank'&&(session.openState==='open'||summaryBlank===true);
    return renderFactorySlot('conversation.content',{
      variant:'embedded',
      phase:settling?'settling':hero?'hero':'active',
      hero,
    },{slots:{views:FixedChatConversationView}});
  }
  add(ctx.slots.inject('naumi.sidechat.conversation',()=>ctx.slots.register({
    name:'naumi.sidechat.conversation',
  },EmbeddedConversationSlot)));

  /** Reusable switcher popover used by both SideChat toolbar and Header button. */
  function SessionPickerMenu({
    anchorRef,
    hostSessionId,
    currentSideId='',
    replaceTab=null,
    sessions,
    onClose,
    showFocusExisting=false,
    onFocusExisting=null,
  }){
    const [query,setQuery]=useState('');
    const [busyAction,setBusyAction]=useState('');
    const [error,setError]=useState('');
    const menuRef=useRef(null);
    const inputRef=useRef(null);
    const [pos,setPos]=useState(null);
    const bots=useSyncExternalStore(botsSource.subscribe,botsSource.getSnapshot,botsSource.getSnapshot).bots;
    const hidden=useHiddenSessionIds(sessions);
    const items=useMemo(()=>buildSideChatPickerItems({
      sessionsById:sessions.byId,
      bots,
      hiddenSessionIds:hidden,
      hostSessionId,
      currentSideId,
      query,
    }),[sessions.byId,bots,hidden,hostSessionId,currentSideId,query]);

    useLayoutEffect(()=>{
      const anchor=anchorRef?.current;
      if(!anchor)return;
      const update=()=>{
        const r=anchor.getBoundingClientRect();
        const width=310;
        const left=Math.max(10,Math.min(window.innerWidth-width-10,r.left));
        const top=Math.min(window.innerHeight-280,r.bottom+6);
        setPos({left,top,width});
      };
      update();
      window.addEventListener('resize',update);
      return()=>window.removeEventListener('resize',update);
    },[anchorRef]);

    useEffect(()=>{
      requestAnimationFrame(()=>inputRef.current?.focus({preventScroll:true}));
      const onPointer=e=>{
        if(menuRef.current?.contains(e.target)||anchorRef?.current?.contains(e.target))return;
        onClose();
      };
      const onKey=e=>{
        if(e.key==='Escape'){e.preventDefault();onClose();anchorRef?.current?.focus?.();}
      };
      document.addEventListener('pointerdown',onPointer,true);
      document.addEventListener('keydown',onKey);
      return()=>{
        document.removeEventListener('pointerdown',onPointer,true);
        document.removeEventListener('keydown',onKey);
      };
    },[onClose,anchorRef]);

    const runAction=async mode=>{
      if(busyAction)return;
      setBusyAction(mode);
      setError('');
      try{
        await createSideSession(mode,{hostSessionId,replaceTab});
        onClose();
      }catch(err){
        setError(mode==='fork'?'无法从当前会话创建旁聊，请稍后重试':'新建并列对话失败，请重试');
        console.error('Naumi side chat create/fork:',err);
      }finally{
        setBusyAction('');
      }
    };

    const pick=sid=>{
      if(!sid)return;
      if(replaceTab){
        const res=openSessionInSideChat(ctx,sid,{replaceTab,store});
        if(res.ok)onClose();
      }else{
        const res=openSessionInSideChat(ctx,sid,{store});
        if(res.ok)onClose();
      }
    };

    const hasResults=items.bots.length>0||items.threads.length>0;
    const panel=h('div',{
      ref:menuRef,
      className:'naumi-sc-picker',
      role:'dialog',
      'aria-label':'选择右侧并列对话',
      style:pos?{left:pos.left+'px',top:pos.top+'px',width:pos.width+'px'}:{visibility:'hidden'},
    },
    h('div',{className:'naumi-sc-picker-quick'},
      h('button',{
        type:'button',
        className:'naumi-sc-quick-btn is-primary',
        disabled:Boolean(busyAction)||!hostSessionId,
        onClick:()=>void runAction('fork'),
      },h(SideIcon,{name:'fork',size:14}),h('span',null,busyAction==='fork'?'正在创建旁聊…':'基于左侧上下文开旁聊')),
      h('button',{
        type:'button',
        className:'naumi-sc-quick-btn',
        disabled:Boolean(busyAction),
        onClick:()=>void runAction('blank'),
      },h(SideIcon,{name:'plus',size:14}),h('span',null,busyAction==='blank'?'正在新建…':'新建空白并列对话')),
      hostSessionId&&h('button',{
        type:'button',
        className:'naumi-sc-quick-btn',
        disabled:Boolean(busyAction),
        onClick:()=>{
          const title=sessions?.byId?.[hostSessionId]?.title||'当前对话';
          onClose();
          openHandoffModal({sessionId:hostSessionId,title});
        },
      },h(SideIcon,{name:'swap',size:14}),h('span',null,'一键整理并交接此对话…')),
      showFocusExisting&&onFocusExisting&&h('button',{
        type:'button',
        className:'naumi-sc-quick-btn',
        onClick:()=>{onFocusExisting();onClose();},
      },h(SideIcon,{name:'split',size:14}),h('span',null,'聚焦已打开的侧聊')),
    ),
    error&&h('div',{className:'naumi-sc-picker-error',role:'alert'},error),
    h('label',{className:'naumi-sc-picker-search'},
      h(SideIcon,{name:'search',size:14}),
      h('input',{
        ref:inputRef,
        type:'search',
        placeholder:'搜索线程或 Bot 并列打开…',
        'aria-label':'搜索线程或 Bot',
        value:query,
        onChange:e=>setQuery(e.target.value),
      }),
    ),
    h('div',{className:'naumi-sc-picker-list'},
      items.bots.length>0&&h('div',{className:'naumi-sc-picker-group'},
        h('div',{className:'naumi-sc-picker-heading'},'Bot'),
        items.bots.map(item=>h('button',{
          type:'button',
          key:'bot:'+item.sessionId,
          className:'naumi-sc-picker-item'+(item.active?' is-active':''),
          onClick:()=>pick(item.sessionId),
        },
        h(Avatar,{bot:item.bot,staticPreview:true}),
        h('span',{className:'naumi-sc-picker-meta'},
          h('strong',null,item.label),
          h('small',null,item.subtitle),
        ),
        item.active&&h('span',{className:'naumi-sc-picker-tag'},'当前'),
        )),
      ),
      items.threads.length>0&&h('div',{className:'naumi-sc-picker-group'},
        h('div',{className:'naumi-sc-picker-heading'},'最近线程'),
        items.threads.map(item=>h('button',{
          type:'button',
          key:'thread:'+item.sessionId,
          className:'naumi-sc-picker-item'+(item.active?' is-active':''),
          onClick:()=>pick(item.sessionId),
        },
        h('span',{className:'naumi-sc-thread-icon'},h(SideIcon,{name:'chat',size:14})),
        h('span',{className:'naumi-sc-picker-meta'},
          h('strong',null,item.label),
          item.subtitle&&h('small',null,item.subtitle),
        ),
        item.active&&h('span',{className:'naumi-sc-picker-tag'},'当前'),
        )),
      ),
      !hasResults&&h('div',{className:'naumi-sc-picker-empty'},query?'未找到匹配的对话':'暂无其他可并列打开的对话'),
    ));

    return createPortal?createPortal(panel,document.body):panel;
  }

  /** Isolated subcomponent so useResource is ONLY subscribed when targetSessionId !== hostSessionId. */
  function SideChatEmbeddedBody({contentId,useResource,SessionProvider,renderSlot,onSwitch,onClose}){
    const resource=useResource(contentId);
    if(resource?.status==='failed'||resource?.status==='none'){
      return h('div',{className:'naumi-sc-state',role:'alert'},
        h('h3',null,'会话加载失败'),
        h('p',null,'该会话可能已被删除、归档或连接暂未恢复。'),
        h('div',{className:'naumi-sc-state-actions'},
          h('button',{type:'button',className:'naumi-sc-btn is-primary',onClick:onSwitch},'选择其他会话'),
          h('button',{type:'button',className:'naumi-sc-btn is-quiet',onClick:onClose},'关闭'),
        ),
      );
    }
    if(resource?.value?.reference){
      return h('div',{className:'naumi-sc-body'},
        h(SessionProvider,{session:resource.value.reference},renderSlot('naumi.sidechat.conversation',{})),
      );
    }
    return h('div',{className:'naumi-sc-loading',role:'status','aria-live':'polite'},
      h('span',{className:'naumi-sc-spinner','aria-hidden':true}),
      h('span',null,'正在载入并列对话…'),
    );
  }

  // 5. Right sidebar tab body: toolbar + native embedded conversation
  function SideChatTab({sessionId:hostSessionId,useResource,useTabInfo,useSessions,useSessionStatus,SessionProvider,renderSlot}){
    const {tab,panel}=useTabInfo();
    const targetSessionId=parseSideChatAddress(tab.contentId);
    const sameAsMain=Boolean(targetSessionId&&hostSessionId&&targetSessionId===hostSessionId);
    const sessions=useSessions(s=>s);
    const status=useSessionStatus(s=>targetSessionId?s.get(targetSessionId):undefined);
    const bots=useSyncExternalStore(botsSource.subscribe,botsSource.getSnapshot,botsSource.getSnapshot).bots;
    const state=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const [pickerOpen,setPickerOpen]=useState(false);
    const [forkBusy,setForkBusy]=useState(false);
    const switchBtnRef=useRef(null);

    const isPinned=Boolean(targetSessionId&&state.pinnedSessionId===targetSessionId);
    const isFork=Boolean(targetSessionId&&state.forks[targetSessionId]);
    const bot=findBotForSideChat(targetSessionId,bots);
    const title=resolveSideChatLabel({sessionId:targetSessionId,sessionsById:sessions.byId,bots});
    const running=status?.running===true;

    // If user manually closes a pinned side-chat tab, unpin so it doesn't zombie back on next switch.
    useEffect(()=>{
      if(!tab.signal||!targetSessionId)return;
      const onAbort=()=>{
        if(ctx.sidebarRight.mounted.getSnapshot()===hostSessionId){
          store.clearPinnedIf(targetSessionId);
        }
      };
      tab.signal.addEventListener('abort',onAbort,{once:true});
      return()=>tab.signal.removeEventListener('abort',onAbort);
    },[tab.signal,targetSessionId,hostSessionId]);

    const togglePin=()=>{
      if(!targetSessionId)return;
      if(isPinned){
        store.setPinned(null);
        store.setNotice('已取消钉住右侧对话');
      }else{
        store.setPinned(targetSessionId);
        store.setNotice('已钉住：切换左侧会话时保留此对话');
      }
    };

    const handleSwap=()=>{
      swapSideChatWithMain(ctx,{
        hostSessionId,
        targetSessionId,
        tabActions:tab.actions,
        float:panel.isFloating,
        store,
      });
    };

    const handlePromote=()=>{
      promoteSideChatToMain(ctx,{targetSessionId,tabActions:tab.actions,store});
    };

    const handleToggleFloat=()=>{
      if(!targetSessionId)return;
      ctx.sidebarRight.openResource(tab.contentId,{
        kind:SIDE_CHAT_KIND,
        destination:panel.isFloating?'sidebar':'float',
      });
    };

    const handleForkFromHere=async()=>{
      if(forkBusy||!hostSessionId)return;
      setForkBusy(true);
      try{
        await createSideSession('fork',{hostSessionId,replaceTab:tab.id,float:panel.isFloating});
      }catch(err){
        store.setNotice('创建旁聊失败，请稍后重试','error');
        console.error('Naumi side chat fork:',err);
      }finally{
        setForkBusy(false);
      }
    };

    return h('section',{
      className:'naumi-side-chat',
      'data-naumi-side-chat':'true',
      'data-side-session':targetSessionId??'',
      'data-host-session':hostSessionId??'',
      'aria-label':'并列对话：'+title,
    },
    h('header',{className:'naumi-sc-bar'},
      h('button',{
        ref:switchBtnRef,
        type:'button',
        className:'naumi-sc-switcher',
        'aria-expanded':pickerOpen,
        'aria-haspopup':'dialog',
        title:'切换右侧并列对话',
        onClick:()=>setPickerOpen(v=>!v),
      },
      bot?h('span',{className:'naumi-sc-avatar'},h(Avatar,{bot,staticPreview:true})):h('span',{className:'naumi-sc-icon-lead'},h(SideIcon,{name:isFork?'fork':'chat',size:14})),
      h('span',{className:'naumi-sc-title'},title),
      isFork&&h('span',{className:'naumi-sc-badge'},'旁聊'),
      running&&h('span',{className:'naumi-sc-running',title:'正在回复'},h('i')),
      h('span',{className:'naumi-sc-caret'},h(SideIcon,{name:'chevron',size:13})),
      ),
      h('div',{className:'naumi-sc-tools'},
        !sameAsMain&&h('button',{
          type:'button',
          className:'naumi-sc-tool'+(isPinned?' is-active':''),
          'aria-pressed':isPinned,
          'aria-label':isPinned?'取消钉住右侧对话':'钉住右侧对话（切左侧时不关闭）',
          title:isPinned?'取消钉住（切左侧时不再保持）':'钉住：切换左侧会话时保持显示',
          onClick:togglePin,
        },h(SideIcon,{name:'pin',size:14})),
        !sameAsMain&&h('button',{
          type:'button',
          className:'naumi-sc-tool',
          'aria-label':'左右互换主副对话',
          title:'左右互换',
          onClick:handleSwap,
        },h(SideIcon,{name:'swap',size:14})),
        !sameAsMain&&h('button',{
          type:'button',
          className:'naumi-sc-tool',
          'aria-label':'在左侧主区打开',
          title:'切到左侧主区',
          onClick:handlePromote,
        },h(SideIcon,{name:'promote',size:14})),
        !sameAsMain&&h('button',{
          type:'button',
          className:'naumi-sc-tool',
          'aria-label':panel.isFloating?'收回右侧栏':'在浮窗中打开',
          title:panel.isFloating?'收回右侧栏':'浮窗显示',
          onClick:handleToggleFloat,
        },h(SideIcon,{name:panel.isFloating?'dock':'float',size:14})),
      ),
    ),
    pickerOpen&&h(SessionPickerMenu,{
      anchorRef:switchBtnRef,
      hostSessionId,
      currentSideId:targetSessionId??'',
      replaceTab:tab.id,
      sessions,
      onClose:()=>setPickerOpen(false),
    }),
    sameAsMain
      ?h('div',{className:'naumi-sc-state',role:'status'},
        h('div',{className:'naumi-sc-state-icon'},h(SideIcon,{name:'split',size:22})),
        h('h3',null,'该会话已在左侧主区打开'),
        h('p',null,'为避免草稿和输入焦点冲突，同一会话不会在左右两侧重复编辑。'),
        h('div',{className:'naumi-sc-state-actions'},
          h('button',{type:'button',className:'naumi-sc-btn is-primary',onClick:()=>setPickerOpen(true)},'切换其他会话'),
          h('button',{type:'button',className:'naumi-sc-btn',disabled:forkBusy,onClick:()=>void handleForkFromHere()},forkBusy?'创建中…':'基于此对话开旁聊'),
          h('button',{type:'button',className:'naumi-sc-btn is-quiet',onClick:()=>tab.actions.close()},'关闭此侧栏'),
        ),
      )
      :h(SideChatEmbeddedBody,{
        contentId:tab.contentId,
        useResource,
        SessionProvider,
        renderSlot,
        onSwitch:()=>setPickerOpen(true),
        onClose:()=>tab.actions.close(),
      }),
    );
  }

  add(ctx.slots.inject('sidebar.right.pane.tab',()=>ctx.slots.register({
    name:'sidebar.right.pane.tab',
    key:SIDE_CHAT_ID,
    children:{
      'naumi.sidechat.conversation':{
        kind:'single',
        scope:'session',
      },
    },
  },SideChatTab)));

  // 6. Cross-session Pin & Swap synchronization whenever active left main session changes
  let cancelScheduledOpen=null;
  const syncOnMountedChange=()=>{
    cancelScheduledOpen?.();
    cancelScheduledOpen=null;
    const hostId=ctx.sidebarRight.mounted.getSnapshot();
    if(!hostId)return;

    // Pending swap/open request takes precedence.
    const pending=store.consumeOpenForHost(hostId);
    if(pending&&pending.targetSessionId!==hostId){
      cancelScheduledOpen=openSideChatResourceWhenReady(
        ctx.sidebarRight,
        sideChatAddress(pending.targetSessionId),
        {kind:SIDE_CHAT_KIND,destination:pending.float?'float':'sidebar'},
        hostId,
      );
      return;
    }

    // Pinned side chat follows main session switches automatically (unless main IS the pinned session).
    const pinnedId=store.getSnapshot().pinnedSessionId;
    if(pinnedId&&pinnedId!==hostId){
      const already=openSideChatSessionIds(ctx.sidebarRight.openTabs.getSnapshot(),hostId);
      if(!already.has(pinnedId)){
        cancelScheduledOpen=openSideChatResourceWhenReady(
          ctx.sidebarRight,
          sideChatAddress(pinnedId),
          {kind:SIDE_CHAT_KIND,destination:'sidebar'},
          hostId,
        );
      }
    }
  };
  add(ctx.sidebarRight.mounted.subscribe(syncOnMountedChange));
  add(()=>cancelScheduledOpen?.());

  // 7. Native Thread row hover button (sidebar.workspaces.session.row.action)
  function ThreadSideChatRowButton({sessionId}){
    const hostId=useSyncExternalStore(
      ctx.sidebarRight.mounted.subscribe,
      ctx.sidebarRight.mounted.getSnapshot,
      ctx.sidebarRight.mounted.getSnapshot,
    );
    const openTabs=useSyncExternalStore(
      ctx.sidebarRight.openTabs.subscribe,
      ctx.sidebarRight.openTabs.getSnapshot,
      ctx.sidebarRight.openTabs.getSnapshot,
    );
    const isMain=Boolean(hostId&&hostId===sessionId);
    const isOpenInSide=openSideChatSessionIds(openTabs,hostId).has(sessionId);
    if(isMain)return null;
    return h('button',{
      type:'button',
      className:'naumi-sc-row-action'+(isOpenInSide?' is-open':''),
      'data-side-chat-session':sessionId,
      'aria-label':'在右侧并列打开',
      title:isOpenInSide?'聚焦右侧并列对话':'在右侧并列打开（Alt+点击也可并列）',
      onClick:e=>{
        e.preventDefault();
        e.stopPropagation();
        openSessionInSideChat(ctx,sessionId,{store});
      },
    },h(SideIcon,{name:'split',size:14}));
  }
  add(ctx.slots.inject('sidebar.workspaces.session.row.action',()=>ctx.slots.register({
    name:'sidebar.workspaces.session.row.action',
    id:'naumi-side-chat',
    order:50,
  },ThreadSideChatRowButton)));

  // 7b. Alt+Click on any native thread row opens it side-by-side without replacing main
  if(typeof document!=='undefined'){
    const onAltThreadClick=event=>{
      if(!event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.button!==0)return;
      const target=event.target;
      if(!(target instanceof Element))return;
      const threadPane=target.closest('[data-naumi-thread-content]');
      if(!threadPane||target.closest('button,[role="menu"],[role="menuitem"]'))return;
      const row=target.closest('[role="treeitem"],[role="option"],[tabindex="0"]');
      const marker=row?.querySelector?.('[data-side-chat-session]');
      const sid=marker?.getAttribute?.('data-side-chat-session');
      if(!sid)return;
      event.preventDefault();
      event.stopPropagation();
      openSessionInSideChat(ctx,sid,{store});
    };
    document.addEventListener('click',onAltThreadClick,true);
    add(()=>document.removeEventListener('click',onAltThreadClick,true));
  }

  // 8. Native Thread right-click & "..." context menu entry (ctx.contextMenus)
  add(ctx.inject(['contextMenus'],scope=>{
    const offIcon=scope.slots.inject('contextMenu.icon',()=>scope.slots.register({
      name:'contextMenu.icon',
      key:'naumi.sidechat',
    },()=>h(SideIcon,{name:'split',size:15})));
    const offMenu=scope.contextMenus.register({
      id:'naumi.sidechat.open',
      target:'session',
      order:50,
      observe:()=>[ctx.sidebarRight.mounted,ctx.sidebarRight.openTabs],
      resolve:({sessionId})=>{
        const hostId=ctx.sidebarRight.mounted.getSnapshot();
        const isMain=Boolean(hostId&&hostId===sessionId);
        return [{
          id:'open-side-chat',
          label:isMain?'已在左侧主区打开':'在右侧并列打开',
          icon:{key:'naumi.sidechat'},
          disabled:isMain,
          run:()=>{
            openSessionInSideChat(ctx,sessionId,{store});
          },
        }];
      },
    });
    return()=>{offMenu();offIcon();};
  }));

  // 9. Conversation Header button ("侧聊") right beside built-in Browser button
  function HeaderSideChatButton({sessionId,useSessions}){
    const [open,setOpen]=useState(false);
    const btnRef=useRef(null);
    const sessions=useSessions(s=>s);
    const openTabs=useSyncExternalStore(
      ctx.sidebarRight.openTabs.subscribe,
      ctx.sidebarRight.openTabs.getSnapshot,
      ctx.sidebarRight.openTabs.getSnapshot,
    );
    const existingTab=activeSideChatTab(openTabs,sessionId);
    return h(React.Fragment,null,
      h('button',{
        ref:btnRef,
        type:'button',
        className:'naumi-browser-open naumi-sc-header-btn'+(existingTab?' is-active':''),
        'aria-label':'左右并列对话',
        'aria-expanded':open,
        'aria-haspopup':'dialog',
        title:'打开或切换右侧并列对话（Side Chat）',
        onClick:()=>setOpen(v=>!v),
      },h(SideIcon,{name:'split',size:15}),'侧聊'),
      open&&h(SessionPickerMenu,{
        anchorRef:btnRef,
        hostSessionId:sessionId,
        currentSideId:existingTab?.targetSessionId??'',
        sessions,
        showFocusExisting:Boolean(existingTab),
        onFocusExisting:()=>{
          if(existingTab)ctx.sidebarRight.focus?.(existingTab.tabId);
        },
        onClose:()=>setOpen(false),
      }),
    );
  }
  add(ctx.slots.inject('conversation.session.header.actions',()=>ctx.slots.register({
    name:'conversation.session.header.actions',
    id:'naumi-side-chat-open',
    order:77,
  },HeaderSideChatButton)));

  // 10. Lightweight floating status toast for non-blocking feedback (e.g. "已在左侧主区打开", "已钉住")
  function SideChatToast(){
    const notice=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot).notice;
    if(!notice)return null;
    const node=h('div',{
      className:'naumi-sc-toast',
      'data-tone':notice.tone,
      role:'status',
      'aria-live':'polite',
    },notice.text);
    return createPortal?createPortal(node,document.body):node;
  }
  add(ctx.slots.inject('shell.overlay',()=>ctx.slots.register({
    name:'shell.overlay',
    id:'naumi-side-chat-toast',
    order:95,
  },SideChatToast)));

  return()=>{
    for(const dispose of disposers.reverse()){
      try{dispose();}catch{}
    }
  };
}

import {openBotOverview,BOT_OVERVIEW_PANEL,selectedBotId} from './bot-overview.js';
import {createBotAvatar} from './bot-avatar.js';
import {EXPERIENCE_EVENT,EXPERIENCE_ACTIONS,advancedEmployeeAccess} from './employee-experience-model.js';
import {taskActivity,employeeTaskState,employeeTasks,receptionTarget} from './bot-task-model.js';
import {MODE_KEY,transientDragNotice,navigationMode,botActivity,botSummary,botTone,botCatalog,currentSessionId,botSelected,createThreadVisibility,archivedBotRows} from './bot-sidebar-model.js';
import {CHAT_PANEL,CHAT_EVENT,DISSOLVE_GROUP_EVENT,PIN_KEY,ORDER_KEY,pendingBotGroup,readBotOrder,writeBotOrder,reorderBotIds,groupBotIds,groupRequest,groupError,groupCatalog,conversationRows,roomPreview,roomWorking} from './bot-chat-model.js';
import {PRIMARY_PANEL,CREATE_BOT_EVENT,DELETE_BOT_EVENT,primaryBot,enterBotMode} from './primary-bot.js';
import {botSectionsCatalog,partitionSidebarRows,sectionForItem,sectionErrorLabel} from './bot-sections-model.js';
import {openSessionInSideChat} from './side-chat-model.js';

export function installBotSidebar(ctx,React,Icon,createPortal){
  return ctx.inject(['remote.session','uiWorkspace','sessions','workspaces'],scope=>installNavigation(scope,React,Icon,createPortal));
}
function installNavigation(ctx,React,Icon,createPortal){
  const h=React.createElement,{useState,useEffect,useLayoutEffect,useRef,useSyncExternalStore}=React,source=botCatalog(),activity=taskActivity(),groups=groupCatalog(),sectionsCatalog=botSectionsCatalog(),Avatar=createBotAvatar(React);
  const visibility=createThreadVisibility({catalog:source,activity,groups,sessions:ctx.sessions.list,workspaces:ctx.workspaces.list});
  ctx.effect(()=>ctx.uiWorkspace.registerSidebarVisibility?.(visibility));
  function Chevron({open}){return h('svg',{className:'naumi-section-chevron'+(open?' is-open':''),width:11,height:11,viewBox:'0 0 12 12',fill:'none',stroke:'currentColor',strokeWidth:1.6,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:'M4.2 2.6 7.8 6 4.2 9.4'}));}
  function BotRow({bot,props,pinned,onPin,onDeleted,primary=false,dragProps={},folderPreview=null,sections=[],currentSection=null,onAssignSection,onCreateSectionFor}){
    const {useSessions,useSessionStatus,usePanelInfo,useWorkspaces}=props;
    const sessions=useSessions(s=>s),status=useSessionStatus(s=>s),workspaces=useWorkspaces(s=>s),panelId=usePanelInfo(s=>s.activePanelId),currentId=currentSessionId(sessions,panelId);
    const [error,setError]=useState(null),[menu,setMenu]=useState(null),[menuView,setMenuView]=useState('root'),[advanced,setAdvanced]=useState(false),menuButton=useRef(null),menuRef=useRef(null);
    useLayoutEffect(()=>{if(!menu||!menuRef.current)return;const rect=menuRef.current.getBoundingClientRect(),maxTop=Math.max(8,window.innerHeight-rect.height-8),nextTop=Math.min(menu.top,maxTop);if(Math.abs(nextTop-menu.top)>1)setMenu(v=>v?{...v,top:nextTop}:v);},[menu,advanced,menuView,sections.length]);
    useEffect(()=>{if(!menu){setMenuView('root');return;}const abort=new AbortController();setAdvanced(false);void advancedEmployeeAccess(globalThis.fetch,abort.signal).then(value=>{if(!abort.signal.aborted)setAdvanced(value);});menuRef.current?.querySelector('button')?.focus({preventScroll:true});const close=()=>setMenu(null),pointer=e=>{if(!menuRef.current?.contains(e.target)&&!menuButton.current?.contains(e.target))close();},key=e=>{if(e.key==='Escape'){e.preventDefault();close();menuButton.current?.focus({preventScroll:true});}else if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){const buttons=[...menuRef.current.querySelectorAll('button')],index=buttons.indexOf(document.activeElement),next=e.key==='Home'?0:e.key==='End'?buttons.length-1:(index+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;e.preventDefault();buttons[next]?.focus({preventScroll:true});}else if(e.key==='Tab')close();};document.addEventListener('pointerdown',pointer);document.addEventListener('keydown',key);window.addEventListener('resize',close);window.addEventListener('wheel',close,{passive:true});return()=>{abort.abort();document.removeEventListener('pointerdown',pointer);document.removeEventListener('keydown',key);window.removeEventListener('resize',close);window.removeEventListener('wheel',close);};},[menu]);
    const openSettings=mode=>{setMenu(null);window.dispatchEvent(new CustomEvent(EXPERIENCE_EVENT,{detail:{bot,mode}}));};
    const jobs=useSyncExternalStore(activity.subscribe,activity.getSnapshot,activity.getSnapshot);
    const target=receptionTarget(bot,jobs.tasks,sessions,workspaces),state=jobs.status==='ready'?employeeTaskState(bot,jobs.tasks,botActivity(bot,sessions,status)):botActivity(bot,sessions,status);
    const active=employeeTasks(bot,jobs.tasks).active.filter(t=>t.targetBotId===bot.id);
    const stateName=bot.status==='archived'?'已归档':{running:'工作中',starting:'准备中',waiting:'待你确认',queued:'排队中',idle:'待命',unknown:'待同步'}[state];
    const open=id=>{setError(null);try{ctx.layout.beginNavigation?.();ctx.uiWorkspace.openSession(id);}catch{setError('任务暂未就绪');}};
    const openSide=id=>{setError(null);if(!id){setError('主聊天暂未就绪');return;}openSessionInSideChat(ctx,id);};
    const activeBot=bot.status==='active';
    const sideIcon=h('svg',{width:13,height:13,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z M13 5v14'}));
    return h('div',{className:'naumi-bot-entry','data-bot-id':bot.id,'data-primary':primary,'data-pinned':!!pinned,'data-selected':panelId===BOT_OVERVIEW_PANEL?selectedBotId()===bot.id:botSelected(bot,currentId,sessions),'data-bot-state':state,...dragProps},
      h('div',{className:'naumi-bot-row'},h('button',{type:'button',className:'naumi-bot-open',onClick:e=>{if(!target){setError('主聊天暂未就绪');return;}if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey)openSide(target);else open(target);},'aria-label':bot.name+'，'+stateName,title:bot.name+'（Alt+点击在右侧并列打开）'},h(Avatar,{bot,state}),h('span',{className:'naumi-bot-caption'},h('strong',null,bot.name),h('span',null,state!=='idle'&&state!=='unknown'?stateName:botSummary(bot,sessions))),state!=='idle'&&state!=='unknown'&&h('span',{className:'naumi-bot-state',title:stateName,'aria-label':stateName})),
        active.length>0&&h('button',{type:'button',className:'naumi-bot-current','aria-label':'查看'+bot.name+'的当前任务（'+active.length+'）',title:'查看当前任务',onClick:()=>openBotOverview(ctx,bot.id)},active.length),
        target&&target!==currentId&&h('button',{type:'button',className:'naumi-bot-side-open','aria-label':'在右侧并列打开 '+bot.name,title:'在右侧并列打开',onClick:e=>{e.stopPropagation();openSide(target);}},sideIcon),
        h('button',{ref:menuButton,type:'button',className:'naumi-bot-menu-toggle','aria-label':bot.name+'的设置','aria-haspopup':'menu','aria-expanded':!!menu,onClick:e=>{const r=e.currentTarget.getBoundingClientRect();setMenuView('root');setMenu(v=>v?null:{left:Math.max(8,Math.min(window.innerWidth-205,r.left)),top:Math.max(8,Math.min(window.innerHeight-290,r.bottom+5))});}},'⋯'),h('button',{type:'button',className:'naumi-bot-history-toggle','aria-label':bot.name+'的任务记录',title:'任务',onClick:()=>openBotOverview(ctx,bot.id)},'任务')),
      folderPreview,
      menu&&createPortal(h('div',{ref:menuRef,className:'nx-bot-menu',role:'menu','aria-label':bot.name+'的设置',style:menu},
        menuView==='sections'
          ?h(React.Fragment,null,
            h('button',{type:'button',role:'menuitem',className:'naumi-menu-back',onClick:()=>setMenuView('root')},'← 返回'),
            sections.map(sec=>h('button',{type:'button',key:sec.id,role:'menuitem',className:'naumi-menu-section-item',onClick:()=>{setMenu(null);if(currentSection?.id!==sec.id)onAssignSection?.(sec.id,{botIds:[bot.id]});}},h('span',null,sec.name),currentSection?.id===sec.id&&h('span',{className:'naumi-menu-check','aria-label':'当前分组'},'✓'))),
            currentSection&&h('button',{type:'button',role:'menuitem',className:'naumi-menu-muted',onClick:()=>{setMenu(null);onAssignSection?.(null,{botIds:[bot.id]});}},'移出当前分组'),
            h('button',{type:'button',role:'menuitem',className:'naumi-menu-create-sec',onClick:()=>{setMenu(null);onCreateSectionFor?.({botIds:[bot.id]});}},'新建分组…')
          )
          :h(React.Fragment,null,
            target&&target!==currentId&&h('button',{type:'button',role:'menuitem',onClick:()=>{setMenu(null);openSide(target);}},'在右侧并列打开'),
            h('button',{type:'button',role:'menuitem',onClick:()=>{onPin(pinned?null:bot.id);setMenu(null);}},pinned?'取消置顶':'置顶'),
            activeBot&&h('button',{type:'button',role:'menuitem',className:'naumi-menu-section-trigger',onClick:()=>setMenuView('sections')},h('span',null,'移动到分组'),h('span',{className:'naumi-menu-sub'},currentSection?currentSection.name:'›')),
            [...EXPERIENCE_ACTIONS,...(advanced?[['advanced','高级管理']]:[])].map(([mode,label])=>h('button',{type:'button',key:mode,role:'menuitem','data-advanced':mode==='advanced'||undefined,onClick:()=>openSettings(mode)},label)),
            !primary&&h('button',{type:'button',role:'menuitem','data-danger':'true',onClick:()=>{setMenu(null);window.dispatchEvent(new CustomEvent(DELETE_BOT_EVENT,{detail:{bot,active:panelId===BOT_OVERVIEW_PANEL?selectedBotId()===bot.id:botSelected(bot,currentId,sessions),onDeleted:()=>{if(pinned)onPin(null);onDeleted?.(bot);}}}));}},'删除 Bot')
          )
      ),document.body),
      error&&h('div',{className:'naumi-bot-error',role:'alert'},error));
  }
  function GroupRow({row,catalog,roomState,panel,dragProps,folderPreview,sections,currentSection,onAssignSection,onCreateSectionFor}){
    const [menu,setMenu]=useState(null),menuButton=useRef(null),menuRef=useRef(null);
    useLayoutEffect(()=>{if(!menu||!menuRef.current)return;const rect=menuRef.current.getBoundingClientRect(),maxTop=Math.max(8,window.innerHeight-rect.height-8),nextTop=Math.min(menu.top,maxTop);if(Math.abs(nextTop-menu.top)>1)setMenu(v=>v?{...v,top:nextTop}:v);},[menu,sections.length]);
    useEffect(()=>{if(!menu)return;menuRef.current?.querySelector('button')?.focus({preventScroll:true});const close=()=>setMenu(null),pointer=e=>{if(!menuRef.current?.contains(e.target)&&!menuButton.current?.contains(e.target))close();},key=e=>{if(e.key==='Escape'){e.preventDefault();close();menuButton.current?.focus({preventScroll:true});}else if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){const buttons=[...menuRef.current.querySelectorAll('button')],index=buttons.indexOf(document.activeElement),next=e.key==='Home'?0:e.key==='End'?buttons.length-1:(index+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;e.preventDefault();buttons[next]?.focus({preventScroll:true});}else if(e.key==='Tab')close();};document.addEventListener('pointerdown',pointer);document.addEventListener('keydown',key);window.addEventListener('resize',close);window.addEventListener('wheel',close,{passive:true});return()=>{document.removeEventListener('pointerdown',pointer);document.removeEventListener('keydown',key);window.removeEventListener('resize',close);window.removeEventListener('wheel',close);};},[menu]);
    return h('div',{className:'naumi-bot-entry naumi-group-entry',...dragProps,'data-group-id':row.id,'data-selected':panel===CHAT_PANEL&&roomState.selected===row.id,'data-bot-state':roomWorking(roomState.details[row.id])?'running':'idle'},
      h('button',{type:'button',className:'naumi-bot-open',onClick:()=>groups.select(ctx,row.id),'aria-label':row.name,title:row.name},h('span',{className:'naumi-group-avatar','aria-hidden':true},row.room.members.slice(0,4).map(m=>{const bot=catalog.bots.find(b=>b.id===m.botId);return bot?h(Avatar,{key:m.botId,bot,staticPreview:true}):null;})),h('span',{className:'naumi-bot-caption'},h('strong',null,row.name),h('span',null,roomPreview(row.room,catalog.bots,roomState.details[row.id]))),roomWorking(roomState.details[row.id])&&h('span',{className:'naumi-bot-state','aria-label':'正在协作'})),
      h('button',{ref:menuButton,type:'button',className:'naumi-bot-menu-toggle naumi-group-menu-toggle','aria-label':row.name+'操作','aria-haspopup':'menu','aria-expanded':!!menu,onClick:e=>{e.stopPropagation();const r=e.currentTarget.getBoundingClientRect();setMenu(v=>v?null:{left:Math.max(8,Math.min(window.innerWidth-205,r.left)),top:Math.max(8,r.bottom+5)});}},'⋯'),
      folderPreview,
      menu&&createPortal(h('div',{ref:menuRef,className:'nx-bot-menu',role:'menu','aria-label':row.name+'操作',style:menu},
        h('div',{className:'naumi-menu-heading'},'移动到分组'),
        sections.map(sec=>h('button',{type:'button',key:sec.id,role:'menuitem',className:'naumi-menu-section-item',onClick:()=>{setMenu(null);if(currentSection?.id!==sec.id)onAssignSection?.(sec.id,{roomIds:[row.id]});}},h('span',null,sec.name),currentSection?.id===sec.id&&h('span',{className:'naumi-menu-check','aria-label':'当前分组'},'✓'))),
        currentSection&&h('button',{type:'button',role:'menuitem',className:'naumi-menu-muted',onClick:()=>{setMenu(null);onAssignSection?.(null,{roomIds:[row.id]});}},'移出当前分组'),
        h('button',{type:'button',role:'menuitem',className:'naumi-menu-create-sec',onClick:()=>{setMenu(null);onCreateSectionFor?.({roomIds:[row.id]});}},'新建分组…'),
        h('button',{type:'button',role:'menuitem','data-danger':'true',onClick:()=>{setMenu(null);window.dispatchEvent(new CustomEvent(DISSOLVE_GROUP_EVENT,{detail:{room:row.room,active:panel===CHAT_PANEL&&roomState.selected===row.id}}));}},'解散群聊')
      ),document.body));
  }
  function DissolveGroupDialog({room,active=false,bots,sections,onDissolved,onClose}){
    const liveRooms=useSyncExternalStore(groups.subscribe,groups.getSnapshot,groups.getSnapshot);
    const current=liveRooms.rooms.find(r=>r.id===room.id)??room,gone=liveRooms.status==='ready'&&!liveRooms.rooms.some(r=>r.id===room.id);
    const [busy,setBusy]=useState(false),[error,setError]=useState('');
    const dialog=useRef(null),cancelBtn=useRef(null),opId=useRef(null),flight=useRef(false),alive=useRef(true),prior=useRef(document.activeElement);
    useEffect(()=>{alive.current=true;cancelBtn.current?.focus({preventScroll:true});return()=>{alive.current=false;if(prior.current?.isConnected)prior.current.focus({preventScroll:true});};},[]);
    const memberNames=(current.members??[]).map(m=>bots.find(b=>b.id===m.botId)?.name??'已归档成员');
    const summaryText=`${current.members?.length??0} 位成员`+(memberNames.length?' · '+memberNames.slice(0,4).join('、')+(memberNames.length>4?' 等':''):'');
    const confirm=async()=>{
      if(flight.current||gone)return;
      flight.current=true;setBusy(true);setError('');
      opId.current??=crypto.randomUUID();
      try{
        await groupRequest(undefined,{body:{action:'dissolve',operationId:opId.current,roomId:current.id,expectedName:current.name}});
        groups.dissolved(current.id);
        if(sectionForItem(sections,'group',current.id))void sectionsCatalog.assign(null,{roomIds:[current.id]}).catch(()=>{});
        await Promise.resolve((ctx.get?.('sessions')??ctx.sessions)?.refresh?.()).catch(()=>{});
        onDissolved?.(current,active);
        if(alive.current)onClose();
      }catch(e){
        if(alive.current){
          setError(groupError(e));
          if(e.status===404||e.message==='BOT_GROUP_NOT_FOUND'){groups.dissolved(current.id);onDissolved?.(current,active);onClose();}
        }
      }finally{flight.current=false;if(alive.current)setBusy(false);}
    };
    const keys=e=>{
      if(e.key==='Escape'&&!busy){e.preventDefault();onClose();}
      if(e.key==='Tab'&&dialog.current){
        const list=[...dialog.current.querySelectorAll('button:not(:disabled)')],first=list[0],last=list.at(-1);
        if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}
        else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
      }
    };
    return createPortal(h('div',{className:'nx-backdrop',onMouseDown:e=>{if(e.target===e.currentTarget&&!busy)onClose();}},
      h('section',{ref:dialog,className:'nx-dialog',role:'dialog','aria-modal':true,'aria-label':'解散群聊','data-dissolve-group':current.id,onKeyDown:keys},
        h('header',null,h('div',null,h('h2',null,'解散群聊'),h('span',{className:'nx-bot'},'此操作不可撤销')),h('button',{type:'button',className:'nx-close','aria-label':'关闭解散确认',disabled:busy,onClick:onClose},'×')),
        h('div',{className:'nx-body'},
          h('div',{className:'nx-delete-summary'},h('span',{className:'naumi-group-avatar','aria-hidden':true},(current.members??[]).slice(0,4).map(m=>{const bot=bots.find(b=>b.id===m.botId);return bot?h(Avatar,{key:m.botId,bot,staticPreview:true}):null;})),h('div',null,h('strong',null,current.name),h('span',null,summaryText))),
          h('p',{className:'nx-delete-note'},gone?'该群聊已解散。':'解散后将移除该群聊并清理群内消息记录，所有成员 Bot、各自的私聊记录及本地工作区文件均会保留。'),
          error&&h('p',{className:'nbc-error',role:'alert'},error)),
        h('footer',{className:'nx-delete-footer'},
          h('button',{ref:cancelBtn,type:'button',disabled:busy,onClick:onClose},gone?'关闭':'取消'),
          !gone&&h('button',{type:'button',className:'nx-danger',disabled:busy,onClick:confirm},busy?'解散中…':'确认解散')))),document.body);
  }
  function SectionHeader({block,index,total,wide,dropActive,arrived,busy,onToggle,onRename,onMoveOrder,onDelete,dropHandlers}){
    const sec=block.section;
    const [menu,setMenu]=useState(null),[renaming,setRenaming]=useState(false),[draft,setDraft]=useState(sec.name),[confirmDelete,setConfirmDelete]=useState(false);
    const menuBtn=useRef(null),menuRef=useRef(null),inputRef=useRef(null);
    useEffect(()=>{if(renaming){setDraft(sec.name);requestAnimationFrame(()=>{inputRef.current?.focus();inputRef.current?.select();});}},[renaming,sec.name]);
    useLayoutEffect(()=>{if(!menu||!menuRef.current)return;const rect=menuRef.current.getBoundingClientRect(),maxTop=Math.max(8,window.innerHeight-rect.height-8),nextTop=Math.min(menu.top,maxTop);if(Math.abs(nextTop-menu.top)>1)setMenu(v=>v?{...v,top:nextTop}:v);},[menu,confirmDelete]);
    useEffect(()=>{if(!menu){setConfirmDelete(false);return;}menuRef.current?.querySelector('button')?.focus({preventScroll:true});const close=()=>setMenu(null),pointer=e=>{if(!menuRef.current?.contains(e.target)&&!menuBtn.current?.contains(e.target))close();},key=e=>{if(e.key==='Escape'){e.preventDefault();close();menuBtn.current?.focus({preventScroll:true});}else if(e.key==='Tab')close();};document.addEventListener('pointerdown',pointer);document.addEventListener('keydown',key);window.addEventListener('resize',close);window.addEventListener('wheel',close,{passive:true});return()=>{document.removeEventListener('pointerdown',pointer);document.removeEventListener('keydown',key);window.removeEventListener('resize',close);window.removeEventListener('wheel',close);};},[menu]);
    if(!wide)return h('div',{className:'naumi-section-rail-sep','aria-hidden':true});
    const activeCount=block.waitingCount+block.runningCount;
    const submitRename=e=>{e.preventDefault();const next=draft.trim();if(!next||next===sec.name){setRenaming(false);return;}void onRename(sec.id,next).then(ok=>{if(ok)setRenaming(false);});};
    return h('div',{className:'naumi-section-head','data-section-id':sec.id,'data-collapsed':block.collapsed,'data-section-drop':dropActive||undefined,'data-section-arrived':arrived||undefined,...dropHandlers},
      renaming
        ?h('form',{className:'naumi-section-rename',onSubmit:submitRename},
          h('input',{ref:inputRef,'aria-label':'重命名分组',maxLength:40,value:draft,disabled:busy,onChange:e=>setDraft(e.target.value),onKeyDown:e=>{if(e.key==='Escape'){e.stopPropagation();setRenaming(false);}}}),
          h('button',{type:'submit',className:'naumi-section-save',disabled:busy||!draft.trim()},'保存'),
          h('button',{type:'button',className:'naumi-section-cancel',disabled:busy,onClick:()=>setRenaming(false)},'取消')
        )
        :h(React.Fragment,null,
          h('button',{type:'button',className:'naumi-section-toggle','aria-expanded':!block.collapsed,'aria-label':`${sec.name}分组，共 ${block.totalCount} 项`,onClick:()=>onToggle(sec.id,!block.collapsed)},
            h(Chevron,{open:!block.collapsed}),
            h('span',{className:'naumi-section-name',title:sec.name},sec.name),
            h('span',{className:'naumi-section-count'},block.rows.length!==block.totalCount&&!block.collapsed?`${block.rows.length}/${block.totalCount}`:block.totalCount),
            block.collapsed&&activeCount>0&&h('span',{className:'naumi-section-dot','data-state':block.waitingCount>0?'waiting':'running',title:`组内有 ${activeCount} 位正在工作`,'aria-label':`组内有 ${activeCount} 位正在工作`})
          ),
          dropActive
            ?h('span',{className:'naumi-section-drop-hint'},'放入分组')
            :h('button',{ref:menuBtn,type:'button',className:'naumi-section-menu-btn','aria-label':`${sec.name}分组操作`,'aria-haspopup':'menu','aria-expanded':!!menu,onClick:e=>{e.stopPropagation();const r=e.currentTarget.getBoundingClientRect();setConfirmDelete(false);setMenu(v=>v?null:{left:Math.max(8,Math.min(window.innerWidth-195,r.left)),top:Math.max(8,Math.min(window.innerHeight-210,r.bottom+5))});}},'⋯')
        ),
      menu&&createPortal(h('div',{ref:menuRef,className:'nx-bot-menu',role:'menu','aria-label':`${sec.name}分组操作`,style:menu},
        confirmDelete
          ?h(React.Fragment,null,
            h('div',{className:'naumi-menu-heading'},`解散「${sec.name}」？（保留所有 Bot）`),
            h('button',{type:'button',role:'menuitem','data-danger':'true',disabled:busy,onClick:()=>{setMenu(null);onDelete(sec);}},'确认解散'),
            h('button',{type:'button',role:'menuitem',onClick:()=>setConfirmDelete(false)},'取消')
          )
          :h(React.Fragment,null,
            h('button',{type:'button',role:'menuitem',onClick:()=>{setMenu(null);setRenaming(true);}},'重命名'),
            index>0&&h('button',{type:'button',role:'menuitem',disabled:busy,onClick:()=>{setMenu(null);onMoveOrder(sec.id,-1);}},'上移分组'),
            index<total-1&&h('button',{type:'button',role:'menuitem',disabled:busy,onClick:()=>{setMenu(null);onMoveOrder(sec.id,1);}},'下移分组'),
            h('button',{type:'button',role:'menuitem','data-danger':'true',onClick:()=>setConfirmDelete(true)},'解散分组')
          )
      ),document.body)
    );
  }
  function Navigation(props){
      const [mode,setMode]=useState(()=>{try{return navigationMode(localStorage.getItem(MODE_KEY));}catch{return 'threads';}}),[search,setSearch]=useState(''),[archived,setArchived]=useState(false),[error,setError]=useState(null);
      const [pinned,setPinned]=useState(()=>{try{return localStorage.getItem(PIN_KEY);}catch{return null;}}),[adding,setAdding]=useState(false),addRef=useRef(null),lastNative=useRef(null),entryIntent=useRef(0),threadReturn=useRef(null);
      const [order,setOrder]=useState(()=>readBotOrder()),[selected,setSelected]=useState([]),[drop,setDrop]=useState(null),[busy,setBusy]=useState(false),[dragNotice,publishDragNotice]=useState(''),[retry,setRetry]=useState(()=>pendingBotGroup());
      const notice=useRef(null);notice.current??=transientDragNotice(publishDragNotice);const setDragNotice=value=>notice.current.set(value);
      useEffect(()=>()=>notice.current.dispose(),[]);
      const [arrived,setArrived]=useState(null);
      useEffect(()=>{if(!arrived)return;const timer=setTimeout(()=>setArrived(null),640);return()=>clearTimeout(timer);},[arrived]);
      const [sectionDrop,setSectionDrop]=useState(null),[sectionArrived,setSectionArrived]=useState(null),[creatingSection,setCreatingSection]=useState(null),[newSectionName,setNewSectionName]=useState(''),[sectionBusy,setSectionBusy]=useState(false),[batchMenu,setBatchMenu]=useState(null),[isDraggingBot,setIsDraggingBot]=useState(false),[dissolving,setDissolving]=useState(null);
      useEffect(()=>{const show=e=>{if(e.detail?.room?.id)setDissolving(e.detail);};window.addEventListener(DISSOLVE_GROUP_EVENT,show);return()=>window.removeEventListener(DISSOLVE_GROUP_EVENT,show);},[]);
      const newSecInput=useRef(null),batchBtn=useRef(null),batchMenuRef=useRef(null);
      useEffect(()=>{if(!sectionArrived)return;const timer=setTimeout(()=>setSectionArrived(null),720);return()=>clearTimeout(timer);},[sectionArrived]);
      useEffect(()=>{if(creatingSection)requestAnimationFrame(()=>newSecInput.current?.focus());},[creatingSection]);
      useEffect(()=>{if(!batchMenu)return;const close=()=>setBatchMenu(null),pointer=e=>{if(!batchMenuRef.current?.contains(e.target)&&!batchBtn.current?.contains(e.target))close();},key=e=>{if(e.key==='Escape')close();};document.addEventListener('pointerdown',pointer);document.addEventListener('keydown',key);return()=>{document.removeEventListener('pointerdown',pointer);document.removeEventListener('keydown',key);};},[batchMenu]);
      const sectionState=useSyncExternalStore(sectionsCatalog.subscribe,sectionsCatalog.getSnapshot,sectionsCatalog.getSnapshot);
      const jobsState=useSyncExternalStore(activity.subscribe,activity.getSnapshot,activity.getSnapshot);
      const sessionStatus=props.useSessionStatus(s=>s);
      const dragging=useRef(null),dropRef=useRef(null),mutation=useRef(null),flight=useRef(false),anchor=useRef(null),alive=useRef(true);
      useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
      const roomState=useSyncExternalStore(groups.subscribe,groups.getSnapshot,groups.getSnapshot),panel=props.usePanelInfo(s=>s.activePanelId),sessions=props.useSessions(s=>s);
      const ownership=useSyncExternalStore(visibility.subscribe,visibility.getSnapshot,visibility.getSnapshot),hiddenSessions=new Set(ownership.sessionIds);
      const sessionId=currentSessionId(sessions,panel);if(sessionId&&!ownership.waiting&&!hiddenSessions.has(sessionId))lastNative.current=sessionId;
      // Catalog/task refreshes classify sidebar rows; they do not navigate or change user mode.
      useEffect(()=>{if(threadReturn.current===sessionId||threadReturn.current==='panel'&&panel!==null)threadReturn.current=null;},[sessionId,panel]);
      const [surface,setSurface]=useState(null),[wide,setWide]=useState(true);
      const catalog=useSyncExternalStore(source.subscribe,source.getSnapshot,source.getSnapshot);
      useLayoutEffect(()=>{
        let target=null,resize=null,children=null,disposed=false;
        const detach=()=>{resize?.disconnect();children?.disconnect();if(target){target.classList.remove('naumi-navigation');delete target.dataset.naumiNavSurface;delete target.dataset.navigationMode;delete target.dataset.wide;for(const child of target.children)delete child.dataset.naumiThreadContent;}};
        const find=()=>{
          if(disposed||target?.isConnected)return;
          const next=document.querySelector('[data-slot="sidebar.workspaces"]');if(next===target)return;
          detach();target=next;setSurface(next);if(!target)return;
          target.classList.add('naumi-navigation');target.dataset.naumiNavSurface='true';
          const mark=()=>{for(const child of target.children)if(!child.hasAttribute('data-naumi-navigation-owned'))child.dataset.naumiThreadContent='true';};
          mark();children=new MutationObserver(mark);children.observe(target,{childList:true});
          const measure=()=>setWide(target.getBoundingClientRect().width>=100);resize=new ResizeObserver(measure);resize.observe(target);measure();
        };
        find();const observer=new MutationObserver(find);observer.observe(document.getElementById('root')??document.body,{childList:true,subtree:true});
        return()=>{disposed=true;observer.disconnect();detach();};
      },[]);
      useLayoutEffect(()=>{if(surface){surface.dataset.navigationMode=mode;surface.dataset.wide=String(wide);}},[surface,mode,wide]);
      // Another window's navigation preference must not redirect this active conversation.
      const choose=(value,enter=true)=>{const intent=++entryIntent.current,navigation=value==='bot'&&enter?ctx.layout.beginNavigation?.():null;threadReturn.current=value==='threads'?(lastNative.current??'panel'):null;setMode(value);setAdding(false);try{localStorage.setItem(MODE_KEY,value);}catch{}
        if(value==='threads'&&([CHAT_PANEL,PRIMARY_PANEL,BOT_OVERVIEW_PANEL].includes(panel)||sessionId&&hiddenSessions.has(sessionId))){if(lastNative.current&&!hiddenSessions.has(lastNative.current))ctx.uiWorkspace.openSession(lastNative.current);else ctx.layout.selectPanel('naumi-workbench');}
        if(value==='bot'&&enter)void source.refresh().then(()=>{if(entryIntent.current===intent&&!navigation?.aborted)return enterBotMode(ctx,source.getSnapshot());}).catch(()=>setError('目录尚未读取，请重试。'));
      };
      // Primary setup is entered only by an explicit Bot action, never a background refresh.
      useEffect(()=>{const change=()=>choose('bot',false);window.addEventListener(CHAT_EVENT,change);return()=>window.removeEventListener(CHAT_EVENT,change);},[panel]);
      useEffect(()=>{if(!adding)return;const close=e=>{if(e.type==='keydown'&&e.key!=='Escape')return;if(e.type!=='keydown'&&addRef.current?.contains(e.target))return;setAdding(false);};document.addEventListener('pointerdown',close);document.addEventListener('keydown',close);return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',close);};},[adding]);
      const pin=id=>{setPinned(id);try{if(id)localStorage.setItem(PIN_KEY,id);else localStorage.removeItem(PIN_KEY);}catch{}};
      const bots=catalog.bots.filter(bot=>bot.status===(archived?'archived':'active')&&(!search||bot.name.toLocaleLowerCase().includes(search.toLocaleLowerCase())));
      const allRows=archived?archivedBotRows(catalog.bots,pinned):conversationRows(catalog.bots,roomState.rooms,'',pinned,order);
      if(!order.length)allRows.sort((a,b)=>Number(b.id===catalog.primaryBotId)-Number(a.id===catalog.primaryBotId));
      const rows=allRows.filter(row=>!search||row.name.toLocaleLowerCase().includes(search.toLocaleLowerCase())),orderedIds=allRows.filter(r=>r.kind==='bot').map(r=>r.id);
      const saveOrder=value=>{setOrder(writeBotOrder(value));pin(null);};
      useEffect(()=>{const change=e=>{if(e.key===ORDER_KEY)setOrder(readBotOrder());};window.addEventListener('storage',change);return()=>window.removeEventListener('storage',change);},[]);
      useEffect(()=>{const escape=e=>{if(e.key==='Escape'){dragging.current=null;dropRef.current=null;setDrop(null);setSectionDrop(null);setIsDraggingBot(false);setSelected([]);setDragNotice('');}};document.addEventListener('keydown',escape);return()=>document.removeEventListener('keydown',escape);},[]);
      const runGroup=async command=>{
        if(flight.current)return;flight.current=true;pendingBotGroup(command);setBusy(true);setError(null);setRetry(null);
        try{const room=await groupRequest(undefined,{body:command});pendingBotGroup(null);if(!alive.current)return;mutation.current=null;setSelected([]);setArrived(room.id);setDragNotice(command.action==='create'?'群聊已创建':'成员已加入群聊');if(command.action==='create')groups.created(ctx,room);else{groups.renamed(room);groups.select(ctx,room.id);}}
        catch(e){if(alive.current){setError(groupError(e));setRetry(command);}}
        finally{flight.current=false;if(alive.current)setBusy(false);}
      };
      const finishDrop=(target,zone,ids)=>{
        if(!ids?.length||flight.current)return;
        if(retry){setError('先重试保存上一项群操作。');return;}
        if(zone!=='group'&&target.kind==='bot'){saveOrder(reorderBotIds(orderedIds,ids,target.id,zone==='before'));setSelected([]);setDragNotice('顺序已保存');return;}
        const members=target.kind==='bot'?groupBotIds(ids,target.id):ids;
        if(target.kind==='bot'&&members.length<2)return;
        const room=target.room,primaryId=catalog.primaryBotId,unique=new Set([...(room?.members.map(m=>m.botId)??[]),...members,...primaryId?[primaryId]:[]]);
        if(unique.size>12){setError('群组最多容纳 12 位成员。');return;}
        const fingerprint=JSON.stringify([target.kind,target.id,members]);
        if(mutation.current?.fingerprint!==fingerprint){const id=crypto.randomUUID(),name=members.map(id=>catalog.bots.find(b=>b.id===id)?.name).filter(Boolean).join('、').slice(0,80);mutation.current={fingerprint,command:target.kind==='bot'?{action:'create',id,name,botIds:members,defaultBotId:primaryId??null}:{action:'add-members',operationId:id,roomId:target.id,botIds:members}};}
        void runGroup(mutation.current.command);
      };
      const dragProps=row=>({
        draggable:row.kind==='bot'&&!busy,'data-drag-selected':selected.includes(row.id),'data-drop-zone':drop?.id===row.id?drop.zone:undefined,'data-drag-source':dragging.current?.includes(row.id)||undefined,'data-folder-arrived':arrived===row.id||undefined,
        onClickCapture:e=>{if(row.kind!=='bot'||!e.target.closest('.naumi-bot-open'))return;if(e.ctrlKey||e.metaKey||e.shiftKey){e.preventDefault();e.stopPropagation();const visible=rows.filter(r=>r.kind==='bot').map(r=>r.id);if(e.shiftKey&&anchor.current&&visible.includes(anchor.current)){const a=visible.indexOf(anchor.current),b=visible.indexOf(row.id);setSelected([...new Set([...selected,...visible.slice(Math.min(a,b),Math.max(a,b)+1)])]);}else{setSelected(v=>v.includes(row.id)?v.filter(id=>id!==row.id):[...v,row.id]);anchor.current=row.id;}}else setSelected([]);},
        onDragStart:e=>{if(row.kind!=='bot'||flight.current||e.target.closest('.naumi-bot-menu-toggle,.naumi-bot-history-toggle,.naumi-bot-current,.naumi-bot-side-open')){e.preventDefault();return;}const ids=selected.includes(row.id)?orderedIds.filter(id=>selected.includes(id)):[row.id];dragging.current=ids;setIsDraggingBot(true);if(selected.length<2)setSelected(ids);setDragNotice(ids.length>1?'拖动 '+ids.length+' 位 Bot':'');e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('application/x-naumi-bots',JSON.stringify(ids));e.dataTransfer.setData('text/plain',row.name);const avatar=e.currentTarget.querySelector('.naumi-bot-avatar');if(avatar){const r=avatar.getBoundingClientRect();e.dataTransfer.setDragImage(avatar,r.width/2,r.height/2);}},
        onDragOver:e=>{const ids=dragging.current;if(!ids?.length||flight.current||row.kind==='bot'&&ids.includes(row.id))return;e.preventDefault();e.dataTransfer.dropEffect='move';const rect=e.currentTarget.getBoundingClientRect(),ratio=(e.clientY-rect.top)/rect.height,zone=row.kind==='group'?'group':ratio<.24?'before':ratio>.76?'after':'group',next={id:row.id,zone};dropRef.current=next;setDrop(v=>v?.id===next.id&&v.zone===next.zone?v:next);const scroller=surface?.querySelector('.naumi-bot-navigation');if(scroller){const r=scroller.getBoundingClientRect();if(e.clientY<r.top+32)scroller.scrollTop-=12;if(e.clientY>r.bottom-32)scroller.scrollTop+=12;}},
        onDragLeave:e=>{const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom){dropRef.current=null;setDrop(null);}},
        onDrop:e=>{const ids=dragging.current;if(!ids?.length||row.kind==='bot'&&ids.includes(row.id))return;e.preventDefault();e.stopPropagation();const r=e.currentTarget.getBoundingClientRect(),ratio=(e.clientY-r.top)/r.height,zone=row.kind==='group'?'group':ratio<.24?'before':ratio>.76?'after':'group';dragging.current=null;dropRef.current=null;setDrop(null);finishDrop(row,zone,ids);},
        onDragEnd:()=>{dragging.current=null;dropRef.current=null;setDrop(null);setSectionDrop(null);setIsDraggingBot(false);},
        onKeyDown:e=>{if(row.kind==='bot'&&e.altKey&&['ArrowUp','ArrowDown'].includes(e.key)){const i=orderedIds.indexOf(row.id),other=orderedIds[i+(e.key==='ArrowUp'?-1:1)];if(other){e.preventDefault();saveOrder(reorderBotIds(orderedIds,[row.id],other,e.key==='ArrowUp'));setDragNotice('顺序已保存');}}},
      });
      const folderPreview=row=>{
        if(drop?.id!==row.id||drop.zone!=='group'||!dragging.current?.length)return null;
        const ids=[...new Set([...(row.kind==='group'?row.room.members.map(m=>m.botId):[row.id]),...dragging.current])],members=ids.map(id=>catalog.bots.find(b=>b.id===id)).filter(Boolean);
        return h('span',{className:'naumi-folder-preview','aria-hidden':true,'data-preview-count':members.length},members.slice(0,4).map((bot,index)=>h('span',{key:bot.id,className:'naumi-folder-cell',style:{'--folder-index':index}},h(Avatar,{bot,staticPreview:true}))),members.length>4&&h('i',{className:'naumi-folder-count'},members.length));
      };
      const create=()=>{setError(null);if(!primaryBot(catalog)){void enterBotMode(ctx,catalog).catch(()=>setError('目录尚未读取，请重试。'));return;}window.dispatchEvent(new CustomEvent(CREATE_BOT_EVENT));};
      const openCreateSection=(assign={})=>{setError(null);setArchived(false);setNewSectionName('');setCreatingSection(assign);};
      const handleCreateSection=async e=>{
        e.preventDefault();
        const name=newSectionName.trim();
        if(!name||sectionBusy)return;
        setSectionBusy(true);setError(null);
        try{
          const res=await sectionsCatalog.create(name,creatingSection??{});
          if(!alive.current)return;
          setCreatingSection(null);setNewSectionName('');setSelected([]);
          if(res?.section?.id)setSectionArrived(res.section.id);
          setDragNotice(`已创建分组「${name}」`);
        }catch(err){if(alive.current)setError(sectionErrorLabel(err));}
        finally{if(alive.current)setSectionBusy(false);}
      };
      const handleAssignSection=async(sectionId,payload)=>{
        if(sectionBusy)return;
        setSectionBusy(true);setError(null);
        try{
          await sectionsCatalog.assign(sectionId,payload);
          if(!alive.current)return;
          setSelected([]);
          if(sectionId){
            const sec=sectionState.sections.find(s=>s.id===sectionId);
            setSectionArrived(sectionId);
            setDragNotice(sec?`已移入「${sec.name}」`:'已移入分组');
          }else{
            setDragNotice('已移出分组');
          }
        }catch(err){if(alive.current)setError(sectionErrorLabel(err));}
        finally{if(alive.current)setSectionBusy(false);}
      };
      const handleToggleSection=async(sectionId,collapsed)=>{
        try{await sectionsCatalog.toggle(sectionId,collapsed);}
        catch(err){if(alive.current)setError(sectionErrorLabel(err));}
      };
      const handleRenameSection=async(sectionId,name)=>{
        if(sectionBusy)return false;
        setSectionBusy(true);setError(null);
        try{
          await sectionsCatalog.rename(sectionId,name);
          if(alive.current)setDragNotice(`已重命名为「${name}」`);
          return true;
        }catch(err){if(alive.current)setError(sectionErrorLabel(err));return false;}
        finally{if(alive.current)setSectionBusy(false);}
      };
      const handleReorderSection=async(sectionId,delta)=>{
        const ids=sectionState.sections.map(s=>s.id),i=ids.indexOf(sectionId),j=i+delta;
        if(i<0||j<0||j>=ids.length||sectionBusy)return;
        [ids[i],ids[j]]=[ids[j],ids[i]];
        setSectionBusy(true);setError(null);
        try{
          await sectionsCatalog.reorder(ids);
          if(alive.current)setDragNotice('分组顺序已保存');
        }catch(err){if(alive.current)setError(sectionErrorLabel(err));}
        finally{if(alive.current)setSectionBusy(false);}
      };
      const handleDeleteSection=async sec=>{
        if(sectionBusy)return;
        setSectionBusy(true);setError(null);
        try{
          await sectionsCatalog.remove(sec.id);
          if(alive.current)setDragNotice(`已解散分组「${sec.name}」`);
        }catch(err){if(alive.current)setError(sectionErrorLabel(err));}
        finally{if(alive.current)setSectionBusy(false);}
      };
      const sectionDropHandlers=targetId=>({
        onDragOver:e=>{
          const ids=dragging.current;
          if(!ids?.length||flight.current||sectionBusy)return;
          e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='move';
          dropRef.current=null;setDrop(null);
          setSectionDrop(v=>v===targetId?v:targetId);
        },
        onDragLeave:e=>{
          const r=e.currentTarget.getBoundingClientRect();
          if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)setSectionDrop(v=>v===targetId?null:v);
        },
        onDrop:e=>{
          const ids=dragging.current;
          if(!ids?.length)return;
          e.preventDefault();e.stopPropagation();
          dragging.current=null;dropRef.current=null;setDrop(null);setSectionDrop(null);setIsDraggingBot(false);
          void handleAssignSection(targetId==='__ungrouped__'?null:targetId,{botIds:ids});
        },
      });
      const getRowState=row=>{
        if(row.kind==='group')return roomWorking(roomState.details[row.id])?'running':'idle';
        return jobsState.status==='ready'?employeeTaskState(row.bot,jobsState.tasks,botActivity(row.bot,sessions,sessionStatus)):botActivity(row.bot,sessions,sessionStatus);
      };
      const partitioned=partitionSidebarRows({rows:allRows,sections:sectionState.sections,primaryBotId:catalog.primaryBotId,search,archived,getRowState});
      const renderRow=row=>row.kind==='bot'
        ?h(BotRow,{key:row.id,bot:row.bot,props,pinned:row.pinned,onPin:pin,onDeleted:bot=>{setOrder(prev=>writeBotOrder(prev.filter(id=>id!==bot.id)));setSelected(prev=>prev.filter(id=>id!==bot.id));setDragNotice('已删除 '+bot.name);},primary:row.id===catalog.primaryBotId,dragProps:dragProps(row),folderPreview:folderPreview(row),sections:sectionState.sections,currentSection:sectionForItem(sectionState.sections,'bot',row.id),onAssignSection:handleAssignSection,onCreateSectionFor:openCreateSection})
        :h(GroupRow,{key:row.id,row,catalog,roomState,panel,dragProps:dragProps(row),folderPreview:folderPreview(row),sections:sectionState.sections,currentSection:sectionForItem(sectionState.sections,'group',row.id),onAssignSection:handleAssignSection,onCreateSectionFor:openCreateSection});
      if(!surface)return null;
      return createPortal(h(React.Fragment,null,
        h('div',{className:'naumi-navigation-switch','data-naumi-navigation-owned':true,role:'group','aria-label':'导航模式'},h('button',{type:'button','aria-pressed':mode==='threads',onClick:()=>choose('threads'),title:'线程模式'},wide?'线程':h(Icon,{name:'chat',size:16})),h('button',{type:'button','aria-pressed':mode==='bot',onClick:()=>choose('bot'),title:'Bot 模式'},wide?'Bot':h(Icon,{name:'spark',size:16}))),
        mode==='threads'&&ownership.waiting&&h('div',{'data-naumi-navigation-owned':true,className:'naumi-bot-error',role:'status'},ownership.error?'会话分类读取失败':'正在读取会话…',ownership.error&&h('button',{type:'button',className:'naumi-bot-link',onClick:()=>{void source.refresh();void activity.refresh();void groups.refresh();}},'重试')),
        h('div',{className:'naumi-bot-navigation','data-naumi-navigation-owned':true,hidden:mode!=='bot'},h('div',{className:'naumi-bot-toolbar',ref:addRef},wide&&h('label',{className:'naumi-bot-search'},h(Icon,{name:'search',size:14}),h('input',{'aria-label':'搜索对话',placeholder:'搜索',value:search,onChange:e=>setSearch(e.target.value)})),h('button',{type:'button',className:'naumi-bot-add','aria-label':'新建对话','aria-haspopup':'menu','aria-expanded':adding,onClick:()=>setAdding(v=>!v)},'+'),adding&&h('div',{className:'naumi-chat-add-menu',role:'menu'},h('button',{type:'button',role:'menuitem',onClick:()=>{setAdding(false);create();}},'新增员工'),h('button',{type:'button',role:'menuitem',onClick:()=>{setAdding(false);if(primaryBot(catalog))groups.select(ctx,roomState.selected,{create:true});else enterBotMode(ctx,catalog);}},'新建群聊'),wide&&h('button',{type:'button',role:'menuitem',onClick:()=>{setAdding(false);openCreateSection({});}},'新建分组'),h('button',{type:'button',role:'menuitem',onClick:()=>{setAdding(false);setArchived(v=>!v);}},archived?'查看在岗 Bot':'查看已归档 Bot'))),
          creatingSection&&wide&&h('form',{className:'naumi-section-form','data-section-create-form':true,onSubmit:handleCreateSection},
            h('input',{ref:newSecInput,'aria-label':'新建分组名称',placeholder:'输入分组名，如：京东自营',maxLength:40,value:newSectionName,disabled:sectionBusy,onChange:e=>setNewSectionName(e.target.value),onKeyDown:e=>{if(e.key==='Escape'){e.stopPropagation();setCreatingSection(null);}}}),
            h('button',{type:'submit',className:'naumi-section-save',disabled:sectionBusy||!newSectionName.trim()},'创建'),
            h('button',{type:'button',className:'naumi-section-cancel','aria-label':'取消新建分组',disabled:sectionBusy,onClick:()=>setCreatingSection(null)},'×')
          ),
          catalog.status==='loading'&&catalog.bots.length===0&&h('p',{className:'naumi-bot-empty',role:'status'},wide?'读取中…':'…'),
          ['error','forbidden'].includes(catalog.status)&&h('div',{className:'naumi-bot-error',role:'alert'},wide?(catalog.status==='forbidden'?'请重新连接工作空间':'Bot 目录读取失败'):'!',h('button',{type:'button',className:'naumi-bot-link',onClick:()=>source.refresh()},'重试')),
          catalog.status==='ready'&&bots.length===0&&(!partitioned.hasSections||partitioned.sectionBlocks.length===0)&&h('div',{className:'naumi-bot-empty',role:'status'},wide&&h('span',null,search?'没有匹配的 Bot':archived?'暂无已归档 Bot':'暂无 Bot'),!search&&!archived&&wide&&h('button',{type:'button',className:'naumi-bot-create',onClick:create},primaryBot(catalog)?'创建 Bot':'创建主 Bot')),
          (selected.length>1||busy)&&h('div',{className:'naumi-drag-selection'},h('span',null,busy?'正在保存…':'已选 '+selected.length+' 位'),!busy&&h('button',{ref:batchBtn,type:'button','aria-haspopup':'menu','aria-expanded':!!batchMenu,onClick:e=>{const r=e.currentTarget.getBoundingClientRect();setBatchMenu(v=>v?null:{left:Math.max(8,Math.min(window.innerWidth-195,r.left)),top:Math.max(8,Math.min(window.innerHeight-220,r.bottom+5))});}},'分组'),!busy&&h('button',{type:'button',onClick:()=>finishDrop({kind:'bot',id:selected[0]},'group',selected)},'建群'),!busy&&h('button',{type:'button','aria-label':'取消选择',onClick:()=>{setSelected([]);setBatchMenu(null);}},'×')),
          batchMenu&&createPortal(h('div',{ref:batchMenuRef,className:'nx-bot-menu',role:'menu','aria-label':'批量移入分组',style:batchMenu},
            h('div',{className:'naumi-menu-heading'},`将 ${selected.length} 位 Bot 移入`),
            sectionState.sections.map(sec=>h('button',{type:'button',key:sec.id,role:'menuitem',onClick:()=>{setBatchMenu(null);void handleAssignSection(sec.id,{botIds:selected});}},sec.name)),
            sectionState.sections.length>0&&h('button',{type:'button',role:'menuitem',className:'naumi-menu-muted',onClick:()=>{setBatchMenu(null);void handleAssignSection(null,{botIds:selected});}},'移出分组'),
            h('button',{type:'button',role:'menuitem',className:'naumi-menu-create-sec',onClick:()=>{setBatchMenu(null);openCreateSection({botIds:selected});}},'新建分组并移入…')
          ),document.body),
          h('span',{className:'naumi-drag-notice',role:'status','aria-live':'polite'},dragNotice),
          retry&&h('button',{type:'button',className:'naumi-bot-link',disabled:busy,onClick:()=>runGroup(retry)},'重试保存'),
          roomState.status==='error'&&h('button',{type:'button',className:'naumi-bot-link',onClick:()=>groups.refresh()},'群列表重试'),
          partitioned.hasSections
            ?h(React.Fragment,null,
              partitioned.pinnedRows.length>0&&h('div',{className:'naumi-section-pinned'},partitioned.pinnedRows.map(renderRow)),
              partitioned.sectionBlocks.map(block=>h('section',{key:block.section.id,className:'naumi-bot-section','data-section-block':block.section.id},
                h(SectionHeader,{block,index:sectionState.sections.findIndex(s=>s.id===block.section.id),total:sectionState.sections.length,wide,dropActive:sectionDrop===block.section.id,arrived:sectionArrived===block.section.id,busy:sectionBusy,onToggle:handleToggleSection,onRename:handleRenameSection,onMoveOrder:handleReorderSection,onDelete:handleDeleteSection,dropHandlers:sectionDropHandlers(block.section.id)}),
                !block.collapsed&&h('div',{className:'naumi-section-body'},
                  block.rows.length>0
                    ?block.rows.map(renderRow)
                    :wide&&h('div',{className:'naumi-section-empty'},'拖拽 Bot 到上方标题，或通过 ⋯ 移入')
                )
              )),
              (partitioned.ungroupedRows.length>0||isDraggingBot)&&h('section',{className:'naumi-bot-section naumi-bot-section-ungrouped','data-section-ungrouped':true},
                wide&&h('div',{className:'naumi-section-head naumi-section-ungrouped-head','data-section-drop':sectionDrop==='__ungrouped__'||undefined,...sectionDropHandlers('__ungrouped__')},
                  h('span',{className:'naumi-section-ungrouped-label'},'未分组',h('span',{className:'naumi-section-count'},partitioned.ungroupedRows.length)),
                  sectionDrop==='__ungrouped__'&&h('span',{className:'naumi-section-drop-hint'},'移出分组')
                ),
                partitioned.ungroupedRows.map(renderRow)
              )
            )
            :rows.map(renderRow),
          error&&h('p',{className:'naumi-bot-error',role:'alert'},error)),
        dissolving&&h(DissolveGroupDialog,{key:dissolving.room.id,room:dissolving.room,active:!!dissolving.active||panel===CHAT_PANEL&&roomState.selected===dissolving.room.id,bots:catalog.bots,sections:sectionState.sections,onDissolved:(room,wasActive)=>{setDragNotice(`已解散群聊「${room.name}」`);if(retry?.roomId===room.id)setRetry(null);if(wasActive){const snap=source.getSnapshot();if(primaryBot(snap))void enterBotMode(ctx,snap).catch(()=>{});else ctx.layout?.selectPanel?.('naumi-workbench');}},onClose:()=>setDissolving(null)})),surface);
  }
  // Additive overlay registration: the native workspace parent keeps sole ownership of all child slots.
  return ctx.slots.inject('shell.overlay',()=>ctx.slots.register({name:'shell.overlay',id:'naumi-navigation-modes',order:90},Navigation));
}

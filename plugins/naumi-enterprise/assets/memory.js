import {
  KIND_LABELS,
  MEMORY_KINDS,
  SCOPE_LABELS,
  SOURCE_LABELS,
  buildMoveTargets,
  createMemoryClient,
  deriveAutoExtractChoice,
  formatMemoryTime,
  memoryErrorLabel,
  memoryReceiptStore,
  patchForAutoExtractChoice,
} from './memory-model.js';

const ICON_PATHS={
  memory:'M12 3 3 7.5 12 12l9-4.5L12 3Z M3 12l9 4.5 9-4.5 M3 16.5 12 21l9-4.5',
  plus:'M12 5v14 M5 12h14',
  search:'M21 21l-4.35-4.35 M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z',
  pin:'M12 17v5 M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6Z',
  edit:'m15.5 5.5 3 3L8 19H5v-3L15.5 5.5Z',
  move:'M7 7h10v4 M17 7l-6 6 M17 17H7v-4 M7 17l6-6',
  trash:'M4 7h16 M10 11v6 M14 11v6 M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12 M9 7V4h6v3',
  check:'m5 12 4.5 4.5L19 7',
  close:'m6 6 12 12 M18 6 6 18',
  spark:'M12 2.8 14.1 8.4 19.8 10.5 14.1 12.6 12 18.2 9.9 12.6 4.2 10.5 9.9 8.4Z',
  undo:'M9 14 4 9l5-5 M4 9h10.5a5.5 5.5 0 1 1 0 11H11',
  user:'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  folder:'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z',
  bot:'M12 2v3 M6 8h12a2 2 0 0 1 2 2v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-7a2 2 0 0 1 2-2Z M9 13h.01 M15 13h.01',
  refresh:'M20 7v5h-5 M4 17v-5h5 M19 10a7 7 0 0 0-12-5L4 8 M5 14a7 7 0 0 0 12 5l3-3',
};

function Icon(h,name,size=15){
  return h('svg',{
    width:size,
    height:size,
    viewBox:'0 0 24 24',
    fill:'none',
    stroke:'currentColor',
    strokeWidth:1.7,
    strokeLinecap:'round',
    strokeLinejoin:'round',
    'aria-hidden':true,
  },h('path',{d:ICON_PATHS[name]??ICON_PATHS.memory}));
}

let pendingMemoryFocus=null;

function openMemorySettings(focus){
  pendingMemoryFocus=focus??null;
  if(typeof window!=='undefined'){
    window.dispatchEvent(new CustomEvent('naumi:memory-open',{detail:focus??null}));
  }
  if(typeof document==='undefined')return;
  const selectMemoryNav=()=>{
    const dialog=document.querySelector('[data-shortcut-modal="settings"]');
    if(!dialog)return false;
    const buttons=[...dialog.querySelectorAll('nav button')];
    const target=buttons.find(btn=>btn.textContent?.trim()==='记忆');
    if(!target)return false;
    if(target.getAttribute('aria-current')!=='true')target.click();
    return true;
  };
  if(selectMemoryNav())return;
  const slotTrigger=document.querySelector('[data-slot="settings.trigger"]');
  const trigger=slotTrigger?.closest?.('button')
    ??slotTrigger
    ??document.querySelector('aside button[aria-haspopup="dialog"]')
    ??document.querySelector('button[aria-haspopup="dialog"][aria-label*="设置"]')
    ??document.querySelector('button[aria-haspopup="dialog"][aria-label*="Settings"]');
  trigger?.click();
  let tries=0;
  const tick=()=>{
    if(selectMemoryNav())return;
    if(++tries<30)requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export function createMemorySettingsPanel(React,{client=createMemoryClient()}={}){
  const h=React.createElement;
  const {useEffect,useRef,useState}=React;

  const LAYER_TABS=[
    {id:'user',label:'我的记忆',icon:'user',desc:'全局共享 · 所有普通线程与开启继承的 Bot 均可读取'},
    {id:'workspace',label:'工作区记忆',icon:'folder',desc:'按本地工作区隔离 · 仅该工作区内的普通线程可读取'},
    {id:'bot',label:'Bot 记忆',icon:'bot',desc:'按 Bot 专属隔离 · 仅对应 Bot 及其工作会话可读取'},
  ];

  const EXTRACT_MODES=[
    {id:'auto',label:'自动生效（可撤销）'},
    {id:'candidate',label:'待我确认'},
    {id:'off',label:'关闭'},
  ];

  return function MemorySettingsPanel(){
    const [summary,setSummary]=useState(null);
    const [loadingSummary,setLoadingSummary]=useState(true);
    const [scope,setScope]=useState('user');
    const [workspaceId,setWorkspaceId]=useState('');
    const [botId,setBotId]=useState('');
    const [statusFilter,setStatusFilter]=useState('active');
    const [kindFilter,setKindFilter]=useState('all');
    const [query,setQuery]=useState('');
    const [items,setItems]=useState([]);
    const [loadingList,setLoadingList]=useState(false);
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [notice,setNotice]=useState('');

    // Editor state: null | { mode: 'create' } | { mode: 'edit', item }
    const [editor,setEditor]=useState(null);
    const [draftKind,setDraftKind]=useState('preference');
    const [draftText,setDraftText]=useState('');
    const [draftPinned,setDraftPinned]=useState(false);

    // Inline row actions
    const [confirmDeleteId,setConfirmDeleteId]=useState(null);
    const [movingItem,setMovingItem]=useState(null);
    const [moveTargetKey,setMoveTargetKey]=useState('');

    const alive=useRef(true);
    const noticeTimer=useRef(null);
    const listStamp=useRef(0);
    const textareaRef=useRef(null);

    const flash=msg=>{
      setNotice(msg);
      if(noticeTimer.current)clearTimeout(noticeTimer.current);
      if(msg){
        noticeTimer.current=setTimeout(()=>{if(alive.current)setNotice('');},2600);
      }
    };

    const applyFocus=(focus,sum)=>{
      if(!focus)return;
      if(focus.scope&&['user','workspace','bot'].includes(focus.scope))setScope(focus.scope);
      if(focus.scope==='workspace'&&focus.scopeId)setWorkspaceId(focus.scopeId);
      if(focus.scope==='bot'&&focus.scopeId)setBotId(focus.scopeId);
      if(focus.status==='candidate'||focus.status==='active')setStatusFilter(focus.status);
      if(sum){
        if(focus.scope==='workspace'&&!focus.scopeId&&sum.workspaces?.length)setWorkspaceId(sum.workspaces[0].scopeId);
        if(focus.scope==='bot'&&!focus.scopeId&&sum.bots?.length)setBotId(sum.bots[0].id);
      }
    };

    const loadSummary=async(signal)=>{
      try{
        const data=await client.summary(signal);
        if(!alive.current)return null;
        setSummary(data);
        setWorkspaceId(prev=>prev&&data.workspaces.some(w=>w.scopeId===prev)?prev:(data.workspaces[0]?.scopeId??''));
        setBotId(prev=>prev&&data.bots.some(b=>b.id===prev)?prev:(data.bots[0]?.id??''));
        if(pendingMemoryFocus){
          const f=pendingMemoryFocus;
          pendingMemoryFocus=null;
          applyFocus(f,data);
        }
        setError('');
        return data;
      }catch(err){
        if(!alive.current||err?.name==='AbortError')return null;
        setError(memoryErrorLabel(err));
        return null;
      }finally{
        if(alive.current)setLoadingSummary(false);
      }
    };

    const currentScopeId=scope==='user'?'user':scope==='workspace'?workspaceId:botId;

    const loadList=async(overrides={},signal)=>{
      const s=overrides.scope??scope;
      const sid=overrides.scopeId??(s==='user'?'user':s==='workspace'?workspaceId:botId);
      const st=overrides.status??statusFilter;
      const kd=overrides.kind??kindFilter;
      const q=overrides.query??query;
      if(s!=='user'&&!sid){
        setItems([]);
        setLoadingList(false);
        return;
      }
      const stamp=++listStamp.current;
      setLoadingList(true);
      try{
        const res=await client.list({scope:s,scopeId:sid,status:st,kind:kd,query:q,limit:100},signal);
        if(!alive.current||stamp!==listStamp.current)return;
        setItems(res.items??[]);
        setError('');
      }catch(err){
        if(!alive.current||stamp!==listStamp.current||err?.name==='AbortError')return;
        setError(memoryErrorLabel(err));
      }finally{
        if(alive.current&&stamp===listStamp.current)setLoadingList(false);
      }
    };

    useEffect(()=>{
      alive.current=true;
      const ac=new AbortController();
      void loadSummary(ac.signal);
      const onOpen=e=>{
        const detail=e?.detail;
        pendingMemoryFocus=null;
        applyFocus(detail,summary);
        void loadSummary();
      };
      const onChanged=()=>{
        void loadSummary();
        void loadList();
      };
      window.addEventListener('naumi:memory-open',onOpen);
      window.addEventListener('naumi:memory-changed',onChanged);
      return()=>{
        alive.current=false;
        ac.abort();
        clearTimeout(noticeTimer.current);
        window.removeEventListener('naumi:memory-open',onOpen);
        window.removeEventListener('naumi:memory-changed',onChanged);
      };
    },[]);

    useEffect(()=>{
      if(!summary)return;
      const ac=new AbortController();
      const timer=setTimeout(()=>void loadList({},ac.signal),query?180:0);
      return()=>{clearTimeout(timer);ac.abort();};
    },[summary!==null,scope,workspaceId,botId,statusFilter,kindFilter,query]);

    useEffect(()=>{
      if(editor)requestAnimationFrame(()=>textareaRef.current?.focus());
    },[editor?.mode,editor?.item?.id]);

    const runAction=async(fn,successMsg)=>{
      if(busy)return;
      setBusy(true);
      setError('');
      try{
        const result=await fn();
        if(!alive.current)return result;
        const nextSummary=await loadSummary();
        await loadList({},undefined);
        if(successMsg)flash(successMsg);
        return result??nextSummary;
      }catch(err){
        if(alive.current)setError(memoryErrorLabel(err));
        return null;
      }finally{
        if(alive.current)setBusy(false);
      }
    };

    const settings=summary?.settings??{enabled:true,autoExtract:true,extractMode:'auto'};
    const extractChoice=deriveAutoExtractChoice(settings);
    const selectedWorkspace=summary?.workspaces?.find(w=>w.scopeId===workspaceId)??null;
    const selectedBot=summary?.bots?.find(b=>b.id===botId)??null;
    const canAdd=scope==='user'||(scope==='workspace'&&Boolean(selectedWorkspace))||(scope==='bot'&&Boolean(selectedBot));

    const tabCount=id=>{
      const c=summary?.counts?.[id];
      return c?{active:c.active??0,candidate:c.candidate??0}:{active:0,candidate:0};
    };

    const currentCandidateCount=scope==='user'
      ?(summary?.counts?.user?.candidate??0)
      :scope==='workspace'
        ?(selectedWorkspace?.candidateCount??0)
        :(selectedBot?.candidateCount??0);

    const openCreate=()=>{
      setEditor({mode:'create'});
      setDraftKind('preference');
      setDraftText('');
      setDraftPinned(false);
      setMovingItem(null);
      setConfirmDeleteId(null);
      setError('');
    };

    const openEdit=item=>{
      setEditor({mode:'edit',item});
      setDraftKind(item.kind??'fact');
      setDraftText(item.text??'');
      setDraftPinned(Boolean(item.pinned));
      setMovingItem(null);
      setConfirmDeleteId(null);
      setError('');
    };

    const submitEditor=async e=>{
      e.preventDefault();
      const trimmed=draftText.trim();
      if(!trimmed){setError('记忆内容不能为空');return;}
      if(editor?.mode==='create'){
        const res=await runAction(async()=>{
          const created=await client.create({
            scope,
            scopeId:currentScopeId,
            kind:draftKind,
            text:trimmed,
            status:'active',
            pinned:draftPinned,
          });
          setEditor(null);
          setDraftText('');
          if(statusFilter!=='active')setStatusFilter('active');
          return created;
        },`已添加到「${SCOPE_LABELS[scope]}」`);
        return res;
      }
      if(editor?.mode==='edit'&&editor.item){
        const item=editor.item;
        const patch={text:trimmed,pinned:draftPinned,...(item.scope!=='bot'?{kind:draftKind}:{})};
        await runAction(async()=>{
          const updated=await client.update({
            scope:item.scope,
            scopeId:item.scopeId,
            id:item.id,
            expectedRevision:item.revision,
            patch,
          });
          setEditor(null);
          return updated;
        },'已更新记忆');
      }
    };

    const openMove=item=>{
      const targets=buildMoveTargets(summary,item.scope,item.scopeId);
      if(!targets.length)return;
      setMovingItem(item);
      setMoveTargetKey(`${targets[0].scope}::${targets[0].scopeId}`);
      setConfirmDeleteId(null);
    };

    const confirmMove=async()=>{
      if(!movingItem||!moveTargetKey)return;
      const [toScope,toScopeId]=moveTargetKey.split('::');
      const targets=buildMoveTargets(summary,movingItem.scope,movingItem.scopeId);
      const label=targets.find(t=>t.scope===toScope&&t.scopeId===toScopeId)?.label??SCOPE_LABELS[toScope];
      await runAction(async()=>{
        await client.move({
          fromScope:movingItem.scope,
          fromScopeId:movingItem.scopeId,
          id:movingItem.id,
          expectedRevision:movingItem.revision,
          toScope,
          toScopeId,
        });
        setMovingItem(null);
      },`已移动到「${label}」`);
    };

    const currentTabMeta=LAYER_TABS.find(t=>t.id===scope)??LAYER_TABS[0];

    return h('section',{className:'nm-settings','data-naumi-memory-settings':true,'aria-label':'记忆管理'},
      h('header',{className:'nm-head'},
        h('div',{className:'nm-head-title'},
          h('h2',null,'记忆')
        ),
        h('div',{className:'nm-head-actions'},
          h('button',{
            type:'button',
            className:'nm-icon-btn',
            'aria-label':'刷新记忆',
            disabled:busy||loadingSummary,
            onClick:()=>{void loadSummary();void loadList();},
          },Icon(h,'refresh',15)),
          h('button',{
            type:'button',
            className:'nm-btn nm-btn-primary',
            disabled:busy||!canAdd||!settings.enabled,
            onClick:openCreate,
          },Icon(h,'plus',14),'添加记忆')
        )
      ),

      // Global toggles card
      h('div',{className:'nm-controls-card'},
        h('div',{className:'nm-control-row'},
          h('div',{className:'nm-control-copy'},
            h('span',{className:'nm-control-label'},'启用记忆'),
            h('span',{className:'nm-control-hint'},'在对话中参考已保存的长期记忆与个人偏好')
          ),
          h('button',{
            type:'button',
            role:'switch',
            'aria-checked':Boolean(settings.enabled),
            'aria-label':'启用记忆',
            className:'nm-switch',
            disabled:busy||loadingSummary,
            onClick:()=>void runAction(
              ()=>client.updateSettings({enabled:!settings.enabled}),
              settings.enabled?'已关闭记忆功能':'已开启记忆功能'
            ),
          },h('span',{className:'nm-switch-thumb','aria-hidden':true}))
        ),
        h('div',{className:'nm-control-divider'}),
        h('div',{className:'nm-control-row nm-control-row-wrap', 'data-disabled':!settings.enabled||undefined},
          h('div',{className:'nm-control-copy'},
            h('span',{className:'nm-control-label'},'自动提炼记忆'),
            h('span',{className:'nm-control-hint'},'每轮对话后识别高置信度偏好与长期事实')
          ),
          h('div',{className:'nm-segmented',role:'radiogroup','aria-label':'自动提炼模式'},
            EXTRACT_MODES.map(mode=>h('button',{
              key:mode.id,
              type:'button',
              role:'radio',
              'aria-checked':extractChoice===mode.id,
              className:'nm-seg-btn'+(extractChoice===mode.id?' is-active':''),
              disabled:busy||loadingSummary||!settings.enabled,
              onClick:()=>void runAction(
                ()=>client.updateSettings(patchForAutoExtractChoice(mode.id)),
                `自动提炼已设为「${mode.label}」`
              ),
            },mode.label))
          )
        )
      ),

      // Feedback messages
      error&&h('div',{className:'nm-alert nm-alert-error',role:'alert'},
        h('span',null,error),
        h('button',{type:'button',className:'nm-alert-close','aria-label':'关闭提示',onClick:()=>setError('')},Icon(h,'close',13))
      ),
      notice&&h('div',{className:'nm-alert nm-alert-ok',role:'status'},
        Icon(h,'check',14),
        h('span',null,notice)
      ),

      // Three-layer tabs
      h('nav',{className:'nm-tabs',role:'tablist','aria-label':'记忆层级'},
        LAYER_TABS.map((tab,idx)=>{
          const counts=tabCount(tab.id);
          const selected=scope===tab.id;
          return h('button',{
            key:tab.id,
            type:'button',
            role:'tab',
            id:`nm-tab-${tab.id}`,
            'aria-selected':selected,
            'aria-controls':`nm-panel-${tab.id}`,
            tabIndex:selected?0:-1,
            className:'nm-tab'+(selected?' is-active':''),
            onClick:()=>{
              setScope(tab.id);
              setEditor(null);
              setMovingItem(null);
              setConfirmDeleteId(null);
            },
            onKeyDown:e=>{
              if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
              e.preventDefault();
              const nextIdx=e.key==='Home'?0:e.key==='End'?LAYER_TABS.length-1:(idx+(e.key==='ArrowRight'?1:-1)+LAYER_TABS.length)%LAYER_TABS.length;
              setScope(LAYER_TABS[nextIdx].id);
              e.currentTarget.parentElement?.children[nextIdx]?.focus();
            },
          },
            Icon(h,tab.icon,14),
            h('span',null,tab.label),
            h('span',{className:'nm-tab-count'},counts.active),
            counts.candidate>0&&h('span',{className:'nm-tab-cand',title:`${counts.candidate} 条待确认`},`+${counts.candidate}`)
          );
        })
      ),

      // Scope context bar (workspace selector / bot selector + inherit switch / scope description)
      h('div',{className:'nm-scope-bar',role:'tabpanel',id:`nm-panel-${scope}`,'aria-labelledby':`nm-tab-${scope}`},
        h('div',{className:'nm-scope-header'},
          scope==='workspace'
            ?h('div',{className:'nm-scope-picker'},
              h('label',{htmlFor:'nm-ws-select',className:'nm-picker-label'},'当前工作区'),
              summary?.workspaces?.length
                ?h('select',{
                  id:'nm-ws-select',
                  className:'nm-select',
                  value:workspaceId,
                  onChange:e=>{setWorkspaceId(e.target.value);setEditor(null);setMovingItem(null);},
                },summary.workspaces.map(ws=>h('option',{key:ws.scopeId,value:ws.scopeId},`${ws.label} (${ws.activeCount})`)))
                :h('span',{className:'nm-muted'},'暂无已打开工作区'),
              selectedWorkspace&&h('span',{className:'nm-scope-path',title:selectedWorkspace.path},selectedWorkspace.path)
            )
            :scope==='bot'
              ?h('div',{className:'nm-scope-bot-row'},
                h('div',{className:'nm-scope-picker'},
                  h('label',{htmlFor:'nm-bot-select',className:'nm-picker-label'},'当前 Bot'),
                  summary?.bots?.length
                    ?h('select',{
                      id:'nm-bot-select',
                      className:'nm-select',
                      value:botId,
                      onChange:e=>{setBotId(e.target.value);setEditor(null);setMovingItem(null);},
                    },summary.bots.map(b=>h('option',{key:b.id,value:b.id},`${b.name} (${b.activeCount})`)))
                    :h('span',{className:'nm-muted'},'暂无活跃 Bot')
                ),
                selectedBot&&h('div',{className:'nm-inherit-toggle'},
                  h('span',{className:'nm-inherit-label'},'继承我的全局记忆'),
                  h('button',{
                    type:'button',
                    role:'switch',
                    'aria-checked':Boolean(selectedBot.inheritGlobal),
                    'aria-label':`${selectedBot.name} 继承我的全局记忆`,
                    className:'nm-switch nm-switch-sm',
                    disabled:busy,
                    onClick:()=>void runAction(
                      ()=>client.setBotInherit(selectedBot.id,!selectedBot.inheritGlobal),
                      selectedBot.inheritGlobal?`已关闭「${selectedBot.name}」的全局记忆继承`:`已开启「${selectedBot.name}」的全局记忆继承`
                    ),
                  },h('span',{className:'nm-switch-thumb','aria-hidden':true}))
                )
              )
              :null,
          h('div',{className:'nm-scope-desc'},currentTabMeta.desc)
        ),

        // Toolbar: status switch + kind filter + search
        h('div',{className:'nm-toolbar'},
          h('div',{className:'nm-status-pills',role:'group','aria-label':'记忆状态筛选'},
            h('button',{
              type:'button',
              className:'nm-pill'+(statusFilter==='active'?' is-active':''),
              'aria-pressed':statusFilter==='active',
              onClick:()=>setStatusFilter('active'),
            },'已记住'),
            h('button',{
              type:'button',
              className:'nm-pill'+(statusFilter==='candidate'?' is-active':''),
              'aria-pressed':statusFilter==='candidate',
              onClick:()=>setStatusFilter('candidate'),
            },'待确认',currentCandidateCount>0&&h('span',{className:'nm-pill-badge'},currentCandidateCount))
          ),
          h('select',{
            className:'nm-select nm-select-kind',
            'aria-label':'按类型筛选',
            value:kindFilter,
            onChange:e=>setKindFilter(e.target.value),
          },
            h('option',{value:'all'},'全部类型'),
            MEMORY_KINDS.map(k=>h('option',{key:k,value:k},KIND_LABELS[k]))
          ),
          h('label',{className:'nm-search'},
            Icon(h,'search',14),
            h('input',{
              type:'search',
              'aria-label':'搜索记忆',
              placeholder:'搜索记忆内容…',
              value:query,
              onChange:e=>setQuery(e.target.value),
              maxLength:200,
            }),
            query&&h('button',{
              type:'button',
              className:'nm-search-clear',
              'aria-label':'清空搜索',
              onClick:()=>setQuery(''),
            },Icon(h,'close',12))
          )
        ),

        // Inline Add / Edit Form
        editor&&h('form',{className:'nm-editor',onSubmit:submitEditor,'data-memory-editor':editor.mode},
          h('div',{className:'nm-editor-head'},
            h('strong',null,editor.mode==='create'?`添加到「${SCOPE_LABELS[scope]}」`:'编辑记忆'),
            !(editor.mode==='edit'&&editor.item?.scope==='bot')&&h('div',{className:'nm-kind-chips',role:'radiogroup','aria-label':'记忆类型'},
              MEMORY_KINDS.map(k=>h('button',{
                key:k,
                type:'button',
                role:'radio',
                'aria-checked':draftKind===k,
                className:'nm-kind-chip'+(draftKind===k?' is-active':''),
                onClick:()=>setDraftKind(k),
              },KIND_LABELS[k]))
            )
          ),
          h('textarea',{
            ref:textareaRef,
            className:'nm-textarea',
            rows:3,
            maxLength:4000,
            required:true,
            disabled:busy,
            'aria-label':'记忆内容',
            placeholder:scope==='user'?'例如：汇报优先先给结论，再列关键依据与下一步。':scope==='workspace'?'例如：本项目使用 pnpm 管理依赖，发布前必须先跑 lint 和单元测试。':'例如：对外输出保持简洁克制，禁用营销口号。',
            value:draftText,
            onChange:e=>setDraftText(e.target.value),
          }),
          h('div',{className:'nm-editor-foot'},
            h('label',{className:'nm-checkbox'},
              h('input',{type:'checkbox',checked:draftPinned,disabled:busy,onChange:e=>setDraftPinned(e.target.checked)}),
              h('span',null,'置顶优先参考')
            ),
            h('div',{className:'nm-editor-actions'},
              h('button',{type:'button',className:'nm-btn nm-btn-ghost',disabled:busy,onClick:()=>setEditor(null)},'取消'),
              h('button',{type:'submit',className:'nm-btn nm-btn-primary',disabled:busy||!draftText.trim()},busy?'保存中…':'保存')
            )
          )
        ),

        // Memory Cards List
        loadingSummary||loadingList
          ?h('div',{className:'nm-loading',role:'status'},'加载记忆中…')
          :!canAdd
            ?h('div',{className:'nm-empty'},
              h('p',null,scope==='workspace'?'打开任意本地工作区对话后，即可管理该工作区专属记忆。':'暂无可用 Bot，新建 Bot 后可在此管理专属记忆与全局继承。')
            )
            :items.length===0
              ?h('div',{className:'nm-empty'},
                h('p',null,query?'没有匹配的记忆条目':statusFilter==='candidate'?'当前没有待确认的记忆建议':`暂无${SCOPE_LABELS[scope]}`),
                !query&&statusFilter==='active'&&settings.enabled&&h('div',{className:'nm-empty-actions'},
                  h('button',{type:'button',className:'nm-btn nm-btn-secondary',onClick:openCreate},Icon(h,'plus',14),'手动添加一条'),
                  h('span',{className:'nm-empty-tip'},scope==='workspace'?'或在对话中说「本项目记住：…」':'或在对话中说「记住我的偏好：…」')
                )
              )
              :h('div',{className:'nm-list'},
                items.map(item=>{
                  const moveTargets=buildMoveTargets(summary,item.scope,item.scopeId);
                  const isMoving=movingItem?.id===item.id;
                  const isConfirmDelete=confirmDeleteId===item.id;
                  return h('article',{key:item.id,className:'nm-card'+(item.status==='candidate'?' is-candidate':''),'data-memory-id':item.id},
                    h('div',{className:'nm-card-top'},
                      h('div',{className:'nm-card-badges'},
                        h('span',{className:'nm-badge nm-badge-kind'},KIND_LABELS[item.kind]??item.kind),
                        item.pinned&&h('span',{className:'nm-badge nm-badge-pin'},'置顶'),
                        item.status==='candidate'&&h('span',{className:'nm-badge nm-badge-cand'},'待确认'),
                        h('span',{className:'nm-card-source'},SOURCE_LABELS[item.source?.kind]??'已保存')
                      ),
                      h('span',{className:'nm-card-time'},formatMemoryTime(item.updatedAt))
                    ),
                    h('p',{className:'nm-card-text'},item.text),
                    item.source?.quote&&item.source.quote!==item.text&&h('div',{className:'nm-card-quote'},`原话：「${item.source.quote.slice(0,140)}${item.source.quote.length>140?'…':''}」`),

                    isMoving&&h('div',{className:'nm-inline-panel','data-move-panel':item.id},
                      h('label',{className:'nm-picker-label',htmlFor:`nm-move-${item.id}`},'移动到'),
                      h('select',{
                        id:`nm-move-${item.id}`,
                        className:'nm-select',
                        value:moveTargetKey,
                        disabled:busy,
                        onChange:e=>setMoveTargetKey(e.target.value),
                      },moveTargets.map(t=>h('option',{key:`${t.scope}::${t.scopeId}`,value:`${t.scope}::${t.scopeId}`},t.label))),
                      h('button',{type:'button',className:'nm-btn nm-btn-primary nm-btn-sm',disabled:busy,onClick:()=>void confirmMove()},'确认移动'),
                      h('button',{type:'button',className:'nm-btn nm-btn-ghost nm-btn-sm',disabled:busy,onClick:()=>setMovingItem(null)},'取消')
                    ),

                    h('div',{className:'nm-card-actions'},
                      item.status==='candidate'&&h(React.Fragment,null,
                        h('button',{
                          type:'button',
                          className:'nm-btn nm-btn-primary nm-btn-sm',
                          disabled:busy,
                          onClick:()=>void runAction(()=>client.update({scope:item.scope,scopeId:item.scopeId,id:item.id,expectedRevision:item.revision,patch:{status:'active'}}),'已确认记住'),
                        },Icon(h,'check',13),'确认记住'),
                        h('button',{
                          type:'button',
                          className:'nm-btn nm-btn-ghost nm-btn-sm',
                          disabled:busy,
                          onClick:()=>void runAction(()=>client.update({scope:item.scope,scopeId:item.scopeId,id:item.id,expectedRevision:item.revision,patch:{status:'rejected'}}),'已忽略建议'),
                        },'忽略')
                      ),
                      h('button',{type:'button',className:'nm-action-link',disabled:busy,onClick:()=>openEdit(item)},'编辑'),
                      h('button',{
                        type:'button',
                        className:'nm-action-link',
                        disabled:busy,
                        onClick:()=>void runAction(()=>client.update({scope:item.scope,scopeId:item.scopeId,id:item.id,expectedRevision:item.revision,patch:{pinned:!item.pinned}}),item.pinned?'已取消置顶':'已置顶记忆'),
                      },item.pinned?'取消置顶':'置顶'),
                      moveTargets.length>0&&h('button',{
                        type:'button',
                        className:'nm-action-link',
                        disabled:busy,
                        onClick:()=>isMoving?setMovingItem(null):openMove(item),
                      },'移动'),
                      isConfirmDelete
                        ?h('span',{className:'nm-confirm-del'},
                          h('button',{
                            type:'button',
                            className:'nm-btn nm-btn-danger nm-btn-sm',
                            disabled:busy,
                            onClick:()=>void runAction(async()=>{
                              await client.forget({scope:item.scope,scopeId:item.scopeId,id:item.id,expectedRevision:item.revision});
                              setConfirmDeleteId(null);
                            },'已忘记该条记忆'),
                          },'确认删除'),
                          h('button',{type:'button',className:'nm-btn nm-btn-ghost nm-btn-sm',disabled:busy,onClick:()=>setConfirmDeleteId(null)},'取消')
                        )
                        :h('button',{
                          type:'button',
                          className:'nm-action-link nm-action-danger',
                          disabled:busy,
                          onClick:()=>{setConfirmDeleteId(item.id);setMovingItem(null);},
                        },'删除')
                    )
                  );
                })
              )
      )
    );
  };
}

export function createMemoryReceiptDock(React,store=memoryReceiptStore()){
  const h=React.createElement;
  const {useEffect,useRef,useSyncExternalStore}=React;

  return function SessionMemoryReceiptDock({sessionId,useSession}){
    const running=useSession(s=>s.running)??false;
    const removed=useSession(s=>s.removed)??false;
    useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const state=store.getSession(sessionId);
    const prevRunning=useRef(running);
    const prevSession=useRef(sessionId);

    useEffect(()=>{
      if(!sessionId)return;
      const release=store.retain(sessionId);
      if(!running&&!removed)void store.sync(sessionId,{settleFollowUp:false});
      return release;
    },[sessionId]);

    useEffect(()=>{
      const changed=prevSession.current!==sessionId;
      const wasRunning=prevRunning.current;
      prevSession.current=sessionId;
      prevRunning.current=running;
      if(!sessionId||removed)return;
      if(running){
        if(!changed)store.clearLocal(sessionId);
        return;
      }
      if(!changed&&wasRunning&&!running){
        void store.sync(sessionId,{settleFollowUp:true});
      }
    },[sessionId,running,removed]);

    if(!sessionId||running||removed)return null;
    if(!state.items.length&&!state.toast&&!state.error)return null;

    return h('div',{
      className:'naumi-memory-receipt',
      'data-memory-receipt':true,
      role:'region',
      'aria-label':'本轮记忆更新',
    },
      state.items.map(item=>{
        const isCand=item.status==='candidate';
        const isBusy=Boolean(state.busyIds[item.id]);
        return h('div',{
          key:item.id,
          className:'nm-receipt-row'+(isCand?' is-candidate':''),
          'data-receipt-item':item.id,
          'data-receipt-status':item.status,
        },
          h('span',{className:'nm-receipt-icon','aria-hidden':true},Icon(h,'spark',13)),
          h('span',{className:'nm-receipt-copy'},
            h('strong',{className:'nm-receipt-label'},isCand?`记忆建议 · ${item.scopeLabel}`:`已记住到「${item.scopeLabel}」`),
            h('span',{className:'nm-receipt-text',title:item.text},item.text)
          ),
          h('div',{className:'nm-receipt-actions'},
            isCand
              ?h(React.Fragment,null,
                h('button',{
                  type:'button',
                  className:'nm-receipt-btn nm-receipt-btn-primary',
                  disabled:isBusy,
                  onClick:()=>void store.accept(sessionId,item),
                },'记住'),
                h('button',{
                  type:'button',
                  className:'nm-receipt-btn',
                  disabled:isBusy,
                  onClick:()=>void store.reject(sessionId,item),
                },'忽略')
              )
              :h('button',{
                type:'button',
                className:'nm-receipt-btn',
                disabled:isBusy,
                onClick:()=>void store.undo(sessionId,item),
              },'撤销'),
            h('button',{
              type:'button',
              className:'nm-receipt-btn',
              disabled:isBusy,
              onClick:()=>openMemorySettings({scope:item.scope,scopeId:item.scopeId,status:item.status}),
            },'查看'),
            h('button',{
              type:'button',
              className:'nm-receipt-close',
              'aria-label':'收起记忆提示',
              disabled:isBusy,
              onClick:()=>void store.dismiss(sessionId),
            },Icon(h,'close',12))
          )
        );
      }),
      state.toast&&h('div',{className:'nm-receipt-toast',role:'status'},Icon(h,'check',13),h('span',null,state.toast)),
      state.error&&h('div',{className:'nm-receipt-err',role:'alert'},state.error)
    );
  };
}

export function installMemoryUI(ctx,React,{client=createMemoryClient(),store=memoryReceiptStore()}={}){
  const h=React.createElement;
  const SettingsPanel=createMemorySettingsPanel(React,{client});
  const ReceiptDock=createMemoryReceiptDock(React,store);
  const disposers=[];

  disposers.push(ctx.slots.inject('settings.section.icon',()=>ctx.slots.register({
    name:'settings.section.icon',
    id:'memory',
  },({size=16})=>Icon(h,'memory',size))));

  disposers.push(ctx.slots.inject('settings.section',()=>ctx.slots.register({
    name:'settings.section',
    id:'memory',
    order:15,
    label:()=>'记忆',
  },SettingsPanel)));

  disposers.push(ctx.slots.inject('conversation.input.dock',()=>ctx.slots.register({
    name:'conversation.input.dock',
    id:'naumi-memory-receipt',
    order:32,
  },ReceiptDock)));

  return()=>{
    for(const dispose of disposers.reverse()){
      try{dispose?.();}catch{}
    }
  };
}

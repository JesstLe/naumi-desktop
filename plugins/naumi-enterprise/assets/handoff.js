import {botCatalog} from './bot-sidebar-model.js';
import {createBotAvatar} from './bot-avatar.js';
import {openSessionInSideChat} from './side-chat-model.js';
import {
  HANDOFF_OPEN_EVENT,
  openHandoffModal,
  requestHandoffBrief,
  composeHandoffDeliveryMessage,
  handoffErrorLabel,
} from './handoff-model.js';

/**
 * Install Structured Handoff UI:
 * - Native session context menu entry ("整理并交接给新会话 / Bot…")
 * - Clean modal that extracts a structured Markdown handoff brief via /naumi/handoff/prepare
 * - Delivers cleanly into a fresh Thread OR selected Bot, opening either in right Side Chat or Main
 */
export function installHandoffUI(ctx,React,createPortal){
  return ctx.inject(['sessions','uiWorkspace','layout','slots'],scope=>mountHandoff(scope,React,createPortal));
}

function mountHandoff(ctx,React,createPortal){
  const h=React.createElement;
  const {useEffect,useRef,useState,useSyncExternalStore}=React;
  const botsSource=botCatalog();
  const Avatar=createBotAvatar(React);
  const disposers=[];
  const add=d=>{if(typeof d==='function')disposers.push(d);};

  function HandoffIcon({size=15}){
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
    },h('path',{d:'M7 7h10l-3-3 M17 7l-3 3 M17 17H7l3 3 M7 17l3-3'}));
  }

  // Register native session context menu item
  add(ctx.inject(['contextMenus'],scope=>{
    const offIcon=scope.slots.inject('contextMenu.icon',()=>scope.slots.register({
      name:'contextMenu.icon',
      key:'naumi.handoff',
    },()=>h(HandoffIcon,{size:15})));
    const offMenu=scope.contextMenus.register({
      id:'naumi.handoff.open',
      target:'session',
      order:55,
      resolve:({sessionId,displayTitle})=>[{
        id:'structured-handoff',
        label:'整理并交接给新会话 / Bot…',
        icon:{key:'naumi.handoff'},
        run:()=>{
          openHandoffModal({sessionId,title:displayTitle||''});
        },
      }],
    });
    return()=>{offMenu();offIcon();};
  }));

  function HandoffModal({useSessions}){
    const [req,setReq]=useState(null); // { sessionId, title }
    const [loading,setLoading]=useState(false);
    const [brief,setBrief]=useState('');
    const [sourceKind,setSourceKind]=useState('');
    const [stats,setStats]=useState(null);
    const [focus,setFocus]=useState('');
    const [extraNote,setExtraNote]=useState('');
    const [targetKind,setTargetKind]=useState('new-thread'); // 'new-thread' | 'bot'
    const [targetBotId,setTargetBotId]=useState('');
    const [openMode,setOpenMode]=useState('side'); // 'side' | 'main'
    const [autoSend,setAutoSend]=useState(true);
    const [submitting,setSubmitting]=useState(false);
    const [error,setError]=useState('');
    const abortRef=useRef(null);
    const sessions=useSessions(s=>s);
    const botsSnap=useSyncExternalStore(botsSource.subscribe,botsSource.getSnapshot,botsSource.getSnapshot);
    const activeBots=(botsSnap.bots??[]).filter(b=>b.status==='active'&&b.homeSessionId&&b.homeSessionId!==req?.sessionId);

    const loadBrief=async(sessionId,{mode='auto',customFocus=''}={})=>{
      abortRef.current?.abort?.();
      const ac=new AbortController();
      abortRef.current=ac;
      setLoading(true);
      setError('');
      try{
        const res=await requestHandoffBrief({sessionId,mode,focus:customFocus},{signal:ac.signal});
        if(ac.signal.aborted)return;
        setBrief(res.brief??'');
        setSourceKind(res.source??'deterministic');
        setStats(res.stats??null);
      }catch(err){
        if(!ac.signal.aborted){
          setError(handoffErrorLabel(err));
        }
      }finally{
        if(!ac.signal.aborted)setLoading(false);
      }
    };

    useEffect(()=>{
      const onOpen=ev=>{
        const sessionId=ev?.detail?.sessionId;
        if(!sessionId)return;
        const title=ev?.detail?.title||sessions.byId[sessionId]?.title||'当前对话';
        setReq({sessionId,title});
        setFocus('');
        setExtraNote('');
        setTargetKind('new-thread');
        setTargetBotId('');
        setOpenMode('side');
        setAutoSend(true);
        setBrief('');
        setError('');
        void loadBrief(sessionId,{mode:'auto'});
      };
      window.addEventListener(HANDOFF_OPEN_EVENT,onOpen);
      return()=>{
        window.removeEventListener(HANDOFF_OPEN_EVENT,onOpen);
        abortRef.current?.abort?.();
      };
    },[sessions.byId]);

    useEffect(()=>{
      if(targetKind==='bot'&&!targetBotId&&activeBots.length){
        setTargetBotId(activeBots[0].id);
      }
    },[targetKind,targetBotId,activeBots.length]);

    const close=()=>{
      if(submitting)return;
      abortRef.current?.abort?.();
      setReq(null);
    };

    const submit=async e=>{
      e.preventDefault();
      if(submitting||!req||!brief.trim())return;
      setSubmitting(true);
      setError('');
      try{
        const delivery=composeHandoffDeliveryMessage({
          brief,
          sourceTitle:req.title,
          extraNote,
        });
        let destSessionId='';
        if(targetKind==='bot'){
          const bot=activeBots.find(b=>b.id===targetBotId);
          if(!bot?.homeSessionId)throw new Error('请选择一个可用的目标 Bot');
          destSessionId=bot.homeSessionId;
        }else{
          const srcCwd=sessions.byId[req.sessionId]?.cwd;
          const wsItems=ctx.get?.('workspaces')?.list?.getSnapshot?.()?.items??[];
          const matched=srcCwd?wsItems.find(w=>w.path===srcCwd):wsItems[0];
          destSessionId=await ctx.sessions.create(
            matched?.workspaceId?{workspaceId:matched.workspaceId}:srcCwd?{cwd:srcCwd}:{},
          );
        }

        if(openMode==='side'){
          openSessionInSideChat(ctx,destSessionId);
        }else{
          ctx.layout.beginNavigation?.();
          ctx.uiWorkspace.openSession(destSessionId);
        }

        if(autoSend){
          const remote=ctx.get?.('remote.session')??ctx.get?.('remote')?.session;
          if(remote?.prompt){
            const res=await remote.prompt({
              requestId:crypto.randomUUID(),
              sessionId:destSessionId,
              mode:'queue',
              content:[{type:'text',text:delivery}],
            });
            if(res&&res.ok===false)throw new Error('交接消息发送失败，请检查目标会话状态');
          }else{
            await navigator.clipboard?.writeText?.(delivery).catch(()=>{});
          }
        }else{
          // Copy to clipboard cleanly if user chose draft/review mode without auto-sending
          await navigator.clipboard?.writeText?.(delivery).catch(()=>{});
        }

        setReq(null);
      }catch(err){
        setError(err?.message||'交接执行失败，请重试');
      }finally{
        setSubmitting(false);
      }
    };

    if(!req)return null;

    const modal=h('div',{
      className:'naumi-ho-backdrop',
      'data-shortcut-modal':'naumi-handoff',
      onMouseDown:e=>{if(e.target===e.currentTarget)close();},
    },
    h('form',{
      className:'naumi-ho-dialog',
      role:'dialog',
      'aria-modal':true,
      'aria-label':'结构化任务交接',
      onSubmit:submit,
      onKeyDown:e=>{if(e.key==='Escape'){e.preventDefault();close();}},
    },
    h('header',{className:'naumi-ho-head'},
      h('div',{className:'naumi-ho-title'},
        h('span',{className:'naumi-ho-icon'},h(HandoffIcon,{size:16})),
        h('div',null,
          h('h2',null,'一键整理并交接任务'),
          h('small',null,'来源：',req.title,stats?` · ${stats.turns} 轮对话${stats.files?` · ${stats.files} 个文件`:''}`:''),
        ),
      ),
      h('button',{type:'button',className:'naumi-ho-close','aria-label':'关闭',disabled:submitting,onClick:close},'×'),
    ),
    h('div',{className:'naumi-ho-body'},
      h('div',{className:'naumi-ho-focus-row'},
        h('input',{
          type:'text',
          placeholder:'可选：输入本次交接重点（如“只保留接口设计与未完成测试”）',
          value:focus,
          disabled:loading||submitting,
          onChange:e=>setFocus(e.target.value),
        }),
        h('button',{
          type:'button',
          className:'naumi-ho-regen',
          disabled:loading||submitting,
          onClick:()=>void loadBrief(req.sessionId,{mode:'auto',customFocus:focus}),
        },loading?'提炼中…':'重新提炼'),
      ),
      h('div',{className:'naumi-ho-brief-head'},
        h('span',null,'交接单内容（可自由编辑）'),
        sourceKind&&h('span',{className:'naumi-ho-badge'},sourceKind==='llm'?'AI 结构化提炼':'快速摘要提取'),
      ),
      h('textarea',{
        className:'naumi-ho-textarea',
        rows:9,
        placeholder:loading?'正在从历史对话提炼结构化交接摘要…':'输入或编辑交接内容…',
        value:brief,
        disabled:submitting,
        onChange:e=>setBrief(e.target.value),
      }),
      h('div',{className:'naumi-ho-grid'},
        h('div',{className:'naumi-ho-field'},
          h('span',{className:'naumi-ho-label'},'交接目标'),
          h('div',{className:'naumi-ho-seg'},
            h('button',{type:'button','aria-pressed':targetKind==='new-thread',onClick:()=>setTargetKind('new-thread')},'新建干净线程'),
            h('button',{type:'button','aria-pressed':targetKind==='bot',disabled:activeBots.length===0,onClick:()=>setTargetKind('bot')},'交接给指定 Bot'),
          ),
        ),
        h('div',{className:'naumi-ho-field'},
          h('span',{className:'naumi-ho-label'},'打开方式'),
          h('div',{className:'naumi-ho-seg'},
            h('button',{type:'button','aria-pressed':openMode==='side',onClick:()=>setOpenMode('side')},'右侧并列打开'),
            h('button',{type:'button','aria-pressed':openMode==='main',onClick:()=>setOpenMode('main')},'主区切换打开'),
          ),
        ),
      ),
      targetKind==='bot'&&h('div',{className:'naumi-ho-bots',role:'radiogroup','aria-label':'选择目标 Bot'},
        activeBots.map(bot=>h('button',{
          type:'button',
          key:bot.id,
          role:'radio',
          'aria-checked':targetBotId===bot.id,
          className:'naumi-ho-bot-chip'+(targetBotId===bot.id?' is-selected':''),
          onClick:()=>setTargetBotId(bot.id),
        },h(Avatar,{bot,staticPreview:true}),h('span',null,bot.name))),
      ),
      h('input',{
        type:'text',
        className:'naumi-ho-note',
        placeholder:'可选：给接手方的额外一句指示…',
        value:extraNote,
        disabled:submitting,
        onChange:e=>setExtraNote(e.target.value),
      }),
      h('label',{className:'naumi-ho-check'},
        h('input',{type:'checkbox',checked:autoSend,disabled:submitting,onChange:e=>setAutoSend(e.target.checked)}),
        h('span',null,autoSend?'打开后立即发送交接单并开始接力':'仅打开目标会话并将交接单复制到剪贴板（由我手动确认发送）'),
      ),
      error&&h('div',{className:'naumi-ho-error',role:'alert'},error),
    ),
    h('footer',{className:'naumi-ho-foot'},
      h('button',{type:'button',className:'naumi-ho-cancel',disabled:submitting,onClick:close},'取消'),
      h('button',{type:'submit',className:'naumi-ho-submit',disabled:submitting||loading||!brief.trim()||(targetKind==='bot'&&!targetBotId)},
        submitting?'正在交接…':autoSend?'发送并交接':'打开并复制交接单',
      ),
    )));

    return createPortal?createPortal(modal,document.body):modal;
  }

  add(ctx.slots.inject('shell.overlay',()=>ctx.slots.register({
    name:'shell.overlay',
    id:'naumi-structured-handoff',
    order:97,
  },HandoffModal)));

  return()=>{
    for(const dispose of disposers.reverse()){
      try{dispose();}catch{}
    }
  };
}

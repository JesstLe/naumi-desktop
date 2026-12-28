import {
  EMPTY_TARGET,
  cycleCandidateIndex,
  nextReplyStore,
  resolveCandidatePresentation,
} from './next-reply-model.js';

function icon(h,kind,size=14){
  const paths={
    spark:'M12 2.8 14.1 8.4 19.8 10.5 14.1 12.6 12 18.2 9.9 12.6 4.2 10.5 9.9 8.4Z',
    refresh:'M20 7v5h-5 M4 17v-5h5 M19 10a7 7 0 0 0-12-5L4 8 M5 14a7 7 0 0 0 12 5l3-3',
    close:'m6 6 12 12 M18 6 6 18',
  };
  return h('svg',{
    width:size,
    height:size,
    viewBox:'0 0 24 24',
    fill:'none',
    stroke:'currentColor',
    strokeWidth:1.8,
    strokeLinecap:'round',
    strokeLinejoin:'round',
    'aria-hidden':true,
  },h('path',{d:paths[kind]??paths.spark}));
}

function findComposerRoot(node){
  if(!(node instanceof Element))return null;
  return node.closest('[data-composer-seat], .nbc-native-dock');
}

function focusEditorEnd(editorEl,sessionInput){
  if(typeof sessionInput?.focus==='function'){
    try{sessionInput.focus();}catch{}
  }
  if(!(editorEl instanceof HTMLElement))return;
  editorEl.focus({preventScroll:true});
  requestAnimationFrame(()=>{
    if(!editorEl.isConnected)return;
    editorEl.focus({preventScroll:true});
    try{
      const sel=editorEl.ownerDocument.defaultView?.getSelection();
      if(!sel)return;
      const range=editorEl.ownerDocument.createRange();
      range.selectNodeContents(editorEl);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }catch{}
  });
}

function createCandidateStrip(React,store){
  const h=React.createElement;
  const {useEffect,useRef,useState,useSyncExternalStore}=React;

  return function CandidateStrip({
    scopeKind,
    targetId,
    editorSessionId,
    running,
    removed=false,
    disabled=false,
    draft='',
    attachmentCount=0,
    phase='plain',
    claimActive=false,
    queueLength=0,
    settleSignal=null,
    onAdopt,
    getSessionInput,
  }){
    const rootRef=useRef(null);
    const snap=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const state=targetId?store.getTarget(scopeKind,targetId):EMPTY_TARGET;
    const enabled=snap.settings.enabled;
    const [activeIndex,setActiveIndex]=useState(0);
    const [showLoading,setShowLoading]=useState(false);
    const prevRunningRef=useRef(running);
    const prevTargetRef=useRef(targetId);
    const prevSettleRef=useRef(settleSignal);

    // Load persisted enabled setting once.
    useEffect(()=>{
      if(!snap.settings.loaded)void store.fetchSettings();
    },[snap.settings.loaded]);

    // Retain target subscription & sync when target changes.
    useEffect(()=>{
      if(!targetId)return;
      const release=store.retainTarget(scopeKind,targetId);
      setActiveIndex(0);
      if(!running&&enabled)void store.syncTarget(scopeKind,targetId);
      return release;
    },[scopeKind,targetId,enabled]);

    // React to turn lifecycle transitions (running true -> false or new settleSignal).
    useEffect(()=>{
      const targetChanged=prevTargetRef.current!==targetId;
      const wasRunning=prevRunningRef.current;
      const prevSettle=prevSettleRef.current;
      prevTargetRef.current=targetId;
      prevRunningRef.current=running;
      prevSettleRef.current=settleSignal;
      if(!targetId||targetChanged)return;
      if(running){
        store.clearLocal(scopeKind,targetId);
        return;
      }
      if(!enabled)return;
      if(wasRunning&&!running){
        void store.syncTarget(scopeKind,targetId,{settleFollowUp:true});
        return;
      }
      if(settleSignal&&settleSignal!==prevSettle){
        void store.syncTarget(scopeKind,targetId,{settleFollowUp:true});
      }
    },[scopeKind,targetId,running,enabled,settleSignal]);

    // Clamp active index when candidate list changes.
    useEffect(()=>{
      setActiveIndex(i=>state.candidates.length===0?0:Math.min(i,state.candidates.length-1));
    },[state.turnKey,state.candidates.length]);

    // Debounce loading indicator so fast predictions never flicker.
    useEffect(()=>{
      if(state.status!=='pending'||running||!enabled){
        setShowLoading(false);
        return;
      }
      const timer=setTimeout(()=>setShowLoading(true),220);
      return()=>clearTimeout(timer);
    },[state.status,running,enabled,targetId]);

    const presentation=resolveCandidatePresentation({
      enabled,
      running,
      removed,
      disabled,
      draft,
      attachmentCount,
      phase,
      claimActive,
      queueLength,
      state,
      showLoading,
    });

    const adoptText=text=>{
      if(!text)return;
      const container=findComposerRoot(rootRef.current);
      const editorEl=container?.querySelector('[data-composer-input]')??null;
      onAdopt(text);
      focusEditorEnd(editorEl,getSessionInput?.());
    };

    // Scope keyboard shortcuts strictly to this session's native composer input element.
    useEffect(()=>{
      if(presentation!=='candidates')return;
      const container=findComposerRoot(rootRef.current);
      const editorEl=container?.querySelector('[data-composer-input]');
      if(!(editorEl instanceof HTMLElement))return;
      let composing=false,composingUntil=0;
      const onCompStart=()=>{composing=true;};
      const onCompEnd=()=>{composing=false;composingUntil=Date.now()+15;};
      const onKeyDown=event=>{
        if(event.defaultPrevented)return;
        if(composing||Date.now()<composingUntil||event.isComposing||event.keyCode===229||editorEl.hasAttribute('data-composer-composing'))return;
        if(event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
        if(container?.querySelector('[data-trigger-menu]'))return;
        const list=state.candidates;
        if(!list.length)return;
        if(event.key==='Tab'){
          event.preventDefault();
          event.stopPropagation();
          const chosen=list[Math.min(activeIndex,list.length-1)]??list[0];
          if(chosen?.text)adoptText(chosen.text);
          return;
        }
        if((event.key==='ArrowRight'||event.key==='ArrowLeft')&&list.length>1){
          event.preventDefault();
          setActiveIndex(cur=>cycleCandidateIndex(cur,list.length,event.key==='ArrowRight'?1:-1));
          return;
        }
        if(event.key==='Escape'){
          event.preventDefault();
          void store.dismiss(scopeKind,targetId);
        }
      };
      editorEl.addEventListener('compositionstart',onCompStart);
      editorEl.addEventListener('compositionend',onCompEnd);
      editorEl.addEventListener('keydown',onKeyDown);
      return()=>{
        editorEl.removeEventListener('compositionstart',onCompStart);
        editorEl.removeEventListener('compositionend',onCompEnd);
        editorEl.removeEventListener('keydown',onKeyDown);
      };
    },[presentation,state.candidates,activeIndex,scopeKind,targetId,editorSessionId]);

    if(presentation==='hidden')return null;

    if(presentation==='loading'){
      return h('section',{
        ref:rootRef,
        className:'naumi-next-reply',
        'data-next-reply':'loading',
        'data-next-reply-scope':scopeKind,
        'aria-label':'下一次对话预测',
      },
      h('div',{className:'naumi-nr-loading',role:'status','aria-live':'polite'},
        h('span',{className:'naumi-nr-lead'},icon(h,'spark',13)),
        h('span',null,'预测下一句'),
        h('span',{className:'naumi-nr-dots','aria-hidden':true},h('i'),h('i'),h('i'))
      ));
    }

    if(presentation==='error'){
      return h('section',{
        ref:rootRef,
        className:'naumi-next-reply',
        'data-next-reply':'error',
        'data-next-reply-scope':scopeKind,
        'aria-label':'下一次对话预测',
      },
      h('div',{className:'naumi-nr-error',role:'status'},
        h('span',null,'预测暂不可用'),
        h('button',{
          type:'button',
          className:'naumi-nr-retry',
          onMouseDown:e=>e.preventDefault(),
          onClick:()=>void store.refresh(scopeKind,targetId),
        },'重试')
      ),
      h('div',{className:'naumi-nr-tools'},
        h('button',{
          type:'button',
          className:'naumi-nr-tool',
          'aria-label':'隐藏本次候选',
          title:'隐藏本次候选',
          onMouseDown:e=>e.preventDefault(),
          onClick:()=>void store.dismiss(scopeKind,targetId),
        },icon(h,'close',13))
      ));
    }

    const activeSafe=Math.min(activeIndex,state.candidates.length-1);
    const refreshing=state.status==='pending';
    return h('section',{
      ref:rootRef,
      className:'naumi-next-reply',
      'data-next-reply':'ready',
      'data-next-reply-scope':scopeKind,
      'data-next-reply-turn':state.turnKey??'',
      'aria-label':'下一次对话候选',
    },
    h('span',{className:'naumi-nr-lead',title:'自动预测下一句，按 Tab 采纳'},icon(h,'spark',14)),
    h('div',{className:'naumi-nr-list',role:'listbox','aria-label':'候选下一句'},
      state.candidates.map((item,idx)=>{
        const selected=idx===activeSafe;
        return h('button',{
          key:item.id??`${idx}-${item.text}`,
          type:'button',
          role:'option',
          'aria-selected':selected,
          className:'naumi-nr-chip',
          'data-candidate-index':idx,
          title:selected?`${item.text}（按 Tab 填入输入框）`:item.text,
          onMouseEnter:()=>setActiveIndex(idx),
          onFocus:()=>setActiveIndex(idx),
          onMouseDown:e=>e.preventDefault(),
          onClick:()=>adoptText(item.text),
        },
        h('span',{className:'naumi-nr-text'},item.text),
        selected&&h('kbd',{className:'naumi-nr-kbd','aria-hidden':true},'Tab'));
      })
    ),
    h('div',{className:'naumi-nr-tools'},
      h('button',{
        type:'button',
        className:'naumi-nr-tool',
        'data-spinning':refreshing?'true':undefined,
        disabled:refreshing,
        'aria-label':'重新预测候选',
        title:'重新预测候选',
        onMouseDown:e=>e.preventDefault(),
        onClick:()=>void store.refresh(scopeKind,targetId),
      },icon(h,'refresh',13)),
      h('button',{
        type:'button',
        className:'naumi-nr-tool',
        'aria-label':'隐藏本次候选',
        title:'隐藏本次候选',
        onMouseDown:e=>e.preventDefault(),
        onClick:()=>void store.dismiss(scopeKind,targetId),
      },icon(h,'close',13))
    ));
  };
}

export function createGroupNextReplyDock(ctx,React,store=nextReplyStore()){
  const h=React.createElement;
  const {useEffect,useMemo,useState}=React;
  const CandidateStrip=createCandidateStrip(React,store);

  return function GroupNextReplyDock({roomId,sessionId,busy,settleSignal}){
    const [inputSnap,setInputSnap]=useState({draft:'',attachmentIds:[],phase:'plain',claim:undefined,queue:[]});
    const resolveSessionInput=useMemo(()=>()=>{
      if(!sessionId)return null;
      try{
        const sessions=ctx.get?.('sessions')??ctx.sessions;
        const conversation=ctx.get?.('conversation')??ctx.conversation;
        const actx=sessions?.scope?.(sessionId);
        return actx&&conversation?.input?.for?conversation.input.for(actx):null;
      }catch{
        return null;
      }
    },[sessionId]);

    useEffect(()=>{
      const sessionInput=resolveSessionInput();
      if(!sessionInput?.state){
        setInputSnap({draft:'',attachmentIds:[],phase:'plain',claim:undefined,queue:[]});
        return;
      }
      const sync=()=>setInputSnap(sessionInput.state.getSnapshot());
      sync();
      return sessionInput.state.subscribe(sync);
    },[resolveSessionInput]);

    const onAdopt=text=>{
      const sessionInput=resolveSessionInput();
      if(!sessionInput)return;
      let applied=false;
      try{
        if(typeof sessionInput.actions?.captureInsertion==='function'&&typeof sessionInput.actions?.insertText==='function'){
          applied=Boolean(sessionInput.actions.insertText(text,sessionInput.actions.captureInsertion()));
        }
      }catch{}
      if(!applied)sessionInput.setDraft(text);
    };

    if(!roomId||!sessionId)return null;
    return h(CandidateStrip,{
      scopeKind:'room',
      targetId:roomId,
      editorSessionId:sessionId,
      running:Boolean(busy),
      draft:inputSnap?.draft??'',
      attachmentCount:inputSnap?.attachmentIds?.length??0,
      phase:inputSnap?.phase??'plain',
      claimActive:Boolean(inputSnap?.claim&&(inputSnap?.phase==='claimed'||inputSnap?.phase==='submitting')),
      queueLength:inputSnap?.queue?.length??0,
      settleSignal,
      onAdopt,
      getSessionInput:resolveSessionInput,
    });
  };
}

export function installNextReplyUI(ctx,React,store=nextReplyStore()){
  const h=React.createElement;
  const {useEffect,useSyncExternalStore}=React;
  const CandidateStrip=createCandidateStrip(React,store);
  const disposers=[];

  function SessionNextReplyDock({sessionId,useSession,useInput,inputActions}){
    const running=useSession(s=>s.running)??false;
    const removed=useSession(s=>s.removed)??false;
    const input=useInput(s=>s);
    const draft=input?.draft??'';
    const attachmentCount=input?.attachmentIds?.length??0;
    const phase=input?.phase??'plain';
    const claimActive=Boolean(input?.claim&&(phase==='claimed'||phase==='submitting'));
    const queueLength=input?.queue?.length??0;

    const getSessionInput=()=>{
      try{
        const sessions=ctx.get?.('sessions')??ctx.sessions;
        const conversation=ctx.get?.('conversation')??ctx.conversation;
        const actx=sessions?.scope?.(sessionId);
        return actx&&conversation?.input?.for?conversation.input.for(actx):null;
      }catch{
        return null;
      }
    };

    const onAdopt=text=>{
      let applied=false;
      try{
        if(typeof inputActions?.captureInsertion==='function'&&typeof inputActions?.insertText==='function'){
          applied=Boolean(inputActions.insertText(text,inputActions.captureInsertion()));
        }
      }catch{}
      if(!applied)inputActions?.setDraft?.(text);
    };

    return h(CandidateStrip,{
      scopeKind:'session',
      targetId:sessionId,
      editorSessionId:sessionId,
      running,
      removed,
      draft,
      attachmentCount,
      phase,
      claimActive,
      queueLength,
      onAdopt,
      getSessionInput,
    });
  }

  function NextReplySettingsRow(){
    const snap=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const {enabled,loaded,saving,error}=snap.settings;
    useEffect(()=>{
      if(!loaded)void store.fetchSettings();
    },[loaded]);
    const toggle=()=>{
      if(saving)return;
      void store.setEnabled(!enabled).catch(()=>{});
    };
    return h('div',{className:'naumi-nr-settings-row','data-next-reply-settings':true},
      h('div',null,
        h('div',{className:'naumi-nr-settings-title'},'自动预测下一次对话'),
        h('div',{className:'naumi-nr-settings-desc'},'在回复完成后自动预测下一轮对话候选，显示在输入框上方并支持按 Tab 采纳。'),
        error&&h('div',{className:'naumi-nr-settings-error',role:'alert'},error)
      ),
      h('button',{
        type:'button',
        role:'switch',
        'aria-checked':enabled,
        'aria-label':'自动预测下一次对话',
        className:'naumi-nr-switch',
        disabled:saving,
        onClick:toggle,
      },h('span',{className:'naumi-nr-switch-thumb','aria-hidden':true}))
    );
  }

  disposers.push(ctx.slots.inject('conversation.input.dock',()=>ctx.slots.register({
    name:'conversation.input.dock',
    id:'naumi-next-reply',
    order:35,
  },SessionNextReplyDock)));

  disposers.push(ctx.slots.inject('settings.general.item',()=>ctx.slots.register({
    name:'settings.general.item',
    id:'naumi-next-reply-prediction',
    order:16,
  },NextReplySettingsRow)));

  return ()=>{
    for(const dispose of disposers.reverse()){
      try{dispose?.();}catch{}
    }
  };
}

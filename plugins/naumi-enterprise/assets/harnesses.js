import {registerPaletteAction} from './command-palette-model.js';
import {
  HARNESS_SHARED_MODAL_EVENT,
  AUTH_MODE_OPTIONS,
  PROTOCOL_OPTIONS,
  PERMISSION_OPTIONS,
  EFFORT_LABELS,
  RUNTIME_PROTOCOL_LABELS,
  TOOL_KIND_LABELS,
  HARNESS_INSTALL_HINTS,
  harnessApi,
  harnessStore,
  harnessErrorLabel,
  formatDurationMs,
  getModelsForHarness,
  getEffortsForSelection,
} from './harnesses-model.js';

const ICONS={
  cpu:'M9 3v2 M15 3v2 M9 19v2 M15 19v2 M3 9h2 M3 15h2 M19 9h2 M19 15h2 M7 7h10v10H7z M10 10h4v4h-4z',
  key:'m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4 M21 2l-9.6 9.6 M7.5 15.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  chevron:'m6 9 6 6 6-6',
  check:'M5 12.5 9.5 17 19 7.5',
  refresh:'M20 7v5h-5 M4 17v-5h5 M19 10a7 7 0 0 0-12-5L4 8 M5 14a7 7 0 0 0 12 5l3-3',
  plus:'M12 5v14 M5 12h14',
  trash:'M4 7h16 M10 11v6 M14 11v6 M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12 M9 7V4h6v3',
  settings:'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z',
  close:'m6 6 12 12 M18 6 6 18',
  terminal:'m4 17 6-6-6-6 M12 19h8',
  file:'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6',
  search:'M21 21l-4.35-4.35 M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z',
  shield:'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z',
  send:'m22 2-7 20-4-9-9-4 20-7Z M22 2 11 13',
  alert:'M12 9v4 M12 17h.01 M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z',
};

function openHarnessSettingsTab(){
  if(typeof document==='undefined')return;
  const selectTab=()=>{
    const dialog=document.querySelector('[data-shortcut-modal="settings"]');
    if(!dialog)return false;
    const btn=[...dialog.querySelectorAll('nav button')].find(b=>b.textContent?.trim()==='多引擎 Harness');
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

function authBadgeLabel(harness){
  if(!harness||harness.id==='naumi')return '';
  if(harness.effectiveAuthMode==='native')return harness.authMode==='auto'?'BYOS':'CLI 登录';
  return '共享 Key';
}

/**
 * Install Naumi Multi-Harness UI (T3 Code-grade UX + Smart BYOS / Shared Key):
 * 1. Hero New-Thread Engine Bar (`conversation.hero.options`)
 * 2. Composer Inline Harness + Model + Effort Switcher (`conversation.input.left`)
 * 3. Live Execution Tool Cards + Live Steer + Interactive Approval/Question Dock (`conversation.input.dock`)
 * 4. Completed Turn Execution Summary + Expandable Tool/File Drawer (`conversation.chat.turnTail`)
 * 5. Full Settings Section `多引擎 Harness` (`settings.section`, now whitelisted in native-settings-extension v4)
 * 6. Ctrl+K Command Palette quick actions
 */
export function installHarnessesUI(ctx,React,createPortal){
  const h=React.createElement;
  const {useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore}=React;
  const store=harnessStore();
  const disposers=[];
  const add=d=>{if(typeof d==='function')disposers.push(d);};

  function HIcon({name,size=14}){
    return h('svg',{
      width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
      strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true,
    },h('path',{d:ICONS[name]??ICONS.cpu}));
  }

  function toolKindIcon(kind){
    if(kind==='command')return 'terminal';
    if(kind==='file')return 'file';
    if(kind==='search')return 'search';
    if(kind==='steer')return 'send';
    return 'cpu';
  }

  // Reusable Shared Key & URL Form (used in BOTH Settings section and Quick Setup Modal)
  function SharedCredentialForm({compact=false,onSaved=null}){
    const snap=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const shared=snap.shared;
    const [source,setSource]=useState(shared?.credentialSource||'inherit-naumi');
    const [baseURL,setBaseURL]=useState(shared?.sharedBaseURL||'');
    const [apiKey,setApiKey]=useState('');
    const [protocol,setProtocol]=useState(shared?.sharedProtocol||'auto');
    const [defaultModel,setDefaultModel]=useState(shared?.sharedDefaultModel||'');
    const [forceModel,setForceModel]=useState(Boolean(shared?.forceSharedModel));
    const [defaultHarness,setDefaultHarness]=useState(snap.defaultHarness||'naumi');
    const [permMode,setPermMode]=useState(snap.defaultPermissionMode||'follow-session');
    const [discovered,setDiscovered]=useState(shared?.discoveredModels??[]);
    const [busy,setBusy]=useState(false);
    const [fetching,setFetching]=useState(false);
    const [testing,setTesting]=useState(false);
    const [notice,setNotice]=useState('');
    const [error,setError]=useState('');

    useEffect(()=>{
      if(!shared)return;
      setSource(shared.credentialSource||'inherit-naumi');
      setBaseURL(shared.sharedBaseURL||'');
      setProtocol(shared.sharedProtocol||'auto');
      setDefaultModel(shared.sharedDefaultModel||'');
      setForceModel(Boolean(shared.forceSharedModel));
      setDiscovered(shared.discoveredModels??[]);
    },[shared?.credentialSource,shared?.sharedBaseURL,shared?.sharedProtocol,shared?.sharedDefaultModel,shared?.forceSharedModel,shared?.customKeyMask]);

    useEffect(()=>{
      setDefaultHarness(snap.defaultHarness||'naumi');
      setPermMode(snap.defaultPermissionMode||'follow-session');
    },[snap.defaultHarness,snap.defaultPermissionMode]);

    const handleSave=async e=>{
      e.preventDefault();
      if(busy)return;
      setBusy(true);setError('');setNotice('');
      try{
        await store.saveShared({
          credentialSource:source,
          sharedBaseURL:baseURL.trim(),
          ...(apiKey.trim()?{apiKey:apiKey.trim()}:{}),
          sharedProtocol:protocol,
          sharedDefaultModel:defaultModel.trim(),
          forceSharedModel:forceModel,
          ...(!compact?{defaultHarness,defaultPermissionMode:permMode}:{}),
        });
        setApiKey('');
        setNotice('已保存，未登录的外部引擎（或设为「共享 Key」的引擎）将自动复用此凭据。');
        onSaved?.();
      }catch(err){
        setError(harnessErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    const handleDiscover=async()=>{
      if(fetching)return;
      setFetching(true);setError('');setNotice('');
      try{
        const res=await harnessApi.discoverModels({
          baseURL:baseURL.trim()||undefined,
          ...(apiKey.trim()?{apiKey:apiKey.trim()}:{}),
          protocol,
        });
        setDiscovered(res.models??[]);
        if(!defaultModel&&res.models?.length)setDefaultModel(res.models[0]);
        setNotice(res.models?.length?`已拉取 ${res.models.length} 个可用模型`:'未返回模型列表，请手动填写模型 ID');
      }catch(err){
        setError(harnessErrorLabel(err));
      }finally{
        setFetching(false);
      }
    };

    const handleTest=async()=>{
      if(testing)return;
      setTesting(true);setError('');setNotice('');
      try{
        const res=await harnessApi.test();
        if(!res.credentialReady){
          setError('尚未配置可用的共享 Key 与 URL，请先保存配置。');
        }else if(res.upstreamReachable){
          setNotice(`协议桥接就绪（127.0.0.1:${res.bridgePort}），上游连接正常（HTTP ${res.upstreamStatus}）。`);
        }else{
          setNotice(`协议桥接就绪（127.0.0.1:${res.bridgePort}），上游 /models 返回 ${res.upstreamStatus||'未响应'}（不影响对话调用）。`);
        }
      }catch(err){
        setError(harnessErrorLabel(err));
      }finally{
        setTesting(false);
      }
    };

    const handleClearKey=async()=>{
      if(busy)return;
      setBusy(true);setError('');setNotice('');
      try{
        await store.saveShared({clearApiKey:true});
        setApiKey('');
        setNotice('已清除自定义共享 API Key');
      }catch(err){
        setError(harnessErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    return h('form',{className:'naumi-mh-form',onSubmit:handleSave},
      h('div',{className:'naumi-mh-source-tabs',role:'radiogroup','aria-label':'共享凭据来源'},
        h('button',{
          type:'button',
          className:'naumi-mh-tab'+(source==='inherit-naumi'?' is-active':''),
          role:'radio',
          'aria-checked':source==='inherit-naumi',
          onClick:()=>setSource('inherit-naumi'),
        },
          h('strong',null,'自动复用 Naumi 凭据'),
          h('span',null,'免填 Key/URL，未登录的外部引擎自动共享当前已登录中台或模型连接'),
        ),
        h('button',{
          type:'button',
          className:'naumi-mh-tab'+(source==='shared-custom'?' is-active':''),
          role:'radio',
          'aria-checked':source==='shared-custom',
          onClick:()=>setSource('shared-custom'),
        },
          h('strong',null,'自定义全局共享 Key & URL'),
          h('span',null,'只需填一次，所有走「共享 Key」的 CLI 引擎自动跨协议复用'),
        ),
      ),

      source==='inherit-naumi'
        ?h('div',{className:'naumi-mh-inherit-box','data-ready':shared?.inheritedAvailable?'1':'0'},
          h('span',{className:'naumi-mh-dot',style:{background:shared?.inheritedAvailable?'#16a34a':'#d97706'}}),
          h('div',null,
            h('strong',null,shared?.inheritedAvailable?'自动共享已就绪':'暂未检测到可复用的 Naumi 凭据'),
            h('p',null,shared?.inheritedSummary||'若未配置企业中台或模型连接，请切到右侧「自定义全局共享 Key & URL」填写一次。'),
          ),
        )
        :h('div',{className:'naumi-mh-grid'},
          h('label',{className:'naumi-mh-field is-full'},
            h('span',null,'全局 API Base URL（只需填一次）'),
            h('input',{
              type:'url',
              placeholder:'https://api.example.com/v1',
              value:baseURL,
              onChange:e=>setBaseURL(e.target.value),
              required:source==='shared-custom',
            }),
          ),
          h('label',{className:'naumi-mh-field is-full'},
            h('span',null,'全局 API Key',shared?.hasCustomKey&&h('em',{className:'naumi-mh-key-mask'},`已安全加密存储 ${shared.customKeyMask}`)),
            h('div',{className:'naumi-mh-inline-row'},
              h('input',{
                type:'password',
                autoComplete:'new-password',
                placeholder:shared?.hasCustomKey?'已保存，留空保持不变；输入新值则替换':'sk-...',
                value:apiKey,
                onChange:e=>setApiKey(e.target.value),
                required:source==='shared-custom'&&!shared?.hasCustomKey,
              }),
              shared?.hasCustomKey&&h('button',{type:'button',className:'naumi-mh-btn',disabled:busy,onClick:handleClearKey},'清除密钥'),
            ),
          ),
          h('label',{className:'naumi-mh-field is-full'},
            h('span',null,'上游接口协议（本地桥接自动向不同 CLI 透明转换）'),
            h('select',{value:protocol,onChange:e=>setProtocol(e.target.value)},
              PROTOCOL_OPTIONS.map(o=>h('option',{key:o.value,value:o.value},o.label)),
            ),
          ),
        ),

      h('div',{className:'naumi-mh-grid'},
        h('label',{className:'naumi-mh-field is-full'},
          h('span',null,'全局共享默认模型（走共享桥接时生效，留空跟随当前模型）'),
          h('div',{className:'naumi-mh-inline-row'},
            h('input',{
              type:'text',
              list:'naumi-mh-discovered-models',
              placeholder:'例如 claude-sonnet-4-6 / gpt-5 / deepseek-chat',
              value:defaultModel,
              onChange:e=>setDefaultModel(e.target.value),
            }),
            source==='shared-custom'&&h('button',{
              type:'button',
              className:'naumi-mh-btn',
              disabled:fetching||(!baseURL.trim()&&!shared?.sharedBaseURL),
              onClick:handleDiscover,
            },fetching?'拉取中…':'拉取模型'),
          ),
          h('datalist',{id:'naumi-mh-discovered-models'},
            discovered.map(id=>h('option',{key:id,value:id})),
          ),
        ),
        discovered.length>0&&h('div',{className:'naumi-mh-chips is-full'},
          discovered.slice(0,12).map(id=>h('button',{
            key:id,
            type:'button',
            className:'naumi-mh-chip'+(defaultModel===id?' is-active':''),
            onClick:()=>setDefaultModel(id),
          },id)),
        ),
        h('label',{className:'naumi-mh-check is-full'},
          h('input',{type:'checkbox',checked:forceModel,onChange:e=>setForceModel(e.target.checked)}),
          h('span',null,'统一改写为上述共享模型（适合中转站仅开放单一模型，防止 CLI 内部子请求 404）'),
        ),
        !compact&&h('label',{className:'naumi-mh-field'},
          h('span',null,'新会话默认引擎'),
          h('select',{value:defaultHarness,onChange:e=>setDefaultHarness(e.target.value)},
            (snap.harnesses??[]).map(item=>h('option',{key:item.id,value:item.id},`${item.name}${item.installed?'':' (未安装)'}`)),
          ),
        ),
        !compact&&h('label',{className:'naumi-mh-field'},
          h('span',null,'外部引擎默认权限策略'),
          h('select',{value:permMode,onChange:e=>setPermMode(e.target.value)},
            PERMISSION_OPTIONS.map(o=>h('option',{key:o.value,value:o.value},o.label)),
          ),
        ),
      ),

      error&&h('div',{className:'naumi-mh-alert is-error',role:'alert'},error),
      notice&&h('div',{className:'naumi-mh-alert is-ok',role:'status'},notice),

      h('div',{className:'naumi-mh-actions'},
        h('button',{type:'button',className:'naumi-mh-btn',disabled:testing,onClick:handleTest},testing?'检测中…':'测试协议桥接'),
        h('button',{type:'submit',className:'naumi-mh-btn is-primary',disabled:busy},busy?'保存中…':'保存共享配置'),
      ),
    );
  }

  function QuickSharedModal({open,onClose}){
    useEffect(()=>{
      if(!open)return;
      const onKey=e=>{if(e.key==='Escape')onClose();};
      document.addEventListener('keydown',onKey);
      return()=>document.removeEventListener('keydown',onKey);
    },[open,onClose]);
    if(!open)return null;
    return createPortal(
      h('div',{className:'naumi-mh-modal-mask',onClick:e=>{if(e.target===e.currentTarget)onClose();}},
        h('section',{className:'naumi-mh-modal',role:'dialog','aria-modal':true,'aria-label':'多引擎全局共享 Key 与 URL'},
          h('header',{className:'naumi-mh-modal-head'},
            h('div',null,
              h('h3',null,'全局共享 API Key & URL'),
              h('p',null,'本机已登录的 CLI 默认走原生登录（BYOS）；未登录或切到「共享 Key」的引擎将自动复用此处配置'),
            ),
            h('button',{type:'button',className:'naumi-mh-icon-btn','aria-label':'关闭',onClick:onClose},h(HIcon,{name:'close',size:15})),
          ),
          h('div',{className:'naumi-mh-modal-body'},
            h(SharedCredentialForm,{compact:true}),
          ),
          h('footer',{className:'naumi-mh-modal-foot'},
            h('button',{type:'button',className:'naumi-mh-link-btn',onClick:()=>{onClose();openHarnessSettingsTab();}},'打开完整多引擎设置 →'),
            h('button',{type:'button',className:'naumi-mh-btn',onClick:onClose},'完成'),
          ),
        ),
      ),
      document.body,
    );
  }

  // ── Surface 1: Hero New-Thread Engine Bar (`conversation.hero.options`) ────
  function HeroHarnessBar({sessionId}){
    const snap=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const [busyId,setBusyId]=useState('');
    const [notice,setNotice]=useState('');

    useEffect(()=>{
      if(!snap.loaded&&!snap.loading){
        void store.load(sessionId||'').catch(()=>{});
      }else if(sessionId&&!snap.sessionBindings[sessionId]){
        void store.load(sessionId).catch(()=>{});
      }
    },[sessionId,snap.loaded]);

    const {harness}=store.resolveForSession(sessionId);
    const featured=useMemo(()=>{
      const all=snap.harnesses??[];
      const core=all.filter(x=>x.featured);
      if(core.length)return core;
      return all.slice(0,5);
    },[snap.harnesses]);

    if(!featured.length)return null;

    const pick=async item=>{
      if(!sessionId)return;
      if(!item.installed&&item.id!=='naumi'){
        const cmd=HARNESS_INSTALL_HINTS[item.id];
        setNotice(`${item.name} 尚未安装${cmd?`（${cmd}）`:''}`);
        return;
      }
      setBusyId(item.id);setNotice('');
      try{
        await store.selectSession(sessionId,item.id);
      }catch(err){
        setNotice(harnessErrorLabel(err));
      }finally{
        setBusyId('');
      }
    };

    return h('div',{className:'naumi-mh-hero-wrap','data-naumi-harness-hero':'1'},
      h('div',{className:'naumi-mh-hero-bar',role:'radiogroup','aria-label':'选择对话 Agent 引擎'},
        featured.map(item=>{
          const active=item.id===harness?.id;
          const ready=item.id==='naumi'||(item.installed&&(item.nativeAuthReady||snap.shared?.effectiveReady));
          return h('button',{
            key:item.id,
            type:'button',
            role:'radio',
            'aria-checked':active,
            disabled:busyId===item.id,
            className:'naumi-mh-hero-pill'+(active?' is-active':'')+(!item.installed?' is-missing':''),
            title:`${item.name}${item.version&&item.id!=='naumi'?` v${item.version}`:''} · ${item.nativeAuthSummary||item.description}`,
            onClick:()=>void pick(item),
          },
            h('span',{className:'naumi-mh-dot',style:{background:item.installed?(item.accent||'#4f46e5'):'#94a3b8'}}),
            h('span',null,item.shortName||item.name),
            item.id!=='naumi'&&item.installed&&h('span',{
              className:'naumi-mh-hero-tag '+(item.effectiveAuthMode==='native'?'is-byos':'is-shared'),
            },item.effectiveAuthMode==='native'?'原生':'共享'),
            !ready&&item.installed&&h('span',{className:'naumi-mh-hero-tag is-warn'},'待登录'),
          );
        }),
        h('button',{
          type:'button',
          className:'naumi-mh-hero-more',
          onClick:openHarnessSettingsTab,
          title:'管理全部 Agent 引擎、本机登录与自定义 ACP',
        },h(HIcon,{name:'settings',size:12}),'更多'),
      ),
      notice&&h('div',{className:'naumi-mh-hero-notice',role:'status'},notice),
    );
  }

  // ── Surface 2: Composer Inline Harness + Model + Effort Switcher ───────────
  function ComposerHarnessPill({sessionId}){
    const snap=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const [open,setOpen]=useState(false);
    const [sharedModalOpen,setSharedModalOpen]=useState(false);
    const [busyId,setBusyId]=useState('');
    const [customModel,setCustomModel]=useState('');
    const [hint,setHint]=useState('');
    const [pos,setPos]=useState(null);
    const anchorRef=useRef(null);
    const menuRef=useRef(null);

    useEffect(()=>{
      if(!snap.loaded&&!snap.loading){
        void store.load(sessionId||'').catch(()=>{});
      }else if(sessionId&&!snap.sessionBindings[sessionId]){
        void store.load(sessionId).catch(()=>{});
      }
    },[sessionId,snap.loaded]);

    useEffect(()=>{
      const onOpenModal=e=>{
        if(e?.detail)e.detail.handled=true;
        setSharedModalOpen(true);
      };
      window.addEventListener(HARNESS_SHARED_MODAL_EVENT,onOpenModal);
      return()=>window.removeEventListener(HARNESS_SHARED_MODAL_EVENT,onOpenModal);
    },[]);

    const {harness,binding}=store.resolveForSession(sessionId);
    const isExternal=harness&&harness.id!=='naumi';
    const shared=snap.shared;

    const availableModels=useMemo(()=>getModelsForHarness(harness,shared),[harness,shared]);
    const activeModelId=binding?.modelOverride||harness?.defaultModel||(harness?.effectiveAuthMode==='native'?harness?.discoveredDefaultModel:shared?.sharedDefaultModel)||'';
    const availableEfforts=useMemo(()=>getEffortsForSelection(harness,activeModelId),[harness,activeModelId]);
    const activeEffort=binding?.reasoningEffort||'';
    const activePerm=binding?.permissionOverride||'follow-session';

    useEffect(()=>{
      setCustomModel(binding?.modelOverride||'');
    },[binding?.modelOverride,harness?.id]);

    useLayoutEffect(()=>{
      if(!open)return;
      const anchor=anchorRef.current;
      if(!anchor)return;
      const update=()=>{
        const r=anchor.getBoundingClientRect();
        const width=Math.min(372,Math.max(288,window.innerWidth-20));
        const left=Math.max(10,Math.min(window.innerWidth-width-10,r.left));
        const availAbove=Math.max(0,r.top-16);
        const availBelow=Math.max(0,window.innerHeight-r.bottom-16);
        if(availAbove>=320||availAbove>=availBelow){
          const bottom=Math.max(12,window.innerHeight-r.top+8);
          const maxHeight=Math.min(540,Math.max(220,availAbove));
          setPos({left,bottom,top:undefined,width,maxHeight});
        }else{
          const top=Math.max(12,r.bottom+8);
          const maxHeight=Math.min(540,Math.max(220,availBelow));
          setPos({left,top,bottom:undefined,width,maxHeight});
        }
      };
      update();
      window.addEventListener('resize',update);
      return()=>window.removeEventListener('resize',update);
    },[open]);

    useEffect(()=>{
      if(!open)return;
      const onDown=e=>{
        if(menuRef.current?.contains(e.target)||anchorRef.current?.contains(e.target))return;
        setOpen(false);
      };
      const onKey=e=>{if(e.key==='Escape')setOpen(false);};
      document.addEventListener('pointerdown',onDown,true);
      document.addEventListener('keydown',onKey);
      return()=>{
        document.removeEventListener('pointerdown',onDown,true);
        document.removeEventListener('keydown',onKey);
      };
    },[open]);

    const sortedHarnesses=useMemo(()=>{
      const list=snap.harnesses??[];
      return [...list].sort((a,b)=>{
        if(a.id==='naumi')return -1;
        if(b.id==='naumi')return 1;
        if(a.featured!==b.featured)return a.featured?-1:1;
        if(a.installed!==b.installed)return a.installed?-1:1;
        return 0;
      });
    },[snap.harnesses]);

    const handlePick=async item=>{
      if(!sessionId)return;
      if(!item.installed&&item.id!=='naumi'){
        const cmd=HARNESS_INSTALL_HINTS[item.id];
        setHint(`${item.name} 尚未在本机检测到${cmd?`（安装：${cmd}）`:''}，或在设置中指定路径。`);
        return;
      }
      setBusyId(item.id);setHint('');
      try{
        await store.selectSession(sessionId,item.id);
        if(item.id==='naumi')setOpen(false);
      }catch(err){
        setHint(harnessErrorLabel(err));
      }finally{
        setBusyId('');
      }
    };

    const handleSessionPatch=async(patch,noticeText='')=>{
      if(!sessionId||!harness)return;
      setBusyId('patch');setHint('');
      try{
        await store.selectSession(sessionId,harness.id,patch);
        if(noticeText)setHint(noticeText);
      }catch(err){
        setHint(harnessErrorLabel(err));
      }finally{
        setBusyId('');
      }
    };

    const handleSetDefault=async()=>{
      if(!harness)return;
      setBusyId('default');setHint('');
      try{
        await store.saveShared({defaultHarness:harness.id});
        setHint(`已将 ${harness.name} 设为新会话默认引擎`);
      }catch(err){
        setHint(harnessErrorLabel(err));
      }finally{
        setBusyId('');
      }
    };

    const pillSubLabel=isExternal
      ?[activeModelId?activeModelId.split('/').at(-1):'',activeEffort?EFFORT_LABELS[activeEffort]||activeEffort:''].filter(Boolean).join(' · ')
      :'';

    return h(React.Fragment,null,
      h('button',{
        ref:anchorRef,
        type:'button',
        className:'naumi-mh-pill'+(isExternal?' is-external':'')+(open?' is-open':''),
        'data-naumi-harness-pill':harness?.id||'naumi',
        title:`当前对话引擎：${harness?.name||'Naumi 原生'}${pillSubLabel?` (${pillSubLabel})`:''} — 点击切换 Agent、模型、思考档位或认证方式`,
        'aria-haspopup':'dialog',
        'aria-expanded':open,
        onClick:()=>{
          setHint('');
          setOpen(v=>!v);
          if(!snap.loaded)void store.load(sessionId||'').catch(()=>{});
        },
      },
        h('span',{className:'naumi-mh-pill-dot',style:{background:harness?.accent||'#4f46e5'}}),
        h('span',{className:'naumi-mh-pill-name'},harness?.shortName||'Naumi'),
        pillSubLabel&&h('span',{className:'naumi-mh-pill-model'},pillSubLabel),
        isExternal&&h('span',{className:'naumi-mh-pill-tag '+(harness.effectiveAuthMode==='native'?'is-byos':'is-shared')},authBadgeLabel(harness)),
        h(HIcon,{name:'chevron',size:12}),
      ),

      open&&pos&&createPortal(
        h('section',{
          ref:menuRef,
          className:'naumi-mh-popover',
          role:'dialog',
          'aria-label':'选择对话 Agent 引擎与模型',
          style:{
            left:pos.left+'px',
            ...(pos.bottom!==undefined?{bottom:pos.bottom+'px'}:{top:pos.top+'px'}),
            width:pos.width+'px',
            maxHeight:pos.maxHeight+'px',
          },
        },
          isExternal&&h('div',{className:'naumi-mh-pop-panel'},
            h('div',{className:'naumi-mh-pop-panel-head'},
              h('div',{className:'naumi-mh-pop-panel-title'},
                h('span',{className:'naumi-mh-dot',style:{background:harness.accent||'#4f46e5'}}),
                h('strong',null,harness.name),
                h('span',{className:'naumi-mh-badge is-proto'},RUNTIME_PROTOCOL_LABELS[harness.runtimeProtocol]||harness.protocol),
              ),
              h('div',{className:'naumi-mh-seg',role:'group','aria-label':'认证方式'},
                AUTH_MODE_OPTIONS.map(opt=>h('button',{
                  key:opt.value,
                  type:'button',
                  title:opt.hint,
                  className:(harness.authMode||'auto')===opt.value?'is-active':'',
                  disabled:busyId==='patch',
                  onClick:()=>void handleSessionPatch({authMode:opt.value},`已切换 ${harness.name} 为「${opt.label}」`),
                },opt.label)),
              ),
            ),

            h('div',{className:'naumi-mh-pop-auth-line'},
              h('span',null,harness.effectiveAuthMode==='native'
                ?`当前生效：本机 CLI 原生登录 · ${harness.nativeAuthSummary||'使用本机账号/配置'}`
                :`当前生效：Naumi 共享 Key/URL${shared?.effectiveReady?'（已就绪）':'（待配置）'}`),
              harness.effectiveAuthMode==='shared'&&h('button',{
                type:'button',
                className:'naumi-mh-link-btn',
                onClick:()=>{setOpen(false);setSharedModalOpen(true);},
              },'配置 Key'),
            ),

            h('div',{className:'naumi-mh-pop-controls'},
              h('label',{className:'naumi-mh-mini-field'},
                h('span',null,'模型'),
                availableModels.length>0
                  ?h('select',{
                    value:availableModels.some(m=>m.id===activeModelId)?activeModelId:'',
                    disabled:busyId==='patch',
                    onChange:e=>void handleSessionPatch({modelOverride:e.target.value}),
                  },
                    h('option',{value:''},`跟随引擎默认${harness.discoveredDefaultModel?` (${harness.discoveredDefaultModel})`:''}`),
                    availableModels.map(m=>h('option',{key:m.id,value:m.id},m.name&&m.name!==m.id?`${m.name} (${m.id})`:m.id)),
                  )
                  :h('div',{className:'naumi-mh-inline-row'},
                    h('input',{
                      type:'text',
                      placeholder:'输入模型 ID（留空跟随默认）',
                      value:customModel,
                      onChange:e=>setCustomModel(e.target.value),
                      onKeyDown:e=>{if(e.key==='Enter'){e.preventDefault();void handleSessionPatch({modelOverride:customModel.trim()},'已应用模型');}},
                    }),
                    h('button',{
                      type:'button',
                      className:'naumi-mh-mini-btn',
                      disabled:busyId==='patch',
                      onClick:()=>void handleSessionPatch({modelOverride:customModel.trim()},'已应用模型'),
                    },'应用'),
                  ),
              ),

              availableEfforts.length>0&&h('div',{className:'naumi-mh-mini-field'},
                h('span',null,'思考 / 推理强度'),
                h('div',{className:'naumi-mh-effort-row',role:'radiogroup','aria-label':'思考强度'},
                  ['',...availableEfforts].map(lvl=>h('button',{
                    key:lvl||'default',
                    type:'button',
                    role:'radio',
                    'aria-checked':activeEffort===lvl,
                    className:'naumi-mh-effort-chip'+(activeEffort===lvl?' is-active':''),
                    disabled:busyId==='patch',
                    onClick:()=>void handleSessionPatch({reasoningEffort:lvl}),
                  },EFFORT_LABELS[lvl]||lvl)),
                ),
              ),

              h('label',{className:'naumi-mh-mini-field'},
                h('span',null,'权限与审批策略'),
                h('select',{
                  value:activePerm,
                  disabled:busyId==='patch',
                  onChange:e=>void handleSessionPatch({permissionOverride:e.target.value}),
                },
                  PERMISSION_OPTIONS.map(o=>h('option',{key:o.value,value:o.value},o.label)),
                ),
              ),
            ),

            h('div',{className:'naumi-mh-pop-ext-actions'},
              h('button',{type:'button',className:'naumi-mh-link-btn',disabled:busyId==='default',onClick:handleSetDefault},'设为新会话默认'),
              h('button',{type:'button',className:'naumi-mh-link-btn',disabled:busyId==='patch',onClick:()=>void handleSessionPatch({resetRemoteSession:true},'已重置外部 CLI 常驻上下文')},'重置 CLI 上下文'),
            ),
          ),

          h('div',{className:'naumi-mh-pop-list',role:'listbox','aria-label':'可用引擎列表'},
            sortedHarnesses.map(item=>{
              const active=item.id===harness?.id;
              return h('button',{
                key:item.id,
                type:'button',
                role:'option',
                'aria-selected':active,
                disabled:busyId===item.id,
                className:'naumi-mh-pop-row'+(active?' is-active':'')+(!item.installed?' is-missing':''),
                onClick:()=>void handlePick(item),
              },
                h('span',{className:'naumi-mh-dot',style:{background:item.accent||'#64748b'}}),
                h('div',{className:'naumi-mh-pop-row-text'},
                  h('div',{className:'naumi-mh-pop-row-top'},
                    h('strong',null,item.name),
                    item.id!=='naumi'&&h('span',{className:'naumi-mh-badge '+(item.installed?'is-installed':'is-missing')},
                      item.installed?(item.version?`v${item.version}`:'已安装'):'未安装',
                    ),
                    item.id!=='naumi'&&item.installed&&h('span',{className:'naumi-mh-badge '+(item.nativeAuthReady?'is-byos':'is-auth')},
                      item.nativeAuthReady?'本机已登录':(shared?.effectiveReady?'共享 Key':'未登录'),
                    ),
                    item.id!=='naumi'&&item.supportsPersistentSession&&item.installed&&h('span',{className:'naumi-mh-badge is-proto'},
                      RUNTIME_PROTOCOL_LABELS[item.runtimeProtocol]||'常驻',
                    ),
                  ),
                  h('span',{className:'naumi-mh-pop-desc'},item.id!=='naumi'&&item.installed&&item.nativeAuthSummary?item.nativeAuthSummary:item.description),
                ),
                active&&h('span',{className:'naumi-mh-pop-check'},h(HIcon,{name:'check',size:14})),
              );
            }),
          ),

          hint&&h('div',{className:'naumi-mh-pop-hint',role:'status'},hint),

          h('footer',{className:'naumi-mh-pop-foot'},
            h('button',{
              type:'button',
              className:'naumi-mh-link-btn',
              disabled:snap.loading,
              onClick:()=>void store.probe(sessionId||'').catch(()=>{}),
            },h(HIcon,{name:'refresh',size:12}),snap.loading?'检测中…':'重新检测 CLI'),
            h('div',{className:'naumi-mh-pop-foot-right'},
              h('button',{
                type:'button',
                className:'naumi-mh-link-btn',
                onClick:()=>{setOpen(false);setSharedModalOpen(true);},
              },h(HIcon,{name:'key',size:12}),'共享 Key'),
              h('button',{
                type:'button',
                className:'naumi-mh-link-btn',
                onClick:()=>{setOpen(false);openHarnessSettingsTab();},
              },h(HIcon,{name:'settings',size:12}),'引擎设置'),
            ),
          ),
        ),
        document.body,
      ),

      h(QuickSharedModal,{open:sharedModalOpen,onClose:()=>setSharedModalOpen(false)}),
    );
  }

  // ── Shared Structured Tool List Renderer (used in Live Dock & Completed TurnTail) ─
  function ToolTimelineList({tools,openFile=null}){
    const [openIds,setOpenIds]=useState({});
    if(!Array.isArray(tools)||!tools.length)return null;
    return h('div',{className:'naumi-mh-tools'},
      tools.map(tool=>{
        const expanded=Boolean(openIds[tool.id]);
        const hasDetail=Boolean(tool.detail||(tool.files?.length));
        return h('div',{key:tool.id,className:'naumi-mh-tool-row is-'+tool.status},
          h('button',{
            type:'button',
            className:'naumi-mh-tool-head',
            disabled:!hasDetail,
            onClick:()=>hasDetail&&setOpenIds(prev=>({...prev,[tool.id]:!prev[tool.id]})),
          },
            h('span',{className:'naumi-mh-tool-icon'},h(HIcon,{name:toolKindIcon(tool.kind),size:12})),
            h('span',{className:'naumi-mh-tool-kind'},TOOL_KIND_LABELS[tool.kind]||tool.name),
            h('span',{className:'naumi-mh-tool-title'},tool.title||tool.summary||tool.name),
            tool.exitCode!==undefined&&tool.exitCode!==0&&h('span',{className:'naumi-mh-tool-exit'},`exit ${tool.exitCode}`),
            h('span',{className:'naumi-mh-tool-status is-'+tool.status},
              tool.status==='running'?'执行中…':(tool.status==='error'?'失败':'完成'),
            ),
            hasDetail&&h('span',{className:'naumi-mh-tool-chev'+(expanded?' is-open':'')},h(HIcon,{name:'chevron',size:12})),
          ),
          expanded&&hasDetail&&h('div',{className:'naumi-mh-tool-body'},
            tool.files?.length>0&&h('div',{className:'naumi-mh-tool-files'},
              tool.files.map(fp=>openFile
                ?h('button',{key:fp,type:'button',className:'naumi-mh-file-link',onClick:()=>openFile(fp)},h(HIcon,{name:'file',size:11}),fp)
                :h('span',{key:fp,className:'naumi-mh-file-tag'},fp)),
            ),
            tool.detail&&h('pre',{className:'naumi-mh-tool-pre'},tool.detail),
          ),
        );
      }),
    );
  }

  // ── Surface 3: Live Execution + Steer + Interactive Approval Dock ──────────
  function InteractiveApprovalCard({interaction,sessionId}){
    const [busy,setBusy]=useState(false);
    const [err,setErr]=useState('');
    const [inputVal,setInputVal]=useState(interaction.detail||'');
    const [answers,setAnswers]=useState({});

    const submit=async payload=>{
      if(busy)return;
      setBusy(true);setErr('');
      try{
        await store.replyInteraction({sessionId,requestId:interaction.requestId,...payload});
      }catch(e){
        setErr(harnessErrorLabel(e));
        setBusy(false);
      }
    };

    const isQuestion=interaction.kind==='question'&&interaction.questions?.length>0;
    const isSelect=interaction.kind==='select'&&interaction.options?.length>0;
    const isInput=interaction.kind==='input';

    return h('section',{className:'naumi-mh-approval',role:'region','aria-label':interaction.title},
      h('header',{className:'naumi-mh-approval-head'},
        h('span',{className:'naumi-mh-approval-icon'},h(HIcon,{name:'shield',size:14})),
        h('div',{className:'naumi-mh-approval-titles'},
          h('strong',null,interaction.title),
          interaction.summary&&h('span',null,interaction.summary),
        ),
        h('span',{className:'naumi-mh-badge is-auth'},interaction.harnessName),
      ),

      !isQuestion&&!isInput&&interaction.detail&&h('pre',{className:'naumi-mh-approval-pre'},interaction.detail),

      interaction.files?.length>0&&h('div',{className:'naumi-mh-tool-files'},
        interaction.files.map(f=>h('span',{key:f,className:'naumi-mh-file-tag'},f)),
      ),

      isQuestion&&h('div',{className:'naumi-mh-questions'},
        interaction.questions.map(q=>h('div',{key:q.id,className:'naumi-mh-question'},
          q.header&&h('span',{className:'naumi-mh-q-header'},q.header),
          h('p',null,q.question),
          q.options?.length>0&&h('div',{className:'naumi-mh-q-opts'},
            q.options.map(opt=>{
              const picked=answers[q.id]===opt.label;
              return h('button',{
                key:opt.label,
                type:'button',
                className:'naumi-mh-q-opt'+(picked?' is-active':''),
                onClick:()=>setAnswers(prev=>({...prev,[q.id]:opt.label})),
              },
                h('strong',null,opt.label),
                opt.description&&h('span',null,opt.description),
              );
            }),
          ),
          h('input',{
            type:'text',
            className:'naumi-mh-q-input',
            placeholder:'或直接输入自定义回答…',
            value:answers[q.id]||'',
            onChange:e=>setAnswers(prev=>({...prev,[q.id]:e.target.value})),
          }),
        )),
      ),

      isInput&&h('textarea',{
        className:'naumi-mh-approval-textarea',
        rows:2,
        placeholder:interaction.placeholder||'请输入回复内容…',
        value:inputVal,
        onChange:e=>setInputVal(e.target.value),
      }),

      err&&h('div',{className:'naumi-mh-alert is-error',role:'alert'},err),

      h('footer',{className:'naumi-mh-approval-actions'},
        isQuestion
          ?h(React.Fragment,null,
            h('button',{type:'button',className:'naumi-mh-btn',disabled:busy,onClick:()=>void submit({action:'cancel'})},'取消'),
            h('button',{type:'button',className:'naumi-mh-btn is-primary',disabled:busy,onClick:()=>void submit({action:'submit',answers})},busy?'提交中…':'提交回答'),
          )
          :isSelect
            ?h(React.Fragment,null,
              interaction.options.map(o=>h('button',{
                key:o.id,
                type:'button',
                className:'naumi-mh-btn',
                disabled:busy,
                onClick:()=>void submit({action:'submit',value:o.id}),
              },o.label)),
              h('button',{type:'button',className:'naumi-mh-btn',disabled:busy,onClick:()=>void submit({action:'cancel'})},'取消'),
            )
            :isInput
              ?h(React.Fragment,null,
                h('button',{type:'button',className:'naumi-mh-btn',disabled:busy,onClick:()=>void submit({action:'cancel'})},'取消'),
                h('button',{type:'button',className:'naumi-mh-btn is-primary',disabled:busy,onClick:()=>void submit({action:'submit',value:inputVal})},busy?'发送中…':'确认提交'),
              )
              :(interaction.options?.length
                ?interaction.options.map(o=>h('button',{
                  key:o.id,
                  type:'button',
                  className:'naumi-mh-btn'+(o.tone==='primary'?' is-primary':(o.tone==='danger'?' is-danger':'')),
                  disabled:busy,
                  onClick:()=>void submit({action:o.id}),
                },o.label))
                :h(React.Fragment,null,
                  h('button',{type:'button',className:'naumi-mh-btn is-primary',disabled:busy,onClick:()=>void submit({action:'allow'})},'允许一次'),
                  h('button',{type:'button',className:'naumi-mh-btn',disabled:busy,onClick:()=>void submit({action:'allow-session'})},'本会话总是允许'),
                  h('button',{type:'button',className:'naumi-mh-btn is-danger',disabled:busy,onClick:()=>void submit({action:'deny'})},'拒绝'),
                )),
      ),
    );
  }

  function HarnessLiveDock({sessionId}){
    const snap=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const [collapsed,setCollapsed]=useState(false);
    const [steerText,setSteerText]=useState('');
    const [steerBusy,setSteerBusy]=useState(false);
    const [steerHint,setSteerHint]=useState('');
    const [nowMs,setNowMs]=useState(()=>Date.now());

    useEffect(()=>{
      if(!sessionId)return;
      return store.retainEvents(sessionId);
    },[sessionId]);

    const {activeTurn,interactions}=store.resolveForSession(sessionId);

    useEffect(()=>{
      if(!activeTurn||activeTurn.status!=='running')return;
      const t=setInterval(()=>setNowMs(Date.now()),1000);
      return()=>clearInterval(t);
    },[activeTurn?.turnId,activeTurn?.status]);

    if(!activeTurn&&(!interactions||!interactions.length))return null;

    const handleSteer=async e=>{
      e.preventDefault();
      const msg=steerText.trim();
      if(!msg||steerBusy||!sessionId)return;
      setSteerBusy(true);setSteerHint('');
      try{
        await store.steer(sessionId,msg);
        setSteerText('');
        setSteerHint('已发送实时引导');
        setTimeout(()=>setSteerHint(''),2500);
      }catch(err){
        setSteerHint(harnessErrorLabel(err));
      }finally{
        setSteerBusy(false);
      }
    };

    const elapsed=activeTurn?formatDurationMs(Math.max(0,nowMs-(activeTurn.startedAt||nowMs))):'';

    return h('div',{className:'naumi-mh-dock','data-naumi-harness-dock':'1'},
      (interactions??[]).map(item=>h(InteractiveApprovalCard,{key:item.requestId,interaction:item,sessionId})),

      activeTurn&&h('section',{className:'naumi-mh-live-card',role:'status','aria-live':'polite'},
        h('header',{className:'naumi-mh-live-head'},
          h('div',{className:'naumi-mh-live-meta'},
            h('span',{className:'naumi-mh-pulse-dot',style:{background:activeTurn.accent||'#4f46e5'}}),
            h('strong',null,`${activeTurn.harnessName} 正在执行`),
            activeTurn.model&&h('span',{className:'naumi-mh-badge is-proto'},activeTurn.model),
            activeTurn.effort&&h('span',{className:'naumi-mh-badge is-auth'},EFFORT_LABELS[activeTurn.effort]||activeTurn.effort),
            h('span',{className:'naumi-mh-live-time'},elapsed),
          ),
          h('div',{className:'naumi-mh-live-right'},
            activeTurn.tools?.length>0&&h('span',{className:'naumi-mh-live-count'},`${activeTurn.tools.length} 步工具`),
            h('button',{
              type:'button',
              className:'naumi-mh-mini-btn',
              onClick:()=>setCollapsed(v=>!v),
            },collapsed?'展开':'收起'),
          ),
        ),

        !collapsed&&activeTurn.tools?.length>0&&h(ToolTimelineList,{tools:activeTurn.tools}),

        !collapsed&&activeTurn.supportsSteer&&h('form',{className:'naumi-mh-steer-row',onSubmit:handleSteer},
          h('input',{
            type:'text',
            placeholder:`向运行中的 ${activeTurn.harnessName} 实时插话纠偏（Steer）…`,
            value:steerText,
            disabled:steerBusy,
            onChange:e=>setSteerText(e.target.value),
          }),
          h('button',{type:'submit',className:'naumi-mh-mini-btn',disabled:steerBusy||!steerText.trim()},h(HIcon,{name:'send',size:11}),'引导'),
          steerHint&&h('span',{className:'naumi-mh-steer-hint'},steerHint),
        ),
      ),
    );
  }

  // ── Surface 4: Completed Turn Execution Card (`conversation.chat.turnTail`) ─
  function HarnessTurnTail({sessionId,turn,seq,openFile}){
    const snap=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const [expanded,setExpanded]=useState(false);
    const syncedTurnRef=useRef('');

    useEffect(()=>{
      if(!sessionId)return;
      return store.retainEvents(sessionId);
    },[sessionId]);

    const {harness,recentTurns}=store.resolveForSession(sessionId);
    const matched=useMemo(()=>{
      if(!recentTurns?.length||!turn)return null;
      const turnNum=Number(turn.turn??0);
      if(turnNum>0){
        const byNum=recentTurns.find(t=>t.userTurnNumber===turnNum);
        if(byNum)return byNum;
      }
      const startMs=Number(turn.start?.time??0);
      const endMs=Number(turn.end?.time??0);
      if(startMs>0){
        const hi=endMs>0?endMs+6000:Date.now()+6000;
        const byTime=recentTurns.find(t=>t.startedAt>=startMs-6000&&t.startedAt<=hi);
        if(byTime)return byTime;
      }
      if(typeof seq==='number'&&seq>0){
        const bySeq=recentTurns.find(t=>t.sessionSeqAtEnd>0&&Math.abs(t.sessionSeqAtEnd-seq)<=4);
        if(bySeq)return bySeq;
      }
      return null;
    },[recentTurns,turn?.turn,turn?.start?.time,turn?.end?.time,seq]);

    useEffect(()=>{
      if(!sessionId||matched||snap.loading)return;
      const turnKey=`${sessionId}:${turn?.turn??seq??''}:${turn?.status??''}`;
      if(syncedTurnRef.current===turnKey)return;
      if(harness?.id&&harness.id!=='naumi'){
        syncedTurnRef.current=turnKey;
        void store.load(sessionId).catch(()=>{});
      }
    },[sessionId,matched,harness?.id,turn?.turn,turn?.status,seq,snap.loading]);

    if(!matched)return null;

    const toolCount=matched.tools?.length??0;
    const fileCount=matched.files?.length??0;
    const tokens=matched.usage?(matched.usage.inputTokens||0)+(matched.usage.outputTokens||0):0;

    return h('div',{className:'naumi-mh-tail','data-naumi-harness-tail':matched.harnessId},
      h('div',{className:'naumi-mh-tail-bar'},
        h('span',{className:'naumi-mh-dot',style:{background:matched.accent||'#4f46e5'}}),
        h('strong',null,matched.harnessName),
        matched.model&&h('span',{className:'naumi-mh-tail-meta'},matched.model),
        matched.effort&&h('span',{className:'naumi-mh-tail-meta'},EFFORT_LABELS[matched.effort]||matched.effort),
        h('span',{className:'naumi-mh-badge '+(matched.authMode==='native'?'is-byos':'is-auth')},matched.authMode==='native'?'CLI 原生':'共享 Key'),
        matched.durationMs>0&&h('span',{className:'naumi-mh-tail-meta'},formatDurationMs(matched.durationMs)),
        tokens>0&&h('span',{className:'naumi-mh-tail-meta'},`${tokens.toLocaleString()} tok`),
        (toolCount>0||fileCount>0)&&h('button',{
          type:'button',
          className:'naumi-mh-tail-toggle',
          'aria-expanded':expanded,
          onClick:()=>setExpanded(v=>!v),
        },
          `${toolCount} 次工具调用${fileCount?` · ${fileCount} 文件`:''}`,
          h('span',{className:'naumi-mh-tool-chev'+(expanded?' is-open':'')},h(HIcon,{name:'chevron',size:12})),
        ),
      ),
      expanded&&h('div',{className:'naumi-mh-tail-body'},
        h(ToolTimelineList,{tools:matched.tools,openFile}),
      ),
    );
  }

  // ── Surface 5: Full Settings Section (`settings.section`, id: 'harnesses') ──
  function HarnessesSettingsSection(){
    const snap=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const [expandedId,setExpandedId]=useState('');
    const [drafts,setDrafts]=useState({});
    const [acpSlug,setAcpSlug]=useState('');
    const [acpName,setAcpName]=useState('');
    const [acpCmd,setAcpCmd]=useState('');
    const [acpArgs,setAcpArgs]=useState('acp');
    const [acpModel,setAcpModel]=useState('');
    const [rowNotice,setRowNotice]=useState({});
    const [acpBusy,setAcpBusy]=useState(false);
    const [acpError,setAcpError]=useState('');

    useEffect(()=>{
      void store.load('').catch(()=>{});
    },[]);

    const externalHarnesses=useMemo(()=>(snap.harnesses??[]).filter(item=>item.id!=='naumi'),[snap.harnesses]);
    const installedCount=externalHarnesses.filter(item=>item.installed).length;
    const nativeLoggedCount=externalHarnesses.filter(item=>item.installed&&item.nativeAuthReady).length;

    const getDraft=item=>drafts[item.id]??{
      binaryPath:item.binaryPath||'',
      defaultModel:item.defaultModel||'',
      extraArgs:(item.extraArgs??[]).join(' '),
    };

    const setField=(id,field,val)=>{
      setDrafts(prev=>({...prev,[id]:{...(prev[id]??{}),[field]:val}}));
    };

    const toggleAuth=async(item,nextAuth)=>{
      try{
        await store.saveHarness({harnessId:item.id,authMode:nextAuth});
        const opt=AUTH_MODE_OPTIONS.find(o=>o.value===nextAuth);
        setRowNotice(prev=>({...prev,[item.id]:`已切至「${opt?.label||nextAuth}」`}));
      }catch(err){
        setRowNotice(prev=>({...prev,[item.id]:harnessErrorLabel(err)}));
      }
    };

    const saveAdvanced=async item=>{
      const d=getDraft(item);
      try{
        await store.saveHarness({
          harnessId:item.id,
          binaryPath:d.binaryPath.trim(),
          defaultModel:d.defaultModel.trim(),
          extraArgs:d.extraArgs.trim()?d.extraArgs.trim().split(/\s+/):[],
        });
        setRowNotice(prev=>({...prev,[item.id]:'已保存引擎配置'}));
      }catch(err){
        setRowNotice(prev=>({...prev,[item.id]:harnessErrorLabel(err)}));
      }
    };

    const testOne=async item=>{
      setRowNotice(prev=>({...prev,[item.id]:'检测中…'}));
      try{
        const res=await harnessApi.test(item.id);
        const cliOk=res.probe?.installed;
        const msg=cliOk
          ?`CLI 就绪${res.probe.version?` (v${res.probe.version})`:''} · ${res.probe.nativeAuthSummary||'未登录'} · 发现 ${res.probe.models?.length||0} 个模型 · 共享桥接${res.credentialReady?'已就绪':'未配置'}`
          :'未检测到 CLI 可执行文件，请安装或在高级设置中填写完整路径';
        setRowNotice(prev=>({...prev,[item.id]:msg}));
      }catch(err){
        setRowNotice(prev=>({...prev,[item.id]:harnessErrorLabel(err)}));
      }
    };

    const addCustomAcp=async e=>{
      e.preventDefault();
      if(acpBusy||!acpSlug.trim()||!acpName.trim()||!acpCmd.trim())return;
      setAcpBusy(true);setAcpError('');
      try{
        await store.customAcp({
          action:'add',
          slug:acpSlug.trim(),
          name:acpName.trim(),
          command:acpCmd.trim(),
          args:acpArgs.trim()?acpArgs.trim().split(/\s+/):[],
          defaultModel:acpModel.trim(),
        });
        setAcpSlug('');setAcpName('');setAcpCmd('');setAcpArgs('acp');setAcpModel('');
      }catch(err){
        setAcpError(harnessErrorLabel(err));
      }finally{
        setAcpBusy(false);
      }
    };

    const removeCustomAcp=async id=>{
      try{await store.customAcp({action:'remove',id});}catch(err){setAcpError(harnessErrorLabel(err));}
    };

    return h('section',{className:'naumi-mh-settings','aria-label':'多引擎 Harness 设置'},
      h('header',{className:'naumi-mh-settings-head'},
        h('div',null,
          h('h2',null,'多引擎 Harness'),
          h('p',null,'接入 Codex CLI (App-Server)、Claude Code (双向流)、Pi / OMP (RPC 常驻) 与 ACP 代理；默认「智能自动」优先复用本机已登录订阅（BYOS），未登录时自动回退共享 Key。'),
        ),
        h('button',{
          type:'button',
          className:'naumi-mh-btn',
          disabled:snap.loading,
          onClick:()=>void store.probe('').catch(()=>{}),
        },h(HIcon,{name:'refresh',size:13}),snap.loading?'检测中…':'重新检测 CLI'),
      ),

      h('article',{className:'naumi-mh-card'},
        h('div',{className:'naumi-mh-card-head'},
          h('h3',null,h(HIcon,{name:'cpu',size:15}),`Agent 引擎列表（已安装 ${installedCount}/${externalHarnesses.length} · 本机已登录 ${nativeLoggedCount}）`),
        ),
        h('div',{className:'naumi-mh-roster'},
          externalHarnesses.map(item=>{
            const expanded=expandedId===item.id;
            const d=getDraft(item);
            return h('div',{key:item.id,className:'naumi-mh-roster-item'+(item.installed?'':' is-missing')},
              h('div',{className:'naumi-mh-roster-main'},
                h('span',{className:'naumi-mh-dot',style:{background:item.accent||'#64748b'}}),
                h('div',{className:'naumi-mh-roster-info'},
                  h('div',{className:'naumi-mh-roster-title'},
                    h('strong',null,item.name),
                    h('span',{className:'naumi-mh-badge '+(item.installed?'is-installed':'is-missing')},
                      item.installed?(item.version?`v${item.version}`:'已安装'):'未安装',
                    ),
                    item.installed&&h('span',{className:'naumi-mh-badge '+(item.nativeAuthReady?'is-byos':'is-missing')},
                      item.nativeAuthReady?'本机已登录':'本机未登录',
                    ),
                    h('span',{className:'naumi-mh-badge is-proto'},RUNTIME_PROTOCOL_LABELS[item.runtimeProtocol]||item.protocol),
                    item.models?.length>0&&h('span',{className:'naumi-mh-badge is-auth'},`${item.models.length} 模型`),
                  ),
                  h('p',null,item.installed?(item.nativeAuthSummary||item.resolvedPath):item.description),
                ),
                h('div',{className:'naumi-mh-roster-controls'},
                  item.supportsNativeAuth&&h('div',{className:'naumi-mh-seg',role:'group','aria-label':`${item.name} 认证策略`},
                    AUTH_MODE_OPTIONS.map(opt=>h('button',{
                      key:opt.value,
                      type:'button',
                      title:opt.hint,
                      className:(item.authMode||'auto')===opt.value?'is-active':'',
                      onClick:()=>void toggleAuth(item,opt.value),
                    },opt.label)),
                  ),
                  h('button',{type:'button',className:'naumi-mh-mini-btn',onClick:()=>void testOne(item)},'测试'),
                  h('button',{type:'button',className:'naumi-mh-mini-btn',onClick:()=>setExpandedId(expanded?'':item.id)},expanded?'收起':'配置'),
                  item.custom&&h('button',{type:'button',className:'naumi-mh-icon-btn','aria-label':'删除',onClick:()=>void removeCustomAcp(item.id)},h(HIcon,{name:'trash',size:13})),
                ),
              ),
              rowNotice[item.id]&&h('div',{className:'naumi-mh-row-notice',role:'status'},rowNotice[item.id]),
              expanded&&h('div',{className:'naumi-mh-roster-extra'},
                h('label',{className:'naumi-mh-field'},
                  h('span',null,'自定义可执行路径（留空自动查找 PATH）'),
                  h('input',{
                    type:'text',
                    placeholder:item.resolvedPath||item.commands?.[0]||'',
                    value:d.binaryPath,
                    onChange:e=>setField(item.id,'binaryPath',e.target.value),
                  }),
                ),
                h('label',{className:'naumi-mh-field'},
                  h('span',null,'此引擎默认模型覆盖（留空跟随引擎或全局默认）'),
                  h('input',{
                    type:'text',
                    placeholder:item.discoveredDefaultModel||snap.shared?.sharedDefaultModel||'留空跟随默认',
                    value:d.defaultModel,
                    onChange:e=>setField(item.id,'defaultModel',e.target.value),
                  }),
                ),
                h('label',{className:'naumi-mh-field is-full'},
                  h('span',null,'附加命令行参数（空格分隔，可选）'),
                  h('input',{
                    type:'text',
                    placeholder:'例如 --verbose',
                    value:d.extraArgs,
                    onChange:e=>setField(item.id,'extraArgs',e.target.value),
                  }),
                ),
                h('div',{className:'naumi-mh-actions'},
                  h('button',{type:'button',className:'naumi-mh-btn is-primary',onClick:()=>void saveAdvanced(item)},'保存此引擎设置'),
                ),
              ),
            );
          }),
        ),
      ),

      h('article',{className:'naumi-mh-card'},
        h('div',{className:'naumi-mh-card-head'},
          h('h3',null,h(HIcon,{name:'key',size:15}),'全局共享 API Key & URL（未登录引擎自动回退）'),
          h('span',{className:'naumi-mh-badge '+(snap.shared?.effectiveReady?'is-installed':'is-missing')},
            snap.shared?.effectiveReady?'全局共享已就绪':'待配置',
          ),
        ),
        h(SharedCredentialForm,{compact:false}),
      ),

      h('article',{className:'naumi-mh-card'},
        h('div',{className:'naumi-mh-card-head'},
          h('h3',null,h(HIcon,{name:'plus',size:15}),'添加自定义 ACP Agent'),
        ),
        h('form',{className:'naumi-mh-grid',onSubmit:addCustomAcp},
          h('label',{className:'naumi-mh-field'},
            h('span',null,'唯一标识（如 kimi / droid / devin）'),
            h('input',{type:'text',required:true,placeholder:'kimi',value:acpSlug,onChange:e=>setAcpSlug(e.target.value)}),
          ),
          h('label',{className:'naumi-mh-field'},
            h('span',null,'显示名称'),
            h('input',{type:'text',required:true,placeholder:'Kimi CLI',value:acpName,onChange:e=>setAcpName(e.target.value)}),
          ),
          h('label',{className:'naumi-mh-field'},
            h('span',null,'CLI 命令或路径'),
            h('input',{type:'text',required:true,placeholder:'kimi',value:acpCmd,onChange:e=>setAcpCmd(e.target.value)}),
          ),
          h('label',{className:'naumi-mh-field'},
            h('span',null,'ACP 启动参数'),
            h('input',{type:'text',placeholder:'acp',value:acpArgs,onChange:e=>setAcpArgs(e.target.value)}),
          ),
          h('label',{className:'naumi-mh-field is-full'},
            h('span',null,'默认模型（可选）'),
            h('input',{type:'text',placeholder:'留空跟随全局共享模型',value:acpModel,onChange:e=>setAcpModel(e.target.value)}),
          ),
          acpError&&h('div',{className:'naumi-mh-alert is-error is-full',role:'alert'},acpError),
          h('div',{className:'naumi-mh-actions is-full'},
            h('button',{type:'submit',className:'naumi-mh-btn is-primary',disabled:acpBusy},acpBusy?'添加中…':'添加 ACP 引擎'),
          ),
        ),
      ),
    );
  }

  // 1. Register Hero New-Thread Engine Bar (`conversation.hero.options`)
  add(ctx.slots.inject('conversation.hero.options',()=>ctx.slots.register({
    name:'conversation.hero.options',
    id:'naumi-harness-hero',
    order:5,
  },({sessionId})=>h(HeroHarnessBar,{sessionId}))));

  // 2. Register inline composer Harness switcher (`conversation.input.left`)
  add(ctx.slots.inject('conversation.input.left',()=>ctx.slots.register({
    name:'conversation.input.left',
    id:'naumi-harness-switcher',
    order:10,
  },({sessionId})=>h(ComposerHarnessPill,{sessionId}))));

  // 3. Register Live Tool Cards + Steer + Interactive Approval Dock (`conversation.input.dock`)
  add(ctx.slots.inject('conversation.input.dock',()=>ctx.slots.register({
    name:'conversation.input.dock',
    id:'naumi-harness-live',
    order:5,
  },({sessionId})=>h(HarnessLiveDock,{sessionId}))));

  // 4. Register Completed Turn Execution Card (`conversation.chat.turnTail`)
  add(ctx.slots.inject('conversation.chat.turnTail',()=>ctx.slots.register({
    name:'conversation.chat.turnTail',
    id:'naumi-harness-tail',
    order:10,
    inject:sessionId=>({sessionId}),
  },({sessionId,turn,seq,openFile})=>h(HarnessTurnTail,{sessionId,turn,seq,openFile}))));

  // 5. Register Settings section 「多引擎 Harness」
  add(ctx.slots.inject('settings.section',()=>ctx.slots.register({
    name:'settings.section',
    id:'harnesses',
    order:11,
    label:()=>'多引擎 Harness',
  },HarnessesSettingsSection)));

  // 6. Register Ctrl+K Command Palette actions
  add(registerPaletteAction({
    id:'harness-shared-config',
    title:'配置多引擎 Harness 全局共享 Key & URL',
    subtitle:'一次设置 API Key 与 URL，未登录的外部 CLI 引擎自动回退共享',
    keywords:['harness','key','url','claude','codex','pi','omp','opencode','gemini','acp','引擎','共享'],
    icon:'link',
    order:26,
    run:()=>{
      const detail={handled:false};
      window.dispatchEvent(new CustomEvent(HARNESS_SHARED_MODAL_EVENT,{detail}));
      if(!detail.handled)openHarnessSettingsTab();
    },
  }));

  for(const [id,label,kw] of [
    ['naumi','切换当前对话至 Naumi 原生引擎',['naumi','native','原生','harness']],
    ['claude','切换当前对话至 Claude Code CLI',['claude','claudecode','anthropic','harness']],
    ['codex','切换当前对话至 Codex CLI',['codex','openai','harness']],
    ['pi','切换当前对话至 Pi Coding Agent',['pi','harness']],
    ['omp','切换当前对话至 OMP (Oh My Pi)',['omp','oh-my-pi','pi','harness']],
    ['opencode','切换当前对话至 OpenCode CLI',['opencode','harness']],
    ['gemini','切换当前对话至 Gemini CLI',['gemini','google','harness']],
  ]){
    add(registerPaletteAction({
      id:`harness-switch-${id}`,
      title:label,
      subtitle:'智能优先复用本机 CLI 登录态，未登录时自动回退共享 Key',
      keywords:kw,
      icon:'spark',
      order:60,
      when:({sessionId})=>Boolean(sessionId),
      run:({sessionId})=>{if(sessionId)void store.selectSession(sessionId,id).catch(()=>{});},
    }));
  }

  return ()=>{for(const d of disposers)try{d();}catch{}};
}

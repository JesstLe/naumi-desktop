import {registerPaletteAction} from './command-palette-model.js';
import {
  HARNESS_SHARED_MODAL_EVENT,
  PROTOCOL_OPTIONS,
  PERMISSION_OPTIONS,
  HARNESS_INSTALL_HINTS,
  harnessApi,
  harnessStore,
  harnessErrorLabel,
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

/**
 * Install Naumi Multi-Harness UI (inspired by T3 Code + One-Time Shared Key & URL):
 * 1. Inline Harness Switcher Pill in native `conversation.input.left` (works in Main Chat, Side Chat, Bots, Worktrees)
 * 2. Quick Shared Key & URL setup modal triggered straight from the switcher or Ctrl+K
 * 3. Dedicated Settings section `多引擎 Harness` for shared credential policy, per-harness auth/binary overrides, and Custom ACP agents
 * 4. Command Palette (`Ctrl+K`) quick switch actions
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

  // Reusable Shared Key & URL Form (used in BOTH Settings section and Quick Setup Modal!)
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
        setNotice('已保存，所有开启「全局共享」的 Harness 引擎将立即共用此 Key 与 URL。');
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
          setNotice(`协议桥接就绪（127.0.0.1:${res.bridgePort}），上游 /models 返回 ${res.upstreamStatus||'未响应'}（部分兼容接口不支持 /models，不影响对话）。`);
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
          h('span',null,'免填 Key/URL，所有引擎自动共享当前已登录中台或模型连接'),
        ),
        h('button',{
          type:'button',
          className:'naumi-mh-tab'+(source==='shared-custom'?' is-active':''),
          role:'radio',
          'aria-checked':source==='shared-custom',
          onClick:()=>setSource('shared-custom'),
        },
          h('strong',null,'自定义全局共享 Key & URL'),
          h('span',null,'只需填一次，Claude / Codex / Pi / OMP / OpenCode / Gemini 全自动共享'),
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
          h('span',null,'全局共享默认模型（可选，留空跟随各引擎或当前模型）'),
          h('div',{className:'naumi-mh-inline-row'},
            h('input',{
              type:'text',
              list:'naumi-mh-discovered-models',
              placeholder:'例如 claude-sonnet-4-5 / gpt-5 / deepseek-chat',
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

  // Quick Modal for configuring Shared Key & URL straight from any chat composer without leaving the thread
  function QuickSharedModal({open,onClose}){
    const dialogRef=useRef(null);
    useEffect(()=>{
      if(!open)return;
      const onKey=e=>{if(e.key==='Escape')onClose();};
      document.addEventListener('keydown',onKey);
      return()=>document.removeEventListener('keydown',onKey);
    },[open,onClose]);
    if(!open)return null;
    return createPortal(
      h('div',{className:'naumi-mh-modal-mask',onClick:e=>{if(e.target===e.currentTarget)onClose();}},
        h('section',{ref:dialogRef,className:'naumi-mh-modal',role:'dialog','aria-modal':true,'aria-label':'多引擎全局共享 Key 与 URL'},
          h('header',{className:'naumi-mh-modal-head'},
            h('div',null,
              h('h3',null,'全局共享 API Key & URL'),
              h('p',null,'设置一次后，切换到 Claude Code / Codex / Pi / OMP / OpenCode / Gemini / ACP 全部自动共享'),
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

  // Composer Inline Harness Switcher Pill (mounted inside `conversation.input.left` — works in Main Chat & Side Chat!)
  function ComposerHarnessPill({sessionId}){
    const snap=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
    const [open,setOpen]=useState(false);
    const [sharedModalOpen,setSharedModalOpen]=useState(false);
    const [busyId,setBusyId]=useState('');
    const [modelDraft,setModelDraft]=useState('');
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

    useEffect(()=>{
      setModelDraft(binding?.modelOverride||'');
    },[binding?.modelOverride,harness?.id]);

    useLayoutEffect(()=>{
      if(!open)return;
      const anchor=anchorRef.current;
      if(!anchor)return;
      const update=()=>{
        const r=anchor.getBoundingClientRect();
        const width=Math.min(332,Math.max(260,window.innerWidth-20));
        const left=Math.max(10,Math.min(window.innerWidth-width-10,r.left));
        const bottom=Math.max(10,window.innerHeight-r.top+8);
        setPos({left,bottom,width});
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
        setOpen(false);
      }catch(err){
        setHint(harnessErrorLabel(err));
      }finally{
        setBusyId('');
      }
    };

    const handleSaveModelOverride=async()=>{
      if(!sessionId||!harness)return;
      setBusyId('model');setHint('');
      try{
        await store.selectSession(sessionId,harness.id,{modelOverride:modelDraft.trim()});
        setHint('已更新当前会话模型覆盖');
      }catch(err){
        setHint(harnessErrorLabel(err));
      }finally{
        setBusyId('');
      }
    };

    const handleResetRemote=async()=>{
      if(!sessionId||!harness)return;
      setBusyId('reset');setHint('');
      try{
        await store.selectSession(sessionId,harness.id,{resetRemoteSession:true});
        setHint('已重置外部 CLI 续接会话，下一轮将开启全新上下文');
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

    const isExternal=harness&&harness.id!=='naumi';
    const shared=snap.shared;
    const sharedReady=Boolean(shared?.effectiveReady);

    return h(React.Fragment,null,
      h('button',{
        ref:anchorRef,
        type:'button',
        className:'naumi-mh-pill'+(isExternal?' is-external':'')+(open?' is-open':''),
        title:`当前对话引擎：${harness?.name||'Naumi 原生'}（点击切换 Harness 或配置共享 Key & URL）`,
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
        isExternal&&h('span',{className:'naumi-mh-pill-tag'},harness.authMode==='native'?'原生':'共享'),
        h(HIcon,{name:'chevron',size:12}),
      ),

      open&&pos&&createPortal(
        h('section',{
          ref:menuRef,
          className:'naumi-mh-popover',
          role:'dialog',
          'aria-label':'选择对话引擎 Harness',
          style:{left:pos.left+'px',bottom:pos.bottom+'px',width:pos.width+'px'},
        },
          h('div',{className:'naumi-mh-pop-shared','data-ready':sharedReady?'1':'0'},
            h('div',{className:'naumi-mh-pop-shared-info'},
              h('span',{className:'naumi-mh-dot',style:{background:sharedReady?'#16a34a':'#d97706'}}),
              h('div',null,
                h('strong',null,sharedReady
                  ?(shared?.effectiveSource==='shared-custom'?'全局共享 Key & URL 已生效':'已自动共享 Naumi 当前凭据')
                  :'尚未配置全局共享 Key & URL'),
                h('span',null,sharedReady
                  ?(shared?.effectiveSource==='shared-custom'
                    ?`${shared.sharedBaseURL} · ${shared.customKeyMask}`
                    :'切换任意 CLI 自动复用，无需重复配置')
                  :'配置一次即可全引擎通用'),
              ),
            ),
            h('button',{
              type:'button',
              className:'naumi-mh-mini-btn',
              onClick:()=>{setOpen(false);setSharedModalOpen(true);},
            },h(HIcon,{name:'key',size:12}),'配置'),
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
                    item.id!=='naumi'&&item.installed&&h('span',{className:'naumi-mh-badge is-auth'},
                      item.authMode==='native'?'CLI 登录':'共享 Key',
                    ),
                  ),
                  h('span',{className:'naumi-mh-pop-desc'},item.description),
                ),
                active&&h('span',{className:'naumi-mh-pop-check'},h(HIcon,{name:'check',size:14})),
              );
            }),
          ),

          isExternal&&h('div',{className:'naumi-mh-pop-ext'},
            h('div',{className:'naumi-mh-inline-row'},
              h('input',{
                type:'text',
                placeholder:`本会话模型覆盖（默认：${harness.defaultModel||shared?.sharedDefaultModel||'自动'}）`,
                value:modelDraft,
                onChange:e=>setModelDraft(e.target.value),
                onKeyDown:e=>{if(e.key==='Enter'){e.preventDefault();void handleSaveModelOverride();}},
              }),
              h('button',{type:'button',className:'naumi-mh-mini-btn',disabled:busyId==='model',onClick:handleSaveModelOverride},'应用'),
            ),
            h('div',{className:'naumi-mh-pop-ext-actions'},
              h('button',{type:'button',className:'naumi-mh-link-btn',disabled:busyId==='default',onClick:handleSetDefault},'设为新会话默认'),
              binding?.remoteSessionId&&h('button',{type:'button',className:'naumi-mh-link-btn',disabled:busyId==='reset',onClick:handleResetRemote},'重置 CLI 上下文'),
            ),
          ),

          hint&&h('div',{className:'naumi-mh-pop-hint',role:'status'},hint),

          h('footer',{className:'naumi-mh-pop-foot'},
            h('button',{
              type:'button',
              className:'naumi-mh-link-btn',
              disabled:snap.loading,
              onClick:()=>void store.probe(sessionId||'').catch(()=>{}),
            },h(HIcon,{name:'refresh',size:12}),snap.loading?'检测中…':'重新检测 CLI'),
            h('button',{
              type:'button',
              className:'naumi-mh-link-btn',
              onClick:()=>{setOpen(false);openHarnessSettingsTab();},
            },h(HIcon,{name:'settings',size:12}),'引擎与 ACP 设置'),
          ),
        ),
        document.body,
      ),

      h(QuickSharedModal,{open:sharedModalOpen,onClose:()=>setSharedModalOpen(false)}),
    );
  }

  // Full Settings Section: 「多引擎 Harness」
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
        setRowNotice(prev=>({...prev,[item.id]:nextAuth==='shared'?'已切至全局共享 Key & URL':'已切至 CLI 原生登录'}));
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
          ?`CLI 就绪${res.probe.version?` (v${res.probe.version})`:''} · 共享桥接${res.credentialReady?'已就绪':'未配置 Key/URL'}`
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
          h('p',null,'参考 T3 Code 多引擎架构，支持 Claude Code、Codex、Pi、OMP、OpenCode、Cursor、Gemini 及任意 ACP 代理；一次配置共享 Key & URL，全引擎通用。'),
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
          h('h3',null,h(HIcon,{name:'key',size:15}),'全局共享 API Key & URL'),
          h('span',{className:'naumi-mh-badge '+(snap.shared?.effectiveReady?'is-installed':'is-missing')},
            snap.shared?.effectiveReady?'全局共享已就绪':'待配置',
          ),
        ),
        h(SharedCredentialForm,{compact:false}),
      ),

      h('article',{className:'naumi-mh-card'},
        h('div',{className:'naumi-mh-card-head'},
          h('h3',null,h(HIcon,{name:'cpu',size:15}),`兼容引擎列表（已检测 ${installedCount}/${externalHarnesses.length}）`),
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
                    h('span',{className:'naumi-mh-badge is-proto'},item.protocol),
                  ),
                  h('p',null,item.resolvedPath||item.description),
                ),
                h('div',{className:'naumi-mh-roster-controls'},
                  item.supportsNativeAuth&&h('div',{className:'naumi-mh-seg',role:'group','aria-label':`${item.name} 认证策略`},
                    h('button',{
                      type:'button',
                      className:item.authMode==='shared'?'is-active':'',
                      onClick:()=>void toggleAuth(item,'shared'),
                    },'共享 Key'),
                    h('button',{
                      type:'button',
                      className:item.authMode==='native'?'is-active':'',
                      onClick:()=>void toggleAuth(item,'native'),
                    },'CLI 登录'),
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
                    placeholder:item.commands?.[0]||'',
                    value:d.binaryPath,
                    onChange:e=>setField(item.id,'binaryPath',e.target.value),
                  }),
                ),
                h('label',{className:'naumi-mh-field'},
                  h('span',null,'此引擎默认模型覆盖（留空使用全局共享模型）'),
                  h('input',{
                    type:'text',
                    placeholder:snap.shared?.sharedDefaultModel||'留空跟随全局',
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

  // 1. Register inline composer Harness switcher in `conversation.input.left`
  add(ctx.slots.inject('conversation.input.left',()=>ctx.slots.register({
    name:'conversation.input.left',
    id:'naumi-harness-switcher',
    order:10,
  },({sessionId})=>h(ComposerHarnessPill,{sessionId}))));

  // 2. Register Settings section 「多引擎 Harness」
  add(ctx.slots.inject('settings.section',()=>ctx.slots.register({
    name:'settings.section',
    id:'harnesses',
    order:11,
    label:()=>'多引擎 Harness',
  },HarnessesSettingsSection)));

  // 3. Register Ctrl+K Command Palette actions
  add(registerPaletteAction({
    id:'harness-shared-config',
    title:'配置多引擎 Harness 全局共享 Key & URL',
    subtitle:'一次设置 API Key 与 URL，Claude Code / Codex / Pi / OMP / OpenCode / Gemini 全自动共享',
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
      subtitle:'自动共享全局 Key & URL，并保留同一会话上下文衔接',
      keywords:kw,
      icon:'spark',
      order:60,
      when:({sessionId})=>Boolean(sessionId),
      run:({sessionId})=>{if(sessionId)void store.selectSession(sessionId,id).catch(()=>{});},
    }));
  }

  return ()=>{for(const d of disposers)try{d();}catch{}};
}

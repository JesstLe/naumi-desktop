/** Desktop-only presentation over the native updater; no network/update logic in the renderer. */
export function createUpdateStore(api) {
  let state={enabled:false,status:'loading',currentVersion:'',version:null,notes:'',progress:null,error:null},revision=0,closed=false,pending=null;
  const listeners=new Set();
  const publish=value=>{if(closed)return;state={...state,...value};revision++;for(const fn of listeners)fn();};
  const off=api.onUpdateState(publish),initialRevision=revision;
  Promise.resolve().then(()=>api.updateState()).then(value=>{if(revision===initialRevision)publish(value);}).catch(()=>{if(revision===initialRevision)publish({status:'idle',error:'UPDATE_STATE_FAILED'});});
  const run=method=>{
    if(pending)return pending;
    pending=Promise.resolve().then(()=>api[method]()).then(result=>{if(!result?.ok)publish({status:state.status==='ready'?'ready':'idle',error:result?.error||'UPDATE_CHECK_FAILED'});return result;}).catch(()=>{publish({status:state.status==='ready'?'ready':'idle',error:'UPDATE_CONNECTION_FAILED'});return {ok:false};}).finally(()=>{pending=null;});
    return pending;
  };
  return {getSnapshot:()=>state,subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn);},check:()=>run('checkUpdates'),install:()=>run('installUpdate'),dispose(){closed=true;off?.();listeners.clear();}};
}

const updateErrors={
  UPDATE_ACTIVITY_UNKNOWN:'未确认连接状态，请重试',
  UPDATE_INSTALL_BUSY:'当前操作未结束，稍后更新',
  UPDATE_FEED_UNCONFIGURED:'安装版支持更新',
  UPDATE_INSTALL_FAILED:'安装未完成，请重试',
  UPDATE_DOWNLOAD_FAILED:'下载失败，请重试',
};

export function updateView(state) {
  const {status,installPhase,forced,progress,error}=state;
  const ready=status==='ready',downloading=status==='downloading';
  const busy=!!installPhase||['loading','checking','downloading'].includes(status);
  let title='检查更新';
  if(error)title=updateErrors[error]||'检查失败，请重试';
  else if(installPhase==='preparing')title='正在保存并准备更新';
  else if(installPhase==='restarting')title='正在重启客户端';
  else if(status==='loading')title='正在读取版本';
  else if(!state.enabled)title='安装版支持更新';
  else if(status==='checking')title='正在检查更新';
  else if(downloading)title=forced?'正在下载强制更新':'正在下载更新';
  else if(ready)title=forced?'强制更新已就绪，请立即重启':'更新已就绪';
  else if(state.lastChecked){
    title=!state.serviceVersion?'客户端已是最新版本':state.currentVersion===state.serviceVersion?'已是最新版本':'本地服务待同步';
  }
  let hint='';
  if(error==='UPDATE_INSTALL_BUSY'||error==='UPDATE_ACTIVITY_UNKNOWN')hint=forced?'确认空闲后会自动重试。':'更新已下载。请在当前操作结束后再重启。';
  else if(!error&&ready&&!busy)hint='重启 Naumi 即可完成更新，无需重启电脑。';
  else if(!error&&downloading)hint=forced?'下载完成后需要重启 Naumi。':'正在后台下载，你可以继续使用 Naumi。';
  if(!error&&downloading&&progress?.bytesPerSecond>0){
   const speed=progress.bytesPerSecond;
   hint=progress.percent>=100?'正在校验并准备更新':speed>=1048576?(speed/1048576).toFixed(1)+' MiB/s':Math.ceil(speed/1024)+' KiB/s';
  }
  const percent=Number.isFinite(progress?.percent)?Math.round(Math.max(0,Math.min(100,progress.percent))):null;
  return {title,hint,busy,percent,ready,downloading,forced:Boolean(forced)};
}

export function installDesktopUpdatesUI(ctx,React,createPortal,api=globalThis.naumiDesktop) {
  if(!api?.updateState||!api?.checkUpdates||!api?.onUpdateState)return()=>{};
 const h=React.createElement,store=createUpdateStore(api),backendVersion=globalThis.__NAUMI__?.productVersion;
  function Updates({wide}) {
    const state=React.useSyncExternalStore(store.subscribe,store.getSnapshot),view=updateView({...state,serviceVersion:backendVersion}),[open,setOpen]=React.useState(false),[position,setPosition]=React.useState({left:16,bottom:60});
    const trigger=React.useRef(null),panel=React.useRef(null),id=React.useId();
    const forcedActive=Boolean(view.forced&&['downloading','ready'].includes(state.status));
    const close=()=>{if(forcedActive)return;setOpen(false);trigger.current?.focus();};
    const showInstallState=view.ready&&Boolean(state.installPhase||state.error);
    React.useEffect(()=>{if(forcedActive||showInstallState)setOpen(true);},[forcedActive,showInstallState]);
    React.useEffect(()=>{
      if(!open)return;
      const place=()=>{
        const rect=trigger.current?.getBoundingClientRect();
        if(!rect||!panel.current)return;
        const bottom=Math.max(12,Math.min(innerHeight-140,innerHeight-rect.top+10));
        setPosition({left:Math.max(12,Math.min(rect.left,innerWidth-panel.current.offsetWidth-12)),bottom,maxHeight:innerHeight-bottom-12});
      };
      place();
      (panel.current?.querySelector('.nup-close')||panel.current)?.focus({preventScroll:true});
      const outside=e=>{if(!forcedActive&&!panel.current?.contains(e.target)&&!trigger.current?.contains(e.target))setOpen(false);};
      const key=e=>{if(e.key==='Escape'&&!forcedActive){e.preventDefault();close();}};
      const resize=forcedActive?place:close;
      document.addEventListener('pointerdown',outside);document.addEventListener('keydown',key);window.addEventListener('resize',resize);
      return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);window.removeEventListener('resize',resize);};
    },[open,forcedActive]);
    const refresh='M20 7v5h-5 M4 17v-5h5 M19 10a7 7 0 0 0-12-5L4 8 M5 14a7 7 0 0 0 12 5l3-3';
    const icon=(d,size)=>h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d}));
    const button=h('button',{ref:trigger,type:'button',className:'nup-trigger','data-wide':String(wide),
      'aria-label':'检查更新',title:'检查更新','aria-haspopup':'dialog','aria-expanded':open,'aria-controls':open?id:undefined,
      onClick:()=>{if(open){close();return;}setOpen(true);if(!view.ready&&!view.downloading)void store.check();}},
      icon(refresh,16),wide&&h('span',null,'检查更新'),(view.ready||forcedActive)&&h('i',{className:'nup-dot'}));
    if(!open)return h(React.Fragment,null,button);
    const glyph=state.error?'M12 5v9 M12 18v.5':view.busy?refresh:view.ready?'M12 4v14 M5 11l7-7 7 7 M5 21h14':state.lastChecked?'M5 12l5 5 10-10':refresh;
    const action=state.installPhase==='preparing'?'正在准备…':state.installPhase?'正在重启…':view.downloading?'正在下载…':view.busy?'正在检查…':view.ready?'立即重启更新':'重新检查';
    const dialog=h('section',{ref:panel,id,role:'dialog',tabIndex:-1,'aria-label':'Naumi 更新',className:'nup-panel',style:position},
      h('header',null,
        h('span',{className:'nup-symbol','data-busy':view.busy,'data-error':!!state.error},icon(glyph,26)),
        h('div',null,h('strong',null,forcedActive?'Naumi 强制更新':'软件更新'),
          h('div',{className:'nup-status',role:'status','aria-live':'polite'},view.title)),
        !forcedActive&&h('button',{type:'button',className:'nup-close','aria-label':'关闭更新面板',onClick:close},icon('M6 6l12 12 M18 6L6 18',16))),
      h('div',{className:'nup-version'},
        state.currentVersion&&h('span',null,'客户端 v'+state.currentVersion),
        state.version&&h('b',null,'→ v'+state.version),
        backendVersion&&h('span',{className:'nup-service'},'服务 v'+backendVersion)),
      view.downloading&&h('div',{className:'nup-download'},
        h('progress',{max:100,value:view.percent??undefined,'aria-label':'更新下载进度'}),
        view.percent!==null&&h('span',null,view.percent+'%')),
      view.hint&&h('p',{className:'nup-hint'},view.hint),
      state.notes&&h('div',{className:'nup-release'},h('strong',null,'更新内容'),h('pre',{className:'nup-notes',tabIndex:0},state.notes)),
      state.enabled&&h('footer',null,
        view.ready&&!forcedActive&&!view.busy&&h('button',{type:'button',className:'nup-later',onClick:close},'稍后'),
        h('button',{type:'button',className:'nup-action',disabled:view.busy||(!api.installUpdate&&view.ready),
          onClick:()=>void(view.ready?store.install():store.check())},action)));
    return h(React.Fragment,null,button,createPortal(dialog,document.body));
  }
  const off=ctx.slots.inject('sidebar.footer.action',()=>ctx.slots.register({name:'sidebar.footer.action',id:'naumi-updates',order:100},Updates));
  return()=>{off?.();store.dispose();};
}

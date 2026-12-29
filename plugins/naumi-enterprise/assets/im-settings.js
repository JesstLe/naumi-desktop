const statuses={disabled:'已停用',connecting:'连接中',ready:'已连接',retrying:'重连中',error:'连接异常'};
const errors={IM_CONFLICT:'配置已变化，请刷新后重试',IM_SECRET_REQUIRED:'请填写应用密钥',IM_CHECK_FAILED:'连接验证失败，请核对应用配置',IM_PAIR_REQUIRED:'请重新配对',IM_GROUP_ALREADY_BOUND:'此群已有消息接入',IM_ACCOUNT_IMMUTABLE:'应用身份不可更换，请新建连接',IM_TARGET_KIND:'私聊请选择 Bot，群聊请选择群组',IM_CONNECTION_DISABLED:'请先启用连接',IM_DIRECT_BINDING_REQUIRED:'仅私聊会话支持推送桌面审批提醒'};
const platforms={dingtalk:{name:'钉钉',app:'Client ID',secret:'Client Secret',url:'https://open-dev.dingtalk.com/'},feishu:{name:'飞书 / Lark',app:'App ID',secret:'App Secret',url:'https://open.feishu.cn/app'}};
const paths={plus:'M12 5v14M5 12h14',arrow:'M5 12h14m-5-5 5 5-5 5',back:'m14 6-6 6 6 6',external:'M14 4h6v6M20 4l-9 9M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5',close:'m6 6 12 12M18 6 6 18',edit:'m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z',check:'m5 12 4 4L19 6',verify:'m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z M8 12l3 3 5-6',link:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',copy:'M9 8V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-3M5 8h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z',eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',hidden:'m3 3 18 18M10 5c1-.2 1.4-.2 2-.2 6 0 10 7.2 10 7.2s-1.3 2.3-3.4 4.2M6.4 6.4C3.7 8.3 2 12 2 12s4 7 10 7c1.5 0 3-.4 4.3-1M10 10a3 3 0 0 0 4 4',people:'M17 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M19 8a3 3 0 0 1 0 6M22 21v-2a4 4 0 0 0-3-3.8',chat:'M21 11a8 8 0 0 1-8 8H7l-5 3V11a9 9 0 0 1 19 0z M7 10h9M7 14h6',alert:'M12 8v5m0 4h.01M10.3 4 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0',refresh:'M20 7v5h-5M4 17v-5h5M19 10a7 7 0 0 0-12-5L4 8M5 14a7 7 0 0 0 12 5l3-3',clock:'M12 8v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',key:'m15 7 2 2M14 10l-9 9H2v-3l9-9M21 6a5 5 0 1 1-10 0 5 5 0 0 1 10 0',bell:'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0'};
async function request(body,signal){
 const r=await fetch('/naumi/im',{credentials:'same-origin',cache:'no-store',signal,...body?{method:'POST',headers:{'content-type':'application/json','x-naumi-im':'1'},body:JSON.stringify(body)}:{}});
 const v=await r.json();if(!r.ok)throw Object.assign(Error(errors[v.error]??'消息接入暂不可用'),{status:r.status});return v;
}

export function createIMSettings(React){
 const h=React.createElement,{useState,useEffect,useRef}=React;
 function Icon({name,size=16,...props}){return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.65,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true,...props},h('path',{d:paths[name]??paths.link}));}
 function PlatformMark({platform,small=false}){
  return h('span',{className:'nim-platform'+(small?' nim-platform-small':''),'data-platform':platform,'aria-hidden':true},h('svg',{viewBox:'0 0 40 40',fill:'none'},platform==='dingtalk'?
   h('path',{d:'M8 9.5c-.9-.4-1.7.6-1.1 1.4l6.3 8.4 7.7 2-6.1 1.1c-.8.2-1.1 1.1-.5 1.6l5 3.8-2.1 7.1c-.3 1 .9 1.7 1.5.9L33.4 17c.6-.8-.1-1.8-1-1.6l-7.1 1.7L8 9.5z',fill:'white'}):
   h(React.Fragment,null,h('path',{d:'M7 11c3.8-.7 8.5.4 12.3 3.2l12.5 9.2c1.6 1.2 1.8 3.5.4 4.8l-1.3 1.2L10.3 17.7C7.9 16.3 6.9 14.1 7 11z',fill:'white'}),h('path',{d:'m20.4 14.5 8.5-4.8c2.5-1.4 4.5-1.2 5.7-.2l-7.8 12.6-6.4-7.6z',fill:'#87F3DF'}),h('path',{d:'m10.4 18 17.3 9.8-7.1 3.8c-4.2 2.2-7.4 1.7-11.5-.3l-4-2L10.4 18z',fill:'#C6E8FF'}))));
 }
 function Status({state,label}){return h('span',{className:'nim-status','data-state':state},h('i',null),label??statuses[state]??state);}
 return function IMSettings(){
  const [data,setData]=useState(null),[draft,setDraft]=useState(null),[secret,setSecret]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[pairing,setPairing]=useState(null),[pair,setPair]=useState(null),[confirm,setConfirm]=useState(null),[userEdit,setUserEdit]=useState(null),[notice,setNotice]=useState(''),[adding,setAdding]=useState(false),[reveal,setReveal]=useState(false),[copied,setCopied]=useState(false),[now,setNow]=useState(Date.now()),[operation,setOperation]=useState(null);
  const alive=useRef(false),flight=useRef(false),form=useRef(null),copyTimer=useRef(null);
  useEffect(()=>{
   alive.current=true;const ac=new AbortController();
   const load=()=>{if(!flight.current)request(null,ac.signal).then(v=>{if(alive.current){setData(prior=>prior?.revision>v.revision?prior:v);setError('');}}).catch(e=>{if(alive.current&&!ac.signal.aborted){if([401,403].includes(e.status))setData(null);setError(e.message);}});};
   load();const timer=setInterval(load,5000);return()=>{alive.current=false;clearInterval(timer);clearTimeout(copyTimer.current);ac.abort();};
  },[]);
  useEffect(()=>{if(draft)form.current?.querySelector('input')?.focus();},[draft?.id]);
  useEffect(()=>{if(!pair)return;setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[pair]);
  const cancel=()=>{setDraft(null);setSecret('');setReveal(false);};
  async function execute(body){
   if(flight.current||!data)return;flight.current=true;setBusy(true);setOperation(body);setError('');setNotice('');
   try{
    const next=await request({...body,expectedRevision:data.revision});
    if(alive.current){setData(next);if(next.pair){setPair({...next.pair,connectionId:body.connectionId});setCopied(false);}if(next.checked)setNotice('连接验证通过');if(body.action==='save'){cancel();setAdding(false);}if(body.action==='binding')setUserEdit(null);setConfirm(null);}return next;
   }catch(e){if(alive.current){if([401,403].includes(e.status))setData(null);setError(e.message);}}
   finally{flight.current=false;if(alive.current){setBusy(false);setOperation(null);}}
  }
  function edit(c,platform){setDraft(c?{...c}:{id:crypto.randomUUID(),platform,name:'',appId:'',domain:'feishu'});setSecret('');setReveal(false);setPairing(null);setPair(null);setAdding(false);setError('');}
  function bind(c){setPairing({connectionId:c.id,chatKind:'direct',targetId:''});setPair(null);cancel();setAdding(false);}
  function field(label,props,options){const fieldId='nim-field-'+label.toLowerCase().replace(/\s+/g,'-');return h('div',{className:'nim-field'},h('label',{htmlFor:fieldId},label),options?h('select',{id:fieldId,...props},...options):h('input',{id:fieldId,...props}));}
  function button(label,onClick,props={},icon){const {loading,...rest}=props;return h('button',{type:'button',onClick,disabled:busy,...rest},loading?h('span',{className:'nim-spinner','aria-hidden':true}):icon&&h(Icon,{name:icon}),label);}
  function picker(compact=false){return h('div',{className:'nim-providers'+(compact?' nim-providers-compact':''),'aria-label':'选择消息平台'},...Object.entries(platforms).map(([id,p])=>h('button',{type:'button',className:'nim-provider',key:id,'data-platform':id,'aria-label':'添加'+(id==='feishu'?'飞书':'钉钉'),disabled:busy||!data,onClick:()=>edit(null,id)},
   h('span',{className:'nim-provider-art'},h('span',{className:'nim-provider-orbit'}),h(PlatformMark,{platform:id})),h('span',{className:'nim-provider-name'},p.name),h('span',{className:'nim-provider-action'},'连接',h(Icon,{name:'arrow',size:17})))));}
  async function copyPair(){try{await navigator.clipboard.writeText('/pair '+pair.code);if(!alive.current)return;setCopied(true);clearTimeout(copyTimer.current);copyTimer.current=setTimeout(()=>{if(alive.current)setCopied(false);},1800);}catch{if(alive.current)setError('复制失败，请选中配对码复制');}}
  const nameFor=b=>b.target.kind==='bot'?data.bots.find(v=>v.id===b.target.id)?.name:data.groups.find(v=>v.id===b.target.id)?.name;
  const connectionFor=b=>data.connections.find(c=>c.id===b.connectionId);
  const pairingConnection=data?.connections.find(c=>c.id===pairing?.connectionId);
  const title=label=>h('div',{className:'nim-section-title'},h('h3',null,label));
  return h('section',{className:'nim-settings','aria-label':'消息接入'},
   h('header',{className:'nim-header'},h('h2',null,'消息接入'),data?.connections.length>0&&!draft&&button(adding?'取消添加':'添加连接',()=>{setAdding(v=>!v);setPairing(null);setPair(null);},{className:adding?'nim-quiet':'nim-primary'},adding?'close':'plus')),
   error&&h('div',{role:'alert',className:'nim-error'},h(Icon,{name:'alert'}),h('span',null,error),button('刷新',()=>request().then(v=>{if(alive.current){setData(v);setError('');}}).catch(e=>{if(alive.current)setError(e.message);}),{className:'nim-inline'},'refresh')),
   notice&&h('div',{role:'status',className:'nim-notice'},h(Icon,{name:'check'}),notice),
   !data&&!error&&h('div',{className:'nim-skeleton',role:'status','aria-label':'加载中'},h('span'),h('span')),
   draft?h('form',{className:'nim-panel nim-form',ref:form,'aria-label':draft.configured?'编辑连接':'配置连接',onSubmit:e=>{e.preventDefault();void execute({action:'save',id:draft.id,platform:draft.platform,name:draft.name,appId:draft.appId,domain:draft.domain,...secret?{secret}:{}});}},
    h('div',{className:'nim-form-heading'},button(null,cancel,{className:'nim-icon-button','aria-label':'返回连接列表'},'back'),h(PlatformMark,{platform:draft.platform,small:true}),h('h3',null,(draft.configured?'编辑':'连接')+(draft.platform==='dingtalk'?'钉钉':draft.domain==='lark'?'Lark':'飞书')),h('a',{className:'nim-external',href:platforms[draft.platform].url,target:'_blank',rel:'noopener noreferrer'},'开发者后台',h(Icon,{name:'external',size:14}))),
    h('div',{className:'nim-form-body'},
     draft.platform==='feishu'&&h('fieldset',{className:'nim-region',disabled:busy||draft.configured},h('legend',null,'平台'),h('div',{className:'nim-segments'},...['feishu','lark'].map(domain=>h('label',{key:domain,'data-selected':draft.domain===domain},h('input',{type:'radio',name:'im-domain',value:domain,checked:draft.domain===domain,onChange:()=>setDraft({...draft,domain})}),domain==='feishu'?'飞书':'Lark')))),
     field('连接名称',{value:draft.name,required:true,maxLength:80,disabled:busy,onChange:e=>setDraft({...draft,name:e.target.value})}),
     h('div',{className:'nim-form-divider'}),
     field(platforms[draft.platform].app,{value:draft.appId,required:true,maxLength:200,disabled:busy||draft.configured,spellCheck:false,autoComplete:'off',onChange:e=>setDraft({...draft,appId:e.target.value})}),
     h('label',{className:'nim-field'},h('span',null,platforms[draft.platform].secret),h('span',{className:'nim-secret'},h('input',{type:reveal?'text':'password',autoComplete:'new-password',value:secret,required:!draft.configured,placeholder:draft.configured?'已配置，留空保留':'',disabled:busy,onChange:e=>setSecret(e.target.value)}),button(null,()=>setReveal(v=>!v),{className:'nim-icon-button','aria-label':reveal?'隐藏应用密钥':'显示应用密钥','aria-pressed':reveal},reveal?'hidden':'eye')))),
    h('footer',{className:'nim-form-footer'},button('取消',cancel,{className:'nim-quiet'}),h('button',{className:'nim-primary',type:'submit',disabled:busy},busy?'保存中…':'保存'))):
   data&&h(React.Fragment,null,
    !data.connections.length?h('div',{className:'nim-empty'},picker()):h(React.Fragment,null,
     adding&&h('div',{className:'nim-add-panel'},picker(true)),
     h('div',{className:'nim-grid'},...data.connections.map(c=>h('article',{className:'nim-panel nim-connection',key:c.id,'data-connection-id':c.id},
      h('div',{className:'nim-connection-main'},h(PlatformMark,{platform:c.platform}),h('div',{className:'nim-connection-identity'},h('h3',null,c.name),h('code',{className:'nim-app'},c.appId)),h(Status,{state:c.state})),
      h('footer',{className:'nim-connection-footer'},h('div',{className:'nim-actions'},button('编辑',()=>edit(c),{className:'nim-quiet'},'edit'),button(operation?.action==='check'&&operation.id===c.id?'验证中…':'验证',()=>execute({action:'check',id:c.id}),{className:'nim-quiet',loading:operation?.action==='check'&&operation.id===c.id},'verify')),
       h('div',{className:'nim-actions'},h('button',{type:'button',className:'nim-switch',role:'switch','aria-label':c.name+'连接','aria-checked':c.enabled,title:c.enabled?'停用':'启用',disabled:busy,onClick:()=>execute({action:'enable',id:c.id,enabled:!c.enabled})},h('span')),button('配对',()=>bind(c),{disabled:busy||!c.enabled,className:'nim-pair-button',title:c.enabled?'配对会话':'启用连接后配对'},'link')))))))),
   pairing&&pairingConnection&&h('form',{className:'nim-panel nim-pair','aria-label':'配对会话',onSubmit:e=>{e.preventDefault();void execute({action:'pair',connectionId:pairing.connectionId,chatKind:pairing.chatKind,target:{kind:pairing.chatKind==='direct'?'bot':'group',id:pairing.targetId}});}},
    h('div',{className:'nim-panel-heading'},h('div',{className:'nim-identity'},h(PlatformMark,{platform:pairingConnection.platform,small:true}),h('h3',null,'配对会话')),button(null,()=>{setPairing(null);setPair(null);},{className:'nim-icon-button','aria-label':'关闭配对'},'close')),
    h('ol',{className:'nim-steps','aria-label':'配对进度'},h('li',{'data-active':!pair,'data-complete':!!pair},h('span',null,pair?h(Icon,{name:'check',size:12}):'1'),'选择会话'),h('li',{'data-active':!!pair},h('span',null,'2'),'发送配对码')),
    h('div',{className:'nim-pair-fields'},field('会话',{value:pairing.chatKind,disabled:busy,onChange:e=>{setPairing({...pairing,chatKind:e.target.value,targetId:''});setPair(null);}},[h('option',{key:'direct',value:'direct'},'Bot 私聊'),h('option',{key:'group',value:'group'},'群聊')]),
     field(pairing.chatKind==='direct'?'Bot':'Naumi 群组',{required:true,value:pairing.targetId,disabled:busy,onChange:e=>{setPairing({...pairing,targetId:e.target.value});setPair(null);}},[h('option',{key:'',value:''},'选择'),...(pairing.chatKind==='direct'?data.bots:data.groups).map(v=>h('option',{key:v.id,value:v.id},v.name))])),
    pair&&h('div',{className:'nim-code','data-expired':pair.expires<=now},h('div',{className:'nim-code-heading'},h('strong',null,pairing.chatKind==='group'?'在目标群 @机器人发送':'在机器人私聊发送'),h('span',null,h(Icon,{name:'clock',size:12}),pair.expires<=now?'配对码已过期':'有效至 '+new Date(pair.expires).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}))),h('div',{className:'nim-code-value'},h('code',null,'/pair '+pair.code),button(null,copyPair,{disabled:busy||pair.expires<=now,className:'nim-icon-button','aria-label':copied?'已复制':'复制配对码'},copied?'check':'copy')),h('span',{className:'nim-sr-only',role:'status'},copied?'配对码已复制':'')),
    h('footer',{className:'nim-actions nim-pair-footer'},h('button',{type:'submit',className:pair?'nim-quiet':'nim-primary',disabled:busy||!pairing.targetId},busy&&operation?.action==='pair'?'生成中…':pair?'重新生成':'生成配对码'))),
   data?.bindings.length>0&&!draft&&h('section',{className:'nim-bindings'},title('已配对会话'),...data.bindings.map(b=>h('article',{className:'nim-panel nim-binding',key:b.id},
    h('div',{className:'nim-binding-main'},h(PlatformMark,{platform:connectionFor(b)?.platform??'feishu',small:true}),h('div',{className:'nim-binding-identity'},h('strong',null,b.chat.title||b.chat.key),h('div',{className:'nim-binding-route'},h(Icon,{name:b.chat.kind==='direct'?'chat':'people',size:12}),b.chat.kind==='direct'?'私聊':'群聊',h(Icon,{name:'arrow',size:12}),nameFor(b)??'目标已移除')),h(Status,{state:b.active?'ready':'disabled',label:b.active?'已配对':'已解绑'})),
    userEdit?.id===b.id?h('form',{className:'nim-members-form',onSubmit:e=>{e.preventDefault();void execute({action:'binding',id:b.id,active:b.active,users:userEdit.text.split(/\r?\n/).map(v=>v.trim()).filter(Boolean)});}},h('label',{className:'nim-field',htmlFor:'nim-users-'+b.id},h('span',null,'成员 ID（每行一个）'),h('textarea',{id:'nim-users-'+b.id,'aria-label':'授权成员 ID',value:userEdit.text,required:true,rows:3,disabled:busy,onChange:e=>setUserEdit({...userEdit,text:e.target.value})})),h('div',{className:'nim-actions'},button('取消',()=>setUserEdit(null),{className:'nim-quiet'}),h('button',{type:'submit',className:'nim-primary',disabled:busy},'保存成员'))):
    h('footer',{className:'nim-binding-footer'},
     h('div',{className:'nim-actions'},
      button('成员 · '+b.users.length,()=>setUserEdit({id:b.id,text:b.users.join('\n')}),{disabled:busy||!b.active,className:'nim-quiet'},'people'),
      b.active&&b.chat.kind==='direct'&&button(b.forwardDesktopApprovals?'桌面审批推送：已开':'桌面审批推送',()=>execute({action:'binding-alerts',id:b.id,forwardDesktopApprovals:!b.forwardDesktopApprovals}),{disabled:busy,className:'nim-quiet nim-alert-toggle','aria-pressed':Boolean(b.forwardDesktopApprovals),title:'开启后，桌面端触发审批或提问时会同步推送到此私聊支持远程处理；随时可发送 /status 或「进度」查状态'},'bell'),
     ),
     b.active&&(confirm===b.id?h('div',{className:'nim-actions'},button('取消',()=>setConfirm(null),{className:'nim-quiet'}),button('确认解绑',()=>execute({action:'binding',id:b.id,active:false,users:b.users}),{className:'nim-danger'})):button('解绑',()=>setConfirm(b.id),{className:'nim-quiet nim-unbind'})))))),
   data?.outbox.length>0&&!draft&&h('section',{className:'nim-receipts'},title('待核对回执'),...data.outbox.map(o=>h('article',{key:o.id,className:'nim-panel nim-receipt'},h('div',{className:'nim-receipt-summary'},h('span',{className:'nim-receipt-icon'},h(Icon,{name:o.state==='unknown'?'clock':'alert',size:18})),h('div',null,h('strong',null,o.state==='unknown'?'发送结果待核对':'平台拒绝发送'),h('span',{className:'nim-receipt-target'},data.bindings.find(b=>b.id===o.bindingId)?.chat.title||'消息回执'))),confirm===o.id?h('div',{className:'nim-actions nim-reconcile'},button('已收到',()=>execute({action:'resolve',id:o.id,received:true,confirm:true}),{className:'nim-quiet'},'check'),button('未收到，重新发送',()=>execute({action:'resolve',id:o.id,received:false,confirm:true}),{className:'nim-primary'}),button('取消',()=>setConfirm(null),{className:'nim-quiet'})):button('核对',()=>setConfirm(o.id),{className:'nim-receipt-button'},'arrow')))));
 };
}
export function installIMSettingsUI(ctx,React){return ctx.slots.inject('settings.section',()=>ctx.slots.register({name:'settings.section',id:'im',order:20,label:()=> '消息接入'},createIMSettings(React)));}

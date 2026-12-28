const $=id=>document.getElementById(id),api=window.browserManager;
async function request(input){const response=await api.request(input);if(!response.ok)throw Error(response.error);return response.data;}
async function refresh(){
 const state=await request({action:'status'});renderPlugins(state.plugins);$('tabs').replaceChildren();$('accounts').replaceChildren();
 const tabList=Array.isArray(state.allExternalTabs)&&state.allExternalTabs.length?state.allExternalTabs:(state.tabs||[]);
 for(const tab of tabList){
  const row=document.createElement('div'),text=document.createElement('span'),small=document.createElement('small'),actions=document.createElement('div');
  text.textContent=tab.title||'已连接的标签页';
  small.textContent=tab.connected?tab.url:'连接已中断';
  text.append(small);
  actions.className='tab-actions';
  const pullBtn=document.createElement('button');
  pullBtn.className='quiet';
  pullBtn.textContent='同步到内置';
  pullBtn.disabled=!tab.connected;
  pullBtn.onclick=()=>run(async()=>{
   const res=await request({action:'sync-from-external',tabId:tab.tabId});
   $('status').textContent=`已从 ${res.origin} 同步 ${res.importedCount} 条登录态到 Naumi 内置浏览器，所有 Bot 与线程已生效。`;
  });
  const pushBtn=document.createElement('button');
  pushBtn.className='quiet';
  pushBtn.textContent='推送到外部';
  pushBtn.disabled=!tab.connected;
  pushBtn.onclick=()=>run(async()=>{
   const res=await request({action:'sync-to-external',tabId:tab.tabId});
   $('status').textContent=res.appliedCount>0?`已将 ${res.origin} 的 ${res.appliedCount} 条登录态推送到外部标签页并刷新。`:`Naumi 内置浏览器暂无 ${res.origin} 的登录态。`;
  });
  actions.append(pullBtn,pushBtn);
  row.append(text,actions);
  $('tabs').append(row);
 }
 for(const account of state.accounts){const row=document.createElement('div'),text=document.createElement('span'),small=document.createElement('small'),remove=document.createElement('button');text.textContent=account.username;small.textContent=account.origin+(account.allowAgent?' · 已允许填入':'');text.append(small);remove.textContent='删除';remove.className='quiet';remove.onclick=()=>run(async()=>{await request({action:'remove',id:account.id});await refresh();});row.append(text,remove);$('accounts').append(row);}
 $('account').hidden=!state.vaultAvailable;if(!state.vaultAvailable)$('status').textContent='系统加密存储暂不可用，浏览器连接仍可使用。';
}
async function run(work){try{await work();}catch(error){$('status').textContent=error.message;}}
$('refresh').onclick=()=>run(refresh);
$('extension').onclick=()=>run(async()=>{await request({action:'extension'});$('status').textContent='已打开扩展文件夹。';});
$('pair').onclick=()=>run(async()=>{await request({action:'pair'});$('status').textContent='连接码已复制，五分钟内在浏览器扩展中粘贴。';});
$('disconnect').onclick=()=>run(async()=>{await request({action:'disconnect'});await refresh();$('status').textContent='已断开，原浏览器标签页和登录态保留。';});
$('account').onsubmit=event=>{event.preventDefault();void run(async()=>{const form=event.currentTarget,values=new FormData(form),password=form.elements.password.value;await request({action:'save',origin:values.get('origin'),username:values.get('username'),password,allowAgent:form.elements.allowAgent.checked});form.reset();await refresh();$('status').textContent='已加密保存。';});};
void run(refresh);

function renderPlugins(state){
 $('plugins').replaceChildren();$('plugin-catalog').replaceChildren();if(!state)return;
 function button(label,work,disabled=false){const b=document.createElement('button');b.className='quiet';b.textContent=label;b.disabled=disabled;b.onclick=()=>run(async()=>{await work();await refresh();});return b;}
 for(const p of state.installed){const row=document.createElement('article'),details=document.createElement('div'),title=document.createElement('strong'),status=document.createElement('span'),actions=document.createElement('div');row.className='plugin-row';actions.className='plugin-actions';title.textContent=p.name+' '+p.version;status.className='plugin-status';status.textContent=p.error?'加载失败':!p.enabled?'已停用':p.loaded?'已加载':'已启用 · 打开页面后加载';details.append(title,status);
 if(p.unsupportedPermissions?.length){const warning=document.createElement('details'),summary=document.createElement('summary'),list=document.createElement('div');summary.textContent='部分接口未支持';list.textContent=p.unsupportedPermissions.join('、');warning.append(summary,list);details.append(warning);}
 if(p.popup)actions.append(button('打开',()=>request({action:'plugin-open',digest:p.digest}),!p.enabled));if(p.options)actions.append(button('设置',()=>request({action:'plugin-open',digest:p.digest,page:'options'}),!p.enabled));actions.append(button(p.enabled?'停用':'启用',()=>request({action:'plugin-change',digest:p.digest,change:p.enabled?'disable':'enable',expectedRevision:state.revision})));actions.append(button('移除',async()=>{if(confirm('移除 '+p.name+'？'))await request({action:'plugin-change',digest:p.digest,change:'remove',expectedRevision:state.revision});}));row.append(details,actions);$('plugins').append(row);}
 for(const p of state.catalog){const row=document.createElement('article'),title=document.createElement('strong');row.className='plugin-row';title.textContent=p.name;if(p.error){const status=document.createElement('span');status.className='plugin-status';status.textContent='自动加载失败';row.append(status);}row.append(title,button(p.installed?'已添加':'安装',()=>request({action:'plugin-builtin',id:p.id}),p.installed));$('plugin-catalog').append(row);}
}
$('plugin-package').onclick=()=>run(async()=>{await request({action:'plugin-package'});await refresh();});
$('plugin-folder').onclick=()=>run(async()=>{await request({action:'plugin-folder'});await refresh();});
$('plugin-downloads').onclick=()=>run(()=>request({action:'plugin-downloads'}));
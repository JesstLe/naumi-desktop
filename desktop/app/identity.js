'use strict';
const $=id=>document.getElementById(id),api=window.naumiDesktop;
const messages={IDENTITY_LOCAL_CLAIM_REQUIRED:'请确认当前本地工作台的账号归属。',IDENTITY_LOCAL_ACCOUNT_MISMATCH:'此本地工作台已关联其他账号，请使用该账号登录。',IDENTITY_LOCAL_OWNER_INVALID:'本地账号归属记录需要核对。',IDENTITY_ORIGIN_INVALID:'请输入有效的 Naumi HTTPS 地址。',IDENTITY_INPUT_INVALID:'请填写账号和密码。',IDENTITY_CREDENTIALS_INVALID:'账号或密码不正确，请重新输入。',IDENTITY_DUPLICATE_FLOWER_NAME:'存在重名花名，请改用企业账号登录。',IDENTITY_VAULT_UNAVAILABLE:'系统凭据加密存储暂不可用，请检查 Windows 登录状态。',IDENTITY_ACCOUNT_UNAVAILABLE:'账号已停用或暂不可用，请联系管理员。',IDENTITY_RATE_LIMITED:'登录尝试过于频繁，请稍后再试。',IDENTITY_LOGIN_REQUIRED:'登录状态已失效，请重新登录。',IDENTITY_UNAVAILABLE:'企业认证服务暂未连接，请检查网络后重试。',IDENTITY_RESPONSE_INVALID:'此地址未提供兼容的 Naumi 认证服务。',IDENTITY_RESPONSE_TOO_LARGE:'认证服务响应异常，请稍后重试。',IDENTITY_ALREADY_SIGNED_IN:'请先退出当前账号。',ACCOUNT_MODEL_ACCOUNT_DISABLED:'当前员工账号已停用，无法获取模型配置。',ACCOUNT_MODEL_LOGIN_REQUIRED:'认证已过期，请重新登录。',ACCOUNT_MODEL_UNAVAILABLE:'模型配置服务暂未就绪，请稍后重试。',WORKSPACE_RUNNING_TASKS:'请先结束当前运行任务，再切换账号。',WORKSPACE_OPERATIONS_IN_FLIGHT:'当前操作尚未完成，请稍后再试。',IDENTITY_MANAGED_ORIGIN:'此设备的账号服务由管理员配置。',LEGACY_PROFILE_BACKEND_RUNNING:'检测到旧版后台仍在运行，请先退出旧客户端后再恢复历史数据。',LEGACY_PROFILE_ALREADY_CLAIMED:'该旧版账号的历史数据已绑定到其他中台账号。',LEGACY_PROFILE_ALREADY_LINKED:'当前账号已完成过旧版数据恢复。',LEGACY_PROFILE_NOT_FOUND:'未找到该旧版账号目录，请刷新后重试。',LEGACY_PROFILE_INVALID:'请先选择一个要恢复的旧版账号。',LEGACY_PROFILE_MIGRATION_UNSUPPORTED:'当前登录模式不支持旧版账号恢复。'};
let currentLegacyProfiles=[];
function formatLegacyMeta(p){
 const parts=[];
 if(p.sessionCount>0)parts.push(`${p.sessionCount} 条历史会话`);
 if(p.hasBots)parts.push('含 Bot/记忆');
 if(p.lastActiveAt){try{parts.push('最近使用 '+new Date(p.lastActiveAt).toLocaleDateString());}catch{}}
 return parts.join(' · ')||'含旧版工作区数据';
}
function selectedLoginLegacyId(){
 if($('legacy-profile-login-row').hidden)return '';
 if(!$('legacy-profile-single').hidden)return $('legacy-profile-check').checked?(currentLegacyProfiles[0]?.profileId||''):'';
 if(!$('legacy-profile-multi').hidden)return $('legacy-profile-select').value||'';
 return '';
}
function renderLegacyUI(state,isMP){
 currentLegacyProfiles=Array.isArray(state.legacyProfiles)?state.legacyProfiles:[];
 const showLoginPicker=isMP&&!state.user&&!state.legacyClaimRequired&&currentLegacyProfiles.length>0;
 $('legacy-profile-login-row').hidden=!showLoginPicker;
 $('legacy-profile-single').hidden=!(showLoginPicker&&currentLegacyProfiles.length===1);
 $('legacy-profile-multi').hidden=!(showLoginPicker&&currentLegacyProfiles.length>1);
 if(showLoginPicker&&currentLegacyProfiles.length===1){
  const p=currentLegacyProfiles[0];
  $('legacy-profile-single-label').textContent=`恢复旧版账号 ${p.email}（${formatLegacyMeta(p)}）`;
 }else if(showLoginPicker&&currentLegacyProfiles.length>1){
  const sel=$('legacy-profile-select');sel.replaceChildren();
  const none=document.createElement('option');none.value='';none.textContent='暂不恢复（新建空白工作台）';sel.append(none);
  for(const p of currentLegacyProfiles){
   const opt=document.createElement('option');opt.value=p.profileId;opt.textContent=`${p.email}（${formatLegacyMeta(p)}）`;sel.append(opt);
  }
 }
 const showSignedInMigrate=Boolean(isMP&&state.user&&currentLegacyProfiles.length>0&&!state.migratedFrom);
 const promptMode=Boolean(showSignedInMigrate&&state.legacyMigrationPrompt);
 $('legacy-migrate-panel').hidden=!showSignedInMigrate;
 $('legacy-migrate-skip').hidden=!promptMode;
 $('legacy-migrate-panel').querySelector('h3').hidden=promptMode;
 if(showSignedInMigrate){
  const list=$('legacy-migrate-list');list.replaceChildren();
  currentLegacyProfiles.forEach((p,idx)=>{
   const lbl=document.createElement('label');lbl.className='legacy-migrate-option';
   const radio=document.createElement('input');radio.type='radio';radio.name='legacy-migrate-choice';radio.value=p.profileId;
   if(idx===0)radio.checked=true;
   const text=document.createElement('span');
   const strong=document.createElement('strong');strong.textContent=p.email;
   const small=document.createElement('small');small.textContent=formatLegacyMeta(p);
   text.append(strong,small);lbl.append(radio,text);list.append(lbl);
  });
 }
 return promptMode;
}
function error(code){$('error').textContent=messages[code]||'操作尚未完成，请稍后重试。';}
function busy(value){for(const b of document.querySelectorAll('button'))b.disabled=value;for(const a of document.querySelectorAll('.auth-option'))a.setAttribute('aria-disabled',String(value));document.querySelector('.auth-liquid-options').setAttribute('aria-busy',String(value));}
async function refresh(){
 const state=await api.identityState();
 const isMP=state.authMode==='middle-platform';
 $('origin').value=state.origin||'';
 $('legacy-claim-row').hidden=!state.legacyClaimRequired;
 $('legacy-claim').required=!!state.legacyClaimRequired;
 $('register').hidden=isMP;
 const optionsNav=document.querySelector('.auth-liquid-options');
 if(optionsNav)optionsNav.hidden=isMP;
 const accountInput=$('account');
 if(isMP){
  accountInput.placeholder='请输入花名或企业账号';
  const lbl=accountInput.closest('label');
  if(lbl&&lbl.firstChild&&lbl.firstChild.nodeType===3)lbl.firstChild.textContent='花名 / 企业账号';
  if(state.legacyClaimRequired){
   const claimSpan=document.querySelector('#legacy-claim-row .legacy-claim');
   const textNode=claimSpan&&[...claimSpan.childNodes].find(n=>n.nodeType===3);
   if(textNode)textNode.textContent='确认将此本机旧工作台迁移关联到当前企业中台账号（保留历史会话）';
  }
 }
 $('cloud-panel').hidden=isMP||!state.user;
 $('creation-panel').hidden=isMP||!state.user;
 if(!isMP&&state.user)void loadCreation();
 if(!isMP&&state.user)void loadCloud();
 $('origin').readOnly=state.managed||!!state.user;
 $('server-row').hidden=!!state.origin;
 $('login').hidden=!!state.user;
 const promptMode=renderLegacyUI(state,isMP);
 $('signed-in').hidden=!state.user||promptMode;
 $('title').textContent=promptMode?'恢复旧版历史会话':state.user?(isMP?'企业员工账号':'Naumi 账号'):(isMP?'企业中台登录':'登录工作空间');
 if(state.user){$('name').textContent=state.user.name;$('email').textContent=state.migratedFrom?`${state.user.email} · 已恢复 ${state.migratedFrom}`:state.user.email;}
 else (state.origin?$('account'):$('origin')).focus();
 if(state.error)error(state.error);
}
$('login').addEventListener('submit',async event=>{event.preventDefault();busy(true);$('error').textContent='';const password=$('password').value;const legacyProfileId=selectedLoginLegacyId();try{const result=await api.loginIdentity({origin:$('origin').value,account:$('account').value,password,claimLocal:$('legacy-claim').checked,...(legacyProfileId?{legacyProfileId}:{})});if(!result.ok)error(result.error);}catch{error('IDENTITY_UNAVAILABLE');}finally{$('password').value='';$('password').type='password';$('show-password').setAttribute('aria-pressed','false');$('show-password').setAttribute('aria-label','显示密码');busy(false);}});
$('legacy-migrate-confirm').addEventListener('click',async()=>{
 const picked=document.querySelector('input[name="legacy-migrate-choice"]:checked')?.value||'';
 if(!picked){error('LEGACY_PROFILE_INVALID');return;}
 busy(true);$('error').textContent='';
 try{const result=await api.migrateLegacyProfile(picked);if(!result.ok)error(result.error);}
 catch{error('IDENTITY_UNAVAILABLE');}
 finally{busy(false);}
});
$('legacy-migrate-skip').addEventListener('click',async()=>{
 busy(true);$('error').textContent='';
 try{await api.dismissLegacyProfile();}
 catch{error('IDENTITY_UNAVAILABLE');}
 finally{busy(false);}
});
$('resume').addEventListener('click',()=>api.resumeIdentity());
$('logout').addEventListener('click',async()=>{busy(true);try{const result=await api.logoutIdentity();if(!result.ok)error(result.error);else await refresh();}catch{error('IDENTITY_UNAVAILABLE');}finally{busy(false);}});
refresh().catch(()=>error('IDENTITY_UNAVAILABLE'));

$('login-tab').addEventListener('click',event=>{event.preventDefault();$('account').focus();});
$('show-password').addEventListener('click',()=>{const visible=$('password').type==='password';$('password').type=visible?'text':'password';$('show-password').setAttribute('aria-pressed',String(visible));$('show-password').setAttribute('aria-label',visible?'隐藏密码':'显示密码');});
$('register').addEventListener('click',async event=>{event.preventDefault();if($('register').getAttribute('aria-disabled')==='true')return;try{const result=await api.openIdentityRegistration($('origin').value);if(!result.ok)error(result.error);}catch{error('IDENTITY_UNAVAILABLE');}});

document.querySelector('.auth-liquid-options').addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;const links=[...document.querySelectorAll('.auth-option')].filter(el=>!el.hidden);if(links.length<2)return;const current=links.indexOf(document.activeElement),next=event.key==='Home'?0:event.key==='End'?links.length-1:((current<0?0:current)+(event.key==='ArrowRight'?1:-1)+links.length)%links.length;event.preventDefault();links[next].focus();});

const cloudErrors={CLOUD_WORKSPACE_REQUIRED:'先进入工作台，再打开账号管理备份。',CLOUD_REVISION_CONFLICT:'云端版本已更新，本机待提交副本已保留。',CLOUD_QUOTA_EXCEEDED:'云端存储空间已满。',CLOUD_PRIVATE_FIELD:'数据中包含凭据字段，请先核对。',CLOUD_PRIVATE_CONTENT:'数据中包含密钥内容，请先核对。'};
async function loadCloud(){if(!api.cloud)return;busy(true);try{const response=await api.cloud({action:'list'});if(!response.ok){$('cloud-status').textContent=cloudErrors[response.error]||'云端暂未连接';return;}const list=$('cloud-list');list.replaceChildren();for(const row of response.result.items.filter(r=>!r.deleted)){const b=document.createElement('button');b.type='button';b.textContent=new Date(row.updated_at).toLocaleString()+' · v'+row.revision;b.addEventListener('click',async()=>{const r=await api.cloud({action:'download',id:row.id});$('cloud-status').textContent=r.saved?'已保存云端数据副本':r.canceled?'':cloudErrors[r.error]||'下载未完成';});list.append(b);}$('cloud-status').textContent=response.result.items.length?'':'暂无云端副本';}catch{$('cloud-status').textContent='云端暂未连接';}finally{busy(false);}}
$('cloud-refresh').addEventListener('click',()=>loadCloud().catch(()=>{$('cloud-status').textContent='云端暂未连接';}));
$('cloud-backup').addEventListener('click',async()=>{busy(true);try{const r=await api.cloud({action:'backup'});if(!r.ok){$('cloud-status').textContent=cloudErrors[r.error]||'备份尚未完成，请重试';return;}await loadCloud();$('cloud-status').textContent='已备份到云端 · v'+r.result.revision;}finally{busy(false);}});

const creationErrors={CREATION_OS_VAULT_UNAVAILABLE:'系统凭据保护暂未就绪',CREATION_AUTH_REJECTED:'令牌已失效或未获授权',CREATION_ACCOUNT_MISMATCH:'令牌账号与当前登录账号不一致',CREATION_CONNECTION_UNAVAILABLE:'创作服务暂未连接',CREATION_INPUT_INVALID:'请核对令牌和企业空间',CREATION_HOST_NOT_READY:'工作台创作模块尚未就绪',CREATION_BUSY:'请等待当前操作完成'};
async function loadCreation(){if(!api.creation)return;const r=await api.creation({action:'state'});if(!r.ok){$('creation-status').textContent=creationErrors[r.error]||'授权状态待核对';return;}$('creation-workspace').value=r.workspace||'';$('creation-disconnect').hidden=!r.authorized;$('creation-status').textContent=r.authorized?'已保存授权 · '+r.account:'未授权';}
$('creation-open').addEventListener('click',()=>api.creation({action:'open'}));
$('creation-form').addEventListener('submit',async e=>{e.preventDefault();busy(true);const token=$('creation-token').value;try{const r=await api.creation({action:'save',token,workspace:$('creation-workspace').value.trim()});if(r.ok)await loadCreation();else $('creation-status').textContent=creationErrors[r.error]||'授权尚未保存';}finally{$('creation-token').value='';busy(false);}});
$('creation-disconnect').addEventListener('click',async()=>{busy(true);try{const r=await api.creation({action:'disconnect'});if(r.ok)await loadCreation();else $('creation-status').textContent=creationErrors[r.error]||'授权尚未移除';}finally{busy(false);}});

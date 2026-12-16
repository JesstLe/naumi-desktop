const error=new URLSearchParams(location.search).get('error');
const stageEl=document.querySelector('#stage');
if(error){document.querySelector('#spinner').hidden=true;if(stageEl)stageEl.hidden=true;document.querySelector('#error').textContent=({ACCOUNT_MODEL_SERVICE_REQUIRED:'账号模型服务尚未就绪，请稍后重新连接。',ACCOUNT_MODEL_NOT_AUTHORIZED:'当前账号尚未获得模型授权。',ACCOUNT_MODEL_UNAVAILABLE:'模型配置服务暂不可用，请稍后重试。',ACCOUNT_MODEL_STATE_INVALID:'模型配置与当前账号不匹配或文件异常。请检查登录账号后重新连接，原会话已保留。',ACCOUNT_MODEL_RESTART_REQUIRED:'请先结束本地任务并正常退出 Naumi，再重新打开以启用账号模型。',ACCOUNT_MODEL_REVISION_ROLLBACK:'模型配置版本不一致，请联系管理员。',ACCOUNT_MODEL_REGISTRY_CHANGED:'模型配置已更新，请重新连接。',INSTALL_RUNNING_TASKS:'本地服务正在工作，任务结束后重试即可同步更新。',LINKED_SERVICE_REQUIRES_STOP:'旧本地服务仍在运行，请结束旧服务后重试同步。',SERVICE_VERSION_MISMATCH:'客户端与本地服务尚未同步，请重试完成更新。',SERVICE_ACTIVE_CODE_DRIFT:'本地服务代码发生变化，请结束当前工作后重新启动。',ENTERPRISE_EXISTING_DEVICE_REQUIRES_MIGRATION:'原企业设备仍有关联，请先完成企业迁移。',ENTERPRISE_BACKEND_STATE_UNKNOWN:'原企业服务状态待确认，请正常退出后重试。'})[error]??error;document.querySelector('#retry').hidden=false;}
else{window.naumiDesktop?.onStartupStage?.(text=>{if(stageEl&&text)stageEl.textContent=text;});}
if(error&&window.naumiDesktop.connectionSettings)window.naumiDesktop.connectionState().then(state=>{document.querySelector('#settings').hidden=!state.available;}).catch(()=>{});
document.querySelector('#settings').addEventListener('click',()=>window.naumiDesktop.connectionSettings?.());
document.querySelector('#retry').addEventListener('click',()=>{document.querySelector('#retry').hidden=true;document.querySelector('#error').textContent='';document.querySelector('#spinner').hidden=false;if(stageEl){stageEl.hidden=false;stageEl.textContent='正在重新连接…';}window.naumiDesktop.retry();});

const accountButton=document.querySelector('#account');
if(accountButton&&['ACCOUNT_MODEL_STATE_INVALID','ACCOUNT_MODEL_REVISION_ROLLBACK'].includes(error)&&window.naumiDesktop?.openIdentity){
 accountButton.hidden=false;
 accountButton.addEventListener('click',async()=>{
  accountButton.disabled=true;
  try{
   const result=await window.naumiDesktop.openIdentity();
   if(!result?.ok)document.querySelector('#error').textContent='账号管理暂不可用，请等待当前任务结束后重试。';
  }finally{accountButton.disabled=false;}
 });
}

const $=id=>document.getElementById(id);
const buttons=['connect','sync_to_naumi','sync_from_naumi','disconnect'];
async function status(){
 const s=await chrome.runtime.sendMessage({action:'status'});
 $('status').textContent=s.connected?`已连接 ${s.tabs} 个标签页`:'未连接';
 $('sync_to_naumi').disabled=!s.connected;
 $('sync_from_naumi').disabled=!s.connected;
}
for(const action of buttons)$(action).onclick=async()=>{
 for(const id of buttons)$(id).disabled=true;
 try{
  const response=await chrome.runtime.sendMessage({action,pair:$('pair').value.trim()});
  if(action==='connect')$('pair').value='';
  if(!response.ok)throw Error(response.error);
  await status();
  if(action==='connect'&&response.syncedCount>0)$('status').textContent=`已连接并同步 ${response.syncedCount} 条登录态到 Naumi，所有 Bot 已共享`;
  else if(action==='sync_to_naumi')$('status').textContent=`已同步 ${response.count} 条登录态到 Naumi 内置浏览器`;
  else if(action==='sync_from_naumi')$('status').textContent=response.count>0?`已向当前页面写入 ${response.count} 条登录态并刷新`:'Naumi 内置浏览器暂无此站点的登录态';
 }catch(error){
  await status().catch(()=>{});
  $('status').textContent=error.message;
 }finally{
  $('connect').disabled=false;$('disconnect').disabled=false;
 }
};void status();
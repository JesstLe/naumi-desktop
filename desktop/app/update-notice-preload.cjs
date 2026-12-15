'use strict';
const {ipcRenderer}=require('electron');

ipcRenderer.once('naumi:notice',(_event,{forced,currentVersion,version,notes})=>{
  const get=id=>document.getElementById(id);
  const choose=choice=>ipcRenderer.send('naumi:notice-choice',choice);
  get('title').textContent=forced?'需要更新 Naumi':'更新已就绪';
  get('version').textContent=`v${currentVersion}  →  v${version}`;
  get('detail').textContent=forced?'这是强制更新。请立即重启 Naumi 以继续使用。':'新版本已下载。重启 Naumi 即可完成更新。';
  get('release').hidden=!notes;
  get('notes').textContent=notes||'';
  get('later').hidden=forced;
  if(!forced){
    get('later').addEventListener('click',()=>choose(1));
    document.addEventListener('keydown',event=>{if(event.key==='Escape')choose(1);});
  }
  get('restart').addEventListener('click',()=>choose(0));
  ipcRenderer.send('naumi:notice-ready',document.body.offsetHeight);
  document.body.classList.add('ready');
  get(forced?'restart':'later').focus({preventScroll:true});
});

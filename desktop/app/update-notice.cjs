'use strict';
const path=require('node:path');

function showUpdatePrompt(BrowserWindow,parent,{forced,currentVersion,version,notes}){
  return new Promise((resolve,reject)=>{
    const prompt=new BrowserWindow({
      parent,modal:true,show:false,frame:false,transparent:true,resizable:false,
      width:460,height:540,skipTaskbar:true,minimizable:false,maximizable:false,closable:!forced,
      title:forced?'Naumi 强制更新':'Naumi 更新',icon:path.join(__dirname,'assets/naumi.ico'),
      webPreferences:{preload:path.join(__dirname,'update-notice-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false},
    });
    const contents=prompt.webContents;
    let ready=false;
    const fail=()=>{
      if(prompt.isDestroyed())return;
      reject(Error('UPDATE_NOTICE_UNAVAILABLE'));
      prompt.destroy();
    };
    const timer=setTimeout(fail,8000);
    prompt.once('closed',()=>{clearTimeout(timer);resolve(forced?0:1);});
    contents.setWindowOpenHandler(()=>({action:'deny'}));
    contents.on('will-navigate',event=>event.preventDefault());
    contents.once('render-process-gone',fail);
    contents.once('preload-error',fail);
    contents.ipc.on('naumi:notice-ready',(event,height)=>{
      if(ready||event.senderFrame!==contents.mainFrame||!Number.isFinite(height))return;
      ready=true;
      clearTimeout(timer);
      prompt.setContentSize(460,Math.min(540,Math.max(320,Math.ceil(height))));
      prompt.show();
    });
    contents.ipc.on('naumi:notice-choice',(event,choice)=>{
      if(!ready||event.senderFrame!==contents.mainFrame)return;
      if(choice!==0&&(choice!==1||forced))return;
      resolve(choice);
      prompt.destroy();
    });
    prompt.loadFile(path.join(__dirname,'update-notice.html')).then(()=>{
      if(!prompt.isDestroyed())contents.send('naumi:notice',{forced,currentVersion,version,notes});
    }).catch(fail);
  });
}

module.exports={showUpdatePrompt};

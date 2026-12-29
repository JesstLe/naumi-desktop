'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('naumiSkydiveBar',{
  call:input=>ipcRenderer.invoke('naumi:skydive-bar',input),
  onState:listener=>{
    const handler=(_e,val)=>listener(val);
    ipcRenderer.on('naumi:skydive-bar-state',handler);
    return()=>ipcRenderer.removeListener('naumi:skydive-bar-state',handler);
  },
});

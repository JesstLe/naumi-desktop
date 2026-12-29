'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('naumiSkydiveMarker',{
  onHighlight:listener=>{
    const handler=(_e,val)=>listener(val);
    ipcRenderer.on('naumi:skydive-marker-update',handler);
    return()=>ipcRenderer.removeListener('naumi:skydive-marker-update',handler);
  },
});

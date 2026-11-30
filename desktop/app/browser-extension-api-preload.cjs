'use strict';
// Supported Electron preload seam. Only extension frames/workers receive this API.
const {contextBridge,ipcRenderer}=require('electron');
if(process.type==='service-worker'||location.protocol==='chrome-extension:'){
 const invoke=(method,args)=>ipcRenderer.invoke('naumi:extension-api',method,args);
 const listeners=new Map();
 const subscribe=(name,callback)=>{let entries=listeners.get(name);if(!entries){entries=new Map();listeners.set(name,entries);}if(entries.has(callback))return;const handler=(_e,...args)=>callback(...args);entries.set(callback,handler);ipcRenderer.on('naumi:extension-event:'+name,handler);ipcRenderer.send('naumi:extension-listen',name,true);};
 const unsubscribe=(name,callback)=>{const entries=listeners.get(name),handler=entries?.get(callback);if(handler){ipcRenderer.removeListener('naumi:extension-event:'+name,handler);entries.delete(callback);if(!entries.size)ipcRenderer.send('naumi:extension-listen',name,false);}};
 contextBridge.exposeInMainWorld('__naumiExtensionTransport',{invoke,subscribe,unsubscribe});
 contextBridge.executeInMainWorld({func:()=>{
  const bridge=globalThis.__naumiExtensionTransport,api=globalThis.chrome;if(!api?.runtime?.id)return;let lastError;
  const original=Object.getOwnPropertyDescriptor(api.runtime,'lastError');
  try{Object.defineProperty(api.runtime,'lastError',{configurable:true,get:()=>lastError??original?.get?.call(api.runtime)});}catch{}
  const call=name=>(...args)=>{const callback=typeof args.at(-1)==='function'?args.pop():null;const p=bridge.invoke(name,args).then(r=>{if(!r?.ok)throw Error(r?.error??'EXTENSION_API_FAILED');return r.result;});if(!callback)return p;p.then(v=>callback(v),e=>{lastError={message:e.message};try{callback();}finally{lastError=undefined;}});};
  const event=name=>{const callbacks=new Set();return{addListener(fn){if(typeof fn!=='function')throw TypeError('Listener required');if(!callbacks.has(fn)){callbacks.add(fn);bridge.subscribe(name,fn);}},removeListener(fn){callbacks.delete(fn);bridge.unsubscribe(name,fn);},hasListener:fn=>callbacks.has(fn),hasListeners:()=>callbacks.size};};
  const install=(namespace,methods,events)=>{const merged={...api[namespace]};for(const method of methods)merged[method]=call(namespace+'.'+method);for(const name of events)merged[name]=event(namespace+'.'+name);Object.defineProperty(api,namespace,{value:merged,enumerable:true,configurable:true});};
  install('offscreen',['createDocument','closeDocument','hasDocument'],[]);
  install('declarativeNetRequest',['getDynamicRules','updateDynamicRules','getSessionRules','updateSessionRules'],[]);
  install('cookies',['get','getAll','set','remove','getAllCookieStores'],['onChanged']);
  install('downloads',['download','search','pause','resume','cancel'],['onCreated','onChanged']);
  install('notifications',['create','clear','getAll','getPermissionLevel','update'],['onClicked','onClosed','onButtonClicked']);
  install('sessions',['getRecentlyClosed','restore'],['onChanged']);
  install('webNavigation',['getAllFrames','getFrame'],['onBeforeNavigate','onCommitted','onCompleted','onDOMContentLoaded','onErrorOccurred','onHistoryStateUpdated','onReferenceFragmentUpdated']);
  install('tabs',['get','getCurrent','query','create','update','remove'],['onCreated','onUpdated','onRemoved','onActivated']);
  api.declarativeContent={PageStateMatcher:function(o){return{...o,instanceType:'declarativeContent.PageStateMatcher'};},ShowAction:function(){return{instanceType:'declarativeContent.ShowAction'};},ShowPageAction:function(){return{instanceType:'declarativeContent.ShowPageAction'};},onPageChanged:{addRules:call('declarativeContent.addRules'),getRules:call('declarativeContent.getRules'),removeRules:call('declarativeContent.removeRules')}};
  delete globalThis.__naumiExtensionTransport;
 }});
}

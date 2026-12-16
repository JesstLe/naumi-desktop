'use strict';
// The installed executable remains the protocol, shortcut and uninstall target.
// Only the middle-platform build uses this entry. Slot code runs as the user.
const {app}=require('electron');
const path=require('node:path');
const {sha}=require('./component-format.cjs');
const {createSlots}=require('./component-slots.cjs');
app.setName('Naumi');
if(process.env.NAUMI_USER_DATA)app.setPath('userData',path.resolve(process.env.NAUMI_USER_DATA));
if(!app.requestSingleInstanceLock())app.quit();
else{
 const installed=process.resourcesPath;
 try{require('./installer-state.cjs').assertStartupAllowed(path.dirname(installed));}catch{app.exit(42);return;}
 const id=sha(JSON.stringify([installed.toLowerCase(),app.getPath('userData').toLowerCase()])).slice(0,20);
 const cache=path.join(process.env.LOCALAPPDATA,'Naumi','components',id);
 const slots=createSlots({cache,installed,baseVersion:app.getVersion(),electron:process.versions.electron});
 let resources=installed;
 try{resources=slots.start();}catch{slots.log('invalid-state');}
 app[Symbol.for('naumi.components')]={slots,resources};
 if(resources===installed)require('./main.cjs');
 else{
  try{
   const archive=path.join(resources,'app.asar');
   app.setVersion(slots.version);app.setAppPath(archive);
   require(path.join(archive,'app/main.cjs'));
  }catch{
   if(slots.reject()){app.relaunch();app.exit(1);}
   else throw Error('COMPONENT_LOAD_FAILED');
  }
 }
}

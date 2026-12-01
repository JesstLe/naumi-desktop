'use strict';
// Test-only Windows shell transaction. Electron may use the EXE basename for
// the shortcut even after app.setName(), so userData/AUMID isolation is not enough.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createHash,randomUUID}=require('node:crypto');
const hash=b=>b?createHash('sha256').update(b).digest('hex'):null;
function notify(file){if(process.platform==='win32')require('koffi').load('shell32.dll').func('void __stdcall SHChangeNotify(long event,uint32 flags,str16 item,void *other)')(0x2000,0x1005,file,null);}
function notificationTestIdentity({app,shell,directory=path.join(app.getPath('appData'),'Microsoft/Windows/Start Menu/Programs'),refresh=notify}){
 const token=randomUUID().replaceAll('-','').slice(0,16),name='Naumi QA '+token,id='com.naumi.desktop.qa.'+token,exe=path.resolve(app.getPath('exe'));
 const basename=path.basename(exe,path.extname(exe));assert(/^[a-zA-Z0-9 ._-]+$/.test(basename),'QA_EXE_NAME_INVALID');
 const files=[...new Set(['Naumi',basename])].map(n=>path.join(directory,n+'.lnk'));
 const before=new Map(files.map(file=>{if(fs.existsSync(file))assert(!fs.lstatSync(file).isSymbolicLink(),'QA_EXISTING_SHORTCUT_LINK');return[file,fs.existsSync(file)?fs.readFileSync(file):null];}));
 app.setName(name);app.setAppUserModelId(id);
 return {name,id,finish(){
  let temporaryRegistrations=0;
  for(const[file,original]of before){const actual=fs.existsSync(file)?fs.readFileSync(file):null;if(hash(actual)===hash(original))continue;
   assert(actual&&!fs.lstatSync(file).isSymbolicLink(),'PRODUCTION_SHORTCUT_CHANGED_BY_TEST');const value=shell.readShortcutLink(file);
   assert(value.appUserModelId===id&&path.resolve(value.target)===exe,'PRODUCTION_SHORTCUT_CHANGED_BY_TEST');
   assert.equal(hash(fs.readFileSync(file)),hash(actual),'QA_SHORTCUT_CONCURRENT_CHANGE');
   if(original){const stage=file+'.qa-'+token;fs.writeFileSync(stage,original,{flag:'wx'});assert.equal(hash(fs.readFileSync(file)),hash(actual),'QA_SHORTCUT_CONCURRENT_CHANGE');fs.renameSync(stage,file);}else fs.unlinkSync(file);
   refresh(file);temporaryRegistrations++;assert.equal(fs.existsSync(file)?hash(fs.readFileSync(file)):null,hash(original),'QA_SHORTCUT_RESTORE_FAILED');
  }
  const own=path.join(directory,name+'.lnk');
  if(fs.existsSync(own)){assert(!fs.lstatSync(own).isSymbolicLink(),'QA_SHORTCUT_LINK');const value=shell.readShortcutLink(own);assert.equal(value.appUserModelId,id,'QA_SHORTCUT_OWNERSHIP_CHANGED');assert.equal(path.resolve(value.target),exe,'QA_SHORTCUT_TARGET_CHANGED');fs.unlinkSync(own);}
  return {productionShortcutUnchanged:true,productionShortcutRestored:temporaryRegistrations>0,temporaryRegistrations,qaShortcutRemoved:!fs.existsSync(own),appUserModelId:id};
 }};
}
module.exports={notificationTestIdentity};

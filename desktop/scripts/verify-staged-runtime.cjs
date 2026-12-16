'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const platform=require('../app/platform-edition.cjs');
function verifyStagedRuntime(root=path.resolve(__dirname,'../..'),mode=false,target){
 const preview=mode===true||mode===platform.edition;
 const mpModels=mode===platform.modelsEdition;
 target=target??path.join(root,preview?'runtime/platform-backend':mpModels?'runtime/middle-platform-backend':'runtime/desktop-backend');
 const manifest=JSON.parse(fs.readFileSync(path.join(target,'runtime-manifest.json'))),inventory=path.join(target,'runtime-files.json');
 if(platform.isPlatformEdition(manifest,target)!==preview)throw Error('PLATFORM_TEXT_EDITION_MISMATCH');
 if(platform.isMiddlePlatformModelsEdition(manifest,target)!==mpModels)throw Error('MIDDLE_PLATFORM_MODELS_EDITION_MISMATCH');
 if(manifest.schemaVersion!==2||manifest.desktop?.profileVersion!==1||manifest.desktop?.identityProtocol!==2||manifest.dingtalk?.version!=='1.0.68'||manifest.inventorySHA256!==sha(inventory))throw Error('STAGED_MANIFEST_INVALID');
 if(manifest.version!==JSON.parse(fs.readFileSync(path.join(root,'desktop/package.json'))).version)throw Error('STAGED_VERSION_STALE');
 const files=JSON.parse(fs.readFileSync(inventory)),expected=new Set(['runtime-manifest.json','runtime-files.json']);
 const packageLayout=mpModels&&manifest.pluginLayout==='packages-v1';
 const pluginPath=rel=>packageLayout?rel.replace(/^plugins\/naumi-/, 'node_modules/@naumi/dsh-'):rel;
 for(const item of files){
  if((preview||mpModels)&&platform.privateResources.includes(path.basename(item.path).toLowerCase()))throw Error(mpModels?'MIDDLE_PLATFORM_MODELS_PRIVATE_RESOURCE':'PLATFORM_TEXT_PRIVATE_RESOURCE');
  const resolved=path.resolve(target,item.path);
  if(!resolved.startsWith(target+path.sep)||sha(resolved)!==item.sha256)throw Error('STAGED_HASH_CHANGED '+item.path);expected.add(item.path);
  if(item.path.startsWith('plugins/')||packageLayout&&item.path.startsWith('node_modules/@naumi/')){const source=path.join(root,item.path.replace('node_modules/@naumi/dsh-','plugins/naumi-'));if(!fs.existsSync(source)||sha(source)!==item.sha256)throw Error('STAGED_PLUGIN_STALE '+item.path);}
 }
 const walk=dir=>{for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,entry.name);if(entry.isSymbolicLink())throw Error('STAGED_SYMLINK');if(entry.isDirectory())walk(p);else if(!expected.has(path.relative(target,p).replaceAll('\\','/')))throw Error('STAGED_UNTRACKED_FILE');}};walk(target);
 // Catch newly added plugin files absent from an otherwise intact old inventory.
 const sourceWalk=dir=>{for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,entry.name);if(entry.isDirectory())sourceWalk(p);else if(!expected.has(pluginPath(path.relative(root,p).replaceAll('\\','/'))))throw Error('STAGED_PLUGIN_OMITTED');}};sourceWalk(path.join(root,'plugins'));
 return {files:files.length,version:manifest.version,dingtalk:manifest.dingtalk.version,hashes:'PASS'};
}
module.exports=async context=>{
 const config=context?.packager?.config;
 const ed=config?.extraMetadata?.naumiEdition;
 const preview=ed===platform.edition;
 const mpModels=ed===platform.modelsEdition;
 if(preview&&(config.extraResources?.length!==2||['','/node_modules'].some(suffix=>!config.extraResources.some(item=>item.from==='../runtime/platform-backend'+suffix&&item.to==='backend'+suffix))))throw Error('PLATFORM_TEXT_RESOURCE_CONFLICT');
 if(mpModels&&(config.extraResources?.length!==2||['','/node_modules'].some(suffix=>!config.extraResources.some(item=>item.from==='../runtime/middle-platform-backend'+suffix&&item.to==='backend'+suffix))))throw Error('MIDDLE_PLATFORM_MODELS_RESOURCE_CONFLICT');
 const result=verifyStagedRuntime(undefined,mpModels?platform.modelsEdition:preview);console.log('STAGED_RUNTIME_VERIFIED '+JSON.stringify(result));
};
module.exports.verifyStagedRuntime=verifyStagedRuntime;
if(require.main===module)module.exports().catch(e=>{console.error(e.message);process.exitCode=1;});

import {stageOperationsPython} from './stage-operations.mjs';
import platform from '../app/platform-edition.cjs';
import {stageEmbeddedModels} from './stage-embedded-models.mjs';
import {stageBrowserExtensions} from './stage-browser-extensions.mjs';
import {stageCuaDriver} from './stage-cua.mjs';
import {installNativeModelPicker,MODEL_PICKER_POLICY} from '../../scripts/native-model-picker-extension.mjs';
import {stageTrialModels} from './internal-trial-models.mjs';
import {installSidebarVisibility} from '../../scripts/native-sidebar-visibility-extension.mjs';
import fs from 'node:fs';
import {installNativeDeliveryExtensions} from '../../scripts/native-delivery-extension.mjs';
import {installNativeFileOpenExtensions} from '../../scripts/native-file-open-extension.mjs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {stageDingTalk} from './stage-dingtalk.mjs';
import {auditPackage} from '../../scripts/audit-enterprise-package.mjs';
import {installReasoningDefaults} from '../../scripts/native-reasoning-extension.mjs';
import {installAgentTriggers} from '../../scripts/native-agent-mentions-extension.mjs';
import {installNativeComposer} from '../../scripts/native-composer-extension.mjs';
import {installNativeSettings} from '../../scripts/native-settings-extension.mjs';
const project=fileURLToPath(new URL('../..',import.meta.url));
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
// Match normal production packaging: declarations and external source maps are development
// artifacts. Keep all executable JS/native files, schemas, skills, licenses and font .map data.
export function isRuntimeDevelopmentArtifact(file){return /\.d\.(?:ts|mts|cts)$|\.(?:js|mjs|cjs|css|ts|mts|cts)\.map$/i.test(file);}
export function verifyStagedImports(staged){
  const script=`import{registerHooks}from'node:module';import{pathToFileURL}from'node:url';import path from'node:path';const base=pathToFileURL(process.cwd()+path.sep).href;registerHooks({resolve(specifier,context,next){const result=next(specifier,context);if(result.url.startsWith('file:')&&!result.url.startsWith(base))throw Error('STAGED_IMPORT_OUTSIDE_BUNDLE');return result;}});await import('./node_modules/@naumi/dsh-enterprise/host.js');console.log('STAGED_HOST_IMPORT_OK no_ancestor_dependencies=1');`;
  const result=execFileSync(path.join(staged,'node.exe'),['--input-type=module','-e',script],{cwd:staged,encoding:'utf8',env:{SystemRoot:process.env.SystemRoot,PATH:path.dirname(process.execPath)}});
  if(!result.includes('STAGED_HOST_IMPORT_OK no_ancestor_dependencies=1'))throw Error('RUNTIME_IMPORT_PROBE_FAILED');return result.trim();
}
export function runtimeInventory(target){
  const files=[];
  const walk=dir=>{for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const file=path.join(dir,entry.name);if(entry.isSymbolicLink())throw Error('RUNTIME_SYMLINK_REMAINING');if(entry.isDirectory())walk(file);else files.push({path:path.relative(target,file).replaceAll('\\','/'),size:fs.statSync(file).size,sha256:sha(file)});}};
  walk(target);return files;
}
// The staged Harness graph pins 4.4.3 in dozens of separate packages. Hoist
// within its scope only. Never change the root zod or the developer checkout.
export function hoistHarnessZod(staged){
 const scope=path.join(staged,'node_modules/@deepseek-ai'),dest=path.join(scope,'node_modules/zod');
 const copies=[];
 for(const item of fs.readdirSync(scope,{withFileTypes:true})){
  if(!item.isDirectory()||item.name==='node_modules')continue;
  const pkg=path.join(scope,item.name),source=path.join(pkg,'node_modules/zod');
  const dependency=JSON.parse(fs.readFileSync(path.join(pkg,'package.json'))).dependencies?.zod;
  if(dependency&&!['4.4.3','^4.4.3'].includes(dependency))throw Error('HARNESS_ZOD_CONSTRAINT');
  if(fs.existsSync(source))copies.push(source);
 }
 if(copies.length<2)return;
 const [first,...rest]=copies,signature=JSON.stringify(runtimeInventory(first));
 if(fs.existsSync(dest)||JSON.parse(fs.readFileSync(path.join(first,'package.json'))).version!=='4.4.3'||
    rest.some(src=>JSON.stringify(runtimeInventory(src))!==signature))throw Error('HARNESS_ZOD_MISMATCH');
 fs.mkdirSync(path.dirname(dest),{recursive:true});fs.renameSync(first,dest);
 for(const src of rest)fs.rmSync(src,{recursive:true});
}
export function scanRuntimeInventory(files){
  const forbidden=/(?:^|\/)(?:\.env(?:\..*)?|\.credentials[^/]*|cookies(?:\.sqlite)?|login data|local state|web data|employee[^/]*\.sqlite(?:-wal|-shm)?|(?:market-publications|operations|model-requests|memory)\.sqlite(?:-wal|-shm)?|sessions|logs|\.git|\.dsh|browser-profiles|enterprise-workspaces|bot-sections\.json|naumi-desktop-bridge\.json|backend-link\.json|naumi-identity\.json|naumi-middle-platform-auth\.json|identity-owner\.json|identity-profiles|desktop-(?:instance|profile|profile-journal|backend|background|collaboration|enterprise|workspaces|maintenance)\.json|account-models-(?:managed|catalog|sync|runtime\.patch)\.json|creation-private|business-private|[^/]*\.vault|runtime-[^/]*\.token|device-private-key[^/]*|.*\.(?:pem|pfx|key))$/i;
  // SDK source directories named sessions are code, not a copied employee session store.
  for(const file of files)if(/(?:^|\/)naumi\/(?:commerce|checkpoints)\//i.test(file.path)||forbidden.test(file.path)||/^(?:sessions|logs|browser-profiles)\//i.test(file.path)||/(?:^|\/)(?:\.git|\.dsh|browser-profiles|identity-profiles|business-private|creation-private)\//i.test(file.path))throw Error('RUNTIME_PRIVATE_FILE '+file.path);
  return {files:files.length,forbiddenPaths:0};
}
export async function prepareRuntime({root=project,platformText=false,middlePlatformModels=false,target=path.join(root,platformText?'runtime/platform-backend':middlePlatformModels?'runtime/middle-platform-backend':'runtime/desktop-backend'),archive=process.env.NAUMI_DINGTALK_ARCHIVE,trialInput,modelPolicy=process.env.NAUMI_BUILD_MODEL_POLICY,embeddedInput=process.env.NAUMI_EMBEDDED_MODELS_FILE,bundledInput=process.env.NAUMI_BUNDLED_MODELS_FILE}={}){
  if(platformText&&middlePlatformModels)throw Error('PLATFORM_EDITION_CONFLICT');
  if(platformText!==false && (platformText!==true||trialInput||embeddedInput||bundledInput||modelPolicy||
      path.resolve(target)!==path.resolve(root,'runtime/platform-backend')))throw Error('PLATFORM_TEXT_INPUT_CONFLICT');
  if(middlePlatformModels!==false && (middlePlatformModels!==true||trialInput||embeddedInput||bundledInput||modelPolicy||
      path.resolve(target)!==path.resolve(root,'runtime/middle-platform-backend')))throw Error('MIDDLE_PLATFORM_MODELS_INPUT_CONFLICT');
  if(Object.keys(process.env).some(k=>k.startsWith('NAUMI_MODEL_PROXY_')&&process.env[k]))throw Error('RETIRED_MODEL_PROXY_BUILD_INPUT');
  if(bundledInput&&(trialInput||embeddedInput||modelPolicy||process.env.NAUMI_BUNDLED_MODELS_ACK!=='release-bundled-20261125'))throw Error('BUNDLED_RELEASE_BUILD_ACK_REQUIRED');
  if(embeddedInput&&(trialInput||process.env.NAUMI_EMBEDDED_TEST_ACK!=='two-users-accepted-20261120'||modelPolicy!=='three-options-vision-20261120'))throw Error('EMBEDDED_TEST_BUILD_ACK_REQUIRED');
  if(modelPolicy!==undefined&&modelPolicy!=='three-options-vision-20261120')throw Error('MODEL_POLICY_RESOURCE_INVALID');
  root=path.resolve(root);target=path.resolve(target);
  const runtime=path.join(root,'runtime');
  if(!target.startsWith(runtime+path.sep)||fs.existsSync(target)&&fs.lstatSync(target).isSymbolicLink())throw Error('RUNTIME_TARGET_INVALID');
  if(fs.existsSync(target)&&!fs.existsSync(path.join(target,'runtime-manifest.json')))throw Error('RUNTIME_TARGET_NOT_OWNED');
  if(!platformText&&!middlePlatformModels&&!trialInput&&!embeddedInput&&!bundledInput)throw Error('BUNDLED_RELEASE_INPUT_REQUIRED');
  if(process.versions.node!=='24.19.0'||process.platform!=='win32'||process.arch!=='x64')throw Error('RUNTIME_BUILD_PLATFORM_VERSION');
  auditPackage(path.join(root,'plugins/naumi-enterprise'),{checkInstalled:true});
  fs.mkdirSync(runtime,{recursive:true});const staged=path.join(runtime,'desktop-stage-'+randomUUID());fs.mkdirSync(staged);
  try{
    // Only runtime dependencies and source plugins are input. No user home/profile/config is copied.
    fs.cpSync(path.join(root,'node_modules'),path.join(staged,'node_modules'),{recursive:true,dereference:true,filter:source=>!source.split(path.sep).some(x=>['.cache','.bin','dingtalk-workspace-cli','agent-desktop'].includes(x))&&!isRuntimeDevelopmentArtifact(source)});
    installReasoningDefaults(path.join(staged,'node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js'));
    installNativeDeliveryExtensions(path.join(staged,'node_modules'));
    installNativeFileOpenExtensions(path.join(staged,'node_modules'));
    installNativeComposer(path.join(staged,'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js'));
    installAgentTriggers(path.join(staged,'node_modules/@deepseek-ai/dsh-client-ui-input-trigger/lib/client.js'));
    installNativeSettings(path.join(staged,'node_modules/@deepseek-ai/dsh-client-ui-settings-general/lib/client.js'));
    installNativeModelPicker(path.join(staged,'node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js'));
    installSidebarVisibility(path.join(staged,'node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js'));
    await stageOperationsPython(root);
    if(middlePlatformModels)hoistHarnessZod(staged);
    else fs.cpSync(path.join(root,'plugins'),path.join(staged,'plugins'),{recursive:true});
    for(const [source,name]of [['naumi-enterprise','dsh-enterprise'],['naumi-ui-layout','dsh-ui-layout'],['naumi-sidebar-browser','dsh-sidebar-browser']])fs.cpSync(path.join(root,'plugins',source),path.join(staged,'node_modules/@naumi',name),{recursive:true});
    await stageCuaDriver(path.join(staged,'node_modules/@naumi/dsh-enterprise'));
    if(!middlePlatformModels)await stageCuaDriver(path.join(staged,'plugins/naumi-enterprise'));
    fs.copyFileSync(process.execPath,path.join(staged,'node.exe'));
    const defaults=path.join(staged,'defaults');fs.mkdirSync(defaults);
    fs.writeFileSync(path.join(defaults,'profile.json'),JSON.stringify({name:'naumi-profile-web',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@deepseek-ai/dsh-experimental-agent-team-profile','@naumi/dsh-enterprise']}}},null,2));
    fs.writeFileSync(path.join(defaults,'profile.yml'),'- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: 2026-09-28.1\n');
    fs.writeFileSync(path.join(defaults,'home.yml'),'- id: ui-theme\n  config:\n    preference: light\n- id: session-log-deepseek\n  config:\n    enabled: false\n');
    fs.cpSync(path.join(root,'desktop/upstream'),path.join(staged,'licenses/harness-browser'),{recursive:true});
    const dingtalk=await stageDingTalk(staged,{archive});
    const closure=auditPackage(path.join(staged,'node_modules/@naumi/dsh-enterprise'),{checkInstalled:true,dependencyRoot:path.join(staged,'node_modules')});
    verifyStagedImports(staged);
    const trial=trialInput?stageTrialModels(staged,trialInput):null;
    const embeddedModels=embeddedInput?stageEmbeddedModels(staged,embeddedInput):null;
    const bundledModels=bundledInput?stageEmbeddedModels(staged,bundledInput,{bundled:true}):null;
    const browserExtensions=await stageBrowserExtensions(staged);
    const inventory=runtimeInventory(staged),scan=scanRuntimeInventory(inventory);
    if((platformText||middlePlatformModels) && inventory.some(file=>platform.privateResources.includes(path.basename(file.path).toLowerCase())))throw Error(middlePlatformModels?'MIDDLE_PLATFORM_MODELS_PRIVATE_RESOURCE':'PLATFORM_TEXT_PRIVATE_RESOURCE');
    fs.writeFileSync(path.join(staged,'runtime-files.json'),JSON.stringify(inventory,null,2)+'\n');
    const manifest={product:'Naumi',...trial?{edition:'internal-trial',trial}:{},...embeddedModels?{edition:'embedded-test',embeddedModels}:{},...bundledModels?{edition:'bundled-models',bundledModels}:{},schemaVersion:2,desktop:{profileVersion:1,identityProtocol:2,maintenanceProtocol:1,workspaceProtocol:1},version:JSON.parse(fs.readFileSync(path.join(root,'desktop/package.json'))).version,node:process.versions.node,harness:'0.2.2-rc.1',desktopEngine:'cua',cuaDriver:'0.54.0',dingtalk,personalCredentials:!!trial||!!embeddedModels||!!bundledModels,browserProfiles:false,bootstrap:'offline',nodeSHA256:sha(path.join(staged,'node.exe')),inventorySHA256:sha(path.join(staged,'runtime-files.json')),closure,scan};
    if(bundledModels)manifest.modelControl={mode:'bundled',version:1,outputLimit:'provider-default'};
    if(platformText){
      manifest.edition=platform.edition;
      manifest.modelControl=platform.control;
      platform.isPlatformEdition(manifest,staged);
    }
    if(middlePlatformModels){
      manifest.edition=platform.modelsEdition;
      manifest.pluginLayout='packages-v1';
      manifest.accountModels={required:true,authority:'middle-platform',origin:'https://zt.naumi.top'};
      manifest.modelControl=platform.modelsControl;
      manifest.modelRecovery={version:1,retiredSelection:'explicit-map',failureMessages:'classified',diagnostics:'account-local-no-content'};
      platform.isMiddlePlatformModelsEdition(manifest,staged);
    }
    manifest.androidWorkspace={version:1,mode:'optional-on-demand',platform:'win32-x64',androidApi:35,pinSHA256:sha(path.join(staged,'node_modules/@naumi/dsh-enterprise/android-runtime-pin.json')),agentTool:'naumi_android',data:'account-local-persistent',googlePlay:false};
    manifest.browserExtensions=browserExtensions;
    manifest.browserExtensionObservation={protocolVersion:1,scope:'current-tab',action:'extensions',prompt:'required-context'};
    manifest.marketPublication={protocolVersion:1,accountBound:true,mode:'conversation-native-tools'};
    manifest.commerceSkills={protocolVersion:1,provider:'naumi-commerce',names:['naumi-taobao-ask-everyone','naumi-tmall-review-monitor'],browser:'native',storage:'account-local'};
    manifest.operationsSkills={protocolVersion:1,provider:'naumi-operations',names:['naumi-shipping-watch','naumi-keyword-opportunities','naumi-operations-daily','naumi-product-preflight','naumi-support-drafts','naumi-table-files'],storage:'account-local',python:'3.12.9'};
    if(bundledModels){manifest.modelControl.transport='direct';manifest.modelRecovery={version:1,retiredSelection:'explicit-map',failureMessages:'classified',diagnostics:'account-local-no-content'};}
    if(modelPolicy)manifest.modelPolicy=modelPolicy;
    manifest.modelPicker=MODEL_PICKER_POLICY;
    fs.writeFileSync(path.join(staged,'runtime-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
    // Publish only after import/closure/content checks. Preserve the preceding bundle for rollback.
    let previous=null;if(fs.existsSync(target)){previous=target+'.previous-'+randomUUID();fs.renameSync(target,previous);}
    try{fs.renameSync(staged,target);}catch(e){if(previous)fs.renameSync(previous,target);throw e;}
    return {target,previous,...manifest};
  }catch(e){
    if(path.resolve(staged).startsWith(runtime+path.sep))fs.rmSync(staged,{recursive:true,force:true});
    throw e;
  }
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const result=await prepareRuntime({platformText:process.argv.includes('--platform-text'),middlePlatformModels:process.argv.includes('--middle-platform')});console.log('DESKTOP_RUNTIME_READY '+JSON.stringify({edition:result.edition,node:result.node,harness:result.harness,dingtalk:result.dingtalk.version,files:result.scan.files,closure:result.closure.status,forbiddenPaths:result.scan.forbiddenPaths,previous:result.previous}));
}

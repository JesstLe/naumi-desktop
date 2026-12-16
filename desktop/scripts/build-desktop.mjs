// Keep electron-builder's stock two-pass uninstaller/signing/size validation.
// Its nsis.script option bypasses that pipeline, so substitute presentation only
// at the pinned computeFinalScript boundary, in this build process, never on disk.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import platform from '../app/platform-edition.cjs';
const root=fileURLToPath(new URL('../..',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
export function installPathBudget(files){
 if(!Array.isArray(files)||!files.length)throw Error('NSIS_PATH_INVENTORY_REQUIRED');
 // nsisunz's Win32 destination buffer is MAX_PATH, including the NUL. Compute
 // admission from the longest real shipped backend path, not a guessed UX cap.
 const longest=Math.max(...files.map(file=>path.win32.join('resources','backend',file.path).length),48);
 const maxInstallDirChars=259-1-longest;
 if(!Number.isInteger(maxInstallDirChars)||maxInstallDirChars<32)throw Error('NSIS_PAYLOAD_PATH_BUDGET_EXHAUSTED');
 return {maxInstallDirChars,longestPayloadPathChars:longest,maxDestinationChars:259};
}
export function presentationScript(raw,engine,metadata){
 const normalized=raw.replaceAll('\r\n','\n');
 if(sha(normalized)!==metadata.originalEngineSHA256 || sha(engine)!==metadata.modifiedEngineSHA256 ||
 engine!==normalized.replace('!include "assistedInstaller.nsh"','!include "${NAUMI_WIZARD_DIR}\\pages.nsh"').replace('!include "installUtil.nsh"','!include "${NAUMI_WIZARD_DIR}\\install-util.nsh"'))throw Error('NSIS_PRESENTATION_SOURCE_CHANGED');
 return engine;
}
export function installPresentationHook(Target,engine,metadata){
 const original=Target.prototype.computeFinalScript;
 if(typeof original!=='function'||original.length!==3)throw Error('NSIS_BUILD_INTERFACE_CHANGED');
 Target.prototype.computeFinalScript=function(raw,isInstaller,archs){
  return original.call(this,presentationScript(raw,engine,metadata),isInstaller,archs);
 };
 return ()=>{Target.prototype.computeFinalScript=original;};
}
export async function buildDesktop(args=process.argv.slice(2)){
 const require=createRequire(import.meta.url),{build,Platform,Arch}=require('electron-builder');
 const {NsisTarget}=require('app-builder-lib/out/targets/nsis/NsisTarget.js');
 const dir=path.join(root,'desktop/installer'),metadata=JSON.parse(fs.readFileSync(path.join(dir,'UPSTREAM.json')));
 const pkg=JSON.parse(fs.readFileSync(path.join(root,'desktop/package.json')));
 if(pkg.build.nsis.script)throw Error('NSIS_CUSTOM_SCRIPT_BYPASSES_STOCK_UNINSTALLER');
 if(require('app-builder-lib/package.json').version!==metadata.version)throw Error('NSIS_BUILDER_VERSION_CHANGED');
 for(const arg of args)if(arg!=='--dir'&&arg!=='--reuse-packaged'&&arg!=='--internal-trial'&&arg!=='--platform-text'&&arg!=='--middle-platform'&&!arg.startsWith('--output='))throw Error('UNKNOWN_BUILD_ARGUMENT '+arg);
 const preview=args.includes('--platform-text');
 const mpModels=args.includes('--middle-platform');
 if(preview&&mpModels)throw Error('PLATFORM_EDITION_CONFLICT');
 if(preview&&(!args.includes('--dir')||args.some(a=>!['--dir','--platform-text'].includes(a))))throw Error('PLATFORM_TEXT_PREVIEW_ONLY');
 const output=preview?path.join(root,'runtime/naumi-platform-preview'):mpModels?(args.find(a=>a.startsWith('--output='))?.slice('--output='.length)??path.join(root,args.includes('--dir')?'runtime/naumi-middle-platform-preview':'runtime/naumi-middle-platform-release')):args.find(a=>a.startsWith('--output='))?.slice('--output='.length);
 const stockUtil=fs.readFileSync(require.resolve('app-builder-lib/templates/nsis/include/installUtil.nsh'),'utf8').replaceAll('\r\n','\n'),modifiedUtil=fs.readFileSync(path.join(dir,'install-util.nsh'),'utf8');if(sha(stockUtil)!==metadata.installUtilOriginalSHA256||sha(modifiedUtil)!==metadata.installUtilModifiedSHA256)throw Error('NSIS_SHORTCUT_POLICY_SOURCE_CHANGED');
 const backend=path.join(root,preview?'runtime/platform-backend':mpModels?'runtime/middle-platform-backend':'runtime/desktop-backend');
 const trial=args.includes('--internal-trial'),manifest=JSON.parse(fs.readFileSync(path.join(backend,'runtime-manifest.json')));
 if(platform.isPlatformEdition(manifest,backend)!==preview)throw Error('PLATFORM_TEXT_EDITION_MISMATCH');
 if(platform.isMiddlePlatformModelsEdition(manifest,backend)!==mpModels)throw Error('MIDDLE_PLATFORM_MODELS_EDITION_MISMATCH');
 if(trial!==(manifest.edition==='internal-trial'))throw Error('TRIAL_BUILD_EDITION_MISMATCH');
 if(trial&&args.includes('--reuse-packaged'))throw Error('TRIAL_REUSE_FORBIDDEN');
 const callerCwd=process.cwd();
 const budget=installPathBudget(JSON.parse(fs.readFileSync(path.join(backend,'runtime-files.json'))));
 fs.writeFileSync(path.join(root,'runtime/installer-path-budget.nsh'),'!define NAUMI_MAX_INSTALLDIR_CHARS '+budget.maxInstallDirChars+'\n!define NAUMI_BUNDLED_NODE "'+path.join(backend,'node.exe')+'"\n');
 console.log('NSIS_PATH_BUDGET '+JSON.stringify(budget));
 const restore=installPresentationHook(NsisTarget,fs.readFileSync(path.join(dir,'engine.nsi'),'utf8'),metadata);
 try{
  process.chdir(path.join(root,'desktop'));
  console.log('NAUMI_BUILDER stock_uninstaller=1 stock_signing=1 stock_size_check=1 engine_delta=2');
  const config={
   ...output?{directories:{output}}:{},
   ...trial?{win:{artifactName:'Naumi-Test-Setup-${version}-${arch}.${ext}'},extraMetadata:{naumiEdition:'internal-trial'}}:{},
   ...preview?{
    extraMetadata:{naumiEdition:platform.edition},
    extraResources:pkg.build.extraResources.map(item=>({...item,from:item.from.replace('runtime/desktop-backend','runtime/platform-backend')})),
   }:{},
   ...mpModels?{
    extraMetadata:{naumiEdition:platform.modelsEdition,main:'app/component-entry.cjs'},
    extraResources:pkg.build.extraResources.map(item=>({...item,from:item.from.replace('runtime/desktop-backend','runtime/middle-platform-backend')})),
   }:{},
  };
  // An inline override appends extraResources to package.json, mixing the two model editions.
  const isolatedConfig=path.join(root,mpModels?'runtime/middle-platform-builder.json':'runtime/platform-builder.json');
  if(preview||mpModels)fs.writeFileSync(isolatedConfig,JSON.stringify({...pkg.build,...config,directories:{...pkg.build.directories,output}}));
  const artifacts=await build({...args.includes('--reuse-packaged')?{prepackaged:path.join(root,'runtime/naumi-desktop-release/win-unpacked')}:{},projectDir:path.join(root,'desktop'),targets:Platform.WINDOWS.createTarget(args.includes('--dir')?'dir':'nsis',Arch.x64),publish:'never',...((output||trial)?{config:(preview||mpModels)?isolatedConfig:config}:{})});
  if(!trial&&!args.includes('--dir')&&!mpModels){const {verifyModelPickerDistribution}=await import('../../scripts/verify-model-picker-distribution.mjs');const release=output??path.join(root,'runtime/naumi-desktop-release');await verifyModelPickerDistribution({root,release});const {verifyBrowserExtensionDistribution}=await import('../../scripts/browser-extension-distribution.mjs');verifyBrowserExtensionDistribution({root,release});const {verifyMarketPublicationDistribution}=await import('../../scripts/market-publication-distribution.mjs');verifyMarketPublicationDistribution({root,release});const {verifyAndroidDistribution}=await import('../../scripts/android-distribution.mjs');verifyAndroidDistribution({root,release});}
  return artifacts;
 }finally{restore();process.chdir(callerCwd);}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)await buildDesktop();

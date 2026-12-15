import {buildMotion} from './installer-motion.mjs';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';import sharp from 'sharp';
const root=fileURLToPath(new URL('../..',import.meta.url)),dir=path.join(root,'desktop/installer'),upstream=path.join(root,'desktop/node_modules/app-builder-lib/templates/nsis'),sha=b=>createHash('sha256').update(b).digest('hex');
const engine=fs.readFileSync(path.join(upstream,'installer.nsi'),'utf8').replaceAll('\r\n','\n'),marker='!include "assistedInstaller.nsh"';if(engine.split(marker).length!==2)throw Error('INSTALLER_ENGINE_CHANGED');
fs.mkdirSync(path.join(dir,'assets'),{recursive:true});fs.writeFileSync(path.join(dir,'engine.nsi'),engine.replace(marker,'!include "${NAUMI_WIZARD_DIR}\\pages.nsh"').replace('!include "installUtil.nsh"','!include "${NAUMI_WIZARD_DIR}\\install-util.nsh"'));
const assisted=fs.readFileSync(path.join(upstream,'assistedInstaller.nsh'),'utf8').replaceAll('\r\n','\n'),start=assisted.indexOf('!macro initMultiUser');if(start<0)throw Error('INSTALLER_MULTIUSER_CHANGED');fs.writeFileSync(path.join(dir,'multiuser-init.nsh'),assisted.slice(start));
const util=fs.readFileSync(path.join(upstream,'include/installUtil.nsh'),'utf8').replaceAll('\r\n','\n'),macroStart=util.indexOf('!macro setIsTryToKeepShortcuts'),macroEnd=util.indexOf('!macroend',macroStart)+'!macroend'.length;if(macroStart<0||macroEnd<macroStart)throw Error('SHORTCUT_POLICY_UPSTREAM_CHANGED');const policy=fs.readFileSync(path.join(dir,'upgrade-shortcuts.nsh'),'utf8').replaceAll('\r\n','\n').replace('!macroundef setIsTryToKeepShortcuts\n','');fs.writeFileSync(path.join(dir,'install-util.nsh'),util.slice(0,macroStart)+policy.trim()+'\n'+util.slice(macroEnd));
function bmpFromRGB(rgb,width,height){const stride=Math.ceil(width*3/4)*4,bmp=Buffer.alloc(54+stride*height);bmp.write('BM');bmp.writeUInt32LE(bmp.length,2);bmp.writeUInt32LE(54,10);bmp.writeUInt32LE(40,14);bmp.writeInt32LE(width,18);bmp.writeInt32LE(height,22);bmp.writeUInt16LE(1,26);bmp.writeUInt16LE(24,28);bmp.writeUInt32LE(stride*height,34);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const s=(y*width+x)*3,t=54+(height-1-y)*stride+x*3;bmp[t]=rgb[s+2];bmp[t+1]=rgb[s+1];bmp[t+2]=rgb[s];}return bmp;}
const rgba=await sharp(path.join(root,'plugins/naumi-enterprise/assets/symbol.svg')).resize(88,88).flatten({background:'#ffffff'}).removeAlpha().raw().toBuffer();fs.writeFileSync(path.join(dir,'assets/logo.bmp'),bmpFromRGB(rgba,88,88));
async function surface(name,width,height,body,overlays=[]){
 const svg=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`);
 const rgb=await sharp(svg,{density:144}).resize(width*2,height*2).composite(overlays).flatten({background:'#fff'}).removeAlpha().raw().toBuffer();
 fs.writeFileSync(path.join(dir,'assets',name+'.bmp'),bmpFromRGB(rgb,width*2,height*2));
}
const primary='#006de5',secondary='#f0f1f4';
for(const [name,d] of [['minimize','M10 16h12'],['dismiss','M11 11l10 10m0-10L11 21']]){
 await surface('action-'+name,32,32,`<rect width="32" height="32" fill="white"/><circle cx="16" cy="16" r="16" fill="${secondary}"/><path d="${d}" fill="none" stroke="#3a3b42" stroke-width="1.5" stroke-linecap="round"/>`);
}
for(const [name,label,width,height,fill] of [
 ['install','安装 Naumi',160,44,primary],['uninstall','卸载 Naumi',160,44,'#d72d30'],
 ['done','完成',160,44,primary],['reopen','重新打开',160,44,primary],
 ['close','关闭',88,44,secondary],['cancel','取消',88,44,secondary],['browse','更改',84,40,secondary],
]){
 await surface('action-'+name,width,height,`
  <rect width="100%" height="100%" fill="#fff"/>
  <rect x="1" y="1" width="${width-2}" height="${height-2}" rx="11" fill="${fill}"/>
  <text x="50%" y="50%" dy=".35em" text-anchor="middle" font-family="Microsoft YaHei UI, sans-serif" font-size="14" font-weight="600" fill="${fill===secondary?'#24252a':'#fff'}">${label}</text>`);
}
await surface('path',414,40,`
 <rect width="414" height="40" fill="white"/>
 <rect x="1" y="1" width="412" height="38" rx="10" fill="#f5f6f8" stroke="#e3e5ea"/>`);
const gallery=path.join(root,'design/installer-motion');
const readGallery=name=>fs.readFileSync(path.join(gallery,name),'utf8');
const symbol=fs.readFileSync(path.join(root,'desktop/app/assets/symbol.svg')).toString('base64');
const version=JSON.parse(fs.readFileSync(path.join(root,'desktop/package.json'))).version;
const html=readGallery('index.html')
 .replace('<link rel="stylesheet" href="preview.css">',()=>`<style>${readGallery('preview.css')}</style>`)
 .replace('<script src="motion.js"></script>',()=>`<script>${readGallery('motion.js')}</script>`)
 .replace('../../desktop/app/assets/symbol.svg','data:image/svg+xml;base64,'+symbol)
 .replace(/<span>v[\d.]+<\/span>/,`<span>v${version}</span>`)
 .replace('<head>',`<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`);
const web=path.join(root,'runtime/installer-web');
fs.mkdirSync(web,{recursive:true});
await buildMotion(web);
fs.writeFileSync(path.join(web,'motion.html'),html);
execFileSync('pwsh',['-NoProfile','-File',path.join(root,'desktop/scripts/build-installer-motion.ps1'),'-OutputDir',web],{stdio:'inherit'});
fs.writeFileSync(path.join(dir,'UPSTREAM.json'),JSON.stringify({package:'app-builder-lib',version:JSON.parse(fs.readFileSync(path.join(root,'desktop/node_modules/app-builder-lib/package.json'))).version,originalEngineSHA256:sha(engine),modifiedEngineSHA256:sha(fs.readFileSync(path.join(dir,'engine.nsi'))),engineChanges:['assisted presentation include','manual same-directory upgrade shortcut capability policy'],multiuserSHA256:sha(assisted.slice(start)),installUtilOriginalSHA256:sha(util),installUtilModifiedSHA256:sha(fs.readFileSync(path.join(dir,'install-util.nsh'))),maintenanceHook:'maintenance.nsh',runtimeNamesHiddenBy:'SetDetailsPrint none and hidden native file status/log controls'},null,2)+'\n');
console.log('INSTALLER_UI_GENERATED engine_delta=2 logo=1 maintenance=retained');

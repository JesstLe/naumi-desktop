import fs from 'node:fs';
import path from 'node:path';
import {TextDecoder} from 'node:util';
import {validatePackage,filePath,MAX_PACKAGE_BYTES,fail} from './market-contract.js';

const decoder=new TextDecoder('utf-8',{fatal:true});
function within(root,file){const relative=path.relative(root,file);if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))fail('MARKET_SOURCE_OUTSIDE_WORKSPACE');return relative;}
export function plainMarketPath(root,file){
 within(root,file);let p=file;for(;;){const s=fs.lstatSync(p);if(s.isSymbolicLink())fail('MARKET_SOURCE_LINK');if(p===root)break;p=path.dirname(p);}return file;
}
function read(root,file,max=MAX_PACKAGE_BYTES){
 plainMarketPath(root,file);const fd=fs.openSync(file,'r');try{const before=fs.fstatSync(fd);if(!before.isFile()||before.size>max)fail('MARKET_SOURCE_FILE_INVALID');const b=fs.readFileSync(fd);const after=fs.fstatSync(fd),current=fs.lstatSync(file);if(before.dev!==current.dev||before.ino!==current.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||current.isSymbolicLink()||b.length>max)fail('MARKET_SOURCE_CHANGED');return b;}finally{fs.closeSync(fd);}
}
function json(bytes){try{return JSON.parse(decoder.decode(bytes));}catch{fail('MARKET_SOURCE_JSON_INVALID');}}
/** Same explicit manifest/files contract as the existing packaging CLI. Never
 * recurse, execute package code or include the whole workspace automatically. */
export function readMarketPackage(workspace,source){
 if(typeof source!=='string'||!source.trim()||source.length>4096)fail('MARKET_SOURCE_REQUIRED');
 const root=fs.realpathSync(workspace),target=path.resolve(root,source);plainMarketPath(root,target);
 if(fs.lstatSync(target).isFile()){if(!/\.naumi-plugin\.json$/i.test(target))fail('MARKET_SOURCE_MANIFEST_REQUIRED');return validatePackage(json(read(root,target)));}
 if(!fs.lstatSync(target).isDirectory())fail('MARKET_SOURCE_FILE_INVALID');
 const manifest=json(read(root,path.join(target,'naumi.market.json'),65536));
 if(!Array.isArray(manifest.files)||manifest.files.length>100)fail('MARKET_INVALID_FILES');let total=0;
 const files=manifest.files.map(declared=>{const relative=filePath(typeof declared==='string'?declared:declared?.path),bytes=read(root,path.resolve(target,relative));total+=bytes.length;if(total>MAX_PACKAGE_BYTES)fail('MARKET_PACKAGE_TOO_LARGE',413);const binary=/\.(?:png|jpe?g|webp|gif|woff2?)$/i.test(relative);let content;try{content=binary?bytes.toString('base64'):decoder.decode(bytes);}catch{fail('MARKET_SOURCE_ENCODING_INVALID');}return{path:relative,encoding:binary?'base64':'utf8',content};});
 return validatePackage({...manifest,files});
}

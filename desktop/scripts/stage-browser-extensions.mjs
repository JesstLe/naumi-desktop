import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),catalog=require('../app/browser-extension-catalog.json'),pack=require('../app/browser-extension-package.cjs');
export function verifyBuiltinBytes(item,bytes){
 if(bytes.length!==item.bytes||pack.hash(bytes)!==item.sha256)throw Error('BROWSER_PLUGIN_PACKAGE_CHANGED');
 const value=pack.inspectPackage(pack.unzip(bytes));
 if(!value.signed||value.name!==item.name||value.version!==item.version)throw Error('BROWSER_PLUGIN_IDENTITY_MISMATCH');
 return {...value,builtin:item.id,origin:item.homepage};
}
export async function stageBrowserExtensions(target,{download=fetch,archive=process.env.NAUMI_DIANTOUSHi_ARCHIVE}={}){
 const entries=[];
 for(const item of catalog.extensions.filter(x=>x.autoInstall)){
  let bytes;if(archive)bytes=fs.readFileSync(archive);else{const response=await download(item.url,{redirect:'error',signal:AbortSignal.timeout(60000)});if(!response.ok)throw Error('BROWSER_PLUGIN_DOWNLOAD_FAILED');const chunks=[];let count=0;for await(const chunk of response.body){count+=chunk.length;if(count>item.bytes)throw Error('BROWSER_PLUGIN_PACKAGE_CHANGED');chunks.push(Buffer.from(chunk));}bytes=Buffer.concat(chunks);}
  verifyBuiltinBytes(item,bytes);
  const relative='defaults/browser-extensions/'+item.id+'.crx',file=path.join(target,relative);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes,{flag:'wx'});
  entries.push({id:item.id,version:item.version,bytes:bytes.length,sha256:item.sha256,path:relative,autoInstall:true});
 }
 return {version:1,mode:'bundled-account-defaults',extensions:entries};
}

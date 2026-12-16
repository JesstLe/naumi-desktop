'use strict';
const crypto=require('node:crypto');
const publicKey=crypto.createPublicKey({key:Buffer.from('MCowBQYDK2VwAyEA7rfTIu+YTQeWv0Q2ArLEQ0ltye+EZNuSBW/GFhgE22E=','base64'),type:'spki',format:'der'});
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const versionOK=v=>typeof v==='string'&&/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v);
function newer(v,old){
 if(!versionOK(v)||!versionOK(old))return false;
 const a=v.split('.').map(Number),b=old.split('.').map(Number);
 return (a[0]-b[0]||a[1]-b[1]||a[2]-b[2])>0;
}
function group(file){
 if(file.startsWith('node_modules/@naumi/dsh-enterprise/third-party/'))return 'drivers';
 if(file.startsWith('node_modules/@naumi/'))return 'plugins';
 if(file.startsWith('node_modules/@deepseek-ai/libreoffice-kit-win32-x64/'))return 'office';
 if(file.startsWith('node_modules/@deepseek-ai/'))return 'harness';
 if(file.startsWith('node_modules/'))return 'libraries';
 if(file==='node.exe')return 'node';
 if(/^(defaults|licenses|bin|runtime)\//.test(file))return 'resources';
 throw Error('UNKNOWN_COMPONENT');
}
function partition(rows){
 const groups=new Map(),seen=new Set();
 for(const {path:file,size,sha256} of rows){
  if(typeof file!=='string'||file.split('/').some(p=>!p||/[. ]$|[\\:\x00-\x1f*?"<>|]|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))||
     seen.has(file.toLowerCase())||!Number.isSafeInteger(size)||size<0||size>256*1024*1024||!/^[a-f0-9]{64}$/.test(sha256))throw Error('BAD_COMPONENT_PATH');
  seen.add(file.toLowerCase());
  const name=group(file);
  if(!groups.has(name))groups.set(name,[]);
  groups.get(name).push({path:file,size,sha256});
 }
 return groups;
}
function readIndex(bytes,{version,electron,installerSHA512,key=publicKey}){
 const {payload,signature}=JSON.parse(bytes);
 if(!crypto.verify(null,Buffer.from(JSON.stringify(payload)),key,Buffer.from(signature,'base64')))throw Error('COMPONENT_SIGNATURE');
 if(payload.protocol!==1||payload.product!=='naumi-win-x64-middle-platform'||!versionOK(version)||payload.version!==version||
    payload.electron!==electron||payload.installerSHA512!==installerSHA512)throw Error('COMPONENT_INCOMPATIBLE');
 for(const [name,part]of Object.entries(payload.parts)){
  if(!/^(client|inventory|node|drivers|plugins|office|harness|libraries|resources)$/.test(name)||
     !Number.isSafeInteger(part.bytes)||part.bytes<1||part.bytes>384*1024*1024||
     !/^[a-f0-9]{64}$/.test(part.sha256)||!/^[a-f0-9]{64}$/.test(part.content))throw Error('COMPONENT_INVALID');
 }
 if(!payload.parts.client||!payload.parts.inventory)throw Error('COMPONENT_INCOMPLETE');
 return payload;
}
const filename=name=>'naumi-'+name+'.gz';
const indexName='naumi-components.json';
module.exports={sha,partition,readIndex,filename,indexName,newer,versionOK};

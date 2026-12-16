'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {pipeline}=require('node:stream/promises'),{createGzip}=require('node:zlib');
const {sha,partition,filename,indexName,readIndex}=require('../app/component-format.cjs');
const {isMiddlePlatformModelsEdition}=require('../app/platform-edition.cjs');
async function buildComponents({output,resources,version,electron,installerSHA512,key}){
 const backend=path.join(resources,'backend'),read=name=>fs.readFileSync(path.join(backend,name));
 const manifest=read('runtime-manifest.json'),meta=JSON.parse(manifest),inventory=read('runtime-files.json');
 if(!isMiddlePlatformModelsEdition(meta,backend)||meta.version!==version||meta.pluginLayout!=='packages-v1'||meta.inventorySHA256!==sha(inventory))throw Error('COMPONENT_RELEASE_INVALID');
 const parts={},assets=[];
 async function pack(name,content,chunks){
  const dest=path.join(output,filename(name));
  await pipeline(chunks,createGzip({level:6}),fs.createWriteStream(dest));
  parts[name]={content,bytes:fs.statSync(dest).size,sha256:sha(fs.readFileSync(dest))};
  assets.push(dest);
 }
 const client=fs.readFileSync(path.join(resources,'app.asar'));
 await pack('client',sha(client),[client]);
 await pack('inventory',meta.inventorySHA256,[inventory]);
 for(const [name,files]of partition(JSON.parse(inventory))){
  function* chunks(){
   for(const file of files){
    const data=read(file.path);
    if(data.length!==file.size||sha(data)!==file.sha256)throw Error('COMPONENT_FILE_CHANGED '+file.path);
    yield data;
   }
  }
  await pack(name,sha(JSON.stringify(files)),chunks());
 }
 const payload={protocol:1,product:'naumi-win-x64-middle-platform',version,electron,installerSHA512,manifest:manifest.toString(),parts};
 const signature=crypto.sign(null,Buffer.from(JSON.stringify(payload)),key).toString('base64');
 const signed=JSON.stringify({payload,signature});
 readIndex(signed,{version,electron,installerSHA512});
 const index=path.join(output,indexName);fs.writeFileSync(index,signed);
 return [index,...assets];
}
async function releaseAssets(output,version,installer){
 const electron=require('../package.json').devDependencies.electron;
 const installerSHA512=crypto.createHash('sha512').update(fs.readFileSync(installer)).digest('base64');
 const key=fs.readFileSync(path.join(process.env.LOCALAPPDATA,'NaumiReleaseSigning/component-v1.pem'));
 return buildComponents({output,resources:path.join(output,'win-unpacked/resources'),version,electron,installerSHA512,key});
}
module.exports={buildComponents,releaseAssets};

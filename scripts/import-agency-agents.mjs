import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {parse} from 'yaml';
const root=fileURLToPath(new URL('../',import.meta.url));
export const SOURCE_REPOSITORY='https://github.com/jnMetaCode/agency-agents-zh';
export const SOURCE_COMMIT='2994192a4a95bfafcd3239c72b8d170bf1ceb762';
const departments=['academic','company','design','engineering','finance','game-development','gis','healthcare','hr','legal','marketing','paid-media','product','project-management','research','sales','security','spatial-computing','specialized','supply-chain','support','testing'];
function files(dir){return fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en')).flatMap(e=>{const f=path.join(dir,e.name);if(e.isSymbolicLink())throw Error('AGENCY_SOURCE_LINK');return e.isDirectory()?files(f):e.isFile()&&e.name.endsWith('.md')?[f]:[];});}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export function importAgencyAgents(source,{target=path.join(root,'plugins/naumi-enterprise/agency-agents')}={}){
 source=path.resolve(source);const commit=execFileSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).trim();if(commit!==SOURCE_COMMIT)throw Error('AGENCY_SOURCE_PIN_MISMATCH');if(execFileSync('git',['-C',source,'status','--porcelain','--untracked-files=all'],{encoding:'utf8'}).trim())throw Error('AGENCY_SOURCE_DIRTY');
 const checked=file=>{const st=fs.lstatSync(file);if(st.isSymbolicLink()||!st.isFile()||st.size>262144)throw Error('AGENCY_SOURCE_FILE_INVALID');return fs.readFileSync(file);};
 const license=checked(path.join(source,'LICENSE')),rows=[],names=new Set();
 for(const department of departments){
  const dir=path.join(source,department);if(fs.lstatSync(dir).isSymbolicLink())throw Error('AGENCY_SOURCE_LINK');
  for(const file of files(dir)){
   const relative=path.relative(dir,file).split(path.sep).join('/'),basename=path.basename(file);
   const bytes=checked(file),text=bytes.toString('utf8'),match=text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);if(!match)continue;
   const meta=parse(match[1]);if(!meta?.name)continue;
   const id=basename.slice(0,-3);if(!/^[a-z0-9][a-z0-9-]{0,140}$/.test(id)||names.has(id)||typeof meta.name!=='string'||typeof meta.description!=='string'||!text.slice(match[0].length).trim())throw Error('AGENCY_ROLE_INVALID');names.add(id);
   rows.push({id,name:meta.name,description:meta.description,department,...typeof meta.emoji==='string'?{emoji:meta.emoji}:{},file:`roles/${department}/${relative}`,bytes:bytes.length,sha256:sha(bytes),content:bytes});
  }
 }
 if(rows.length!==328)throw Error('AGENCY_ROLE_COUNT_MISMATCH');
 if(fs.existsSync(target)&&fs.readdirSync(target).length)throw Error('AGENCY_TARGET_NOT_EMPTY');
 fs.mkdirSync(target,{recursive:true});fs.writeFileSync(path.join(target,'LICENSE'),license);
 for(const row of rows){const file=path.join(target,row.file);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,row.content);}
 const index={version:1,repository:SOURCE_REPOSITORY,commit,license:'MIT',licenseSHA256:sha(license),departments,roles:rows.map(({content,...row})=>row)};
 const bytes=Buffer.from(JSON.stringify(index,null,2)+'\n');fs.writeFileSync(path.join(target,'index.json'),bytes);
 const pin={version:1,repository:SOURCE_REPOSITORY,commit,roles:rows.length,departments:departments.length,indexSHA256:sha(bytes),licenseSHA256:sha(license)};fs.writeFileSync(path.join(path.dirname(target),'agency-agents-pin.json'),JSON.stringify(pin,null,2)+'\n');
 return pin;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const i=process.argv.indexOf('--source');if(i<0||!process.argv[i+1])throw Error('AGENCY_EXPLICIT_SOURCE_REQUIRED');console.log('AGENCY_IMPORTED '+JSON.stringify(importAgencyAgents(process.argv[i+1])));}

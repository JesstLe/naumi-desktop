import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import pin from './agency-agents-pin.json' with {type:'json'};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const defaultRoot=fileURLToPath(new URL('./agency-agents/',import.meta.url));
function readPlain(root,relative,max){
 if(typeof relative!=='string'||relative.includes('..')||path.isAbsolute(relative))throw Error('AGENCY_ASSET_PATH_INVALID');
 const file=path.resolve(root,relative);if(!file.startsWith(path.resolve(root)+path.sep))throw Error('AGENCY_ASSET_PATH_INVALID');
 for(let p=file;;p=path.dirname(p)){if(fs.lstatSync(p).isSymbolicLink())throw Error('AGENCY_ASSET_LINK');if(p===path.resolve(root))break;}
 const st=fs.statSync(file);if(!st.isFile()||st.size>max)throw Error('AGENCY_ASSET_INVALID');return fs.readFileSync(file);
}
export class AgencyCatalog{
 constructor({root=defaultRoot,expectedPin=pin}={}){
  this.root=path.resolve(root);this.pin=Object.freeze({...expectedPin});
  const bytes=readPlain(this.root,'index.json',1048576);if(sha(bytes)!==this.pin.indexSHA256)throw Error('AGENCY_INDEX_CHANGED');
  const index=JSON.parse(bytes);if(index.version!==1||index.commit!==this.pin.commit||index.repository!==this.pin.repository||index.license!=='MIT'||index.roles.length!==this.pin.roles||index.departments.length!==this.pin.departments)throw Error('AGENCY_INDEX_INVALID');
  if(sha(readPlain(this.root,'LICENSE',16384))!==this.pin.licenseSHA256)throw Error('AGENCY_LICENSE_CHANGED');
  this.departments=Object.freeze([...index.departments]);this.rows=new Map();
  for(const row of index.roles){if(!/^[a-z0-9][a-z0-9-]{0,140}$/.test(row.id)||this.rows.has(row.id)||!this.departments.includes(row.department)||!/^roles\/[a-z0-9/-]+\.md$/.test(row.file)||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>262144||!/^[a-f0-9]{64}$/.test(row.sha256)||typeof row.name!=='string'||typeof row.description!=='string')throw Error('AGENCY_ROLE_INVALID');this.rows.set(row.id,Object.freeze({...row}));}
 }
 search({query='',department,offset=0,limit=12}={}){
  if(typeof query!=='string'||query.length>200||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>30)throw Error('AGENCY_SEARCH_INVALID');
  if(department!==undefined&&!this.departments.includes(department))throw Error('AGENCY_DEPARTMENT_UNKNOWN');
  const terms=query.normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean);
  const rows=[...this.rows.values()].filter(row=>(!department||row.department===department)&&terms.every(t=>(row.id+' '+row.name+' '+row.description+' '+row.department).normalize('NFKC').toLocaleLowerCase().includes(t)));
  return {sourceCommit:this.pin.commit,total:rows.length,offset,nextOffset:offset+limit<rows.length?offset+limit:null,departments:[...this.departments],roles:rows.slice(offset,offset+limit).map(({id,name,description,department,emoji})=>({id,name,description,department,...emoji?{emoji}:{}}))};
 }
 read(id){
  const row=this.rows.get(id);if(!row)throw Error('AGENCY_ROLE_NOT_FOUND');const bytes=readPlain(this.root,row.file,262144);if(bytes.length!==row.bytes||sha(bytes)!==row.sha256)throw Error('AGENCY_ROLE_CHANGED');
  const text=bytes.toString('utf8'),match=text.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);if(!match)throw Error('AGENCY_ROLE_INVALID');
  return {...row,sourceCommit:this.pin.commit,body:text.slice(match[0].length).trim()};
 }
}

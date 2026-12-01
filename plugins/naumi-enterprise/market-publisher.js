import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {digest,uuid,exact,fail,packageMetadata} from './market-contract.js';
import {readMarketPackage,plainMarketPath} from './market-package.js';
const API='/api/plugin-market/v1';
const code=e=>/^MARKET_[A-Z_]+$/.test(e?.message)?e.message:'MARKET_UNAVAILABLE_NO_REPLAY';
const uncertain=e=>!Number.isInteger(e.status)||e.status>=500||['MARKET_ACCOUNT_CHANGED','MARKET_RESPONSE_INVALID','MARKET_UNAVAILABLE_NO_REPLAY'].includes(e.message);
/** Local publication journal. Remote draft/release ownership stays in MarketStore;
 * cookies remain in the existing desktop bridge. No remote writes on startup. */
export class MarketPublisher{
 constructor({home,transport,workingDirectory,clock=Date.now}){Object.assign(this,{home,transport,workingDirectory,clock});this.db=null;}
 store(){if(this.db)return this.db;const home=fs.realpathSync(this.home),dir=path.join(home,'naumi');if(!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});plainMarketPath(home,dir);const file=path.join(dir,'market-publications.sqlite');for(const suffix of ['','-wal','-shm'])if(fs.existsSync(file+suffix))plainMarketPath(home,file+suffix);this.db=new DatabaseSync(file);fs.chmodSync(file,0o600);this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS previews(id TEXT PRIMARY KEY,session TEXT NOT NULL,account TEXT NOT NULL,origin TEXT NOT NULL,actor TEXT NOT NULL,digest TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS publications(id TEXT PRIMARY KEY,preview TEXT NOT NULL UNIQUE,session TEXT NOT NULL,account TEXT NOT NULL,origin TEXT NOT NULL,actor TEXT NOT NULL,digest TEXT NOT NULL,phase TEXT NOT NULL,draft_operation TEXT NOT NULL,publish_operation TEXT NOT NULL,draft TEXT,release TEXT,error TEXT,updated INTEGER NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS publication_content ON publications(account,origin,actor,digest);
 `);return this.db;}
 close(){this.db?.close();this.db=null;}
 binding(){const d=this.transport.descriptor?.(),m=d?.market??d;if(!m||m.protocolVersion!==1||!/^https?:\/\//.test(m.origin??'')||!(/^[a-f0-9]{64}$/).test(m.accountBinding??''))fail('MARKET_ACCOUNT_BINDING_REQUIRED',401);return{account:m.accountBinding,origin:m.origin};}
 async identity(signal,expected){signal?.throwIfAborted();const binding=this.binding();if(expected&&(binding.account!==expected.account||binding.origin!==expected.origin))fail('MARKET_ACCOUNT_CHANGED',409);const response=await this.transport.request(API+'/me',{expectedAccount:binding.account,signal}),id=response?.user?.id;if(typeof id!=='string'||!id||id.length>256)fail('MARKET_IDENTITY_INVALID',503);if(expected&&id!==expected.actor)fail('MARKET_ACCOUNT_CHANGED',409);const after=this.binding();if(after.account!==binding.account||after.origin!==binding.origin)fail('MARKET_ACCOUNT_CHANGED',409);return{...binding,actor:id,name:response.user.name};}
 session(agent){const id=agent?.session?.id;if(typeof id!=='string'||!id||id.length>256)fail('MARKET_CALLER_REQUIRED',403);return id;}
 async prepare(agent,{source},signal){const session=this.session(agent),workspace=await this.workingDirectory(agent,signal);signal?.throwIfAborted();if(!workspace)fail('MARKET_WORKSPACE_REQUIRED');const bundle=readMarketPackage(workspace,source),hash=digest(bundle),owner=await this.identity(signal);
  if(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{24,}|AKIA[A-Z0-9]{16})\b/.test(JSON.stringify(bundle)))fail('MARKET_SECRET_IN_PACKAGE');
  const db=this.store();db.prepare('DELETE FROM previews WHERE created<? AND id NOT IN (SELECT preview FROM publications)').run(this.clock()-30*60*1000);if(db.prepare('SELECT count(*) AS n FROM previews WHERE id NOT IN (SELECT preview FROM publications)').get().n>=100)fail('MARKET_PUBLICATION_HISTORY_FULL',409);
  const id=randomUUID();db.prepare('INSERT INTO previews VALUES(?,?,?,?,?,?,?,?)').run(id,session,owner.account,owner.origin,owner.actor,hash,JSON.stringify(bundle),this.clock());
  return{status:'PREPARED',previewId:id,digest:hash,author:{id:owner.actor,name:owner.name},...packageMetadata(bundle),files:bundle.files.map(f=>({path:f.path,sha256:digest(f.encoding==='base64'?Buffer.from(f.content,'base64'):Buffer.from(f.content)),bytes:Buffer.byteLength(f.content,f.encoding==='base64'?'base64':'utf8')})),uploadBytes:Buffer.byteLength(JSON.stringify(bundle)),published:false};
 }
 row(id){uuid(id);const row=this.store().prepare('SELECT * FROM publications WHERE id=?').get(id);if(!row)fail('MARKET_PUBLICATION_NOT_FOUND',404);return row;}
 preview(id){uuid(id);const row=this.store().prepare('SELECT * FROM previews WHERE id=?').get(id);if(!row)fail('MARKET_PREVIEW_NOT_FOUND',404);if(digest(JSON.parse(row.body))!==row.digest)fail('MARKET_PREVIEW_INTEGRITY');return row;}
 owned(row,agent,owner){if(row.session!==this.session(agent))fail('MARKET_PUBLICATION_SESSION_REQUIRED',403);if(row.account!==owner.account||row.origin!==owner.origin||row.actor!==owner.actor)fail('MARKET_ACCOUNT_CHANGED',409);}
 change(row,phase,values={}){const next={...row,...values,phase,updated:this.clock()};const n=this.store().prepare('UPDATE publications SET phase=?,draft=?,release=?,error=?,updated=? WHERE id=? AND phase=?').run(next.phase,next.draft??null,next.release??null,next.error??null,next.updated,row.id,row.phase);return n.changes?this.row(row.id):null;}
 result(row){const p=this.preview(row.preview),bundle=JSON.parse(p.body),release=row.release?JSON.parse(row.release):null;return{status:row.phase==='VERIFY_PENDING'?'COMMITTED_VERIFY_PENDING':row.phase,operationId:row.id,previewId:row.preview,title:bundle.title,slug:bundle.slug,version:bundle.version,digest:row.digest,authorId:row.actor,remoteOperationIds:{draft:row.draft_operation,publish:row.publish_operation},...(row.draft?{draft:JSON.parse(row.draft)}:{}),...release?{publication:release}:{},...(row.error?{error:row.error}:{}),published:row.phase==='PUBLISHED',committed:!!release,noAutomaticReplay:true};}
 async publish(agent,args,signal){exact(args,['previewId','expectedDigest','operationId']);uuid(args.operationId);const preview=this.preview(args.previewId);if(args.expectedDigest!==preview.digest)fail('MARKET_PREVIEW_INTEGRITY');const owner=await this.identity(signal);this.owned(preview,agent,owner);const db=this.store();
  let row=db.prepare('SELECT * FROM publications WHERE id=?').get(args.operationId);
  if(row){this.owned(row,agent,owner);if(row.preview!==preview.id)fail('MARKET_OPERATION_CONFLICT',409);return row.phase==='PREPARED'?this.startDraft(agent,row,signal):row.phase==='DRAFT_SAVED'?this.continuePublish(agent,row,signal):this.result(row);}
  const prior=db.prepare('SELECT * FROM publications WHERE account=? AND origin=? AND actor=? AND digest=?').get(owner.account,owner.origin,owner.actor,preview.digest);if(prior){this.owned(prior,agent,owner);return{...this.result(prior),deduplicated:true};}
  if(this.clock()-preview.created>30*60*1000)fail('MARKET_PREVIEW_EXPIRED',409);
  const inserted=db.prepare('INSERT OR IGNORE INTO publications(id,preview,session,account,origin,actor,digest,phase,draft_operation,publish_operation,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(args.operationId,preview.id,preview.session,preview.account,preview.origin,preview.actor,preview.digest,'PREPARED',randomUUID(),randomUUID(),this.clock());
  if(!inserted.changes){const existing=db.prepare('SELECT * FROM publications WHERE preview=? OR id=? OR (account=? AND origin=? AND actor=? AND digest=?)').get(preview.id,args.operationId,owner.account,owner.origin,owner.actor,preview.digest);if(!existing||existing.id===args.operationId&&existing.preview!==preview.id)fail('MARKET_OPERATION_CONFLICT',409);this.owned(existing,agent,owner);return this.result(existing);}
  row=this.row(args.operationId);if(row.preview!==preview.id)fail('MARKET_OPERATION_CONFLICT',409);return this.startDraft(agent,row,signal);
 }
 async startDraft(agent,row,signal){const id=row.id,preview=this.preview(row.preview);if(row.phase!=='PREPARED')return this.result(row);if(this.clock()-preview.created>30*60*1000)fail('MARKET_PREVIEW_EXPIRED',409);row=this.change(row,'DRAFT_PENDING');if(!row)return this.result(this.row(id));
  try{signal?.throwIfAborted();await this.identity(signal,row);const draft=await this.transport.request(API+'/drafts',{method:'POST',expectedAccount:row.account,signal,body:{operationId:row.draft_operation,expectedRevision:0,package:JSON.parse(preview.body)}});uuid(draft?.id);if(!Number.isSafeInteger(draft.revision)||draft.revision<1)fail('MARKET_RESPONSE_INVALID',503);row=this.change(row,'DRAFT_SAVED',{draft:JSON.stringify(draft)});}
  catch(error){const saved=this.change(row,uncertain(error)?'UNKNOWN_DRAFT':'REJECTED',{error:code(error)});return this.result(saved??this.row(id));}
  return this.continuePublish(agent,row,signal);
 }
 async continuePublish(agent,row,signal){const id=row.id,preview=this.preview(row.preview);
  try{signal?.throwIfAborted();await this.identity(signal,row);row=this.change(row,'PUBLISH_PENDING');if(!row)return this.result(this.row(id));const draft=JSON.parse(row.draft),release=await this.transport.request(API+'/publish',{method:'POST',expectedAccount:row.account,signal,body:{operationId:row.publish_operation,draftId:draft.id,expectedRevision:draft.revision}});uuid(release?.id);const bundle=JSON.parse(preview.body);if(release.version!==bundle.version||release.digest!==row.digest)fail('MARKET_RESPONSE_INVALID',503);row=this.change(row,'VERIFY_PENDING',{release:JSON.stringify(release)});}
  catch(error){if(!row)return this.result(this.row(id));const saved=this.change(row,row.phase==='PUBLISH_PENDING'?(uncertain(error)?'UNKNOWN_PUBLISH':'REJECTED'):'DRAFT_SAVED',{error:code(error)});return this.result(saved??this.row(id));}
  return this.verify(agent,row,signal);
 }
 async verify(agent,row,signal){if(!row.release)return this.result(row);try{const owner=await this.identity(signal,row);this.owned(row,agent,owner);const release=JSON.parse(row.release),detail=await this.transport.request(API+'/packages/'+release.id,{expectedAccount:row.account,signal});if(detail.id!==release.id||detail.author?.id!==row.actor||detail.mine!==true||!detail.versions?.some(v=>v.version===release.version&&v.digest===row.digest))fail('MARKET_PUBLICATION_VERIFY_FAILED',503);const phase=detail.visibility==='published'?'PUBLISHED':'COMMITTED_NOT_VISIBLE';return this.result(this.change(row,phase,{error:null})??this.row(row.id));}catch(error){return this.result(this.change(row,'VERIFY_PENDING',{error:code(error)})??this.row(row.id));}}
 async status(agent,{operationId},signal){const row=this.row(operationId),owner=await this.identity(signal,row);this.owned(row,agent,owner);return row.release?this.verify(agent,row,signal):this.result(row);}
}

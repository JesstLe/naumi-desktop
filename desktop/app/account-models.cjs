'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomic}=require('./profile.cjs');
const {randomBytes}=require('node:crypto');
const LEGACY_CANVAS_ORIGIN='https://47.105.59.142';
const MP_CACHE_FILE='account-models-cache.vault';
const MP_REFRESH_INTERVAL_MS=60*60*1000;
const MP_OUTAGE_GRACE_MS=24*60*60*1000;
const MP_MAX_TTL_MS=24*60*60*1000+600000;
function isLegacy47Marker(value){
 return Boolean(value&&value.version===1&&value.origin===LEGACY_CANVAS_ORIGIN&&typeof value.subject==='string'&&value.subject.includes('@')&&Number.isSafeInteger(value.revision)&&/^[a-f0-9]{64}$/.test(value.deviceId));
}
function validManagedMarker(value,subject,origin){
 return Boolean(value&&value.version===1&&value.subject===subject&&value.origin===origin&&Number.isSafeInteger(value.revision)&&/^[a-f0-9]{64}$/.test(value.deviceId));
}
function readCanonicalMiddlePlatformMarker(active,expectedSubject){
 if(!active?.canonicalRoot||active.canonicalRoot===active.root)return null;
 const file=path.join(active.canonicalRoot,'account-models-managed.json');
 if(!fs.existsSync(file)||fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>16384)return null;
 try{const v=JSON.parse(fs.readFileSync(file,'utf8'));return validManagedMarker(v,expectedSubject,active.origin)?v:null;}catch{return null;}
}
function validDirectBaseURL(value){
 try{
  const u=new URL(value);
  return !u.username&&!u.password&&!u.search&&!u.hash&&(u.protocol==='https:'||(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)));
 }catch{return false;}
}
const PERMANENT_BOOTSTRAP_ERRORS=new Set([
 'ACCOUNT_MODEL_LOGIN_REQUIRED',
 'ACCOUNT_MODEL_ACCOUNT_DISABLED',
 'ACCOUNT_MODEL_SERVICE_REQUIRED',
 'ACCOUNT_MODEL_ACCOUNT_CHANGED',
 'ACCOUNT_MODEL_REVISION_ROLLBACK',
 'ACCOUNT_MODEL_STATE_INVALID',
]);
const RETRYABLE_BOOTSTRAP_ERRORS=new Set([
 'ACCOUNT_MODEL_UNAVAILABLE',
 'ACCOUNT_MODEL_PROVISION_FAILED',
 'ACCOUNT_MODEL_REFRESH_TIMEOUT',
]);
const sleep=ms=>new Promise(resolve=>{const t=setTimeout(resolve,ms);t.unref?.();});
class AccountModelsSession{
 constructor({identity,clock=Date.now,fetcher=null,safeStorage=null,retryDelays=[700],timeoutMs=18000,mpRefreshIntervalMs=MP_REFRESH_INTERVAL_MS,mpOutageGraceMs=MP_OUTAGE_GRACE_MS,outageCooldownMs=5*60*1000}){Object.assign(this,{identity,clock,fetcher,safeStorage,retryDelays,timeoutMs,mpRefreshIntervalMs,mpOutageGraceMs,outageCooldownMs});this.running=0;this.value=null;this.owner=null;this.flight=null;this.lastFailedAt=0;}
 _canEncrypt(){
  try{return Boolean(this.safeStorage&&typeof this.safeStorage.isEncryptionAvailable==='function'&&this.safeStorage.isEncryptionAvailable()&&this.safeStorage.getSelectedStorageBackend?.()!=='basic_text');}catch{return false;}
 }
 _saveCache(root,origin,payload){
  if(!root||!this._canEncrypt())return;
  try{
   const file=path.join(root,MP_CACHE_FILE);
   if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())return;
   const encrypted=this.safeStorage.encryptString(JSON.stringify({version:1,origin,payload})).toString('base64');
   atomic(file,{version:1,origin,encrypted:true,value:encrypted,savedAt:new Date(this.clock()).toISOString()});
  }catch{}
 }
 _readCache(root,origin,expectedSubject,deviceId){
  if(!root||!this._canEncrypt())return null;
  const file=path.join(root,MP_CACHE_FILE);
  if(!fs.existsSync(file))return null;
  try{
   const st=fs.lstatSync(file);
   if(!st.isFile()||st.isSymbolicLink()||st.size>524288)return null;
   const record=JSON.parse(fs.readFileSync(file,'utf8'));
   if(!record||record.version!==1||record.origin!==origin||record.encrypted!==true||typeof record.value!=='string')return null;
   const parsed=JSON.parse(this.safeStorage.decryptString(Buffer.from(record.value,'base64')));
   const p=parsed?.payload;
   if(!parsed||parsed.version!==1||parsed.origin!==origin||!p||p.protocol!==2||p.mode!=='middle-platform-newapi'||p.subject!==expectedSubject||p.deviceId!==deviceId||!Array.isArray(p.routes)||!p.routes.length||typeof p.token!=='string'||!p.token.startsWith('sk-')||!Number.isSafeInteger(p.graceUntil)||p.graceUntil<=this.clock())return null;
   return p;
  }catch{return null;}
 }
 clearCache(root){
  if(!root)return;
  try{const file=path.join(root,MP_CACHE_FILE);if(fs.existsSync(file)&&!fs.lstatSync(file).isSymbolicLink())fs.unlinkSync(file);}catch{}
 }
 async bootstrap({force=false,allowGraceFallback=false}={}){
  const runtime=this.identity(),active=runtime?.active;if(!active||!runtime.client){this.value=null;throw Error('ACCOUNT_MODEL_LOGIN_REQUIRED');}
  if(this.owner!==active){this.owner=active;this.value=null;}
  const isMiddlePlatform=active.user?.authMode==='middle-platform';
  if(!force&&this.value){
   const freshUntil=isMiddlePlatform?(this.value.nextRefreshAt??this.value.expiresAt):this.value.expiresAt-60000;
   if(freshUntil>this.clock())return this.value;
   if(isMiddlePlatform&&Math.max(this.value.graceUntil??0,this.value.expiresAt)>this.clock()&&this.lastFailedAt>0&&this.clock()-this.lastFailedAt<this.outageCooldownMs)return this.value;
  }
  if(this.flight){if(this.flight.owner===active)return this.flight.promise;throw Error('ACCOUNT_MODEL_ACCOUNT_CHANGED');}
  const expectedSubject=isMiddlePlatform?('zt-user:'+active.user.userId):active.user.email;
  const marker=path.join(active.root,'account-models-managed.json');let previous=null;let retiredLegacyMarker=false;
  if(fs.existsSync(marker)){
   if(fs.lstatSync(marker).isSymbolicLink()||fs.statSync(marker).size>16384)throw Error('ACCOUNT_MODEL_STATE_INVALID');
   let parsed;try{parsed=JSON.parse(fs.readFileSync(marker,'utf8'));}catch{throw Error('ACCOUNT_MODEL_STATE_INVALID');}
   const isMigratedLegacy=isMiddlePlatform&&isLegacy47Marker(parsed)&&(Boolean(active.migratedFrom)||fs.existsSync(path.join(active.root,'identity-migration-receipt.json')));
   if(isMigratedLegacy){
    retiredLegacyMarker=true;
    const backup=path.join(active.root,'account-models-managed.legacy-47.json');
    if(!fs.existsSync(backup)){try{fs.copyFileSync(marker,backup,fs.constants.COPYFILE_EXCL);}catch{}}
    previous=readCanonicalMiddlePlatformMarker(active,expectedSubject);
   }else{
    if(!validManagedMarker(parsed,expectedSubject,active.origin))throw Error('ACCOUNT_MODEL_STATE_INVALID');
    previous=parsed;
   }
  }
  const deviceId=previous?.deviceId??randomBytes(32).toString('hex');
  const promise=(async()=>{this.running++;try{
   if(isMiddlePlatform){
    const jwt=runtime.client.getToken?.();
    if(!jwt){this.value=null;throw Error('ACCOUNT_MODEL_LOGIN_REQUIRED');}
    const doFetch=this.fetcher??runtime.client.fetcher??globalThis.fetch;
    const delays=Array.isArray(this.retryDelays)?this.retryDelays:[];
    let lastError=null;
    for(let attempt=0;attempt<=delays.length;attempt++){
     if(attempt>0)await sleep(delays[attempt-1]);
     try{
      const response=await doFetch(active.origin+'/api/open/desktop/models/bootstrap',{method:'POST',redirect:'error',cache:'no-store',headers:{Accept:'application/json','Content-Type':'application/json',Authorization:'Bearer '+jwt,'User-Agent':'Mozilla/5.0 NaumiDesktop/0.4.37'},body:JSON.stringify({deviceId}),signal:AbortSignal.timeout(this.timeoutMs)});
      if(this.identity()!==runtime||runtime.active!==active)throw Error('ACCOUNT_MODEL_ACCOUNT_CHANGED');
      if(response.status===401){await response.body?.cancel().catch(()=>{});this.value=null;this.clearCache(active.root);throw Error('ACCOUNT_MODEL_LOGIN_REQUIRED');}
      if(response.status===403){await response.body?.cancel().catch(()=>{});this.value=null;this.clearCache(active.root);throw Error('ACCOUNT_MODEL_ACCOUNT_DISABLED');}
      if(response.status===404){await response.body?.cancel().catch(()=>{});this.value=null;throw Error('ACCOUNT_MODEL_SERVICE_REQUIRED');}
      if(response.status>=500){await response.body?.cancel().catch(()=>{});throw Error('ACCOUNT_MODEL_UNAVAILABLE');}
      if(!response.headers.get('content-type')?.includes('application/json'))throw Error('ACCOUNT_MODEL_RESPONSE_INVALID');
      let n=0,chunks=[];for await(const c of response.body){n+=c.length;if(n>524288)throw Error('ACCOUNT_MODEL_RESPONSE_TOO_LARGE');chunks.push(Buffer.from(c));}
      let body;try{body=JSON.parse(Buffer.concat(chunks));}catch{throw Error('ACCOUNT_MODEL_RESPONSE_INVALID');}
      if(!response.ok||body?.code!==200){
       if(body?.code===401){this.value=null;this.clearCache(active.root);throw Error('ACCOUNT_MODEL_LOGIN_REQUIRED');}
       if(body?.code===403){this.value=null;this.clearCache(active.root);throw Error('ACCOUNT_MODEL_ACCOUNT_DISABLED');}
       const errCode=/^ACCOUNT_MODEL_[A-Z_]+$/.test(body?.msg??'')?body.msg:'ACCOUNT_MODEL_UNAVAILABLE';
       if(!RETRYABLE_BOOTSTRAP_ERRORS.has(errCode))this.value=null;
       throw Error(errCode);
      }
      const v=body.data;
      if(!v||v.protocol!==2||v.mode!=='middle-platform-newapi'||v.subject!==expectedSubject||v.deviceId!==deviceId||!Number.isSafeInteger(v.revision)||v.revision<1||!Number.isSafeInteger(v.expiresAt)||v.expiresAt<=this.clock()||v.expiresAt>this.clock()+MP_MAX_TTL_MS||typeof v.token!=='string'||!v.token.startsWith('sk-')||v.token.length<16||v.token.length>256||/[\s\x00-\x1f\x7f]/.test(v.token)||!Array.isArray(v.routes)||!v.routes.length||v.routes.length>100)throw Error('ACCOUNT_MODEL_RESPONSE_INVALID');
      for(const row of v.routes){
       if(!/^[a-zA-Z0-9_-]{1,100}$/.test(row.id)||row.provider!=='naumi-account-'+row.id||!validDirectBaseURL(row.baseURL)||!['openai-completions','openai-responses','anthropic-messages'].includes(row.api)||typeof row.wireModel!=='string'||!row.wireModel.trim()||!row.model?.id||!row.model?.name||!Number.isSafeInteger(row.model.contextWindow)||row.model.contextWindow<=0||!Number.isSafeInteger(row.model.maxTokens)||row.model.maxTokens<=0)throw Error('ACCOUNT_MODEL_RESPONSE_INVALID');
      }
      if(new Set(v.routes.map(x=>x.id)).size!==v.routes.length)throw Error('ACCOUNT_MODEL_RESPONSE_INVALID');
      if(fs.existsSync(marker)){if(fs.lstatSync(marker).isSymbolicLink())throw Error('ACCOUNT_MODEL_STATE_INVALID');const old=JSON.parse(fs.readFileSync(marker,'utf8'));if(!(retiredLegacyMarker&&isLegacy47Marker(old))&&(old.deviceId!==deviceId||old.subject!==v.subject||old.origin!==active.origin||old.revision>v.revision))throw Error('ACCOUNT_MODEL_REVISION_ROLLBACK');}
      if(this.identity()!==runtime||runtime.active!==active)throw Error('ACCOUNT_MODEL_ACCOUNT_CHANGED');
      atomic(marker,{version:1,subject:v.subject,origin:active.origin,deviceId,revision:v.revision});
      const now=this.clock();
      const enriched={...v,fetchedAt:now,nextRefreshAt:now+this.mpRefreshIntervalMs,graceUntil:Math.max(v.expiresAt,now+this.mpOutageGraceMs)};
      this._saveCache(active.root,active.origin,enriched);
      this.lastFailedAt=0;
      this.value=enriched;return enriched;
     }catch(err){
      const code=/^ACCOUNT_MODEL_[A-Z_]+$/.test(err?.message??'')?err.message:(err?.name==='TimeoutError'||/aborted due to timeout|timed?\s*out/i.test(String(err?.message??''))?'ACCOUNT_MODEL_REFRESH_TIMEOUT':'ACCOUNT_MODEL_UNAVAILABLE');
      lastError=Error(code);
      if(PERMANENT_BOOTSTRAP_ERRORS.has(code)||!RETRYABLE_BOOTSTRAP_ERRORS.has(code))throw lastError;
     }
    }
    if(!force&&this.value&&Math.max(this.value.graceUntil??0,this.value.expiresAt)>this.clock()){this.lastFailedAt=this.clock();return this.value;}
    if(allowGraceFallback){
     const fallback=(this.value&&Math.max(this.value.graceUntil??0,this.value.expiresAt)>this.clock())?this.value:this._readCache(active.root,active.origin,expectedSubject,deviceId);
     if(fallback){this.lastFailedAt=this.clock();this.value={...fallback,nextRefreshAt:this.clock(),stale:true};return this.value;}
    }
    throw lastError;
   }
   // Legacy protocol 1 (Canvas cookie gateway)
   const response=await runtime.client.session.fetch(active.origin+'/api/desktop-models/v1/bootstrap',{method:'POST',credentials:'include',redirect:'error',cache:'no-store',headers:{Accept:'application/json','Content-Type':'application/json','x-naumi-account-models':'1',Origin:active.origin},body:JSON.stringify({deviceId}),signal:AbortSignal.timeout(10000)});
   if(this.identity()!==runtime||runtime.active!==active)throw Error('ACCOUNT_MODEL_ACCOUNT_CHANGED');
   // All distributed accounts require the central authority, including first login.
   if(response.status===404){await response.body?.cancel();this.value=null;throw Error('ACCOUNT_MODEL_SERVICE_REQUIRED');}
   if(!response.headers.get('content-type')?.includes('application/json'))throw Error('ACCOUNT_MODEL_RESPONSE_INVALID');let n=0,chunks=[];for await(const c of response.body){n+=c.length;if(n>524288)throw Error('ACCOUNT_MODEL_RESPONSE_TOO_LARGE');chunks.push(Buffer.from(c));}let v;try{v=JSON.parse(Buffer.concat(chunks));}catch{throw Error('ACCOUNT_MODEL_RESPONSE_INVALID');}
   if(!response.ok){this.value=null;throw Error(/^ACCOUNT_MODEL_[A-Z_]+$/.test(v.error)?v.error:'ACCOUNT_MODEL_UNAVAILABLE');}
   // Permit up to 60s of issuer/device clock skew; the gateway still enforces its exact 5m TTL.
   if(v.protocol!==1||v.subject!==active.user.email||v.deviceId!==deviceId||!Number.isSafeInteger(v.revision)||v.revision<1||!Number.isSafeInteger(v.expiresAt)||v.expiresAt<=this.clock()||v.expiresAt>this.clock()+360000||typeof v.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v.token)||!Array.isArray(v.routes)||!v.routes.length||v.routes.length>100)throw Error('ACCOUNT_MODEL_RESPONSE_INVALID');
   for(const row of v.routes){if(!/^[a-zA-Z0-9_-]{1,100}$/.test(row.id)||row.provider!=='naumi-account-'+row.id||row.baseURL!==active.origin+'/api/desktop-models/v1/gateway/'+row.id||!['openai-completions','openai-responses','anthropic-messages'].includes(row.api)||!row.model?.id)throw Error('ACCOUNT_MODEL_RESPONSE_INVALID');}
   if(new Set(v.routes.map(x=>x.id)).size!==v.routes.length)throw Error('ACCOUNT_MODEL_RESPONSE_INVALID');
   if(fs.existsSync(marker)){if(fs.lstatSync(marker).isSymbolicLink())throw Error('ACCOUNT_MODEL_STATE_INVALID');const old=JSON.parse(fs.readFileSync(marker));if(old.deviceId!==deviceId||old.subject!==v.subject||old.origin!==active.origin||old.revision>v.revision)throw Error('ACCOUNT_MODEL_REVISION_ROLLBACK');}
   if(this.identity()!==runtime||runtime.active!==active)throw Error('ACCOUNT_MODEL_ACCOUNT_CHANGED');atomic(marker,{version:1,subject:v.subject,origin:active.origin,deviceId,revision:v.revision});this.value=v;return v;
  }catch(e){
   const code=/^ACCOUNT_MODEL_[A-Z_]+$/.test(e.message)?e.message:'ACCOUNT_MODEL_UNAVAILABLE';
   if(this.owner===active&&(PERMANENT_BOOTSTRAP_ERRORS.has(code)||!this.value||Math.max(this.value.graceUntil??0,this.value.expiresAt)<=this.clock()))this.value=null;
   throw Error(code);
  }finally{this.running--;}})();
  const flight={owner:active,promise};this.flight=flight;try{return await promise;}finally{if(this.flight===flight)this.flight=null;}
 }
}
module.exports={AccountModelsSession};

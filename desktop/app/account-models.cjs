'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomic}=require('./profile.cjs');
const {randomBytes,createHash}=require('node:crypto');
const LEGACY_CANVAS_ORIGIN='https://47.105.59.142';
const MP_CACHE_FILE='account-models-cache.vault';
const MP_REFRESH_INTERVAL_MS=60*60*1000;
// Middle-platform users receive their personal long-lived api.tdhcodex.com sk-... token.
// Local encrypted model config remains usable indefinitely during middle-platform outages;
// revocation is enforced both via authoritative JSON 401/403 from the middle platform and
// immediate upstream key deletion on api.tdhcodex.com.
const MP_OUTAGE_GRACE_MS=10*365*24*60*60*1000;
const MP_MAX_TTL_MS=7*24*60*60*1000+600000;
const MP_FAST_BOOT_TIMEOUT_MS=4000;
const deviceIdValid=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
function invalidState(){throw Error('ACCOUNT_MODEL_STATE_INVALID');}
function markerBytes(file){
 let st;
 try{st=fs.lstatSync(file);}catch(err){if(err.code==='ENOENT')return null;invalidState();}
 if(!st.isFile()||st.isSymbolicLink()||st.size>16384||st.nlink!==1)invalidState();
 return fs.readFileSync(file);
}
function assertProfileOwner(active){
 const stat=fs.lstatSync(active.root);
 if(!stat.isDirectory()||stat.isSymbolicLink())invalidState();
 const raw=markerBytes(path.join(active.root,'identity-owner.json'));
 let owner;try{owner=JSON.parse(raw);}catch{invalidState();}
 if(owner?.version!==1||owner.issuer!==active.origin||owner.subject?.type!=='naumi-zt-user-v1'||
    owner.subject.value!==String(active.user.userId))invalidState();
}
function repairable(value,active,subject){
 if(value==null)return true;
 if(typeof value!=='object'||Array.isArray(value))return false;
 if(value.version!=null&&![0,1,'1'].includes(value.version))return false;
 if(value.origin===LEGACY_CANVAS_ORIGIN){
  return !value.subject||(typeof value.subject==='string'&&value.subject.includes('@')&&
   (!active.migratedFrom||value.subject.toLowerCase()===active.migratedFrom.toLowerCase()));
 }
 return (!value.origin||value.origin===active.origin)&&(!value.subject||value.subject===subject);
}
function preserveMarker(file,raw){
 const digest=createHash('sha256').update(raw).digest('hex');
 const backup=path.join(path.dirname(file),'account-models-managed.recovery-'+digest+'.bak');
 try{fs.writeFileSync(backup,raw,{flag:'wx',mode:0o600,flush:true});}
 catch(err){if(err.code!=='EEXIST')throw err;}
 if(!markerBytes(backup)?.equals(raw))invalidState();
}
function validManagedMarker(value,subject,origin){
 return Boolean(value&&value.version===1&&value.subject===subject&&value.origin===origin&&Number.isSafeInteger(value.revision)&&value.revision>0&&deviceIdValid(value.deviceId));
}
function readCanonicalMiddlePlatformMarker(active,expectedSubject){
 if(!active?.canonicalRoot||active.canonicalRoot===active.root)return null;
 const file=path.join(active.canonicalRoot,'account-models-managed.json');
 if(!fs.existsSync(file)||!fs.lstatSync(file).isFile()||fs.statSync(file).size>16384)return null;
 try{const v=JSON.parse(fs.readFileSync(file,'utf8'));return validManagedMarker(v,expectedSubject,active.origin)?v:null;}catch{return null;}
}
function validDirectBaseURL(value){
 try{
  const u=new URL(value);
  return !u.username&&!u.password&&!u.search&&!u.hash&&(u.protocol==='https:'||(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)));
 }catch{return false;}
}
async function readAuthoritativeRejectionCode(response){
 const ct=response?.headers?.get('content-type')?.toLowerCase()??'';
 if(!ct.includes('application/json')){
  await response?.body?.cancel().catch(()=>{});
  return null;
 }
 try{
  let n=0,chunks=[];
  if(response.body){
   for await(const c of response.body){n+=c.length;if(n>65536)return null;chunks.push(Buffer.from(c));}
  }
  const parsed=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):null;
  const code=parsed?.code;
  const msg=typeof parsed?.msg==='string'?parsed.msg:'';
  if(code===403)return 'ACCOUNT_MODEL_ACCOUNT_DISABLED';
  if(code===401)return 'ACCOUNT_MODEL_LOGIN_REQUIRED';
  if(msg==='ACCOUNT_MODEL_ACCOUNT_DISABLED')return 'ACCOUNT_MODEL_ACCOUNT_DISABLED';
  if(msg==='ACCOUNT_MODEL_LOGIN_REQUIRED')return 'ACCOUNT_MODEL_LOGIN_REQUIRED';
  if(response.status===403&&code===undefined)return 'ACCOUNT_MODEL_ACCOUNT_DISABLED';
  if(response.status===401&&code===undefined)return 'ACCOUNT_MODEL_LOGIN_REQUIRED';
  return null;
 }catch{return null;}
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
 constructor({identity,clock=Date.now,fetcher=null,safeStorage=null,onAuthExpired=null,retryDelays=[700],timeoutMs=18000,fastBootTimeoutMs=MP_FAST_BOOT_TIMEOUT_MS,mpRefreshIntervalMs=MP_REFRESH_INTERVAL_MS,mpOutageGraceMs=MP_OUTAGE_GRACE_MS,outageCooldownMs=5*60*1000}){Object.assign(this,{identity,clock,fetcher,safeStorage,onAuthExpired,retryDelays,timeoutMs,fastBootTimeoutMs,mpRefreshIntervalMs,mpOutageGraceMs,outageCooldownMs});this.running=0;this.value=null;this.owner=null;this.flight=null;this.lastFailedAt=0;}
 _canEncrypt(){
  try{return Boolean(this.safeStorage&&typeof this.safeStorage.isEncryptionAvailable==='function'&&this.safeStorage.isEncryptionAvailable()&&this.safeStorage.getSelectedStorageBackend?.()!=='basic_text');}catch{return false;}
 }
 _isWithinGrace(payload){
  if(!payload)return false;
  if(!Number.isFinite(this.mpOutageGraceMs))return true;
  if(payload.persistent===true&&this.mpOutageGraceMs===MP_OUTAGE_GRACE_MS)return true;
  const deadline=Math.max(Number.isSafeInteger(payload.graceUntil)?payload.graceUntil:0,Number.isSafeInteger(payload.expiresAt)?payload.expiresAt:0);
  if(Number.isSafeInteger(payload.fetchedAt)&&this.mpOutageGraceMs<MP_OUTAGE_GRACE_MS){
   return Math.min(deadline,payload.fetchedAt+this.mpOutageGraceMs)>this.clock();
  }
  return deadline>this.clock();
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
 _readCache(root,origin,expectedSubject,deviceId,identityOnly=false){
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
   if(!parsed||parsed.version!==1||parsed.origin!==origin||!p||p.protocol!==2||p.mode!=='middle-platform-newapi'||p.subject!==expectedSubject||!deviceIdValid(p.deviceId)||(!identityOnly&&p.deviceId!==deviceId)||!Array.isArray(p.routes)||!p.routes.length||typeof p.token!=='string'||!p.token.startsWith('sk-')||!Number.isSafeInteger(p.graceUntil)||(!identityOnly&&!this._isWithinGrace(p)))return null;
   if(identityOnly)return Number.isSafeInteger(p.revision)&&p.revision>0?{deviceId:p.deviceId,revision:p.revision}:null;
   return p;
  }catch{return null;}
 }
 peek(){
  const runtime=this.identity(),active=runtime?.active;
  if(!active||this.owner!==active||!this.value)return null;
  return this.value;
 }
 clearCache(root){
  if(!root)return;
  try{const file=path.join(root,MP_CACHE_FILE);if(fs.existsSync(file)&&!fs.lstatSync(file).isSymbolicLink())fs.unlinkSync(file);}catch{}
 }
 async bootstrap({force=false,allowGraceFallback=false,fastFallback=false}={}){
  const runtime=this.identity(),active=runtime?.active;if(!active||!runtime.client){this.value=null;throw Error('ACCOUNT_MODEL_LOGIN_REQUIRED');}
  if(this.owner!==active){this.owner=active;this.value=null;}
  const isMiddlePlatform=active.user?.authMode==='middle-platform';
  if(!force&&this.value){
   const freshUntil=isMiddlePlatform?(this.value.nextRefreshAt??this.value.expiresAt):this.value.expiresAt-60000;
   if(freshUntil>this.clock())return this.value;
   if(isMiddlePlatform&&this._isWithinGrace(this.value)&&this.lastFailedAt>0&&this.clock()-this.lastFailedAt<this.outageCooldownMs)return this.value;
  }
  if(this.flight){if(this.flight.owner===active)return this.flight.promise;throw Error('ACCOUNT_MODEL_ACCOUNT_CHANGED');}
  const expectedSubject=isMiddlePlatform?('zt-user:'+active.user.userId):active.user.email;
  const marker=path.join(active.root,'account-models-managed.json');
  const initial=markerBytes(marker);
  let previous=null,repair=false,minRevision=0;
  if(initial!==null){
   let parsed;
   try{parsed=JSON.parse(initial.toString('utf8').replace(/^\uFEFF/,''));}catch{parsed=null;}
   const valid=validManagedMarker(parsed,expectedSubject,active.origin);
   if(valid&&initial[0]!==0xef)previous=parsed;
   else{
    if(!isMiddlePlatform||!repairable(parsed,active,expectedSubject))invalidState();
    assertProfileOwner(active);
    repair=true;
    // Only reuse identifiers from the authenticated account. Never import
    // grants or tokens from the damaged file or a retired Canvas identity.
    const local=parsed?.origin===active.origin&&parsed?.subject===expectedSubject?parsed:null;
    const canonical=readCanonicalMiddlePlatformMarker(active,expectedSubject);
    const cached=this._readCache(active.root,active.origin,expectedSubject,null,true);
    previous=deviceIdValid(local?.deviceId)?local:canonical??cached;
    for(const candidate of [local,canonical,cached]){
     if(candidate&&Number.isSafeInteger(candidate.revision)&&
        (!deviceIdValid(candidate.deviceId)||candidate.deviceId===previous?.deviceId)){
      minRevision=Math.max(minRevision,candidate.revision);
     }
    }
   }
  }
  const deviceId=previous?.deviceId??randomBytes(32).toString('hex');
  const promise=(async()=>{this.running++;try{
   if(isMiddlePlatform){
    const jwt=runtime.client.getToken?.();
    if(!jwt){this.value=null;throw Error('ACCOUNT_MODEL_LOGIN_REQUIRED');}
    const preloadedFallback=!repair&&allowGraceFallback
     ?((this.value&&this._isWithinGrace(this.value))?this.value:this._readCache(active.root,active.origin,expectedSubject,deviceId))
     :null;
    const doFetch=this.fetcher??runtime.client.fetcher??globalThis.fetch;
    const useFastBoot=Boolean(fastFallback&&preloadedFallback);
    const delays=useFastBoot?[]:(Array.isArray(this.retryDelays)?this.retryDelays:[]);
    const reqTimeout=useFastBoot?Math.min(this.timeoutMs,this.fastBootTimeoutMs):this.timeoutMs;
    let lastError=null;
    for(let attempt=0;attempt<=delays.length;attempt++){
     if(attempt>0)await sleep(delays[attempt-1]);
     try{
      const response=await doFetch(active.origin+'/api/open/desktop/models/bootstrap',{method:'POST',redirect:'error',cache:'no-store',headers:{Accept:'application/json','Content-Type':'application/json',Authorization:'Bearer '+jwt,'User-Agent':'Mozilla/5.0 NaumiDesktop/0.4.48'},body:JSON.stringify({deviceId}),signal:AbortSignal.timeout(reqTimeout)});
      if(this.identity()!==runtime||runtime.active!==active)throw Error('ACCOUNT_MODEL_ACCOUNT_CHANGED');
      if(response.status===401||response.status===403){
       const authCode=await readAuthoritativeRejectionCode(response);
       if(authCode){
        this.value=null;this.clearCache(active.root);
        try{this.onAuthExpired?.(authCode);}catch{}
        throw Error(authCode);
       }
       // Non-JSON 401/403 (e.g. Cloudflare WAF / corporate proxy HTML) must never kill active tasks or wipe caches.
       throw Error('ACCOUNT_MODEL_UNAVAILABLE');
      }
      if(response.status===404){await response.body?.cancel().catch(()=>{});this.value=null;throw Error('ACCOUNT_MODEL_SERVICE_REQUIRED');}
      if(response.status>=500){await response.body?.cancel().catch(()=>{});throw Error('ACCOUNT_MODEL_UNAVAILABLE');}
      if(!response.headers.get('content-type')?.includes('application/json'))throw Error('ACCOUNT_MODEL_UNAVAILABLE');
      let n=0,chunks=[];for await(const c of response.body){n+=c.length;if(n>524288)throw Error('ACCOUNT_MODEL_RESPONSE_TOO_LARGE');chunks.push(Buffer.from(c));}
      let body;try{body=JSON.parse(Buffer.concat(chunks));}catch{throw Error('ACCOUNT_MODEL_UNAVAILABLE');}
      if(!response.ok||body?.code!==200){
       if(body?.code===401){this.value=null;this.clearCache(active.root);try{this.onAuthExpired?.('ACCOUNT_MODEL_LOGIN_REQUIRED');}catch{}throw Error('ACCOUNT_MODEL_LOGIN_REQUIRED');}
       if(body?.code===403){this.value=null;this.clearCache(active.root);try{this.onAuthExpired?.('ACCOUNT_MODEL_ACCOUNT_DISABLED');}catch{}throw Error('ACCOUNT_MODEL_ACCOUNT_DISABLED');}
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
      if(this.identity()!==runtime||runtime.active!==active)throw Error('ACCOUNT_MODEL_ACCOUNT_CHANGED');
      if(v.revision<minRevision||(!repair&&previous&&previous.revision>v.revision))throw Error('ACCOUNT_MODEL_REVISION_ROLLBACK');
      const current=markerBytes(marker);
      if(initial===null?current!==null:!current?.equals(initial))invalidState();
      if(repair){
       assertProfileOwner(active);
       preserveMarker(marker,initial);
       if(!markerBytes(marker)?.equals(initial))invalidState();
      }
      atomic(marker,{version:1,subject:v.subject,origin:active.origin,deviceId,revision:v.revision});
      const now=this.clock();
      const graceSpan=Number.isFinite(this.mpOutageGraceMs)?this.mpOutageGraceMs:MP_OUTAGE_GRACE_MS;
      const persistent=!Number.isFinite(this.mpOutageGraceMs)||this.mpOutageGraceMs>=MP_OUTAGE_GRACE_MS;
      const enriched={...v,fetchedAt:now,nextRefreshAt:now+this.mpRefreshIntervalMs,graceUntil:Math.max(v.expiresAt,now+graceSpan),persistent};
      this._saveCache(active.root,active.origin,enriched);
      this.lastFailedAt=0;
      this.value=enriched;return enriched;
     }catch(err){
      const code=/^ACCOUNT_MODEL_[A-Z_]+$/.test(err?.message??'')?err.message:(err?.name==='TimeoutError'||/aborted due to timeout|timed?\s*out/i.test(String(err?.message??''))?'ACCOUNT_MODEL_REFRESH_TIMEOUT':'ACCOUNT_MODEL_UNAVAILABLE');
      lastError=Error(code);
      if(PERMANENT_BOOTSTRAP_ERRORS.has(code)||!RETRYABLE_BOOTSTRAP_ERRORS.has(code))throw lastError;
     }
    }
    if(repair)throw lastError;
    if(!force&&this.value&&this._isWithinGrace(this.value)){this.lastFailedAt=this.clock();return this.value;}
    if(allowGraceFallback){
     const fallback=(this.value&&this._isWithinGrace(this.value))?this.value:(preloadedFallback??this._readCache(active.root,active.origin,expectedSubject,deviceId));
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
   if(this.owner===active&&(PERMANENT_BOOTSTRAP_ERRORS.has(code)||!this.value||!this._isWithinGrace(this.value)))this.value=null;
   throw Error(code);
  }finally{this.running--;}})();
  const flight={owner:active,promise};this.flight=flight;try{return await promise;}finally{if(this.flight===flight)this.flight=null;}
 }
}
module.exports={AccountModelsSession,MP_OUTAGE_GRACE_MS,MP_FAST_BOOT_TIMEOUT_MS};

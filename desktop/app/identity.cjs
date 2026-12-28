'use strict';
// Supports both Middle Platform (zt.naumi.top flower-name/account JWT auth) and
// legacy Canvas (47 email/cookie auth). Tokens are kept in main-process safeStorage only.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {atomic,exists}=require('./profile.cjs');
const {enterpriseOrigin}=require('./enterprise.cjs');
const {readProfileLink}=require('./legacy-profile-migration.cjs');
const MAX_JSON=64*1024;
const MIDDLE_PLATFORM_IDENTITY_ORIGIN='https://zt.naumi.top';
const MP_AUTH_FILE='naumi-middle-platform-auth.json';
const MP_IDENTITY_GRACE_MS=Number.POSITIVE_INFINITY;
const MP_CACHED_INSPECT_TIMEOUT_MS=5000;
function isJsonResponse(response){return Boolean(response?.headers?.get('content-type')?.toLowerCase().includes('application/json'));}
function identityOrigin(value){try{return enterpriseOrigin(value);}catch{throw Error('IDENTITY_ORIGIN_INVALID');}}
function plain(file){if(!exists(file))return null;if(!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>16384)throw Error('IDENTITY_CONFIG_INVALID');try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw Error('IDENTITY_CONFIG_INVALID');}}
function readIdentityConfig(userData){const value=plain(path.join(userData,'naumi-identity.json'));if(!value)return null;if(value.version!==1||identityOrigin(value.origin)!==value.origin)throw Error('IDENTITY_CONFIG_INVALID');return {version:1,origin:value.origin,...(value.authMode==='middle-platform'?{authMode:'middle-platform'}:{})};}
function cleanText(value,max=160){return typeof value==='string'?value.trim().slice(0,max):'';}
function publicUser(value){
 if(!value||typeof value!=='object')throw Error('IDENTITY_RESPONSE_INVALID');
 // Middle Platform employee identity (userId + flowerName / username / nickName)
 if((Number.isSafeInteger(value.userId)&&value.userId>0)||value.authMode==='middle-platform'){
  const userId=Number(value.userId);
  if(!Number.isSafeInteger(userId)||userId<=0)throw Error('IDENTITY_RESPONSE_INVALID');
  const username=cleanText(value.username,128);
  const flowerName=cleanText(value.flowerName,128);
  const nickName=cleanText(value.nickName,128);
  const deptName=cleanText(value.deptName,128);
  const primary=flowerName||nickName||username;
  if(!primary||/[\x00-\x1f\x7f]/.test(primary))throw Error('IDENTITY_RESPONSE_INVALID');
  const displayName=flowerName&&nickName&&nickName!==flowerName?`${flowerName}（${nickName}）`:primary;
  const subtitle=deptName?`${deptName} · ${primary}`:primary;
  return {
   subject:{type:'naumi-zt-user-v1',value:String(userId)},
   userId,
   username:username||primary,
   flowerName:primary,
   deptName,
   name:displayName,
   email:subtitle,
   authMode:'middle-platform',
  };
 }
 // Legacy Canvas account primary key is email. Do not fabricate an immutable UUID.
 if(typeof value.email!=='string'||value.email.length>254||!value.email.trim()||/[\s\x00-\x1f]/.test(value.email)||!value.email.includes('@'))throw Error('IDENTITY_RESPONSE_INVALID');
 const email=value.email.toLowerCase();
 return {subject:{type:'naumi-email-v1',value:email},email,name:typeof value.name==='string'?value.name.slice(0,160):email};
}
function namespace(origin,user){return createHash('sha256').update(JSON.stringify([identityOrigin(origin),publicUser(user).subject])).digest('hex');}
function accountRoot(userData,origin,user){
 const id=namespace(origin,user),base=path.join(userData,'identity-profiles'),root=path.join(base,id);
 for(const dir of [userData,base,root]){if(exists(dir)&&(!fs.lstatSync(dir).isDirectory()||fs.lstatSync(dir).isSymbolicLink()))throw Error('IDENTITY_DIRECTORY_UNMANAGED');}
 return {id,root};
}
function bindAccount(userData,origin,value){
 origin=identityOrigin(origin);const user=publicUser(value),profile=accountRoot(userData,origin,user);
 fs.mkdirSync(profile.root,{recursive:true});
 const file=path.join(profile.root,'identity-owner.json'),old=plain(file),owner={version:1,issuer:origin,subject:user.subject};
 if(old&&JSON.stringify(old)!==JSON.stringify(owner))throw Error('IDENTITY_OWNER_MISMATCH');
 if(!old)atomic(file,owner);
 atomic(path.join(userData,'naumi-identity.json'),{version:1,origin,...(user.authMode==='middle-platform'?{authMode:'middle-platform'}:{})});
 const linked=readProfileLink(profile.root,origin,user.subject);
 if(linked)return {origin,user,profileId:linked.profileId,root:linked.root,canonicalProfileId:profile.id,canonicalRoot:profile.root,migratedFrom:linked.migratedFrom};
 return {origin,user,profileId:profile.id,root:profile.root,canonicalProfileId:profile.id,canonicalRoot:profile.root,migratedFrom:''};
}
function sessionPartition(origin){return 'persist:naumi-identity-'+createHash('sha256').update(identityOrigin(origin)).digest('hex');}
async function json(response){
 if(!response.headers.get('content-type')?.toLowerCase().includes('application/json'))throw Error('IDENTITY_RESPONSE_INVALID');
 const reader=response.body?.getReader();if(!reader)throw Error('IDENTITY_RESPONSE_INVALID');const chunks=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_JSON)throw Error('IDENTITY_RESPONSE_TOO_LARGE');chunks.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('IDENTITY_RESPONSE_INVALID');}
}
class IdentitySession{
 constructor({origin,session}){this.origin=identityOrigin(origin);this.session=session;this.running=false;}
 async request(endpoint,{method='GET',body}={}){
  try{return await this.session.fetch(this.origin+endpoint,{method,...(body?{body:JSON.stringify(body)}:{}),credentials:'include',redirect:'error',cache:'no-store',headers:{Accept:'application/json',...(method==='POST'?{'Content-Type':'application/json',Origin:this.origin}:{})},signal:AbortSignal.timeout(10000)});}catch{throw Error('IDENTITY_UNAVAILABLE');}
 }
 async inspect(){const response=await this.request('/api/auth/session');const value=await json(response);if(!response.ok)throw Error(response.status===401?'IDENTITY_LOGIN_REQUIRED':'IDENTITY_UNAVAILABLE');if(!value||!Object.hasOwn(value,'user'))throw Error('IDENTITY_RESPONSE_INVALID');return value.user===null?null:publicUser(value.user);}
 async login(input){
  if(this.running)throw Error('IDENTITY_BUSY');
  if(!input||typeof input.account!=='string'||!input.account.trim()||input.account.length>254||typeof input.password!=='string'||!input.password||input.password.length>1024||Object.keys(input).some(k=>!['account','password'].includes(k)))throw Error('IDENTITY_INPUT_INVALID');
  this.running=true;
  try{
   const response=await this.request('/api/auth/login',{method:'POST',body:{email:input.account.trim(),password:input.password}});
   await json(response); // Never surface the upstream body, cookies, role, credits or credentials.
   if(!response.ok)throw Error(({401:'IDENTITY_CREDENTIALS_INVALID',403:'IDENTITY_ACCOUNT_UNAVAILABLE',429:'IDENTITY_RATE_LIMITED'})[response.status]??'IDENTITY_UNAVAILABLE');
   const user=await this.inspect();if(!user)throw Error('IDENTITY_LOGIN_REQUIRED');return user;
  }finally{this.running=false;}
 }
 async logout(){
  if(this.running)throw Error('IDENTITY_BUSY');this.running=true;let remoteConfirmed=false;
  try{try{const response=await this.request('/api/auth/logout',{method:'POST'});remoteConfirmed=response.ok;(await json(response));}catch{}await this.session.clearStorageData({storages:['cookies','localstorage','indexdb','serviceworkers','cachestorage']});await this.session.cookies.flushStore();return {remoteConfirmed};}finally{this.running=false;}
 }
}

class MiddlePlatformIdentitySession{
 constructor({origin,userData,safeStorage,fetcher,session,sessionFor,clock=Date.now,offlineGraceMs=MP_IDENTITY_GRACE_MS}){
  this.origin=identityOrigin(origin);
  this.userData=path.resolve(userData);
  this.safeStorage=safeStorage;
  this.session=session||null;
  this._sessionFor=sessionFor||null;
  this.clock=clock;
  this.offlineGraceMs=offlineGraceMs;
  this.fetcher=fetcher||((u,o)=>globalThis.fetch(u,o).catch(err=>{const s=this.session||(this._sessionFor?this._sessionFor():null);if(s){this.session=s;return s.fetch(u,o);}throw err;}));
  this.tokenPath=path.join(this.userData,MP_AUTH_FILE);
  this.running=false;
 }
 _canEncrypt(){
  try{return Boolean(this.safeStorage&&typeof this.safeStorage.isEncryptionAvailable==='function'&&this.safeStorage.isEncryptionAvailable()&&this.safeStorage.getSelectedStorageBackend?.()!=='basic_text');}catch{return false;}
 }
 _saveToken(token,cachedUser=null){
  if(!this._canEncrypt())throw Error('IDENTITY_VAULT_UNAVAILABLE');
  const encrypted=this.safeStorage.encryptString(token).toString('base64');
  const userCache=cachedUser?this.safeStorage.encryptString(JSON.stringify({version:1,origin:this.origin,user:cachedUser,verifiedAt:this.clock()})).toString('base64'):undefined;
  fs.mkdirSync(this.userData,{recursive:true});
  atomic(this.tokenPath,{version:1,origin:this.origin,encrypted:true,value:encrypted,...(userCache?{userCache}:{}),savedAt:new Date(this.clock()).toISOString()});
 }
 _readCachedUser(){
  if(!(this.offlineGraceMs>0)||!this._canEncrypt())return null;
  const record=plain(this.tokenPath);
  if(!record||record.version!==1||record.origin!==this.origin||record.encrypted!==true||typeof record.userCache!=='string')return null;
  try{
   const parsed=JSON.parse(this.safeStorage.decryptString(Buffer.from(record.userCache,'base64')));
   if(!parsed||parsed.version!==1||parsed.origin!==this.origin||!Number.isSafeInteger(parsed.verifiedAt))return null;
   if(Number.isFinite(this.offlineGraceMs)){
    const age=this.clock()-parsed.verifiedAt;
    if(age<0||age>this.offlineGraceMs)return null;
   }
   return publicUser({...parsed.user,authMode:'middle-platform'});
  }catch{return null;}
 }
 _clearToken(){
  try{if(exists(this.tokenPath))fs.unlinkSync(this.tokenPath);}catch{}
 }
 getToken(){
  const record=plain(this.tokenPath);
  if(!record)return null;
  if(record.version!==1||record.origin!==this.origin||record.encrypted!==true||typeof record.value!=='string')return null;
  if(!this._canEncrypt())throw Error('IDENTITY_VAULT_UNAVAILABLE');
  try{const t=this.safeStorage.decryptString(Buffer.from(record.value,'base64'));return t&&!/\s/.test(t)?t:null;}catch{return null;}
 }
 async _request(endpoint,{method='GET',body,token,timeoutMs=15000}={}){
  const headers={Accept:'application/json','User-Agent':'Mozilla/5.0 NaumiDesktop/0.4.45',...(method==='POST'?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})};
  try{
   return await this.fetcher(this.origin+endpoint,{method,...(body!==undefined?{body:JSON.stringify(body)}:{}),redirect:'error',cache:'no-store',headers,signal:AbortSignal.timeout(timeoutMs)});
  }catch{throw Error('IDENTITY_UNAVAILABLE');}
 }
 async inspect(){
  const token=this.getToken();
  if(!token)return null;
  const cached=this._readCachedUser();
  let response;
  try{
   response=await this._request('/api/auth/me',{token,timeoutMs:cached?MP_CACHED_INSPECT_TIMEOUT_MS:15000});
  }catch(err){
   if(cached)return cached;
   throw err;
  }
  if(response.status===401||response.status===403){
   // Only revoke local session on an authoritative JSON rejection from the middle platform.
   // Non-JSON 401/403 (e.g. Cloudflare WAF/proxy/Nginx interstitial HTML) is treated as a transient outage.
   if(isJsonResponse(response)){
    let rejected=null;
    try{rejected=await json(response);}catch{}
    const code=rejected?.code;
    if(code===401||(response.status===401&&code===undefined)){this._clearToken();return null;}
    if(code===403||(response.status===403&&code===undefined)){this._clearToken();throw Error('IDENTITY_ACCOUNT_UNAVAILABLE');}
   }else{
    await response.body?.cancel().catch(()=>{});
   }
   if(cached)return cached;
   throw Error('IDENTITY_UNAVAILABLE');
  }
  if(!response.ok){
   await response.body?.cancel().catch(()=>{});
   if(cached)return cached;
   throw Error('IDENTITY_UNAVAILABLE');
  }
  let value;
  try{value=await json(response);}catch(err){
   if(cached)return cached;
   throw err;
  }
  if(value?.code===401){this._clearToken();return null;}
  if(value?.code===403){this._clearToken();throw Error('IDENTITY_ACCOUNT_UNAVAILABLE');}
  if(value?.code!==200||!value?.data?.user){
   if(cached)return cached;
   throw Error('IDENTITY_RESPONSE_INVALID');
  }
  const user=publicUser({...value.data.user,authMode:'middle-platform'});
  try{this._saveToken(token,user);}catch{}
  return user;
 }
 async login(input){
  if(this.running)throw Error('IDENTITY_BUSY');
  if(!input||typeof input.account!=='string'||!input.account.trim()||input.account.length>254||typeof input.password!=='string'||!input.password||input.password.length>1024||Object.keys(input).some(k=>!['account','password'].includes(k)))throw Error('IDENTITY_INPUT_INVALID');
  if(!this._canEncrypt())throw Error('IDENTITY_VAULT_UNAVAILABLE');
  this.running=true;
  try{
   const response=await this._request('/api/auth/login',{method:'POST',body:{username:input.account.trim(),password:input.password}});
   const mapCode=code=>({401:'IDENTITY_CREDENTIALS_INVALID',403:'IDENTITY_ACCOUNT_UNAVAILABLE',409:'IDENTITY_DUPLICATE_FLOWER_NAME',429:'IDENTITY_RATE_LIMITED'})[code]??'IDENTITY_UNAVAILABLE';
   if(!response.ok){await response.body?.cancel().catch(()=>{});throw Error(mapCode(response.status));}
   const value=await json(response);
   if(value?.code!==200){throw Error(mapCode(value?.code));}
   const token=value?.data?.token;
   if(typeof token!=='string'||!token.trim()||/\s/.test(token))throw Error('IDENTITY_RESPONSE_INVALID');
   this._saveToken(token.trim());
   try{
    const user=value?.data?.user?publicUser({...value.data.user,authMode:'middle-platform'}):await this.inspect();
    if(!user){this._clearToken();throw Error('IDENTITY_LOGIN_REQUIRED');}
    this._saveToken(token.trim(),user);
    return user;
   }catch(err){
    this._clearToken();
    throw err;
   }
  }finally{this.running=false;}
 }
 async logout(){
  if(this.running)throw Error('IDENTITY_BUSY');this.running=true;let remoteConfirmed=false;
  try{
   const token=this.getToken();
   if(token){
    try{const response=await this._request('/api/auth/logout',{method:'POST',body:{},token});remoteConfirmed=response.ok;await response.body?.cancel().catch(()=>{});}catch{}
   }
   this._clearToken();
   return {remoteConfirmed};
  }finally{this.running=false;}
 }
}

module.exports={
 MIDDLE_PLATFORM_IDENTITY_ORIGIN,
 identityOrigin,readIdentityConfig,publicUser,namespace,accountRoot,bindAccount,sessionPartition,
 IdentitySession,MiddlePlatformIdentitySession,MAX_JSON,
};

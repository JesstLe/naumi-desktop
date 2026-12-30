'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomic}=require('./profile.cjs');
const {MIDDLE_PLATFORM_IDENTITY_ORIGIN,identityOrigin,readIdentityConfig,bindAccount,namespace,sessionPartition,IdentitySession,MiddlePlatformIdentitySession,publicUser}=require('./identity.cjs');
const {discoverLegacyProfiles,isMigrationDismissed,dismissMigration,migrateLegacyProfile}=require('./legacy-profile-migration.cjs');
class IdentityRuntime{
 constructor({userData,sessionFor,managedOrigin='',legacyHome,authMode='canvas',safeStorage=null,fetcher=null}){
  this.userData=userData;this.sessionFor=sessionFor;this.managedOrigin=managedOrigin?identityOrigin(managedOrigin):'';
  this.legacyHome=legacyHome;this.authMode=authMode==='middle-platform'?'middle-platform':'canvas';
  this.safeStorage=safeStorage;this.fetcher=fetcher;this.active=null;this.client=null;this.error=null;this.pendingMfa=null;
 }
 _publicPendingMfa(){
  if(!this.pendingMfa)return null;
  const now=Date.now();
  const expiresInSeconds=Math.max(0,Math.ceil((this.pendingMfa.expiresAt-now)/1000));
  if(expiresInSeconds<=0){this.pendingMfa=null;return null;}
  const resendCooldownSeconds=Math.max(0,Math.ceil((this.pendingMfa.resendAvailableAt-now)/1000));
  return {
   account:this.pendingMfa.account,
   maskedTarget:this.pendingMfa.maskedTarget,
   reason:this.pendingMfa.reason,
   trustDays:this.pendingMfa.trustDays,
   expiresInSeconds,
   resendCooldownSeconds,
  };
 }
 origin(){return this.managedOrigin||readIdentityConfig(this.userData)?.origin||'';}
 resolvedAuthMode(origin){
  if(this.authMode==='middle-platform')return 'middle-platform';
  if(origin&&identityOrigin(origin)===MIDDLE_PLATFORM_IDENTITY_ORIGIN&&this.safeStorage)return 'middle-platform';
  return readIdentityConfig(this.userData)?.authMode==='middle-platform'&&this.safeStorage?'middle-platform':'canvas';
 }
 legacyOwner(){if(!this.legacyHome)return null;const file=path.join(this.legacyHome,'naumi-legacy-owner.json');if(!fs.existsSync(file))return null;if(fs.lstatSync(file).isSymbolicLink())throw Error('IDENTITY_LOCAL_OWNER_INVALID');const owner=JSON.parse(fs.readFileSync(file));if(owner.version!==1||!owner.origin||!owner.subject)throw Error('IDENTITY_LOCAL_OWNER_INVALID');return owner;}
 legacyNeedsAuthorityMigration(prior,origin){return !!prior&&origin===MIDDLE_PLATFORM_IDENTITY_ORIGIN&&prior.origin==='https://47.105.59.142';}
 legacyAccess(origin,user,confirmed=false){if(!this.legacyHome)return;const file=path.join(this.legacyHome,'naumi-legacy-owner.json'),owner={version:1,origin,subject:publicUser(user).subject},prior=this.legacyOwner();if(prior&&JSON.stringify(prior)!==JSON.stringify(owner)){if(this.legacyNeedsAuthorityMigration(prior,origin)){if(!confirmed)throw Error('IDENTITY_LOCAL_CLAIM_REQUIRED');fs.mkdirSync(this.legacyHome,{recursive:true});atomic(file,owner);return;}throw Error('IDENTITY_LOCAL_ACCOUNT_MISMATCH');}if(!prior){if(!confirmed)throw Error('IDENTITY_LOCAL_CLAIM_REQUIRED');fs.mkdirSync(this.legacyHome,{recursive:true});atomic(file,owner);}}
 status(){
  const origin=this.origin(),prior=this.legacyOwner(),authMode=this.resolvedAuthMode(origin);
  const canMigrateStandalone=!this.legacyHome&&authMode==='middle-platform'&&!this.active?.migratedFrom;
  const legacyProfiles=canMigrateStandalone?discoverLegacyProfiles(this.userData):[];
  const legacyMigrationPrompt=Boolean(this.active&&canMigrateStandalone&&legacyProfiles.length>0&&!isMigrationDismissed(this.active.canonicalRoot??this.active.root));
  return {available:true,authMode,origin,managed:!!this.managedOrigin,user:this.active?.user??null,error:this.error,pendingMfa:this._publicPendingMfa(),legacyClaimRequired:!!this.legacyHome&&(!prior||this.legacyNeedsAuthorityMigration(prior,origin)),legacyProfiles,legacyMigrationPrompt,migratedFrom:this.active?.migratedFrom||''};
 }
 use(origin){
  origin=identityOrigin(origin);
  const mode=this.resolvedAuthMode(origin);
  if(!this.client||this.client.origin!==origin||(mode==='middle-platform')!==(this.client instanceof MiddlePlatformIdentitySession)){
   const sess=mode==='middle-platform'?null:(this.sessionFor?this.sessionFor(sessionPartition(origin)):null);
   this.client=mode==='middle-platform'
    ?new MiddlePlatformIdentitySession({origin,userData:this.userData,safeStorage:this.safeStorage,sessionFor:this.sessionFor?()=>this.sessionFor(sessionPartition(origin)):null,fetcher:this.fetcher})
    :new IdentitySession({origin,session:sess});
  }
  return this.client;
 }
 async restore(){
  // An already opened local account continues in this process during an outage.
  // Cold start always verifies the server; no unsigned offline grant is invented.
  if(this.active)return this.active;const origin=this.origin();if(!origin)return null;
  try{const user=await this.use(origin).inspect();this.error=user||!readIdentityConfig(this.userData)?null:'IDENTITY_LOGIN_REQUIRED';if(user)this.legacyAccess(origin,user);return user?(this.active=bindAccount(this.userData,origin,user)):null;}catch(error){this.error=/^IDENTITY_[A-Z_]+$/.test(error.message)?error.message:'IDENTITY_UNAVAILABLE';return null;}
 }
 async _completeAuthenticatedLogin(origin,user,{claimLocal=false,legacyProfileId=''}={}){
  this.pendingMfa=null;
  try{
   this.legacyAccess(origin,user,claimLocal===true);
   const legacyId=typeof legacyProfileId==='string'?legacyProfileId.trim():'';
   if(!this.legacyHome&&origin===MIDDLE_PLATFORM_IDENTITY_ORIGIN&&legacyId){
    const pub=publicUser(user);
    migrateLegacyProfile({userData:this.userData,origin,publicSubject:pub.subject,ztProfileId:namespace(origin,pub),legacyProfileId:legacyId});
   }
  }catch(err){await this.client?.logout().catch(()=>{});throw err;}
  this.active=bindAccount(this.userData,origin,user);this.error=null;return this.active;
 }
 async login(input){
  if(this.active)throw Error('IDENTITY_ALREADY_SIGNED_IN');
  if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['origin','account','password','claimLocal','legacyProfileId','captchaId','captchaAnswer'].includes(k))||input.claimLocal!==undefined&&typeof input.claimLocal!=='boolean'||input.legacyProfileId!==undefined&&typeof input.legacyProfileId!=='string'||input.captchaId!==undefined&&typeof input.captchaId!=='string'||input.captchaAnswer!==undefined&&typeof input.captchaAnswer!=='string')throw Error('IDENTITY_INPUT_INVALID');
  const origin=identityOrigin(input.origin||this.origin());if(this.managedOrigin&&origin!==this.managedOrigin)throw Error('IDENTITY_MANAGED_ORIGIN');
  this.pendingMfa=null;
  const client=this.use(origin);
  const credentials=client instanceof MiddlePlatformIdentitySession
   ?{account:input.account,password:input.password,...(input.captchaId?{captchaId:input.captchaId}:{}),...(input.captchaAnswer?{captchaAnswer:input.captchaAnswer}:{})}
   :{account:input.account,password:input.password};
  let user;
  try{
   user=await client.login(credentials);
  }catch(err){
   if(err?.message==='IDENTITY_MFA_REQUIRED'&&err?.mfa?.challengeId){
    const now=Date.now();
    this.pendingMfa={
     origin,
     account:typeof input.account==='string'?input.account.trim():'',
     claimLocal:input.claimLocal===true,
     legacyProfileId:typeof input.legacyProfileId==='string'?input.legacyProfileId.trim():'',
     challengeId:err.mfa.challengeId,
     expiresAt:now+err.mfa.expiresInSeconds*1000,
     resendAvailableAt:now+err.mfa.resendCooldownSeconds*1000,
     trustDays:err.mfa.trustDays,
     maskedTarget:err.mfa.maskedTarget,
     reason:err.mfa.reason,
    };
    const out=Error('IDENTITY_MFA_REQUIRED');
    out.mfa=this._publicPendingMfa();
    if(err.detail)out.detail=err.detail;
    throw out;
   }
   throw err;
  }
  return await this._completeAuthenticatedLogin(origin,user,{claimLocal:input.claimLocal===true,legacyProfileId:input.legacyProfileId});
 }
 async verifyMfa(input){
  if(this.active)throw Error('IDENTITY_ALREADY_SIGNED_IN');
  if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['code','trustDevice'].includes(k))||typeof input.code!=='string'||(input.trustDevice!==undefined&&typeof input.trustDevice!=='boolean'))throw Error('IDENTITY_INPUT_INVALID');
  if(!this.pendingMfa||this.pendingMfa.expiresAt<=Date.now()){
   this.pendingMfa=null;
   const err=Error('IDENTITY_MFA_EXPIRED');err.mfaSessionExpired=true;throw err;
  }
  const pending=this.pendingMfa;
  const client=this.use(pending.origin);
  if(!(client instanceof MiddlePlatformIdentitySession)){
   this.pendingMfa=null;
   throw Error('IDENTITY_UNAVAILABLE');
  }
  let user;
  try{
   user=await client.verifyMfa({challengeId:pending.challengeId,code:input.code,trustDevice:input.trustDevice!==false,accountHint:pending.account});
  }catch(err){
   if(err?.mfaSessionExpired)this.pendingMfa=null;
   throw err;
  }
  return await this._completeAuthenticatedLogin(pending.origin,user,{claimLocal:pending.claimLocal,legacyProfileId:pending.legacyProfileId});
 }
 async resendMfa(){
  if(this.active)throw Error('IDENTITY_ALREADY_SIGNED_IN');
  if(!this.pendingMfa||this.pendingMfa.expiresAt<=Date.now()){
   this.pendingMfa=null;
   const err=Error('IDENTITY_MFA_EXPIRED');err.mfaSessionExpired=true;throw err;
  }
  const pending=this.pendingMfa;
  const client=this.use(pending.origin);
  if(!(client instanceof MiddlePlatformIdentitySession)){
   this.pendingMfa=null;
   throw Error('IDENTITY_UNAVAILABLE');
  }
  try{
   const result=await client.resendMfa({challengeId:pending.challengeId});
   const now=Date.now();
   pending.expiresAt=now+result.expiresInSeconds*1000;
   pending.resendAvailableAt=now+result.resendCooldownSeconds*1000;
   return {mfa:this._publicPendingMfa(),...(result.detail?{detail:result.detail}:{})};
  }catch(err){
   if(err?.mfaSessionExpired)this.pendingMfa=null;
   else if(Number.isSafeInteger(err?.retryAfterSeconds)&&err.retryAfterSeconds>0){
    pending.resendAvailableAt=Date.now()+err.retryAfterSeconds*1000;
   }
   throw err;
  }
 }
 cancelMfa(){
  this.pendingMfa=null;
  return {canceled:true};
 }
 migrateStandaloneLegacy(legacyProfileId){
  if(!this.active)throw Error('IDENTITY_LOGIN_REQUIRED');
  if(this.legacyHome||this.active.origin!==MIDDLE_PLATFORM_IDENTITY_ORIGIN)throw Error('LEGACY_PROFILE_MIGRATION_UNSUPPORTED');
  if(typeof legacyProfileId!=='string'||!legacyProfileId.trim())throw Error('LEGACY_PROFILE_INVALID');
  const pub=publicUser(this.active.user);
  const result=migrateLegacyProfile({userData:this.userData,origin:this.active.origin,publicSubject:pub.subject,ztProfileId:this.active.canonicalProfileId??namespace(this.active.origin,pub),legacyProfileId:legacyProfileId.trim()});
  this.active=bindAccount(this.userData,this.active.origin,this.active.user);
  this.error=null;
  return {active:this.active,result};
 }
 dismissStandaloneLegacy(){
  if(!this.active||this.legacyHome)return;
  dismissMigration(this.active.canonicalRoot??this.active.root);
 }
 async logout(){this.pendingMfa=null;const result=this.client?await this.client.logout():{remoteConfirmed:false};this.active=null;this.error=null;return result;}
}
module.exports={IdentityRuntime};

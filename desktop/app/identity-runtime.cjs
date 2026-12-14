'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomic}=require('./profile.cjs');
const {MIDDLE_PLATFORM_IDENTITY_ORIGIN,identityOrigin,readIdentityConfig,bindAccount,sessionPartition,IdentitySession,MiddlePlatformIdentitySession,publicUser}=require('./identity.cjs');
class IdentityRuntime{
 constructor({userData,sessionFor,managedOrigin='',legacyHome,authMode='canvas',safeStorage=null,fetcher=null}){
  this.userData=userData;this.sessionFor=sessionFor;this.managedOrigin=managedOrigin?identityOrigin(managedOrigin):'';
  this.legacyHome=legacyHome;this.authMode=authMode==='middle-platform'?'middle-platform':'canvas';
  this.safeStorage=safeStorage;this.fetcher=fetcher;this.active=null;this.client=null;this.error=null;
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
 status(){const origin=this.origin(),prior=this.legacyOwner();return {available:true,authMode:this.resolvedAuthMode(origin),origin,managed:!!this.managedOrigin,user:this.active?.user??null,error:this.error,legacyClaimRequired:!!this.legacyHome&&(!prior||this.legacyNeedsAuthorityMigration(prior,origin))};}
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
 async login(input){
  if(this.active)throw Error('IDENTITY_ALREADY_SIGNED_IN');
  if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['origin','account','password','claimLocal'].includes(k))||input.claimLocal!==undefined&&typeof input.claimLocal!=='boolean')throw Error('IDENTITY_INPUT_INVALID');
  const origin=identityOrigin(input.origin||this.origin());if(this.managedOrigin&&origin!==this.managedOrigin)throw Error('IDENTITY_MANAGED_ORIGIN');
  const user=await this.use(origin).login({account:input.account,password:input.password});
  try{this.legacyAccess(origin,user,input.claimLocal===true);}catch(err){await this.client?.logout().catch(()=>{});throw err;}
  this.active=bindAccount(this.userData,origin,user);this.error=null;return this.active;
 }
 async logout(){const result=this.client?await this.client.logout():{remoteConfirmed:false};this.active=null;this.error=null;return result;}
}
module.exports={IdentityRuntime};

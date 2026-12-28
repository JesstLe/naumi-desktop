'use strict';
const {createHash}=require('node:crypto');
const SHARED_BROWSER_SCOPE='shared';
const MULTI_PART_PUBLIC_SUFFIXES=new Set(['com.cn','net.cn','org.cn','gov.cn','edu.cn','ac.cn','com.hk','com.tw','co.uk','org.uk','ac.uk','co.jp','ne.jp','or.jp','com.au','com.sg','com.my','co.kr','com.br','co.in']);
const MAX_SYNC_COOKIES=200;

function partitionFor(account,workspace){
  if(typeof account!=='string'||!account||typeof workspace!=='string'||!workspace||workspace.length>4096)throw Error('INVALID_BROWSER_ACCOUNT');
  return 'persist:naumi-browser-'+createHash('sha256').update(JSON.stringify([account,workspace])).digest('hex').slice(0,32);
}
function sharedPartitionFor(account){
  return partitionFor(account,SHARED_BROWSER_SCOPE);
}
function isAppHost(url,hostURL){const host=new URL(hostURL);return url.port===host.port&&(url.hostname===host.hostname||['localhost','127.0.0.1','[::1]'].includes(url.hostname));}
function browserURL(value,hostURL){
  if(typeof value!=='string'||value.length>8192)throw Error('INVALID_BROWSER_URL');
  let url;try{url=new URL(value);}catch{throw Error('INVALID_BROWSER_URL');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||isAppHost(url,hostURL))throw Error('INVALID_BROWSER_URL');
  return url.href;
}
function binding(value){
  if(!value||!['lease','sessionId','tabId'].every(k=>typeof value[k]==='string'&&value[k].length>0&&value[k].length<=200)||typeof value.visible!=='boolean')throw Error('INVALID_BROWSER_BINDING');
  return {lease:value.lease,sessionId:value.sessionId,tabId:value.tabId,visible:value.visible};
}
function cookieDomainMatchesHost(rawDomain,hostname){
  const host=String(hostname||'').toLowerCase().replace(/\.$/,'');
  const domain=String(rawDomain||'').trim().toLowerCase().replace(/^\./,'').replace(/\.$/,'');
  if(!host||!domain)return false;
  if(host===domain)return true;
  if(!host.endsWith('.'+domain))return false;
  const parts=domain.split('.');
  if(parts.length<2||MULTI_PART_PUBLIC_SUFFIXES.has(domain))return false;
  return true;
}
function toElectronSameSite(value){
  const v=String(value||'').toLowerCase();
  if(v==='strict')return 'strict';
  if(v==='lax')return 'lax';
  if(v==='none'||v==='no_restriction')return 'no_restriction';
  return 'unspecified';
}
function toCdpSameSite(value){
  const v=String(value||'').toLowerCase();
  if(v==='strict')return 'Strict';
  if(v==='lax')return 'Lax';
  if(v==='none'||v==='no_restriction')return 'None';
  return undefined;
}
/**
 * Validate and convert one incoming external cookie for Electron session.cookies.set.
 * Strictly scopes cookies to the target page's host/parent domain and blocks app hosts.
 */
function normalizeSyncCookie(raw,pageHref,hostURL,nowSec=Date.now()/1000){
  if(!raw||typeof raw!=='object')return null;
  const pageUrl=new URL(browserURL(pageHref,hostURL));
  const name=typeof raw.name==='string'?raw.name:'';
  const value=typeof raw.value==='string'?raw.value:'';
  if(!name||name.length>512||value.length>16384||/[\r\n\0;=]/.test(name)||/[\r\n\0]/.test(value))return null;
  const rawDomain=typeof raw.domain==='string'&&raw.domain.trim()?raw.domain.trim():pageUrl.hostname;
  if(!cookieDomainMatchesHost(rawDomain,pageUrl.hostname))return null;
  const bareDomain=rawDomain.replace(/^\./,'').toLowerCase();
  const isDomainCookie=rawDomain.startsWith('.')||bareDomain!==pageUrl.hostname.toLowerCase();
  const cookiePath=typeof raw.path==='string'&&raw.path.startsWith('/')&&raw.path.length<=1024&&!/[\r\n\0]/.test(raw.path)?raw.path:'/';
  const secure=Boolean(raw.secure);
  const sameSite=toElectronSameSite(raw.sameSite);
  if(name.startsWith('__Host-')&&(pageUrl.protocol!=='https:'||!secure||cookiePath!=='/'||isDomainCookie))return null;
  if(name.startsWith('__Secure-')&&(pageUrl.protocol!=='https:'||!secure))return null;
  if(sameSite==='no_restriction'&&!secure)return null;
  const expires=raw.expires??raw.expirationDate;
  let expirationDate;
  if(typeof expires==='number'&&Number.isFinite(expires)&&expires>0){
    if(expires<=nowSec)return null;
    expirationDate=expires;
  }
  const targetScheme=secure?'https:':pageUrl.protocol;
  const cookieUrl=`${targetScheme}//${bareDomain}${cookiePath}`;
  if(isAppHost(new URL(cookieUrl),hostURL))return null;
  return {
    url:cookieUrl,
    name,
    value,
    ...(isDomainCookie?{domain:'.'+bareDomain}:{}),
    path:cookiePath,
    secure,
    httpOnly:Boolean(raw.httpOnly),
    ...(sameSite!=='unspecified'?{sameSite}:{}),
    ...(expirationDate!==undefined?{expirationDate}:{}),
  };
}
/** Convert one Electron cookie into CDP Network.setCookie payload scoped to pageHref. */
function electronCookieToCdp(cookie,pageHref,hostURL,nowSec=Date.now()/1000){
  if(!cookie||typeof cookie!=='object')return null;
  const pageUrl=new URL(browserURL(pageHref,hostURL));
  const name=typeof cookie.name==='string'?cookie.name:'';
  const value=typeof cookie.value==='string'?cookie.value:'';
  if(!name||/[\r\n\0;=]/.test(name)||/[\r\n\0]/.test(value))return null;
  const rawDomain=typeof cookie.domain==='string'&&cookie.domain?cookie.domain:pageUrl.hostname;
  if(!cookieDomainMatchesHost(rawDomain,pageUrl.hostname))return null;
  const bareDomain=rawDomain.replace(/^\./,'').toLowerCase();
  const isDomainCookie=cookie.hostOnly===false||(rawDomain.startsWith('.')||bareDomain!==pageUrl.hostname.toLowerCase());
  const cookiePath=typeof cookie.path==='string'&&cookie.path.startsWith('/')?cookie.path:'/';
  const secure=Boolean(cookie.secure);
  const sameSite=toCdpSameSite(cookie.sameSite);
  if(sameSite==='None'&&!secure)return null;
  let expires;
  if(typeof cookie.expirationDate==='number'&&Number.isFinite(cookie.expirationDate)&&cookie.expirationDate>0){
    if(cookie.expirationDate<=nowSec)return null;
    expires=cookie.expirationDate;
  }
  const targetScheme=secure?'https:':pageUrl.protocol;
  const url=`${targetScheme}//${bareDomain}${cookiePath}`;
  if(isAppHost(new URL(url),hostURL))return null;
  return {
    url,
    name,
    value,
    ...(isDomainCookie?{domain:rawDomain.startsWith('.')?rawDomain:'.'+bareDomain}:{}),
    path:cookiePath,
    secure,
    httpOnly:Boolean(cookie.httpOnly),
    ...(sameSite?{sameSite}:{}),
    ...(expires!==undefined?{expires}:{}),
  };
}
module.exports={SHARED_BROWSER_SCOPE,MAX_SYNC_COOKIES,partitionFor,sharedPartitionFor,isAppHost,browserURL,binding,cookieDomainMatchesHost,normalizeSyncCookie,electronCookieToCdp};

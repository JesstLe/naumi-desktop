'use strict';
const {isIP}=require('node:net');
const CORE={version:'1.19.33',sha256:'a4fbf2b8bc2b5416ce2d0d392ac59f2e0a234ea4fcf635b66bd21e62ea9641b9',sourceCommit:'3f27ef39f8c96bbfbc8b0b9bb10f5c9ef60149d8',sourceSHA256:'ecda5f8c8a8a1d60bc088c2640c85d92c8f002c0686234a26bdf671735afe216'};
function need(ok,code){if(!ok)throw Error('MODEL_PROXY_'+code);}
function keys(v,allowed){need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>allowed.includes(k)),'CONFIG_FIELDS');}
function host(v){return typeof v==='string'&&v.length<=253&&(isIP(v)||/^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(v));}
function validate(value,{catalog,test=false}={}){
 keys(value,['version','mode','revision','routes','nodes']);
 need(value.version===1&&value.mode==='bundled-model-proxy'&&/^[a-z0-9-]{1,100}$/.test(value.revision),'CONFIG_VERSION');
 need(Array.isArray(value.routes)&&value.routes.length>0&&value.routes.length<=100,'ROUTES');
 const pairs=new Set();
 for(const r of value.routes){keys(r,['provider','model','origin']);need(typeof r.provider==='string'&&typeof r.model==='string','ROUTE');const u=new URL(r.origin);need(u.origin===r.origin&&!u.username&&!u.password&&(u.protocol==='https:'&&(!u.port||u.port==='443')||test&&u.protocol==='http:'&&u.hostname==='127.0.0.1'),'ORIGIN');const pair=r.provider+'\0'+r.model;need(!pairs.has(pair),'DUPLICATE_ROUTE');pairs.add(pair);if(catalog){const p=catalog.providers[r.provider];need(p?.models.some(m=>m.id===r.model)&&new URL(p.baseURL).origin===r.origin,'CATALOG_BINDING');}}
 need(Array.isArray(value.nodes)&&value.nodes.length>0&&value.nodes.length<=4,'NODES');
 const names=new Set();
 for(const n of value.nodes){
  keys(n,['name','type','server','port','uuid','udp','tls','skip-cert-verify','flow','client-fingerprint','servername','reality-opts']);
  need(/^[a-z][a-z0-9-]{0,31}$/.test(n.name)&&!names.has(n.name)&&host(n.server)&&Number.isInteger(n.port)&&n.port>0&&n.port<65536,'NODE');names.add(n.name);
  if(test&&n.type==='http'){need(n.server==='127.0.0.1','FIXTURE_NODE');continue;}
  need(n.type==='vless'&&n.tls===true&&n['skip-cert-verify']===false&&/^[a-f0-9-]{36}$/i.test(n.uuid)&&n.flow==='xtls-rprx-vision'&&host(n.servername)&&['chrome','firefox','safari','edge','ios'].includes(n['client-fingerprint']),'NODE_TRANSPORT');
  keys(n['reality-opts'],['public-key','short-id']);need(/^[A-Za-z0-9_-]{43}$/.test(n['reality-opts']['public-key'])&&/^[a-f0-9]{0,16}$/i.test(n['reality-opts']['short-id']),'REALITY');
 }
 return value;
}
function coreConfig(value,{port,password,test=false,interfaceName}={}){
 validate(value,{test});need(Number.isInteger(port)&&port>0&&port<65536&&/^[a-f0-9]{64}$/.test(password),'LISTENER');
 const endpoints=[...new Set(value.routes.map(r=>r.origin))].map(v=>new URL(v));
 return {'port':port,'socks-port':0,'mixed-port':0,'allow-lan':false,'bind-address':'127.0.0.1',mode:'rule',ipv6:false,'log-level':'silent',authentication:['naumi:'+password],'skip-auth-prefixes':[],tun:{enable:false},dns:{enable:false},'external-controller':'','external-controller-pipe':'','external-controller-unix':'','external-controller-tls':'','external-ui':'','geo-auto-update':false,'find-process-mode':'off',profile:{'store-selected':false,'store-fake-ip':false},proxies:value.nodes.map(n=>({...n,udp:false})), 'proxy-groups':[{name:'NAUMI',type:'fallback',proxies:value.nodes.map(n=>n.name),url:value.routes[0].origin+'/v1/models',interval:300,timeout:7000,lazy:true,'expected-status':'200/401/403'}],rules:[...endpoints.map(u=>{const d=u.hostname,rule=isIP(d)?'IP-CIDR'+(isIP(d)===6?'6':'')+','+d+'/'+(isIP(d)===6?'128':'32'):'DOMAIN,'+d;return 'AND,(('+rule+'),(DST-PORT,'+(u.port||'443')+')),NAUMI';}),'MATCH,REJECT'],...(test&&interfaceName?{'interface-name':interfaceName}:{})};
}
module.exports={CORE,validate,coreConfig};

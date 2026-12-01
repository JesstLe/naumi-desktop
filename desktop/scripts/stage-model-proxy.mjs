import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import policy from '../../plugins/naumi-enterprise/model-proxy-policy.cjs';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export function stageModelProxy(staged,{input,core,source,license,ack=process.env.NAUMI_MODEL_PROXY_ACK}={}){
 if(!input)return null;
 if(ack!=='release-model-proxy-20261201')throw Error('MODEL_PROXY_BUILD_ACK_REQUIRED');
 const value=policy.validate(JSON.parse(fs.readFileSync(input)),{catalog:JSON.parse(fs.readFileSync(path.join(staged,'defaults/bundled-models.json')))});
 const binary=fs.readFileSync(core);if(sha(binary)!==policy.CORE.sha256)throw Error('MODEL_PROXY_CORE_INVALID');
 const original=fs.readFileSync(source),notice=fs.readFileSync(license);if(sha(original)!==policy.CORE.sourceSHA256||!notice.includes(Buffer.from('GNU GENERAL PUBLIC LICENSE')))throw Error('MODEL_PROXY_SOURCE_REQUIRED');
 const bin=path.join(staged,'bin/model-proxy'),lic=path.join(staged,'licenses/mihomo');fs.mkdirSync(bin,{recursive:true});fs.mkdirSync(lic,{recursive:true});
 fs.writeFileSync(path.join(bin,'mihomo.exe'),binary);fs.writeFileSync(path.join(lic,'COPYING'),notice);fs.writeFileSync(path.join(lic,'source.tar.gz'),original);
 fs.writeFileSync(path.join(lic,'NOTICE.txt'),`Mihomo ${policy.CORE.version}, unmodified standalone executable.\nGPL-3.0; complete upstream source accompanies this executable in source.tar.gz.\nSource commit: ${policy.CORE.sourceCommit}\nhttps://github.com/MetaCubeX/mihomo/tree/${policy.CORE.sourceCommit}\nNaumi communicates with this separate process through its standard HTTP proxy protocol.\n`);
 const bytes=Buffer.from(JSON.stringify(value)+'\n');fs.writeFileSync(path.join(staged,'defaults/model-proxy.json'),bytes,{mode:0o600});
 return {version:1,mode:'model-scoped',models:value.routes.length,nodes:value.nodes.length,credentialBearing:true,sha256:sha(bytes),core:policy.CORE,sourceSHA256:sha(original)};
}

import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';
const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export function assertMarketPublicationRelease(output,manifest){
 if(!manifest.marketPublication)return;
 const result=JSON.parse(fs.readFileSync(path.join(output,'market-publication/RESULT.json')));
 assert(result.status==='PASS'&&result.packaged===true&&result.checks.length===6&&result.marketPosts===2&&result.realSupplierRequests===0&&result.productionWrites===0,'MARKET_CHAT_PACKAGE_GATE_REQUIRED');
 assert.equal(result.installerSHA256,sha(path.join(output,`Naumi-Setup-${manifest.version}-x64.exe`)),'MARKET_CHAT_INSTALLER_CHANGED');
 assert.equal(result.toolsSHA256,sha(path.join(output,'win-unpacked/resources/backend/plugins/naumi-enterprise/market-tools.js')),'MARKET_CHAT_TOOLS_CHANGED');
}
export function verifyMarketPublicationDistribution({root,release}){
 const manifest=JSON.parse(fs.readFileSync(path.join(release,'win-unpacked/resources/backend/runtime-manifest.json')));if(!manifest.marketPublication)return;
 const env={...process.env,NAUMI_MARKET_CHAT_OUT:path.join(release,'market-publication')};delete env.ELECTRON_RUN_AS_NODE;
 execFileSync(process.execPath,[path.join(root,'scripts/verify-market-chat.mjs'),'--release='+path.join(release,'win-unpacked')],{cwd:root,env,windowsHide:true,stdio:'inherit',timeout:240000});assertMarketPublicationRelease(release,manifest);
}

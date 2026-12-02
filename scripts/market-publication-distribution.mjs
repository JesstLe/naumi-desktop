import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';
const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// Packaged fixtures retain the shipped model identities while replacing every provider URL with loopback.
// UI DOM readiness precedes main boot finally; wait for the genuine test hook, never manufacture it.
export async function waitForPackagedBackend(app,{timeout=10000,interval=50}={}){
 const until=Date.now()+timeout;
 do{const pid=await app.evaluate(()=>globalThis.__naumiTest?.backend?.child?.pid);if(Number.isSafeInteger(pid)&&pid>0)return pid;if(Date.now()>=until)break;await new Promise(r=>setTimeout(r,interval));}while(Date.now()<until);
 throw Error('PACKAGED_TEST_HOOK_NOT_READY');
}
export function assertOperationsFixtureTraffic({wires,models,emittedTools,network}){
 assert(wires.length>0&&wires.every(w=>models.has(w.model)),'OPERATIONS_NON_FIXTURE_MODEL');
 assert(!emittedTools.some(n=>['naumi_browser','naumi_dingtalk'].includes(n)),'OPERATIONS_EXTERNAL_TOOL');
 assert.equal(network.filter(x=>x.method==='POST').length,2,'OPERATIONS_UNEXPECTED_WRITE');
 return true;
}
export function assertMarketPublicationRelease(output,manifest){
 if(!manifest.marketPublication)return;
 const result=JSON.parse(fs.readFileSync(path.join(output,'market-publication/RESULT.json')));
 assert(result.status==='PASS'&&result.packaged===true&&result.checks.length===6&&result.marketPosts===2&&result.realSupplierRequests===0&&result.productionWrites===0,'MARKET_CHAT_PACKAGE_GATE_REQUIRED');
 assert.equal(result.installerSHA256,sha(path.join(output,`Naumi-Setup-${manifest.version}-x64.exe`)),'MARKET_CHAT_INSTALLER_CHANGED');
 if(manifest.commerceSkills){const c=result.commerce;assert(c?.enabled===true&&c.checks.length===5,'COMMERCE_SKILLS_PACKAGE_GATE_REQUIRED');assert.deepEqual(c.names,manifest.commerceSkills.names);assert.equal(c.runtimeSHA256,sha(path.join(output,'win-unpacked/resources/backend/plugins/naumi-enterprise/commerce-runtime.js')),'COMMERCE_RUNTIME_CHANGED');for(const n of c.names)assert.equal(c.skillsSHA256[n],sha(path.join(output,'win-unpacked/resources/backend/plugins/naumi-enterprise/commerce-skills',n,'SKILL.md')),'COMMERCE_SKILL_CHANGED');}
 if(manifest.operationsSkills){const o=result.operations;assert(o?.enabled===true&&o.checks.length===6,'OPERATIONS_SKILLS_PACKAGE_GATE_REQUIRED');assert.deepEqual(o.names,manifest.operationsSkills.names);assert.equal(o.runtimeSHA256,sha(path.join(output,'win-unpacked/resources/backend/plugins/naumi-enterprise/operations-runtime.js')),'OPERATIONS_RUNTIME_CHANGED');assert.equal(o.pythonPinSHA256,sha(path.join(output,'win-unpacked/resources/backend/plugins/naumi-enterprise/operations-python-pin.json')),'OPERATIONS_PYTHON_PIN_CHANGED');for(const n of o.names)assert.equal(o.skillsSHA256[n],sha(path.join(output,'win-unpacked/resources/backend/plugins/naumi-enterprise/operations-skills',n,'SKILL.md')),'OPERATIONS_SKILL_CHANGED');}
 assert.equal(result.toolsSHA256,sha(path.join(output,'win-unpacked/resources/backend/plugins/naumi-enterprise/market-tools.js')),'MARKET_CHAT_TOOLS_CHANGED');
}
export function verifyMarketPublicationDistribution({root,release}){
 const manifest=JSON.parse(fs.readFileSync(path.join(release,'win-unpacked/resources/backend/runtime-manifest.json')));if(!manifest.marketPublication)return;
 const env={...process.env,NAUMI_MARKET_CHAT_OUT:path.join(release,'market-publication')};delete env.ELECTRON_RUN_AS_NODE;
 execFileSync(process.execPath,[path.join(root,'scripts/verify-market-chat.mjs'),'--release='+path.join(release,'win-unpacked')],{cwd:root,env,windowsHide:true,stdio:'inherit',timeout:360000});assertMarketPublicationRelease(release,manifest);
}

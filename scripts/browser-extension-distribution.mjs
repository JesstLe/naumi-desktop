import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';
const sha=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
export function assertBrowserExtensionRelease(output,manifest){
 if(!manifest.browserExtensions)return;
 const result=JSON.parse(fs.readFileSync(path.join(output,'browser-extensions/NATIVE_TAB_RESULT.json')));
 assert(result.status==='PASS'&&result.automaticInstall===true&&result.realUserProfileWrites===0&&result.paid===0,'BROWSER_AUTOLOAD_GATE_REQUIRED');
 assert.equal(result.installerSHA256,sha(path.join(output,`Naumi-Setup-${manifest.version}-x64.exe`)),'BROWSER_AUTOLOAD_INSTALLER_CHANGED');
 assert.equal(result.appSHA256,sha(path.join(output,'win-unpacked/resources/app.asar')),'BROWSER_AUTOLOAD_APP_CHANGED');
 if(manifest.browserExtensionObservation){const a=result.agentAwareness;assert(a?.status==='PASS'&&a.checks.length===3&&a.realSupplierRequests===0,'BROWSER_AGENT_AWARENESS_GATE_REQUIRED');for(const[field,relative]of [['guidanceSHA256','browser-capabilities.js'],['skillSHA256','browser-skills/naumi-browser/SKILL.md'],['toolSHA256','browser.js']])assert.equal(a[field],sha(path.join(output,'win-unpacked/resources/backend/plugins/naumi-enterprise',relative)),'BROWSER_AGENT_AWARENESS_CHANGED');}
 for(const e of manifest.browserExtensions.extensions){assert(e.autoInstall);assert.equal(sha(path.join(output,'win-unpacked/resources/backend',e.path)),e.sha256,'BROWSER_EXTENSION_RESOURCE_CHANGED');}
}
export function verifyBrowserExtensionDistribution({root,release}){
 const manifest=JSON.parse(fs.readFileSync(path.join(release,'win-unpacked/resources/backend/runtime-manifest.json')));if(!manifest.browserExtensions)return;
 const env={...process.env,NAUMI_COMPAT_RELEASE:path.join(release,'win-unpacked'),NAUMI_COMPAT_OUT:path.join(release,'browser-extensions')};delete env.ELECTRON_RUN_AS_NODE;
 execFileSync(process.execPath,[path.join(root,'scripts/verify-diantoushi-native-ui.mjs')],{cwd:root,env,windowsHide:true,stdio:'inherit',timeout:180000});assertBrowserExtensionRelease(release,manifest);
}

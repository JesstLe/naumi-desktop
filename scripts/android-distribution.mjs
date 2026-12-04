import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
export const androidFiles=['android.js','android-runtime.js','android-components.js','android-runtime-pin.json','android-archive.py','android-input/naumi-input.apk','android-input/PIN.json','android-skills/naumi-android/SKILL.md','assets/android-workspace.js','assets/android-workspace.css'];
export const hashFile=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export function assertAndroidRelease(release,manifest){
 if(!manifest.androidWorkspace)return;
 const backend=path.join(release,'win-unpacked/resources/backend'),proof=JSON.parse(fs.readFileSync(path.join(release,'android/RESULT.json')));
 assert(proof.status==='PASS'&&proof.packaged===true&&proof.realOfficialEmulator===true&&proof.coldRestartDataPreserved===true&&proof.nativeToolImage===true&&proof.permissionRejected===true&&proof.realSupplierRequests===0&&proof.originalProfilesModified===0,'ANDROID_PACKAGE_GATE_REQUIRED');
 assert.equal(proof.version,manifest.version,'ANDROID_VERSION_CHANGED');
 assert.equal(proof.installerSHA256,hashFile(path.join(release,`Naumi-Setup-${manifest.version}-x64.exe`)),'ANDROID_INSTALLER_CHANGED');
 assert.equal(proof.appSHA256,hashFile(path.join(release,'win-unpacked/resources/app.asar')),'ANDROID_APP_CHANGED');
 assert.deepEqual(proof.files,Object.fromEntries(androidFiles.map(f=>[f,hashFile(path.join(backend,'plugins/naumi-enterprise',f))])),'ANDROID_SOURCES_CHANGED');
 assert.equal(manifest.androidWorkspace.pinSHA256,proof.files['android-runtime-pin.json'],'ANDROID_PIN_CHANGED');
 assert(proof.checks.length>=12,'ANDROID_INCOMPLETE_ACCEPTANCE');
}
export function verifyAndroidDistribution({root,release}){
 const manifest=JSON.parse(fs.readFileSync(path.join(release,'win-unpacked/resources/backend/runtime-manifest.json')));if(!manifest.androidWorkspace)return;
 const env={...process.env,NAUMI_ANDROID_RELEASE:release};delete env.ELECTRON_RUN_AS_NODE;
 execFileSync(process.execPath,[path.join(root,'scripts/verify-android-distribution.mjs')],{cwd:root,env,windowsHide:true,stdio:'inherit',timeout:600000});
 assertAndroidRelease(release,manifest);
}

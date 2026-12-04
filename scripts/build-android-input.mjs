// Optional developer build; end users receive the pinned APK and need no JDK/SDK.
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {execFileSync} from 'node:child_process';import {createHash,randomBytes} from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url)),input=path.join(root,'plugins/naumi-enterprise/android-input');
export function buildAndroidInput({sdk,output=input,privateDir,source=input}={}){
 if(!sdk||!privateDir||!path.isAbsolute(sdk)||!path.isAbsolute(privateDir))throw Error('ANDROID_BUILD_INPUT_REQUIRED');
 const bt=path.join(sdk,'android-15'),jar=path.join(sdk,'android-35/android.jar'),temp=path.join(privateDir,'compile');fs.mkdirSync(temp,{recursive:true});fs.mkdirSync(output,{recursive:true});
 const run=(exe,args)=>execFileSync(exe,args,{windowsHide:true,stdio:'pipe',timeout:120000});const pw=path.join(privateDir,'signing-password.private'),ks=path.join(privateDir,'input-signing.private.jks');
 if(!fs.existsSync(pw))fs.writeFileSync(pw,randomBytes(32).toString('hex'),{mode:0o600,flag:'wx'});
 if(!fs.existsSync(ks))run('keytool',['-genkeypair','-keystore',ks,'-storepass:file',pw,'-keypass:file',pw,'-alias','naumi-input','-keyalg','RSA','-keysize','2048','-validity','10000','-dname','CN=Naumi Android Input','-noprompt']);
 const sources=[];function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())walk(p);else if(e.name.endsWith('.java'))sources.push(p);}}walk(path.join(source,'src'));
 const classes=path.join(temp,'classes'),dex=path.join(temp,'dex');fs.mkdirSync(classes,{recursive:true});fs.mkdirSync(dex,{recursive:true});
 run('javac',['-encoding','UTF-8','-source','8','-target','8','-classpath',jar,'-d',classes,...sources]);
 const classFiles=fs.readdirSync(classes,{recursive:true}).filter(p=>p.endsWith('.class')).map(p=>path.join(classes,p));
 run('java',['-cp',path.join(bt,'lib/d8.jar'),'com.android.tools.r8.D8','--lib',jar,'--min-api','33','--output',dex,...classFiles]);
 run(path.join(bt,'aapt2.exe'),['compile','--dir',path.join(source,'res'),'-o',path.join(temp,'res.zip')]);
 run(path.join(bt,'aapt2.exe'),['link','-I',jar,'--manifest',path.join(source,'AndroidManifest.xml'),'-o',path.join(temp,'unsigned.apk'),path.join(temp,'res.zip')]);
 // ZIP append without an extra external zip utility.
 run('python',['-c',"import zipfile,sys;z=zipfile.ZipFile(sys.argv[1],'a');z.write(sys.argv[2],'classes.dex');z.close()",path.join(temp,'unsigned.apk'),path.join(dex,'classes.dex')]);
 run(path.join(bt,'zipalign.exe'),['-f','4',path.join(temp,'unsigned.apk'),path.join(temp,'aligned.apk')]);
 const apk=path.join(output,'naumi-input.apk');run('java',['-jar',path.join(bt,'lib/apksigner.jar'),'sign','--v4-signing-enabled','false','--ks',ks,'--ks-pass','file:'+pw,'--out',apk,path.join(temp,'aligned.apk')]);
 run('java',['-jar',path.join(bt,'lib/apksigner.jar'),'verify',apk]);
 const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex'),files=[...sources,path.join(source,'AndroidManifest.xml'),path.join(source,'res/xml/method.xml')];
 const pin={version:1,bytes:fs.statSync(apk).size,sha256:hash(apk),sourceFiles:Object.fromEntries(files.map(p=>[path.relative(source,p).replaceAll('\\','/'),hash(p)])),networkPermission:false,minimumApi:33};fs.writeFileSync(path.join(output,'PIN.json'),JSON.stringify(pin,null,2)+'\n');console.log('ANDROID_INPUT_BUILT '+JSON.stringify(pin));return pin;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))buildAndroidInput({sdk:process.argv[2],privateDir:process.argv[3]});

'use strict';
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {once}=require('node:events');
const {showUpdatePrompt}=require('../app/update-notice.cjs');

const out=path.resolve(__dirname,'../../runtime/update-notice-qa');
fs.mkdirSync(out,{recursive:true});
app.setPath('userData',path.join(out,'profile'));
const base={currentVersion:'0.4.29',version:'0.4.30',forced:false,notes:'优化安装和卸载界面。\n更新时可查看下载进度，重启后自动打开 Naumi。'};
const cases=[
  ['restart',base,'restart',0],
  ['later',{...base,notes:''},'later',1],
  ['escape',{...base,notes:'<b>更新说明</b>\n'+'长文本'.repeat(1300)},'Escape',1],
  ['forced',{...base,forced:true},'restart',0],
];

async function verify(){
  const parent=new BrowserWindow({show:false});
  for(const [name,state,action,expected] of cases){
    const choice=showUpdatePrompt(BrowserWindow,parent,state);
    const [prompt]=parent.getChildWindows();
    assert(prompt.isModal());
    const contents=prompt.webContents;
    await Promise.race([once(prompt,'show'),choice.then(()=>assert.fail('closed before display'))]);
    await contents.executeJavaScript('Promise.all(document.getAnimations().map(animation=>animation.finished))');
    const ui=await contents.executeJavaScript(`({
      later:!document.querySelector('#later').hidden,focus:document.activeElement.id,
      literal:document.querySelector('#notes').textContent,notes:!document.querySelector('#release').hidden,
      scroll:document.querySelector('#notes').scrollHeight>document.querySelector('#notes').clientHeight,
      fits:document.querySelector('main').getBoundingClientRect().bottom<=innerHeight,
      isolated:!window.require&&!window.naumiDesktop&&!window.ipcRenderer,
    })`);
    assert.equal(ui.later,!state.forced);
    assert.equal(ui.focus,state.forced?'restart':'later');
    assert.equal(ui.notes,!!state.notes);
    assert.equal(ui.literal,state.notes);
    assert.equal(ui.scroll,name==='escape');
    assert(ui.fits&&ui.isolated);
    fs.writeFileSync(path.join(out,name+'.png'),(await contents.capturePage()).toPNG());
    if(state.forced||action==='Escape'){
      contents.sendInputEvent({type:'keyDown',keyCode:'Escape'});
      contents.sendInputEvent({type:'keyUp',keyCode:'Escape'});
    }
    if(action!=='Escape')await contents.executeJavaScript(`document.getElementById('${action}').click()`);
    assert.equal(await choice,expected);
    assert(prompt.isDestroyed());
    console.log('PASS',name);
  }
  parent.destroy();
}

app.whenReady().then(verify).then(()=>app.exit(0),err=>{console.error(err);app.exit(1);});

'use strict';
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../runtime/installer-web');
const html=fs.readFileSync(path.join(root,'motion.html'),'utf8');
const out=path.join(root,'qa');
fs.mkdirSync(out,{recursive:true});
app.setPath('userData',path.join(out,'profile'));

async function verify(){
  const win=new BrowserWindow({width:1152,height:940,frame:false,webPreferences:{sandbox:true,backgroundThrottling:false}});
  const web=win.webContents;
  const evaluate=code=>web.executeJavaScript(code);
  const tick=()=>evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
  const capture=async name=>fs.writeFileSync(path.join(out,name+'.png'),(await web.capturePage()).toPNG());
  await win.loadFile(path.join(root,'motion.html'));
  await tick();
  const ids=['blocks','vinyl','bubbles','lake'];
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("article"),a=>a.id)'),ids);
  await capture('compare');
  win.setContentSize(375,780);
  await tick();
  assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
  win.setContentSize(920,760);
  await tick();
  for(const id of ids){
    await evaluate(`document.querySelector('[data-view="${id}"]').click()`);
    await tick();
    assert.equal(await evaluate('document.querySelector("article:not([hidden])").id'),id);
    const canvas=`document.querySelector("#${id} canvas")`;
    const hash=()=>evaluate(`${canvas}.toDataURL().slice(-3500)`);
    const pixel=()=>evaluate(`${canvas}.toDataURL()`);
    const move=async(type,x,y)=>{
      const pos=await evaluate(`(()=>{const b=${canvas}.getBoundingClientRect();return {x:Math.round(b.x+b.width/2+${x}),y:Math.round(b.y+b.height*(202+${y})/520)}})()`);
      web.sendInputEvent({type,...pos,button:'left',clickCount:1});
      await tick();
    };
    const initial=await pixel();
    await tick();
    assert.notEqual(await pixel()===initial,true,id+' is static');
    await move('mouseDown',14,25);
    assert(await evaluate(`scenes.find(s=>s.article.id==="${id}").held`),id);
    if(id==='bubbles')assert.match(await evaluate('document.querySelector("#bubbles p").textContent'),/已捏破/);
    if(id==='vinyl'){
      const held=await pixel();
      await move('mouseMove',-94,-40);
      assert(await pixel()!==held);
    }
    if(id==='lake'){
      const before=await hash();
      await move('mouseMove',350,0);
      assert.notEqual(await hash()===before,true);
    }
    await move('mouseUp',-20,0);
    assert(!await evaluate(`scenes.find(s=>s.article.id==="${id}").held`));
    await capture(id);
    console.log('PASS animated and interactive',id);
  }
  win.setContentSize(814,491);
  const seen=new Set();
  for(let i=0;i<24&&(i<3||seen.size<4);i++){
    const mode=['install','update','remove'][i%3];
    const file=path.join(out,'production.html');
    fs.writeFileSync(file,html.replace('data-setup="preview"',`data-setup="${mode}"`));
    await win.loadFile(file);
    await tick();
    const id=await evaluate('document.querySelector("article").id');
    assert(ids.includes(id));
    seen.add(id);
    assert.equal(await evaluate('document.querySelectorAll("article").length'),1);
    assert.equal(await evaluate('document.querySelector("h2").innerText'),['正在安装 Naumi','正在更新 Naumi','正在卸载 Naumi'][i%3]);
    assert(await evaluate('document.querySelector("canvas").clientHeight===innerHeight&&document.querySelector("canvas").clientWidth===innerWidth'));
    await evaluate('window.dispatchEvent(new Event("resize"));document.dispatchEvent(new KeyboardEvent("keydown",{key:"1"}))');
    await tick();
    assert.equal(await evaluate('document.querySelector("article").id'),id);
  }
  console.log('PASS one stable scene per run; randomly observed',Array.from(seen).join(','));
  // Verify continuous post-install launching and timeout/reopen states across all four themes.
  win.setContentSize(820,520);
  const testedPhases=new Set();
  for(let attempt=0;attempt<40&&testedPhases.size<4;attempt++){
    const file=path.join(out,'production-update.html');
    fs.writeFileSync(file,html.replace('data-setup="preview"','data-setup="update"'));
    await win.loadFile(file);
    await tick();
    const id=await evaluate('document.querySelector("article").id');
    if(testedPhases.has(id))continue;
    testedPhases.add(id);
    assert.equal(await evaluate('document.querySelector(".brand .close").disabled'),true,id+' close must stay disabled during install');
    assert.equal(await evaluate('document.querySelector(".actions").hidden'),true,id+' actions hidden during install');
    await evaluate('window.__naumiSetPhase("launching")');
    await tick();
    assert.equal(await evaluate('document.querySelector("h2").innerText'),'正在打开 Naumi');
    assert.equal(await evaluate('document.querySelector(".brand .close").disabled'),false,id+' close must enable during launching');
    assert.equal(await evaluate('document.querySelector(".actions").hidden'),true,id+' actions hidden during launching');
    await capture('phase-'+id+'-launching');
    await evaluate('window.__naumiSetPhase("timeout")');
    await tick();
    assert.equal(await evaluate('document.querySelector("h2").innerText'),'更新已安装');
    assert.equal(await evaluate('document.querySelector(".actions").hidden'),false,id+' actions visible on timeout');
    const boundsOk=await evaluate('(()=>{const a=document.querySelector(".actions").getBoundingClientRect();return a.bottom<=innerHeight-16&&a.top>0})()');
    assert.equal(boundsOk,true,id+' timeout actions must stay inside window bounds');
    await capture('phase-'+id+'-timeout');
    await evaluate('window.__naumiSetPhase("launching")');
    await tick();
    assert.equal(await evaluate('document.querySelector(".actions").hidden'),true,id+' reopen returns to launching');
  }
  assert.equal(testedPhases.size,4,'expected all 4 themes verified in update phases');
  console.log('PASS continuous update phases across all four themes:',Array.from(testedPhases).join(','));
  win.destroy();
}
app.whenReady().then(verify).then(()=>app.exit(0),err=>{console.error(err);app.exit(1);});

'use strict';
const {sin,cos,PI,hypot}=Math, tau=PI*2;
const clamp=(v,low=0,high=1)=>Math.min(high,Math.max(low,v));
const ease=x=>x*x*(3-2*x);
const random=i=>((sin(i*91.735+14.33)*7148.31)%1+1)%1;
const color=(a,b,t)=>`rgb(${a.map((v,i)=>Math.round(v+(b[i]-v)*t)).join(',')})`;
function gradient(g,...colors){
  colors.forEach((c,i)=>g.addColorStop(i/(colors.length-1),c));
  return g;
}
function disc(c,x,y,r,fill){
  c.beginPath();c.arc(x,y,r,0,tau);c.fillStyle=fill;c.fill();
}
function glow(c,x,y,r,tint){
  const clear=tint.startsWith('#')?tint.slice(0,7)+'00':tint.replace(/,[^,]*\)$/,',0)');
  disc(c,x,y,r,gradient(c.createRadialGradient(x,y,0,x,y,r),tint,clear));
}
function box(c,x,y,width,height,r,fill){
  c.beginPath();c.roundRect(x,y,width,height,r);c.fillStyle=fill;c.fill();
}
function line(c,x,y,x2,y2,stroke,width=1){
  c.beginPath();c.moveTo(x,y);c.lineTo(x2,y2);c.lineWidth=width;c.strokeStyle=stroke;c.stroke();
}

function blocks(){
  const cells=[];
  for(let y=9;y>=0;y--){
    const left=Math.round(2-y*2/9),right=left+8;
    const middle=Math.round(2+6*y/9);
    for(const x of new Set([left,left+1,middle,middle+1,right,right+1]))cells.push({x,y});
  }
  const groups=[];
  for(const cell of cells){
    const group=groups.at(-1);
    if(group&&group.length<3&&group.at(-1).x+1===cell.x)group.push(cell);
    else groups.push([cell]);
  }
  let phase=groups.length*.69;
  return ({c,dt,held})=>{
    const length=groups.length;
    phase=(phase+dt*(held?22:4.9))%(length+10);
    const release=ease(clamp((phase-length-5)/5));
    for(let x=-3;x<15;x++)for(let y=-1;y<11;y++){
      disc(c,(x-5.5)*19,(y-4.5)*19,1.25,'#c9d5ec88');
    }
    const palette=['#585fe8','#5577f3','#3989f9','#22acef','#21c8dc'];
    c.save();
    c.translate(-5,0);
    groups.forEach((group,i)=>{
      const age=phase-i;
      const fall=clamp(1+age/3.5);
      const offset=-250*(1-fall*fall);
      const bounce=age>0?sin(age*7)*Math.exp(-age*4)*6:0;
      for(const {x,y} of group){
        const X=(x-5.5)*19,Y=(y-4.5)*19;
        box(c,X-8,Y-8,17,17,4,'#dce9ffb0');
        if(!fall)continue;
        c.save();
        c.globalAlpha=clamp((Y+offset+172)/55)*(1-release);
        c.translate(X+sin(i*51)*offset*.35+X*release*.45,Y+offset+bounce+(Y-120)*release*.65);
        c.rotate((1-fall)*sin(i)*1.4+release*(x-4)*.5);
        const tint=palette[Math.floor((x+9-y)/4.4)];
        box(c,-8.5,-6,17,17,4,'#2e5ecd3a');
        box(c,-8.5,-8.5,17,17,4,tint);
        box(c,-8.5,-8.5,17,17,4,gradient(c.createLinearGradient(-6,-9,4,10),'#ffffff55','#ffffff00','#14166020'));
        line(c,-4,-7,4,-7,'#ffffff65',1.3);
        const sweep=clamp(1-Math.abs((phase-length)*5-x+y*.35)/3);
        if(sweep)box(c,-8.5,-8.5,17,17,4,`rgba(255,255,255,${sweep*.65})`);
        c.restore();
      }
    });
    c.restore();
  };
}

function vinyl(){
  let angle=0,speed=1.53,lastAngle=null;
  const metal=['#706a6b','#ffecd1','#77747a','#f9f0d9','#6e6769','#25232b','#f5e8d1','#706a6b'];
  return ({c,dt,t,held,pointer,w})=>{
    const scale=Math.min(1,w/410);
    const turn=pointer?Math.atan2(pointer.y,pointer.x+14*scale):null;
    if(held){
      if(turn!==null&&lastAngle!==null){
        const delta=turn-lastAngle;
        angle+=Math.atan2(sin(delta),cos(delta));
      }
      speed=0;
    }else{
      speed+=(1.53-speed)*(1-Math.exp(-dt*4.3));
      angle+=speed*dt;
    }
    lastAngle=held?turn:null;
    c.scale(scale,scale);
    c.translate(-14,0);
    const steel=(x,y)=>gradient(c.createConicGradient(-.6,x,y),...metal);
    c.shadowBlur=23;c.shadowOffsetY=15;c.shadowColor='#070409ad';
    disc(c,0,0,123,steel(0,0));
    c.shadowColor='transparent';
    disc(c,0,0,120,'#100f15');
    const sheen=gradient(c.createConicGradient(-.38+.05*sin(angle),0,0),
      '#090911','#27252c','#625b55','#201f27','#0b0b11','#171820','#0a0b11',
      '#302d32','#564f4a','#191921','#07080d','#15151b','#090911');
    disc(c,0,0,115,sheen);
    for(let r=42;r<116;r+=2){
      c.beginPath();c.arc(0,0,r,0,tau);
      c.strokeStyle=r%14===0?'#0c0c13e0':'#0808109c';c.lineWidth=r%14===0?1.6:.9;c.stroke();
    }
    c.save();c.rotate(angle);
    for(let i=0;i<70;i++){
      const start=random(i+27)*tau;
      c.beginPath();c.arc(0,0,45+random(i)*68,start,start+.02+random(i+42)*.24);
      c.strokeStyle='#fff4cf45';c.lineWidth=.55;c.stroke();
    }
    disc(c,0,0,39,'#08090e');
    disc(c,0,0,36,gradient(c.createLinearGradient(0,-36,0,36),'#ffd978','#ff8651','#e94b32'));
    c.fillStyle='#572a25';c.font='bold 13px Segoe UI, sans-serif';c.textAlign='center';
    c.fillText('Naumi',0,-11);
    line(c,-21,10,21,10,'#9d402f',1);
    c.font='7px Segoe UI, sans-serif';c.fillText('33 ⅓ RPM',0,21);
    c.restore();
    disc(c,0,0,5,'#25191b');
    disc(c,0,0,3.7,steel(0,0));
    c.shadowColor='#080610bb';c.shadowBlur=8;c.shadowOffsetY=5;
    disc(c,141,-84,23,'#19171c');
    disc(c,141,-84,20,steel(141,-84));
    disc(c,141,-84,13,'#343036');
    c.save();c.translate(141,-84);c.rotate(.04*sin(t*.45));
    c.lineCap='round';c.lineJoin='round';
    c.beginPath();c.moveTo(3,-17);c.lineTo(-12,86);c.lineTo(-65,135);
    c.strokeStyle='#151419';c.lineWidth=10;c.stroke();
    c.shadowColor='transparent';
    c.strokeStyle='#a9a4a1';c.lineWidth=7;c.stroke();
    c.strokeStyle='#fff3dc';c.lineWidth=2.3;c.stroke();
    disc(c,0,0,9,steel(0,0));
    c.translate(-66,135);c.rotate(.82);
    box(c,-9,-16,18,34,4,'#0a0b11');
    box(c,-7,-15,14,24,3,gradient(c.createLinearGradient(-7,0,7,0),'#403f43','#787479','#24252c'));
    box(c,-6,10,12,5,1.5,'#ff7248');
    c.restore();
  };
}

function bubbleTexture(tone){
  const surface=document.createElement('canvas');
  surface.width=surface.height=240;
  const c=surface.getContext('2d');
  c.translate(120,120);
  c.shadowColor='#6d70c638';c.shadowBlur=14;c.shadowOffsetY=11;
  disc(c,0,0,94,gradient(c.createRadialGradient(-24,-36,6,0,0,96),'#ffffff8c','#ffffff31',tone+'54',tone+'96'));
  c.shadowColor='transparent';
  const spectrum=gradient(c.createConicGradient(-1,0,0),'#ffaeeb','#efe7ff','#87eaff','#fdf1bd','#f2a1ff','#aeeaff','#ffaeeb');
  c.strokeStyle=spectrum;c.lineWidth=6;c.stroke();
  disc(c,0,0,96,gradient(c.createRadialGradient(0,0,61,0,0,96),'#ffffff00','#ffffff18','#ffffffa8'));
  c.strokeStyle='#ffffffcf';c.lineWidth=2;c.stroke();
  for(const [x,y,rx,ry,angle,alpha] of [[-35,-55,39,13,-.56,.95],[39,66,28,6,-.5,.8],[-71,-14,5,10,.28,.84],[57,-48,7,5,.66,.65]]){
    c.fillStyle=`rgba(255,255,255,${alpha})`;c.beginPath();c.ellipse(x,y,rx,ry,angle,0,tau);c.fill();
  }
  return surface;
}
function bubbles(article){
  const textures=['#969bff','#fa92bd','#52d2f2','#e594fc','#ffbc74'].map(bubbleTexture);
  const drops=[
    [-146,-51,40],[-43,-72,52],[66,-70,41],[149,-34,34],
    [-195,32,26],[-97,36,51],[14,25,44],[121,52,50],[209,3,27],
    [-169,93,23],[-3,107,28],[55,94,21],
  ].map(([x,y,r],i)=>({x,y,r,texture:textures[(i*3)%5],burst:-10}));
  let count=0;
  const label=article.querySelector('p');
  return ({c,w,t,pointer,held,press})=>{
    const scale=Math.min(1,w/530);
    c.scale(scale,scale);
    for(const [i,b] of drops.entries()){
      const x=b.x+sin(t*1.3+i*9)*5,y=b.y+sin(t*1.8+i)*8;
      const d=pointer?hypot(x-pointer.x/scale,y-pointer.y/scale):Infinity;
      const hover=d<=b.r;
      if(((held&&hover)||press===i)&&t-b.burst>1.45){
        b.burst=t;
        if(preview||phase==='installing')label.textContent=`已捏破 ${++count} 个泡泡`;
      }
      const age=t-b.burst;
      if(age<.65){
        const f=age/.65;
        c.beginPath();c.arc(x,y,b.r*(1+f*.85),0,tau);
        c.strokeStyle=`rgba(142,148,235,${.6*(1-f)})`;c.lineWidth=2*(1-f);c.stroke();
        for(let j=0;j<15;j++){
          const a=j*tau/15,dist=b.r*(1+f*(.8+random(j)));
          disc(c,x+cos(a)*dist,y+sin(a)*dist+f*f*20,(1-f)*(3+random(j)*5),j%2?'#b3baff':'#ffaedd');
        }
      }
      if(age<1.15)continue;
      const f=clamp((age-1.15)*2.2);
      const r=b.r*1.25*(hover?1.08:1)*(1-(1-f)**3*cos(f*8));
      c.drawImage(b.texture,x-r,y-r,2*r,2*r);
    }
  };
}

function lake(){
  let phase=.22;
  const ridges=[[62,18,5],[91,32,2],[132,55,7]];
  return ({c,w,dt,t,drag})=>{
    phase+=dt/34+drag/w;
    const a=tau*phase,day=.5+.5*sin(a+.8);
    const dusk=sin(PI*day);
    const sky=color([13,17,61],[87,169,240],day);
    const rim=color([94,80,152],[255,224,173],day);
    c.translate(0,-202);
    c.fillStyle=gradient(c.createLinearGradient(0,0,0,286),sky,color([65,57,134],[253,185,149],day),rim);
    c.fillRect(-w/2,-2,w,300);
    for(let i=0;i<110;i++){
      disc(c,(random(i)-.5)*w,random(i+97)*220,random(i+4)*1.5,`rgba(255,255,255,${(1-day)*(.67+.32*sin(i+t*2))})`);
    }
    const sunX=w*.15*cos(a),sunY=206-day*74;
    glow(c,sunX,sunY,165,`rgba(255,197,136,${.1+.7*day})`);
    for(let i=1;i<=3;i++)disc(c,sunX,sunY,46+i*15,'#fff9ee10');
    disc(c,sunX,sunY,46,color([224,232,255],[255,251,207],day));
    for(let i=0;i<9;i++){
      const x=(random(i+57)*w+t*(4+i%5))%(w+220)-w/2-110;
      const y=92+random(i)*110;
      c.fillStyle=`rgba(255,248,230,${day*.2+.04})`;
      c.beginPath();c.ellipse(x,y,random(i+8)*65+28,2+random(i+5)*3,0,0,tau);c.fill();
    }
    ridges.forEach(([h,variance,seed],j)=>{
      c.beginPath();c.moveTo(-w/2,290);
      for(let x=-w/2;x<=w/2+3;x+=3){
        const q=x+seed*20+cos(a)*12*j;
        const relief=.42*sin(q*.019+seed)+.2*sin(q*.041)+.08*cos(q*.095)+.055*sin(q*.35);
        const y=246+j*19-h*(Math.abs(x)/w*1.95)**1.3+variance*relief;
        c.lineTo(x,y);
      }
      c.lineTo(w/2,290);c.closePath();
      c.fillStyle=color([[57,54,119],[41,41,95],[23,29,70]][j],[[186,130,151],[111,101,145],[53,68,110]][j],day);
      c.fill();
    });
    c.fillStyle=gradient(c.createLinearGradient(0,284,0,520),color([38,45,99],[106,125,165],day),'#283659','#101934','#0e152b');
    c.fillRect(-w/2,284,w,240);
    for(let i=0;i<210;i++){
      const y=285+random(i)*79;
      const x=sunX+(random(i+17)-.5)*(25+(y-282)*1.6)+sin(i+t*1.5)*6;
      line(c,x,y,x+random(i+9)*18,y,`rgba(255,231,187,${(364-y)/110*random(i+12)})`,1.3);
    }
    for(let i=0;i<140;i++){
      const x=(random(i+112)-.5)*w,y=287+random(i+97)*235;
      line(c,x,y,x+random(i+60)*39,y,`rgba(220,228,255,${.042+.029*sin(t+i)})`,1.2);
    }
    for(let i=0;i<4;i++){
      const x=sin(t*.12)*w*.23-132+i*24,y=135+sin(i*2)*11+cos(t*.35)*9;
      const wing=sin(t*4+i)*4;
      c.beginPath();c.moveTo(x-9,y-wing);c.quadraticCurveTo(x-3,y-3,x,y+2);c.quadraticCurveTo(x+3,y-3,x+9,y-wing);
      c.strokeStyle=`rgba(17,27,60,${.44+day*.4})`;c.lineWidth=1.8;c.stroke();
    }
    const boat=w*.18*sin(.16*t-1.2);
    c.translate(boat,309+sin(t*2)*1.35);c.rotate(.045*sin(t*1.5));
    c.fillStyle='#172444';c.beginPath();c.moveTo(-22,0);c.lineTo(22,0);c.lineTo(15,6);c.lineTo(-16,6);c.fill();
    c.fillStyle='#fff3db';c.beginPath();c.moveTo(-2,-42);c.lineTo(-3,-3);c.lineTo(-20,-3);c.fill();
    c.fillStyle='#ffd3ad';c.beginPath();c.moveTo(1,-35);c.lineTo(1,-3);c.lineTo(16,-3);c.fill();
    glow(c,-2,-42,10+3*dusk,'#ffda92cf');
  };
}

const main=document.querySelector('main'),play=document.querySelector('#play');
const mode=document.body.dataset.setup;
const preview=mode==='preview';
const selection=preview?-1:crypto.getRandomValues(new Uint32Array(1))[0]%4;
const preference=matchMedia('(prefers-reduced-motion: reduce)');
let paused=preference.matches,frame=0,last=0,phase='installing';
const scenes=[...document.querySelectorAll('article')].flatMap((article,index)=>{
  if(!preview&&index!==selection){
    article.remove();
    return [];
  }
  article.append(document.querySelector('template').content.cloneNode(true));
  const {name,hint}=article.dataset;
  if(!preview){
    article.querySelector('h2').textContent={install:'正在安装 Naumi',update:'正在更新 Naumi',remove:'正在卸载 Naumi'}[mode];
  }
  const canvas=article.querySelector('canvas'),expand=article.querySelector('.expand');
  article.querySelector('p').textContent=hint;
  expand.querySelector('span').textContent='0'+(index+1);
  expand.onclick=()=>select(main.classList.contains('solo')?'all':article.id);
  canvas.setAttribute('aria-label',name+'。'+hint);
  const s={article,canvas,c:canvas.getContext('2d'),t:0,dt:0,w:820,pointer:null,held:false,drag:0,press:null,
    draw:[blocks,vinyl,bubbles,lake][index](article)};
  let key=0;
  function move(event){
    const rect=canvas.getBoundingClientRect();
    const x=(event.clientX-rect.left-rect.width/2)*520/rect.height;
    const y=(event.clientY-rect.top)*520/rect.height-202;
    if(s.held&&s.pointer)s.drag+=x-s.pointer.x;
    s.pointer={x,y};
  }
  canvas.onpointerdown=e=>{
    canvas.setPointerCapture(e.pointerId);move(e);s.held=true;
    if(paused&&phase!=='timeout')playback(false);
    render(s,0);
  };
  canvas.onpointermove=move;
  canvas.onpointerleave=()=>{s.pointer=null;};
  canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=()=>{s.held=false;};
  canvas.onkeydown=e=>{
    if(e.key===' '||e.key==='Enter'){
      e.preventDefault();
      if(paused&&phase!=='timeout')playback(false);
      s.press=key++%12;s.held=true;s.drag=95;
    }
  };
  canvas.onblur=canvas.onkeyup=()=>{s.held=false;};
  function syncSize(){
    const {width,height}=canvas.getBoundingClientRect();
    if(!height)return false;
    const dpr=Math.min(devicePixelRatio,2);
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
    s.w=width*520/height;
    render(s,0);
    return true;
  }
  syncSize();
  new ResizeObserver(syncSize).observe(canvas);
  return s;
});

function render(s,dt){
  if(s.article.hidden)return;
  const {c,canvas}=s;
  s.t+=dt;s.dt=dt;
  c.clearRect(0,0,canvas.width,canvas.height);
  c.save();c.scale(canvas.height/520,canvas.height/520);c.translate(s.w/2,202);
  s.draw(s);
  c.restore();s.drag=0;s.press=null;
}
function animate(now){
  const dt=last?Math.min((now-last)/1000,.08):0;
  last=now;
  for(const s of scenes)render(s,dt);
  frame=requestAnimationFrame(animate);
}
function playback(stop){
  paused=stop;
  cancelAnimationFrame(frame);
  last=0;
  play.setAttribute('aria-label',paused?'播放动画':'暂停动画');
  play.querySelector('path').setAttribute('d',paused?'M7 5 18 12 7 19Z':'M8 6v12M16 6v12');
  if(!paused&&!document.hidden)frame=requestAnimationFrame(animate);
}
function select(id){
  main.classList.toggle('solo',id!=='all');
  for(const {article} of scenes){
    article.hidden=id!=='all'&&article.id!==id;
    article.querySelector('strong').textContent=id==='all'?article.dataset.name:'返回四款对比';
  }
  for(const button of document.querySelectorAll('nav button'))button.setAttribute('aria-pressed',button.dataset.view===id);
  window.scrollTo(0,0);
}
function setPhase(next){
  if(preview||!scenes.length)return;
  if(next!=='installing'&&next!=='launching'&&next!=='timeout')return;
  phase=next;
  const {article}=scenes[0];
  const win=article.querySelector('.window');
  const heading=article.querySelector('h2');
  const subtitle=article.querySelector('p');
  const closeBtn=article.querySelector('.brand .close');
  const actions=article.querySelector('.actions');
  const reopenBtn=actions?.querySelector('[data-action="reopen"]');
  win.dataset.phase=phase;
  if(phase==='installing'){
    heading.textContent={install:'正在安装 Naumi',update:'正在更新 Naumi',remove:'正在卸载 Naumi'}[mode];
    subtitle.textContent=article.dataset.hint;
    if(closeBtn){closeBtn.disabled=true;closeBtn.title='操作完成后可以关闭';}
    if(actions)actions.hidden=true;
    if(reopenBtn)reopenBtn.disabled=false;
    playback(preference.matches);
  }else if(phase==='launching'){
    heading.textContent='正在打开 Naumi';
    subtitle.textContent='新版本已安装，启动完成后将自动切换';
    if(closeBtn){closeBtn.disabled=false;closeBtn.title='关闭窗口';}
    if(actions)actions.hidden=true;
    if(reopenBtn)reopenBtn.disabled=false;
    playback(preference.matches);
  }else if(phase==='timeout'){
    heading.textContent='更新已安装';
    subtitle.textContent='Naumi 尚未就绪。你可以重新打开应用，无需再次安装。';
    if(closeBtn){closeBtn.disabled=false;closeBtn.title='关闭窗口';}
    if(actions)actions.hidden=false;
    if(reopenBtn)reopenBtn.disabled=false;
    playback(true);
  }
}
window.__naumiSetPhase=setPhase;
document.querySelectorAll('nav button').forEach(button=>{button.onclick=()=>select(button.dataset.view);});
document.addEventListener('keydown',e=>{
  if(!preview||e.ctrlKey||e.altKey||e.metaKey)return;
  if(e.key==='Escape')select('all');
  else if(/^[1-4]$/.test(e.key))select(scenes[+e.key-1].article.id);
});
document.addEventListener('visibilitychange',()=>playback(paused));
preference.addEventListener('change',()=>playback(phase==='timeout'?true:preference.matches));
play.onclick=()=>playback(!paused);
if(preview)select('all');
else{
  const bar=document.querySelector('.brand');
  bar.onpointerdown=event=>{
    if(event.button===0&&!event.target.closest('button'))window.chrome?.webview?.postMessage('move');
  };
  bar.querySelector('.minimize').onclick=()=>window.chrome?.webview?.postMessage('minimize');
  const closeBtn=bar.querySelector('.close');
  if(closeBtn)closeBtn.onclick=()=>{if(!closeBtn.disabled)window.chrome?.webview?.postMessage('close');};
  const actions=document.querySelector('.actions');
  if(actions){
    const closeAction=actions.querySelector('[data-action="close"]');
    const reopenAction=actions.querySelector('[data-action="reopen"]');
    if(closeAction)closeAction.onclick=()=>window.chrome?.webview?.postMessage('close');
    if(reopenAction)reopenAction.onclick=()=>{
      if(reopenAction.disabled)return;
      reopenAction.disabled=true;
      window.chrome?.webview?.postMessage('reopen');
    };
  }
  window.chrome?.webview?.addEventListener?.('message',event=>{
    const next=typeof event.data==='string'?event.data:event.data?.phase;
    if(next)setPhase(next);
  });
}
playback(paused);
if(!preview){
  requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
    window.chrome?.webview?.postMessage('ready');
  })));
}

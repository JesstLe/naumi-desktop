import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {stringify} from 'yaml';
import {chromium} from '../desktop/node_modules/playwright/index.mjs';
import {extendNativeComposer} from './native-composer-extension.mjs';
import {extendAgentTriggers} from './native-agent-mentions-extension.mjs';
import {extendNativeSettings} from './native-settings-extension.mjs';

const root=process.cwd();
const out=path.join(root,'evidence/next-reply-prediction');
fs.mkdirSync(out,{recursive:true});

const temporary=path.join(root,'runtime','next-reply-fixture-'+randomUUID());
const home=path.join(temporary,'home');
const profile=path.join(home,'profiles/web');
const workdir=path.join(temporary,'ordinary');
const botWorkdir=path.join(temporary,'bot-workspace');
fs.mkdirSync(path.join(profile,'node_modules/@naumi'),{recursive:true});
fs.mkdirSync(workdir,{recursive:true});
fs.mkdirSync(botWorkdir,{recursive:true});

for(const[name,folder]of [['dsh-enterprise','naumi-enterprise'],['dsh-ui-layout','naumi-ui-layout'],['dsh-sidebar-browser','naumi-sidebar-browser']]){
  fs.symlinkSync(path.join(root,'plugins',folder),path.join(profile,'node_modules/@naumi',name),'junction');
}
fs.symlinkSync(path.join(root,'node_modules/@deepseek-ai'),path.join(profile,'node_modules/@deepseek-ai'),'junction');
fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({
  name:'naumi-next-reply-fixture',
  private:true,
  dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@deepseek-ai/dsh-experimental-agent-team-profile','@naumi/dsh-enterprise']}},
}));

// Real local loopback OpenAI-compatible SSE server so the FULL chain runs live:
// user prompt -> DSH AgentLoop -> assistant reply -> turn/end -> NextReplyService -> LLM prediction -> UI!
let chatCalls=0,predictionCalls=0;
const upstream=http.createServer(async(req,res)=>{
  const chunks=[];
  for await(const c of req)chunks.push(c);
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');
  const messages=Array.isArray(body.messages)?body.messages:[];
  const systemText=messages.filter(m=>m.role==='system'||m.role==='developer').map(m=>typeof m.content==='string'?m.content:JSON.stringify(m.content)).join('\n');
  const allText=messages.map(m=>typeof m.content==='string'?m.content:JSON.stringify(m.content)).join('\n');
  const isPrediction=systemText.includes('predict what the human user is most likely to type next');
  const isTitle=systemText.includes('Create a concise title')||systemText.includes('session title');

  let content;
  if(isTitle){
    content=allText.includes('推广预算')?'推广预算消耗分析':'退款率上升分析';
  }else if(isPrediction){
    predictionCalls++;
    if(allText.includes('预测候选群验收')){
      content=JSON.stringify([
        '@研发助理 帮我确认一下接口超时原因',
        '@项目主管 同步一下今天的交付排期',
      ]);
    }else if(allText.includes('推广预算')){
      content=JSON.stringify([
        '暂停计划 B 并把预算挪到高 ROI 计划',
      ]);
    }else if(predictionCalls===1){
      content=JSON.stringify([
        '按 SKU 维度拆解一下退款原因',
        '帮我生成一版客服安抚话术',
        '整理一份可执行排查清单',
      ]);
    }else{
      content=JSON.stringify([
        '按尺码段统计退货占比（第'+predictionCalls+'次预测）',
        '对比竞品尺码表差异',
      ]);
    }
  }else{
    chatCalls++;
    if(allText.includes('推广预算')){
      content='今日推广总消耗 ¥12,480，ROI 3.2，计划 B 转化成本偏高，建议优化预算分配。';
    }else if(allText.includes('退款率')){
      content='最近 7 天退款率从 4.1% 上升到 6.4%，主要集中在两款夏季连衣裙的尺码偏小问题。需要我按 SKU 拆解、生成客服安抚话术，还是整理一份排查清单？';
    }else{
      content='已收到群内同步。目前排查下来主要集中在支付回调超时，研发侧可先核查最近一次发布。';
    }
  }

  res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache',Connection:'keep-alive'});
  const id='chatcmpl-'+randomUUID();
  const created=Math.floor(Date.now()/1000);
  const send=obj=>res.write(`data: ${JSON.stringify(obj)}\n\n`);
  send({id,object:'chat.completion.chunk',created,model:body.model||'fixture-model',choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]});
  send({id,object:'chat.completion.chunk',created,model:body.model||'fixture-model',choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:40,completion_tokens:24,total_tokens:64}});
  res.write('data: [DONE]\n\n');
  res.end();
});
await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
const upstreamPort=upstream.address().port;

fs.writeFileSync(path.join(home,'cordis.patch.yml'),stringify([
  {id:'ui-theme',config:{preference:'light'}},
  {id:'session-log-deepseek',disabled:true},
  {id:'agent-default-model',config:{provider:'fixture',model:'fixture-model'}},
]));
fs.writeFileSync(path.join(profile,'cordis.patch.yml'),stringify([
  {id:'ui-settings-general',config:{welcomeNoticeVersion:'2026-09-28.1'}},
  {id:'llm-pi-ai',config:{providers:{fixture:{
    displayName:'隔离测试模型',
    api:'openai-completions',
    baseURL:`http://127.0.0.1:${upstreamPort}/v1`,
    apiKeyEnv:'NAUMI_NR_FIXTURE_KEY',
    models:[{id:'fixture-model',name:'测试模型',contextWindow:128000,maxTokens:2048,reasoningEfforts:false}],
  }}}},
]));

const sock=http.createServer();
await new Promise(r=>sock.listen(0,'127.0.0.1',r));
const port=sock.address().port;
await new Promise(r=>sock.close(r));
const base='http://127.0.0.1:'+port;

let output='',browser;
const child=spawn(process.execPath,[path.join(root,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--host','127.0.0.1','--port',String(port),'--no-open'],{
  cwd:root,
  env:{...process.env,DSH_HOME:home,DSH_TELEMETRY_MODE:'DISABLED',NAUMI_NR_FIXTURE_KEY:'local-fixture-only'},
  windowsHide:true,
});
child.stdout.on('data',b=>output+=b);
child.stderr.on('data',b=>output+=b);

const checks=[];
function check(name,value){
  assert(value,name);
  checks.push(name);
  console.log('NEXT_REPLY_UI_PASS '+name);
}

try{
  let launch;
  for(let i=0;i<200;i++){
    launch=output.match(new RegExp('http://127\\.0\\.0\\.1:'+port+'/?\\?token=[A-Za-z0-9_~.%-]+'))?.[0];
    if(launch)break;
    if(child.exitCode!==null)throw Error('FIXTURE_BOOT_FAILED\n'+output);
    await new Promise(r=>setTimeout(r,200));
  }
  assert(launch,'FIXTURE_BOOT_TIMEOUT');

  const exchange=await fetch(launch,{redirect:'manual'});
  const cookie=exchange.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
  async function call(url,body,extraHeaders={}){
    const r=await fetch(base+url,{
      headers:{cookie,'Content-Type':'application/json',origin:base,...extraHeaders},
      ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
    });
    const text=await r.text();
    let value;try{value=JSON.parse(text);}catch{throw Error(`${url} non-json ${r.status}: ${text.slice(0,200)}`);}
    assert(r.ok,`${url} failed ${r.status}: ${JSON.stringify(value)}`);
    return value;
  }
  async function rpc(method,args){
    const v=await call('/api/'+method,{type:'client-request',rpcId:randomUUID(),method,payload:{args}});
    assert(v.result?.ok,JSON.stringify(v));
    return v.result.value;
  }

  // Verify real host settings endpoint defaults to enabled=true
  const initialSettings=await call('/naumi/next-reply/settings');
  check('host_settings_default_enabled',initialSettings.enabled===true);

  // Create real ordinary workspace + separate Bot workspace, bots & a real group chat!
  const workspace=(await rpc('workspace/create',{request:{path:workdir}})).workspace;
  const botWorkspace=(await rpc('workspace/create',{request:{path:botWorkdir}})).workspace;

  const primary=await call('/naumi/bots',{action:'create-primary',requestId:randomUUID(),expectedRevision:0,name:'项目主管',workspaceId:botWorkspace.workspaceId},{'x-naumi-bots':'1'});
  const cat=await call('/naumi/bots');
  const devRes=await call('/naumi/bots',{action:'create',requestId:randomUUID(),expectedRevision:cat.revision,fields:{name:'研发助理',kind:'agent',purpose:'排查接口异常'}},{'x-naumi-bots':'1'});
  const devBot=devRes.bot??devRes;
  const room=await call('/naumi/bot-groups',{
    action:'create',
    id:randomUUID(),
    name:'预测候选群验收',
    botIds:[primary.id,devBot.id],
    defaultBotId:primary.id,
  },{'x-naumi-bot-groups':'1'});

  browser=await chromium.launch({headless:true,channel:'chrome'});
  const context=await browser.newContext({viewport:{width:1360,height:900},colorScheme:'light'});
  const page=await context.newPage();
  const errors=[],consoleErrors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.log('PAGEERROR:',e.message);});
  page.on('console',m=>{if(m.type()==='error')consoleErrors.push(m.text());});

  const composerLoaded=fs.readFileSync(path.join(root,'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js'),'utf8');
  const composerCandidate=extendNativeComposer(composerLoaded);
  const triggerLoaded=fs.readFileSync(path.join(root,'node_modules/@deepseek-ai/dsh-client-ui-input-trigger/lib/client.js'),'utf8');
  const triggerCandidate=extendAgentTriggers(triggerLoaded);
  const settingsLoaded=fs.readFileSync(path.join(root,'node_modules/@deepseek-ai/dsh-client-ui-settings-general/lib/client.js'),'utf8');
  const settingsCandidate=extendNativeSettings(settingsLoaded);
  const core=v=>v.replaceAll('\r\n','\n').replace(/\/\/# sourceMappingURL=[^\n]*/g,'').trim();

  await page.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(['http:','https:'].includes(u.protocol)&&u.origin!==base)return route.abort();
    if(u.pathname==='/naumi/workspace')return route.fulfill({status:401,contentType:'application/json',body:'{"error":"COLLABORATION_LOGIN_REQUIRED"}'});
    if(req.resourceType()==='script'){
      const res=await route.fetch(),text=await res.text();
      let body=text.replaceAll('\r\n','\n'),changed=false;
      for(const [loaded,cand] of [[composerLoaded,composerCandidate],[triggerLoaded,triggerCandidate],[settingsLoaded,settingsCandidate]]){
        if(body.includes(core(loaded))){body=body.replace(core(loaded),()=>core(cand));changed=true;}
      }
      return changed?route.fulfill({response:res,body}):route.fulfill({response:res});
    }
    return route.continue();
  });

  await context.addInitScript(()=>{
    if(!sessionStorage.getItem('nr-setup')){
      localStorage.setItem('naumi.navigationMode.v1','threads');
      sessionStorage.setItem('naumi.activePanel','naumi-workbench');
      sessionStorage.setItem('nr-setup','1');
    }
  });

  // Boot app to naumi-workbench and click real "AI 协作" to start Session A!
  await page.goto(launch);
  await page.getByRole('button',{name:'AI 协作'}).first().waitFor({timeout:30000});
  await page.getByRole('button',{name:'AI 协作'}).first().click();
  const convHost=page.locator('[data-conversation-session]').first();
  await convHost.waitFor({timeout:20000});
  const sessionAId=await convHost.getAttribute('data-conversation-session');
  assert.ok(sessionAId,'sessionAId missing');

  const editor=page.locator('[data-composer-input]').first();
  await editor.waitFor({timeout:15000});

  // Blank session has NO candidate strip
  check('blank_session_has_no_candidates',await page.locator('[data-next-reply]').count()===0);

  // Send a REAL message in sessionA -> real DSH turn -> real NextReplyService auto-prediction!
  await editor.click();
  await editor.fill('帮我分析一下最近 7 天退款率上升的原因');
  await editor.press('Enter');

  // Wait for real assistant response AND real auto-predicted candidate strip!
  await page.getByText('最近 7 天退款率从 4.1% 上升到 6.4%').first().waitFor({timeout:20000});
  const strip=page.locator('[data-next-reply="ready"]');
  await strip.waitFor({timeout:20000});
  const chips=strip.locator('[role="option"]');
  check('auto_prediction_triggers_after_real_turn',chatCalls>=1&&predictionCalls>=1&&await chips.count()===3);
  check('first_candidate_active_with_tab_keycap',await chips.nth(0).getAttribute('aria-selected')==='true'&&await chips.nth(0).locator('.naumi-nr-kbd').textContent()==='Tab');

  // Verify strip sits strictly ABOVE composer card with zero overlap and zero overflow
  const geometry=await page.evaluate(()=>{
    const s=document.querySelector('[data-next-reply="ready"]').getBoundingClientRect();
    const c=document.querySelector('[data-composer-card]').getBoundingClientRect();
    return {stripBottom:s.bottom,cardTop:c.top,stripWidth:s.width,cardWidth:c.width,overflowX:document.documentElement.scrollWidth>window.innerWidth};
  });
  check('strip_above_composer_card_no_overlap',geometry.stripBottom<=geometry.cardTop+1&&!geometry.overflowX);
  await page.screenshot({path:path.join(out,'desktop-session-candidates.png')});

  // ArrowRight / ArrowLeft cycles active candidate cleanly
  await editor.click();
  await editor.press('ArrowRight');
  check('arrow_right_cycles_active_candidate',await chips.nth(1).getAttribute('aria-selected')==='true');
  await editor.press('ArrowLeft');
  check('arrow_left_cycles_back',await chips.nth(0).getAttribute('aria-selected')==='true');

  // IME composing + Tab MUST NOT adopt candidate (Lexical inserts zero-width composition guard)
  const chatCallsBeforeAdopt=chatCalls;
  await editor.dispatchEvent('compositionstart');
  await editor.press('Tab');
  const imeText=(await editor.innerText()).replace(/\u200B/g,'').trim();
  check('ime_composing_tab_does_not_adopt',imeText===''&&chatCalls===chatCallsBeforeAdopt);
  await editor.dispatchEvent('compositionend');
  await page.waitForTimeout(40);
  await strip.waitFor({timeout:5000});

  // Plain Tab adopts active candidate into real Lexical editor WITHOUT sending
  await editor.click();
  await editor.press('Tab');
  await page.waitForFunction(()=>document.querySelector('[data-composer-input]')?.innerText.includes('按 SKU 维度拆解一下退款原因'));
  check('tab_adopts_candidate_without_sending',(await editor.innerText()).trim()==='按 SKU 维度拆解一下退款原因'&&chatCalls===chatCallsBeforeAdopt);
  check('strip_hides_while_draft_non_empty',await strip.count()===0);

  // Native Ctrl+Z undoes adopted candidate in 1 step and restores candidate strip
  await editor.press('Control+z');
  await strip.waitFor({timeout:5000});
  check('ctrl_z_undoes_and_restores_candidates',(await editor.innerText()).trim()===''&&await chips.count()===3);

  // Clicking candidate #2 fills it into editor without sending
  await chips.nth(1).click();
  await page.waitForFunction(()=>document.querySelector('[data-composer-input]')?.innerText.includes('帮我生成一版客服安抚话术'));
  check('click_candidate_fills_editor_without_sending',(await editor.innerText()).trim()==='帮我生成一版客服安抚话术'&&chatCalls===chatCallsBeforeAdopt);

  // Clearing editor restores candidates; typing '/' opens native slash menu & hides candidates
  await editor.fill('');
  await strip.waitFor({timeout:5000});
  await editor.fill('/');
  await page.locator('[data-trigger-menu]').waitFor({timeout:5000});
  check('slash_menu_unobstructed_and_hides_candidates',await strip.count()===0&&await page.locator('[data-trigger-menu]').isVisible());
  await editor.press('Escape');
  await editor.press('Backspace');
  await strip.waitFor({timeout:5000});

  // Refresh button invokes real Host POST /naumi/next-reply {action:'refresh'} & updates candidates
  const predBeforeRefresh=predictionCalls;
  await strip.getByRole('button',{name:'重新预测候选'}).click();
  await page.waitForFunction(()=>document.querySelector('[data-next-reply="ready"]')?.textContent.includes('按尺码段统计退货占比'));
  check('refresh_button_regenerates_candidates',predictionCalls>predBeforeRefresh&&await chips.count()===2);

  // Escape dismisses candidates cleanly and persists on Host
  await editor.click();
  await editor.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('[data-next-reply]'));
  const afterDismissHost=await call('/naumi/next-reply?sessionId='+encodeURIComponent(sessionAId));
  check('escape_dismisses_and_persists_on_host',afterDismissHost.dismissed===true&&afterDismissHost.candidates.length===0);

  // Start Session B via real "工作台" -> "AI 协作" button -> verify strict per-session isolation!
  await page.getByRole('button',{name:'工作台'}).first().click();
  await page.getByRole('button',{name:'AI 协作'}).first().waitFor({timeout:15000});
  await page.getByRole('button',{name:'AI 协作'}).first().click();
  await page.waitForFunction(prev=>{
    const el=document.querySelector('[data-conversation-session]');
    return el&&el.getAttribute('data-conversation-session')&&el.getAttribute('data-conversation-session')!==prev;
  },sessionAId,{timeout:20000});
  const sessionBId=await page.locator('[data-conversation-session]').first().getAttribute('data-conversation-session');
  assert.ok(sessionBId&&sessionBId!==sessionAId,'sessionBId must differ from sessionAId');
  check('session_b_blank_has_no_session_a_bleed',await page.locator('[data-next-reply]').count()===0);
  await editor.click();
  await editor.fill('看下今天的推广预算消耗');
  await editor.press('Enter');
  await page.getByText('今日推广总消耗 ¥12,480').first().waitFor({timeout:20000});
  await strip.waitFor({timeout:20000});
  check('session_b_isolated_prediction',await chips.count()===1&&(await chips.nth(0).innerText()).includes('暂停计划 B'));

  // Responsive viewport checks (580px, 360px)
  for(const width of [580,360]){
    await page.setViewportSize({width,height:900});
    await page.waitForTimeout(150);
    const fits=await page.evaluate(()=>{
      const s=document.querySelector('[data-next-reply="ready"]');
      if(!s)return false;
      const r=s.getBoundingClientRect();
      return r.left>=0&&r.right<=window.innerWidth+1&&document.documentElement.scrollWidth<=window.innerWidth+1;
    });
    check('responsive_fits_viewport_'+width,fits);
    if(width===360)await page.screenshot({path:path.join(out,'narrow-360-candidates.png')});
  }
  await page.setViewportSize({width:1360,height:900});

  // Open General Settings -> verify toggle row, switch OFF -> persists & hides candidates, switch ON -> persists!
  const settingsBtn=page.locator('[data-slot="settings.trigger"]').first();
  await settingsBtn.click();
  const settingsRow=page.locator('[data-next-reply-settings]');
  await settingsRow.waitFor({timeout:10000});
  await settingsRow.scrollIntoViewIfNeeded();
  const toggleSwitch=settingsRow.getByRole('switch',{name:'自动预测下一次对话'});
  check('settings_toggle_present_and_checked',await toggleSwitch.getAttribute('aria-checked')==='true');
  await page.screenshot({path:path.join(out,'settings-general-toggle.png')});
  await toggleSwitch.click();
  await page.waitForFunction(()=>document.querySelector('[data-next-reply-settings] [role="switch"]')?.getAttribute('aria-checked')==='false');
  const persistedOff=await call('/naumi/next-reply/settings');
  check('settings_toggle_off_persisted_on_host',persistedOff.enabled===false);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check('candidates_hidden_when_setting_disabled',await strip.count()===0);

  // Re-enable in Settings
  await settingsBtn.click();
  await settingsRow.waitFor({timeout:10000});
  await toggleSwitch.click();
  await page.waitForFunction(()=>document.querySelector('[data-next-reply-settings] [role="switch"]')?.getAttribute('aria-checked')==='true');
  check('settings_toggle_on_persisted_on_host',(await call('/naumi/next-reply/settings')).enabled===true);
  await page.keyboard.press('Escape');

  // Group Chat end-to-end: open real group, send a real post -> real bot reply -> real room prediction!
  await page.evaluate(id=>{
    localStorage.setItem('naumi.navigationMode.v1','bot');
    sessionStorage.setItem('naumi.groupSelection.v1',id);
    sessionStorage.setItem('naumi.activePanel','naumi-conversation');
  },room.id);
  await page.reload();
  await page.getByRole('button',{name:'修改群名',exact:true}).waitFor({timeout:20000});
  const groupEditor=page.locator('.nbc-native-dock [data-composer-input]').first();
  await groupEditor.waitFor({timeout:15000});
  await groupEditor.click();
  await groupEditor.fill('大家同步一下接口超时排查进展');
  await groupEditor.press('Enter');
  await page.getByText('支付回调超时').first().waitFor({timeout:25000});
  const groupStrip=page.locator('.nbc-native-dock [data-next-reply="ready"]');
  await groupStrip.waitFor({timeout:20000});
  const groupChips=groupStrip.locator('[role="option"]');
  check('group_chat_auto_prediction_appears',await groupChips.count()===2);
  await page.screenshot({path:path.join(out,'group-chat-candidates.png')});
  await groupEditor.click();
  await groupEditor.press('Tab');
  await page.waitForFunction(()=>document.querySelector('.nbc-native-dock [data-composer-input]')?.innerText.includes('@研发助理'));
  check('group_chat_tab_adopts_candidate',(await groupEditor.innerText()).includes('@研发助理 帮我确认一下接口超时原因'));

  check('zero_page_errors',errors.length===0);
  fs.writeFileSync(path.join(out,'UI_VERIFICATION.json'),JSON.stringify({
    status:'PASS',
    checks,
    chatCalls,
    predictionCalls,
    pageErrors:errors,
    consoleErrors,
    screenshots:[
      'desktop-session-candidates.png',
      'narrow-360-candidates.png',
      'settings-general-toggle.png',
      'group-chat-candidates.png',
    ],
  },null,2)+'\n');
  console.log('NEXT_REPLY_UI_COMPLETE checks='+checks.length+' chatCalls='+chatCalls+' predictionCalls='+predictionCalls+' errors='+errors.length);
}finally{
  await browser?.close();
  child.kill();
  await new Promise(r=>child.exitCode!==null?r():child.once('close',r));
  upstream.closeAllConnections?.();
  await new Promise(r=>upstream.close(r));
  fs.writeFileSync(path.join(out,'fixture.log'),output.replace(/\?token=[A-Za-z0-9_~.%-]+/g,'?token=REDACTED'));
  fs.rmSync(temporary,{recursive:true,force:true});
}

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
const out=path.join(root,'evidence/layered-memory');
fs.mkdirSync(out,{recursive:true});

const temporary=path.join(root,'runtime','layered-memory-fixture-'+randomUUID());
const home=path.join(temporary,'home');
const profile=path.join(home,'profiles/web');
const alphaDir=path.join(temporary,'workspace-alpha');
const betaDir=path.join(temporary,'workspace-beta');
const botDir=path.join(temporary,'bot-workspace');
fs.mkdirSync(path.join(profile,'node_modules/@naumi'),{recursive:true});
fs.mkdirSync(alphaDir,{recursive:true});
fs.mkdirSync(betaDir,{recursive:true});
fs.mkdirSync(botDir,{recursive:true});

for(const[name,folder]of [['dsh-enterprise','naumi-enterprise'],['dsh-ui-layout','naumi-ui-layout'],['dsh-sidebar-browser','naumi-sidebar-browser']]){
  fs.symlinkSync(path.join(root,'plugins',folder),path.join(profile,'node_modules/@naumi',name),'junction');
}
fs.symlinkSync(path.join(root,'node_modules/@deepseek-ai'),path.join(profile,'node_modules/@deepseek-ai'),'junction');
fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({
  name:'naumi-layered-memory-fixture',
  private:true,
  dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@deepseek-ai/dsh-experimental-agent-team-profile','@naumi/dsh-enterprise']}},
}));

// Real local loopback OpenAI-compatible SSE server recording EVERY chat system prompt
// so we verify actual prompt-context injection & layer isolation end-to-end!
let chatCalls=0,extractCalls=0;
const observedChatSystems=[];

const upstream=http.createServer(async(req,res)=>{
  const chunks=[];
  for await(const c of req)chunks.push(c);
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');
  const messages=Array.isArray(body.messages)?body.messages:[];
  const msgText=m=>typeof m.content==='string'?m.content:JSON.stringify(m.content);
  const systemText=messages.filter(m=>m.role==='system'||m.role==='developer').map(msgText).join('\n');
  const rawUserMsgs=messages.filter(m=>m.role==='user').map(msgText);
  const latestRuntimeContext=rawUserMsgs.findLast(t=>t.includes('Current runtime context.'))??'';
  const allContextText=[systemText,latestRuntimeContext].filter(Boolean).join('\n');
  const userMsgs=rawUserMsgs.filter(t=>!t.includes('Current runtime context.'));
  const userText=userMsgs.at(-1)??'';
  const matchLatest=(...phrases)=>{
    let best=-1,idx=-1;
    for(let i=0;i<phrases.length;i++){
      const pos=userMsgs.map(m=>m.includes(phrases[i])).lastIndexOf(true);
      if(pos>best){best=pos;idx=i;}
    }
    return idx;
  };
  const isExtract=systemText.includes('long-term memory extractor for Naumi');
  const isPrediction=systemText.includes('predict what the human user is most likely to type next');
  const isTitle=systemText.includes('Create a concise title')||systemText.includes('session title');

  let content;
  if(isTitle){
    content='分层记忆测试会话';
  }else if(isPrediction){
    content='[]';
  }else if(isExtract){
    extractCalls++;
    if(userText.includes('接口统一返回 JSON')){
      content=JSON.stringify([
        {scope:'workspace',kind:'procedure',text:'接口统一返回 JSON 并携带 requestId',quote:'接口统一返回 JSON 格式并带 requestId',confidence:'high'},
      ]);
    }else if(userText.includes('每周五下午固定发版')){
      content=JSON.stringify([
        {scope:'workspace',kind:'procedure',text:'团队每周五下午固定发版',quote:'我们团队每周五下午固定发版',confidence:'high'},
        {scope:'user',kind:'preference',text:'偏好用简短要点沟通',quote:'我平时偏好用简短要点沟通',confidence:'high'},
      ]);
    }else{
      content='[]';
    }
  }else{
    chatCalls++;
    observedChatSystems.push({call:chatCalls,userText:userMsgs.join('\n'),systemText:allContextText});
    const hit=matchLatest('记住我的偏好','每周五下午固定发版','接口统一返回 JSON','确认你看到的记忆');
    if(hit===0){
      content='好的，已经记住你的汇报偏好：后续所有汇报都会先给出核心结论。';
    }else if(hit===1){
      content='了解！后续排期与发布建议都会按每周五下午发版的节奏，并以简短要点呈现。';
    }else if(hit===2){
      content='明白，接口契约我会统一采用 JSON 格式并包含 requestId 字段。';
    }else if(hit===3){
      content='已核对当前上下文记忆，我会按当前可用规则协助你。';
    }else{
      content='收到，我已结合当前上下文完成处理。';
    }
  }

  res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache',Connection:'keep-alive'});
  const id='chatcmpl-'+randomUUID();
  const created=Math.floor(Date.now()/1000);
  const send=obj=>res.write(`data: ${JSON.stringify(obj)}\n\n`);
  send({id,object:'chat.completion.chunk',created,model:body.model||'fixture-model',choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]});
  send({id,object:'chat.completion.chunk',created,model:body.model||'fixture-model',choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:45,completion_tokens:26,total_tokens:71}});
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
    apiKeyEnv:'NAUMI_MEM_FIXTURE_KEY',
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
  env:{...process.env,DSH_HOME:home,DSH_TELEMETRY_MODE:'DISABLED',NAUMI_MEM_FIXTURE_KEY:'local-fixture-only'},
  windowsHide:true,
});
child.stdout.on('data',b=>output+=b);
child.stderr.on('data',b=>output+=b);

const checks=[];
function check(name,value){
  assert(value,name);
  checks.push(name);
  console.log('MEMORY_UI_PASS '+name);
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

  // Register bot-workspace + Bot first, then workspace-alpha & workspace-beta, and create an explicit ordinary thread in workspace-alpha.
  const wsBot=(await rpc('workspace/create',{request:{path:botDir}})).workspace;
  const primary=await call('/naumi/bots',{action:'create-primary',requestId:randomUUID(),expectedRevision:0,name:'研发助手',workspaceId:wsBot.workspaceId},{'x-naumi-bots':'1'});
  const wsAlpha=(await rpc('workspace/create',{request:{path:alphaDir}})).workspace;
  const wsBeta=(await rpc('workspace/create',{request:{path:betaDir}})).workspace;
  const {sessionId:alphaSessionId}=await rpc('session/create',{request:{workspaceId:wsAlpha.workspaceId}});
  assert.ok(alphaSessionId&&alphaSessionId!==primary.homeSessionId,'alphaSession must be an ordinary thread in workspace-alpha');

  const initSum=await call('/naumi/memory?view=summary');
  check('host_memory_default_settings',initSum.settings.enabled===true&&initSum.settings.autoExtract===true&&initSum.settings.extractMode==='auto');
  check('host_summary_lists_workspaces_and_bots',initSum.workspaces.length>=2&&initSum.bots.some(b=>b.id===primary.id));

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
    if(!sessionStorage.getItem('mem-setup')){
      localStorage.setItem('naumi.navigationMode.v1','threads');
      sessionStorage.setItem('naumi.activePanel','conversation');
      sessionStorage.setItem('mem-setup','1');
    }
  });

  // Boot app to authenticate cookie, then open the ordinary thread in workspace-alpha directly!
  await page.goto(launch);
  await page.waitForTimeout(300);
  await page.goto(`${base}/#session=${encodeURIComponent(alphaSessionId)}`);
  const convHost=page.locator(`[data-conversation-session="${alphaSessionId}"]`).first();
  await convHost.waitFor({timeout:25000});
  const editor=page.locator('[data-composer-input]').first();
  await editor.waitFor({timeout:15000});

  // Scenario 1: Explicit remember command -> inline composer receipt -> Undo!
  await editor.click();
  await editor.fill('记住我的偏好：所有汇报必须先给结论');
  await editor.press('Enter');
  await page.getByText('后续所有汇报都会先给出核心结论').first().waitFor({timeout:20000});

  const receipt=page.locator('[data-memory-receipt]');
  try{
    await receipt.waitFor({timeout:8000});
  }catch(err){
    const recApi=await call('/naumi/memory/receipts?sessionId='+encodeURIComponent(alphaSessionId));
    const userApi=await call('/naumi/memory?view=list&scope=user&status=active');
    const sumApi=await call('/naumi/memory?view=summary');
    console.log('DIAG_SCENARIO_1',JSON.stringify({alphaSessionId,recApi,userCount:userApi.items.length,sumApi,errors,consoleErrors},null,2));
    throw err;
  }
  check('explicit_command_shows_composer_receipt',(await receipt.innerText()).includes('所有汇报必须先给结论'));
  await page.screenshot({path:path.join(out,'01-composer-receipt-explicit.png')});

  await receipt.getByRole('button',{name:'撤销'}).first().click();
  await page.waitForFunction(()=>!document.querySelector('[data-receipt-item]'));
  const afterUndo=await call('/naumi/memory?view=list&scope=user&status=active');
  check('composer_receipt_undo_deletes_memory',afterUndo.items.length===0);

  // Scenario 2: Natural conversation -> auto post-turn extraction -> 2 receipts (workspace + user) -> click [查看] jumps to Settings -> 记忆!
  await editor.click();
  await editor.fill('我们团队每周五下午固定发版，另外我平时偏好用简短要点沟通。');
  await editor.press('Enter');
  await page.getByText('每周五下午发版的节奏').first().waitFor({timeout:20000});

  await page.waitForFunction(()=>document.querySelectorAll('[data-receipt-item]').length>=2,{timeout:20000});
  await page.waitForTimeout(180);
  const autoText=await receipt.innerText();
  check('auto_extract_populates_workspace_and_user_receipts',extractCalls>=1&&autoText.includes('团队每周五下午固定发版')&&autoText.includes('偏好用简短要点沟通'));
  await page.screenshot({path:path.join(out,'02-composer-receipt-auto.png')});

  // Click [查看] on the user memory receipt -> opens Settings modal directly to 记忆!
  await receipt.getByRole('button',{name:'查看'}).last().click();
  const memPanel=page.locator('[data-naumi-memory-settings]');
  await memPanel.waitFor({timeout:15000});
  check('receipt_view_button_opens_memory_settings',await memPanel.isVisible());
  await page.waitForFunction(()=>document.querySelector('[data-naumi-memory-settings]')?.innerText.includes('偏好用简短要点沟通'),{timeout:10000});
  await page.screenshot({path:path.join(out,'03-settings-memory-user.png')});

  // Scenario 3: Add memory (first test secret-guard error!), edit, pin, move across layers, Bot inheritGlobal!
  await memPanel.getByRole('button',{name:'添加记忆'}).click();
  const textarea=memPanel.locator('textarea[aria-label="记忆内容"]');
  await textarea.fill('密钥是 sk-1234567890abcdefghijklmnop');
  await memPanel.getByRole('button',{name:'保存'}).click();
  await memPanel.locator('[role="alert"]').waitFor({timeout:8000});
  check('settings_blocks_secret_with_clear_error',(await memPanel.locator('[role="alert"]').innerText()).includes('安全保护'));

  await textarea.fill('常用技术栈为 Node.js 与 TypeScript');
  await memPanel.getByRole('checkbox').check();
  await memPanel.getByRole('button',{name:'保存'}).click();
  await page.waitForFunction(()=>document.querySelector('[data-naumi-memory-settings]')?.innerText.includes('常用技术栈为 Node.js 与 TypeScript'),{timeout:10000});
  check('settings_add_pinned_user_memory',true);

  // Switch to 工作区记忆 tab -> verify auto-extracted workspace memory & move it to 我的记忆
  await memPanel.getByRole('tab',{name:/工作区记忆/}).click();
  await page.waitForFunction(()=>document.querySelector('[data-naumi-memory-settings]')?.innerText.includes('团队每周五下午固定发版'),{timeout:10000});
  await page.screenshot({path:path.join(out,'04-settings-memory-workspace.png')});

  await memPanel.getByRole('button',{name:'移动'}).first().click();
  await memPanel.getByRole('button',{name:'确认移动'}).click();
  await page.waitForFunction(()=>!document.querySelector('[data-naumi-memory-settings]')?.innerText.includes('团队每周五下午固定发版'),{timeout:10000});
  check('settings_move_workspace_to_user_succeeds',true);

  // Add a fresh workspace-alpha exclusive memory so we can prove cross-workspace isolation later!
  await memPanel.getByRole('button',{name:'添加记忆'}).click();
  await memPanel.locator('textarea[aria-label="记忆内容"]').fill('ALPHA_ONLY_RULE：仅 Alpha 项目使用自定义构建脚本');
  await memPanel.getByRole('button',{name:'保存'}).click();
  await page.waitForFunction(()=>document.querySelector('[data-naumi-memory-settings]')?.innerText.includes('ALPHA_ONLY_RULE'),{timeout:10000});

  // Switch to Bot 记忆 tab -> add Bot-only memory + verify inheritGlobal toggle!
  await memPanel.getByRole('tab',{name:/Bot 记忆/}).click();
  await memPanel.getByRole('button',{name:'添加记忆'}).click();
  await memPanel.locator('textarea[aria-label="记忆内容"]').fill('BOT_ONLY_RULE：代码审查优先指出安全风险');
  await memPanel.getByRole('button',{name:'保存'}).click();
  await page.waitForFunction(()=>document.querySelector('[data-naumi-memory-settings]')?.innerText.includes('BOT_ONLY_RULE'),{timeout:10000});
  const inheritSwitch=memPanel.getByRole('switch',{name:/继承我的全局记忆/});
  check('bot_inherit_global_default_true',await inheritSwitch.getAttribute('aria-checked')==='true');
  await page.screenshot({path:path.join(out,'05-settings-memory-bot.png')});

  // Scenario 4: Switch extractMode to 待我确认 -> close settings -> verify amber candidate receipt + inline [记住]!
  await memPanel.getByRole('radio',{name:'待我确认'}).click();
  await page.waitForFunction(()=>document.querySelector('[data-naumi-memory-settings] [role="radio"][aria-checked="true"]')?.textContent==='待我确认',{timeout:8000});
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);

  await editor.click();
  await editor.fill('本项目接口统一返回 JSON 格式并带 requestId');
  await editor.press('Enter');
  await page.getByText('统一采用 JSON 格式').first().waitFor({timeout:20000});
  await page.waitForFunction(()=>document.querySelector('[data-receipt-status="candidate"]')!==null,{timeout:20000});
  await page.waitForTimeout(180);
  check('candidate_mode_shows_confirmable_receipt',(await receipt.innerText()).includes('接口统一返回 JSON'));
  await page.screenshot({path:path.join(out,'06-composer-receipt-candidate.png')});

  await receipt.getByRole('button',{name:'记住',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-receipt-status="active"]')!==null,{timeout:10000});
  check('candidate_receipt_inline_confirm_activates',true);

  // Scenario 5: Verify REAL prompt-context isolation across Workspace Alpha, Workspace Beta, and Bot (inherit ON vs OFF)!
  // 5a. Ordinary thread in workspace-alpha (just sent turn above) MUST see ALPHA_ONLY_RULE + userMemories, NEVER BOT_ONLY_RULE
  const alphaCall=observedChatSystems.at(-1);
  check('prompt_isolation_alpha_sees_alpha_and_user_not_bot',
    alphaCall.systemText.includes('ALPHA_ONLY_RULE')
    &&alphaCall.systemText.includes('常用技术栈为 Node.js 与 TypeScript')
    &&!alphaCall.systemText.includes('BOT_ONLY_RULE')
  );

  // 5b. Create a real session in workspace-beta and send a message -> sees userMemories, NEVER ALPHA_ONLY_RULE or BOT_ONLY_RULE!
  const {sessionId:betaSessionId}=await rpc('session/create',{request:{workspaceId:wsBeta.workspaceId}});
  const betaState=await rpc('session/state',{request:{sessionId:betaSessionId}});
  await rpc('session/prompt',{request:{sessionId:betaSessionId,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'确认你看到的记忆（Beta 工作区）'}]}});
  await rpc('session/wait',{request:{sessionId:betaSessionId,afterSeq:betaState.cursor,timeoutMs:25000,maxMessages:1}});
  const betaCall=observedChatSystems.findLast(c=>c.userText.includes('Beta 工作区'));
  check('prompt_isolation_beta_sees_user_not_alpha_or_bot',
    Boolean(betaCall)
    &&betaCall.systemText.includes('常用技术栈为 Node.js 与 TypeScript')
    &&!betaCall.systemText.includes('ALPHA_ONLY_RULE')
    &&!betaCall.systemText.includes('BOT_ONLY_RULE')
  );

  // 5c. Bot session with inheritGlobal=true -> sees BOT_ONLY_RULE AND userMemories, NEVER ALPHA_ONLY_RULE!
  const botHomeSessionId=primary.homeSessionId??primary.sessionIds?.[0];
  assert.ok(botHomeSessionId,'Bot homeSessionId missing');
  const botStateOn=await rpc('session/state',{request:{sessionId:botHomeSessionId}});
  await rpc('session/prompt',{request:{sessionId:botHomeSessionId,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'确认你看到的记忆（Bot 开启全局继承）'}]}});
  await rpc('session/wait',{request:{sessionId:botHomeSessionId,afterSeq:botStateOn.cursor,timeoutMs:25000,maxMessages:1}});
  const botCallOn=observedChatSystems.findLast(c=>c.userText.includes('Bot 开启全局继承'));
  check('prompt_isolation_bot_inherit_on_sees_bot_and_user_not_alpha',
    Boolean(botCallOn)
    &&botCallOn.systemText.includes('BOT_ONLY_RULE')
    &&botCallOn.systemText.includes('常用技术栈为 Node.js 与 TypeScript')
    &&!botCallOn.systemText.includes('ALPHA_ONLY_RULE')
  );

  // 5d. Toggle Bot inheritGlobal=false via Settings UI -> Bot sees BOT_ONLY_RULE, NO LONGER sees userMemories!
  await page.locator('[data-slot="settings.trigger"]').first().click();
  const dlg=page.locator('[data-shortcut-modal="settings"]');
  await dlg.waitFor({timeout:10000});
  await dlg.locator('nav button').filter({hasText:'记忆'}).click();
  await memPanel.waitFor({timeout:10000});
  await memPanel.getByRole('tab',{name:/Bot 记忆/}).click();
  await inheritSwitch.click();
  await page.waitForFunction(()=>document.querySelector('[data-naumi-memory-settings] [aria-label*="继承我的全局记忆"]')?.getAttribute('aria-checked')==='false',{timeout:8000});
  check('bot_inherit_global_toggled_off_in_ui',true);

  const botStateOff=await rpc('session/state',{request:{sessionId:botHomeSessionId}});
  await rpc('session/prompt',{request:{sessionId:botHomeSessionId,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'确认你看到的记忆（Bot 关闭全局继承）'}]}});
  await rpc('session/wait',{request:{sessionId:botHomeSessionId,afterSeq:botStateOff.cursor,timeoutMs:25000,maxMessages:1}});
  const botCallOff=observedChatSystems.findLast(c=>c.userText.includes('Bot 关闭全局继承'));
  check('prompt_isolation_bot_inherit_off_hides_user_keeps_bot',
    Boolean(botCallOff)
    &&botCallOff.systemText.includes('BOT_ONLY_RULE')
    &&!botCallOff.systemText.includes('常用技术栈为 Node.js 与 TypeScript')
    &&!botCallOff.systemText.includes('ALPHA_ONLY_RULE')
  );

  // Scenario 6: Narrow 360px viewport check (zero horizontal overflow)
  await page.setViewportSize({width:360,height:860});
  await page.waitForTimeout(150);
  const narrowFits=await page.evaluate(()=>{
    const p=document.querySelector('[data-naumi-memory-settings]');
    if(!p)return false;
    return p.scrollWidth<=p.clientWidth+2&&document.documentElement.scrollWidth<=window.innerWidth+2;
  });
  check('responsive_360px_no_horizontal_overflow',narrowFits);
  await page.screenshot({path:path.join(out,'07-narrow-360-memory-settings.png')});

  check('zero_page_errors',errors.length===0);
  fs.writeFileSync(path.join(out,'UI_VERIFICATION.json'),JSON.stringify({
    status:'PASS',
    checks,
    chatCalls,
    extractCalls,
    pageErrors:errors,
    consoleErrors,
    screenshots:[
      '01-composer-receipt-explicit.png',
      '02-composer-receipt-auto.png',
      '03-settings-memory-user.png',
      '04-settings-memory-workspace.png',
      '05-settings-memory-bot.png',
      '06-composer-receipt-candidate.png',
      '07-narrow-360-memory-settings.png',
    ],
  },null,2)+'\n');
  console.log('MEMORY_UI_COMPLETE checks='+checks.length+' chatCalls='+chatCalls+' extractCalls='+extractCalls+' errors='+errors.length);
}finally{
  await browser?.close();
  child.kill();
  await new Promise(r=>child.exitCode!==null?r():child.once('close',r));
  upstream.closeAllConnections?.();
  await new Promise(r=>upstream.close(r));
  fs.writeFileSync(path.join(out,'fixture.log'),output.replace(/\?token=[A-Za-z0-9_~.%-]+/g,'?token=REDACTED'));
  fs.rmSync(temporary,{recursive:true,force:true});
}

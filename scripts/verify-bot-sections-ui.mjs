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
const out=path.join(root,'evidence/bot-sidebar-sections');
fs.mkdirSync(out,{recursive:true});

const temporary=path.join(root,'runtime','bot-sections-fixture-'+randomUUID());
const home=path.join(temporary,'home');
const profile=path.join(home,'profiles/web');
const botDir=path.join(temporary,'bot-workspace');
fs.mkdirSync(path.join(profile,'node_modules/@naumi'),{recursive:true});
fs.mkdirSync(botDir,{recursive:true});

for(const[name,folder]of [['dsh-enterprise','naumi-enterprise'],['dsh-ui-layout','naumi-ui-layout'],['dsh-sidebar-browser','naumi-sidebar-browser']]){
  fs.symlinkSync(path.join(root,'plugins',folder),path.join(profile,'node_modules/@naumi',name),'junction');
}
fs.symlinkSync(path.join(root,'node_modules/@deepseek-ai'),path.join(profile,'node_modules/@deepseek-ai'),'junction');
fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({
  name:'naumi-bot-sections-fixture',
  private:true,
  dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@deepseek-ai/dsh-experimental-agent-team-profile','@naumi/dsh-enterprise']}},
}));

fs.writeFileSync(path.join(home,'cordis.patch.yml'),stringify([
  {id:'ui-theme',config:{preference:'light'}},
  {id:'session-log-deepseek',disabled:true},
]));
fs.writeFileSync(path.join(profile,'cordis.patch.yml'),stringify([
  {id:'ui-settings-general',config:{welcomeNoticeVersion:'2026-09-28.1'}},
]));

const sock=http.createServer();
await new Promise(r=>sock.listen(0,'127.0.0.1',r));
const port=sock.address().port;
await new Promise(r=>sock.close(r));
const base='http://127.0.0.1:'+port;

let output='',browser;
const child=spawn(process.execPath,[path.join(root,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--host','127.0.0.1','--port',String(port),'--no-open'],{
  cwd:root,
  env:{...process.env,DSH_HOME:home,DSH_TELEMETRY_MODE:'DISABLED'},
  windowsHide:true,
});
child.stdout.on('data',b=>output+=b);
child.stderr.on('data',b=>output+=b);

const checks=[];
function check(name,value){
  assert(value,name);
  checks.push(name);
  console.log('BOT_SECTIONS_UI_PASS '+name);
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

  // Seed realistic 2-department Bot roster matching user's scenario
  const wsBot=(await rpc('workspace/create',{request:{path:botDir}})).workspace;
  const primary=await call('/naumi/bots',{action:'create-primary',requestId:randomUUID(),expectedRevision:0,name:'主管',workspaceId:wsBot.workspaceId},{'x-naumi-bots':'1'});
  const createdBots={};
  for(const [name,purpose] of [
    ['京东自营组长','统筹京东自营各品牌店铺日常运营'],
    ['DR.SUNMOM 京东自营','DR.SUNMOM 京东自营店铺运营'],
    ['Dr.Carey 宠物健康京东','Dr.Carey 宠物健康京东店铺运营'],
    ['天猫运营组长','统筹天猫旗舰店日常活动与转化'],
    ['天猫旗舰店客服','天猫店铺售后与咨询处理'],
  ]){
    const cat=await call('/naumi/bots');
    const res=await call('/naumi/bots',{action:'create',requestId:randomUUID(),expectedRevision:cat.revision,fields:{name,kind:'agent',purpose}},{'x-naumi-bots':'1'});
    createdBots[name]=res.bot??res;
  }
  const room=await call('/naumi/bot-groups',{
    action:'create',
    id:randomUUID(),
    name:'运营、主管',
    botIds:[primary.id,createdBots['京东自营组长'].id],
    defaultBotId:primary.id,
  },{'x-naumi-bot-groups':'1'});

  const initSections=await call('/naumi/bot-sections');
  check('host_bot_sections_default_empty',initSections.version===1&&initSections.sections.length===0);

  browser=await chromium.launch({headless:true,channel:'chrome'});
  const context=await browser.newContext({viewport:{width:1360,height:900},colorScheme:'light'});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.log('PAGEERROR:',e.message);});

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
    if(!sessionStorage.getItem('bs-setup')){
      localStorage.setItem('naumi.navigationMode.v1','bot');
      sessionStorage.setItem('bs-setup','1');
    }
  });

  await page.goto(launch);
  await page.locator('.naumi-bot-navigation').waitFor({timeout:25000});
  await page.locator('[data-bot-id="'+createdBots['京东自营组长'].id+'"]').waitFor({timeout:20000});

  // 1. Baseline: zero sections shows flat list with zero extra headers
  check('zero_sections_renders_flat_list',await page.locator('[data-section-block]').count()===0);

  // 2. Create two departments via + -> 新建分组
  const addBtn=page.getByRole('button',{name:'新建对话'});
  await addBtn.click();
  await page.getByRole('menuitem',{name:'新建分组'}).click();
  const createInput=page.locator('[data-section-create-form] input');
  await createInput.waitFor({timeout:5000});
  await createInput.fill('京东自营');
  await createInput.press('Enter');
  await page.locator('[data-section-block]').first().waitFor({timeout:8000});
  check('create_first_department_section',await page.locator('.naumi-section-name',{hasText:'京东自营'}).isVisible());

  // Duplicate name guard shows clear error
  await addBtn.click();
  await page.getByRole('menuitem',{name:'新建分组'}).click();
  await createInput.fill('京东自营');
  await createInput.press('Enter');
  await page.locator('.naumi-bot-error[role="alert"]').waitFor({timeout:5000});
  check('duplicate_section_name_rejected',(await page.locator('.naumi-bot-error[role="alert"]').innerText()).includes('同名分组'));
  await createInput.fill('天猫业务');
  await createInput.press('Enter');
  await page.locator('.naumi-section-name',{hasText:'天猫业务'}).waitFor({timeout:8000});
  check('create_second_department_section',await page.locator('[data-section-block]').count()===2);

  // 3a. Assign single Bot via ⋯ -> 移动到分组 -> 京东自营
  const jdLeadRow=page.locator('[data-bot-id="'+createdBots['京东自营组长'].id+'"]');
  await jdLeadRow.hover();
  await jdLeadRow.getByRole('button',{name:'京东自营组长的设置'}).click();
  await page.getByRole('menuitem',{name:/移动到分组/}).click();
  await page.getByRole('menuitem',{name:'京东自营'}).click();
  const jdSection=page.locator('[data-section-block]').filter({hasText:'京东自营'});
  await jdSection.locator('[data-bot-id="'+createdBots['京东自营组长'].id+'"]').waitFor({timeout:8000});
  check('assign_single_bot_via_menu',true);

  // 3b. Multi-select Ctrl+Click two JD store Bots -> batch 分组 -> 京东自营
  const sunmomBtn=page.locator('[data-bot-id="'+createdBots['DR.SUNMOM 京东自营'].id+'"] .naumi-bot-open');
  const careyBtn=page.locator('[data-bot-id="'+createdBots['Dr.Carey 宠物健康京东'].id+'"] .naumi-bot-open');
  await sunmomBtn.click({modifiers:['Control']});
  await careyBtn.click({modifiers:['Control']});
  await page.locator('.naumi-drag-selection').waitFor({timeout:5000});
  await page.locator('.naumi-drag-selection').getByRole('button',{name:'分组',exact:true}).click();
  await page.getByRole('menuitem',{name:'京东自营'}).click();
  await jdSection.locator('[data-bot-id="'+createdBots['DR.SUNMOM 京东自营'].id+'"]').waitFor({timeout:8000});
  await jdSection.locator('[data-bot-id="'+createdBots['Dr.Carey 宠物健康京东'].id+'"]').waitFor({timeout:8000});
  check('batch_assign_multi_selected_bots',true);

  // 3c. Assign Group Chat 运营、主管 into 京东自营 via its ⋯ menu
  const roomRow=page.locator('[data-group-id="'+room.id+'"]');
  await roomRow.hover();
  await roomRow.getByRole('button',{name:'运营、主管分组设置'}).click();
  await page.getByRole('menuitem',{name:'京东自营'}).click();
  await jdSection.locator('[data-group-id="'+room.id+'"]').waitFor({timeout:8000});
  check('assign_group_chat_to_section',true);

  // 3d. Drag 天猫运营组长 onto 天猫业务 section header, and assign 天猫旗舰店客服 via menu!
  const tmSection=page.locator('[data-section-block]').filter({hasText:'天猫业务'});
  const tmLeadRow=page.locator('[data-bot-id="'+createdBots['天猫运营组长'].id+'"]');
  const tmHead=tmSection.locator('.naumi-section-head');
  await tmLeadRow.dragTo(tmHead);
  await tmSection.locator('[data-bot-id="'+createdBots['天猫运营组长'].id+'"]').waitFor({timeout:8000});
  check('drag_bot_onto_section_header_assigns',true);

  const tmCsRow=page.locator('[data-bot-id="'+createdBots['天猫旗舰店客服'].id+'"]');
  await tmCsRow.hover();
  await tmCsRow.getByRole('button',{name:'天猫旗舰店客服的设置'}).click();
  await page.getByRole('menuitem',{name:/移动到分组/}).click();
  await page.getByRole('menuitem',{name:'天猫业务'}).click();
  await tmSection.locator('[data-bot-id="'+createdBots['天猫旗舰店客服'].id+'"]').waitFor({timeout:8000});

  // Verify primary Bot (主管) stays pinned at top above sections
  check('primary_bot_anchored_above_sections',await page.locator('.naumi-section-pinned [data-bot-id="'+primary.id+'"]').count()===1);
  await page.waitForTimeout(200);
  await page.screenshot({path:path.join(out,'01-bot-sections-expanded.png')});

  // 4. Collapse 京东自营 -> members hidden -> reload -> collapsed state persists!
  await jdSection.locator('.naumi-section-toggle').click();
  await page.waitForFunction(()=>document.querySelector('[data-section-block] .naumi-section-toggle')?.getAttribute('aria-expanded')==='false',{timeout:6000});
  check('collapse_section_hides_members',await jdSection.locator('[data-bot-id]').count()===0);
  await page.waitForTimeout(150);
  await page.screenshot({path:path.join(out,'02-bot-sections-collapsed.png')});

  await page.reload();
  await page.locator('[data-section-block]').first().waitFor({timeout:20000});
  const jdAfterReload=page.locator('[data-section-block]').filter({hasText:'京东自营'});
  check('sections_and_collapsed_state_persist_after_reload',
    await jdAfterReload.locator('.naumi-section-toggle').getAttribute('aria-expanded')==='false'
    &&await page.locator('[data-section-block]').filter({hasText:'天猫业务'}).locator('[data-bot-id]').count()===2
  );

  // 5. Search auto-expands collapsed 京东自营 and restores collapsed when cleared
  const searchInput=page.getByRole('textbox',{name:'搜索对话'});
  await searchInput.fill('Dr.Carey');
  await jdAfterReload.locator('[data-bot-id="'+createdBots['Dr.Carey 宠物健康京东'].id+'"]').waitFor({timeout:6000});
  await page.waitForTimeout(200);
  check('search_auto_expands_collapsed_section',
    await jdAfterReload.locator('.naumi-section-toggle').getAttribute('aria-expanded')==='true'
    &&await page.locator('[data-section-block]').count()===1
    &&(await jdAfterReload.locator('.naumi-section-count').innerText()).trim()==='1/4'
  );
  await page.screenshot({path:path.join(out,'03-bot-sections-search.png')});
  await searchInput.fill('');
  await page.waitForFunction(()=>document.querySelectorAll('[data-section-block]').length===2,{timeout:6000});
  check('clearing_search_restores_collapsed_state',await jdAfterReload.locator('.naumi-section-toggle').getAttribute('aria-expanded')==='false');

  // 6. Rename 天猫业务 -> 天猫旗舰部, move it UP, then dissolve it and verify Bots are preserved!
  const tmReload=page.locator('[data-section-block]').filter({hasText:'天猫业务'});
  await tmReload.locator('.naumi-section-head').hover();
  await tmReload.getByRole('button',{name:'天猫业务分组操作'}).click();
  await page.getByRole('menuitem',{name:'重命名'}).click();
  const renameInput=page.locator('.naumi-section-rename input');
  await renameInput.waitFor({timeout:5000});
  await renameInput.fill('天猫旗舰部');
  await renameInput.press('Enter');
  await page.locator('.naumi-section-name',{hasText:'天猫旗舰部'}).waitFor({timeout:6000});
  check('inline_rename_section_works',true);

  const tmRenamed=page.locator('[data-section-block]').filter({hasText:'天猫旗舰部'});
  await tmRenamed.locator('.naumi-section-head').hover();
  await tmRenamed.getByRole('button',{name:'天猫旗舰部分组操作'}).click();
  await page.getByRole('menuitem',{name:'上移分组'}).click();
  await page.waitForFunction(()=>document.querySelector('[data-section-block] .naumi-section-name')?.textContent==='天猫旗舰部',{timeout:6000});
  check('reorder_section_moves_up',true);

  await tmRenamed.locator('.naumi-section-head').hover();
  await tmRenamed.getByRole('button',{name:'天猫旗舰部分组操作'}).click();
  await page.getByRole('menuitem',{name:'解散分组'}).click();
  await page.getByRole('menuitem',{name:'确认解散'}).click();
  await page.waitForFunction(()=>document.querySelectorAll('[data-section-block]').length===1,{timeout:6000});
  const ungrouped=page.locator('[data-section-ungrouped]');
  check('dissolve_section_preserves_all_bots_in_ungrouped',
    await ungrouped.locator('[data-bot-id="'+createdBots['天猫运营组长'].id+'"]').count()===1
    &&await ungrouped.locator('[data-bot-id="'+createdBots['天猫旗舰店客服'].id+'"]').count()===1
  );
  await page.waitForTimeout(200);
  await page.screenshot({path:path.join(out,'04-bot-sections-after-dissolve.png')});

  check('zero_page_errors',errors.length===0);
  fs.writeFileSync(path.join(out,'UI_VERIFICATION.json'),JSON.stringify({
    status:'PASS',
    checks,
    pageErrors:errors,
    screenshots:[
      '01-bot-sections-expanded.png',
      '02-bot-sections-collapsed.png',
      '03-bot-sections-search.png',
      '04-bot-sections-after-dissolve.png',
    ],
  },null,2)+'\n');
  console.log('BOT_SECTIONS_UI_COMPLETE checks='+checks.length+' errors='+errors.length);
}finally{
  await browser?.close();
  child.kill();
  await new Promise(r=>child.exitCode!==null?r():child.once('close',r));
  fs.writeFileSync(path.join(out,'fixture.log'),output.replace(/\?token=[A-Za-z0-9_~.%-]+/g,'?token=REDACTED'));
  fs.rmSync(temporary,{recursive:true,force:true});
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  SIDE_CHAT_ID,
  SIDE_CHAT_KIND,
  SIDE_CHAT_STORAGE_KEY,
  sideChatAddress,
  parseSideChatAddress,
  canOpenInSideChat,
  resolveSideChatLabel,
  activeSideChatTab,
  openSideChatSessionIds,
  buildSideChatPickerItems,
  createSideChatStore,
  openSessionInSideChat,
  swapSideChatWithMain,
  promoteSideChatToMain,
} from '../plugins/naumi-enterprise/assets/side-chat-model.js';
import {auditPackage} from '../scripts/audit-enterprise-package.mjs';

test('sideChatAddress round-trips session ids and rejects malformed or foreign resources',()=>{
  const addr=sideChatAddress('sess/alpha?1#x');
  assert.equal(addr,'dsh-resource://sidechat/session/sess%2Falpha%3F1%23x');
  assert.equal(parseSideChatAddress(addr),'sess/alpha?1#x');

  assert.throws(()=>sideChatAddress('   '),/SIDE_CHAT_INVALID_SESSION/);
  assert.equal(parseSideChatAddress(''),undefined);
  assert.equal(parseSideChatAddress('https://example.com/session/abc'),undefined);
  assert.equal(parseSideChatAddress('dsh-resource://subagentchat/session/abc'),undefined);
  assert.equal(parseSideChatAddress('dsh-resource://sidechat/other/abc'),undefined);
  assert.equal(parseSideChatAddress('dsh-resource://sidechat/session/'),undefined);
});

test('canOpenInSideChat blocks opening the exact left main session on the right',()=>{
  assert.deepEqual(canOpenInSideChat({targetSessionId:'',hostSessionId:'s1'}),{allowed:false,reason:'INVALID_SESSION'});
  assert.deepEqual(canOpenInSideChat({targetSessionId:'s1',hostSessionId:'s1'}),{allowed:false,reason:'SAME_AS_MAIN'});
  assert.deepEqual(canOpenInSideChat({targetSessionId:'s2',hostSessionId:'s1'}),{allowed:true,reason:null});
});

test('resolveSideChatLabel & buildSideChatPickerItems separate Bots and threads, filter search, and hide main/internal rows',()=>{
  const bots=[
    {id:'b1',name:'主管',status:'active',homeSessionId:'s-bot-1'},
    {id:'b2',name:'京东自营组长',status:'active',homeSessionId:'s-bot-2'},
    {id:'b3',name:'已离职专员',status:'archived',homeSessionId:'s-bot-3'},
  ];
  const sessionsById={
    's-main':{id:'s-main',title:'主对话',updatedAt:500},
    's-bot-1':{id:'s-bot-1',title:'默认标题',updatedAt:400},
    's-bot-2':{id:'s-bot-2',title:'促销复盘',updatedAt:350},
    's-thread-1':{id:'s-thread-1',title:'竞品分析',updatedAt:300},
    's-thread-2':{id:'s-thread-2',title:'',blank:true,updatedAt:200},
    's-hidden':{id:'s-hidden',title:'后台任务线程',updatedAt:900},
    's-archived':{id:'s-archived',title:'已归档会话',archived:true,updatedAt:950},
  };

  assert.equal(resolveSideChatLabel({sessionId:'s-bot-1',sessionsById,bots}),'主管');
  assert.equal(resolveSideChatLabel({sessionId:'s-thread-1',sessionsById,bots}),'竞品分析');
  assert.equal(resolveSideChatLabel({sessionId:'s-thread-2',sessionsById,bots}),'新对话');
  assert.equal(resolveSideChatLabel({sessionId:'unknown',sessionsById,bots}),'未命名对话');

  const picked=buildSideChatPickerItems({
    sessionsById,
    bots,
    hiddenSessionIds:new Set(['s-hidden']),
    hostSessionId:'s-main',
    currentSideId:'s-bot-2',
  });
  assert.deepEqual(picked.bots.map(b=>b.sessionId),['s-bot-1','s-bot-2']);
  assert.equal(picked.bots[1].active,true);
  assert.deepEqual(picked.threads.map(t=>t.sessionId),['s-thread-1','s-thread-2']);

  // Host session excluded even if it is a Bot
  const hostIsBot=buildSideChatPickerItems({sessionsById,bots,hostSessionId:'s-bot-1'});
  assert.deepEqual(hostIsBot.bots.map(b=>b.sessionId),['s-bot-2']);

  // Search query matches both bot name and thread title
  const searched=buildSideChatPickerItems({sessionsById,bots,hostSessionId:'s-main',query:'竞品'});
  assert.equal(searched.bots.length,0);
  assert.deepEqual(searched.threads.map(t=>t.sessionId),['s-thread-1']);
});

test('activeSideChatTab & openSideChatSessionIds inspect only matching host surface sidechat tabs',()=>{
  const tabs=[
    {sessionId:'s1',tabId:'t1',kind:'browser',contentId:'dsh-page://browser/1'},
    {sessionId:'s1',tabId:'t2',kind:SIDE_CHAT_KIND,contentId:sideChatAddress('s2')},
    {sessionId:'s3',tabId:'t3',kind:SIDE_CHAT_KIND,contentId:sideChatAddress('s4')},
  ];
  assert.equal(activeSideChatTab(tabs,'s1')?.targetSessionId,'s2');
  assert.equal(activeSideChatTab(tabs,'s1')?.tabId,'t2');
  assert.deepEqual([...openSideChatSessionIds(tabs,'s1')],['s2']);
  assert.equal(activeSideChatTab(tabs,'s999'),null);
});

test('createSideChatStore persists pin/fork state, honors suppressUnpinOnce, and expires notices',()=>{
  const map=new Map();
  const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
  let scheduled=null;
  const store=createSideChatStore({
    storage,
    schedule:fn=>{scheduled=fn;return 1;},
    cancel:()=>{scheduled=null;},
  });

  store.setPinned('s-bot-1');
  store.markFork('s-fork-1',{parentSessionId:'s-main'});
  assert.equal(store.getSnapshot().pinnedSessionId,'s-bot-1');
  assert.equal(store.isFork('s-fork-1'),true);
  assert.ok(map.get(SIDE_CHAT_STORAGE_KEY)?.includes('s-bot-1'));

  // Reopen reads persisted state cleanly
  const reopened=createSideChatStore({storage});
  assert.equal(reopened.getSnapshot().pinnedSessionId,'s-bot-1');
  assert.equal(reopened.isFork('s-fork-1'),true);

  // Suppressed unpin protects swap/replace transitions
  store.suppressUnpinOnce('s-bot-1');
  assert.equal(store.clearPinnedIf('s-bot-1'),false);
  assert.equal(store.getSnapshot().pinnedSessionId,'s-bot-1');

  // Pending swap handoff is consumed once for exact host
  store.queueOpenForHost('s2','s1',{float:true});
  assert.equal(store.consumeOpenForHost('s3'),null);
  assert.deepEqual(store.consumeOpenForHost('s2'),{hostSessionId:'s2',targetSessionId:'s1',float:true});
  assert.equal(store.consumeOpenForHost('s2'),null);

  // Transient notice auto-clears
  store.setNotice('已钉住');
  assert.equal(store.getSnapshot().notice?.text,'已钉住');
  scheduled();
  assert.equal(store.getSnapshot().notice,null);
  store.dispose();
  reopened.dispose();
});

test('openSessionInSideChat, swapSideChatWithMain & promoteSideChatToMain route cleanly without overwriting parent',()=>{
  const opens=[];
  const mainOpens=[];
  let mounted='s-parent';
  const store=createSideChatStore({storage:null,schedule:()=>1,cancel:()=>{}});
  const ctx={
    sidebarRight:{
      mounted:{getSnapshot:()=>mounted},
      openResource:(address,opts)=>{opens.push({address,opts});},
    },
    uiWorkspace:{
      openSession:id=>{mainOpens.push(id);mounted=id;},
    },
    layout:{beginNavigation:()=>{}},
  };

  // Normal side-by-side open: leaves parent untouched, opens canonical resource in sidebar
  const r1=openSessionInSideChat(ctx,'s-child',{store});
  assert.equal(r1.ok,true);
  assert.equal(r1.mode,'sidebar');
  assert.equal(mainOpens.length,0);
  assert.deepEqual(opens[0],{
    address:sideChatAddress('s-child'),
    opts:{kind:SIDE_CHAT_KIND,destination:'sidebar'},
  });

  // replaceTab omits destination so sidebarRight honors replaceTab in place
  const r2=openSessionInSideChat(ctx,'s-other',{replaceTab:'tab-9',store});
  assert.equal(r2.ok,true);
  assert.deepEqual(opens[1],{
    address:sideChatAddress('s-other'),
    opts:{kind:SIDE_CHAT_KIND,replaceTab:'tab-9'},
  });

  // Same as main is refused with a friendly notice instead of mounting duplicate editor
  const rSame=openSessionInSideChat(ctx,'s-parent',{store});
  assert.equal(rSame.ok,false);
  assert.equal(rSame.reason,'SAME_AS_MAIN');
  assert.match(store.getSnapshot().notice?.text??'',/左侧主区/);

  // Swap closes side tab, queues parent into new host's right sidebar, transfers pin, and opens child in main
  store.setPinned('s-child');
  let closed=0;
  const swapped=swapSideChatWithMain(ctx,{
    hostSessionId:'s-parent',
    targetSessionId:'s-child',
    tabActions:{close:()=>{closed++;}},
    store,
  });
  assert.equal(swapped.ok,true);
  assert.equal(closed,1);
  assert.equal(mainOpens.at(-1),'s-child');
  assert.equal(store.getSnapshot().pinnedSessionId,'s-parent');
  assert.deepEqual(store.consumeOpenForHost('s-child'),{hostSessionId:'s-child',targetSessionId:'s-parent',float:false});

  // Promote clears pin, closes side tab, and navigates main
  const promoted=promoteSideChatToMain(ctx,{
    targetSessionId:'s-parent',
    tabActions:{close:()=>{closed++;}},
    store,
  });
  assert.equal(promoted.ok,true);
  assert.equal(closed,2);
  assert.equal(store.getSnapshot().pinnedSessionId,null);
  assert.equal(mainOpens.at(-1),'s-parent');

  // When no host conversation is mounted (e.g. Workbench), falls back safely to opening in main
  mounted=undefined;
  const fallback=openSessionInSideChat(ctx,'s-solo',{store});
  assert.equal(fallback.ok,true);
  assert.equal(fallback.mode,'main_fallback');
  assert.equal(mainOpens.at(-1),'s-solo');
  store.dispose();
});

test('Side Chat reuses native conversation/sidebar slots, serves all assets, and passes enterprise package audit',()=>{
  const host=fs.readFileSync('plugins/naumi-enterprise/host.js','utf8');
  const client=fs.readFileSync('plugins/naumi-enterprise/client.js','utf8');
  const sideChat=fs.readFileSync('plugins/naumi-enterprise/assets/side-chat.js','utf8');
  const botSidebar=fs.readFileSync('plugins/naumi-enterprise/assets/bot-sidebar.js','utf8');
  const botTask=fs.readFileSync('plugins/naumi-enterprise/assets/bot-task-ui.js','utf8');
  const botOverview=fs.readFileSync('plugins/naumi-enterprise/assets/bot-overview.js','utf8');
  const botGroups=fs.readFileSync('plugins/naumi-enterprise/assets/bot-groups.js','utf8');

  for(const asset of ['side-chat-model.js','side-chat.js','side-chat.css']){
    assert.ok(host.includes(`'${asset}'`),`host.js serves ${asset}`);
  }
  assert.ok(host.includes('href="/naumi/assets/side-chat.css"'));
  assert.ok(client.includes('/naumi/assets/side-chat.js'));
  assert.ok(client.includes('installSideChatUI'));

  // Native reuse guarantees: embedded conversation.content + SessionProvider + official sidebar slots, never fake editor
  assert.ok(sideChat.includes("renderFactorySlot('conversation.content'"));
  assert.ok(sideChat.includes("variant:'embedded'"));
  assert.ok(sideChat.includes("name:'sidebar.right.pane.tab'"));
  assert.ok(sideChat.includes("name:'sidebar.right.pane.tab.title'"));
  assert.ok(sideChat.includes("name:'sidebar.workspaces.session.row.action'"));
  assert.ok(sideChat.includes("target:'session'"));
  assert.ok(sideChat.includes("name:'conversation.session.header.actions'"));
  assert.equal(sideChat.includes('contentEditable'),false);
  assert.equal(sideChat.includes("name:'sidebar.workspaces'"),false);
  assert.equal(SIDE_CHAT_ID,'@naumi/dsh-side-chat');

  // All key entry surfaces wired to unified openSessionInSideChat
  for(const [name,src] of [['bot-sidebar.js',botSidebar],['bot-task-ui.js',botTask],['bot-overview.js',botOverview],['bot-groups.js',botGroups]]){
    assert.ok(src.includes('openSessionInSideChat'),`${name} wires openSessionInSideChat`);
  }

  assert.ok(auditPackage(path.resolve('plugins/naumi-enterprise')).files>0);
});

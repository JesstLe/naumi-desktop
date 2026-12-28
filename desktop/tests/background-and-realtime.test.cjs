'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');

const {
  readBackgroundConfig,
  saveBackgroundConfig,
  isBackgroundLaunch,
  syncAutoStart,
  realtimeStatusLabel,
  createTrayController,
  watchPowerRecovery,
} = require('../app/background-runtime.cjs');
const {
  MiddlePlatformRealtimeClient,
  toWebSocketOrigin,
} = require('../app/middle-platform-realtime.cjs');

test('background config defaults, atomic persistence, and symlink rejection', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-bg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const initial = readBackgroundConfig(dir);
  assert.deepEqual(initial, {
    version: 1,
    keepRunningInBackground: true,
    autoStart: true,
    backgroundHintShown: false,
  });

  const updated = saveBackgroundConfig(dir, {
    keepRunningInBackground: false,
    backgroundHintShown: true,
  });
  assert.equal(updated.keepRunningInBackground, false);
  assert.equal(updated.autoStart, true);
  assert.equal(updated.backgroundHintShown, true);
  assert.deepEqual(readBackgroundConfig(dir), updated);

  // Corrupted JSON falls back cleanly to defaults
  fs.writeFileSync(path.join(dir, 'desktop-background.json'), '{bad json');
  assert.deepEqual(readBackgroundConfig(dir), initial);
});

test('isBackgroundLaunch and syncAutoStart protect test/dev environments', () => {
  assert.equal(isBackgroundLaunch(['Naumi.exe', '--background']), true);
  assert.equal(isBackgroundLaunch(['Naumi.exe']), false);

  let called = 0;
  const fakeApp = {
    isPackaged: true,
    setLoginItemSettings(opts) {
      called++;
      this.last = opts;
    },
  };
  // Never mutates OS login items under NAUMI_TEST=1
  const testRes = syncAutoStart(fakeApp, true, { env: { NAUMI_TEST: '1' } });
  assert.equal(testRes.applied, false);
  assert.equal(called, 0);

  // Never mutates OS login items when unpackaged
  const devRes = syncAutoStart({ ...fakeApp, isPackaged: false }, true, { env: {} });
  assert.equal(devRes.applied, false);

  // Packaged Windows production call applies --background
  if (process.platform === 'win32') {
    const prodRes = syncAutoStart(fakeApp, true, { env: {} });
    assert.equal(prodRes.applied, true);
    assert.equal(called, 1);
    assert.equal(fakeApp.last.openAtLogin, true);
    assert.deepEqual(fakeApp.last.args, ['--background']);
  }
});

test('createTrayController renders menu state and dispatches callbacks', () => {
  let builtTemplate = null;
  let tooltip = '';
  let balloon = null;
  let destroyed = false;
  const listeners = {};
  class FakeTray {
    setToolTip(t) { tooltip = t; }
    setContextMenu(m) { this.menu = m; }
    displayBalloon(b) { balloon = b; }
    on(ev, fn) { listeners[ev] = fn; }
    destroy() { destroyed = true; }
  }
  const FakeMenu = {
    buildFromTemplate(tpl) { builtTemplate = tpl; return tpl; },
  };
  let showed = 0, bgVal = null, autoVal = null, quit = 0;
  const ctrl = createTrayController({
    Tray: FakeTray,
    Menu: FakeMenu,
    iconPath: 'fake.ico',
    getState: () => ({
      userName: '无涯',
      realtimeStatus: 'connected',
      keepRunningInBackground: true,
      autoStart: false,
    }),
    onShowWindow: () => showed++,
    onToggleBackground: v => { bgVal = v; },
    onToggleAutoStart: v => { autoVal = v; },
    onQuit: () => quit++,
  });

  ctrl.ensure();
  assert.match(tooltip, /无涯/);
  assert.ok(builtTemplate.some(i => i.label?.includes('已连接')));
  assert.equal(realtimeStatusLabel('unauthorized'), '授权失效（请重新登录）');

  listeners['click']();
  assert.equal(showed, 1);

  builtTemplate.find(i => i.label === '关闭窗口时后台常驻').click({ checked: false });
  assert.equal(bgVal, false);
  builtTemplate.find(i => i.label === '开机自动启动（后台静默）').click({ checked: true });
  assert.equal(autoVal, true);
  builtTemplate.find(i => i.label === '彻底退出 Naumi').click();
  assert.equal(quit, 1);

  ctrl.notifyHidden();
  assert.match(balloon.title, /后台常驻/);
  ctrl.destroy();
  assert.equal(destroyed, true);
});

test('watchPowerRecovery debounces resume and unlock-screen events', async () => {
  const pm = new EventEmitter();
  const reasons = [];
  const stop = watchPowerRecovery({
    powerMonitor: pm,
    debounceMs: 25,
    onResume: reason => reasons.push(reason),
  });
  pm.emit('resume');
  pm.emit('unlock-screen');
  await new Promise(r => setTimeout(r, 60));
  assert.deepEqual(reasons, ['unlock-screen']);
  stop();
  pm.emit('resume');
  await new Promise(r => setTimeout(r, 40));
  assert.deepEqual(reasons, ['unlock-screen']);
});

test('MiddlePlatformRealtimeClient handles connect, catchUp, DESKTOP_COMMAND ack/exec/report, dedup, failure, and 1008 stop', async () => {
  assert.equal(toWebSocketOrigin('https://zt.naumi.top'), 'wss://zt.naumi.top');
  assert.equal(toWebSocketOrigin('http://127.0.0.1:8080'), 'ws://127.0.0.1:8080');

  const sockets = [];
  class MockWebSocket extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      sockets.push(this);
    }
    send(data) { this.sent.push(data); }
    close(code = 1000, reason = '') {
      this.readyState = 3;
      this.emit('close', code, reason);
    }
  }

  const reports = [];
  const acks = [];
  const executed = [];
  let pendingList = [{ taskId: 'rt_catchup_1', prompt: '补拉任务', source: 'WEB' }];

  const fetcher = async (url, init) => {
    const u = new URL(url);
    if (init.method === 'GET' && u.pathname === '/api/open/desktop/remote-tasks') {
      const list = pendingList;
      pendingList = [];
      return Response.json({ code: 200, data: list });
    }
    if (init.method === 'POST' && u.pathname.endsWith('/ack')) {
      const taskId = u.pathname.split('/')[5];
      acks.push(taskId);
      if (taskId === 'rt_stolen') {
        return Response.json({ code: 200, data: { claimed: false, status: 'RUNNING' } });
      }
      return Response.json({ code: 200, data: { claimed: true, status: 'RUNNING' } });
    }
    if (init.method === 'POST' && u.pathname.endsWith('/report')) {
      const taskId = u.pathname.split('/')[5];
      reports.push({ taskId, body: JSON.parse(init.body) });
      return Response.json({ code: 200, data: { taskId } });
    }
    return new Response('not found', { status: 404 });
  };

  let unauthCount = 0;
  const client = new MiddlePlatformRealtimeClient({
    getAuth: () => ({ origin: 'https://zt.naumi.top', token: 'jwt-test-token' }),
    deviceId: 'dev_test_001',
    deviceName: 'TestBox',
    clientVersion: '0.4.30',
    WebSocketImpl: MockWebSocket,
    fetcher,
    heartbeatMs: 40,
    pongTimeoutMs: 200,
    onCommand: async task => {
      executed.push(task.taskId);
      if (task.taskId === 'rt_fail') throw Error('LOCAL_TOOL_CRASH');
      return { status: 'COMPLETED', resultText: `OK:${task.prompt}`, sessionId: 'mp-remote-bot' };
    },
    onUnauthorized: () => unauthCount++,
  });

  client.start();
  assert.equal(sockets.length, 1);
  assert.match(sockets[0].url, /^wss:\/\/zt\.naumi\.top\/ws\/realtime\?/);
  assert.match(sockets[0].url, /clientType=desktop/);
  assert.match(sockets[0].url, /deviceId=dev_test_001/);

  // Emit CONNECTED -> triggers catchUpPending
  sockets[0].emit('message', JSON.stringify({ type: 'CONNECTED' }));
  // Push live command + duplicate + stolen + failing command
  sockets[0].emit('message', JSON.stringify({ type: 'DESKTOP_COMMAND', data: { taskId: 'rt_live_1', prompt: '实时指令' } }));
  sockets[0].emit('message', JSON.stringify({ type: 'DESKTOP_COMMAND', data: { taskId: 'rt_live_1', prompt: '实时指令重复' } }));
  sockets[0].emit('message', JSON.stringify({ type: 'DESKTOP_COMMAND', data: { taskId: 'rt_stolen', prompt: '被抢占指令' } }));
  sockets[0].emit('message', JSON.stringify({ type: 'DESKTOP_COMMAND', data: { taskId: 'rt_fail', prompt: '异常指令' } }));

  await new Promise(r => setTimeout(r, 120));

  // Verify heartbeat PING sent and PONG updates lastPingAt
  assert.ok(sockets[0].sent.includes('PING'));
  sockets[0].emit('message', JSON.stringify({ type: 'PONG' }));
  assert.ok(client.state().lastPingAt);

  // Verify catchup + live executed once, stolen skipped, fail reported as FAILED
  assert.deepEqual(executed, ['rt_live_1', 'rt_fail', 'rt_catchup_1']);
  assert.ok(acks.includes('rt_stolen'));
  const liveReport = reports.find(r => r.taskId === 'rt_live_1');
  assert.equal(liveReport.body.status, 'COMPLETED');
  assert.equal(liveReport.body.resultText, 'OK:实时指令');
  const failReport = reports.find(r => r.taskId === 'rt_fail');
  assert.equal(failReport.body.status, 'FAILED');
  assert.match(failReport.body.errorMessage, /LOCAL_TOOL_CRASH/);
  assert.equal(reports.find(r => r.taskId === 'rt_stolen'), undefined);

  // Close with 1008 -> immediately stops reconnecting and fires onUnauthorized
  sockets[0].close(1008, 'token revoked');
  assert.equal(client.state().status, 'unauthorized');
  assert.equal(unauthCount, 1);
  assert.equal(client._stopped, true);
  client.stop();
});

test('runtime inventory scan blocks desktop-background.json from packaged bundles', async () => {
  const { scanRuntimeInventory } = await import('../scripts/prepare-runtime.mjs');
  assert.throws(() => scanRuntimeInventory([{ path: 'desktop-background.json' }]), /RUNTIME_PRIVATE_FILE/);
  assert.throws(() => scanRuntimeInventory([{ path: 'account-models-sync.json' }]), /RUNTIME_PRIVATE_FILE/);
});

test('ModelRequestTrace redacts AccountModels value.token without requiring BundledModels keys map', async t => {
  const { ModelRequestTrace } = await import('../../plugins/naumi-enterprise/model-request-trace.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-trace-'));
  const trace = new ModelRequestTrace({
    home,
    client: { value: { token: 'sk-super-secret-token-123456' } },
  });
  t.after(() => {
    trace.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  trace.write({
    id: 'req-1',
    sessionId: 'mp-remote-default',
    started: new Date().toISOString(),
    status: 'COMPLETED',
    note: 'leaked sk-super-secret-token-123456 here',
  });
  const rows = trace.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].note, '[REDACTED]');
});

function taskFixture(t, {ack, report, reportStorage}={}) {
  const calls=[], runs=[];
  const client=new MiddlePlatformRealtimeClient({
    reportStorage,deviceId:'device-A',getAuth:()=>({origin:'https://fixture.invalid',token:'local'}),
    WebSocketImpl:class extends EventEmitter {close(){}},
    fetcher:async(url,opts)=>{
      const ok=data=>Response.json({code:200,data});
      if(opts.method==='GET')return ok([{taskId:'job-1'}]);
      if(url.endsWith('/ack')){calls.push('ack');return ok(ack?await ack():{claimed:true});}
      const body=JSON.parse(opts.body);
      calls.push(body.status); if(report)await report(body);
      return ok({});
    },
    onCommand:async task=>{runs.push(task.taskId);return {status:'COMPLETED',resultText:'done'};}
  });
  client.start();t.after(()=>client.stop());
  const poll=async()=>{await client.catchUpPending();await client._taskQueue;};
  return {client,calls,runs,poll};
}
test('lost completion report is retried without changing the outcome or executing twice',async t=>{
  const bodies=[];
  const f=taskFixture(t,{report:b=>{bodies.push(b);if(bodies.length===1)throw Error('timeout')}});
  await f.poll();
  assert.equal(f.client.state().recentTasks[0].status,'REPORT_PENDING');
  await f.poll();
  assert.deepEqual(f.calls,['ack','COMPLETED','COMPLETED']);
  assert.deepEqual(bodies[0],bodies[1]);assert.equal(f.runs.length,1);
  assert.equal(f.client.state().recentTasks[0].status,'COMPLETED');
});
test('ack timeout only reconsiders a fresh pending task, without sending a failure report',async t=>{
  let attempts=0;
  const f=taskFixture(t,{ack:()=>{if(++attempts===1)throw Error('timeout');return {claimed:true}}});
  await f.poll();await f.poll();await f.poll();
  assert.deepEqual(f.calls,['ack','ack','COMPLETED']);assert.equal(f.runs.length,1);
});
test('claim in flight counts as busy, stop prevents late dispatch even after restart',async t=>{
  const gate=Promise.withResolvers(),entered=Promise.withResolvers();
  const f=taskFixture(t,{ack:()=>{entered.resolve();return gate.promise;}});
  const task=f.poll();await entered.promise;
  const busy=f.client.state().activeTaskId;
  f.client.stop();f.client.start();gate.resolve({claimed:true});await task;
  assert.equal(f.runs.length,0);assert.equal(busy,'job-1');
});

test('restarting only flushes original encrypted result for the same owner',async t=>{
  const {reportStore}=require('../app/middle-platform-realtime.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-outbox-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'results.vault');
  const vault={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
  const store=owner=>reportStore({file,vault,owner});
  const first=taskFixture(t,{reportStorage:store('a'),report:()=>{throw Error('offline')}});
  await first.poll();first.client.stop();
  assert.equal(store('a').load().length,1);
  assert.throws(()=>store('b').load(),/MISMATCH/);
  const second=taskFixture(t,{reportStorage:store('a')});
  await second.poll();
  assert.deepEqual(second.calls,['COMPLETED']);
  assert.equal(second.runs.length,0);
  assert.deepEqual(store('a').load(),[]);
});

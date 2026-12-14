'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MiddlePlatformSession } = require('../app/middle-platform.cjs');
const { startBridge } = require('../app/tools.cjs');

const chat = { id: 'test/chat', naumi_capability: 'CHAT', naumi_credit_cost: 3 };
const binding = { origin: 'https://fixture.example', patToken: 'naumi-pat-fixture-only', autoSync: false };
const completion = {
  object: 'chat.completion', model: chat.id,
  choices: [{ message: { role: 'assistant', content: '单次回答' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
  naumi_credits: { deducted: 3, balance_after: 0 },
};
const input = { action: 'enterprise-text', commandId: 'cmd-test-1', model: chat.id, prompt: '问题' };

async function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-text-'));
  const f = { posts: [], confirmations: [], models: [chat, { id: 'picture', naumi_capability: 'IMAGE_GEN', naumi_credit_cost: 1 }],
    reply: () => Response.json(completion), approve: () => true };
  const session = new MiddlePlatformSession({
    home, safeStorage: {
      isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s).reverse(),
      decryptString: b => Buffer.from(b).reverse().toString(),
    },
    confirmText: info => { f.confirmations.push(info); return f.approve(info); },
    fetcher: async (url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer ' + binding.patToken);
      assert.equal(init.redirect, 'error');
      if (url === binding.origin + '/api/open/v1/models') return Response.json({ object: 'list', data: f.models });
      if (url === binding.origin + '/api/open/tools/manifest') return Response.json({ code: 200, data: { tools: [] } });
      assert.equal(url, binding.origin + '/api/open/v1/chat/completions');
      assert.equal(init.method, 'POST');
      f.posts.push(JSON.parse(init.body));
      return f.reply(init);
    },
  });
  await session.connect(binding);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return Object.assign(f, { session, home });
}

async function native(t) {
  const f = await fixture(t);
  const { Context } = await import('@deepseek-ai/cordis');
  const { CommandRuntime } = await import('@deepseek-ai/dsh-commands');
  const { installMiddlePlatform } = await import('../../plugins/naumi-enterprise/middle-platform.js');
  const { MiddlePlatformRuntime } = await import('../../plugins/naumi-enterprise/middle-platform-runtime.js');
  const bridge = await startBridge({ home: f.home, guests: { entries: () => [], selected: () => null }, window: null, middlePlatform: f.session });
  const runtime = new MiddlePlatformRuntime({ home: f.home });
  const ctx = new Context();
  const commands = new CommandRuntime(ctx);
  ctx.provide('webServer', { register: () => () => {} });
  installMiddlePlatform(ctx, { home: f.home });
  await new Promise(resolve => setImmediate(resolve));
  const events = [];
  const agent = { session: { append: (type, event) => events.push({ type, ...event }) } };
  t.after(async () => { await bridge.close(); });
  const execute = async line => (await commands.execute(agent, line, [], new AbortController().signal)).result;
  return Object.assign(f, { execute, events, runtime });
}

test('real DSH command → authenticated desktop bridge → only the approved text → native usage receipt', async t => {
  const f = await native(t);
  const directory = await f.execute('/enterprise');
  assert.match(directory.text, /test\/chat · 3 积分/);
  assert.doesNotMatch(directory.text, /picture/);
  assert.equal(f.confirmations.length, 0);
  assert.equal((await f.execute('/enterprise test/chat')).kind, 'error');
  const result = await f.execute('/enterprise test/chat 你好\n第二行');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /单次回答.*输入 10.*输出 4.*总计 14.*扣除 3 积分.*余额 0/s);
  assert.deepEqual(f.posts, [{ model: chat.id, stream: false, messages: [{ role: 'user', content: '你好\n第二行' }] }]);
  assert.equal(f.confirmations.length, 1);
  assert.equal(f.confirmations[0].cost, 3);
  assert.equal(f.confirmations[0].origin, binding.origin);
  assert.equal(f.events.at(-1).type, 'command/done');
  assert.equal(f.events.at(-1).text, result.text);
  assert.ok(!JSON.stringify(f.events).includes(binding.patToken));
  await assert.rejects(f.runtime.perform(input), /ACTION_UNSUPPORTED/);
});

test('reject unavailable, unpriced, invalid or changed models and a missing or negative confirmation before billing', async t => {
  const f = await fixture(t);
  for (const model of ['picture', 'unknown']) await assert.rejects(f.session.perform({ ...input, model }), /MODEL_UNAVAILABLE/);
  await assert.rejects(f.session.perform({ ...input, prompt: 'x'.repeat(1201) }), /TEXT_INVALID/);
  f.models = [{ ...chat, naumi_credit_cost: null }];
  await assert.rejects(f.session.perform(input), /MODEL_UNAVAILABLE/);
  assert.equal(f.confirmations.length, 0);
  f.models = [chat];
  f.approve = () => false;
  await assert.rejects(f.session.perform(input), /TEXT_CANCELLED/);
  f.approve = () => { f.models = [{ ...chat, naumi_credit_cost: 4 }]; return true; };
  await assert.rejects(f.session.perform(input), /PRICE_CHANGED/);
  f.session.confirmText = undefined;
  await assert.rejects(f.session.perform(input), /CONFIRM_REQUIRED/);
  assert.equal(f.posts.length, 0);
});

test('concurrent invocation, disconnect or stop during approval cannot spend credits', async t => {
  const f = await fixture(t);
  for (const disconnect of [false, true]) {
    const controller = new AbortController();
    const entered = Promise.withResolvers(), ready = Promise.withResolvers();
    f.approve = () => { entered.resolve(); return ready.promise; };
    const first = f.session.perform(input, { signal: controller.signal });
    await entered.promise;
    await assert.rejects(f.session.perform({ ...input, commandId: 'cmd-second' }), /TEXT_BUSY/);
    if (disconnect) f.session.disconnect();
    else controller.abort();
    ready.resolve(true);
    await assert.rejects(first, /TEXT_CANCELLED/);
    assert.equal(f.session.running, 0);
  }
  assert.equal(f.posts.length, 0);
});

test('fake gateway text, silent provider changes, missing usage and upstream errors are not successful answers', async t => {
  const f = await native(t);
  for (const [reply, expected] of [
    [() => Response.json({ ...completion, choices: [{ ...completion.choices[0], message: { role: 'assistant', content: '【Naumi 企业开放网关已连通】private' } }] }), /仅返回连通提示.*扣除 3/s],
    [() => Response.json({ ...completion, model: 'unexpected' }), /不符/],
    [() => Response.json({ ...completion, usage: null }), /尚未确认/],
    [() => new Response('private', { status: 402 }), /积分不足/],
    [() => new Response('private', { status: 403 }), /没有调用权限/],
    [() => new Response('private', { status: 502 }), /未自动重发/],
    [() => { throw Error('private'); }, /尚未确认/],
    [() => new Response('private', { status: 401 }), /授权失效/],
  ]) {
    const before = f.posts.length;
    f.reply = reply;
    const result = await f.execute('/enterprise test/chat hello');
    assert.equal(result.kind, 'error');
    assert.match(result.text, expected);
    assert.doesNotMatch(result.text, /private/);
    assert.equal(f.posts.length, before + 1);
  }
  assert.equal(f.session.state().connected, false);
});

test('cancellation after dispatch is unknown; repeating command id cannot bill again', async t => {
  const f = await fixture(t);
  const controller = new AbortController();
  f.reply = () => { controller.abort(); return Response.json(completion); };
  await assert.rejects(f.session.perform(input, { signal: controller.signal }), /TEXT_UNKNOWN/);
  await assert.rejects(f.session.perform(input), /TEXT_BUSY/);
  assert.equal(f.posts.length, 1);
  assert.equal(f.session.running, 0);
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyStagedRuntime } from '../desktop/scripts/verify-staged-runtime.cjs';
import { waitForPackagedBackend } from './market-publication-distribution.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(path.join(root, 'desktop/package.json'));
const { _electron } = require('playwright');
const dir = path.join(root, 'runtime/naumi-platform-preview/win-unpacked');
const backend = path.join(dir, 'resources/backend');
const verified = verifyStagedRuntime(root, true, backend);
console.log('PACKAGED_PLATFORM_BACKEND', verified);

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-platform-test-'));
const calls = [];
const posts = [];
const server = http.createServer(async (req, res) => {
  const route = req.url.split('?')[0];
  calls.push(route);
  res.setHeader('Content-Type', 'application/json');
  const json = value => res.end(JSON.stringify(value));
  if (route === '/api/auth/session') return json({ user: { email: 'test@example.test', name: 'Fixture' } });
  if (route === '/api/open/v1/models') return json({ object: 'list', data: [{ id: 'fixture-chat', naumi_credit_cost: 2, naumi_capability: 'CHAT' }] });
  if (route === '/api/open/tools/manifest') return json({ code: 200, data: { tools: [] } });
  if (route === '/api/open/v1/chat/completions') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    posts.push(JSON.parse(raw));
    return json({ object: 'chat.completion', model: 'fixture-chat',
      choices: [{ message: { role: 'assistant', content: '平台验证回复' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      naumi_credits: { deducted: 2, balance_after: 8 } });
  }
  res.writeHead(404);
  json({});
});
const listen = async server => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
};
const origin = await listen(server);
const probe = http.createServer();
const url = await listen(probe);
await new Promise(resolve => probe.close(resolve));
const env = { ...process.env, NAUMI_USER_DATA: data, LOCALAPPDATA: path.join(data, 'local'),
  NAUMI_IDENTITY_ORIGIN: origin, NAUMI_ENTERPRISE_ORIGIN: origin, NAUMI_HOST_URL: url,
  NAUMI_TEST: '1', NAUMI_TEST_HIDDEN: '1', NAUMI_UPDATE_URL: origin,
  NAUMI_BUNDLED_MODELS_CONFIG: 'must-not-be-loaded', NAUMI_ACCOUNT_MODELS_CONFIG: 'must-not-be-loaded' };
for (const key of ['ELECTRON_RUN_AS_NODE', 'NAUMI_ROOT', 'NAUMI_DSH_HOME']) delete env[key];
let app, worker;
try {
  app = await _electron.launch({ executablePath: path.join(dir, 'Naumi.exe'), env, timeout: 45000 });
  const page = await app.firstWindow();
  await page.waitForFunction(url => location.origin === url || new URLSearchParams(location.search).has('error'),
    url, { timeout: 55000 });
  assert.equal(new URL(page.url()).origin, url, 'PACKAGED_STARTUP_' + new URL(page.url()).searchParams.get('error'));
  worker = await waitForPackagedBackend(app);
  assert.equal(await page.evaluate(async () => (await window.naumiDesktop.updateState()).enabled), false);
  const state = await app.evaluate(({ app }) => ({
    home: __naumiTest.settings.home, dir: app.getPath('userData'), isolated: __naumiTest.settings.isolated,
    platform: __naumiTest.settings.platformText, other: !!(__naumiTest.settings.accountModels || __naumiTest.settings.bundledModels),
  }));
  assert.equal(path.resolve(state.dir), path.join(data, 'platform-text-preview'));
  assert(state.isolated && state.platform && !state.other);
  assert(state.home.startsWith(state.dir + path.sep));
  assert(!fs.existsSync(path.join(state.home, 'account-models-catalog.json')));
  const rpc = (method, args) => page.evaluate(async ({ method, args, rpcId }) => {
    const res = await fetch('/api/' + method, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }) });
    const result = (await res.json()).result;
    if (!result?.ok) throw Error(method + ':' + result?.error?.code);
    return result.value;
  }, { method, args, rpcId: randomUUID() });
  const { sessionId: agentId } = await rpc('session/create', { request: { cwd: path.join(state.home, 'workspace') } });
  const commands = await rpc('commands/list', { agentId });
  assert(commands.some(item => item.name === 'enterprise'));
  const catalog = await rpc('session/modelCatalog', {});
  assert.equal(catalog.groups.flatMap(group => group.models).length, 0);
  const connect = await page.evaluate(origin => window.naumiDesktop.middlePlatform.connect({
    origin, patToken: 'naumi-pat-synthetic-preview', autoSync: false,
  }), origin);
  assert(connect.ok, connect.error);
  const execution = await rpc('commands/execute', { agentId, line: '/enterprise', submittedAttachments: [] });
  assert.equal(execution.result.kind, 'success');
  assert.match(execution.result.text, /fixture-chat · 2 积分/);
  await app.evaluate(({ dialog }, origin) => {
    dialog.showMessageBox = async (_owner, options) => ({
      response: options.detail?.startsWith(origin + '\n') && options.detail.endsWith('仅测试问答') &&
        options.message.includes('fixture-chat') && options.message.includes('2 积分') ? 1 : 0,
    });
  }, origin);
  await page.getByRole('button', { name: 'AI 协作', exact: true }).click({ timeout: 8000 });
  const editor = page.locator('[contenteditable=true]:visible').first();
  const replies = page.getByRole('region', { name: '企业中台问答' });
  const submit = async (line, expected) => {
    await editor.fill(line, { timeout: 10000 });
    // A bare slash command opens DSH's argument picker, which consumes Enter.
    if (line === '/enterprise') await editor.press('Escape');
    await editor.press('Enter');
    await replies.getByText(expected, { exact: false }).waitFor({ timeout: 10000 });
  };
  await page.getByText('中台文本验证版', { exact: false }).waitFor({ timeout: 10000 });
  await submit('/enterprise fixture-chat 仅测试问答', '平台验证回复');
  assert.match(await replies.first().innerText(), /扣除 2 积分.*余额 8/);
  if (process.env.NAUMI_PREVIEW_SCREENSHOT) await page.screenshot({ path: process.env.NAUMI_PREVIEW_SCREENSHOT });
  await submit('/enterprise', 'fixture-chat · 2 积分');
  await submit('/enterprise fixture-chat 取消本次问答', '已取消，未发送模型请求。');
  assert((await page.evaluate(() => window.naumiDesktop.middlePlatform.disconnect())).ok);
  await submit('/enterprise', '请先在设置 → 企业中台连接账号。');
  assert.deepEqual(posts, [{ model: 'fixture-chat', stream: false, messages: [{ role: 'user', content: '仅测试问答' }] }]);
  assert(!calls.some(route => route.startsWith('/api/desktop-models/')));
} catch (error) {
  const page = app?.windows()[0];
  if (page) console.error('Preview diagnostics', { posts: posts.length, cards: await page.locator('section[aria-label="企业中台问答"]').allInnerTexts(),
    input: await page.locator('[contenteditable=true]:visible').allInnerTexts() });
  throw error;
} finally {
  try {
    await app?.close();
    if (worker) {
      const deadline = Date.now() + 10000;
      for (;;) {
        try { process.kill(worker, 0); } catch (error) {
          if (error.code === 'ESRCH') break;
          throw error;
        }
        assert(Date.now() < deadline, 'OWN_FIXTURE_WORKER_REMAINS');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  }
}
console.log('PLATFORM_PREVIEW_PASS isolated=1 nativeModels=0 enterpriseCommand=1 legacyCalls=0 loopbackChats=1 paidCalls=0 cancel=1 disconnected=1 workerStopped=1');

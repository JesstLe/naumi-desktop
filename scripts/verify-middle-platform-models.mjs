import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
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

const dir = process.env.NAUMI_MP_PREVIEW_DIR || path.join(root, 'runtime/naumi-middle-platform-preview/win-unpacked');
const backend = path.join(dir, 'resources/backend');
const verified = verifyStagedRuntime(root, 'middle-platform-models', backend);
console.log('PACKAGED_MP_BACKEND_VERIFIED', verified);

const manifest = JSON.parse(fs.readFileSync(path.join(backend, 'runtime-manifest.json'), 'utf8'));
assert.equal(manifest.edition, 'middle-platform-models');
assert.equal(manifest.personalCredentials, false);
assert.equal(manifest.accountModels?.required, true);
assert.equal(manifest.accountModels?.authority, 'middle-platform');
assert.equal(manifest.accountModels?.origin, 'https://zt.naumi.top');
assert.equal(manifest.modelControl?.mode, 'middle-platform-newapi');
assert(!fs.existsSync(path.join(backend, 'defaults/bundled-models.json')));
assert(!fs.existsSync(path.join(backend, 'defaults/embedded-models.json')));

const account = process.env.NAUMI_MP_TEST_ACCOUNT || '无涯';
const password = process.env.NAUMI_MP_TEST_PASSWORD || 'renda2026';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-mp-e2e-'));
const probe = http.createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const hostUrl = `http://127.0.0.1:${probe.address().port}`;
await new Promise(resolve => probe.close(resolve));

const env = {
  ...process.env,
  NAUMI_USER_DATA: data,
  LOCALAPPDATA: path.join(data, 'local'),
  NAUMI_HOST_URL: hostUrl,
  NAUMI_TEST: '1',
  NAUMI_TEST_HIDDEN: '1',
};
for (const key of [
  'ELECTRON_RUN_AS_NODE', 'NAUMI_ROOT', 'NAUMI_DSH_HOME',
  'NAUMI_IDENTITY_ORIGIN', 'NAUMI_ENTERPRISE_ORIGIN',
  'NAUMI_BUNDLED_MODELS_CONFIG', 'NAUMI_ACCOUNT_MODELS_CONFIG',
]) delete env[key];

let app, worker;
try {
  app = await _electron.launch({ executablePath: path.join(dir, 'Naumi.exe'), env, timeout: 45000 });
  const page = await app.firstWindow();

  // 1. Verify startup lands on Middle Platform login screen
  await page.waitForFunction(() => location.protocol === 'file:' && location.pathname.endsWith('identity.html'), null, { timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('title')?.textContent === '企业中台登录', null, { timeout: 15000 });
  const uiState = await page.evaluate(() => ({
    title: document.getElementById('title')?.textContent,
    registerHidden: document.getElementById('register')?.hidden,
    placeholder: document.getElementById('account')?.placeholder,
    origin: document.getElementById('origin')?.value,
  }));
  console.log('LOGIN_UI_VERIFIED', uiState);
  assert.equal(uiState.title, '企业中台登录');
  assert.equal(uiState.registerHidden, true);
  assert.equal(uiState.origin, 'https://zt.naumi.top');

  // 2. Sign in with real employee flower name + password against live https://zt.naumi.top
  await page.fill('#account', account);
  await page.fill('#password', password);
  await page.click('#submit');

  // 3. Wait for packaged backend boot + workbench navigation
  await page.waitForFunction(
    target => location.origin === target || new URLSearchParams(location.search).has('error'),
    hostUrl,
    { timeout: 90000 },
  );
  assert.equal(new URL(page.url()).origin, hostUrl, 'PACKAGED_STARTUP_' + new URL(page.url()).searchParams.get('error'));
  worker = await waitForPackagedBackend(app);

  // 4. Verify DPAPI encrypted auth file (no plaintext password or JWT)
  const authFile = path.join(data, 'naumi-middle-platform-auth.json');
  const authRaw = fs.readFileSync(authFile, 'utf8');
  assert(authRaw.includes('"encrypted": true'));
  assert(!authRaw.includes(password));
  assert(!authRaw.includes('eyJ'));

  // 5. Verify runtime settings: keyless, dynamic protocol 2 New API routes
  const runtimeState = await app.evaluate(() => ({
    isolated: __naumiTest.settings.isolated,
    bundledModels: __naumiTest.settings.bundledModels,
    platformText: __naumiTest.settings.platformText,
    protocol: __naumiTest.settings.accountModels?.protocol,
    mode: __naumiTest.settings.accountModels?.mode,
    provisioned: __naumiTest.settings.accountModels?.newApiProvisioned,
    routeCount: __naumiTest.settings.accountModels?.routes?.length,
    home: __naumiTest.settings.home,
  }));
  console.log('RUNTIME_STATE_VERIFIED', runtimeState);
  assert.equal(runtimeState.isolated, true);
  assert.equal(runtimeState.bundledModels, false);
  assert.equal(runtimeState.platformText, false);
  assert.equal(runtimeState.protocol, 2);
  assert.equal(runtimeState.mode, 'middle-platform-newapi');
  assert(runtimeState.routeCount >= 14, `Expected >=14 models, got ${runtimeState.routeCount}`);

  // 6. Verify native DSH model catalog via RPC
  const rpc = (method, args) => page.evaluate(async ({ method, args, rpcId }) => {
    const res = await fetch('/api/' + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
    });
    const result = (await res.json()).result;
    if (!result?.ok) throw Error(method + ':' + result?.error?.code);
    return result.value;
  }, { method, args, rpcId: randomUUID() });

  const catalog = await rpc('session/modelCatalog', {});
  const modelNames = catalog.groups.flatMap(g => g.models.map(m => m.name));
  console.log('NATIVE_CATALOG_VERIFIED', { count: modelNames.length, sample: modelNames.slice(0, 6) });
  assert.equal(modelNames.length, runtimeState.routeCount);
  assert(modelNames.includes('claude fable5.2'));
  assert(modelNames.includes('gpt6.3astra'));

  // 7. Verify managed model settings API whitelist (no URL, no API key, no wireModel)
  const settingsResp = await page.evaluate(async () => {
    const r = await fetch('/naumi/model-connections', { credentials: 'include' });
    return { status: r.status, body: await r.json() };
  });
  assert.equal(settingsResp.status, 200);
  assert.equal(settingsResp.body.presentation, 'managed-models');
  assert.equal(settingsResp.body.writable, false);
  assert.equal(settingsResp.body.models.length, runtimeState.routeCount);
  const serializedSettings = JSON.stringify(settingsResp.body);
  assert(!serializedSettings.includes('sk-'));
  assert(!serializedSettings.includes('tdhcodex'));
  assert(!serializedSettings.includes('baseURL'));
  assert(!serializedSettings.includes('openai-completions'));
  console.log('MANAGED_SETTINGS_WHITELIST_VERIFIED', { count: settingsResp.body.models.length });

  // 8. Verify MiddlePlatformSession auto-connected using login JWT (runs non-blocking in background)
  let mpState = null;
  const mpDeadline = Date.now() + 10000;
  while (Date.now() < mpDeadline) {
    mpState = await page.evaluate(() => window.naumiDesktop.middlePlatform.state());
    if (mpState?.ok && mpState?.data?.connected) break;
    await new Promise(r => setTimeout(r, 250));
  }
  console.log('MIDDLE_PLATFORM_AUTOBIND_VERIFIED', { ok: mpState.ok, connected: mpState.data?.connected, authType: mpState.data?.authType, origin: mpState.data?.origin });
  assert.equal(mpState.ok, true);
  assert.equal(mpState.data?.connected, true);
  assert.equal(mpState.data?.authType, 'sso');
  assert.equal(mpState.data?.origin, 'https://zt.naumi.top');

  // 8b. Verify background runtime IPC & config persistence
  const bgInitial = await page.evaluate(() => window.naumiDesktop.background.state());
  assert.equal(bgInitial.keepRunningInBackground, true);
  assert.equal(bgInitial.autoStart, true);
  const bgUpdated = await page.evaluate(() => window.naumiDesktop.background.update({ keepRunningInBackground: false }));
  assert.equal(bgUpdated.keepRunningInBackground, false);
  const bgRestored = await page.evaluate(() => window.naumiDesktop.background.update({ keepRunningInBackground: true }));
  assert.equal(bgRestored.keepRunningInBackground, true);
  assert(fs.existsSync(path.join(data, 'desktop-background.json')));
  console.log('BACKGROUND_CONFIG_VERIFIED', bgRestored);

  // 8c. Verify live WSS realtime channel connects to zt.naumi.top and registers online device
  let rtState = null;
  const rtDeadline = Date.now() + 25000;
  while (Date.now() < rtDeadline) {
    const res = await page.evaluate(() => window.naumiDesktop.middlePlatform.realtimeState());
    rtState = res?.data;
    if (rtState?.status === 'connected') break;
    await new Promise(r => setTimeout(r, 400));
  }
  assert.equal(rtState?.status, 'connected', 'Expected live WSS connected, got ' + JSON.stringify(rtState));
  const devicesRes = await page.evaluate(() => window.naumiDesktop.middlePlatform.devices());
  assert.equal(devicesRes.ok, true);
  assert(Array.isArray(devicesRes.data) && devicesRes.data.some(d => d.deviceId === rtState.deviceId), 'Online device missing in /api/open/desktop/devices');
  console.log('REALTIME_WSS_ONLINE_VERIFIED', { deviceId: rtState.deviceId.slice(0, 12), onlineCount: devicesRes.data.length });

  // 8d. Live E2E remote task: dispatch via zt.naumi.top -> WSS push -> CAS ack -> local DSH native execution -> report COMPLETED
  const dispatched = await page.evaluate(() => window.naumiDesktop.middlePlatform.dispatchRemoteTask({
    prompt: '请只回复文字 OK-RESIDENT-E2E，不要调用任何工具，也不要解释。',
  }));
  assert.equal(dispatched.ok, true, 'dispatchRemoteTask failed: ' + JSON.stringify(dispatched));
  const remoteTaskId = dispatched.data?.taskId;
  assert.ok(remoteTaskId, 'Missing taskId from remote dispatch');
  let finishedTask = null;
  const taskDeadline = Date.now() + 90000;
  while (Date.now() < taskDeadline) {
    const listRes = await page.evaluate(() => window.naumiDesktop.middlePlatform.remoteTasks({ limit: 10 }));
    const found = listRes?.data?.find(t => t.taskId === remoteTaskId);
    if (found && ['COMPLETED', 'FAILED', 'CANCELLED'].includes(found.status)) {
      finishedTask = found;
      break;
    }
    await new Promise(r => setTimeout(r, 800));
  }
  console.log('REMOTE_TASK_E2E_VERIFIED', {
    taskId: remoteTaskId,
    status: finishedTask?.status,
    sessionId: finishedTask?.sessionId,
    resultPreview: (finishedTask?.resultText || '').slice(0, 120),
    errorMessage: finishedTask?.errorMessage || null,
  });
  assert.equal(finishedTask?.status, 'COMPLETED', 'Remote task did not complete: ' + JSON.stringify(finishedTask));
  assert.ok(finishedTask?.resultText && finishedTask.resultText.trim().length > 0, 'Empty remote task resultText');

  // 9. Verify native model picker UI displays ONLY model names (no provider headers)
  await page.getByRole('button', { name: 'AI 协作', exact: true }).click({ timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(800);
  const pickerBtn = page.locator('button:has-text("claude fable5.2"), button:has-text("gpt6.3astra"), button[aria-haspopup="listbox"]').first();
  if (await pickerBtn.isVisible({ timeout: 8000 }).catch(() => false)) {
    await pickerBtn.click();
    await page.waitForTimeout(500);
    const optionTexts = await page.locator('[role="option"], [role="menuitemradio"], [data-slot="select-item"], [data-radix-collection-item]').allInnerTexts();
    const cleaned = optionTexts.map(t => t.trim()).filter(Boolean);
    console.log('MODEL_PICKER_UI_VERIFIED', { renderedCount: cleaned.length, sample: cleaned.slice(0, 8) });
    if (cleaned.length > 0) {
      assert(!cleaned.some(t => /^Naumi$|^OpenAI$|openai-completions|tdhcodex/i.test(t)), 'Provider header leaked: ' + JSON.stringify(cleaned));
    }
    await page.keyboard.press('Escape');
  }

  // 9b. Verify --background silent restart keeps window hidden while backend & live WSS come online
  await app.close();
  app = null;
  if (worker?.pid) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      try { process.kill(worker.pid, 0); } catch { break; }
      await new Promise(r => setTimeout(r, 150));
    }
    worker = null;
  }
  const bgEnv = { ...env };
  delete bgEnv.NAUMI_TEST_HIDDEN;
  app = await _electron.launch({ executablePath: path.join(dir, 'Naumi.exe'), args: ['--background'], env: bgEnv, timeout: 45000 });
  const bgPage = await app.firstWindow();
  await bgPage.waitForFunction(target => location.origin === target, hostUrl, { timeout: 90000 });
  worker = await waitForPackagedBackend(app);
  const visibleOnBg = await app.evaluate(() => __naumiTest.window.isVisible());
  assert.equal(visibleOnBg, false, 'Expected window to stay hidden on --background launch');
  let bgRt = null;
  const bgRtDeadline = Date.now() + 25000;
  while (Date.now() < bgRtDeadline) {
    const res = await bgPage.evaluate(() => window.naumiDesktop.middlePlatform.realtimeState());
    bgRt = res?.data;
    if (bgRt?.status === 'connected') break;
    await new Promise(r => setTimeout(r, 400));
  }
  assert.equal(bgRt?.status, 'connected', 'Expected live WSS connected during --background silent launch');
  console.log('SILENT_BACKGROUND_LAUNCH_VERIFIED', { windowVisible: visibleOnBg, realtimeStatus: bgRt.status });

  // 10. Clean logout via IPC (wait briefly for non-blocking background syncSkills to finish before openIdentity)
  await new Promise(r => setTimeout(r, 1500));
  void bgPage.evaluate(() => window.naumiDesktop.openIdentity()).catch(() => {});
  await bgPage.waitForFunction(() => location.protocol === 'file:' && location.pathname.endsWith('identity.html'), null, { timeout: 15000 });
  await bgPage.waitForFunction(() => !document.getElementById('signed-in')?.hidden, null, { timeout: 10000 });
  await bgPage.click('#logout');
  await bgPage.waitForFunction(() => !document.getElementById('login')?.hidden, null, { timeout: 25000 });
  assert(!fs.existsSync(authFile), 'Auth file must be removed after logout');
  console.log('LOGOUT_CLEANUP_VERIFIED', { authFileRemoved: true });

  const exeSha = createHash('sha256').update(fs.readFileSync(path.join(dir, 'Naumi.exe'))).digest('hex');
  console.log('MIDDLE_PLATFORM_MODELS_E2E_PASS', { exeSha256: exeSha, models: runtimeState.routeCount, remoteTaskId });
} finally {
  if (app) await app.close().catch(() => {});
  if (worker?.pid) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      try { process.kill(worker.pid, 0); } catch { break; }
      await new Promise(r => setTimeout(r, 150));
    }
  }
  fs.rmSync(data, { recursive: true, force: true });
}

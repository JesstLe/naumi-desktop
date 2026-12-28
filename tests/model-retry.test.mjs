import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { Session } from '@deepseek-ai/dsh-session';
import { createUserMessage, LlmError } from '@deepseek-ai/dsh-llm';
import { apply as applyLlmRetry } from '@deepseek-ai/dsh-llm-retry';
import { apply as applyImageOffload } from '@deepseek-ai/dsh-compaction-image-offload';
import {
  ACCOUNT_RETRY_POLICY,
  AccountModels,
  accountProfiles,
  createAccountAdapter,
} from '../plugins/naumi-enterprise/account-models.js';
import { classifyModelFailure, publicModelFailure } from '../plugins/naumi-enterprise/model-failure.js';

const require = createRequire(import.meta.url);
const { AccountModelsSession } = require('../desktop/app/account-models.cjs');
const { MIDDLE_PLATFORM_IDENTITY_ORIGIN } = require('../desktop/app/identity.cjs');
const { IdentityRuntime } = require('../desktop/app/identity-runtime.cjs');

const ROUTE_ID = 'm-a1b2c3d4e5f6a1b2c3d4e5f6';
const PROVIDER_ID = 'naumi-account-' + ROUTE_ID;

function makeInitial({ baseURL = 'https://llm.naumi.top/v1', expiresAt = Date.now() + 300000, revision = 1 } = {}) {
  return {
    protocol: 2,
    mode: 'middle-platform-newapi',
    subject: 'zt-user:84',
    deviceId: 'a'.repeat(64),
    revision,
    expiresAt,
    token: 'sk-fixture0123456789abcdef0123456789abcdef012345',
    routes: [
      {
        id: ROUTE_ID,
        provider: PROVIDER_ID,
        group: 'Naumi',
        api: 'openai-completions',
        baseURL,
        wireModel: 'claude-fable-5-2',
        model: {
          id: ROUTE_ID,
          name: 'claude fable5.2',
          contextWindow: 200000,
          maxTokens: 16384,
          input: ['text'],
          reasoning: true,
        },
      },
    ],
  };
}

function writeBridge(home, port = 43210, token = 'b'.repeat(64)) {
  fs.writeFileSync(
    path.join(home, 'naumi-desktop-bridge.json'),
    JSON.stringify({ version: 1, port, token }),
  );
}

test('classifyModelFailure maps TimeoutError, ECONNRESET/TRANSPORT, incomplete stream and EMPTY_RESPONSE into retryable codes, keeping permanent errors non-retryable', () => {
  const retryable = new Set(ACCOUNT_RETRY_POLICY.retryableCodes);
  assert.equal(ACCOUNT_RETRY_POLICY.mode, 'normal');
  assert.equal(ACCOUNT_RETRY_POLICY.maxRetries, 3);

  const timeoutDom = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  const rTimeout = classifyModelFailure(timeoutDom);
  assert.equal(rTimeout.code, 'MODEL_CONNECTION_UNKNOWN');
  assert(retryable.has(rTimeout.code));

  const rTransport = classifyModelFailure(new LlmError('Connection error.: read ECONNRESET', 'TRANSPORT'));
  assert.equal(rTransport.code, 'MODEL_CONNECTION_UNKNOWN');
  assert(retryable.has(rTransport.code));

  const rIncomplete = classifyModelFailure(new LlmError('stream cut', 'MODEL_STREAM_INCOMPLETE'));
  assert.equal(rIncomplete.code, 'MODEL_CONNECTION_UNKNOWN');
  assert(retryable.has(rIncomplete.code));

  const rEmpty = classifyModelFailure(new LlmError('empty response', 'EMPTY_RESPONSE'));
  assert.equal(rEmpty.code, 'EMPTY_RESPONSE');
  assert(retryable.has(rEmpty.code));

  const r524 = classifyModelFailure(new LlmError('524 timeout', 'SERVER', { status: 524 }));
  assert.equal(r524.code, 'MODEL_UPSTREAM_UNAVAILABLE');
  assert(retryable.has(r524.code));

  const r429 = classifyModelFailure(new LlmError('rate limited', 'RATE_LIMIT', { status: 429, providerRetryAfterMs: 4000 }));
  assert.equal(r429.code, 'MODEL_RATE_LIMITED');
  assert.equal(r429.retryAfterMs, 4000);
  assert(retryable.has(r429.code));

  for (const err of [
    new LlmError('401 unauthorized', 'AUTH', { status: 401 }),
    new LlmError('402 insufficient credits', 'QUOTA_EXCEEDED', { status: 402 }),
    new LlmError('503: {"error":{"code":"model_not_found","message":"No available channel"}}', 'SERVER', { status: 503 }),
    new LlmError('aborted', 'ABORTED'),
    new LlmError('login required', 'ACCOUNT_MODEL_LOGIN_REQUIRED'),
    new LlmError('disabled', 'ACCOUNT_MODEL_ACCOUNT_DISABLED'),
  ]) {
    const f = classifyModelFailure(err);
    assert.equal(retryable.has(f.code), false, `${f.code} must NOT be auto-retried`);
  }
});

test('AccountModels.refresh retries transient TimeoutError, preserves valid cache on outage, fails cleanly when expired, and never retries permanent auth failures', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-refresh-retry-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  writeBridge(home);

  let now = 1_000_000;
  let attempts = 0;
  const initial = makeInitial({ expiresAt: now + 300_000, revision: 1 });
  const refreshed = makeInitial({ expiresAt: now + 400_000, revision: 2 });

  // 1. Transient TimeoutError on attempt 1 -> succeeds on attempt 2
  const client1 = new AccountModels({
    initial,
    home,
    clock: () => now,
    retryDelays: [10, 10],
    request: async () => {
      attempts++;
      if (attempts === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      return new Response(JSON.stringify({ ok: true, data: refreshed }), { status: 200 });
    },
  });
  now += 61_000;
  const v1 = await client1.refresh();
  assert.equal(attempts, 2);
  assert.equal(v1.revision, 2);
  client1.close();

  // 2. All attempts time out while cached credential is still within TTL -> returns cached value without throwing
  let failAttempts = 0;
  const client2 = new AccountModels({
    initial: makeInitial({ expiresAt: now + 200_000, revision: 2 }),
    home,
    clock: () => now,
    retryDelays: [5, 5],
    request: async () => {
      failAttempts++;
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    },
  });
  const initialLastRefresh = client2.lastRefresh;
  now += 65_000;
  const fallback = await client2.refresh();
  assert.equal(failAttempts, 3);
  assert.equal(fallback.revision, 2);
  assert.equal(client2.lastRefresh, initialLastRefresh, 'lastRefresh must not advance on fallback');

  // 3. Once cached credential truly expires, persistent timeout throws structured LlmError ACCOUNT_MODEL_REFRESH_TIMEOUT (never raw UNKNOWN)
  now += 300_000;
  await assert.rejects(
    client2.refresh(),
    err => err instanceof LlmError && err.code === 'ACCOUNT_MODEL_REFRESH_TIMEOUT',
  );
  client2.close();

  // 4. Permanent auth revocation (ACCOUNT_MODEL_ACCOUNT_DISABLED) fails on attempt 1 with zero retries and no cache fallback
  let authAttempts = 0;
  const client3 = new AccountModels({
    initial: makeInitial({ expiresAt: now + 300_000, revision: 2 }),
    home,
    clock: () => now,
    retryDelays: [5, 5],
    request: async () => {
      authAttempts++;
      return new Response(JSON.stringify({ ok: false, error: 'ACCOUNT_MODEL_ACCOUNT_DISABLED' }), { status: 503 });
    },
  });
  now += 65_000;
  await assert.rejects(
    client3.refresh(),
    err => err instanceof LlmError && err.code === 'ACCOUNT_MODEL_ACCOUNT_DISABLED',
  );
  assert.equal(authAttempts, 1);
  client3.close();
});

test('native @deepseek-ai/dsh-llm-retry automatically retries transient 502 and truncated SSE from AccountModels adapter, skips permanent 401, and respects AbortSignal', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-native-retry-'));
  let mode = 'flaky';
  let hits = 0;
  const server = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    hits++;
    if (mode === 'flaky') {
      if (hits === 1) {
        return res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'origin_bad_gateway' } }));
      }
      if (hits === 2) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ id: 'cut-1', choices: [{ index: 0, delta: { role: 'assistant', content: 'partial' }, finish_reason: null }] }) + '\n\n');
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ id: 'ok-3', choices: [{ index: 0, delta: { role: 'assistant', content: 'LOCAL_RETRY_OK' }, finish_reason: null }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ id: 'ok-3', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
      return res.end('data: [DONE]\n\n');
    }
    if (mode === 'auth') {
      return res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'invalid api key' } }));
    }
    return res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'overloaded' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  const client = new AccountModels({
    initial: makeInitial({ baseURL: `http://127.0.0.1:${server.address().port}/v1` }),
    home,
  });
  const adapter = createAccountAdapter({ get: () => undefined }, client);

  // Mount real @deepseek-ai/dsh-llm-retry plugin on minimal Cordis test harness
  let projectionDef = null;
  let requestErrorListener = null;
  const disposers = [];
  const fakeCtx = {
    fiber: { uid: 1 },
    logger: { warn: () => {} },
    sessionProjections: {
      register(def) {
        projectionDef = def;
        return Promise.resolve({
          stateOf(session) {
            return session.snapshotEvents().reduce((s, e) => def.apply(s, e), def.init());
          },
        });
      },
    },
    on(event, listener) {
      if (event === 'agent/request-error') requestErrorListener = listener;
      return () => { requestErrorListener = null; };
    },
    effect(fn) {
      disposers.push(fn());
    },
  };
  await applyLlmRetry(fakeCtx, {}, { random: () => 0.5 });

  t.after(async () => {
    for (const dispose of disposers) await dispose();
    client.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(home, { recursive: true, force: true });
  });

  // Fast deterministic policy cloning ACCOUNT_RETRY_POLICY's exact retryableCodes & maxRetries
  const fastPolicy = { ...ACCOUNT_RETRY_POLICY, initialDelayMs: 15, maxDelayMs: 60 };
  const profile = accountProfiles(client.value, undefined, undefined, ACCOUNT_RETRY_POLICY).get(PROVIDER_ID);
  assert.equal(profile.retryPolicy.maxRetries, 3);

  async function runStepWithNativeRetry(sessionId, signal) {
    const session = Session.create(sessionId);
    const agent = { session };
    for (;;) {
      const options = {
        provider: PROVIDER_ID,
        model: ROUTE_ID,
        sessionId,
        signal,
        messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'ping' }] })],
      };
      try {
        const prepared = await adapter.prepareCall(PROVIDER_ID, ROUTE_ID, signal);
        const chunks = [];
        for await (const chunk of prepared.stream(options)) chunks.push(chunk);
        return { ok: true, chunks, events: session.snapshotEvents() };
      } catch (err) {
        const failure = err instanceof LlmError ? err.failure : { code: 'UNKNOWN', message: String(err?.message ?? err) };
        const action = await requestErrorListener(
          { agent, turn: 1, step: 1, provider: PROVIDER_ID, failure, retryPolicy: fastPolicy, signal },
          () => Promise.resolve(undefined),
        );
        if (action?.kind !== 'retry') return { ok: false, error: err, events: session.snapshotEvents() };
      }
    }
  }

  // Scenario 1: 502 -> truncated SSE -> succeeds on 3rd attempt via native dsh-llm-retry
  const res1 = await runStepWithNativeRetry('retry-flaky-session', new AbortController().signal);
  assert.equal(res1.ok, true);
  assert.equal(hits, 3);
  const retryEvents = res1.events.filter(e => e.type === 'llm/retry');
  const retryStartedEvents = res1.events.filter(e => e.type === 'llm/retry-started');
  assert.equal(retryEvents.length, 2);
  assert.equal(retryStartedEvents.length, 2);
  assert.equal(retryEvents[0].data.failure.code, 'MODEL_UPSTREAM_UNAVAILABLE');
  assert.equal(retryEvents[1].data.failure.code, 'MODEL_CONNECTION_UNKNOWN');
  const traceRows = client.trace.list().filter(r => r.sessionId === 'retry-flaky-session');
  assert.equal(traceRows.length, 3);
  assert.equal(new Set(traceRows.map(r => r.id)).size, 3);
  assert.deepEqual(traceRows.map(r => r.status), ['UNKNOWN', 'UNKNOWN', 'COMPLETED']);

  // Scenario 2: 401 auth error must NOT be retried
  mode = 'auth';
  hits = 0;
  const res2 = await runStepWithNativeRetry('retry-auth-session', new AbortController().signal);
  assert.equal(res2.ok, false);
  assert.equal(hits, 1);
  assert.equal(res2.error.code, 'MODEL_AUTH_FAILED');
  assert.equal(res2.events.filter(e => e.type === 'llm/retry').length, 0);

  // Scenario 3: AbortSignal cancels retry wait immediately
  mode = 'always502';
  hits = 0;
  const controller = new AbortController();
  const slowPolicy = { ...ACCOUNT_RETRY_POLICY, initialDelayMs: 5000, maxDelayMs: 5000 };
  const abortSession = Session.create('retry-abort-session');
  const pending = requestErrorListener(
    {
      agent: { session: abortSession },
      turn: 1,
      step: 1,
      provider: PROVIDER_ID,
      failure: { code: 'MODEL_UPSTREAM_UNAVAILABLE', message: '502' },
      retryPolicy: slowPolicy,
      signal: controller.signal,
    },
    () => Promise.resolve(undefined),
  );
  setTimeout(() => controller.abort(new Error('user stopped')), 25);
  const abortedAction = await pending;
  assert.equal(abortedAction, undefined);
});

test('AccountModelsSession.bootstrap retries transient timeout once, preserves unexpired cache on outage, and clears cache on 401', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-mp-boot-retry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'dpapi',
    encryptString: s => Buffer.from('ENC:' + Buffer.from(s, 'utf8').toString('base64'), 'utf8'),
    decryptString: buf => Buffer.from(buf.toString('utf8').slice(4), 'base64').toString('utf8'),
  };
  const user = { userId: 84, username: 'dd_0406', flowerName: '无涯', nickName: '吕俊桦', deptName: '服务中台', roleKeys: ['admin'] };
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.fixture-jwt-token.sig';
  let bootMode = 'flakyTimeout';
  let bootCalls = 0;

  const fetcher = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.endsWith('/api/auth/login')) {
      return Response.json({ code: 200, data: { token: jwt, user } });
    }
    if (url.endsWith('/api/open/desktop/models/bootstrap')) {
      bootCalls++;
      if (bootMode === 'flakyTimeout' && bootCalls === 1) {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      if (bootMode === 'down502') {
        return new Response('bad gateway', { status: 502 });
      }
      if (bootMode === 'unauthorized') {
        return Response.json({ code: 401, msg: 'ACCOUNT_MODEL_LOGIN_REQUIRED' }, { status: 401 });
      }
      return Response.json({
        code: 200,
        data: makeInitial({ expiresAt: Date.now() + 300_000, revision: 1, baseURL: 'https://llm.naumi.top/v1' }) && {
          ...makeInitial({ expiresAt: Date.now() + 300_000, revision: 1, baseURL: 'https://llm.naumi.top/v1' }),
          deviceId: body.deviceId,
        },
      });
    }
    return new Response('not found', { status: 404 });
  };

  const runtime = new IdentityRuntime({
    userData: root,
    managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
    authMode: 'middle-platform',
    safeStorage,
    fetcher,
  });
  await runtime.login({ account: '无涯', password: 'pw' });

  const session = new AccountModelsSession({ identity: () => runtime, fetcher, retryDelays: [10] });
  const boot = await session.bootstrap({ force: true });
  assert.equal(bootCalls, 2);
  assert.equal(boot.protocol, 2);
  assert(session.value !== null);

  // Transient 502 outage retries once and keeps unexpired cached value intact
  bootMode = 'down502';
  bootCalls = 0;
  await assert.rejects(session.bootstrap({ force: true }), /ACCOUNT_MODEL_UNAVAILABLE/);
  assert.equal(bootCalls, 2);
  assert(session.value !== null, 'unexpired cached credential must survive transient 502');

  // 401 login expired does NOT retry and immediately clears cached value
  bootMode = 'unauthorized';
  bootCalls = 0;
  await assert.rejects(session.bootstrap({ force: true }), /ACCOUNT_MODEL_LOGIN_REQUIRED/);
  assert.equal(bootCalls, 1);
  assert.equal(session.value, null);
});

test('AccountModels.refresh skips bridge calls within 1h nextRefreshAt and uses 5m cooldown during 24h outage grace', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-mp-grace-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  writeBridge(home);

  let now = 2_000_000;
  let calls = 0;
  const initial = {
    ...makeInitial({ expiresAt: now + 300_000, revision: 1 }),
    nextRefreshAt: now + 60 * 60 * 1000,
    graceUntil: now + 24 * 60 * 60 * 1000,
  };
  const client = new AccountModels({
    initial,
    home,
    clock: () => now,
    retryDelays: [5],
    request: async () => {
      calls++;
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    },
  });

  // Within 1h nextRefreshAt (even 40m past 5m server expiresAt): 0 bridge calls
  now += 40 * 60 * 1000;
  const fast = await client.refresh();
  assert.equal(calls, 0);
  assert.equal(fast.token, initial.token);

  // Past 1h nextRefreshAt while middle platform is down -> probes once (+1 retry), falls back to grace cache
  now += 25 * 60 * 1000; // +65m total
  const duringOutage = await client.refresh();
  assert.equal(calls, 2);
  assert.equal(duringOutage.token, initial.token);

  // 1 minute later (within 5m outage cooldown): 0 bridge calls, zero chat latency!
  now += 60 * 1000;
  const zeroLatency = await client.refresh();
  assert.equal(calls, 2);
  assert.equal(zeroLatency.token, initial.token);

  // Past 24h graceUntil: fails cleanly with ACCOUNT_MODEL_REFRESH_TIMEOUT
  now += 24 * 60 * 60 * 1000;
  await assert.rejects(client.refresh(), err => err instanceof LlmError && err.code === 'ACCOUNT_MODEL_REFRESH_TIMEOUT');
  client.close();
});

test('AccountModels.refresh maps permanent ACCOUNT_MODEL_LOGIN_REQUIRED and ACCOUNT_MODEL_ACCOUNT_DISABLED to clear Chinese messages', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-mp-auth-msg-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  writeBridge(home);

  for (const [code, expectedSnippet] of [
    ['ACCOUNT_MODEL_LOGIN_REQUIRED', '登录态已失效'],
    ['ACCOUNT_MODEL_ACCOUNT_DISABLED', '账号已停用'],
  ]) {
    const client = new AccountModels({
      initial: makeInitial({ expiresAt: Date.now() - 10_000, revision: 1 }),
      home,
      retryDelays: [5],
      request: async () => new Response(JSON.stringify({ ok: false, error: code }), { status: 503 }),
    });
    await assert.rejects(
      client.refresh(),
      err => err instanceof LlmError && err.code === code && err.message.includes(expectedSnippet) && err.message !== code,
    );
    client.close();
  }
});

test('classifyModelFailure and publicModelFailure preserve IMAGE_OFFLOAD_REQUIRED, map STREAM_CLOSED to retryable connection error, and separate 413/400', () => {
  const retryable = new Set(ACCOUNT_RETRY_POLICY.retryableCodes);

  const offloadSrc = new LlmError('pi-ai request images exceed the route image budget; 5 more oldest occurrence(s) must be offloaded.', 'IMAGE_OFFLOAD_REQUIRED', { offloadImages: 5 });
  const offload = classifyModelFailure(offloadSrc);
  assert.equal(offload.code, 'IMAGE_OFFLOAD_REQUIRED');
  assert.equal(offload.outcome, 'NOT_SENT');
  assert.equal(offload.offloadImages, 5);
  assert.equal(retryable.has(offload.code), false);
  const pubOffload = publicModelFailure(offloadSrc, 'ref-offload-1');
  assert.equal(pubOffload.code, 'IMAGE_OFFLOAD_REQUIRED');
  assert.equal(pubOffload.failure.offloadImages, 5);
  assert.equal(pubOffload.failure.requestId, 'ref-offload-1');
  assert(!pubOffload.message.includes('pi-ai'));

  const streamClosed = classifyModelFailure(new LlmError('pi-ai event stream ended without done/error', 'STREAM_CLOSED'));
  assert.equal(streamClosed.code, 'MODEL_CONNECTION_UNKNOWN');
  assert.equal(retryable.has(streamClosed.code), true);

  const tooLarge = classifyModelFailure(new LlmError('413 Payload Too Large', 'INVALID_REQUEST', { status: 413 }));
  assert.equal(tooLarge.code, 'MODEL_REQUEST_TOO_LARGE');
  assert.equal(tooLarge.outcome, 'REJECTED');
  assert.equal(retryable.has(tooLarge.code), false);

  const badReq = classifyModelFailure(new LlmError('400 invalid_request_error', 'INVALID_REQUEST', { status: 400 }));
  assert.equal(badReq.code, 'MODEL_INVALID_REQUEST');
  assert.equal(badReq.outcome, 'REJECTED');
  assert.equal(retryable.has(badReq.code), false);

  const ctx400 = classifyModelFailure(new LlmError('400 maximum context length exceeded', 'CONTEXT_WINDOW_EXCEEDED', { status: 400 }));
  assert.equal(ctx400.code, 'CONTEXT_WINDOW_EXCEEDED');
  assert.equal(retryable.has(ctx400.code), false);
});

test('ModelRequestTrace preserves IMAGE_OFFLOAD_REQUIRED so native @deepseek-ai/dsh-compaction-image-offload offloads oldest screenshots and continues the turn', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-image-offload-'));
  let hits = 0;
  let lastRequestImageParts = 0;
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    hits++;
    const body = JSON.parse(raw);
    lastRequestImageParts = 0;
    for (const msg of body.messages ?? []) {
      if (Array.isArray(msg.content)) {
        lastRequestImageParts += msg.content.filter(p => p.type === 'image_url').length;
      }
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ id: 'img-ok-1', choices: [{ index: 0, delta: { role: 'assistant', content: 'IMAGE_OFFLOAD_RECOVERED' }, finish_reason: null }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ id: 'img-ok-1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    return res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  const initial = makeInitial({ baseURL: `http://127.0.0.1:${server.address().port}/v1` });
  initial.routes[0].model.input = ['text', 'image'];
  const client = new AccountModels({ initial, home });

  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const attachments = {
    async readImageRequest(ref) {
      return {
        data: new Uint8Array(pngBytes),
        mediaType: 'image/png',
        bytes: pngBytes.length,
        width: ref.width,
        height: ref.height,
      };
    },
    imageHostPath(ref) {
      return path.join(home, 'attachments', `${ref.attachmentId}.png`);
    },
  };
  const adapter = createAccountAdapter({
    get(name) {
      if (name === 'attachments') return attachments;
      return undefined;
    },
  }, client);

  let requestErrorListener = null;
  let summaryErrorListener = null;
  const projections = [];
  const offloadCtx = {
    sessions: {
      registerMessageProjection(projection) {
        projections.push(projection);
      },
    },
    on(event, listener) {
      if (event === 'agent/request-error') requestErrorListener = listener;
      if (event === 'compaction/summary-error') summaryErrorListener = listener;
      return () => {};
    },
  };
  applyImageOffload(offloadCtx);

  t.after(async () => {
    client.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(home, { recursive: true, force: true });
  });

  const session = Session.create('image-offload-session', undefined, undefined, undefined, projections);
  for (let i = 0; i < 16; i++) {
    session.append('user/message', createUserMessage({
      source: { kind: 'user' },
      content: [
        { type: 'text', text: `screenshot ${i + 1}` },
        {
          type: 'image',
          attachment: {
            attachmentId: `att-${String(i + 1).padStart(2, '0')}`,
            mediaType: 'image/png',
            bytes: pngBytes.length,
            width: 1,
            height: 1,
          },
        },
      ],
    }), { surfaceOp: 'append' });
  }

  const signal = new AbortController().signal;
  let caughtOffloadError = null;
  let completed = false;

  for (let attempt = 0; attempt < 2; attempt++) {
    const messages = session.surface.nodes.map(seq => session.deriveEventMessage(session.eventAt(seq)));
    const options = {
      provider: PROVIDER_ID,
      model: ROUTE_ID,
      sessionId: 'image-offload-session',
      signal,
      messages,
    };
    try {
      const prepared = await adapter.prepareCall(PROVIDER_ID, ROUTE_ID, signal);
      for await (const _chunk of prepared.stream(options)) {}
      completed = true;
      break;
    } catch (err) {
      caughtOffloadError = err;
      assert.equal(hits, 0, 'IMAGE_OFFLOAD_REQUIRED must happen before any upstream HTTP dispatch');
      assert(err instanceof LlmError);
      assert.equal(err.code, 'IMAGE_OFFLOAD_REQUIRED');
      assert.equal(err.failure.offloadImages, 5);
      const action = await requestErrorListener(
        { agent: { session }, turn: 1, step: 1, provider: PROVIDER_ID, failure: err.failure, retryPolicy: ACCOUNT_RETRY_POLICY, signal },
        () => Promise.resolve(undefined),
      );
      assert.deepEqual(action, { kind: 'retry' });
    }
  }

  assert.equal(completed, true);
  assert.equal(hits, 1);
  assert.equal(lastRequestImageParts, 11, '5 oldest screenshots must be offloaded, leaving 11 retained images');
  assert.equal(session.snapshotEvents().filter(e => e.type === 'image/offload').length, 1);

  const traceRows = client.trace.list().filter(r => r.sessionId === 'image-offload-session');
  assert.equal(traceRows.length, 2);
  assert.equal(traceRows[0].status, 'NOT_SENT');
  assert.equal(traceRows[0].errorCode, 'IMAGE_OFFLOAD_REQUIRED');
  assert.equal(traceRows[0].offloadImages, 5);
  assert.equal(traceRows[1].status, 'COMPLETED');

  // Verify compaction/summary-error also accepts the LlmError produced by ModelRequestTrace
  const summarySession = Session.create('summary-offload-session', undefined, undefined, undefined, projections);
  summarySession.append('user/message', createUserMessage({
    source: { kind: 'user' },
    content: [{
      type: 'image',
      attachment: { attachmentId: 'att-summary', mediaType: 'image/png', bytes: pngBytes.length, width: 1, height: 1 },
    }],
  }), { surfaceOp: 'append' });
  const summaryRecovered = summaryErrorListener(
    { session: summarySession, sourceEventSeqs: summarySession.surface.nodes, error: caughtOffloadError, signal },
    () => false,
  );
  assert.equal(summaryRecovered, true);
  assert.equal(summarySession.snapshotEvents().filter(e => e.type === 'image/offload').length, 1);
});

test('middle-platform persistent model config never blocks or aborts api.tdhcodex.com calls during middle-platform outages and hot-reloads on sync signal', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-mp-zero-interrupt-'));
  writeBridge(home);

  let upstreamAuthHeader = '';
  let upstreamHits = 0;
  const upstreamServer = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    upstreamHits++;
    upstreamAuthHeader = req.headers.authorization || '';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ id: 'mp-ok-1', choices: [{ index: 0, delta: { role: 'assistant', content: 'DIRECT_TDH_OK' }, finish_reason: null }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ id: 'mp-ok-1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    return res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => upstreamServer.listen(0, '127.0.0.1', resolve));

  let client = null;
  t.after(async () => {
    client?.close();
    upstreamServer.closeAllConnections();
    await new Promise(resolve => upstreamServer.close(resolve));
    fs.rmSync(home, { recursive: true, force: true });
  });

  let now = 10_000_000;
  let bridgeCalls = 0;
  let bridgeMode = 'down';
  const baseURL = `http://127.0.0.1:${upstreamServer.address().port}/v1`;
  const initial = {
    ...makeInitial({ baseURL, expiresAt: now + 300_000, revision: 1 }),
    nextRefreshAt: now + 3_600_000,
    graceUntil: now + 10 * 365 * 24 * 60 * 60 * 1000,
    persistent: true,
  };
  const updatedRouteId = 'm-bbbbbbbbbbbbbbbbbbbbbbbb';
  const updatedPayload = {
    ...initial,
    revision: 2,
    expiresAt: now + 30 * 24 * 60 * 60 * 1000 + 300_000,
    routes: [
      ...initial.routes,
      {
        id: updatedRouteId,
        provider: 'naumi-account-' + updatedRouteId,
        group: 'Naumi',
        api: 'openai-completions',
        baseURL,
        wireModel: 'gpt-6.3-astra',
        model: {
          id: updatedRouteId,
          name: 'gpt6.3astra',
          contextWindow: 272000,
          maxTokens: 128000,
          input: ['text', 'image'],
          reasoning: true,
        },
      },
    ],
  };

  let changeCount = 0;
  client = new AccountModels({
    initial,
    home,
    clock: () => now,
    retryDelays: [5],
    onChange: () => { changeCount++; },
    request: async (_url, opts) => {
      bridgeCalls++;
      if (bridgeMode === 'down') {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      const parsedBody = opts?.body ? JSON.parse(opts.body) : {};
      assert.equal(parsedBody.cachedOnly, true);
      return new Response(JSON.stringify({ ok: true, data: updatedPayload }), { status: 200 });
    },
  });

  const adapter = createAccountAdapter({ get: () => undefined }, client);

  // Fast-forward 30 days while middle platform is completely unreachable
  now += 30 * 24 * 60 * 60 * 1000;
  const options = {
    provider: PROVIDER_ID,
    model: ROUTE_ID,
    sessionId: 'outage-zero-interrupt-session',
    signal: new AbortController().signal,
    messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello during outage' }] })],
  };

  // Hot path must NOT wait or fail because middle platform is down; calls api.tdhcodex.com directly!
  const prepared = await adapter.prepareCall(PROVIDER_ID, ROUTE_ID, options.signal);
  const chunks = [];
  for await (const chunk of prepared.stream(options)) chunks.push(chunk);
  assert.equal(upstreamHits, 1);
  assert.equal(upstreamAuthHeader, 'Bearer ' + initial.token);

  // Even explicit background refresh during 30-day outage returns persistent cached config cleanly
  const bgVal = await client.refresh();
  assert.equal(bgVal.token, initial.token);
  assert(bridgeCalls >= 1);

  // When main process writes account-models-sync.json after WS MODELS_UPDATED, pollSyncSignal hot-reloads routes
  bridgeMode = 'updated';
  fs.writeFileSync(
    path.join(home, 'account-models-sync.json'),
    JSON.stringify({ version: 1, revision: 2, catalogRevision: 2, updatedAt: now }),
  );
  client.pollSyncSignal();
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(changeCount, 1);
  assert.equal(client.value.revision, 2);
  assert.equal(client.value.routes.length, 2);
});

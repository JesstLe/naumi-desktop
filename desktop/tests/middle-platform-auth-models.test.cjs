'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  MIDDLE_PLATFORM_IDENTITY_ORIGIN,
  MiddlePlatformIdentitySession,
  publicUser,
} = require('../app/identity.cjs');
const { IdentityRuntime } = require('../app/identity-runtime.cjs');
const { AccountModelsSession, MP_OUTAGE_GRACE_MS } = require('../app/account-models.cjs');
const { MiddlePlatformSession } = require('../app/middle-platform.cjs');
const platformEdition = require('../app/platform-edition.cjs');

function makeSafeStorage({ available = true } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => (available ? 'dpapi' : 'basic_text'),
    encryptString: s => Buffer.from('ENC:' + Buffer.from(s, 'utf8').toString('base64'), 'utf8'),
    decryptString: buf => {
      const raw = buf.toString('utf8');
      assert(raw.startsWith('ENC:'));
      return Buffer.from(raw.slice(4), 'base64').toString('utf8');
    },
  };
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-mp-auth-'));
  return {
    root,
    close() {
      assert(root.startsWith(os.tmpdir() + path.sep));
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function makeMiddlePlatformServer({
  validAccount = '无涯',
  validPassword = 'fixture-password',
  user = { userId: 84, username: 'dd_0406', flowerName: '无涯', nickName: '吕俊桦', deptName: '服务中台', roleKeys: ['admin'], creditBalance: 1000 },
  jwt = 'eyJhbGciOiJIUzI1NiJ9.fixture-jwt-token.sig',
  newApiKey = 'sk-fixture0123456789abcdef0123456789abcdef012345',
  provisioned = 'created',
} = {}) {
  const state = { activeJwt: null, disabled: false, revision: 1, calls: [] };
  const fetcher = async (url, options = {}) => {
    const method = options.method || 'GET';
    const auth = options.headers?.Authorization || '';
    const body = options.body ? JSON.parse(options.body) : null;
    state.calls.push({ url, method, auth, body });

    if (url.endsWith('/api/auth/login') && method === 'POST') {
      if (body?.username === '重名') {
        return Response.json({ code: 409, msg: '存在重复花名' }, { status: 200 });
      }
      if (state.disabled) {
        return Response.json({ code: 403, msg: '该员工账号已被停用' }, { status: 200 });
      }
      if (body?.username !== validAccount || body?.password !== validPassword) {
        return Response.json({ code: 401, msg: '账号或密码错误' }, { status: 200 });
      }
      state.activeJwt = jwt;
      return Response.json({ code: 200, data: { token: jwt, user } });
    }

    if (url.endsWith('/api/auth/me') && method === 'GET') {
      if (!state.activeJwt || auth !== 'Bearer ' + state.activeJwt) {
        return Response.json({ code: 401, msg: 'unauthorized' }, { status: 401 });
      }
      if (state.disabled) {
        return Response.json({ code: 403, msg: 'disabled' }, { status: 403 });
      }
      return Response.json({ code: 200, data: { user } });
    }

    if (url.endsWith('/api/auth/logout') && method === 'POST') {
      state.activeJwt = null;
      return Response.json({ code: 200, data: null });
    }

    if (url.endsWith('/api/open/desktop/models/bootstrap') && method === 'POST') {
      if (!state.activeJwt || auth !== 'Bearer ' + state.activeJwt) {
        return Response.json({ code: 401, msg: 'ACCOUNT_MODEL_LOGIN_REQUIRED' }, { status: 401 });
      }
      if (state.disabled) {
        return Response.json({ code: 403, msg: 'ACCOUNT_MODEL_ACCOUNT_DISABLED' }, { status: 403 });
      }
      return Response.json({
        code: 200,
        data: {
          protocol: 2,
          mode: 'middle-platform-newapi',
          subject: 'zt-user:' + user.userId,
          userId: user.userId,
          flowerName: user.flowerName,
          newApiUsername: user.flowerName,
          newApiProvisioned: provisioned,
          deviceId: body.deviceId,
          revision: state.revision,
          expiresAt: Date.now() + 300000,
          token: newApiKey,
          routes: [
            {
              id: 'm-b04c941c20fc992cff7f867f',
              provider: 'naumi-account-m-b04c941c20fc992cff7f867f',
              group: 'Naumi',
              api: 'openai-completions',
              baseURL: 'https://api.tdhcodex.com/v1',
              wireModel: 'claude-fable-5-2',
              model: {
                id: 'm-b04c941c20fc992cff7f867f',
                name: 'claude fable5.2',
                contextWindow: 1000000,
                maxTokens: 128000,
                input: ['text', 'image'],
                reasoning: true,
              },
            },
            {
              id: 'm-111111111111111111111111',
              provider: 'naumi-account-m-111111111111111111111111',
              group: 'Naumi',
              api: 'openai-completions',
              baseURL: 'https://api.tdhcodex.com/v1',
              wireModel: 'gpt-6.3-astra',
              model: {
                id: 'm-111111111111111111111111',
                name: 'gpt6.3astra',
                contextWindow: 272000,
                maxTokens: 128000,
                input: ['text', 'image'],
                reasoning: true,
              },
            },
          ],
          recovery: {
            version: 1,
            fallback: {
              provider: 'naumi-account-m-b04c941c20fc992cff7f867f',
              model: 'm-b04c941c20fc992cff7f867f',
            },
            retired: [],
          },
        },
      });
    }

    if (url.endsWith('/api/open/v1/models') && method === 'GET') {
      return Response.json({ object: 'list', data: [{ id: 'claude-fable-5-2', object: 'model', naumi_capability: 'CHAT', naumi_credit_cost: 2 }] });
    }
    if (url.endsWith('/api/open/tools/manifest') && method === 'GET') {
      return Response.json({ code: 200, data: { tools: [{ name: 'ops_summary' }] } });
    }

    return new Response('not found', { status: 404 });
  };
  return { state, fetcher };
}

test('middle-platform publicUser normalizes flower-name identity without leaking roles, credits, or tokens', () => {
  const user = publicUser({
    userId: 84,
    username: 'dd_0406',
    flowerName: '无涯',
    nickName: '吕俊桦',
    deptName: '服务中台',
    roleKeys: ['admin'],
    creditBalance: 1000,
    token: 'never-leak',
  });
  assert.deepEqual(user, {
    subject: { type: 'naumi-zt-user-v1', value: '84' },
    userId: 84,
    username: 'dd_0406',
    flowerName: '无涯',
    deptName: '服务中台',
    name: '无涯（吕俊桦）',
    email: '服务中台 · 无涯',
    authMode: 'middle-platform',
  });
  assert(!JSON.stringify(user).includes('never-leak'));
  assert(!JSON.stringify(user).includes('roleKeys'));
  assert(!JSON.stringify(user).includes('creditBalance'));
});

test('middle-platform login encrypts JWT via safeStorage, never writes plaintext, and restores/logs out cleanly', async () => {
  const f = makeFixture();
  const srv = makeMiddlePlatformServer();
  const vault = makeSafeStorage();
  try {
    const runtime = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: vault,
      fetcher: srv.fetcher,
    });
    assert.equal(runtime.status().authMode, 'middle-platform');

    const active = await runtime.login({ account: ' 无涯 ', password: 'fixture-password' });
    assert.equal(active.user.userId, 84);
    assert.equal(active.user.flowerName, '无涯');
    assert.equal(active.user.authMode, 'middle-platform');

    // Verify no plaintext JWT or password anywhere on disk
    const authJson = fs.readFileSync(path.join(f.root, 'naumi-middle-platform-auth.json'), 'utf8');
    assert(!authJson.includes('fixture-jwt-token'));
    assert(!authJson.includes('fixture-password'));
    assert(authJson.includes('"encrypted": true'));

    // Cold-start restore succeeds while server session is valid
    const cold = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: vault,
      fetcher: srv.fetcher,
    });
    const restored = await cold.restore();
    assert.equal(restored.user.userId, 84);
    assert.equal(restored.root, active.root);

    // Logout clears encrypted JWT and retains local profile directory
    const out = await cold.logout();
    assert.equal(out.remoteConfirmed, true);
    assert(!fs.existsSync(path.join(f.root, 'naumi-middle-platform-auth.json')));
    assert(fs.existsSync(active.root));
  } finally {
    f.close();
  }
});

test('middle-platform login maps invalid password, duplicate flower name, disabled account, and unavailable vault', async () => {
  const f = makeFixture();
  const srv = makeMiddlePlatformServer();
  try {
    const noVault = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: makeSafeStorage({ available: false }),
      fetcher: srv.fetcher,
    });
    await assert.rejects(noVault.login({ account: '无涯', password: 'fixture-password' }), /IDENTITY_VAULT_UNAVAILABLE/);

    const runtime = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: makeSafeStorage(),
      fetcher: srv.fetcher,
    });
    await assert.rejects(runtime.login({ account: '无涯', password: 'wrong' }), /IDENTITY_CREDENTIALS_INVALID/);
    await assert.rejects(runtime.login({ account: '重名', password: 'fixture-password' }), /IDENTITY_DUPLICATE_FLOWER_NAME/);
    srv.state.disabled = true;
    await assert.rejects(runtime.login({ account: '无涯', password: 'fixture-password' }), /IDENTITY_ACCOUNT_UNAVAILABLE/);
  } finally {
    f.close();
  }
});

test('AccountModelsSession bootstraps New API routes via middle-platform JWT and enforces revocation and monotonic revision', async () => {
  const f = makeFixture();
  const srv = makeMiddlePlatformServer();
  const vault = makeSafeStorage();
  try {
    const runtime = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: vault,
      fetcher: srv.fetcher,
    });
    await runtime.login({ account: '无涯', password: 'fixture-password' });

    const models = new AccountModelsSession({ identity: () => runtime, fetcher: srv.fetcher });
    const boot = await models.bootstrap({ force: true });
    assert.equal(boot.protocol, 2);
    assert.equal(boot.mode, 'middle-platform-newapi');
    assert.equal(boot.subject, 'zt-user:84');
    assert.equal(boot.routes.length, 2);
    assert.equal(boot.routes[1].wireModel, 'gpt-6.3-astra');
    assert(boot.token.startsWith('sk-'));

    // Monotonic revision rollback rejected
    srv.state.revision = 2;
    await models.bootstrap({ force: true });
    srv.state.revision = 1;
    await assert.rejects(models.bootstrap({ force: true }), /ACCOUNT_MODEL_REVISION_ROLLBACK/);

    // Disabled employee rejected
    srv.state.revision = 3;
    srv.state.disabled = true;
    await assert.rejects(models.bootstrap({ force: true }), /ACCOUNT_MODEL_ACCOUNT_DISABLED/);

    // Revoked JWT rejected
    srv.state.disabled = false;
    srv.state.activeJwt = null;
    await assert.rejects(models.bootstrap({ force: true }), /ACCOUNT_MODEL_LOGIN_REQUIRED/);
  } finally {
    f.close();
  }
});

test('MiddlePlatformSession.connectWithSessionToken binds using middle-platform JWT and platform-edition rejects bundled keys', async () => {
  const f = makeFixture();
  const srv = makeMiddlePlatformServer();
  const vault = makeSafeStorage();
  try {
    const runtime = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: vault,
      fetcher: srv.fetcher,
    });
    await runtime.login({ account: '无涯', password: 'fixture-password' });

    const mp = new MiddlePlatformSession({ home: path.join(f.root, 'home'), safeStorage: vault, fetcher: srv.fetcher });
    const st = await mp.connectWithSessionToken(MIDDLE_PLATFORM_IDENTITY_ORIGIN, runtime.client.getToken(), { autoSync: false });
    assert.equal(st.connected, true);
    assert.equal(st.authType, 'sso');
    assert.equal(st.origin, MIDDLE_PLATFORM_IDENTITY_ORIGIN);

    // platform-edition validates keyless middle-platform-models manifest and rejects bundled-models.json
    const staged = path.join(f.root, 'staged');
    fs.mkdirSync(path.join(staged, 'defaults'), { recursive: true });
    const manifest = {
      edition: platformEdition.modelsEdition,
      personalCredentials: false,
      accountModels: { required: true, authority: 'middle-platform', origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN },
      modelControl: platformEdition.modelsControl,
    };
    assert.equal(platformEdition.isMiddlePlatformModelsEdition(manifest, staged), true);
    fs.writeFileSync(path.join(staged, 'defaults', 'bundled-models.json'), '{}');
    assert.throws(() => platformEdition.isMiddlePlatformModelsEdition(manifest, staged), /MIDDLE_PLATFORM_MODELS_MANIFEST_INVALID/);
  } finally {
    f.close();
  }
});

test('legacy 47 workspace migrates cleanly to middle-platform on confirmation and rolls back auth on rejection', async () => {
  const f = makeFixture();
  const srv = makeMiddlePlatformServer();
  const vault = makeSafeStorage();
  const legacyHome = path.join(f.root, 'legacy-dsh');
  fs.mkdirSync(legacyHome, { recursive: true });
  fs.writeFileSync(path.join(legacyHome, 'naumi-legacy-owner.json'), JSON.stringify({
    version: 1,
    origin: 'https://47.105.59.142',
    subject: { type: 'naumi-email-v1', value: 'admin@admin.com' },
  }));
  try {
    const runtime = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      legacyHome,
      authMode: 'middle-platform',
      safeStorage: vault,
      fetcher: srv.fetcher,
    });
    assert.equal(runtime.status().legacyClaimRequired, true);

    // Without claimLocal confirmation: throws CLAIM_REQUIRED and rolls back saved auth token
    await assert.rejects(
      runtime.login({ account: '无涯', password: 'fixture-password', claimLocal: false }),
      /IDENTITY_LOCAL_CLAIM_REQUIRED/,
    );
    assert.equal(fs.existsSync(path.join(f.root, 'naumi-middle-platform-auth.json')), false);

    // With claimLocal: true: rebinds legacy owner to middle-platform account cleanly
    const active = await runtime.login({ account: '无涯', password: 'fixture-password', claimLocal: true });
    assert.equal(active.user.userId, 84);
    assert.equal(runtime.status().legacyClaimRequired, false);
    const rebound = JSON.parse(fs.readFileSync(path.join(legacyHome, 'naumi-legacy-owner.json'), 'utf8'));
    assert.equal(rebound.origin, MIDDLE_PLATFORM_IDENTITY_ORIGIN);
    assert.deepEqual(rebound.subject, { type: 'naumi-zt-user-v1', value: '84' });
  } finally {
    f.close();
  }
});

test('middle-platform edition disables legacy connect.html entrypoints and never traps logged-in users', () => {
  const { legacyEnterpriseConnectionAllowed } = require('../app/enterprise-defaults.cjs');
  assert.equal(legacyEnterpriseConnectionAllowed({ isolated: true, middlePlatformModels: false, authMode: 'canvas' }), true);
  assert.equal(legacyEnterpriseConnectionAllowed({ isolated: true, middlePlatformModels: false, authMode: '' }), true);
  assert.equal(legacyEnterpriseConnectionAllowed({ isolated: true, middlePlatformModels: true, authMode: '' }), false);
  assert.equal(legacyEnterpriseConnectionAllowed({ isolated: true, middlePlatformModels: false, authMode: 'middle-platform' }), false);
  assert.equal(legacyEnterpriseConnectionAllowed({ isolated: false, middlePlatformModels: false, authMode: 'canvas' }), false);

  // Verify preload.cjs dynamically hides connectionSettings only when --naumi-middle-platform is passed
  const vm = require('node:vm');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '../app/preload.cjs'), 'utf8');
  function loadPreload(argv) {
    const exposed = {};
    const mockElectron = {
      contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
      ipcRenderer: { invoke: async () => null, on: () => {}, removeListener: () => {} },
      webUtils: { getPathForFile: () => '' },
    };
    const sandbox = {
      require: id => (id === 'electron' ? mockElectron : require(id)),
      process: { argv },
      console,
    };
    vm.runInNewContext(preloadSrc, sandbox, { filename: 'preload.cjs' });
    return exposed.naumiDesktop;
  }
  const mpDesktop = loadPreload(['electron', '--naumi-desktop-version=0.4.30', '--naumi-middle-platform']);
  assert.equal('connectionSettings' in mpDesktop, false);
  const legacyDesktop = loadPreload(['electron', '--naumi-desktop-version=0.4.30']);
  assert.equal(typeof legacyDesktop.connectionSettings, 'function');

  // Verify main.cjs, startup.js and connect.js wiring
  const mainSrc = fs.readFileSync(path.join(__dirname, '../app/main.cjs'), 'utf8');
  assert(mainSrc.includes("...middlePlatformModels?['--naumi-middle-platform']:[]"));
  assert(mainSrc.includes("if(!legacyEnterpriseConnection())return {available:false,canResume};"));
  assert(mainSrc.includes("if(!legacyEnterpriseConnection())return {ok:false,error:'WORKSPACE_SETTINGS_UNAVAILABLE'};"));
  assert(mainSrc.includes("middlePlatformModels?'identity.html':'connect.html'"));
  assert(mainSrc.includes('void showStartup().then(()=>boot());'));

  const startupSrc = fs.readFileSync(path.join(__dirname, '../app/startup.js'), 'utf8');
  assert(startupSrc.includes('if(error&&window.naumiDesktop.connectionSettings)'));

  const connectSrc = fs.readFileSync(path.join(__dirname, '../app/connect.js'), 'utf8');
  assert(connectSrc.includes('if(!state.available&&state.canResume){void window.naumiDesktop.resumeWorkspace();return;}'));
  assert(connectSrc.includes('back.hidden=!(state.configured||state.canResume);'));
});

test('middle-platform auth & models decouple 1h refresh from 5m TTL, survive 24h outage with DPAPI cold-start cache, and immediately revoke on 401/403', async () => {
  const f = makeFixture();
  const vault = makeSafeStorage();
  let now = Date.UTC(2026, 11, 16, 2, 0, 0);
  let outage = false;
  let forceAuthStatus = null;
  let meCalls = 0;
  let bootCalls = 0;
  let serverTtlMs = 300_000; // Middle platform still returns 5-min expiresAt
  const baseSrv = makeMiddlePlatformServer();

  const fetcher = async (url, options = {}) => {
    if (url.endsWith('/api/auth/me')) {
      meCalls++;
      if (forceAuthStatus) return Response.json({ code: forceAuthStatus, msg: 'revoked' }, { status: forceAuthStatus });
      if (outage) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }
    if (url.endsWith('/api/open/desktop/models/bootstrap')) {
      bootCalls++;
      if (forceAuthStatus) return Response.json({ code: forceAuthStatus, msg: 'ACCOUNT_MODEL_LOGIN_REQUIRED' }, { status: forceAuthStatus });
      if (outage) return new Response('gateway down', { status: 502 });
      const orig = await baseSrv.fetcher(url, options);
      const parsed = await orig.json();
      if (parsed?.data) parsed.data.expiresAt = now + serverTtlMs;
      return Response.json(parsed, { status: orig.status });
    }
    return baseSrv.fetcher(url, options);
  };

  try {
    const rt = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: vault,
      fetcher,
    });
    // Inject deterministic clock into MiddlePlatformIdentitySession via use()
    const active = await rt.login({ account: '无涯', password: 'fixture-password' });
    rt.client.clock = () => now;
    // Save fresh verifiedAt under test clock
    await rt.client.inspect();

    const expiredCallbacks = [];
    const session = new AccountModelsSession({
      identity: () => rt,
      clock: () => now,
      fetcher,
      safeStorage: vault,
      onAuthExpired: code => expiredCallbacks.push(code),
      retryDelays: [5],
    });

    // 1. Initial bootstrap succeeds, writes DPAPI cache with long-lived persistent grace and no plaintext API key
    const first = await session.bootstrap({ force: true, allowGraceFallback: true });
    assert.equal(bootCalls, 1);
    assert.equal(first.nextRefreshAt, now + 60 * 60 * 1000);
    assert.equal(first.persistent, true);
    assert.equal(first.graceUntil, now + MP_OUTAGE_GRACE_MS);
    const cacheFile = path.join(active.root, 'account-models-cache.vault');
    assert(fs.existsSync(cacheFile));
    const cacheRaw = fs.readFileSync(cacheFile, 'utf8');
    assert(cacheRaw.includes('"encrypted": true'));
    assert(!cacheRaw.includes('sk-fixture'));

    // 2. Over the next 50 minutes (past the 5m server expiresAt!), bootstrap() makes 0 network calls
    now += 50 * 60 * 1000;
    const cached = await session.bootstrap();
    assert.equal(bootCalls, 1);
    assert.equal(cached.token, first.token);

    // 3. After 61 minutes, middle platform goes down -> falls back to grace cache & respects 5m cooldown
    now += 15 * 60 * 1000; // +65m total
    outage = true;
    const duringOutage = await session.bootstrap();
    assert.equal(bootCalls, 3); // 1 initial + 1 retry
    assert.equal(duringOutage.token, first.token);
    // Calling again 1 minute later hits cooldown -> 0 network calls!
    now += 60 * 1000;
    await session.bootstrap();
    assert.equal(bootCalls, 3);

    // 4. Cold start while middle platform is completely down (within 24h) -> recovers from DPAPI cache!
    const coldSession = new MiddlePlatformIdentitySession({
      origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      userData: f.root,
      safeStorage: vault,
      fetcher,
      clock: () => now,
    });
    const offlineUser = await coldSession.inspect();
    assert.equal(offlineUser.userId, 84);

    const coldModels = new AccountModelsSession({
      identity: () => rt,
      clock: () => now,
      fetcher,
      safeStorage: vault,
      onAuthExpired: code => expiredCallbacks.push(code),
      retryDelays: [5],
    });
    const offlineModels = await coldModels.bootstrap({ force: true, allowGraceFallback: true });
    assert.equal(offlineModels.token, first.token);
    assert.equal(offlineModels.stale, true);
    assert.deepEqual(expiredCallbacks, []); // outage must NEVER fire onAuthExpired

    // 5. Server returns 24h expiresAt when back online -> accepted cleanly
    outage = false;
    serverTtlMs = 24 * 60 * 60 * 1000;
    const recovered = await coldModels.bootstrap({ force: true, allowGraceFallback: true });
    assert.equal(recovered.expiresAt, now + 24 * 60 * 60 * 1000);
    assert.equal(recovered.stale, undefined);
    assert.equal(recovered.nextRefreshAt,now+3600000);
    const before=bootCalls;
    now+=65*60000;
    await coldModels.bootstrap();
    assert.equal(bootCalls,before+1);

    // 6. Explicit 401/403 revocation IMMEDIATELY wipes DPAPI caches, fires onAuthExpired, and never falls back to offline cache
    forceAuthStatus = 403;
    await assert.rejects(coldSession.inspect(), /IDENTITY_ACCOUNT_UNAVAILABLE/);
    assert.equal(fs.existsSync(path.join(f.root, 'naumi-middle-platform-auth.json')), false);
    // Re-seed token to test models 403 & 401 wipe independently
    forceAuthStatus = null;
    await rt.client.login({ account: '无涯', password: 'fixture-password' });
    forceAuthStatus = 403;
    await assert.rejects(coldModels.bootstrap({ force: true, allowGraceFallback: true }), /ACCOUNT_MODEL_ACCOUNT_DISABLED/);
    assert.equal(fs.existsSync(cacheFile), false);
    assert.deepEqual(expiredCallbacks, ['ACCOUNT_MODEL_ACCOUNT_DISABLED']);
    forceAuthStatus = 401;
    await assert.rejects(coldModels.bootstrap({ force: true, allowGraceFallback: true }), /ACCOUNT_MODEL_LOGIN_REQUIRED/);
    assert.deepEqual(expiredCallbacks, ['ACCOUNT_MODEL_ACCOUNT_DISABLED', 'ACCOUNT_MODEL_LOGIN_REQUIRED']);

    // 7. Long-lived persistence: survives 30-day middle-platform outage (no 7-day hard cliff),
    // while non-JSON proxy/Cloudflare 403 HTML pages NEVER wipe caches or fire onAuthExpired!
    forceAuthStatus = null;
    await rt.client.login({ account: '无涯', password: 'fixture-password' });
    rt.client.clock = () => now;
    await rt.client.inspect();
    await coldModels.bootstrap({ force: true, allowGraceFallback: true });
    expiredCallbacks.length = 0;

    // 7a. Cloudflare / proxy HTML 403 must be treated as transient outage, never revocation
    const html403Fetcher = async () => new Response('<html><body>Cloudflare Access Denied</body></html>', {
      status: 403,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    const wafIdentity = new MiddlePlatformIdentitySession({
      origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      userData: f.root,
      safeStorage: vault,
      fetcher: html403Fetcher,
      clock: () => now,
    });
    assert.equal((await wafIdentity.inspect()).userId, 84);
    assert.equal(fs.existsSync(path.join(f.root, 'naumi-middle-platform-auth.json')), true);

    const wafModels = new AccountModelsSession({
      identity: () => rt,
      clock: () => now,
      fetcher: html403Fetcher,
      safeStorage: vault,
      onAuthExpired: code => expiredCallbacks.push(code),
      retryDelays: [5],
    });
    const wafFallback = await wafModels.bootstrap({ force: true, allowGraceFallback: true });
    assert.equal(wafFallback.token, first.token);
    assert.equal(wafFallback.stale, true);
    assert.equal(fs.existsSync(cacheFile), true);
    assert.deepEqual(expiredCallbacks, []);

    // 7b. 30-day outage -> still recovers cleanly for logged-in employee (long-lived api.tdhcodex.com token)
    now += 30 * 24 * 60 * 60 * 1000;
    outage = true;
    const day30Identity = new MiddlePlatformIdentitySession({
      origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      userData: f.root,
      safeStorage: vault,
      fetcher,
      clock: () => now,
    });
    assert.equal((await day30Identity.inspect()).userId, 84);
    let fastBootAttempts = 0;
    const day30Models = new AccountModelsSession({
      identity: () => rt,
      clock: () => now,
      fetcher: async () => {
        fastBootAttempts++;
        return new Response('bad gateway', { status: 502 });
      },
      safeStorage: vault,
      retryDelays: [5000],
      fastBootTimeoutMs: 50,
    });
    const day30Payload = await day30Models.bootstrap({ force: true, allowGraceFallback: true, fastFallback: true });
    assert.equal(day30Payload.stale, true);
    assert.equal(day30Payload.token, first.token);
    assert.equal(fastBootAttempts, 1, 'fastFallback with cached config skips retries for instant cold start');

    // 7c. Explicit finite grace options still enforce fail-closed when configured
    const finiteIdentity = new MiddlePlatformIdentitySession({
      origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      userData: f.root,
      safeStorage: vault,
      fetcher,
      clock: () => now,
      offlineGraceMs: 7 * 24 * 60 * 60 * 1000,
    });
    await assert.rejects(finiteIdentity.inspect(), /IDENTITY_UNAVAILABLE/);
    const finiteModels = new AccountModelsSession({
      identity: () => rt,
      clock: () => now,
      fetcher,
      safeStorage: vault,
      retryDelays: [5],
      mpOutageGraceMs: 7 * 24 * 60 * 60 * 1000,
    });
    await assert.rejects(finiteModels.bootstrap({ force: true, allowGraceFallback: true }), /ACCOUNT_MODEL_UNAVAILABLE/);
  } finally {
    f.close();
  }
});

test('Guests.syncMiddlePlatformSSO injects zt_token strictly on exact middle-platform origin, respects manual logout, and clears on reset', async () => {
  const vm = require('node:vm');
  const cleared = [];
  const mockElectron = {
    session: {
      fromPartition: partition => ({
        clearStorageData: async opts => { cleared.push({ partition, opts }); },
        cookies: { flushStore: async () => {} },
      }),
    },
  };
  const guestsSrc = fs.readFileSync(path.join(__dirname, '../app/guests.cjs'), 'utf8');
  const mod = { exports: {} };
  vm.runInNewContext(guestsSrc, {
    require: id => (id === 'electron' ? mockElectron : id.startsWith('./') ? require(path.join(__dirname, '../app', id)) : require(id)),
    module: mod,
    exports: mod.exports,
    URL,
    Map,
    Set,
    JSON,
    Date,
    setTimeout,
    clearTimeout,
    Promise,
  }, { filename: 'guests.cjs' });
  const { Guests } = mod.exports;

  const token = 'eyJhbGciOiJIUzI1NiJ9.browser-sso-jwt.sig';
  const guests = new Guests({
    hostURL: 'http://127.0.0.1:3080',
    account: 'identity-test',
    middlePlatformAuth: () => ({ origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN, token }),
  });

  // 1. Foreign origin must NEVER execute JS or receive token
  let foreignCalls = 0;
  for (const foreignUrl of ['https://baidu.com/', 'https://zt.naumi.top.evil.example/login']) {
    const ok = await guests.syncMiddlePlatformSSO({
      partition: 'persist:p1',
      guest: {
        isDestroyed: () => false,
        getURL: () => foreignUrl,
        executeJavaScript: async () => { foreignCalls++; return 'updated'; },
        loadURL: async () => {},
        reload: () => {},
      },
    });
    assert.equal(ok, false);
  }
  assert.equal(foreignCalls, 0);

  const transient=new Guests({hostURL:'http://127.0.0.1:3080',middlePlatformAuth:()=>({origin:MIDDLE_PLATFORM_IDENTITY_ORIGIN,token})});
  let attempts=0;
  const entry={partition:'transient',guest:{getURL:()=>MIDDLE_PLATFORM_IDENTITY_ORIGIN+'/',isDestroyed:()=>false,
    executeJavaScript:async()=>++attempts===1?'mismatch':'updated',reload(){}}};
  assert.equal(await transient.syncMiddlePlatformSSO(entry),false);
  assert.equal(await transient.syncMiddlePlatformSSO(entry),true);
  assert.equal(attempts,2);

  // 2. Exact origin /login injects zt_token and navigates to /
  const store = new Map();
  let loadedUrl = null;
  let reloads = 0;
  const runInPage = (url) => async (code) => {
    const u = new URL(url);
    return vm.runInNewContext(code, {
      location: { origin: u.origin, pathname: u.pathname },
      localStorage: {
        getItem: k => store.get(k) ?? null,
        setItem: (k, v) => { store.set(k, String(v)); },
      },
    });
  };
  const syncedLogin = await guests.syncMiddlePlatformSSO({
    partition: 'persist:p1',
    guest: {
      isDestroyed: () => false,
      getURL: () => 'https://zt.naumi.top/login',
      executeJavaScript: runInPage('https://zt.naumi.top/login'),
      loadURL: async u => { loadedUrl = u; },
      reload: () => { reloads++; },
    },
  });
  assert.equal(syncedLogin, true);
  assert.equal(store.get('zt_token'), token);
  assert.equal(loadedUrl, 'https://zt.naumi.top/');
  assert.equal(reloads, 0);

  // 3. Respects manual webpage logout (same partition + token does not re-inject)
  store.clear();
  const resync = await guests.syncMiddlePlatformSSO({
    partition: 'persist:p1',
    guest: {
      isDestroyed: () => false,
      getURL: () => 'https://zt.naumi.top/login',
      executeJavaScript: runInPage('https://zt.naumi.top/login'),
      loadURL: async () => { assert.fail('must not loop re-login'); },
      reload: () => { assert.fail('must not reload'); },
    },
  });
  assert.equal(resync, false);
  assert.equal(store.get('zt_token'), undefined);

  // 4. Different partition on /dashboard injects and reloads once
  const store2 = new Map();
  const syncedDash = await guests.syncMiddlePlatformSSO({
    partition: 'persist:p2',
    guest: {
      isDestroyed: () => false,
      getURL: () => 'https://zt.naumi.top/dashboard',
      executeJavaScript: async code => {
        const u = new URL('https://zt.naumi.top/dashboard');
        return vm.runInNewContext(code, {
          location: { origin: u.origin, pathname: u.pathname },
          localStorage: { getItem: k => store2.get(k) ?? null, setItem: (k, v) => store2.set(k, String(v)) },
        });
      },
      loadURL: async () => {},
      reload: () => { reloads++; },
    },
  });
  assert.equal(syncedDash, true);
  assert.equal(store2.get('zt_token'), token);
  assert.equal(reloads, 1);

  // 5. Logout/reset clears localStorage strictly for zt.naumi.top across synced partitions
  await guests.reset({ hostURL: 'http://127.0.0.1:3080', account: 'signed-out-1' });
  assert.equal(cleared.length, 2);
  assert.deepEqual(
    cleared.map(x => [x.partition, x.opts.origin, Array.from(x.opts.storages)]),
    [
      ['persist:p1', 'https://zt.naumi.top', ['localstorage']],
      ['persist:p2', 'https://zt.naumi.top', ['localstorage']],
    ],
  );
  assert.equal(guests.syncedMiddlePlatform.size, 0);
});

async function damagedAccount(t){
 const fixture=makeFixture();t.after(()=>fixture.close());
 const server=makeMiddlePlatformServer(),vault=makeSafeStorage();
 const runtime=new IdentityRuntime({userData:fixture.root,managedOrigin:MIDDLE_PLATFORM_IDENTITY_ORIGIN,
  authMode:'middle-platform',safeStorage:vault,fetcher:server.fetcher});
 const active=await runtime.login({account:'无涯',password:'fixture-password'});
 const file=path.join(active.root,'account-models-managed.json');
 const models=(fetcher=server.fetcher)=>new AccountModelsSession({identity:()=>runtime,safeStorage:vault,fetcher,retryDelays:[]});
 const boot=(fetcher)=>models(fetcher).bootstrap({force:true,allowGraceFallback:true});
 const first=await boot();
 return {file,server,boot,first,active,marker:JSON.parse(fs.readFileSync(file))};
}

for(const [name,damage] of [
 ['empty',()=>''],['torn',()=>'{"version":1,'],['bom',m=>'\uFEFF'+JSON.stringify(m)],
 ['partial',m=>JSON.stringify({...m,deviceId:null})],
 ['old-format',m=>JSON.stringify({...m,version:0})],
 ['legacy-in-canonical',()=>JSON.stringify({version:1,origin:'https://47.105.59.142',subject:'legacy@example.test',deviceId:'c'.repeat(64),revision:82})]
])test('online bootstrap repairs '+name+' marker and retains owner device and original bytes',async t=>{
 const {file,boot,marker,first}=await damagedAccount(t);
 const original=damage(marker);fs.writeFileSync(file,original);
 const recovered=await boot();
 assert.equal(recovered.deviceId,first.deviceId);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),marker);
 const backups=fs.readdirSync(path.dirname(file)).filter(x=>x.startsWith('account-models-managed.recovery-'));
 assert.equal(backups.length,1);
 assert.equal(fs.readFileSync(path.join(path.dirname(file),backups[0]),'utf8'),original);
 await boot();assert.equal(fs.readdirSync(path.dirname(file)).filter(x=>x.startsWith('account-models-managed.recovery-')).length,1);
});

test('state repair requires online authority and exact matching account, never reuses offline cache',async t=>{
 const {file,boot,marker}=await damagedAccount(t);
 fs.writeFileSync(file,'{');
 await assert.rejects(boot(async()=>new Response('',{status:503})),/ACCOUNT_MODEL_UNAVAILABLE/);
 assert.equal(fs.readFileSync(file,'utf8'),'{');
 await assert.rejects(boot(async()=>new Response('<html>WAF 403</html>',{status:403,headers:{'content-type':'text/html'}})),/ACCOUNT_MODEL_UNAVAILABLE/);
 assert.equal(fs.readFileSync(file,'utf8'),'{');
 await assert.rejects(boot(async()=>Response.json({code:403,msg:'ACCOUNT_MODEL_ACCOUNT_DISABLED'},{status:403})),/ACCOUNT_MODEL_ACCOUNT_DISABLED/);
 assert.equal(fs.readFileSync(file,'utf8'),'{');
 for(const x of [{...marker,subject:'zt-user:123'},{...marker,origin:'https://foreign.invalid'},{...marker,version:3}]){
  fs.writeFileSync(file,JSON.stringify(x));
  await assert.rejects(boot(),/ACCOUNT_MODEL_STATE_INVALID/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),x);
 }
});

test('MiddlePlatformRealtimeClient dispatches MODELS_UPDATED push events to onModelsUpdated callback', async () => {
 const { MiddlePlatformRealtimeClient } = require('../app/middle-platform-realtime.cjs');
 const received = [];
 let socketInstance = null;
 class FakeWS {
  constructor(url) {
   this.url = url;
   this.readyState = 1;
   this.listeners = new Map();
   socketInstance = this;
  }
  addEventListener(type, fn) {
   this.listeners.set(type, fn);
  }
  emit(type, ev) {
   this.listeners.get(type)?.(ev);
  }
  send() {}
  close() { this.readyState = 3; }
 }
 const client = new MiddlePlatformRealtimeClient({
  getAuth: () => ({ origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN, token: 'jwt-1' }),
  deviceId: 'a'.repeat(64),
  WebSocketImpl: FakeWS,
  onModelsUpdated: data => received.push(data),
 });
 client.start();
 assert(socketInstance);
 socketInstance.emit('message', {
  data: JSON.stringify({ type: 'MODELS_UPDATED', data: { catalogRevision: 7, reason: 'tdhcodex-sync' } }),
 });
 client.stop();
 assert.deepEqual(received, [{ catalogRevision: 7, reason: 'tdhcodex-sync' }]);
});

test('desktop bridge /models/bootstrap always enables grace fallback during middle-platform outages and supports cachedOnly', async t => {
 const { startBridge } = require('../app/tools.cjs');
 const fixture = makeFixture();
 t.after(() => fixture.close());
 const vault = makeSafeStorage();
 const server = makeMiddlePlatformServer();
 let outage = false;
 let networkCalls = 0;
 const fetcher = async (url, opts) => {
  if (url.endsWith('/api/open/desktop/models/bootstrap')) {
   networkCalls++;
   if (outage) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  }
  return server.fetcher(url, opts);
 };
 const runtime = new IdentityRuntime({
  userData: fixture.root,
  managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
  authMode: 'middle-platform',
  safeStorage: vault,
  fetcher,
 });
 await runtime.login({ account: '无涯', password: 'fixture-password' });
 const models = new AccountModelsSession({
  identity: () => runtime,
  safeStorage: vault,
  fetcher,
  retryDelays: [],
 });
 const first = await models.bootstrap({ force: true, allowGraceFallback: true });
 assert.equal(networkCalls, 1);

 const home = path.join(fixture.root, 'home');
 const bridge = await startBridge({ home, guests: null, window: null, accountModels: models });
 t.after(() => bridge.close());
 const desc = JSON.parse(fs.readFileSync(path.join(home, 'naumi-desktop-bridge.json'), 'utf8'));

 // 1. cachedOnly returns in-memory model config with 0 network calls
 const rCached = await fetch(`http://127.0.0.1:${desc.port}/models/bootstrap`, {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + desc.token, 'Content-Type': 'application/json' },
  body: JSON.stringify({ cachedOnly: true, force: false }),
 });
 assert.equal(rCached.status, 200);
 const jCached = await rCached.json();
 assert.equal(jCached.ok, true);
 assert.equal(jCached.data.token, first.token);
 assert.equal(networkCalls, 1);

 // 2. Even when middle platform goes completely offline, forced bridge refresh falls back cleanly (HTTP 200)
 outage = true;
 const rOutage = await fetch(`http://127.0.0.1:${desc.port}/models/bootstrap`, {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + desc.token },
 });
 assert.equal(rOutage.status, 200);
 const jOutage = await rOutage.json();
 assert.equal(jOutage.ok, true);
 assert.equal(jOutage.data.token, first.token);
 assert.equal(jOutage.data.stale, true);
 assert.equal(networkCalls, 2);
});
test('repair rejects directory, owner drift, revision regression and concurrent change',async t=>{
 const {file,boot,marker,server,active}=await damagedAccount(t);
 fs.writeFileSync(file,JSON.stringify({...marker,deviceId:'',revision:50}));
 await assert.rejects(boot(),/ACCOUNT_MODEL_REVISION_ROLLBACK/);
 fs.writeFileSync(file,'{');
 await assert.rejects(boot(async(...args)=>{fs.writeFileSync(file,'concurrent');return server.fetcher(...args)}),/ACCOUNT_MODEL_STATE_INVALID/);
 assert.equal(fs.readFileSync(file,'utf8'),'concurrent');
 fs.unlinkSync(file);fs.mkdirSync(file);
 await assert.rejects(boot(),/ACCOUNT_MODEL_STATE_INVALID/);
 fs.rmdirSync(file);fs.writeFileSync(file,'{');
 fs.writeFileSync(path.join(active.root,'identity-owner.json'),'{}');
 await assert.rejects(boot(),/ACCOUNT_MODEL_STATE_INVALID/);
 assert.equal(fs.readFileSync(file,'utf8'),'{');
});

test('middle-platform DingTalk MFA login encrypts trusted deviceToken, strips challengeId from public state, and bypasses MFA on next login', async t => {
 const { MP_DEVICE_FILE } = require('../app/identity.cjs');
 const { scanRuntimeInventory } = await import('../scripts/prepare-runtime.mjs');
 const fixture = makeFixture();
 t.after(() => fixture.close());
 const vault = makeSafeStorage();
 const user = { userId: 108, username: 'qingfeng', flowerName: '清风', nickName: '清风', deptName: '运营部' };
 const secretChallenge = 'mfa-ch-secret-0123456789abcdef';
 const trustedDeviceToken = 'dt-trusted-0123456789abcdefghijklmnopqrstuvwxyz';
 const jwt = 'eyJhbGciOiJIUzI1NiJ9.mfa-jwt-token.sig';
 const calls = [];

 const fetcher = async (url, options = {}) => {
  const method = options.method || 'GET';
  const body = options.body ? JSON.parse(options.body) : null;
  calls.push({ url, method, body });
  if (url.endsWith('/api/auth/login') && method === 'POST') {
   if (body?.username !== '清风' || body?.password !== 'fixture-password') {
    return Response.json({ code: 401, msg: '账号或密码错误，还剩 4 次机会' });
   }
   if (body?.deviceToken === trustedDeviceToken) {
    return Response.json({ code: 200, data: { token: jwt, user } });
   }
   return Response.json({
    code: 200,
    data: {
     mfaRequired: true,
     challengeId: secretChallenge,
     expiresInSeconds: 300,
     resendCooldownSeconds: 60,
     trustDays: 7,
     maskedTarget: '钉钉工作通知（清风）',
     reason: '高权限角色新设备登录需完成钉钉安全验证',
    },
   });
  }
  if (url.endsWith('/api/auth/login/mfa-verify') && method === 'POST') {
   assert.equal(body.challengeId, secretChallenge);
   assert.equal(body.code, '482910');
   assert.equal(body.trustDevice, true);
   return Response.json({ code: 200, data: { token: jwt, user, deviceToken: trustedDeviceToken } });
  }
  if (url.endsWith('/api/auth/logout') && method === 'POST') {
   return Response.json({ code: 200, data: null });
  }
  return new Response('not found', { status: 404 });
 };

 const runtime = new IdentityRuntime({
  userData: fixture.root,
  managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
  authMode: 'middle-platform',
  safeStorage: vault,
  fetcher,
 });

 // Step 1: password succeeds and triggers MFA challenge without leaking challengeId
 let mfaErr = null;
 try {
  await runtime.login({ account: '清风', password: 'fixture-password' });
 } catch (err) {
  mfaErr = err;
 }
 assert(mfaErr, 'expected MFA challenge');
 assert.equal(mfaErr.message, 'IDENTITY_MFA_REQUIRED');
 assert.equal(mfaErr.mfa.maskedTarget, '钉钉工作通知（清风）');
 assert.equal(mfaErr.mfa.trustDays, 7);
 assert.equal(Object.hasOwn(mfaErr.mfa, 'challengeId'), false);
 assert.equal(runtime.active, null);
 const status = runtime.status();
 assert.equal(status.pendingMfa.maskedTarget, '钉钉工作通知（清风）');
 assert.equal(Object.hasOwn(status.pendingMfa, 'challengeId'), false);

 // Step 2: verify 6-digit OTP completes sign-in and stores encrypted deviceToken
 const active = await runtime.verifyMfa({ code: '482910', trustDevice: true });
 assert.equal(active.user.userId, 108);
 assert.equal(active.user.flowerName, '清风');
 assert.equal(runtime.status().pendingMfa, null);

 // Verify vault file is encrypted, excluded from packaging, and no plaintext secret exists on disk
 const deviceVaultPath = path.join(fixture.root, MP_DEVICE_FILE);
 assert(fs.existsSync(deviceVaultPath));
 assert.throws(() => scanRuntimeInventory([{ path: MP_DEVICE_FILE }]), /RUNTIME_PRIVATE_FILE/);
 const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(x => x.isDirectory() ? walk(path.join(dir, x.name)) : [path.join(dir, x.name)]);
 for (const file of walk(fixture.root)) {
  const raw = fs.readFileSync(file, 'utf8');
  assert(!raw.includes(jwt), `plaintext jwt in ${file}`);
  assert(!raw.includes(trustedDeviceToken), `plaintext deviceToken in ${file}`);
  assert(!raw.includes(secretChallenge), `plaintext challengeId in ${file}`);
  assert(!raw.includes('fixture-password'), `plaintext password in ${file}`);
 }

 // Step 3: logout retains trusted device vault; next login on same device bypasses MFA automatically
 await runtime.logout();
 assert(fs.existsSync(deviceVaultPath));
 const nextRuntime = new IdentityRuntime({
  userData: fixture.root,
  managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
  authMode: 'middle-platform',
  safeStorage: vault,
  fetcher,
 });
 const secondActive = await nextRuntime.login({ account: '清风', password: 'fixture-password' });
 assert.equal(secondActive.user.userId, 108);
 const secondLoginCall = calls.filter(c => c.url.endsWith('/api/auth/login'))[1];
 assert.equal(secondLoginCall.body.deviceToken, trustedDeviceToken);
});

test('middle-platform MFA handles format validation, wrong code retries, resend cooldown, 5-try lockout, and cancel', async t => {
 const fixture = makeFixture();
 t.after(() => fixture.close());
 const vault = makeSafeStorage();
 let verifyCalls = 0;
 let resendCalls = 0;
 const fetcher = async (url, options = {}) => {
  const body = options.body ? JSON.parse(options.body) : null;
  if (url.endsWith('/api/auth/login')) {
   return Response.json({
    code: 200,
    data: { mfaRequired: true, challengeId: 'ch-retry-1', expiresInSeconds: 300, resendCooldownSeconds: 60, trustDays: 30, maskedTarget: '钉钉工作通知（测试）' },
   });
  }
  if (url.endsWith('/api/auth/login/mfa-verify')) {
   verifyCalls++;
   if (verifyCalls === 1) {
    return Response.json({ code: 401, msg: '钉钉验证码不正确，还剩 4 次机会' });
   }
   return Response.json({ code: 401, msg: '验证码连续错误次数过多，请返回重新输入账号密码' });
  }
  if (url.endsWith('/api/auth/login/mfa-resend')) {
   resendCalls++;
   assert.equal(body.challengeId, 'ch-retry-1');
   if (resendCalls === 1) {
    return Response.json({ code: 200, data: { expiresInSeconds: 300, resendCooldownSeconds: 60 } });
   }
   return Response.json({ code: 429, msg: '发送过于频繁，请 45 秒后再试', data: { retryAfterSeconds: 45 } });
  }
  return new Response('not found', { status: 404 });
 };

 const runtime = new IdentityRuntime({
  userData: fixture.root,
  managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
  authMode: 'middle-platform',
  safeStorage: vault,
  fetcher,
 });
 await assert.rejects(runtime.login({ account: '测试', password: 'pw' }), /IDENTITY_MFA_REQUIRED/);

 // Non-6-digit code fails locally without hitting network
 await assert.rejects(runtime.verifyMfa({ code: '12ab' }), /IDENTITY_MFA_CODE_INVALID/);
 assert.equal(verifyCalls, 0);
 assert(runtime.status().pendingMfa);

 // First wrong OTP keeps pendingMfa alive and returns sanitized detail
 await assert.rejects(runtime.verifyMfa({ code: '000000' }), err => {
  assert.equal(err.message, 'IDENTITY_MFA_INVALID');
  assert.equal(err.detail, '钉钉验证码不正确，还剩 4 次机会');
  assert.notEqual(err.mfaSessionExpired, true);
  return true;
 });
 assert(runtime.status().pendingMfa);

 // Resend succeeds, then 429 maps retryAfterSeconds
 const resent = await runtime.resendMfa();
 assert.equal(resent.mfa.resendCooldownSeconds, 60);
 await assert.rejects(runtime.resendMfa(), err => {
  assert.equal(err.message, 'IDENTITY_RATE_LIMITED');
  assert.equal(err.retryAfterSeconds, 45);
  return true;
 });

 // Exhausted attempts clears pendingMfa and sets mfaSessionExpired
 await assert.rejects(runtime.verifyMfa({ code: '111111' }), err => {
  assert.equal(err.message, 'IDENTITY_MFA_EXPIRED');
  assert.equal(err.mfaSessionExpired, true);
  return true;
 });
 assert.equal(runtime.status().pendingMfa, null);

 // Fresh MFA followed by cancel clears pendingMfa
 await assert.rejects(runtime.login({ account: '测试', password: 'pw' }), /IDENTITY_MFA_REQUIRED/);
 assert(runtime.status().pendingMfa);
 runtime.cancelMfa();
 assert.equal(runtime.status().pendingMfa, null);
});

test('middle-platform MFA preserves legacyProfileId selection and migrates legacy 47 profile after OTP succeeds', async t => {
 const { bindAccount } = require('../app/identity.cjs');
 const { discoverLegacyProfiles } = require('../app/legacy-profile-migration.cjs');
 const fixture = makeFixture();
 t.after(() => fixture.close());
 const vault = makeSafeStorage();

 // Seed legacy 47 profile for 清风@username.naumi.local with historical sessions
 const { identity: profileIdentity } = require('../app/profile.cjs');
 const legacy = bindAccount(fixture.root, 'https://47.105.59.142', { email: '清风@username.naumi.local', name: '清风' });
 const legacyHome = path.join(legacy.root, 'harness');
 fs.mkdirSync(legacyHome, { recursive: true });
 profileIdentity(legacyHome);
 const sessDir = path.join(legacyHome, 'sessions', '--legacy-ws--', 'sess-1');
 fs.mkdirSync(sessDir, { recursive: true });
 fs.writeFileSync(path.join(sessDir, 'events.jsonl'), '{"type":"message"}\n');
 const discovered = discoverLegacyProfiles(fixture.root);
 assert.equal(discovered.length, 1);

 const user = { userId: 205, username: 'qingfeng', flowerName: '清风', nickName: '清风', deptName: '运营部' };
 const jwt = 'eyJhbGciOiJIUzI1NiJ9.legacy-mfa-jwt.sig';
 const fetcher = async url => {
  if (url.endsWith('/api/auth/login')) {
   return Response.json({
    code: 200,
    data: { mfaRequired: true, challengeId: 'ch-legacy-1', expiresInSeconds: 300, resendCooldownSeconds: 60, trustDays: 7, maskedTarget: '钉钉工作通知（清风）' },
   });
  }
  if (url.endsWith('/api/auth/login/mfa-verify')) {
   return Response.json({ code: 200, data: { token: jwt, user } });
  }
  return new Response('not found', { status: 404 });
 };

 const runtime = new IdentityRuntime({
  userData: fixture.root,
  managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
  authMode: 'middle-platform',
  safeStorage: vault,
  fetcher,
 });

 await assert.rejects(
  runtime.login({ account: '清风', password: 'pw', legacyProfileId: discovered[0].profileId }),
  /IDENTITY_MFA_REQUIRED/,
 );
 // Legacy profile must NOT be linked yet before OTP completes
 assert.equal(discoverLegacyProfiles(fixture.root).length, 1);

 const active = await runtime.verifyMfa({ code: '654321', trustDevice: true });
 assert.equal(active.migratedFrom, '清风@username.naumi.local');
 assert.equal(active.root, legacy.root);
 assert(fs.existsSync(path.join(active.root, 'harness', 'sessions', '--legacy-ws--', 'sess-1', 'events.jsonl')));
});

test('middle-platform login handles 428 arithmetic captcha, 401 captcha upgrade, 429 lockout, 400 turnstile, 503 DingTalk outage, and strips unsafe HTML', async t => {
 const fixture = makeFixture();
 t.after(() => fixture.close());
 const vault = makeSafeStorage();
 const user = { userId: 301, username: 'ops01', flowerName: '运营甲', nickName: '运营甲', deptName: '运营部' };
 let mode = '401-captcha';
 const seenBodies = [];
 const fetcher = async (url, options = {}) => {
  if (url.endsWith('/api/auth/login')) {
   const body = JSON.parse(options.body);
   seenBodies.push(body);
   if (mode === '401-captcha') {
    return Response.json({
     code: 401,
     msg: '账号或密码错误，还剩 3 次机会',
     data: { failCount: 2, remainingAttempts: 3, captchaRequired: true, captchaId: 'cap-001', captchaQuestion: '18 + 9 = ?' },
    });
   }
   if (mode === '428') {
    if (body.captchaId === 'cap-002' && body.captchaAnswer === '30') {
     return Response.json({ code: 200, data: { token: 'eyJhbGciOiJIUzI1NiJ9.cap-jwt.sig', user } });
    }
    return Response.json({
     code: 428,
     msg: '检测到连续登录失败，请先完成安全校验码验证。',
     data: { captchaRequired: true, captchaId: 'cap-002', captchaQuestion: '23 + 7 = ?' },
    });
   }
   if (mode === '429') {
    return Response.json({ code: 429, msg: '登录失败次数过多，请 15 分钟后再试', data: { retryAfterSeconds: 900 } });
   }
   if (mode === 'turnstile') {
    return Response.json({ code: 400, msg: '请先完成安全人机验证后再登录', data: { turnstileRequired: true } });
   }
   if (mode === '503-dingtalk') {
    return Response.json({ code: 503, msg: '钉钉工作通知推送失败，请稍后重试' });
   }
   if (mode === 'html-200') {
    return new Response('<html><body>Not Naumi</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
   }
   if (mode === 'xss-msg') {
    return Response.json({ code: 401, msg: '<script>alert(1)</script>' });
   }
  }
  return new Response('not found', { status: 404 });
 };

 const runtime = new IdentityRuntime({
  userData: fixture.root,
  managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
  authMode: 'middle-platform',
  safeStorage: vault,
  fetcher,
 });

 // 401 with captcha upgrade
 await assert.rejects(runtime.login({ account: 'ops01', password: 'bad' }), err => {
  assert.equal(err.message, 'IDENTITY_CREDENTIALS_INVALID');
  assert.equal(err.detail, '账号或密码错误，还剩 3 次机会');
  assert.deepEqual(err.captcha, { captchaId: 'cap-001', captchaQuestion: '18 + 9 = ?' });
  return true;
 });

 // 429 lockout
 mode = '429';
 await assert.rejects(runtime.login({ account: 'ops01', password: 'bad' }), err => {
  assert.equal(err.message, 'IDENTITY_RATE_LIMITED');
  assert.equal(err.retryAfterSeconds, 900);
  assert.equal(err.detail, '登录失败次数过多，请 15 分钟后再试');
  return true;
 });

 // 400 turnstile
 mode = 'turnstile';
 await assert.rejects(runtime.login({ account: 'ops01', password: 'pw' }), /IDENTITY_TURNSTILE_REQUIRED/);

 // 503 DingTalk outage
 mode = '503-dingtalk';
 await assert.rejects(runtime.login({ account: 'ops01', password: 'pw' }), /IDENTITY_MFA_UNAVAILABLE/);

 // Non-JSON 200 HTML still accurately maps to IDENTITY_RESPONSE_INVALID
 mode = 'html-200';
 await assert.rejects(runtime.login({ account: 'ops01', password: 'pw' }), /IDENTITY_RESPONSE_INVALID/);

 // HTML/script in msg is stripped from err.detail
 mode = 'xss-msg';
 await assert.rejects(runtime.login({ account: 'ops01', password: 'pw' }), err => {
  assert.equal(err.message, 'IDENTITY_CREDENTIALS_INVALID');
  assert.equal(err.detail, undefined);
  return true;
 });

 // 428 captcha challenge followed by solved submission succeeds
 mode = '428';
 await assert.rejects(runtime.login({ account: 'ops01', password: 'pw' }), err => {
  assert.equal(err.message, 'IDENTITY_CAPTCHA_REQUIRED');
  assert.deepEqual(err.captcha, { captchaId: 'cap-002', captchaQuestion: '23 + 7 = ?' });
  return true;
 });
 const active = await runtime.login({ account: 'ops01', password: 'pw', captchaId: 'cap-002', captchaAnswer: '30' });
 assert.equal(active.user.userId, 301);
 assert.equal(seenBodies.at(-1).captchaId, 'cap-002');
 assert.equal(seenBodies.at(-1).captchaAnswer, '30');
});

test('desktop preload, main IPC, and identity page wire MFA and captcha controls strictly through accountPage', () => {
 const source = path.resolve(__dirname, '../..');
 const preload = fs.readFileSync(path.join(source, 'desktop/app/preload.cjs'), 'utf8');
 const main = fs.readFileSync(path.join(source, 'desktop/app/main.cjs'), 'utf8');
 const html = fs.readFileSync(path.join(source, 'desktop/app/identity.html'), 'utf8');
 const js = fs.readFileSync(path.join(source, 'desktop/app/identity.js'), 'utf8');

 for (const fn of ['verifyIdentityMfa', 'resendIdentityMfa', 'cancelIdentityMfa']) {
  assert(preload.includes(fn), `preload missing ${fn}`);
 }
 for (const ch of ['naumi:identity-mfa-verify', 'naumi:identity-mfa-resend', 'naumi:identity-mfa-cancel']) {
  const idx = main.indexOf(`ipcMain.handle('${ch}'`);
  assert(idx > 0, `main missing ${ch}`);
  assert(main.slice(idx, idx + 180).includes('!accountPage(e)'), `${ch} must gate on accountPage`);
 }
 for (const id of ['mfa-form', 'mfa-code', 'mfa-trust', 'mfa-submit', 'mfa-resend', 'mfa-back', 'captcha-row', 'captcha-question', 'captcha-answer']) {
  assert(html.includes(`id="${id}"`), `identity.html missing #${id}`);
 }
 assert(js.includes('IDENTITY_MFA_REQUIRED'));
 assert(js.includes('IDENTITY_CAPTCHA_REQUIRED'));
 assert(js.includes('verifyIdentityMfa'));
 assert(js.includes('resendIdentityMfa'));
 assert(js.includes('cancelIdentityMfa'));
});

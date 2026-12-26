'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const {
  DEFAULT_ENTERPRISE_ORIGIN,
  CENTRAL_IDENTITY_ORIGIN,
  MIDDLE_PLATFORM_IDENTITY_ORIGIN,
  enterpriseConnection,
  allowedEnterpriseNavigation,
  legacyEnterpriseConnectionAllowed,
} = require('../app/enterprise-defaults.cjs');
const {
  SESSION_COOKIE_NAME,
  parseSessionCookie,
  sanitizeCollabHref,
  readCollaborationPrefs,
  saveCollaborationPrefs,
  CollaborationSsoManager,
  CollaborationEventsWatcher,
} = require('../app/collaboration-sso.cjs');

function makeCookieJar() {
  const store = new Map();
  let flushes = 0;
  return {
    store,
    get flushes() { return flushes; },
    cookies: {
      async get(filter = {}) {
        const out = [];
        for (const [key, item] of store.entries()) {
          if (filter.url && item.url !== filter.url) continue;
          if (filter.name && item.name !== filter.name) continue;
          out.push({ ...item, _key: key });
        }
        return out;
      },
      async set(details) {
        store.set(`${details.url}|${details.name}`, { ...details });
      },
      async remove(url, name) {
        store.delete(`${url}|${name}`);
      },
      async flushStore() {
        flushes++;
      },
    },
  };
}

async function startServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    server,
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

async function waitFor(predicate, timeoutMs = 4000, stepMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(r => setTimeout(r, stepMs));
  }
  assert.fail('waitFor timed out');
}

test('enterpriseConnection enables official Collaboration Center default for Middle Platform mode without reviving legacy connect.html', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-collab-default-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  fs.writeFileSync(path.join(home, 'sessions.txt'), 'keep');
  // Unpackaged dev does not auto-bind
  assert.equal(enterpriseConnection({ home, packaged: false, identityOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN }), null);
  assert.equal(fs.existsSync(path.join(home, 'desktop-enterprise.json')), false);

  // Packaged Middle Platform mode auto-binds official Collaboration Center origin
  const conn = enterpriseConnection({ home, packaged: true, identityOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN });
  assert.equal(conn.origin, DEFAULT_ENTERPRISE_ORIGIN);
  assert.equal(fs.readFileSync(path.join(home, 'sessions.txt'), 'utf8'), 'keep');
  assert.equal(legacyEnterpriseConnectionAllowed({ isolated: true, middlePlatformModels: true, authMode: 'middle-platform' }), false);
  assert.equal(legacyEnterpriseConnectionAllowed({ isolated: true, middlePlatformModels: false, authMode: 'middle-platform' }), false);
  assert.equal(legacyEnterpriseConnectionAllowed({ isolated: true, middlePlatformModels: false, authMode: 'canvas' }), true);

  // Same-origin standalone login & workspace pages remain permitted
  assert.equal(allowedEnterpriseNavigation(DEFAULT_ENTERPRISE_ORIGIN, DEFAULT_ENTERPRISE_ORIGIN + '/login'), true);
  assert.equal(allowedEnterpriseNavigation(DEFAULT_ENTERPRISE_ORIGIN, DEFAULT_ENTERPRISE_ORIGIN + '/'), true);
  assert.equal(allowedEnterpriseNavigation(DEFAULT_ENTERPRISE_ORIGIN, DEFAULT_ENTERPRISE_ORIGIN + '/workbench'), true);
  assert.equal(allowedEnterpriseNavigation(DEFAULT_ENTERPRISE_ORIGIN, 'https://evil.example/login'), false);
  assert.equal(CENTRAL_IDENTITY_ORIGIN, 'https://47.105.59.142');
});

test('parseSessionCookie and sanitizeCollabHref enforce strict validation', () => {
  const good = 'aB3_dE5-gH7jK9mN1pQ3rS5tU7vW9xY1';
  assert.equal(parseSessionCookie([`other=1; Path=/`, `${SESSION_COOKIE_NAME}=${good}; Path=/; HttpOnly; SameSite=Lax`]), good);
  assert.equal(parseSessionCookie([`${SESSION_COOKIE_NAME}=; Max-Age=0; Path=/`, `${SESSION_COOKIE_NAME}=${good}; Path=/; HttpOnly`]), good);
  assert.equal(parseSessionCookie([`${SESSION_COOKIE_NAME}=${good}; Path=/`, `${SESSION_COOKIE_NAME}=; Max-Age=0; Path=/`]), null);
  assert.equal(parseSessionCookie(`${SESSION_COOKIE_NAME}=short; Path=/`), null);
  assert.equal(parseSessionCookie(`${SESSION_COOKIE_NAME}=bad value with spaces 1234567890; Path=/`), null);

  assert.equal(sanitizeCollabHref('/details/task-1?tab=files'), '/details/task-1?tab=files');
  assert.equal(sanitizeCollabHref('/'), '/');
  assert.equal(sanitizeCollabHref('https://evil.example/phish'), '/');
  assert.equal(sanitizeCollabHref('//evil.example/phish'), '/');
  assert.equal(sanitizeCollabHref('javascript:alert(1)'), '/');
  assert.equal(sanitizeCollabHref('/bad\\path'), '/');
  assert.equal(sanitizeCollabHref(null), '/');
});

test('CollaborationSsoManager auto-exchanges cookie, deduplicates concurrent calls, and never leaks secrets', async t => {
  const ztToken = 'eyJhbGciOiJIUzI1NiJ9.super-secret-zt-jwt.signature';
  const sessionCookie = 'sess_0123456789abcdef_ABCDEF0123456789';
  const requests = [];
  let holdExchange = null;

  const srv = await startServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', async () => {
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (req.method === 'POST' && req.url === '/api/auth/middle-platform-exchange') {
        if (holdExchange) await holdExchange;
        assert.equal(req.headers.authorization, 'Bearer ' + ztToken);
        assert.equal(req.headers['x-naumi-desktop-sso'], '1');
        assert.equal(req.headers.accept, 'application/json');
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `${SESSION_COOKIE_NAME}=${sessionCookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`,
        });
        res.end(JSON.stringify({
          ok: true,
          matchedBy: 'ding_user_id',
          actor: {
            id: 'mem-1',
            name: '无涯',
            tenantId: 'ten-1',
            tenantName: '瑙米协作',
            roles: ['designer', 'operations'],
            secretField: 'should-be-stripped',
          },
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  t.after(() => srv.close());

  const jar = makeCookieJar();
  const states = [];
  const manager = new CollaborationSsoManager({
    origin: srv.origin,
    session: jar,
    getMiddlePlatformToken: () => ztToken,
    onStateChange: st => states.push(st),
  });

  // 5 concurrent callers share 1 single-flight POST
  let release;
  holdExchange = new Promise(r => { release = r; });
  const flights = Array.from({ length: 5 }, (_, i) => manager.ensureAuthenticated({ reason: i === 0 ? 'boot' : 'missing' }));
  await waitFor(() => requests.length === 1);
  release();
  holdExchange = null;
  const results = await Promise.all(flights);
  assert.deepEqual(results, [true, true, true, true, true]);
  assert.equal(requests.length, 1);

  // Verify isolated cookie written and flushed
  const stored = await jar.cookies.get({ url: srv.origin, name: SESSION_COOKIE_NAME });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].value, sessionCookie);
  assert.equal(stored[0].httpOnly, true);
  assert.equal(stored[0].sameSite, 'lax');
  assert.equal(stored[0].path, '/');
  assert.equal(stored[0].secure, false); // loopback http
  assert.equal(jar.flushes, 1);

  // Verify public state & zero secret leakage
  const st = manager.state();
  assert.equal(st.status, 'connected');
  assert.equal(st.matchedBy, 'ding_user_id');
  assert.deepEqual(st.actor, {
    id: 'mem-1',
    name: '无涯',
    tenantId: 'ten-1',
    tenantName: '瑙米协作',
    roles: ['designer', 'operations'],
  });
  assert.ok(st.lastSyncedAt);
  const serialized = JSON.stringify({ st, states });
  assert.equal(serialized.includes(ztToken), false);
  assert.equal(serialized.includes(sessionCookie), false);
  assert.equal(serialized.includes('should-be-stripped'), false);

  // Already connected with intact cookie & same token -> 0 extra POSTs
  assert.equal(await manager.ensureAuthenticated({ reason: 'missing' }), true);
  assert.equal(requests.length, 1);

  // Expired reason or force -> re-exchanges
  assert.equal(await manager.ensureAuthenticated({ reason: 'expired' }), true);
  assert.equal(requests.length, 2);
  assert.equal(await manager.ensureAuthenticated({ reason: 'manual', force: true }), true);
  assert.equal(requests.length, 3);
});

test('CollaborationSsoManager handles 401/403/404/409/429/503/disabled/redirect fail-closed with no retry storms', async t => {
  let token = 'zt-token-user-A-1234567890';
  let nextResponse = { status: 503, body: { code: 'MIDDLE_PLATFORM_SSO_DISABLED', error: '未启用企业中台免登' } };
  let calls = 0;

  const srv = await startServer((req, res) => {
    calls++;
    req.resume();
    if (nextResponse.redirect) {
      res.writeHead(302, { Location: 'https://evil.example/' });
      res.end();
      return;
    }
    res.writeHead(nextResponse.status, {
      'Content-Type': 'application/json',
      ...(nextResponse.cookie ? { 'Set-Cookie': nextResponse.cookie } : {}),
    });
    res.end(JSON.stringify(nextResponse.body));
  });
  t.after(() => srv.close());

  let now = Date.UTC(2026, 11, 26, 8, 0, 0);
  const jar = makeCookieJar();
  const manager = new CollaborationSsoManager({
    origin: srv.origin,
    session: jar,
    getMiddlePlatformToken: () => token,
    rateLimitCooldownMs: 30_000,
    clock: () => now,
  });

  // 1. Disabled -> status 'disabled', suppresses automatic retry
  assert.equal(await manager.ensureAuthenticated({ reason: 'boot' }), false);
  assert.equal(manager.state().status, 'disabled');
  assert.equal(manager.state().errorCode, 'MIDDLE_PLATFORM_SSO_DISABLED');
  assert.equal(calls, 1);
  assert.equal(await manager.ensureAuthenticated({ reason: 'missing' }), false);
  assert.equal(calls, 1); // no retry storm!

  // 2. Terminal 403 / 404 / 409 -> status 'manual_required', suppresses automatic retry until force or new token
  for (const [status, code] of [
    [403, 'ACCOUNT_INACTIVE'],
    [404, 'ACCOUNT_NOT_FOUND'],
    [409, 'IDENTITY_AMBIGUOUS'],
    [409, 'CENTRAL_MANAGED'],
  ]) {
    nextResponse = { status, body: { code, error: 'err:' + code } };
    const before = calls;
    assert.equal(await manager.ensureAuthenticated({ force: true }), false);
    assert.equal(manager.state().status, 'manual_required');
    assert.equal(manager.state().errorCode, code);
    assert.equal(calls, before + 1);
    // Automatic retry is suppressed
    assert.equal(await manager.ensureAuthenticated({ reason: 'missing' }), false);
    assert.equal(calls, before + 1);
  }

  // Switching to a new employee token clears suppression automatically
  token = 'zt-token-user-B-9876543210';
  nextResponse = { status: 401, body: { code: 'MIDDLE_PLATFORM_UNAUTHORIZED', error: 'expired' } };
  const before401 = calls;
  assert.equal(await manager.ensureAuthenticated({ reason: 'boot' }), false);
  assert.equal(manager.state().status, 'error');
  assert.equal(manager.state().errorCode, 'MIDDLE_PLATFORM_UNAUTHORIZED');
  assert.equal(calls, before401 + 1);

  // 401 & 503 unavailable ARE retryable (not permanently suppressed)
  nextResponse = { status: 503, body: { code: 'MIDDLE_PLATFORM_UNAVAILABLE', error: 'down' } };
  assert.equal(await manager.ensureAuthenticated({ reason: 'missing' }), false);
  assert.equal(manager.state().status, 'error');
  assert.equal(manager.state().errorCode, 'MIDDLE_PLATFORM_UNAVAILABLE');
  assert.equal(calls, before401 + 2);

  // 429 RATE_LIMITED enforces cooldown until clock advances or force
  nextResponse = { status: 429, body: { code: 'RATE_LIMITED', error: 'slow down' } };
  assert.equal(await manager.ensureAuthenticated({ reason: 'missing' }), false);
  assert.equal(manager.state().errorCode, 'RATE_LIMITED');
  const after429 = calls;
  assert.equal(await manager.ensureAuthenticated({ reason: 'missing' }), false);
  assert.equal(calls, after429); // cooled down
  now += 31_000;
  // Redirect fails closed
  nextResponse = { redirect: true };
  assert.equal(await manager.ensureAuthenticated({ reason: 'missing' }), false);
  assert.equal(calls, after429 + 1);
  assert.equal(manager.state().status, 'error');

  // HTTP 200 with invalid/missing cookie fails closed
  nextResponse = { status: 200, body: { ok: true, matchedBy: 'flower_name', actor: { id: '1', name: '无涯', roles: [] } } };
  assert.equal(await manager.ensureAuthenticated({ reason: 'missing' }), false);
  assert.equal(manager.state().status, 'error');
  assert.equal(manager.state().errorCode, 'SSO_COOKIE_INVALID');
  assert.equal((await jar.cookies.get({ url: srv.origin })).length, 0);
});

test('CollaborationSsoManager.logout revokes server session, clears cookie, invokes onLogout, and discards late in-flight exchanges', async t => {
  const sessionCookie = 'sess_logout_test_0123456789abcdef';
  let logoutCalls = 0;
  let holdExchange = null;

  const srv = await startServer((req, res) => {
    req.resume();
    if (req.method === 'POST' && req.url === '/api/auth/middle-platform-exchange') {
      Promise.resolve(holdExchange).then(() => {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `${SESSION_COOKIE_NAME}=${sessionCookie}; Path=/; HttpOnly`,
        });
        res.end(JSON.stringify({ ok: true, matchedBy: 'flower_name', actor: { id: 'm1', name: '无涯', roles: ['designer'] } }));
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/api/auth/logout') {
      logoutCalls++;
      assert.equal(req.headers.cookie, `${SESSION_COOKIE_NAME}=${sessionCookie}`);
      assert.equal(req.headers.origin, srv.origin);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  t.after(() => srv.close());

  const jar = makeCookieJar();
  let onLogoutCount = 0;
  const manager = new CollaborationSsoManager({
    origin: srv.origin,
    session: jar,
    getMiddlePlatformToken: () => 'zt-token-valid-1234567890',
    onLogout: () => onLogoutCount++,
  });

  assert.equal(await manager.ensureAuthenticated({ reason: 'boot' }), true);
  assert.equal(await manager.getCookieValue(), sessionCookie);

  await manager.logout();
  assert.equal(logoutCalls, 1);
  assert.equal(onLogoutCount, 1);
  assert.equal(await manager.getCookieValue(), null);
  assert.equal(manager.state().status, 'idle');
  assert.equal(manager.state().actor, null);
  assert.equal(manager.getCookieHash(), null);

  // Late in-flight exchange started before logout must NOT repopulate state or cookie
  let release;
  holdExchange = new Promise(r => { release = r; });
  const late = manager.ensureAuthenticated({ reason: 'boot' });
  await new Promise(r => setTimeout(r, 20));
  await manager.logout();
  release();
  assert.equal(await late, false);
  assert.equal(await manager.getCookieValue(), null);
  assert.equal(manager.state().status, 'idle');
});

test('CollaborationEventsWatcher streams SSE ready/changed, invalidates cache, ignores historical unread, deduplicates new notifications, and recovers once on 401', async t => {
  let activeCookie = 'sess_sse_cookie_v1_0123456789abcd';
  let etag = '"rev-1"';
  let notifications = [
    { id: 'old-unread-1', title: '历史未读任务', body: '启动前就存在', href: '/details/old-1', read: false, createdAt: '2026-12-25T10:00:00Z' },
  ];
  let workspaceCalls = 0;
  let workspace304Count = 0;
  let sseConnections = 0;
  let currentSseRes = null;

  const srv = await startServer((req, res) => {
    if (req.url === '/api/events') {
      sseConnections++;
      if (req.headers.cookie !== `${SESSION_COOKIE_NAME}=${activeCookie}`) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('Unauthorized');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      currentSseRes = res;
      res.write('event: ready\ndata: {"revision":"1"}\n\n');
      return;
    }
    if (req.url === '/api/workspace') {
      workspaceCalls++;
      if (req.headers.cookie !== `${SESSION_COOKIE_NAME}=${activeCookie}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'UNAUTHENTICATED' }));
        return;
      }
      if (req.headers['if-none-match'] === etag) {
        workspace304Count++;
        res.writeHead(304, { ETag: etag });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag });
      res.end(JSON.stringify({
        actor: { id: 'm1', name: '无涯', roles: ['designer'] },
        notifications,
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  t.after(() => srv.close());

  let notificationsEnabled = true;
  let invalidations = 0;
  let authRefreshCalls = 0;
  const alerts = [];
  const statuses = [];

  const watcher = new CollaborationEventsWatcher({
    origin: srv.origin,
    getCookie: async () => activeCookie,
    ensureAuthenticated: async ({ reason }) => {
      authRefreshCalls++;
      assert.equal(reason, 'expired');
      if (authRefreshCalls === 1) {
        activeCookie = 'sess_sse_cookie_v2_0123456789abcd';
        return true;
      }
      return false;
    },
    isNotificationsEnabled: () => notificationsEnabled,
    onChanged: () => invalidations++,
    onNotification: n => alerts.push(n),
    onStatusChange: s => statuses.push(s),
    minBackoffMs: 30,
    maxBackoffMs: 120,
    heartbeatTimeoutMs: 5000,
  });
  t.after(() => watcher.stop());

  watcher.start();
  await waitFor(() => watcher.status() === 'connected' && workspaceCalls === 1);
  // Historical unread notification must NOT trigger a desktop popup
  assert.equal(alerts.length, 0);
  assert.equal(invalidations, 0);

  // event: changed with same ETag -> invalidates cache, 304, 0 popups
  currentSseRes.write('event: changed\ndata: {"revision":"1"}\n\n');
  await waitFor(() => invalidations === 1 && workspace304Count === 1);
  assert.equal(alerts.length, 0);

  // event: changed with a new unread notification (and unsafe href sanitized!) + a read item
  etag = '"rev-2"';
  notifications = [
    { id: 'new-unread-1', title: '新任务待领取', body: '主图精修任务已派发', href: '/details/task-99', read: false, createdAt: '2026-12-26T06:30:00Z' },
    { id: 'new-unread-bad-href', title: '审核退回', body: '请修改尺寸', href: 'https://evil.example/steal', read: false, createdAt: '2026-12-26T06:30:01Z' },
    { id: 'already-read-1', title: '已读通知', body: '不弹窗', href: '/workbench', read: true, createdAt: '2026-12-26T06:30:02Z' },
    ...notifications,
  ];
  currentSseRes.write('event: changed\ndata: {"revision":"2"}\n\n');
  await waitFor(() => alerts.length === 2);
  assert.equal(invalidations, 2);
  assert.deepEqual(alerts.map(a => ({ id: a.id, title: a.title, href: a.href })), [
    { id: 'new-unread-1', title: '新任务待领取', href: '/details/task-99' },
    { id: 'new-unread-bad-href', title: '审核退回', href: '/' },
  ]);

  // Another event: changed with updated ETag but same notification IDs -> deduped (0 extra popups)
  etag = '"rev-3"';
  currentSseRes.write('event: changed\ndata: {"revision":"3"}\n\n');
  await waitFor(() => invalidations === 3 && workspaceCalls >= 4);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(alerts.length, 2);

  // Disabling notifications still invalidates cache but suppresses desktop popups
  notificationsEnabled = false;
  etag = '"rev-4"';
  notifications = [
    { id: 'muted-unread-1', title: '静音期通知', body: '不应弹出', href: '/details/muted', read: false, createdAt: '2026-12-26T06:35:00Z' },
    ...notifications,
  ];
  currentSseRes.write('event: changed\ndata: {"revision":"4"}\n\n');
  await waitFor(() => invalidations === 4);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(alerts.length, 2);

  // Simulate session expiry on SSE reconnect -> triggers single ensureAuthenticated({ reason: 'expired' }) and recovers!
  notificationsEnabled = true;
  const expiredCookie = 'sess_expired_cookie_0123456789abcd';
  watcher.getCookie = async () => (authRefreshCalls === 0 ? expiredCookie : activeCookie);
  const oldSse = currentSseRes;
  oldSse.end();
  await waitFor(() => authRefreshCalls === 1 && watcher.status() === 'connected' && sseConnections >= 3);
  assert.equal(authRefreshCalls, 1);

  // If 401 happens again and ensureAuthenticated returns false, watcher stops cleanly (no loop!)
  const staleCookie = 'sess_dead_cookie_0123456789abcdef';
  watcher.getCookie = async () => staleCookie;
  currentSseRes.end();
  await waitFor(() => authRefreshCalls === 2 && watcher.status() === 'disconnected');
  const connsAtStop = sseConnections;
  await new Promise(r => setTimeout(r, 120));
  assert.equal(sseConnections, connsAtStop);
  assert.ok(statuses.includes('connected'));
});

test('Guests built-in browser collaboration cookie sync scopes strictly to collabOrigin, respects manual logout, and clears on reset', async () => {
  const jars = new Map();
  const removed = [];
  const getJar = partition => {
    if (!jars.has(partition)) jars.set(partition, makeCookieJar());
    return jars.get(partition);
  };
  const mockElectron = {
    session: {
      fromPartition: partition => {
        const j = getJar(partition);
        return {
          clearStorageData: async () => {},
          cookies: {
            get: f => j.cookies.get(f),
            set: d => j.cookies.set(d),
            remove: async (url, name) => {
              removed.push({ partition, url, name });
              await j.cookies.remove(url, name);
            },
            flushStore: () => j.cookies.flushStore(),
          },
        };
      },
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

  const collabOrigin = DEFAULT_ENTERPRISE_ORIGIN;
  const enterpriseJar = makeCookieJar();
  const cookieVal = 'sess_browser_sync_0123456789abcdef';
  await enterpriseJar.cookies.set({
    url: collabOrigin,
    name: SESSION_COOKIE_NAME,
    value: cookieVal,
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
  });

  const sso = new CollaborationSsoManager({
    origin: collabOrigin,
    session: enterpriseJar,
    getMiddlePlatformToken: () => 'zt-token-unused',
  });
  // Populate cookieHash by syncing once to a scratch jar or calling syncCookieToSession
  let activeHash = 'hash-cookie-v1';
  const guests = new Guests({
    hostURL: 'http://127.0.0.1:3080',
    account: 'identity-test',
    collaborationAuth: () => ({
      origin: collabOrigin,
      cookieHash: activeHash,
      syncCookieToSession: target => sso.syncCookieToSession(target),
      clearCookieFromSession: target => sso.clearCookieFromSession(target),
    }),
  });

  // 1. Foreign origins NEVER receive design_ops_session
  for (const url of ['https://baidu.com/', `${collabOrigin}.evil.example/login`]) {
    const p = 'persist:foreign';
    const ok = await guests.syncCollaborationSSO({
      partition: p,
      guest: {
        session: mockElectron.session.fromPartition(p),
        isDestroyed: () => false,
        getURL: () => url,
        loadURL: async () => { assert.fail('must not navigate foreign origin'); },
        reload: () => { assert.fail('must not reload foreign origin'); },
      },
    });
    assert.equal(ok, false);
    assert.equal((await getJar(p).cookies.get({ url: collabOrigin })).length, 0);
  }

  // 2. Navigating to collabOrigin/login injects cookie into guest session and redirects to collabOrigin/
  let loadedUrl = null;
  let reloads = 0;
  const p1 = 'persist:collab-1';
  guests.partitions.add(p1);
  const syncedLogin = await guests.syncCollaborationSSO({
    partition: p1,
    guest: {
      session: mockElectron.session.fromPartition(p1),
      isDestroyed: () => false,
      getURL: () => collabOrigin + '/login',
      loadURL: async u => { loadedUrl = u; },
      reload: () => { reloads++; },
    },
  });
  assert.equal(syncedLogin, true);
  assert.equal(loadedUrl, collabOrigin + '/');
  assert.equal(reloads, 0);
  const p1Cookies = await getJar(p1).cookies.get({ url: collabOrigin, name: SESSION_COOKIE_NAME });
  assert.equal(p1Cookies.length, 1);
  assert.equal(p1Cookies[0].value, cookieVal);
  assert.equal(p1Cookies[0].httpOnly, true);
  assert.equal(p1Cookies[0].secure, true);

  // 3. Respects manual webpage logout (returning to /login in same partition does NOT re-inject or loop)
  await getJar(p1).cookies.remove(collabOrigin, SESSION_COOKIE_NAME);
  activeHash = sso.getCookieHash();
  const resync = await guests.syncCollaborationSSO({
    partition: p1,
    guest: {
      session: mockElectron.session.fromPartition(p1),
      isDestroyed: () => false,
      getURL: () => collabOrigin + '/login',
      loadURL: async () => { assert.fail('must not loop re-login after manual logout'); },
      reload: () => { assert.fail('must not reload after manual logout'); },
    },
  });
  assert.equal(resync, false);
  assert.equal((await getJar(p1).cookies.get({ url: collabOrigin, name: SESSION_COOKIE_NAME })).length, 0);

  // 4. Different partition on /workbench injects cookie and reloads once
  const p2 = 'persist:collab-2';
  guests.partitions.add(p2);
  const syncedWorkbench = await guests.syncCollaborationSSO({
    partition: p2,
    guest: {
      session: mockElectron.session.fromPartition(p2),
      isDestroyed: () => false,
      getURL: () => collabOrigin + '/workbench',
      loadURL: async () => {},
      reload: () => { reloads++; },
    },
  });
  assert.equal(syncedWorkbench, true);
  assert.equal(reloads, 1);
  assert.equal((await getJar(p2).cookies.get({ url: collabOrigin, name: SESSION_COOKIE_NAME }))[0].value, cookieVal);

  // 5. guests.reset clears design_ops_session strictly for collabOrigin across all tracked partitions
  await guests.reset({ hostURL: 'http://127.0.0.1:3080', account: 'signed-out-1' });
  assert.deepEqual(
    removed.sort((a, b) => a.partition.localeCompare(b.partition)),
    [
      { partition: p1, url: collabOrigin, name: SESSION_COOKIE_NAME },
      { partition: p2, url: collabOrigin, name: SESSION_COOKIE_NAME },
    ],
  );
  assert.equal(guests.syncedCollaboration.size, 0);
  assert.equal((await getJar(p2).cookies.get({ url: collabOrigin, name: SESSION_COOKIE_NAME })).length, 0);
});

test('collaboration preferences persistence, preload IPC surface, and main.cjs wiring contracts', async t => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-collab-prefs-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));

  assert.deepEqual(readCollaborationPrefs(userData), { version: 1, notificationsEnabled: true });
  assert.deepEqual(saveCollaborationPrefs(userData, { notificationsEnabled: false }), { version: 1, notificationsEnabled: false });
  assert.deepEqual(readCollaborationPrefs(userData), { version: 1, notificationsEnabled: false });
  fs.writeFileSync(path.join(userData, 'desktop-collaboration.json'), '{broken');
  assert.deepEqual(readCollaborationPrefs(userData), { version: 1, notificationsEnabled: true });

  const { scanRuntimeInventory } = await import('../scripts/prepare-runtime.mjs');
  assert.throws(() => scanRuntimeInventory([{ path: 'desktop-collaboration.json' }]), /RUNTIME_PRIVATE_FILE/);
  assert.throws(() => scanRuntimeInventory([{ path: 'home/desktop-collaboration.json' }]), /RUNTIME_PRIVATE_FILE/);

  // Verify preload.cjs exposes full collaboration API without breaking connectionSettings gate
  const preloadSrc = fs.readFileSync(path.join(__dirname, '../app/preload.cjs'), 'utf8');
  const exposed = {};
  const invoked = [];
  const mockElectron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
    ipcRenderer: {
      invoke: async (channel, payload) => { invoked.push({ channel, payload }); return { ok: true }; },
      on: () => {},
      removeListener: () => {},
    },
    webUtils: { getPathForFile: () => '' },
  };
  vm.runInNewContext(preloadSrc, {
    require: id => (id === 'electron' ? mockElectron : require(id)),
    process: { argv: ['electron', '--naumi-desktop-version=0.4.42', '--naumi-middle-platform'] },
    console,
  }, { filename: 'preload.cjs' });

  const collab = exposed.naumiDesktop.collaboration;
  assert.equal(typeof collab.state, 'function');
  assert.equal(typeof collab.reconnect, 'function');
  assert.equal(typeof collab.open, 'function');
  assert.equal(typeof collab.manualLogin, 'function');
  assert.equal(typeof collab.updatePrefs, 'function');
  assert.equal(typeof collab.onState, 'function');
  assert.equal(typeof collab.onOpen, 'function');
  assert.equal('connectionSettings' in exposed.naumiDesktop, false);

  collab.state();
  collab.reconnect();
  collab.open('/details/123');
  collab.manualLogin();
  collab.updatePrefs({ notificationsEnabled: false });
  assert.deepEqual(JSON.parse(JSON.stringify(invoked)), [
    { channel: 'naumi:collaboration', payload: { action: 'state' } },
    { channel: 'naumi:collaboration', payload: { action: 'reconnect' } },
    { channel: 'naumi:collaboration', payload: { action: 'open', href: '/details/123' } },
    { channel: 'naumi:collaboration', payload: { action: 'manual-login' } },
    { channel: 'naumi:collaboration', payload: { action: 'update-prefs', notificationsEnabled: false } },
  ]);

  // Verify main.cjs contract wiring with BusinessSession, NAUMI_TEST gating, browser-acquire pre-sync, and logout cleanup
  const mainSrc = fs.readFileSync(path.join(__dirname, '../app/main.cjs'), 'utf8');
  assert(mainSrc.includes('ensureAuthenticated:({reason,signal}={})=>collabSso?collabSso.ensureAuthenticated({reason,signal}):Promise.resolve(false)'));
  assert(mainSrc.includes('enterprise?.business?.invalidateCache?.()'));
  assert(mainSrc.includes("ipcMain.handle('naumi:collaboration'"));
  assert(mainSrc.includes("process.env.NAUMI_TEST==='1'&&process.env.NAUMI_TEST_COLLAB_SSO!=='1'"));
  assert(mainSrc.includes("process.env.NAUMI_TEST==='1'&&process.env.NAUMI_TEST_NOTIFICATIONS!=='1'"));
  assert(mainSrc.includes('await active.prepareCollaborationPartition?.(reservation.partition)'));
  assert(mainSrc.includes('await guests?.clearCollaborationSSO?.(origin).catch(()=>{})'));
  assert(mainSrc.includes('collaborationOrigin:collabOrigin'));
});

test('Guests clears manual-login Collaboration Center cookies on logout/reset even when auto-SSO was disabled/manual_required, and pre-syncs newly acquired partitions for first-open notification deep links', async () => {
  const jars = new Map();
  const removed = [];
  const getJar = partition => {
    if (!jars.has(partition)) jars.set(partition, makeCookieJar());
    return jars.get(partition);
  };
  const mockElectron = {
    session: {
      fromPartition: partition => {
        const j = getJar(partition);
        return {
          setPermissionRequestHandler: () => {},
          setPermissionCheckHandler: () => {},
          setDevicePermissionHandler: () => {},
          setDisplayMediaRequestHandler: () => {},
          on: () => {},
          removeListener: () => {},
          webRequest: { onBeforeRequest: () => {} },
          clearStorageData: async () => {},
          cookies: {
            get: f => j.cookies.get(f),
            set: d => j.cookies.set(d),
            remove: async (url, name) => {
              removed.push({ partition, url, name });
              await j.cookies.remove(url, name);
            },
            flushStore: () => j.cookies.flushStore(),
          },
        };
      },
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

  const collabOrigin = DEFAULT_ENTERPRISE_ORIGIN;

  // Scenario 1 (HIGH security fix): auto-SSO was disabled/manual_required (lastCollaborationOrigin === null),
  // user manually logged into Collaboration Center in a built-in browser partition, then logs out after collabSso is nulled.
  let collabSsoActive = false;
  const manualGuests = new Guests({
    hostURL: 'http://127.0.0.1:3080',
    account: 'identity-manual',
    collaborationAuth: () => (collabSsoActive ? { origin: collabOrigin, cookieHash: 'h' } : null),
  });
  const manualLease = manualGuests.acquire({ isDestroyed: () => false }, 'ws-manual');
  await getJar(manualLease.partition).cookies.set({
    url: collabOrigin,
    name: SESSION_COOKIE_NAME,
    value: 'sess_manual_cookie_0123456789abcdef',
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
  });
  assert.equal(manualGuests.lastCollaborationOrigin, null);
  assert.equal((await getJar(manualLease.partition).cookies.get({ url: collabOrigin, name: SESSION_COOKIE_NAME })).length, 1);

  // Logout passes captured collaborationOrigin explicitly (even though collaborationAuth() now returns null)
  await manualGuests.reset({
    hostURL: 'http://127.0.0.1:3080',
    account: 'signed-out-manual',
    collaborationOrigin: collabOrigin,
  });
  assert.equal((await getJar(manualLease.partition).cookies.get({ url: collabOrigin, name: SESSION_COOKIE_NAME })).length, 0);
  assert.ok(removed.some(r => r.partition === manualLease.partition && r.url === collabOrigin && r.name === SESSION_COOKIE_NAME));

  // Also works when collaborationAuth returns { origin, cookieHash: null } (manual_required / disabled) without explicit reset arg
  const manualLease2 = manualGuests.acquire({ isDestroyed: () => false }, 'ws-manual-2');
  manualGuests.collaborationAuth = () => ({ origin: collabOrigin, cookieHash: null });
  await getJar(manualLease2.partition).cookies.set({
    url: collabOrigin,
    name: SESSION_COOKIE_NAME,
    value: 'sess_manual_cookie2_0123456789abcdef',
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
  });
  await manualGuests.reset({ hostURL: 'http://127.0.0.1:3080', account: 'signed-out-manual-2' });
  assert.equal((await getJar(manualLease2.partition).cookies.get({ url: collabOrigin, name: SESSION_COOKIE_NAME })).length, 0);

  // Scenario 2 (First-open deep-link fix): clicking a notification (/details/task-99) before any tab exists
  // acquires a fresh partition and pre-syncs design_ops_session BEFORE first navigation so /details/task-99 never redirects to /login!
  const enterpriseJar = makeCookieJar();
  const ssoCookie = 'sess_deeplink_first_open_0123456789ab';
  await enterpriseJar.cookies.set({
    url: collabOrigin,
    name: SESSION_COOKIE_NAME,
    value: ssoCookie,
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
  });
  const sso = new CollaborationSsoManager({
    origin: collabOrigin,
    session: enterpriseJar,
    getMiddlePlatformToken: () => 'zt-token-unused',
  });
  // Seed sso._cookieHash via getCookieValue/syncCookieToSession
  await sso.syncCookieToSession(enterpriseJar);
  const deepLinkGuests = new Guests({
    hostURL: 'http://127.0.0.1:3080',
    account: 'identity-deeplink',
    collaborationAuth: () => ({
      origin: collabOrigin,
      cookieHash: sso.getCookieHash(),
      syncCookieToSession: target => sso.syncCookieToSession(target),
      clearCookieFromSession: target => sso.clearCookieFromSession(target),
    }),
  });
  assert.equal(deepLinkGuests.partitions.size, 0);
  const reservation = deepLinkGuests.acquire({ isDestroyed: () => false }, 'ws-fresh');
  const prepared = await deepLinkGuests.prepareCollaborationPartition(reservation.partition);
  assert.equal(prepared, true);
  // Cookie is ALREADY in the newly acquired partition before the webview makes its first request to /details/task-99!
  const freshCookies = await getJar(reservation.partition).cookies.get({ url: collabOrigin, name: SESSION_COOKIE_NAME });
  assert.equal(freshCookies.length, 1);
  assert.equal(freshCookies[0].value, ssoCookie);
  assert.equal(deepLinkGuests.syncedCollaboration.get(reservation.partition), sso.getCookieHash());
  // And subsequent manual logout in that partition is still respected (no re-login loop!)
  await getJar(reservation.partition).cookies.remove(collabOrigin, SESSION_COOKIE_NAME);
  const looped = await deepLinkGuests.syncCollaborationSSO({
    partition: reservation.partition,
    guest: {
      session: mockElectron.session.fromPartition(reservation.partition),
      isDestroyed: () => false,
      getURL: () => collabOrigin + '/login',
      loadURL: async () => { assert.fail('must not loop re-login after manual logout'); },
      reload: () => { assert.fail('must not reload after manual logout'); },
    },
  });
  assert.equal(looped, false);
});

test('middle-platform-settings.js registers collaboration panel, subscribes to live state, and routes onOpen to built-in sidebar browser', async () => {
  const { pathToFileURL } = require('node:url');
  const mod = await import(pathToFileURL(path.resolve(__dirname, '../../plugins/naumi-enterprise/assets/middle-platform-settings.js')).href);

  const openedTabs = [];
  const focusedTabs = [];
  const selectedPanels = [];
  let onOpenListener = null;
  let registeredComponent = null;
  const prevDesktop = globalThis.naumiDesktop;
  globalThis.naumiDesktop = {
    middlePlatform: {
      state: async () => ({ ok: true, data: { connected: false } }),
      loginReady: async () => ({ ok: true, data: false }),
    },
    collaboration: {
      state: async () => ({
        ok: true,
        data: {
          enabled: true,
          origin: DEFAULT_ENTERPRISE_ORIGIN,
          status: 'connected',
          matchedBy: 'ding_user_id',
          actor: { id: 'm1', name: '无涯', tenantId: 't1', tenantName: '瑙米协作', roles: ['designer'] },
          sseStatus: 'connected',
          notificationsEnabled: true,
        },
      }),
      reconnect: async () => ({ ok: true, data: {} }),
      open: async () => ({ ok: true, data: { opened: true } }),
      manualLogin: async () => ({ ok: true, data: { opened: true } }),
      updatePrefs: async () => ({ ok: true, data: {} }),
      onState: () => () => {},
      onOpen: fn => {
        onOpenListener = fn;
        return () => { onOpenListener = null; };
      },
    },
  };

  try {
    const ctx = {
      slots: {
        inject: (_name, cb) => cb(),
        register: (_opts, Comp) => {
          registeredComponent = Comp;
          return () => {};
        },
      },
      layout: {
        selectPanel: id => selectedPanels.push(id),
      },
      get: name => (name === 'sidebarRight' ? {
        mounted: { getSnapshot: () => 'sess-1', subscribe: () => () => {} },
        openTab: (kind, opts) => openedTabs.push({ kind, opts }),
        focus: tabId => focusedTabs.push(tabId),
      } : null),
    };

    const dispose = mod.installPlatformUI(ctx, { createElement: () => null });
    assert.equal(typeof registeredComponent, 'function');
    assert.equal(typeof onOpenListener, 'function');

    // Focusing existing tab switches out of panel and focuses tab
    onOpenListener({ url: DEFAULT_ENTERPRISE_ORIGIN + '/details/1', preferTabId: 'tab-9', preferSessionId: 'sess-1' });
    assert.deepEqual(selectedPanels, [null]);
    assert.deepEqual(focusedTabs, ['tab-9']);

    // Opening a new page opens right sidebar browser tab
    onOpenListener({ url: DEFAULT_ENTERPRISE_ORIGIN + '/details/2' });
    assert.deepEqual(openedTabs, [{ kind: 'browser', opts: { params: { url: DEFAULT_ENTERPRISE_ORIGIN + '/details/2' } } }]);

    dispose();
    assert.equal(onOpenListener, null);

    // Verify panel copy and conditional manual-login button are present in module source
    const uiSrc = fs.readFileSync(path.resolve(__dirname, '../../plugins/naumi-enterprise/assets/middle-platform-settings.js'), 'utf8');
    assert(uiSrc.includes('协作中心自动连接'));
    assert(uiSrc.includes('实时桌面提醒'));
    assert(uiSrc.includes('打开协作中心'));
    assert(uiSrc.includes('重新免登'));
    assert(uiSrc.includes("collab.status !== 'connected' && collabApi?.manualLogin"));
  } finally {
    if (prevDesktop === undefined) delete globalThis.naumiDesktop;
    else globalThis.naumiDesktop = prevDesktop;
  }
});

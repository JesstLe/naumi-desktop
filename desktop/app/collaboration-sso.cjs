'use strict';

/**
 * Collaboration Center passwordless SSO & SSE live-event watcher for Naumi Desktop.
 * - Exchanges Middle Platform JWT for Collaboration Center's 7-day HttpOnly `design_ops_session`
 *   cookie via `POST ${origin}/api/auth/middle-platform-exchange` (single-flight deduped).
 * - Writes the cookie exclusively into Electron's isolated enterprise Session and optionally
 *   syncs it to built-in browser guest partitions strictly for `origin`.
 * - Subscribes to `GET ${origin}/api/events` (SSE) to invalidate BusinessSession cache on
 *   `event: changed` and fire native desktop notifications for newly arrived unread items.
 * - Never logs or exposes `zt_token` or `design_ops_session` values in state, errors, or disk files.
 */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { createHash } = require('node:crypto');
const { enterpriseOrigin } = require('./enterprise.cjs');
const { atomic, exists } = require('./profile.cjs');

const SESSION_COOKIE_NAME = 'design_ops_session';
const SESSION_COOKIE_RE = /^[A-Za-z0-9_-]{20,512}$/;
const COLLAB_CONFIG_FILE = 'desktop-collaboration.json';
const COLLAB_PREFS_DEFAULTS = Object.freeze({
  version: 1,
  notificationsEnabled: true,
});

const EXCHANGE_TIMEOUT_MS = 10_000;
const LOGOUT_TIMEOUT_MS = 5_000;
const WORKSPACE_TIMEOUT_MS = 10_000;
const RATE_LIMIT_COOLDOWN_MS = 30_000;
const MIN_SSE_BACKOFF_MS = 3_000;
const MAX_SSE_BACKOFF_MS = 60_000;
const SSE_HEARTBEAT_TIMEOUT_MS = 90_000;
const MAX_JSON_BYTES = 128 * 1024;
const MAX_WORKSPACE_BYTES = 8 * 1024 * 1024;
const MAX_SEEN_NOTIFICATIONS = 2_000;
const MAX_BURST_NOTIFICATIONS = 4;

function hashValue(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function cleanText(value, max = 180) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);
}

function sanitizeErrorText(value, fallback) {
  const text = cleanText(value, 180);
  return text || fallback;
}

function sanitizeActor(actor) {
  if (!actor || typeof actor !== 'object') return null;
  const id = cleanText(actor.id, 128);
  const name = cleanText(actor.name, 160);
  if (!id && !name) return null;
  return {
    id,
    name,
    tenantId: cleanText(actor.tenantId, 128),
    tenantName: cleanText(actor.tenantName, 160),
    roles: Array.isArray(actor.roles)
      ? actor.roles.filter(r => typeof r === 'string' && r.trim()).map(r => cleanText(r, 64)).slice(0, 20)
      : [],
  };
}

function sanitizeCollabHref(href) {
  if (typeof href !== 'string') return '/';
  const trimmed = href.trim();
  if (!trimmed || trimmed.length > 1024 || /[\x00-\x1f\x7f\\]/.test(trimmed)) return '/';
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/';
  try {
    const parsed = new URL(trimmed, 'https://placeholder.invalid');
    if (parsed.origin !== 'https://placeholder.invalid') return '/';
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return '/';
  }
}

function parseSessionCookie(setCookieHeader) {
  const entries = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : typeof setCookieHeader === 'string'
      ? [setCookieHeader]
      : [];
  let matched = null;
  for (const raw of entries) {
    if (typeof raw !== 'string') continue;
    const pair = raw.split(';', 1)[0];
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    matched = pair.slice(eq + 1).trim();
  }
  return matched && SESSION_COOKIE_RE.test(matched) ? matched : null;
}

function readCollaborationPrefs(userData) {
  if (!userData) return { ...COLLAB_PREFS_DEFAULTS };
  const file = path.join(path.resolve(userData), COLLAB_CONFIG_FILE);
  if (!exists(file)) return { ...COLLAB_PREFS_DEFAULTS };
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 8192) return { ...COLLAB_PREFS_DEFAULTS };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || parsed.version !== 1) return { ...COLLAB_PREFS_DEFAULTS };
    return {
      version: 1,
      notificationsEnabled: parsed.notificationsEnabled !== false,
    };
  } catch {
    return { ...COLLAB_PREFS_DEFAULTS };
  }
}

function saveCollaborationPrefs(userData, patch = {}) {
  const current = readCollaborationPrefs(userData);
  const next = {
    version: 1,
    notificationsEnabled:
      typeof patch.notificationsEnabled === 'boolean'
        ? patch.notificationsEnabled
        : current.notificationsEnabled,
  };
  const dir = path.resolve(userData);
  fs.mkdirSync(dir, { recursive: true });
  atomic(path.join(dir, COLLAB_CONFIG_FILE), next);
  return next;
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(false);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      val => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      err => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function httpJsonRequest({
  url,
  method = 'GET',
  headers = {},
  body,
  timeoutMs = EXCHANGE_TIMEOUT_MS,
  maxBytes = MAX_JSON_BYTES,
  signal,
}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(Error('COLLAB_URL_INVALID'));
      return;
    }
    const transport = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    let req = null;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value);
    };

    const onAbort = () => {
      try { req?.destroy(); } catch {}
      finish(Error('COLLAB_REQUEST_ABORTED'));
    };

    const timer = setTimeout(() => {
      try { req?.destroy(); } catch {}
      finish(Error('COLLAB_REQUEST_TIMEOUT'));
    }, timeoutMs);
    timer.unref?.();

    if (signal?.aborted) {
      finish(Error('COLLAB_REQUEST_ABORTED'));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const reqHeaders = { ...headers };
    const payload = body !== undefined ? Buffer.from(String(body), 'utf8') : null;
    if (payload !== null && reqHeaders['Content-Length'] === undefined) {
      reqHeaders['Content-Length'] = String(payload.length);
    }

    req = transport.request(
      parsed,
      { method, headers: reqHeaders, agent: false },
      res => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && status !== 304) {
          res.resume();
          finish(Error('COLLAB_REDIRECT_BLOCKED'));
          return;
        }
        if (status === 304) {
          res.resume();
          finish(null, { status: 304, headers: res.headers, data: null });
          return;
        }
        let size = 0;
        const chunks = [];
        res.on('data', chunk => {
          size += chunk.length;
          if (size > maxBytes) {
            try { req.destroy(); } catch {}
            finish(Error('COLLAB_RESPONSE_TOO_LARGE'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', () => finish(Error('COLLAB_NETWORK_ERROR')));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          const ct = String(Array.isArray(res.headers['content-type']) ? res.headers['content-type'][0] : res.headers['content-type'] ?? '').toLowerCase();
          let data = null;
          if (raw && ct.includes('application/json')) {
            try { data = JSON.parse(raw); } catch { data = null; }
          }
          finish(null, { status, headers: res.headers, data });
        });
      },
    );

    req.on('error', () => finish(Error('COLLAB_NETWORK_ERROR')));
    if (payload !== null) req.write(payload);
    req.end();
  });
}

class CollaborationSsoManager {
  constructor({
    origin,
    session,
    getMiddlePlatformToken,
    enabled = true,
    notificationsEnabled = true,
    onStateChange = () => {},
    onLogout = () => {},
    httpRequest = httpJsonRequest,
    exchangeTimeoutMs = EXCHANGE_TIMEOUT_MS,
    rateLimitCooldownMs = RATE_LIMIT_COOLDOWN_MS,
    clock = Date.now,
  }) {
    this.origin = enterpriseOrigin(origin);
    this.session = session;
    this.getMiddlePlatformToken = typeof getMiddlePlatformToken === 'function' ? getMiddlePlatformToken : () => null;
    this.onStateChange = onStateChange;
    this.onLogout = onLogout;
    this.httpRequest = httpRequest;
    this.exchangeTimeoutMs = exchangeTimeoutMs;
    this.rateLimitCooldownMs = rateLimitCooldownMs;
    this.clock = clock;

    this._generation = 0;
    this._flight = null;
    this._autoRetryBlocked = false;
    this._blockedTokenHash = null;
    this._lastTokenHash = null;
    this._cookieHash = null;
    this._rateLimitUntil = 0;

    this._state = {
      enabled: Boolean(enabled),
      origin: this.origin,
      status: 'idle',
      matchedBy: null,
      actor: null,
      lastSyncedAt: null,
      lastError: null,
      errorCode: null,
      sseStatus: 'disconnected',
      notificationsEnabled: notificationsEnabled !== false,
    };
  }

  state() {
    return {
      ...this._state,
      actor: this._state.actor ? { ...this._state.actor, roles: [...this._state.actor.roles] } : null,
    };
  }

  getCookieHash() {
    return this._cookieHash;
  }

  _setState(patch) {
    this._state = { ...this._state, ...patch };
    try {
      this.onStateChange(this.state());
    } catch {}
  }

  setSseStatus(sseStatus) {
    if (!['disconnected', 'connecting', 'connected'].includes(sseStatus)) return;
    if (this._state.sseStatus === sseStatus) return;
    this._setState({ sseStatus });
  }

  setNotificationsEnabled(enabled) {
    const next = Boolean(enabled);
    if (this._state.notificationsEnabled === next) return;
    this._setState({ notificationsEnabled: next });
  }

  async getCookieValue() {
    if (!this.session?.cookies?.get) return null;
    const cookies = (await this.session.cookies.get({ url: this.origin })).filter(
      c => c && c.name === SESSION_COOKIE_NAME,
    );
    if (cookies.length !== 1 || !SESSION_COOKIE_RE.test(cookies[0].value)) return null;
    return cookies[0].value;
  }

  async _writeCookieToSession(targetSession, cookieValue) {
    if (!SESSION_COOKIE_RE.test(cookieValue)) throw Error('COLLAB_COOKIE_INVALID');
    const isHttps = new URL(this.origin).protocol === 'https:';
    await targetSession.cookies.set({
      url: this.origin,
      name: SESSION_COOKIE_NAME,
      value: cookieValue,
      path: '/',
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      expirationDate: Math.floor(this.clock() / 1000) + 7 * 86400,
    });
    await targetSession.cookies.flushStore?.();
  }

  async syncCookieToSession(targetSession) {
    if (!targetSession?.cookies?.set || !targetSession?.cookies?.get) {
      return { synced: false, changed: false, reason: 'invalid_session' };
    }
    const cookieValue = await this.getCookieValue();
    if (!cookieValue) return { synced: false, changed: false, reason: 'no_cookie' };
    const valueHash = hashValue(cookieValue);
    this._cookieHash = valueHash;
    const existing = (await targetSession.cookies.get({ url: this.origin })).filter(
      c => c && c.name === SESSION_COOKIE_NAME,
    );
    if (existing.length === 1 && existing[0].value === cookieValue) {
      return { synced: true, changed: false, valueHash };
    }
    await this._writeCookieToSession(targetSession, cookieValue);
    return { synced: true, changed: true, valueHash };
  }

  async clearCookieFromSession(targetSession) {
    if (typeof targetSession?.cookies?.remove !== 'function') return;
    await targetSession.cookies.remove(this.origin, SESSION_COOKIE_NAME);
    await targetSession.cookies.flushStore?.();
  }

  async syncFromSessionCookie() {
    const generation = this._generation;
    const cookieValue = await this.getCookieValue().catch(() => null);
    if (!cookieValue || generation !== this._generation) return false;
    try {
      const res = await this.httpRequest({
        url: this.origin + '/api/workspace',
        method: 'GET',
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${cookieValue}`,
          Accept: 'application/json',
        },
        timeoutMs: WORKSPACE_TIMEOUT_MS,
        maxBytes: MAX_WORKSPACE_BYTES,
      });
      if (generation !== this._generation) return false;
      if (res.status === 200 && res.data?.actor) {
        this._autoRetryBlocked = false;
        this._blockedTokenHash = null;
        this._rateLimitUntil = 0;
        this._cookieHash = hashValue(cookieValue);
        this._setState({
          status: 'connected',
          matchedBy: this._state.matchedBy || 'manual',
          actor: sanitizeActor(res.data.actor),
          lastSyncedAt: new Date(this.clock()).toISOString(),
          lastError: null,
          errorCode: null,
        });
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async ensureAuthenticated({ reason = 'auto', force = false, signal } = {}) {
    if (!this._state.enabled) return false;
    if (signal?.aborted) return false;

    let token = null;
    try {
      token = this.getMiddlePlatformToken();
    } catch {
      token = null;
    }
    if (typeof token !== 'string' || token.length < 8 || token.length > 8192 || /\s/.test(token)) {
      if (force) {
        this._setState({
          status: 'error',
          actor: null,
          matchedBy: null,
          errorCode: 'MIDDLE_PLATFORM_TOKEN_MISSING',
          lastError: '请先登录企业中台账号后再同步协作中心',
        });
      }
      return false;
    }

    const tokenHash = hashValue(token);
    if (this._blockedTokenHash && this._blockedTokenHash !== tokenHash) {
      this._autoRetryBlocked = false;
      this._blockedTokenHash = null;
      this._rateLimitUntil = 0;
    }
    if (force) {
      this._autoRetryBlocked = false;
      this._blockedTokenHash = null;
      this._rateLimitUntil = 0;
    }
    if (!force && this._autoRetryBlocked) return false;
    if (!force && this._rateLimitUntil > this.clock()) return false;

    if (!force && reason !== 'expired' && this._state.status === 'connected' && this._lastTokenHash === tokenHash) {
      const existing = await this.getCookieValue().catch(() => null);
      if (existing) {
        this._cookieHash = hashValue(existing);
        return true;
      }
    }

    if (this._flight) {
      return waitWithSignal(this._flight, signal);
    }

    const generation = this._generation;
    const flight = this._doExchange({ token, tokenHash, generation }).finally(() => {
      if (this._flight === flight) this._flight = null;
    });
    this._flight = flight;
    return waitWithSignal(flight, signal);
  }

  async _doExchange({ token, tokenHash, generation }) {
    this._setState({
      status: 'exchanging',
      lastError: null,
      errorCode: null,
    });

    let res;
    try {
      res = await this.httpRequest({
        url: this.origin + '/api/auth/middle-platform-exchange',
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'X-Naumi-Desktop-SSO': '1',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: '{}',
        timeoutMs: this.exchangeTimeoutMs,
        maxBytes: MAX_JSON_BYTES,
      });
    } catch {
      if (generation !== this._generation) return false;
      this._setState({
        status: 'error',
        matchedBy: null,
        actor: null,
        errorCode: 'MIDDLE_PLATFORM_UNAVAILABLE',
        lastError: '协作中心或企业中台暂时不可达，请稍后重试',
      });
      return false;
    }

    if (generation !== this._generation) return false;

    if (res.status === 200) {
      if (Array.isArray(res.data?.tenants) && !res.data?.ok) {
        this._autoRetryBlocked = true;
        this._blockedTokenHash = tokenHash;
        this._setState({
          status: 'manual_required',
          matchedBy: null,
          actor: null,
          errorCode: 'TENANT_SELECTION_REQUIRED',
          lastError: '当前账号关联多个协作空间，请手动登录选择空间',
        });
        return false;
      }

      const cookieValue = parseSessionCookie(res.headers?.['set-cookie']);
      if (res.data?.ok !== true || !cookieValue) {
        this._setState({
          status: 'error',
          matchedBy: null,
          actor: null,
          errorCode: 'SSO_COOKIE_INVALID',
          lastError: '协作中心未返回有效的登录凭证，请稍后重试或手动登录',
        });
        return false;
      }

      try {
        await this._writeCookieToSession(this.session, cookieValue);
      } catch {
        if (generation !== this._generation) return false;
        this._setState({
          status: 'error',
          matchedBy: null,
          actor: null,
          errorCode: 'SSO_COOKIE_WRITE_FAILED',
          lastError: '本地会话凭证保存失败，请重试',
        });
        return false;
      }

      if (generation !== this._generation) {
        await this.clearCookieFromSession(this.session).catch(() => {});
        return false;
      }

      this._lastTokenHash = tokenHash;
      this._cookieHash = hashValue(cookieValue);
      this._autoRetryBlocked = false;
      this._blockedTokenHash = null;
      this._rateLimitUntil = 0;

      const matchedBy = ['ding_user_id', 'flower_name'].includes(res.data.matchedBy)
        ? res.data.matchedBy
        : null;
      this._setState({
        status: 'connected',
        matchedBy,
        actor: sanitizeActor(res.data.actor),
        lastSyncedAt: new Date(this.clock()).toISOString(),
        lastError: null,
        errorCode: null,
      });
      return true;
    }

    const code = typeof res.data?.code === 'string' ? cleanText(res.data.code, 64) : '';
    const serverMessage = typeof res.data?.error === 'string' && !res.data.error.includes(token) ? res.data.error : '';

    if (code === 'MIDDLE_PLATFORM_SSO_DISABLED') {
      this._autoRetryBlocked = true;
      this._blockedTokenHash = tokenHash;
      this._setState({
        status: 'disabled',
        matchedBy: null,
        actor: null,
        errorCode: 'MIDDLE_PLATFORM_SSO_DISABLED',
        lastError: sanitizeErrorText(serverMessage, '协作中心尚未开启企业中台自动免登，请手动登录'),
      });
      return false;
    }

    if (res.status === 403 || code === 'ACCOUNT_INACTIVE') {
      this._autoRetryBlocked = true;
      this._blockedTokenHash = tokenHash;
      this._setState({
        status: 'manual_required',
        matchedBy: null,
        actor: null,
        errorCode: code || 'ACCOUNT_INACTIVE',
        lastError: sanitizeErrorText(serverMessage, '协作中心账号已停用或未启用，请联系管理员或手动登录'),
      });
      return false;
    }

    if (res.status === 404 || code === 'ACCOUNT_NOT_FOUND') {
      this._autoRetryBlocked = true;
      this._blockedTokenHash = tokenHash;
      this._setState({
        status: 'manual_required',
        matchedBy: null,
        actor: null,
        errorCode: code || 'ACCOUNT_NOT_FOUND',
        lastError: sanitizeErrorText(serverMessage, '未在协作中心找到匹配的在职账号，请联系管理员同步钉钉组织或手动登录'),
      });
      return false;
    }

    if (res.status === 409 || code === 'IDENTITY_AMBIGUOUS' || code === 'CENTRAL_MANAGED') {
      this._autoRetryBlocked = true;
      this._blockedTokenHash = tokenHash;
      this._setState({
        status: 'manual_required',
        matchedBy: null,
        actor: null,
        errorCode: code || 'IDENTITY_AMBIGUOUS',
        lastError: sanitizeErrorText(
          serverMessage,
          code === 'CENTRAL_MANAGED'
            ? '协作中心已由统一认证托管，请手动登录'
            : '协作中心存在同名账号，无法自动匹配，请手动登录',
        ),
      });
      return false;
    }

    if (res.status === 401 || code === 'MIDDLE_PLATFORM_UNAUTHORIZED') {
      this._setState({
        status: 'error',
        matchedBy: null,
        actor: null,
        errorCode: code || 'MIDDLE_PLATFORM_UNAUTHORIZED',
        lastError: '企业中台登录态已失效，请重新登录中台账号',
      });
      return false;
    }

    if (res.status === 429 || code === 'RATE_LIMITED') {
      this._rateLimitUntil = this.clock() + this.rateLimitCooldownMs;
      this._setState({
        status: 'error',
        matchedBy: null,
        actor: null,
        errorCode: code || 'RATE_LIMITED',
        lastError: '自动免登请求过于频繁，请稍后再试',
      });
      return false;
    }

    this._setState({
      status: 'error',
      matchedBy: null,
      actor: null,
      errorCode: code || 'MIDDLE_PLATFORM_UNAVAILABLE',
      lastError: sanitizeErrorText(serverMessage, '协作中心或企业中台暂时不可达，请稍后重试'),
    });
    return false;
  }

  async logout() {
    this._generation++;
    const cookieValue = await this.getCookieValue().catch(() => null);
    if (cookieValue) {
      try {
        await this.httpRequest({
          url: this.origin + '/api/auth/logout',
          method: 'POST',
          headers: {
            Cookie: `${SESSION_COOKIE_NAME}=${cookieValue}`,
            Origin: this.origin,
            Accept: 'application/json',
          },
          timeoutMs: LOGOUT_TIMEOUT_MS,
          maxBytes: MAX_JSON_BYTES,
        });
      } catch {}
    }
    await this.clearCookieFromSession(this.session).catch(() => {});
    this._autoRetryBlocked = false;
    this._blockedTokenHash = null;
    this._lastTokenHash = null;
    this._cookieHash = null;
    this._rateLimitUntil = 0;
    this._setState({
      status: 'idle',
      matchedBy: null,
      actor: null,
      lastSyncedAt: null,
      lastError: null,
      errorCode: null,
      sseStatus: 'disconnected',
    });
    try {
      this.onLogout();
    } catch {}
  }
}

class CollaborationEventsWatcher {
  constructor({
    origin,
    getCookie,
    ensureAuthenticated = null,
    isNotificationsEnabled = () => true,
    onChanged = () => {},
    onNotification = () => {},
    onStatusChange = () => {},
    httpRequest = httpJsonRequest,
    minBackoffMs = MIN_SSE_BACKOFF_MS,
    maxBackoffMs = MAX_SSE_BACKOFF_MS,
    heartbeatTimeoutMs = SSE_HEARTBEAT_TIMEOUT_MS,
    workspaceTimeoutMs = WORKSPACE_TIMEOUT_MS,
  }) {
    this.origin = enterpriseOrigin(origin);
    this.getCookie = getCookie;
    this.ensureAuthenticated = typeof ensureAuthenticated === 'function' ? ensureAuthenticated : null;
    this.isNotificationsEnabled = typeof isNotificationsEnabled === 'function' ? isNotificationsEnabled : () => true;
    this.onChanged = onChanged;
    this.onNotification = onNotification;
    this.onStatusChange = onStatusChange;
    this.httpRequest = httpRequest;
    this.minBackoffMs = minBackoffMs;
    this.maxBackoffMs = maxBackoffMs;
    this.heartbeatTimeoutMs = heartbeatTimeoutMs;
    this.workspaceTimeoutMs = workspaceTimeoutMs;

    this._stopped = true;
    this._generation = 0;
    this._status = 'disconnected';
    this._backoffMs = minBackoffMs;
    this._authRetryCount = 0;
    this._req = null;
    this._res = null;
    this._reconnectTimer = null;
    this._heartbeatTimer = null;
    this._deltaFlight = null;
    this._deltaPending = false;
    this._deltaController = null;
    this._etag = null;
    this._baselineSeeded = false;
    this._seenNotificationIds = new Set();
  }

  status() {
    return this._status;
  }

  isRunning() {
    return !this._stopped;
  }

  _setStatus(next) {
    if (this._status === next) return;
    this._status = next;
    try {
      this.onStatusChange(next);
    } catch {}
  }

  resetBaseline() {
    this._etag = null;
    this._baselineSeeded = false;
    this._seenNotificationIds.clear();
  }

  start() {
    if (!this._stopped) return;
    this._stopped = false;
    this._authRetryCount = 0;
    this._backoffMs = this.minBackoffMs;
    void this._connect(this._generation);
  }

  reconnectNow() {
    if (this._stopped) {
      this.start();
      return;
    }
    this._generation++;
    this._clearTimers();
    this._destroyStream();
    this._authRetryCount = 0;
    this._backoffMs = this.minBackoffMs;
    void this._connect(this._generation);
  }

  stop() {
    this._stopped = true;
    this._generation++;
    this._deltaPending = false;
    this._clearTimers();
    this._destroyStream();
    try { this._deltaController?.abort(); } catch {}
    this._deltaController = null;
    this._setStatus('disconnected');
  }

  _clearTimers() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._heartbeatTimer) {
      clearTimeout(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }

  _destroyStream() {
    const req = this._req;
    const res = this._res;
    this._req = null;
    this._res = null;
    try { res?.destroy(); } catch {}
    try { req?.destroy(); } catch {}
  }

  _resetHeartbeat(generation) {
    if (this._heartbeatTimer) clearTimeout(this._heartbeatTimer);
    if (this._stopped || generation !== this._generation) return;
    this._heartbeatTimer = setTimeout(() => {
      if (this._stopped || generation !== this._generation) return;
      this._destroyStream();
      this._scheduleReconnect(generation);
    }, this.heartbeatTimeoutMs);
    this._heartbeatTimer.unref?.();
  }

  _scheduleReconnect(generation) {
    if (this._stopped || generation !== this._generation) return;
    this._clearTimers();
    this._setStatus('disconnected');
    const delay = this._backoffMs;
    this._backoffMs = Math.min(this.maxBackoffMs, this._backoffMs * 2);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (!this._stopped && generation === this._generation) {
        void this._connect(generation);
      }
    }, delay);
    this._reconnectTimer.unref?.();
  }

  async _handleUnauthorized(generation) {
    if (this._stopped || generation !== this._generation) return;
    this._clearTimers();
    this._destroyStream();
    this._setStatus('disconnected');
    if (this._authRetryCount > 0 || !this.ensureAuthenticated) {
      this.stop();
      return;
    }
    this._authRetryCount++;
    let ok = false;
    try {
      ok = Boolean(await this.ensureAuthenticated({ reason: 'expired' }));
    } catch {
      ok = false;
    }
    if (!ok || this._stopped || generation !== this._generation) {
      this.stop();
      return;
    }
    this._etag = null;
    this._backoffMs = this.minBackoffMs;
    void this._connect(generation);
  }

  async _connect(generation) {
    if (this._stopped || generation !== this._generation) return;
    this._clearTimers();
    this._destroyStream();
    this._setStatus('connecting');

    let cookieValue = null;
    try {
      cookieValue = await this.getCookie();
    } catch {
      cookieValue = null;
    }
    if (this._stopped || generation !== this._generation) return;
    if (!cookieValue || !SESSION_COOKIE_RE.test(cookieValue)) {
      await this._handleUnauthorized(generation);
      return;
    }

    const url = new URL(this.origin + '/api/events');
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(
      url,
      {
        method: 'GET',
        agent: false,
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${cookieValue}`,
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
        },
      },
      res => {
        if (this._stopped || generation !== this._generation) {
          res.destroy();
          return;
        }
        this._res = res;
        const status = res.statusCode ?? 0;
        if (status === 401) {
          res.resume();
          void this._handleUnauthorized(generation);
          return;
        }
        if (status === 403) {
          res.resume();
          this.stop();
          return;
        }
        const ct = String(Array.isArray(res.headers['content-type']) ? res.headers['content-type'][0] : res.headers['content-type'] ?? '').toLowerCase();
        if (status !== 200 || !ct.includes('text/event-stream')) {
          res.resume();
          this._destroyStream();
          this._scheduleReconnect(generation);
          return;
        }

        this._backoffMs = this.minBackoffMs;
        this._authRetryCount = 0;
        this._setStatus('connected');
        this._resetHeartbeat(generation);

        let buffer = '';
        let pendingCR = false;
        res.setEncoding('utf8');
        res.on('data', chunk => {
          if (this._stopped || generation !== this._generation) return;
          this._resetHeartbeat(generation);
          let text = pendingCR ? '\r' + chunk : chunk;
          pendingCR = text.endsWith('\r');
          if (pendingCR) text = text.slice(0, -1);
          buffer += text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
          // Protect memory if a broken proxy sends unbounded garbage without frame separators
          if (buffer.length > 256 * 1024) {
            this._destroyStream();
            this._scheduleReconnect(generation);
            return;
          }
          let sep;
          while ((sep = buffer.indexOf('\n\n')) !== -1) {
            const rawFrame = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            this._handleFrame(rawFrame, generation);
          }
        });
        res.on('end', () => {
          if (this._stopped || generation !== this._generation) return;
          this._destroyStream();
          this._scheduleReconnect(generation);
        });
        res.on('error', () => {
          if (this._stopped || generation !== this._generation) return;
          this._destroyStream();
          this._scheduleReconnect(generation);
        });
      },
    );

    this._req = req;
    req.on('error', () => {
      if (this._stopped || generation !== this._generation) return;
      this._destroyStream();
      this._scheduleReconnect(generation);
    });
    req.end();
  }

  _handleFrame(rawFrame, generation) {
    if (!rawFrame || this._stopped || generation !== this._generation) return;
    let eventName = 'message';
    const dataLines = [];
    for (const line of rawFrame.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const idx = line.indexOf(':');
      const field = idx === -1 ? line : line.slice(0, idx);
      let value = idx === -1 ? '' : line.slice(idx + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') eventName = value;
      else if (field === 'data') dataLines.push(value);
    }
    if (eventName === 'ready') {
      if (this.isNotificationsEnabled()) {
        if (!this._baselineSeeded) void this.seedBaseline();
        else this._scheduleDeltaCheck();
      }
      return;
    }
    if (eventName === 'changed') {
      try {
        this.onChanged();
      } catch {}
      if (this.isNotificationsEnabled()) {
        this._scheduleDeltaCheck();
      }
      return;
    }
    if (eventName === 'reconnect') {
      this._destroyStream();
      this._scheduleReconnect(generation);
    }
  }

  seedBaseline() {
    return this._runDelta({ seedOnly: true });
  }

  _scheduleDeltaCheck() {
    if (this._stopped) return;
    if (this._deltaFlight) {
      this._deltaPending = true;
      return;
    }
    void this._runDelta({ seedOnly: false });
  }

  async _runDelta({ seedOnly }) {
    if (this._stopped) return;
    if (this._deltaFlight) {
      if (!seedOnly) this._deltaPending = true;
      return this._deltaFlight;
    }
    const generation = this._generation;
    const flight = this._checkWorkspaceDelta({ seedOnly, generation })
      .catch(() => {})
      .finally(() => {
        if (this._deltaFlight === flight) this._deltaFlight = null;
        if (this._deltaPending && !this._stopped && generation === this._generation) {
          this._deltaPending = false;
          void this._runDelta({ seedOnly: false });
        }
      });
    this._deltaFlight = flight;
    return flight;
  }

  _rememberId(id) {
    if (this._seenNotificationIds.has(id)) return;
    this._seenNotificationIds.add(id);
    if (this._seenNotificationIds.size > MAX_SEEN_NOTIFICATIONS) {
      const oldest = this._seenNotificationIds.values().next().value;
      if (oldest !== undefined) this._seenNotificationIds.delete(oldest);
    }
  }

  async _checkWorkspaceDelta({ seedOnly, generation }) {
    if (this._stopped || generation !== this._generation) return;
    let cookieValue = null;
    try {
      cookieValue = await this.getCookie();
    } catch {
      cookieValue = null;
    }
    if (!cookieValue || !SESSION_COOKIE_RE.test(cookieValue) || this._stopped || generation !== this._generation) return;

    const controller = new AbortController();
    this._deltaController = controller;
    let res;
    try {
      res = await this.httpRequest({
        url: this.origin + '/api/workspace',
        method: 'GET',
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${cookieValue}`,
          Accept: 'application/json',
          ...(this._etag && !seedOnly ? { 'If-None-Match': this._etag } : {}),
        },
        timeoutMs: this.workspaceTimeoutMs,
        maxBytes: MAX_WORKSPACE_BYTES,
        signal: controller.signal,
      });
    } finally {
      if (this._deltaController === controller) this._deltaController = null;
    }

    if (this._stopped || generation !== this._generation) return;
    if (res.status === 401) {
      await this._handleUnauthorized(generation);
      return;
    }
    if (res.status === 304) return;
    if (res.status !== 200 || !res.data || typeof res.data !== 'object') return;

    const etag = res.headers?.etag;
    if (typeof etag === 'string' && etag.trim()) this._etag = etag.trim();

    const list = Array.isArray(res.data.notifications) ? res.data.notifications : [];
    if (!this._baselineSeeded || seedOnly) {
      for (const item of list) {
        if (item && typeof item.id === 'string' && item.id) this._rememberId(item.id);
      }
      this._baselineSeeded = true;
      return;
    }

    const fresh = [];
    for (const item of list) {
      if (!item || typeof item.id !== 'string' || !item.id) continue;
      if (!item.read && !this._seenNotificationIds.has(item.id) && fresh.length < MAX_BURST_NOTIFICATIONS) {
        fresh.push(item);
      }
      this._rememberId(item.id);
    }

    if (!this.isNotificationsEnabled()) return;
    for (const item of fresh) {
      try {
        this.onNotification({
          id: item.id,
          title: sanitizeErrorText(item.title, '协作中心提醒'),
          body: cleanText(item.body, 300),
          href: sanitizeCollabHref(item.href),
          createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
        });
      } catch {}
    }
  }
}

module.exports = {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_RE,
  COLLAB_CONFIG_FILE,
  COLLAB_PREFS_DEFAULTS,
  parseSessionCookie,
  sanitizeCollabHref,
  sanitizeActor,
  readCollaborationPrefs,
  saveCollaborationPrefs,
  httpJsonRequest,
  CollaborationSsoManager,
  CollaborationEventsWatcher,
};

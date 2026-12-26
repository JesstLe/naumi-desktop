'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { Readable } = require('node:stream');
const { randomUUID, createHash } = require('node:crypto');
const { protect } = require('./creation-vault.cjs');

const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB safety cap

const hash = v => createHash('sha256').update(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest('hex');

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? v[0] : v;
  }
  return null;
}

function parseContentDispositionFilename(header, fallback) {
  if (typeof header === 'string' && header) {
    const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;\r\n]+)/i.exec(header);
    if (star) {
      try {
        const decoded = decodeURIComponent(star[1].trim());
        const clean = decoded.replace(/[\x00-\x1f\\/]/g, '_').trim();
        if (clean) return clean.slice(0, 180);
      } catch {}
    }
    const plain = /filename\s*=\s*"?([^";\r\n]+)"?/i.exec(header);
    if (plain) {
      const clean = plain[1].replace(/[\x00-\x1f\\/]/g, '_').trim();
      if (clean) return clean.slice(0, 180);
    }
  }
  return fallback;
}

function assertNoSymlinkPath(filePath, { mode = 'file' } = {}) {
  const resolved = path.resolve(filePath);
  const { root } = path.parse(resolved);
  const parts = path.relative(root, resolved).split(path.sep).filter(Boolean);
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (e) {
      if (e.code === 'ENOENT' && mode === 'target-file' && i === parts.length - 1) return null;
      throw Error('BUSINESS_FILE_INVALID');
    }
    if (st.isSymbolicLink()) throw Error('BUSINESS_FILE_INVALID');
    if (i < parts.length - 1 && !st.isDirectory()) throw Error('BUSINESS_FILE_INVALID');
    if (i === parts.length - 1) {
      if (mode === 'file' && !st.isFile()) throw Error('BUSINESS_FILE_INVALID');
      if (mode === 'directory' && !st.isDirectory()) throw Error('BUSINESS_FILE_INVALID');
      if (mode === 'target-file' && st.isDirectory()) throw Error('BUSINESS_FILE_INVALID');
      return st;
    }
  }
  if (mode === 'directory' && parts.length === 0) return fs.lstatSync(root);
  throw Error('BUSINESS_FILE_INVALID');
}

function hashFileAndParts(filePath, { partBytes = 8 * 1024 * 1024, computeParts = false, signal } = {}) {
  const ls = assertNoSymlinkPath(filePath, { mode: 'file' });
  const fd = fs.openSync(filePath, 'r');
  try {
    const s = fs.fstatSync(fd);
    if (!s.isFile() || s.ino !== ls.ino || s.dev !== ls.dev || s.size !== ls.size) {
      throw Error('BUSINESS_FILE_CHANGED');
    }
    const fullHash = createHash('sha256');
    const partHashes = computeParts ? [] : null;
    const chunkBuf = Buffer.allocUnsafe(Math.min(1024 * 1024, Math.max(1, s.size)));
    let pos = 0;
    let partHash = computeParts ? createHash('sha256') : null;
    let partRemaining = partBytes;
    while (pos < s.size) {
      if (signal?.aborted) throw Error('BUSINESS_RESULT_UNKNOWN');
      const toRead = Math.min(chunkBuf.length, s.size - pos, computeParts ? partRemaining : chunkBuf.length);
      const bytesRead = fs.readSync(fd, chunkBuf, 0, toRead, pos);
      if (bytesRead <= 0) throw Error('BUSINESS_FILE_CHANGED');
      const view = chunkBuf.subarray(0, bytesRead);
      fullHash.update(view);
      if (computeParts) {
        partHash.update(view);
        partRemaining -= bytesRead;
        if (partRemaining === 0 || pos + bytesRead === s.size) {
          partHashes.push(partHash.digest('hex'));
          partHash = createHash('sha256');
          partRemaining = partBytes;
        }
      }
      pos += bytesRead;
    }
    const after = fs.fstatSync(fd);
    const current = fs.lstatSync(filePath);
    if (after.size !== s.size || after.mtimeMs !== s.mtimeMs || current.isSymbolicLink() ||
        current.ino !== s.ino || current.dev !== s.dev) {
      throw Error('BUSINESS_FILE_CHANGED');
    }
    return {
      size: s.size,
      mtimeMs: s.mtimeMs,
      ino: s.ino,
      dev: s.dev,
      sha256: fullHash.digest('hex'),
      partHashes,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/** Main-process-only HTTP. Freeze the real business cookie for the whole action.
 * Chromium can transparently resend a POST after a connection reset. Commands have
 * receipts, but /api/assets does not. Use one non-retrying Node request for writes;
 * still take its only authentication cookie from the real Electron Session.
 */
function chromiumRequest({ session, url, method = 'GET', headers = {}, body, streamParts, signal, max = 8 * 1024 * 1024, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const useElectron = method === 'GET' && !!process.versions.electron;
    const request = useElectron
      ? require('electron').net.request({ url, method, session, useSessionCookies: false, redirect: 'error' })
      : (parsedUrl.protocol === 'https:' ? https : http).request(url, { method, agent: false });
    let done = false;
    let activeStream = null;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (activeStream) {
        try { activeStream.destroy(); } catch {}
        activeStream = null;
      }
      error ? reject(error) : resolve(value);
    };
    const abort = () => {
      try { request.destroy ? request.destroy() : request.abort(); } catch {}
      finish(Error('BUSINESS_RESULT_UNKNOWN'));
    };
    const timer = setTimeout(abort, timeoutMs);
    request.on('error', () => finish(Error('BUSINESS_RESULT_UNKNOWN')));
    request.on('redirect', abort);
    request.on('login', (_auth, callback) => callback());
    for (const [key, value] of Object.entries(headers)) request.setHeader(key, value);
    request.on('response', response => {
      if (!useElectron && response.statusCode >= 300 && response.statusCode < 400 && response.statusCode !== 304) {
        response.resume();
        abort();
        return;
      }
      let size = 0;
      const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > max) {
          try { request.destroy ? request.destroy() : request.abort(); } catch {}
          finish(Error('BUSINESS_RESPONSE_TOO_LARGE'));
        } else {
          chunks.push(chunk);
        }
      });
      response.on('error', () => finish(Error('BUSINESS_RESULT_UNKNOWN')));
      response.on('end', () => {
        if (response.statusCode === 304) {
          finish(null, { status: 304, headers: response.headers || {}, data: null });
          return;
        }
        const contentType = response.headers['content-type'];
        if (!String(Array.isArray(contentType) ? contentType[0] : contentType).toLowerCase().includes('application/json')) {
          finish(Error('BUSINESS_RESPONSE_INVALID'));
          return;
        }
        let data;
        try {
          data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          finish(Error('BUSINESS_RESPONSE_INVALID'));
          return;
        }
        finish(null, { status: response.statusCode, headers: response.headers || {}, data });
      });
    });
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });

    if (Array.isArray(streamParts)) {
      (async () => {
        try {
          for (const part of streamParts) {
            if (done) return;
            if (part.buffer) {
              if (!request.write(part.buffer)) {
                await new Promise(r => request.once('drain', r));
              }
            } else if (part.filePath) {
              const rs = fs.createReadStream(part.filePath, {
                ...(part.start !== undefined ? { start: part.start } : {}),
                ...(part.end !== undefined ? { end: part.end } : {}),
                highWaterMark: 256 * 1024,
              });
              activeStream = rs;
              await new Promise((resPart, rejPart) => {
                rs.on('error', rejPart);
                rs.on('end', resPart);
                rs.on('data', chunk => {
                  if (done) { rs.destroy(); return; }
                  if (!request.write(chunk)) {
                    rs.pause();
                    request.once('drain', () => { if (!done) rs.resume(); });
                  }
                });
              });
              activeStream = null;
            }
          }
          if (!done) request.end();
        } catch {
          abort();
        }
      })();
      return;
    }

    if (body !== undefined) request.write(body);
    request.end();
  });
}

function nodeDownloadStream({ url, headers = {}, signal, timeoutMs = 180000 }) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const req = (parsedUrl.protocol === 'https:' ? https : http).request(url, { method: 'GET', agent: false, headers });
    let settled = false;
    const failReq = err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try { req.destroy(); } catch {}
      reject(err);
    };
    const onAbort = () => failReq(Error('BUSINESS_RESULT_UNKNOWN'));
    const timer = setTimeout(onAbort, timeoutMs);
    req.on('error', () => failReq(Error('BUSINESS_DOWNLOAD_FAILED')));
    req.on('response', res => {
      if (settled) { res.resume(); return; }
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        settled = true;
        reject(Error('BUSINESS_DOWNLOAD_FAILED'));
        return;
      }
      settled = true;
      resolve({ status: res.statusCode, headers: res.headers || {}, stream: res, abort: () => { try { req.destroy(); } catch {} } });
    });
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    req.end();
  });
}

class EncryptedBusinessStore {
  constructor({ root, safeStorage, protectPath = protect }) {
    Object.assign(this, { root, safeStorage, protectPath });
  }
  crypto() {
    if (!this.safeStorage.isEncryptionAvailable() || this.safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      throw Error('BUSINESS_OS_VAULT_UNAVAILABLE');
    }
  }
  file(key) { return path.join(this.root, hash(key) + '.vault'); }
  read(key) {
    this.crypto();
    const file = this.file(key);
    if (!fs.existsSync(file)) return null;
    const s = fs.lstatSync(file);
    if (s.isSymbolicLink() || !s.isFile() || s.size > 32 * 1024 * 1024) throw Error('BUSINESS_STORE_INVALID');
    this.protectPath(file);
    try {
      return JSON.parse(this.safeStorage.decryptString(fs.readFileSync(file)));
    } catch {
      throw Error('BUSINESS_STORE_INVALID');
    }
  }
  write(key, value) {
    this.crypto();
    if (fs.existsSync(this.root) && (!fs.lstatSync(this.root).isDirectory() || fs.lstatSync(this.root).isSymbolicLink())) {
      throw Error('BUSINESS_STORE_INVALID');
    }
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.protectPath(this.root, { directory: true });
    const file = this.file(key);
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, this.safeStorage.encryptString(JSON.stringify(value)), { flag: 'wx', mode: 0o600 });
      this.protectPath(temp);
      fs.renameSync(temp, file);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
}

class BusinessSession {
  constructor({ origin, session, root, safeStorage, contract, request = chromiumRequest, downloadRequest, protectPath, ensureAuthenticated }) {
    Object.assign(this, { origin, session, contract, request, downloadRequest, ensureAuthenticated });
    this.store = new EncryptedBusinessStore({ root, safeStorage, protectPath });
    this.flights = new Map();
    this.running = 0;
    this._workspaceCache = null;
  }

  descriptor() {
    let operationStoreReady = true;
    try { this.store.crypto(); } catch { operationStoreReady = false; }
    return {
      protocolVersion: 1,
      commands: Object.keys(this.contract.commands),
      features: ['v2-commands', 'etag', 'stream-upload', 'multipart-upload', 'download'],
      operationStoreReady,
      uploadRecovery: 'manual_if_unknown',
    };
  }

  invalidateCache() {
    this._workspaceCache = null;
  }

  async readCookie() {
    const cookies = (await this.session.cookies.get({ url: this.origin })).filter(x => x.name === 'design_ops_session');
    if (cookies.length !== 1 || !/^[A-Za-z0-9_-]{20,512}$/.test(cookies[0].value)) return null;
    return 'design_ops_session=' + cookies[0].value;
  }

  async cookie({ signal, allowAuth = true, authState } = {}) {
    const current = await this.readCookie();
    if (current) return current;
    if (allowAuth && !authState?.attempted && typeof this.ensureAuthenticated === 'function') {
      if (authState) authState.attempted = true;
      let ok = false;
      try {
        ok = Boolean(await this.ensureAuthenticated({ reason: 'missing', signal }));
      } catch {
        ok = false;
      }
      if (ok) {
        const refreshed = await this.readCookie();
        if (refreshed) return refreshed;
      }
    }
    throw Error('BUSINESS_LOGIN_REQUIRED');
  }

  async http(cookie, endpoint, { method = 'GET', body, streamParts, contentType, headers = {}, signal, timeoutMs } = {}) {
    const reqHeaders = {
      Cookie: cookie,
      Accept: 'application/json',
      ...(method === 'POST' || method === 'PUT'
        ? { Origin: this.origin, ...(contentType ? { 'Content-Type': contentType } : method === 'POST' ? { 'Content-Type': 'application/json' } : {}) }
        : {}),
      ...headers,
    };
    return this.request({
      session: this.session,
      url: this.origin + endpoint,
      method,
      headers: reqHeaders,
      ...(body !== undefined ? { body } : {}),
      ...(streamParts !== undefined ? { streamParts } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      signal,
    });
  }

  async fetchWorkspace(cookie, signal, { allowAuthRetry = true, authState } = {}) {
    const cookieHash = hash(cookie);
    if (this._workspaceCache && this._workspaceCache.cookieHash !== cookieHash) {
      this.invalidateCache();
    }
    const extraHeaders = {};
    if (this._workspaceCache?.etag && this._workspaceCache.cookieHash === cookieHash) {
      extraHeaders['If-None-Match'] = this._workspaceCache.etag;
    }
    const r = await this.http(cookie, '/api/workspace', { signal, headers: extraHeaders });
    if (r.status === 304) {
      if (this._workspaceCache && this._workspaceCache.cookieHash === cookieHash) {
        const nextEtag = headerValue(r.headers, 'etag');
        if (nextEtag) this._workspaceCache.etag = nextEtag;
        return { cookie, workspace: structuredClone(this._workspaceCache.workspace) };
      }
      // Cache vanished concurrently: fetch fresh once without If-None-Match.
      const fresh = await this.http(cookie, '/api/workspace', { signal });
      if (fresh.status !== 200) {
        throw Error(fresh.status === 401 ? 'BUSINESS_LOGIN_REQUIRED' : fresh.status === 403 ? 'BUSINESS_ACCESS_DENIED' : 'BUSINESS_UNAVAILABLE');
      }
      this.contract.actorKey(fresh.data?.actor);
      if (!Array.isArray(fresh.data?.tasks)) throw Error('BUSINESS_WORKSPACE_INVALID');
      const freshEtag = headerValue(fresh.headers, 'etag');
      if (freshEtag) this._workspaceCache = { etag: freshEtag, workspace: structuredClone(fresh.data), cookieHash };
      return { cookie, workspace: fresh.data };
    }
    if (r.status === 401) {
      this.invalidateCache();
      if (allowAuthRetry && !authState?.attempted && typeof this.ensureAuthenticated === 'function') {
        if (authState) authState.attempted = true;
        let ok = false;
        try {
          ok = Boolean(await this.ensureAuthenticated({ reason: 'expired', signal }));
        } catch {
          ok = false;
        }
        if (ok) {
          const nextCookie = await this.readCookie();
          if (nextCookie) {
            return this.fetchWorkspace(nextCookie, signal, { allowAuthRetry: false, authState });
          }
        }
      }
      throw Error('BUSINESS_LOGIN_REQUIRED');
    }
    if (r.status !== 200) {
      throw Error(r.status === 403 ? 'BUSINESS_ACCESS_DENIED' : 'BUSINESS_UNAVAILABLE');
    }
    this.contract.actorKey(r.data?.actor);
    if (!Array.isArray(r.data?.tasks)) throw Error('BUSINESS_WORKSPACE_INVALID');
    const etag = headerValue(r.headers, 'etag');
    if (etag) {
      this._workspaceCache = { etag, workspace: structuredClone(r.data), cookieHash };
    } else if (this._workspaceCache) {
      this.invalidateCache();
    }
    return { cookie, workspace: r.data };
  }

  async workspace(cookie, signal) {
    return (await this.fetchWorkspace(cookie, signal)).workspace;
  }

  effectiveActor(workspace) {
    if (workspace?.operationsRequestsReadOnly === true) {
      return {
        ...workspace.actor,
        operationsRequestsReadOnly: true,
        operationsScope: { ...(workspace.actor?.operationsScope || {}), readOnly: true },
      };
    }
    return workspace.actor;
  }

  context(workspace, sessionId) {
    const value = this.store.read('context:' + sessionId);
    if (!value) return null;
    if (value.origin !== this.origin || !this.contract.sameActor(value.actor, workspace.actor)) {
      throw Error('BUSINESS_CONTEXT_ACCOUNT_CHANGED');
    }
    this.contract.selectContext(workspace, value.refs);
    return value;
  }

  async perform(input, { signal } = {}) {
    const c = this.contract;
    c.only(input, ['action', 'sessionId', 'expectedActor', 'selection', 'expectedContextVersion', 'command', 'input', 'operationId', 'file', 'download']);
    c.sessionId(input.sessionId);
    if (!['workspace', 'context.read', 'context.select', 'context.clear', 'command', 'operation.read', 'operation.recover', 'asset.upload', 'asset.download'].includes(input.action)) {
      c.fail('BUSINESS_ACTION_UNSUPPORTED');
    }
    if (this.running >= 4) c.fail('BUSINESS_BUSY_NO_REPLAY');
    this.running++;
    try {
      const authState = { attempted: false };
      const initialCookie = await this.cookie({ signal, allowAuth: true, authState });
      const fetched = await this.fetchWorkspace(initialCookie, signal, { allowAuthRetry: true, authState });
      const cookie = fetched.cookie;
      const workspace = fetched.workspace;
      const actor = c.actorKey(workspace.actor);
      if (input.expectedActor && !c.sameActor(input.expectedActor, actor) || await this.readCookie() !== cookie) {
        c.fail('BUSINESS_ACCOUNT_CHANGED');
      }
      if (input.action === 'workspace') {
        return { origin: this.origin, workspace, operationStoreReady: this.descriptor().operationStoreReady };
      }
      if (input.action === 'asset.download') {
        return await this.downloadAsset(cookie, input.download, signal);
      }
      if (input.action.startsWith('context.')) {
        if (input.action === 'context.read') {
          const old = this.store.read('context:' + input.sessionId);
          if (old && (!c.sameActor(old.actor, actor) || old.origin !== this.origin)) {
            return { context: null, state: 'account_changed', clearVersion: old.version, actor };
          }
          return { context: this.context(workspace, input.sessionId), actor };
        }
        const old = this.store.read('context:' + input.sessionId);
        if (input.action !== 'context.clear' && old && (!c.sameActor(old.actor, actor) || old.origin !== this.origin)) {
          c.fail('BUSINESS_CONTEXT_ACCOUNT_CHANGED');
        }
        if (!Number.isSafeInteger(input.expectedContextVersion) || input.expectedContextVersion !== (old?.version ?? 0)) {
          c.fail('BUSINESS_CONTEXT_CONFLICT');
        }
        const value = {
          origin: this.origin,
          actor,
          sessionId: input.sessionId,
          version: (old?.version ?? 0) + 1,
          refs: input.action === 'context.clear' ? {} : c.selectContext(workspace, input.selection),
        };
        this.store.write('context:' + input.sessionId, value);
        return { context: value, actor };
      }
      if (!c.uuid.test(input.operationId || '')) c.fail('BUSINESS_OPERATION_ID_REQUIRED');
      const old = this.store.read('operation:' + input.operationId);
      if (old && (old.origin !== this.origin || old.sessionId !== input.sessionId || !c.sameActor(old.actor, actor))) {
        c.fail('BUSINESS_OPERATION_BINDING_CHANGED');
      }
      if (input.action === 'operation.read') {
        return {
          operationId: input.operationId,
          status: old?.status ?? 'not_found',
          result: old?.status === 'acknowledged' ? old.result : undefined,
          recoverable: old?.kind === 'command',
        };
      }
      if (input.action === 'operation.recover') {
        if (!old) c.fail('BUSINESS_OPERATION_NOT_FOUND');
        if (old.status === 'acknowledged') return { operationId: input.operationId, status: old.status, result: old.result };
        if (old.status === 'rejected') return { operationId: input.operationId, status: 'rejected', error: old.error };
        if (old.kind !== 'command') {
          return { operationId: input.operationId, status: 'unknown', recoverable: false, reason: 'UPLOAD_RECEIPT_RECONCILIATION_REQUIRED' };
        }
        return await this.execute(old, cookie, workspace, signal);
      }
      const context = this.context(workspace, input.sessionId);
      if (input.expectedContextVersion !== undefined && input.expectedContextVersion !== (context?.version ?? 0)) {
        c.fail('BUSINESS_CONTEXT_CONFLICT');
      }
      let payload, kind, digestSource, uploadMeta;
      if (input.action === 'command') {
        payload = c.command(input.command, input.input);
        if (!c.mayCommand(this.effectiveActor(workspace), payload.name)) c.fail('BUSINESS_ROLE_REQUIRED');
        c.contextAllows(workspace, context, payload.name, payload.input);
        kind = 'command';
        digestSource = payload;
      } else {
        const validated = this.validateUploadFile(input.file, workspace, actor, context, signal);
        payload = validated.payload;
        digestSource = validated.digestSource;
        uploadMeta = validated.uploadMeta;
        kind = 'upload';
      }
      const digest = hash(c.stable(digestSource));
      if (old) {
        if (old.digest !== digest || old.kind !== kind) c.fail('BUSINESS_IDEMPOTENCY_CONFLICT');
        return {
          operationId: input.operationId,
          status: old.status === 'pending' ? 'unknown' : old.status,
          result: old.status === 'acknowledged' ? old.result : undefined,
          recoverable: old.kind === 'command',
        };
      }
      const intent = {
        version: 1,
        origin: this.origin,
        actor,
        sessionId: input.sessionId,
        operationId: input.operationId,
        kind,
        payload,
        digest,
        status: 'pending',
        contextVersion: context?.version ?? 0,
        context,
      };
      // Never persist base64 file content in pending intent if we can avoid bloat? Wait: existing v1 wrote intent then stripped content after send; keep identical semantics for legacy, and for localPath keep metadata only.
      this.store.write('operation:' + input.operationId, kind === 'upload' && payload.localPath ? { ...intent, payload: digestSource } : intent);
      return await this.execute(intent, cookie, workspace, signal, uploadMeta);
    } finally {
      this.running--;
    }
  }

  validateUploadFile(fileInput, workspace, actor, context, signal) {
    const c = this.contract;
    c.only(fileInput, ['name', 'content', 'localPath', 'size', 'sha256', 'taskId', 'productId', 'purpose']);
    const f = fileInput;
    const hasContent = f.content !== undefined;
    const hasLocalPath = f.localPath !== undefined;
    if (typeof f.name !== 'string' || !f.name || f.name.length > 180 || /[\\/\x00-\x1f]/.test(f.name) ||
        hasContent === hasLocalPath || (f.taskId && f.productId)) {
      c.fail('BUSINESS_FILE_INVALID');
    }
    if (f.purpose && !['reference', 'white-image'].includes(f.purpose)) {
      c.fail('BUSINESS_FILE_INVALID');
    }
    const purpose = f.purpose || 'reference';

    let verifiedSize, mode, partHashes = null, fileStat = null;
    if (hasContent) {
      if (typeof f.content !== 'string' || f.content.length > 28 * 1024 * 1024 || !f.content) {
        c.fail('BUSINESS_FILE_INVALID');
      }
      const bytes = Buffer.from(f.content, 'base64');
      if (!bytes.length || bytes.length > c.MAX_FILE || bytes.toString('base64') !== f.content || hash(bytes) !== f.sha256) {
        c.fail('BUSINESS_FILE_HASH_INVALID');
      }
      verifiedSize = bytes.length;
      mode = 'base64';
    } else {
      if (typeof f.localPath !== 'string' || !f.localPath || f.localPath.includes('\0') || !path.isAbsolute(f.localPath)) {
        c.fail('BUSINESS_FILE_INVALID');
      }
      if (typeof f.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(f.sha256)) {
        c.fail('BUSINESS_FILE_HASH_INVALID');
      }
      const initialStat = assertNoSymlinkPath(f.localPath, { mode: 'file' });
      if (f.size !== undefined && f.size !== initialStat.size) c.fail('BUSINESS_FILE_INVALID');
      if (initialStat.size < 1) c.fail('BUSINESS_FILE_INVALID');

      const maxDirect = c.MAX_DIRECT_UPLOAD || (128 * 1024 * 1024);
      const maxMultipart = c.MAX_MULTIPART_UPLOAD || (1024 * 1024 * 1024);
      const partBytes = c.MULTIPART_PART_BYTES || (8 * 1024 * 1024);
      const isProductMultipart = Boolean(f.productId && initialStat.size > c.MAX_FILE);
      const isTaskArchiveMultipart = Boolean(
        f.taskId && initialStat.size > maxDirect && purpose === 'reference' && c.isArchiveFileName?.(f.name)
      );
      if (isProductMultipart || isTaskArchiveMultipart) {
        if (initialStat.size > maxMultipart) c.fail('BUSINESS_FILE_INVALID');
        mode = 'multipart';
      } else {
        if (initialStat.size > maxDirect) c.fail('BUSINESS_FILE_INVALID');
        mode = 'stream';
      }

      const hashed = hashFileAndParts(f.localPath, {
        partBytes,
        computeParts: mode === 'multipart',
        signal,
      });
      if (hashed.sha256 !== f.sha256) c.fail('BUSINESS_FILE_HASH_INVALID');
      verifiedSize = hashed.size;
      partHashes = hashed.partHashes;
      fileStat = { size: hashed.size, mtimeMs: hashed.mtimeMs, ino: hashed.ino, dev: hashed.dev };
    }

    // Authorize taskId / productId AFTER validating file integrity & hash (preserves existing error order).
    const effActor = this.effectiveActor(workspace);
    if (f.taskId) {
      if (typeof f.taskId !== 'string' || !c.uuid.test(f.taskId)) c.fail('BUSINESS_FILE_INVALID');
      const task = workspace.tasks.find(x => x.id === f.taskId);
      const mayProduce = typeof c.mayProduceDesign === 'function'
        ? c.mayProduceDesign(effActor)
        : (effActor.roles || []).includes('designer') || (effActor.roles || []).includes('design_admin');
      if (!mayProduce || effActor.operationsScope?.readOnly === true || task?.assigneeId !== actor.id) {
        c.fail('BUSINESS_ASSIGNEE_REQUIRED');
      }
      c.contextAllows(workspace, context, 'task.claim', { id: f.taskId });
    } else {
      if (!f.productId || typeof f.productId !== 'string' || !c.uuid.test(f.productId) ||
          !workspace.products?.some(x => x.id === f.productId) ||
          !(effActor.roles || []).some(x => ['operations', 'operations_lead', 'owner'].includes(x))) {
        c.fail('BUSINESS_PRODUCT_REQUIRED');
      }
      if (context?.refs.taskId) c.fail('BUSINESS_CONTEXT_TARGET_MISMATCH');
      c.contextAllows(workspace, context, 'product.save', { id: f.productId });
    }

    const digestSource = hasContent
      ? { ...f }
      : {
          name: f.name,
          size: verifiedSize,
          sha256: f.sha256,
          ...(f.taskId ? { taskId: f.taskId } : {}),
          ...(f.productId ? { productId: f.productId } : {}),
          ...(f.purpose ? { purpose: f.purpose } : {}),
        };
    const payload = { ...f, ...(hasLocalPath ? { size: verifiedSize } : {}) };
    return { payload, digestSource, uploadMeta: { mode, verifiedSize, partHashes, fileStat, purpose } };
  }

  async execute(intent, cookie, workspace, signal, uploadMeta) {
    const existing = this.flights.get(intent.operationId);
    if (existing) return existing;
    const run = this.send(intent, cookie, workspace, signal, uploadMeta).finally(() => this.flights.delete(intent.operationId));
    this.flights.set(intent.operationId, run);
    return run;
  }

  async sendMultipartUpload(f, cookie, uploadMeta, signal) {
    const c = this.contract;
    const partBytes = c.MULTIPART_PART_BYTES || (8 * 1024 * 1024);
    const { verifiedSize, partHashes, fileStat, purpose } = uploadMeta;
    const startRes = await this.http(cookie, '/api/assets/multipart', {
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({
        action: 'start',
        file: {
          name: f.name,
          ...(f.taskId ? { taskId: f.taskId } : { productId: f.productId }),
          purpose,
          size: verifiedSize,
          hashes: partHashes,
        },
      }),
      signal,
      timeoutMs: 60000,
    });
    if (startRes.status < 200 || startRes.status >= 300) {
      return { status: startRes.status, data: startRes.data };
    }
    if (startRes.data?.asset && c.uuid.test(startRes.data.asset.id || '')) {
      return { status: startRes.status, data: startRes.data.asset };
    }
    const ticket = startRes.data?.ticket;
    const confirmedParts = Array.isArray(startRes.data?.parts) ? startRes.data.parts : null;
    if (typeof ticket !== 'string' || !confirmedParts) {
      throw Error('BUSINESS_ACK_INVALID');
    }
    const count = partHashes.length;
    const done = new Set();
    for (const p of confirmedParts) {
      const expectedLen = Math.min(partBytes, verifiedSize - (p.number - 1) * partBytes);
      if (Number.isInteger(p.number) && p.number >= 1 && p.number <= count &&
          p.size === expectedLen && p.sha === partHashes[p.number - 1]) {
        done.add(p.number);
      }
    }
    const fd = fs.openSync(f.localPath, 'r');
    let alreadyComplete = false;
    try {
      for (let n = 1; n <= count; n++) {
        if (done.has(n) || alreadyComplete) continue;
        if (signal?.aborted) throw Error('BUSINESS_RESULT_UNKNOWN');
        const offset = (n - 1) * partBytes;
        const partLen = Math.min(partBytes, verifiedSize - offset);
        const buf = Buffer.allocUnsafe(partLen);
        let filled = 0;
        while (filled < partLen) {
          const read = fs.readSync(fd, buf, filled, partLen - filled, offset + filled);
          if (read <= 0) throw Error('BUSINESS_FILE_CHANGED');
          filled += read;
        }
        const partSha = hash(buf);
        if (partSha !== partHashes[n - 1]) throw Error('BUSINESS_FILE_CHANGED');
        const putRes = await this.http(cookie, '/api/assets/multipart', {
          method: 'PUT',
          contentType: 'application/octet-stream',
          headers: {
            'Content-Length': String(partLen),
            'X-Upload-Ticket': ticket,
            'X-Part-Number': String(n),
            'X-Part-SHA256': partSha,
          },
          body: buf,
          signal,
          timeoutMs: 120000,
        });
        if (putRes.status < 200 || putRes.status >= 300) {
          return { status: putRes.status, data: putRes.data };
        }
        if (putRes.data?.complete === true) {
          alreadyComplete = true;
          break;
        }
        if (putRes.data?.number !== n || putRes.data?.size !== partLen || putRes.data?.sha !== partSha) {
          throw Error('BUSINESS_ACK_INVALID');
        }
      }
      const after = fs.fstatSync(fd);
      if (fileStat && (after.size !== fileStat.size || after.mtimeMs !== fileStat.mtimeMs ||
          after.ino !== fileStat.ino || after.dev !== fileStat.dev)) {
        throw Error('BUSINESS_FILE_CHANGED');
      }
    } finally {
      fs.closeSync(fd);
    }

    const finishRes = await this.http(cookie, '/api/assets/multipart', {
      method: 'POST',
      contentType: 'application/json',
      headers: { 'X-Upload-Ticket': ticket },
      body: JSON.stringify({ action: 'finish' }),
      signal,
      timeoutMs: 120000,
    });
    if (finishRes.status < 200 || finishRes.status >= 300) {
      return { status: finishRes.status, data: finishRes.data };
    }
    return { status: finishRes.status, data: finishRes.data?.asset };
  }

  async send(intent, cookie, workspace, signal, uploadMeta) {
    const c = this.contract;
    const context = intent.context;
    if (context) c.selectContext(workspace, context.refs);
    if (intent.kind === 'command') {
      if (!c.mayCommand(this.effectiveActor(workspace), intent.payload.name)) c.fail('BUSINESS_ROLE_REQUIRED');
      c.contextAllows(workspace, context, intent.payload.name, intent.payload.input);
    }
    try {
      let r;
      if (intent.kind === 'command') {
        r = await this.http(cookie, '/api/commands', {
          method: 'POST',
          body: JSON.stringify({ name: intent.payload.name, input: { ...intent.payload.input, _idempotencyKey: intent.operationId } }),
          signal,
        });
      } else if (uploadMeta?.mode === 'multipart') {
        r = await this.sendMultipartUpload(intent.payload, cookie, uploadMeta, signal);
      } else if (uploadMeta?.mode === 'stream') {
        const f = intent.payload;
        const boundary = 'naumi-' + randomUUID();
        const prefixParts = [];
        for (const field of ['taskId', 'productId', 'purpose']) {
          if (f[field]) {
            prefixParts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n${f[field]}\r\n`));
          }
        }
        prefixParts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${f.name.replace(/"/g, '_')}"\r\nContent-Type: application/octet-stream\r\n\r\n`));
        const headerBuf = Buffer.concat(prefixParts);
        const footerBuf = Buffer.from(`\r\n--${boundary}--\r\n`);
        const totalLength = headerBuf.length + uploadMeta.verifiedSize + footerBuf.length;
        r = await this.http(cookie, '/api/assets', {
          method: 'POST',
          contentType: 'multipart/form-data; boundary=' + boundary,
          headers: { 'Content-Length': String(totalLength) },
          streamParts: [
            { buffer: headerBuf },
            { filePath: f.localPath },
            { buffer: footerBuf },
          ],
          signal,
          timeoutMs: 180000,
        });
      } else {
        const f = intent.payload;
        const boundary = 'naumi-' + randomUUID();
        const parts = [];
        for (const field of ['taskId', 'productId', 'purpose']) {
          if (f[field]) {
            parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n${f[field]}\r\n`));
          }
        }
        parts.push(
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${f.name.replace(/"/g, '_')}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
          Buffer.from(f.content, 'base64'),
          Buffer.from(`\r\n--${boundary}--\r\n`),
        );
        r = await this.http(cookie, '/api/assets', {
          method: 'POST',
          body: Buffer.concat(parts),
          contentType: 'multipart/form-data; boundary=' + boundary,
          signal,
        });
      }

      if (r.status >= 200 && r.status < 300) {
        if (intent.kind === 'command' && r.data?.ok !== true || intent.kind === 'upload' && !c.uuid.test(r.data?.id || '')) {
          throw Error('BUSINESS_ACK_INVALID');
        }
        intent.status = 'acknowledged';
        intent.result = intent.kind === 'command' ? r.data.result : r.data;
        this.invalidateCache();
      } else {
        intent.status = r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429 ? 'rejected' : 'unknown';
        intent.error = { status: r.status, code: typeof r.data?.code === 'string' ? r.data.code : 'BUSINESS_COMMAND_REJECTED' };
        if (intent.status === 'unknown') this.invalidateCache();
      }
    } catch {
      intent.status = 'unknown';
      intent.error = { code: 'BUSINESS_RESULT_UNKNOWN' };
      this.invalidateCache();
    }
    // Successful upload stores only metadata, not the file body. It is never automatically uploaded again.
    if (intent.kind === 'upload') {
      const { content, localPath, ...metadata } = intent.payload;
      intent.payload = metadata;
    }
    this.store.write('operation:' + intent.operationId, intent);
    if (await this.readCookie() !== cookie) c.fail('BUSINESS_ACCOUNT_CHANGED_NO_REPLAY');
    return {
      operationId: intent.operationId,
      status: intent.status,
      ...(intent.status === 'acknowledged' ? { result: intent.result } : { error: intent.error }),
      recoverable: intent.kind === 'command',
    };
  }

  async downloadAsset(cookie, download, signal) {
    const c = this.contract;
    c.only(download, ['kind', 'id', 'assetId', 'targetPath']);
    if (!['asset', 'task-archive', 'template'].includes(download.kind)) c.fail('BUSINESS_DOWNLOAD_INVALID');
    if (typeof download.id !== 'string' || !c.uuid.test(download.id)) c.fail('BUSINESS_OBJECT_ID_INVALID');
    if (download.assetId !== undefined && download.assetId !== '') {
      if (download.kind !== 'task-archive') c.fail('BUSINESS_DOWNLOAD_INVALID');
      if (typeof download.assetId !== 'string' || !c.uuid.test(download.assetId)) c.fail('BUSINESS_OBJECT_ID_INVALID');
    }
    if (typeof download.targetPath !== 'string' || !download.targetPath || download.targetPath.includes('\0') || !path.isAbsolute(download.targetPath)) {
      c.fail('BUSINESS_FILE_INVALID');
    }
    const targetPath = path.resolve(download.targetPath);
    const targetDir = path.dirname(targetPath);
    // Ensure parent exists and contains no symlinks, and target itself is not a symlink or directory.
    assertNoSymlinkPath(targetDir, { mode: 'directory' });
    assertNoSymlinkPath(targetPath, { mode: 'target-file' });

    let endpoint;
    if (download.kind === 'asset') {
      endpoint = `/api/assets/${download.id}`;
    } else if (download.kind === 'task-archive') {
      endpoint = `/api/tasks/${download.id}/archive` + (download.assetId ? `?assetId=${download.assetId}` : '');
    } else {
      endpoint = `/api/templates/${download.id}/download`;
    }

    const headers = { Cookie: cookie, Accept: '*/*' };
    let res;
    if (typeof this.downloadRequest === 'function') {
      res = await this.downloadRequest({ session: this.session, url: this.origin + endpoint, headers, signal });
    } else if (this.request === chromiumRequest) {
      res = await nodeDownloadStream({ url: this.origin + endpoint, headers, signal });
    } else {
      res = await this.request({ session: this.session, url: this.origin + endpoint, method: 'GET', headers, responseType: 'stream', signal });
    }

    const status = res?.status;
    if (status !== 200) {
      try { res?.stream?.resume?.(); } catch {}
      try { res?.abort?.(); } catch {}
      if (status === 401) { this.invalidateCache(); c.fail('BUSINESS_LOGIN_REQUIRED'); }
      if (status === 403) c.fail('BUSINESS_ACCESS_DENIED');
      if (status === 404) c.fail('BUSINESS_OBJECT_NOT_FOUND');
      if (status === 413) c.fail('BUSINESS_FILE_TOO_LARGE');
      c.fail('BUSINESS_DOWNLOAD_FAILED');
    }

    const tempPath = path.join(targetDir, `.naumi-dl-${randomUUID()}.tmp`);
    const hasher = createHash('sha256');
    let bytes = 0;
    let renamed = false;
    let ws = null;
    let wsClosed = null;
    try {
      ws = fs.createWriteStream(tempPath, { flags: 'wx', mode: 0o600 });
      wsClosed = new Promise(resolve => {
        if (ws.closed) resolve();
        else ws.once('close', resolve);
      });
      const wsFinished = new Promise((resolve, reject) => {
        ws.once('finish', resolve);
        ws.once('error', reject);
      });
      // Prevent unhandledRejection if source/abort fails and destroys ws before await wsFinished.
      wsFinished.catch(() => {});
      const source = res.stream
        ? res.stream
        : res.body !== undefined
          ? Readable.from([Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body)])
          : null;
      if (!source) throw Error('BUSINESS_DOWNLOAD_FAILED');

      await new Promise((resolve, reject) => {
        let failed = false;
        const failPipe = err => {
          if (failed) return;
          failed = true;
          signal?.removeEventListener('abort', onAbort);
          try { source.destroy?.(); } catch {}
          try { res.abort?.(); } catch {}
          try { ws.destroy(); } catch {}
          reject(err);
        };
        const onAbort = () => failPipe(Error('BUSINESS_RESULT_UNKNOWN'));
        if (signal?.aborted) { onAbort(); return; }
        signal?.addEventListener('abort', onAbort, { once: true });
        source.on('error', () => failPipe(Error('BUSINESS_DOWNLOAD_FAILED')));
        ws.on('error', () => failPipe(Error('BUSINESS_DOWNLOAD_FAILED')));
        source.on('data', chunk => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += buf.length;
          if (bytes > MAX_DOWNLOAD_BYTES) {
            failPipe(Error('BUSINESS_FILE_TOO_LARGE'));
            return;
          }
          hasher.update(buf);
          if (!ws.write(buf)) {
            source.pause();
            ws.once('drain', () => { if (!failed) source.resume(); });
          }
        });
        source.on('end', () => {
          signal?.removeEventListener('abort', onAbort);
          if (!failed) {
            ws.end();
            resolve();
          }
        });
      });
      await wsFinished;
      await wsClosed;

      if (await this.readCookie() !== cookie) c.fail('BUSINESS_ACCOUNT_CHANGED');
      assertNoSymlinkPath(targetPath, { mode: 'target-file' });
      fs.renameSync(tempPath, targetPath);
      renamed = true;

      const contentType = String(headerValue(res.headers, 'content-type') || 'application/octet-stream').split(';')[0].trim() || 'application/octet-stream';
      const filename = parseContentDispositionFilename(headerValue(res.headers, 'content-disposition'), path.basename(targetPath));
      return {
        ok: true,
        path: targetPath,
        bytes,
        sha256: hasher.digest('hex'),
        contentType,
        filename,
      };
    } finally {
      if (!renamed) {
        if (ws && !ws.closed) {
          try { ws.destroy(); } catch {}
          if (wsClosed) await wsClosed;
        }
        if (fs.existsSync(tempPath)) {
          try { fs.unlinkSync(tempPath); } catch {}
        }
      }
    }
  }
}

module.exports = { BusinessSession, EncryptedBusinessStore, chromiumRequest, nodeDownloadStream };

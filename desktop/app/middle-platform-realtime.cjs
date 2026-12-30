'use strict';

/**
 * Naumi 常驻桌面端 ↔ 企业中台实时双向长连接客户端：
 * - 连接 wss://<origin>/ws/realtime?token=<jwt>&clientType=desktop&deviceId=...
 * - 维护 25s PING/PONG 保活 + 指数退避断线重连（2s..30s）
 * - 收到 DESKTOP_COMMAND 或重连后补拉 PENDING 队列 → 幂等去重 + 原子 CAS ack → 交给本地原生 DSH 执行 → report 回传结果
 * - 遇到 1008 / 401 / 403 立即停止重连（避免停用员工后无效重试风暴）
 */
const os = require('node:os');
const fs = require('node:fs');
const {atomic} = require('./profile.cjs');

// Keep only unsent results. Bind ciphertext to the original employee/device
// and never persist account tokens, prompts or executable commands here.
function reportStore({file, vault, owner}) {
  const available = () => vault?.isEncryptionAvailable() && vault.getSelectedStorageBackend?.() !== 'basic_text';
  return {
    load() {
      if (!fs.existsSync(file)) return [];
      if (!available() || !fs.lstatSync(file).isFile()) throw Error('REMOTE_OUTBOX_UNAVAILABLE');
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      const data = JSON.parse(vault.decryptString(Buffer.from(record.value, 'base64')));
      if (data.owner !== owner || !Array.isArray(data.reports)) throw Error('REMOTE_OUTBOX_MISMATCH');
      return data.reports;
    },
    save(reports) {
      if (!available()) throw Error('REMOTE_OUTBOX_UNAVAILABLE');
      const value = vault.encryptString(JSON.stringify({owner,reports})).toString('base64');
      atomic(file, {version:1,value});
    },
  };
}

const HEARTBEAT_MS = 25000;
const PONG_TIMEOUT_MS = 15000;
const MIN_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 30000;
const MAX_RECENT_TASKS = 20;

function toWebSocketOrigin(httpOrigin) {
  const u = new URL(httpOrigin);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.origin;
}

class MiddlePlatformRealtimeClient {
  constructor({
    getAuth,
    deviceId,
    deviceName = os.hostname(),
    clientVersion = '0.4.49',
    onCommand,
    onModelsUpdated = null,
    onSkillShared = null,
    onSkillShareResponded = null,
    reportStorage,
    canExecute = () => true,
    onStateChange = () => {},
    onUnauthorized = () => {},
    fetcher = globalThis.fetch,
    WebSocketImpl = globalThis.WebSocket,
    heartbeatMs = HEARTBEAT_MS,
    pongTimeoutMs = PONG_TIMEOUT_MS,
  } = {}) {
    this.getAuth = getAuth;
    this.deviceId = String(deviceId || '').trim();
    this.deviceName = String(deviceName || 'Naumi-Desktop').slice(0, 96);
    this.clientVersion = String(clientVersion || '0.4.49').slice(0, 32);
    this.onCommand = onCommand;
    this.onModelsUpdated = onModelsUpdated;
    this.onSkillShared = onSkillShared;
    this.onSkillShareResponded = onSkillShareResponded;
    this.canExecute = canExecute;
    this._generation = 0;
    this._reportStore = reportStorage;
    this._pendingReports = new Map();
    this._queued = new Set();
    this._syncTimer = null;
    this._syncFlight = null;
    this._ackUncertain = new Set();
    try {
      this._pendingReports = new Map(reportStorage?.load() ?? []);
    } catch { this._storeUnavailable = true; }
    this.onStateChange = onStateChange;
    this.onUnauthorized = onUnauthorized;
    this.fetcher = fetcher;
    this.WebSocketImpl = WebSocketImpl;
    this.heartbeatMs = heartbeatMs;
    this.pongTimeoutMs = pongTimeoutMs;

    this._stopped = true;
    this._ws = null;
    this._reconnectTimer = null;
    this._pingTimer = null;
    this._pongTimer = null;
    this._backoffMs = MIN_BACKOFF_MS;
    this._taskQueue = Promise.resolve();
    this._seenTasks = new Set(this._pendingReports.keys());
    this._recentTasks = [];
    this._state = {
      status: 'disconnected',
      deviceId: this.deviceId,
      deviceName: this.deviceName,
      connectedAt: null,
      lastPingAt: null,
      lastCommandAt: null,
      activeTaskId: null,
      error: null,
    };
  }

  state() {
    return {
      ...this._state,
      recentTasks: this._recentTasks.slice(0, MAX_RECENT_TASKS),
    };
  }

  _setState(patch) {
    this._state = { ...this._state, ...patch };
    try { this.onStateChange(this.state()); } catch {}
  }

  _recordTask(entry) {
    const idx = this._recentTasks.findIndex(t => t.taskId === entry.taskId);
    if (idx >= 0) {
      this._recentTasks[idx] = { ...this._recentTasks[idx], ...entry, updatedAt: new Date().toISOString() };
    } else {
      this._recentTasks.unshift({ ...entry, updatedAt: new Date().toISOString() });
      if (this._recentTasks.length > MAX_RECENT_TASKS) this._recentTasks.length = MAX_RECENT_TASKS;
    }
    try { this.onStateChange(this.state()); } catch {}
  }

  start() {
    if (!this._stopped) return;
    this._stopped = false;
    if (this._storeUnavailable) {
      this._stopped = true;
      this._setState({status:'disconnected',error:'REMOTE_OUTBOX_UNAVAILABLE'});
      return;
    }
    this._backoffMs = MIN_BACKOFF_MS;
    this._connect();
  }

  stop() {
    this._generation++;
    this._syncFlight=null;
    this._stopped = true;
    clearTimeout(this._syncTimer);
    this._syncTimer = null;
    this._clearTimers();
    if (this._ws) {
      try { this._ws.close(1000, 'client shutdown'); } catch {}
      this._ws = null;
    }
    this._setState({ status: 'disconnected', activeTaskId: null, error: null });
  }

  reconnectNow() {
    if (this._stopped) return;
    this._backoffMs = MIN_BACKOFF_MS;
    this._clearTimers();
    if (this._ws) {
      try { this._ws.close(1000, 'reconnect requested'); } catch {}
      this._ws = null;
    }
    this._connect();
  }

  _clearTimers() {
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
    if (this._pongTimer) { clearTimeout(this._pongTimer); this._pongTimer = null; }
  }

  _scheduleReconnect(reason) {
    if (this._stopped) return;
    this._clearTimers();
    const delay = this._backoffMs;
    this._backoffMs = Math.min(MAX_BACKOFF_MS, Math.round(this._backoffMs * 1.8));
    this._setState({ status: 'reconnecting', error: reason || null });
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (!this._stopped) this._connect();
    }, delay);
    this._reconnectTimer.unref?.();
  }

  _connect() {
    if (this._stopped || !this.WebSocketImpl) return;
    const auth = this.getAuth?.();
    if (!auth?.origin || !auth?.token || !this.deviceId) {
      this._setState({ status: 'disconnected', error: 'REALTIME_AUTH_MISSING' });
      return;
    }
    this._clearTimers();
    this._setState({ status: 'connecting', error: null });

    let ws;
    try {
      const wsOrigin = toWebSocketOrigin(auth.origin);
      const qs = new URLSearchParams({
        token: auth.token,
        clientType: 'desktop',
        deviceId: this.deviceId,
        deviceName: this.deviceName,
        clientVersion: this.clientVersion,
      });
      ws = new this.WebSocketImpl(`${wsOrigin}/ws/realtime?${qs.toString()}`);
    } catch (err) {
      this._scheduleReconnect(err.message || 'WS_INIT_FAILED');
      return;
    }
    this._ws = ws;

    const onMessage = ev => {
      if (this._ws !== ws) return;
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.type === 'CONNECTED') {
        this._backoffMs = MIN_BACKOFF_MS;
        this._setState({ status: 'connected', connectedAt: new Date().toISOString(), error: null });
        this._startHeartbeat(ws);
        void this.catchUpPending();
        try { this.onSkillShared?.({ kind: 'catchup' }); } catch {}
      } else if (msg.type === 'PONG') {
        if (this._pongTimer) { clearTimeout(this._pongTimer); this._pongTimer = null; }
        this._setState({ lastPingAt: new Date().toISOString() });
      } else if (msg.type === 'DESKTOP_COMMAND' && msg.data?.taskId) {
        this._enqueueTask(msg.data);
      } else if (msg.type === 'MODELS_UPDATED') {
        try { this.onModelsUpdated?.(msg.data ?? {}); } catch {}
      } else if (msg.type === 'SKILL_SHARED') {
        try { this.onSkillShared?.({ kind: 'received', share: msg.data ?? {} }); } catch {}
      } else if (msg.type === 'SKILL_SHARE_RESPONDED') {
        try { this.onSkillShareResponded?.(msg.data ?? {}); } catch {}
      }
    };

    const onClose = ev => {
      if (this._ws !== ws) return;
      this._ws = null;
      this._clearTimers();
      if (this._stopped) return;
      // 1008 = Policy Violation (invalid/revoked JWT)
      if (ev?.code === 1008) {
        this._generation++;
        this._stopped = true;
        this._setState({ status: 'unauthorized', error: 'REALTIME_UNAUTHORIZED' });
        try { this.onUnauthorized(); } catch {}
        return;
      }
      this._scheduleReconnect(ev?.reason || `WS_CLOSED_${ev?.code ?? 0}`);
    };

    const onError = () => {
      if (this._ws !== ws || this._stopped) return;
      // Close event handles reconnect cleanly
    };

    if (typeof ws.addEventListener === 'function') {
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', onClose);
      ws.addEventListener('error', onError);
    } else if (typeof ws.on === 'function') {
      ws.on('message', data => onMessage({ data }));
      ws.on('close', (code, reason) => onClose({ code, reason: String(reason || '') }));
      ws.on('error', onError);
    }
  }

  _startHeartbeat(ws) {
    if (this._pingTimer) clearInterval(this._pingTimer);
    this._pingTimer = setInterval(() => {
      if (this._stopped || this._ws !== ws) return;
      try {
        if (ws.readyState === 1) {
          ws.send('PING');
          if (this._pongTimer) clearTimeout(this._pongTimer);
          this._pongTimer = setTimeout(() => {
            if (this._ws === ws) {
              try { ws.close(4000, 'pong timeout'); } catch {}
            }
          }, this.pongTimeoutMs);
          this._pongTimer.unref?.();
        }
      } catch {}
    }, this.heartbeatMs);
    this._pingTimer.unref?.();
  }

  async _api(method, endpoint, body) {
    const auth = this.getAuth?.();
    if (!auth?.origin || !auth?.token) throw Error('REALTIME_AUTH_MISSING');
    const generation = this._generation;
    const resp = await this.fetcher(auth.origin + endpoint, {
      method,
      redirect: 'error',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer ' + auth.token,
        'User-Agent': 'Mozilla/5.0 NaumiDesktop/' + this.clientVersion,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    if (generation !== this._generation || this._stopped) throw Error('REALTIME_STOPPED');
    if (resp.status === 401 || resp.status === 403) {
      this._generation++;
      this._stopped = true;
      this._clearTimers();
      if (this._ws) { try { this._ws.close(1008); } catch {} this._ws = null; }
      this._setState({ status: 'unauthorized', error: 'REALTIME_UNAUTHORIZED' });
      try { this.onUnauthorized(); } catch {}
      throw Error('REALTIME_UNAUTHORIZED');
    }
    const json = await resp.json();
    if (generation !== this._generation || this._stopped) throw Error('REALTIME_STOPPED');
    if (!resp.ok || json?.code !== 200) {
      throw Error(json?.msg || `REALTIME_HTTP_${resp.status}`);
    }
    return json.data;
  }

  _scheduleSync() {
    if (this._stopped || this._syncTimer) return;
    this._syncTimer = setTimeout(() => {
      this._syncTimer = null;
      void this.catchUpPending();
    }, 30000);
    this._syncTimer.unref?.();
  }

  _saveReports() {
    try { this._reportStore?.save([...this._pendingReports]); }
    catch { this._setState({error:'REMOTE_OUTBOX_WRITE_FAILED'}); }
  }

  async _sendReport(taskId, body, generation) {
    if (this._stopped || this._generation !== generation) return;
    try {
      await this._api('POST', '/api/open/desktop/remote-tasks/'+encodeURIComponent(taskId)+'/report', body);
      if (generation !== this._generation) return;
      this._pendingReports.delete(taskId);
      this._saveReports();
      this._recordTask({taskId,status:body.status,sessionId:body.sessionId,
        resultPreview:body.resultText?.slice(0,200),errorMessage:body.errorMessage});
    } catch {
      this._recordTask({taskId,status:'REPORT_PENDING',outcome:body.status});
      this._scheduleSync();
    }
  }

  async catchUpPending() {
    if (this._stopped) return;
    if (this._syncFlight) return this._syncFlight;
    const generation = this._generation;
    const sync = async () => {
      // Serialize retries behind any original report still in flight.
      for (const [id, body] of this._pendingReports) {
        this._taskQueue = this._taskQueue.then(async () => {
          if (this._pendingReports.get(id) === body) await this._sendReport(id,body,generation);
        });
      }
      const qs = new URLSearchParams({status:'PENDING',deviceId:this.deviceId,limit:'20'});
      const items = await this._api('GET','/api/open/desktop/remote-tasks?'+qs);
      if (generation !== this._generation || this._stopped || !Array.isArray(items)) return;
      for (const task of items) {
        if (!task?.taskId) continue;
        this._ackUncertain.delete(String(task.taskId));
        this._enqueueTask(task);
      }
    };
    const flight=sync().catch(()=>{if(generation===this._generation)this._scheduleSync();})
      .finally(()=>{if(this._syncFlight===flight)this._syncFlight=null;});
    this._syncFlight=flight;
    return this._syncFlight;
  }

  _enqueueTask(task) {
    const taskId=String(task?.taskId || '').trim();
    if (!taskId || this._stopped || this._queued.has(taskId) || this._seenTasks.has(taskId) ||
        this._pendingReports.has(taskId) || this._ackUncertain.has(taskId)) return;
    const generation=this._generation;
    this._queued.add(taskId);
    this._recordTask({taskId,prompt:String(task.prompt||'').slice(0,200),source:task.source||'WEB',status:'QUEUED'});
    this._taskQueue=this._taskQueue.then(()=>this._processTask({...task,taskId},generation))
      .finally(()=>this._queued.delete(taskId)).catch(()=>this._scheduleSync());
  }

  async _processTask(task, generation) {
    const {taskId}=task;
    const current=()=>!this._stopped && generation===this._generation;
    if (!current()) return;
    if (!this.canExecute()) { this._scheduleSync(); return; }
    this._setState({activeTaskId:taskId});
    this._recordTask({taskId,status:'CLAIMING'});
    try {
      let ack;
      try {
        ack=await this._api('POST','/api/open/desktop/remote-tasks/'+encodeURIComponent(taskId)+'/ack',{deviceId:this.deviceId});
        if (typeof ack?.claimed !== 'boolean') throw Error('INVALID_ACK');
      } catch {
        if (current()) {
          this._ackUncertain.add(taskId);
          this._recordTask({taskId,status:'ACK_UNKNOWN'});
          this._scheduleSync();
        }
        return;
      }
      if (!current()) return;
      if (!ack.claimed) {
        this._recordTask({taskId,status:ack.status||'SKIPPED'});
        return;
      }
      this._seenTasks.add(taskId);
      if (this._seenTasks.size>512) this._seenTasks.delete(this._seenTasks.values().next().value);
      this._setState({lastCommandAt:new Date().toISOString()});
      this._recordTask({taskId,status:'RUNNING'});
      if (!current()) return;
      let body;
      try {
        if (!this.canExecute()) throw Error('REMOTE_BACKEND_UNAVAILABLE');
        if (typeof this.onCommand!=='function') throw Error('REMOTE_EXECUTOR_UNAVAILABLE');
        const outcome=await this.onCommand(task);
        body={deviceId:this.deviceId,status:['FAILED','CANCELLED'].includes(outcome?.status)?outcome.status:'COMPLETED',
          resultText:typeof outcome?.resultText==='string'?outcome.resultText:'',
          errorMessage:typeof outcome?.errorMessage==='string'?outcome.errorMessage:null,
          sessionId:typeof outcome?.sessionId==='string'?outcome.sessionId:null};
      } catch (err) {
        body={deviceId:this.deviceId,status:'FAILED',errorMessage:String(err?.message||'REMOTE_EXECUTION_FAILED').slice(0,480)};
      }
      this._pendingReports.set(taskId,body);
      this._saveReports();
      await this._sendReport(taskId,body,generation);
    } finally {
      if (current() && this._state.activeTaskId===taskId) this._setState({activeTaskId:null});
    }
  }
}

module.exports = {MiddlePlatformRealtimeClient,toWebSocketOrigin,reportStore};

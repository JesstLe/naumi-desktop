'use strict';

/**
 * Naumi 常驻桌面端 ↔ 企业中台实时双向长连接客户端：
 * - 连接 wss://<origin>/ws/realtime?token=<jwt>&clientType=desktop&deviceId=...
 * - 维护 25s PING/PONG 保活 + 指数退避断线重连（2s..30s）
 * - 收到 DESKTOP_COMMAND 或重连后补拉 PENDING 队列 → 幂等去重 + 原子 CAS ack → 交给本地原生 DSH 执行 → report 回传结果
 * - 遇到 1008 / 401 / 403 立即停止重连（避免停用员工后无效重试风暴）
 */
const os = require('node:os');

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
    clientVersion = '0.4.32',
    onCommand,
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
    this.clientVersion = String(clientVersion || '0.4.32').slice(0, 32);
    this.onCommand = onCommand;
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
    this._seenTasks = new Set();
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
    this._backoffMs = MIN_BACKOFF_MS;
    this._connect();
  }

  stop() {
    this._stopped = true;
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
      } else if (msg.type === 'PONG') {
        if (this._pongTimer) { clearTimeout(this._pongTimer); this._pongTimer = null; }
        this._setState({ lastPingAt: new Date().toISOString() });
      } else if (msg.type === 'DESKTOP_COMMAND' && msg.data?.taskId) {
        this._enqueueTask(msg.data);
      }
    };

    const onClose = ev => {
      if (this._ws !== ws) return;
      this._ws = null;
      this._clearTimers();
      if (this._stopped) return;
      // 1008 = Policy Violation (invalid/revoked JWT)
      if (ev?.code === 1008) {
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
    if (resp.status === 401 || resp.status === 403) {
      this._stopped = true;
      this._clearTimers();
      if (this._ws) { try { this._ws.close(1008); } catch {} this._ws = null; }
      this._setState({ status: 'unauthorized', error: 'REALTIME_UNAUTHORIZED' });
      try { this.onUnauthorized(); } catch {}
      throw Error('REALTIME_UNAUTHORIZED');
    }
    const json = await resp.json();
    if (!resp.ok || json?.code !== 200) {
      throw Error(json?.msg || `REALTIME_HTTP_${resp.status}`);
    }
    return json.data;
  }

  async catchUpPending() {
    if (this._stopped) return;
    try {
      const qs = new URLSearchParams({ status: 'PENDING', deviceId: this.deviceId, limit: '20' });
      const items = await this._api('GET', `/api/open/desktop/remote-tasks?${qs.toString()}`);
      if (Array.isArray(items)) {
        for (const task of items) {
          if (task?.taskId) this._enqueueTask(task);
        }
      }
    } catch {}
  }

  _enqueueTask(task) {
    const taskId = String(task?.taskId || '').trim();
    if (!taskId || this._seenTasks.has(taskId)) return;
    this._seenTasks.add(taskId);
    if (this._seenTasks.size > 512) {
      this._seenTasks.delete(this._seenTasks.values().next().value);
    }
    this._recordTask({
      taskId,
      prompt: String(task.prompt || '').slice(0, 200),
      source: task.source || 'WEB',
      status: 'QUEUED',
    });
    this._taskQueue = this._taskQueue
      .then(() => this._processTask(task))
      .catch(() => {});
  }

  async _processTask(task) {
    const taskId = String(task.taskId);
    if (this._stopped) return;
    try {
      const ack = await this._api('POST', `/api/open/desktop/remote-tasks/${encodeURIComponent(taskId)}/ack`, {
        deviceId: this.deviceId,
      });
      if (!ack?.claimed) {
        this._recordTask({ taskId, status: ack?.status || 'SKIPPED' });
        return;
      }
      this._setState({ activeTaskId: taskId, lastCommandAt: new Date().toISOString() });
      this._recordTask({ taskId, status: 'RUNNING' });

      if (typeof this.onCommand !== 'function') {
        throw Error('REMOTE_EXECUTOR_UNAVAILABLE');
      }
      const outcome = await this.onCommand(task);
      const status = outcome?.status === 'FAILED' || outcome?.status === 'CANCELLED' ? outcome.status : 'COMPLETED';
      const resultText = typeof outcome?.resultText === 'string' ? outcome.resultText : '';
      const errorMessage = typeof outcome?.errorMessage === 'string' ? outcome.errorMessage : null;
      const sessionId = typeof outcome?.sessionId === 'string' ? outcome.sessionId : null;

      await this._api('POST', `/api/open/desktop/remote-tasks/${encodeURIComponent(taskId)}/report`, {
        deviceId: this.deviceId,
        status,
        resultText,
        errorMessage,
        sessionId,
      });
      this._recordTask({
        taskId,
        status,
        sessionId,
        resultPreview: resultText.slice(0, 200),
        errorMessage,
      });
    } catch (err) {
      const msg = String(err?.message || 'REMOTE_EXECUTION_FAILED').slice(0, 480);
      this._recordTask({ taskId, status: 'FAILED', errorMessage: msg });
      if (msg !== 'REALTIME_UNAUTHORIZED') {
        await this._api('POST', `/api/open/desktop/remote-tasks/${encodeURIComponent(taskId)}/report`, {
          deviceId: this.deviceId,
          status: 'FAILED',
          errorMessage: msg,
        }).catch(() => {});
      }
    } finally {
      if (this._state.activeTaskId === taskId) {
        this._setState({ activeTaskId: null });
      }
    }
  }
}

module.exports = {
  MiddlePlatformRealtimeClient,
  toWebSocketOrigin,
};

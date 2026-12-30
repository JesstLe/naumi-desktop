'use strict';

/**
 * Naumi 中台生态零密钥 PAT 桥接会话（v0.4.29 核心改造模块）
 *
 * 端云分工原则：
 * 1. 本机 dsh (DeepSeek Harness) 保留重执行内核（本地文件/浏览器RPA/长链自主循环/个人插件）；
 * 2. 中台服务器统一管控 New API 模型密钥、AI 积分扣费、@MallDataScope 数据权限与企业 AI 技能库；
 * 3. 本模块仅在 Electron 主进程持有加密的 naumi-pat-... 个人访问令牌，严禁向渲染层或网页泄露原始令牌。
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { normalizeOrigin } = require('./deep-link.cjs');
const skillShare = require('./skill-share.cjs');

const CONFIG_FILE = 'naumi-middle-platform.json';
const SKILLS_DIR = 'middle-platform-skills';
const SHARED_SKILLS_DIR = 'shared-skills';
const INLINE_FALLBACK_MAX_BYTES = 8 * 1024 * 1024;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MODEL_FIELDS = ['id', 'object', 'created', 'owned_by', 'naumi_provider_name', 'naumi_capability', 'naumi_credit_cost'];
const ARCHIVE_FIELDS = ['externalSessionId', 'botName', 'sceneType', 'title', 'summary', 'status',
  'messages', 'toolSteps', 'ossAssetKeys', 'messageCount'];

function selectFields(record, fields) {
  return Object.fromEntries(fields.filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]));
}

function modelList(res) {
  if (!Array.isArray(res?.data) || res.data.some(m => typeof m?.id !== 'string' || !m.id.trim())) {
    throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
  }
  return res.data.map(m => selectFields(m, MODEL_FIELDS));
}

function toolManifest(res) {
  if (!Array.isArray(res?.data?.tools)) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
  return res.data;
}

function requestError(status) {
  const codes = { 401: 'PAT_UNAUTHORIZED', 402: 'INSUFFICIENT_CREDITS', 403: 'FORBIDDEN' };
  return Object.assign(Error('MIDDLE_PLATFORM_' + (codes[status] || `HTTP_${status}`)), { status });
}

async function confirmEnterpriseText(dialog, window, { origin, model, cost, prompt, signal }) {
  const result = await dialog.showMessageBox(window, {
    type: 'question', title: '企业中台 · 单次文本请求',
    message: `发送给 ${model}？中台标价 ${cost} 积分`,
    detail: `${origin}\n仅发送以下文本，不包含会话历史、工具及附件。实际扣费以中台回执为准。\n\n${prompt}`,
    buttons: ['取消', '确认发送'], defaultId: 0, cancelId: 0, signal,
  });
  return result.response === 1;
}

function employee(user) {
  if (!user?.userId || (user.roleKeys != null && !Array.isArray(user.roleKeys))) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
  return selectFields(user, ['userId', 'nickName', 'deptName', 'roleKeys', 'creditBalance', 'monthlyQuota']);
}

function atomicWrite(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, filePath);
}

function validatePat(pat) {
  if (typeof pat !== 'string') throw Error('MIDDLE_PLATFORM_PAT_INVALID');
  const trimmed = pat.trim();
  if (!trimmed.startsWith('naumi-pat-') || trimmed.length < 18 || trimmed.length > 256 || /\s/.test(trimmed)) {
    throw Error('MIDDLE_PLATFORM_PAT_INVALID');
  }
  return trimmed;
}

function sanitizeSkillSlug(code) {
  return String(code || 'skill')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'naumi-skill';
}

function renderSkillMarkdown(skill) {
  const slug = sanitizeSkillSlug(skill.skillCode);
  const title = String(skill.skillName || slug).replace(/\r?\n/g, ' ');
  const desc = String(skill.description || 'Naumi 中台同步的企业 AI 技能').replace(/\r?\n/g, ' ');
  const sysPrompt = String(skill.systemPrompt || '');
  const userTpl = String(skill.userPromptTemplate || '');
  return [
    '---',
    `name: ${slug}`,
    `description: ${desc}`,
    '---',
    '',
    `# ${title}`,
    '',
    `- 技能编码：\`${skill.skillCode || slug}\``,
    `- 技能分类：\`${skill.category || 'OPS_SOP'}\``,
    `- 同步来源：Naumi 企业中台技能库（人走 Skill 留）`,
    '',
    '## 专家执行规范',
    '',
    sysPrompt,
    '',
    '## 标准输入模板',
    '',
    '```text',
    userTpl,
    '```',
    '',
  ].join('\n');
}

class MiddlePlatformSession {
  constructor({ home, safeStorage = null, fetcher = globalThis.fetch, deviceName = os.hostname(), confirmText } = {}) {
    if (!home) throw Error('MIDDLE_PLATFORM_HOME_REQUIRED');
    this.home = path.resolve(home);
    this.safeStorage = safeStorage;
    this.fetcher = fetcher;
    this.confirmText = confirmText;
    this._textCommands = new Set();
    this.deviceName = String(deviceName || 'Naumi-Desktop').slice(0, 96);
    this.configPath = path.join(this.home, CONFIG_FILE);
    this.skillsRoot = path.join(this.home, SKILLS_DIR);
    this.sharedSkillsRoot = path.join(this.home, SHARED_SKILLS_DIR);
    this.running = 0;
    this._binding = 0;
    this._connectAttempt = 0;
    this._skillRefresh = 0;
    this._hbTimer = null;
    this._meta = {
      modelCount: 0,
      toolCount: 0,
      skillCount: 0,
      lastHeartbeatAt: null,
      lastSyncAt: null,
      lastError: null,
    };
  }

  _canEncrypt() {
    try {
      return Boolean(
        this.safeStorage &&
          typeof this.safeStorage.isEncryptionAvailable === 'function' &&
          this.safeStorage.isEncryptionAvailable() &&
          this.safeStorage.getSelectedStorageBackend?.() !== 'basic_text'
      );
    } catch {
      return false;
    }
  }

  _encodePat(pat) {
    if (this._canEncrypt()) {
      return { encrypted: true, value: this.safeStorage.encryptString(pat).toString('base64') };
    }
    throw Error('MIDDLE_PLATFORM_VAULT_UNAVAILABLE');
  }

  _decodePat(record) {
    if (!record || typeof record.value !== 'string') return null;
    if (record.encrypted) {
      if (!this._canEncrypt()) throw Error('MIDDLE_PLATFORM_VAULT_UNAVAILABLE');
      return this.safeStorage.decryptString(Buffer.from(record.value, 'base64'));
    }
    throw Error('MIDDLE_PLATFORM_VAULT_UNAVAILABLE');
  }

  readConfig() {
    if (!fs.existsSync(this.configPath)) return null;
    const st = fs.lstatSync(this.configPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 65536) {
      throw Error('MIDDLE_PLATFORM_CONFIG_INVALID');
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
    } catch {
      throw Error('MIDDLE_PLATFORM_CONFIG_INVALID');
    }
    if (!parsed || parsed.version !== 1) throw Error('MIDDLE_PLATFORM_CONFIG_INVALID');
    const origin = normalizeOrigin(parsed.origin);
    const pat = this._decodePat(parsed.pat);
    if (!pat) return null;
    return {
      origin,
      pat,
      authType: parsed.authType === 'sso' ? 'sso' : 'pat',
      deviceName: parsed.deviceName || this.deviceName,
      connectedAt: parsed.connectedAt || null,
    };
  }

  /** 对外返回脱敏连接状态（绝对不暴露明文 PAT） */
  state() {
    try {
      const cfg = this.readConfig();
      if (!cfg) {
        return {
          connected: false,
          origin: null,
          patMasked: null,
          deviceName: this.deviceName,
          skillsRoot: this.skillsRoot,
          ...this._meta,
        };
      }
      const patMasked = cfg.authType === 'sso' ? null : `${cfg.pat.slice(0, 14)}****${cfg.pat.slice(-4)}`;
      return {
        connected: true,
        authType: cfg.authType,
        origin: cfg.origin,
        patMasked,
        deviceName: cfg.deviceName,
        connectedAt: cfg.connectedAt,
        skillsRoot: this.skillsRoot,
        ...this._meta,
      };
    } catch (error) {
      return {
        connected: false,
        origin: null,
        patMasked: null,
        deviceName: this.deviceName,
        skillsRoot: this.skillsRoot,
        ...this._meta,
        lastError: error.message,
      };
    }
  }

  async _request(endpoint, { method = 'GET', body, originOverride, patOverride, signal } = {}) {
    const binding = this._binding;
    const exchange = endpoint === '/api/open/sso/exchange';
    const cfg = originOverride && (exchange || patOverride) ? { origin: originOverride, pat: patOverride } : this.readConfig();
    if (!cfg) throw Error('MIDDLE_PLATFORM_NOT_CONNECTED');
    const url = cfg.origin + endpoint;
    const headers = {
      Accept: 'application/json',
      ...(!exchange && { Authorization: `Bearer ${cfg.pat}` }),
      'X-Naumi-Desktop-Version': '0.4.50',
      ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
    };
    // The gateway waits up to 60 seconds for a full non-streaming upstream reply.
    const timeoutSig = AbortSignal.timeout(endpoint === '/api/open/v1/chat/completions' ? 75000 : 18000);
    const mergedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;

    this.running++;
    try {
      const resp = await this.fetcher(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: mergedSig,
      });
      if (!resp.ok) {
        await resp.body?.cancel().catch(() => {});
        throw requestError(resp.status);
      }
      const reader = resp.body?.getReader();
      const chunks = []; let bytes = 0;
      if (reader) {
        try {
          while (true) {
            const {value, done} = await reader.read(); if (done) break;
            bytes += value.byteLength;
            if (bytes > MAX_JSON_BYTES) throw Error('MIDDLE_PLATFORM_RESPONSE_TOO_LARGE');
            chunks.push(Buffer.from(value));
          }
        } catch (error) { await reader.cancel().catch(() => {}); throw error; }
        finally { reader.releaseLock(); }
      }
      const text = Buffer.concat(chunks).toString('utf8');
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
      }
      if (binding !== this._binding) throw Error('MIDDLE_PLATFORM_BINDING_CHANGED');
      if (!json || typeof json !== 'object' || Array.isArray(json)) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
      if (json.code !== undefined && json.code !== 200) {
        if (!Number.isInteger(json.code)) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
        throw requestError(json.code);
      }
      return json;
    } catch (error) {
      if (!originOverride && binding === this._binding && error.status === 401) {
        this.disconnect();
        this._meta.lastError = error.message;
      }
      throw error;
    } finally {
      this.running--;
    }
  }

  async profile() {
    return employee((await this._request('/api/auth/me'))?.data?.user);
  }

  async previewLogin(origin, ticket) {
    if (this.readConfig()) throw Error('MIDDLE_PLATFORM_ALREADY_BOUND');
    if (!/^SSO_[a-f0-9]{32}$/.test(ticket)) throw Error('MIDDLE_PLATFORM_TICKET_INVALID');
    const originOverride = normalizeOrigin(origin);
    const attempt = ++this._connectAttempt;
    this._pending = null;
    const { data } = await this._request('/api/open/sso/exchange', {
      originOverride, method: 'POST', body: { ticket },
    });
    if (attempt !== this._connectAttempt) throw Error('MIDDLE_PLATFORM_BINDING_CHANGED');
    if (typeof data?.token !== 'string' || !data.token || /\s/.test(data.token)) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
    const user = employee(data.user);
    const id = randomUUID();
    this._pending = { id, token: data.token, origin: originOverride, expires: Date.now() + 60000 };
    setTimeout(() => {
      if (this._pending?.id === id) this._pending = null;
    }, 60000).unref();
    return { id, user, origin: originOverride };
  }

  async confirmLogin(id) {
    const pending = this._pending;
    if (!pending || pending.id !== id || pending.expires <= Date.now()) throw Error('MIDDLE_PLATFORM_TICKET_INVALID');
    return this._bind(pending.origin, pending.token, 'sso', {});
  }

  async connect({ origin, patToken, ...options } = {}) {
    return this._bind(normalizeOrigin(origin), validatePat(patToken), 'pat', options);
  }

  async connectWithSessionToken(origin, jwt, options = {}) {
    if (typeof jwt !== 'string' || !jwt.trim() || /\s/.test(jwt)) {
      throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
    }
    return this._bind(normalizeOrigin(origin), jwt.trim(), 'sso', options);
  }

  async _bind(cleanOrigin, cleanPat, authType, { deviceName, autoSync = true, signal }) {
    if (!this._canEncrypt()) throw Error('MIDDLE_PLATFORM_VAULT_UNAVAILABLE');
    this._pending = null;
    const attempt = ++this._connectAttempt;
    const dev = String(deviceName || this.deviceName).trim().slice(0, 96) || this.deviceName;

    // 实时校验 PAT 有效性：拉取模型列表与权限工具清单
    const [modelsResp, toolsResp] = await Promise.all([
      this._request('/api/open/v1/models', { originOverride: cleanOrigin, patOverride: cleanPat, signal }),
      this._request('/api/open/tools/manifest', { originOverride: cleanOrigin, patOverride: cleanPat, signal }),
    ]);

    if (attempt !== this._connectAttempt) throw Error('MIDDLE_PLATFORM_BINDING_CHANGED');
    const modelCount = modelList(modelsResp).length;
    const toolCount = toolManifest(toolsResp).tools.length;
    const pat = this._encodePat(cleanPat);
    const previous = this.readConfig();
    if (previous?.origin !== cleanOrigin || previous?.pat !== cleanPat) {
      this._clearSkills();
      this._meta.lastHeartbeatAt = null;
    }

    atomicWrite(this.configPath, {
      version: 1,
      origin: cleanOrigin,
      authType,
      deviceName: dev,
      pat,
      connectedAt: new Date().toISOString(),
    });

    const binding = ++this._binding;
    this._meta.modelCount = modelCount;
    this._meta.toolCount = toolCount;
    this._meta.lastSyncAt = new Date().toISOString();
    this._meta.lastError = null;

    if (autoSync) {
      await this.syncSkills({ signal }).catch(() => {});
      if (binding !== this._binding) throw Error(this._meta.lastError || 'MIDDLE_PLATFORM_BINDING_CHANGED');
      await this.sendDesktopHeartbeat('已启动 Naumi 桌面端并接入企业中台', { signal }).catch(() => {});
      if (binding !== this._binding) throw Error(this._meta.lastError || 'MIDDLE_PLATFORM_BINDING_CHANGED');
    }
    return this.state();
  }

  disconnect() {
    this._pending = null;
    this._connectAttempt++;
    this._binding++;
    this.stopHeartbeatLoop();
    if (fs.existsSync(this.configPath)) {
      fs.unlinkSync(this.configPath);
    }
    this._meta = { modelCount: 0, toolCount: 0, skillCount: 0, lastHeartbeatAt: null, lastSyncAt: null, lastError: null };
    this._clearSkills();
    return this.state();
  }

  /** 获取中台开放的零密钥大模型列表（兼容 OpenAI /v1/models） */
  async listModels({ signal } = {}) {
    const res = await this._request('/api/open/v1/models', { signal });
    const list = modelList(res);
    this._meta.modelCount = list.length;
    return list;
  }

  async enterpriseText({ model, prompt, commandId }, signal) {
    if (typeof commandId !== 'string' || !/^[\w-]{1,100}$/.test(commandId) ||
        typeof model !== 'string' || !/^[^\s\p{C}]{1,160}$/u.test(model) ||
        typeof prompt !== 'string' || !prompt.trim() || prompt.length > 1200 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/.test(prompt)) {
      throw Error('MIDDLE_PLATFORM_TEXT_INVALID');
    }
    if (!this.confirmText) throw Error('MIDDLE_PLATFORM_CONFIRM_REQUIRED');
    if (this._textBusy || this._textCommands.has(commandId)) throw Error('MIDDLE_PLATFORM_TEXT_BUSY');
    const cfg = this.readConfig();
    if (!cfg) throw Error('MIDDLE_PLATFORM_NOT_CONNECTED');
    const binding = this._binding;
    const check = () => {
      if (binding !== this._binding || signal?.aborted) throw Error('MIDDLE_PLATFORM_TEXT_CANCELLED');
    };
    const quote = async () => {
      check();
      const rows = (await this.listModels({ signal })).filter(row => row.id === model);
      check();
      const cost = rows[0]?.naumi_credit_cost;
      if (rows.length !== 1 || rows[0].naumi_capability !== 'CHAT' || !Number.isSafeInteger(cost) || cost < 0) {
        throw Error('MIDDLE_PLATFORM_MODEL_UNAVAILABLE');
      }
      return cost;
    };
    this._textBusy = true;
    this.running++;
    try {
      const cost = await quote();
      check();
      if (await this.confirmText({ origin: cfg.origin, model, cost, prompt, signal }) !== true) {
        throw Error('MIDDLE_PLATFORM_TEXT_CANCELLED');
      }
      if (await quote() !== cost) throw Error('MIDDLE_PLATFORM_PRICE_CHANGED');
      check();
      // The gateway has no idempotency key. A lost receipt is not permission to replay.
      this._textCommands.add(commandId);
      if (this._textCommands.size > 1024) this._textCommands.delete(this._textCommands.values().next().value);
      const res = await this._request('/api/open/v1/chat/completions', {
        method: 'POST', signal,
        body: { model, stream: false, messages: [{ role: 'user', content: prompt }] },
      });
      check();
      const choice = res.choices?.[0];
      const content = choice?.message?.content;
      const { deducted, balance_after: balance } = res.naumi_credits ?? {};
      const { prompt_tokens: input, completion_tokens: output, total_tokens: total } = res.usage ?? {};
      if (res.object !== 'chat.completion' || typeof content !== 'string' || choice.message.role !== 'assistant' ||
          ![deducted, balance, input, output, total].every(n => Number.isSafeInteger(n) && n >= 0)) {
        throw Error('MIDDLE_PLATFORM_TEXT_UNKNOWN');
      }
      const receipt = { model, deducted, balance, input, output, total };
      if (content.startsWith('【Naumi 企业开放网关已连通】')) return { ...receipt, status: 'gateway-only' };
      if (res.model !== model || choice.finish_reason !== 'stop' || choice.message.tool_calls || !content.trim()) {
        return { ...receipt, status: 'unconfirmed' };
      }
      return { ...receipt, status: 'completed', content };
    } catch (error) {
      if (this._textCommands.has(commandId) && ![401, 402, 403].includes(error.status)) {
        throw Error('MIDDLE_PLATFORM_TEXT_UNKNOWN');
      }
      throw error;
    } finally {
      this.running--;
      this._textBusy = false;
    }
  }

  /** 获取当前员工有权调用的中台原生 Agent 工具清单（受 @MallDataScope 权限控制） */
  async listTools({ signal } = {}) {
    const res = await this._request('/api/open/tools/manifest', { signal });
    const manifest = toolManifest(res);
    this._meta.toolCount = manifest.tools.length;
    return manifest;
  }

  /** 通过中台开放网关执行指定业务工具（查经营/查库存/建钉钉任务/回传投流/搜知识库/申请OSS预签名） */
  async invokeTool({ toolName, arguments: args = {}, signal } = {}) {
    if (typeof toolName !== 'string' || !toolName.trim()) {
      throw Error('MIDDLE_PLATFORM_TOOL_NAME_REQUIRED');
    }
    const res = await this._request('/api/open/tools/invoke', {
      method: 'POST',
      body: { toolName: toolName.trim(), arguments: args && typeof args === 'object' ? args : {} },
      signal,
    });
    return res?.data;
  }

  _skillFiles(skills) {
    if (!Array.isArray(skills)) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
    const files = new Map();
    for (const sk of skills) {
      if (typeof sk?.skillCode !== 'string' || !sk.skillCode.trim()) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
      const slug = sanitizeSkillSlug(sk.skillCode);
      if (files.has(slug)) throw Error('MIDDLE_PLATFORM_SKILL_CONFLICT');
      files.set(slug, renderSkillMarkdown(sk));
    }
    return files;
  }

  _reconcileSkills(skills) {
    const next = this._skillFiles(skills ?? []);
    const catalog = path.join(this.skillsRoot, 'catalog.json');
    const check = file => {
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      if (st?.isSymbolicLink()) throw Error('MIDDLE_PLATFORM_SKILL_CONFLICT');
      return st;
    };
    check(this.skillsRoot);
    const previous = check(catalog) ? this._skillFiles(JSON.parse(fs.readFileSync(catalog, 'utf8')).skills) : new Map();
    const changes = [];
    for (const slug of new Set([...previous.keys(), ...next.keys()])) {
      const dir = path.join(this.skillsRoot, slug);
      check(dir);
      const file = path.join(dir, 'SKILL.md');
      const current = check(file) ? fs.readFileSync(file, 'utf8') : undefined;
      const desired = next.get(slug);
      if (current === desired && (current === undefined || previous.has(slug))) continue;
      // The watched directory can contain local files; only replace our own generated markdown.
      if (current !== undefined && current !== previous.get(slug)) throw Error('MIDDLE_PLATFORM_SKILL_CONFLICT');
      changes.push({ file, desired, current });
    }
    const write = (file, value) => value === undefined ? fs.unlinkSync(file) : atomicWrite(file, value);
    const applied = [];
    try {
      for (const change of changes) {
        write(change.file, change.desired);
        applied.push(change);
      }
      if (skills) atomicWrite(catalog, { version: 1, syncedAt: new Date().toISOString(), count: next.size, skills });
      else if (fs.existsSync(catalog)) fs.unlinkSync(catalog);
    } catch (error) {
      for (const { file, current } of applied.reverse()) write(file, current);
      throw error;
    }
  }

  _clearSkills() {
    this._reconcileSkills(null);
    this._meta.skillCount = 0;
  }

  /** 拉取 V18「人走 Skill 留」企业 AI 技能库并落盘为 dsh 可直接发现的 SKILL.md 目录 */
  async syncSkills({ signal } = {}) {
    const refresh = ++this._skillRefresh;
    const binding = this._binding;
    const res = await this._request('/api/open/desktop/skills', { signal });
    if (refresh !== this._skillRefresh || binding !== this._binding) throw Error('MIDDLE_PLATFORM_BINDING_CHANGED');
    const skills = res.data;
    if (!Array.isArray(skills)) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
    this._reconcileSkills(skills);
    const written = skills.map(({skillId, skillCode, skillName}) => {
      const slug = sanitizeSkillSlug(skillCode);
      return { skillId, skillCode, skillName, slug, dir: path.join(this.skillsRoot, slug) };
    });
    this._meta.skillCount = written.length;
    this._meta.lastSyncAt = new Date().toISOString();
    return { count: written.length, skillsRoot: this.skillsRoot, items: written };
  }

  /** 将桌面端本地 RPA 采集数据回流中台（VOC评价 / 推广投流 / 竞品选品情报 / 智能评价竞品素材） */
  async ingestEdgeData({ kind, payload, signal } = {}) {
    const routes = {
      voc: '/api/open/desktop/ingest/voc',
      'ad-spend': '/api/open/desktop/ingest/ad-spend',
      'market-intel': '/api/open/desktop/ingest/market-intel',
      'competitor-reviews': '/api/open/desktop/ingest/competitor-reviews',
    };
    const endpoint = routes[String(kind || '').toLowerCase()];
    if (!endpoint) throw Error('MIDDLE_PLATFORM_INGEST_KIND_INVALID');
    if (!payload || typeof payload !== 'object') throw Error('MIDDLE_PLATFORM_PAYLOAD_INVALID');
    const res = await this._request(endpoint, { method: 'POST', body: payload, signal });
    return res?.data;
  }

  /** 隐私可控的桌面端会话与工作流归档（必须显式 confirmArchive=true 才会上传） */
  async archiveSession(payload, { signal } = {}) {
    if (!payload || payload.confirmArchive !== true) {
      throw Error('MIDDLE_PLATFORM_ARCHIVE_CONFIRM_REQUIRED');
    }
    const res = await this._request('/api/open/desktop/sessions/sync', {
      method: 'POST',
      body: {
        ...selectFields(payload, ARCHIVE_FIELDS),
        deviceName: this.readConfig()?.deviceName || this.deviceName,
      },
      signal,
    });
    const receipt = res?.data;
    if (receipt?.synced !== true || !receipt.externalSessionId ||
        (payload.externalSessionId && receipt.externalSessionId !== payload.externalSessionId)) {
      throw Error('MIDDLE_PLATFORM_ARCHIVE_UNCONFIRMED');
    }
    return receipt;
  }

  /** 上报桌面端在线心跳，让员工在 V17 全员在线态势中点亮蓝色「桌面端在线」徽章 */
  async sendDesktopHeartbeat(activity = 'Naumi 桌面端 (dsh) 协同作业中', { signal } = {}) {
    const res = await this._request('/api/open/desktop/heartbeat', {
      method: 'POST',
      body: {
        deviceName: this.readConfig()?.deviceName || this.deviceName,
        activity: String(activity || 'Naumi 桌面端运行中').slice(0, 150),
        clientVersion: '0.4.50',
      },
      signal,
    });
    this._meta.lastHeartbeatAt = new Date().toISOString();
    return res?.data;
  }

  startHeartbeatLoop(intervalMs = 60000) {
    this.stopHeartbeatLoop();
    this._hbTimer = setInterval(() => {
      if (this.state().connected && this.running === 0) {
        void this.sendDesktopHeartbeat().catch(() => {});
      }
    }, Math.max(15000, intervalMs));
    if (typeof this._hbTimer.unref === 'function') this._hbTimer.unref();
  }

  stopHeartbeatLoop() {
    if (this._hbTimer) {
      clearInterval(this._hbTimer);
      this._hbTimer = null;
    }
  }

  /** 按钉钉花名/姓名检索在职同事及在线状态 */
  async searchColleagues({ query = '', limit = 20, signal } = {}) {
    const q = typeof query === 'string' ? query.trim().slice(0, 64) : '';
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
    const qs = new URLSearchParams({ q, limit: String(safeLimit) }).toString();
    const res = await this._request(`/api/open/desktop/colleagues?${qs}`, { signal });
    if (!Array.isArray(res?.data)) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
    return res.data;
  }

  /** 列出本机可分享的技能（含账号 skills / shared-skills / 企业同步技能 / ~/.agents/skills） */
  listLocalSkills({ extraRoots = [] } = {}) {
    return skillShare.listLocalSkills({ home: this.home, extraRoots });
  }

  /** 列出已通过同事分享安装到本机的技能 */
  listInstalledSharedSkills() {
    return Object.values(skillShare.readInstalledSharedCatalog(this.sharedSkillsRoot));
  }

  /** 预览将要分享的本地技能文件清单、体积、是否含脚本与密钥扫描结果（不执行上传） */
  previewSkillShare({ skillSlug = '', skillPath = '', extraRoots = [] } = {}) {
    const prepared = skillShare.prepareSkillBundle({
      home: this.home,
      skillSlug,
      skillPath,
      extraRoots,
      includeArchive: false,
    });
    return {
      skillSlug: prepared.skillSlug,
      skillName: prepared.skillName,
      description: prepared.description,
      sourceDir: prepared.sourceDir,
      fileCount: prepared.fileCount,
      totalBytes: prepared.totalBytes,
      hasScripts: prepared.hasScripts,
      fileManifest: prepared.fileManifest,
      skillMdPreview: prepared.skillMdPreview,
      secretFindings: prepared.secretFindings,
      skippedSensitiveFiles: prepared.skippedSensitiveFiles,
      blockedBySecrets: prepared.secretFindings.length > 0,
    };
  }

  /**
   * 将本机技能打包直传对象存储（不限文件大小）并按钉钉花名发送给指定同事的 Naumi 桌面端。
   * 必须显式传入 confirmSend: true，防止 Agent 未经用户确认擅自发送。
   */
  async shareSkill({
    recipientUserId = null,
    recipientFlowerName = '',
    skillSlug = '',
    skillPath = '',
    note = '',
    confirmSend = false,
    sendDingTalkNotice = true,
    extraRoots = [],
    signal,
  } = {}) {
    if (confirmSend !== true) throw Error('MIDDLE_PLATFORM_SKILL_SHARE_CONFIRM_REQUIRED');
    let targetUserId = Number(recipientUserId);
    if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
      const q = typeof recipientFlowerName === 'string' ? recipientFlowerName.trim() : '';
      if (!q) throw Error('MIDDLE_PLATFORM_COLLEAGUE_REQUIRED');
      const matches = await this.searchColleagues({ query: q, limit: 10, signal });
      const exact = matches.filter(
        m => m.flowerName === q || m.nickName === q || m.username === q,
      );
      const picked = exact.length === 1 ? exact : (matches.length === 1 ? matches : []);
      if (picked.length === 1) {
        targetUserId = Number(picked[0].userId);
      } else if (matches.length > 1) {
        throw Error('MIDDLE_PLATFORM_COLLEAGUE_AMBIGUOUS');
      } else {
        throw Error('MIDDLE_PLATFORM_COLLEAGUE_NOT_FOUND');
      }
    }

    const prepared = skillShare.prepareSkillBundle({
      home: this.home,
      skillSlug,
      skillPath,
      extraRoots,
      includeArchive: true,
    });
    if (prepared.secretFindings.length > 0) {
      throw Error('MIDDLE_PLATFORM_SKILL_SECRETS_DETECTED');
    }

    let storageMode = 'OSS';
    let ossKey = null;
    let bundleUrl = null;
    let inlineBundleBase64 = null;

    // 优先走中台签发的 OSS 预签名直传 PUT（支持任意大体积技能，零 Tomcat/Nginx 转发瓶颈）
    try {
      const preRes = await this._request('/api/open/desktop/skills/shares/presign', {
        method: 'POST',
        body: { fileName: `${prepared.skillSlug}.tgz` },
        signal,
      });
      const presign = preRes?.data;
      if (!presign?.uploadUrl || !presign?.ossKey || !presign?.publicUrl) {
        throw Error('MIDDLE_PLATFORM_PRESIGN_INVALID');
      }
      const uploadTimeoutMs = Math.max(60000, Math.min(3600000, Math.ceil(prepared.archiveBytes / 16384) * 1000));
      const putSig = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(uploadTimeoutMs)])
        : AbortSignal.timeout(uploadTimeoutMs);
      const putResp = await this.fetcher(presign.uploadUrl, {
        method: 'PUT',
        body: prepared.archiveBuffer,
        redirect: 'error',
        cache: 'no-store',
        signal: putSig,
      });
      if (!putResp.ok) {
        await putResp.body?.cancel().catch(() => {});
        throw Error(`MIDDLE_PLATFORM_OSS_UPLOAD_HTTP_${putResp.status}`);
      }
      await putResp.body?.cancel().catch(() => {});
      ossKey = presign.ossKey;
      bundleUrl = presign.publicUrl;
    } catch (uploadErr) {
      if (prepared.archiveBytes <= INLINE_FALLBACK_MAX_BYTES) {
        storageMode = 'INLINE';
        inlineBundleBase64 = prepared.archiveBuffer.toString('base64');
      } else {
        throw Error('MIDDLE_PLATFORM_SKILL_UPLOAD_FAILED');
      }
    }

    const res = await this._request('/api/open/desktop/skills/shares', {
      method: 'POST',
      body: {
        recipientUserId: targetUserId,
        skillSlug: prepared.skillSlug,
        skillName: prepared.skillName,
        description: prepared.description,
        note: typeof note === 'string' ? note.trim().slice(0, 500) : '',
        storageMode,
        ...(ossKey ? { ossKey } : {}),
        ...(bundleUrl ? { bundleUrl } : {}),
        ...(inlineBundleBase64 ? { inlineBundleBase64 } : {}),
        archiveSha256: prepared.archiveSha256,
        archiveBytes: prepared.archiveBytes,
        totalBytes: prepared.totalBytes,
        fileCount: prepared.fileCount,
        hasScripts: prepared.hasScripts,
        fileManifest: prepared.fileManifest,
        skillMdPreview: prepared.skillMdPreview,
        sendDingTalkNotice: sendDingTalkNotice !== false,
      },
      signal,
    });
    return {
      ...(res?.data || {}),
      skippedSensitiveFiles: prepared.skippedSensitiveFiles,
    };
  }

  /** 查询收到的同事技能分享收件箱，并标注本机是否已安装同名技能 */
  async listSkillSharesInbox({ status = 'PENDING', limit = 30, signal } = {}) {
    const safeStatus = typeof status === 'string' && status.trim() ? status.trim().toUpperCase() : 'PENDING';
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 30));
    const qs = new URLSearchParams({ status: safeStatus, limit: String(safeLimit) }).toString();
    const res = await this._request(`/api/open/desktop/skills/shares/inbox?${qs}`, { signal });
    if (!Array.isArray(res?.data)) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
    const catalog = skillShare.readInstalledSharedCatalog(this.sharedSkillsRoot);
    return res.data.map(item => {
      const slug = skillShare.sanitizeSkillSlug(item?.skillSlug);
      const installed = catalog[slug] || null;
      return {
        ...item,
        alreadyInstalled: Boolean(installed),
        installedSha256: installed?.archiveSha256 || '',
        installedAt: installed?.installedAt || '',
      };
    });
  }

  /** 查询本人发出的技能分享记录与对方响应状态 */
  async listSkillSharesOutbox({ limit = 20, signal } = {}) {
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
    const res = await this._request(`/api/open/desktop/skills/shares/outbox?limit=${safeLimit}`, { signal });
    if (!Array.isArray(res?.data)) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
    return res.data;
  }

  /** 接收并校验 SHA256 后原子落盘安装同事分享的技能到 <home>/shared-skills/<slug> */
  async acceptSkillShare({ shareId, signal } = {}) {
    const id = typeof shareId === 'string' ? shareId.trim() : '';
    if (!id || id.length > 40 || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw Error('MIDDLE_PLATFORM_SKILL_SHARE_ID_INVALID');
    }
    const detailRes = await this._request(
      `/api/open/desktop/skills/shares/${encodeURIComponent(id)}?includeBundle=true`,
      { signal },
    );
    const detail = detailRes?.data;
    if (!detail || detail.shareId !== id) throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');

    let archiveBuffer;
    if (String(detail.storageMode || 'OSS').toUpperCase() === 'INLINE' && typeof detail.inlineBundleBase64 === 'string') {
      archiveBuffer = Buffer.from(detail.inlineBundleBase64, 'base64');
    } else if (typeof detail.bundleUrl === 'string' && /^https?:\/\//i.test(detail.bundleUrl)) {
      const dlTimeoutMs = Math.max(60000, Math.min(3600000, Math.ceil((Number(detail.archiveBytes) || 1048576) / 16384) * 1000));
      const dlSig = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(dlTimeoutMs)])
        : AbortSignal.timeout(dlTimeoutMs);
      const dlResp = await this.fetcher(detail.bundleUrl, {
        method: 'GET',
        redirect: 'follow',
        cache: 'no-store',
        signal: dlSig,
      });
      if (!dlResp.ok) {
        await dlResp.body?.cancel().catch(() => {});
        throw Error('MIDDLE_PLATFORM_SKILL_DOWNLOAD_FAILED');
      }
      archiveBuffer = Buffer.from(await dlResp.arrayBuffer());
    } else {
      throw Error('MIDDLE_PLATFORM_RESPONSE_INVALID');
    }

    const installed = skillShare.installSharedSkillBundle({
      sharedSkillsRoot: this.sharedSkillsRoot,
      share: detail,
      archiveBuffer,
    });
    await this._request(`/api/open/desktop/skills/shares/${encodeURIComponent(id)}/respond`, {
      method: 'POST',
      body: { action: 'ACCEPT' },
      signal,
    });
    return {
      shareId: id,
      skillName: detail.skillName,
      senderFlowerName: detail.senderFlowerName || '',
      senderDeptName: detail.senderDeptName || '',
      ...installed,
    };
  }

  /** 忽略/拒绝同事分享的技能（不向本机写入任何文件） */
  async rejectSkillShare({ shareId, signal } = {}) {
    const id = typeof shareId === 'string' ? shareId.trim() : '';
    if (!id || id.length > 40 || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw Error('MIDDLE_PLATFORM_SKILL_SHARE_ID_INVALID');
    }
    const res = await this._request(`/api/open/desktop/skills/shares/${encodeURIComponent(id)}/respond`, {
      method: 'POST',
      body: { action: 'REJECT' },
      signal,
    });
    return res?.data;
  }

  /** 撤回发出的待接收技能分享 */
  async cancelSkillShare({ shareId, signal } = {}) {
    const id = typeof shareId === 'string' ? shareId.trim() : '';
    if (!id || id.length > 40 || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw Error('MIDDLE_PLATFORM_SKILL_SHARE_ID_INVALID');
    }
    const res = await this._request(`/api/open/desktop/skills/shares/${encodeURIComponent(id)}/respond`, {
      method: 'POST',
      body: { action: 'CANCEL' },
      signal,
    });
    return res?.data;
  }

  /** 统一处理来自 loopback bridge 或 IPC 的受控动作分发 */
  async perform(input, { signal } = {}) {
    if (!input || typeof input !== 'object') throw Error('MIDDLE_PLATFORM_INPUT_INVALID');
    switch (input.action) {
      case 'state':
        return this.state();
      case 'connect':
        return this.connect({ ...input, signal });
      case 'disconnect':
        return this.disconnect();
      case 'models':
        return this.listModels({ signal });
      case 'enterprise-text':
        return this.enterpriseText(input, signal);
      case 'tools':
        return this.listTools({ signal });
      case 'invoke':
        return this.invokeTool({ toolName: input.toolName, arguments: input.arguments, signal });
      case 'sync-skills':
        return this.syncSkills({ signal });
      case 'colleagues':
        return this.searchColleagues({ query: input.query, limit: input.limit, signal });
      case 'local-skills':
        return this.listLocalSkills({ extraRoots: input.extraRoots });
      case 'installed-shared-skills':
        return this.listInstalledSharedSkills();
      case 'skill-share-preview':
        return this.previewSkillShare({ skillSlug: input.skillSlug, skillPath: input.skillPath, extraRoots: input.extraRoots });
      case 'skill-share-send':
        return this.shareSkill({
          recipientUserId: input.recipientUserId,
          recipientFlowerName: input.recipientFlowerName,
          skillSlug: input.skillSlug,
          skillPath: input.skillPath,
          note: input.note,
          confirmSend: input.confirmSend,
          sendDingTalkNotice: input.sendDingTalkNotice,
          extraRoots: input.extraRoots,
          signal,
        });
      case 'skill-shares-inbox':
        return this.listSkillSharesInbox({ status: input.status, limit: input.limit, signal });
      case 'skill-shares-outbox':
        return this.listSkillSharesOutbox({ limit: input.limit, signal });
      case 'skill-share-accept':
        return this.acceptSkillShare({ shareId: input.shareId, signal });
      case 'skill-share-reject':
        return this.rejectSkillShare({ shareId: input.shareId, signal });
      case 'skill-share-cancel':
        return this.cancelSkillShare({ shareId: input.shareId, signal });
      case 'ingest':
        return this.ingestEdgeData({ kind: input.kind, payload: input.payload, signal });
      case 'archive':
        return this.archiveSession(input.payload, { signal });
      case 'heartbeat':
        return this.sendDesktopHeartbeat(input.activity, { signal });
      default:
        throw Error('MIDDLE_PLATFORM_ACTION_UNSUPPORTED');
    }
  }
}

module.exports = {
  confirmEnterpriseText,
  MiddlePlatformSession,
  validatePat,
  sanitizeSkillSlug,
  renderSkillMarkdown,
};

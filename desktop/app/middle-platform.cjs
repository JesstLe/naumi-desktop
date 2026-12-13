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

const CONFIG_FILE = 'naumi-middle-platform.json';
const SKILLS_DIR = 'middle-platform-skills';
const MAX_JSON_BYTES = 8 * 1024 * 1024;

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
  constructor({ home, safeStorage = null, fetcher = globalThis.fetch, deviceName = os.hostname() } = {}) {
    if (!home) throw Error('MIDDLE_PLATFORM_HOME_REQUIRED');
    this.home = path.resolve(home);
    this.safeStorage = safeStorage;
    this.fetcher = fetcher;
    this.deviceName = String(deviceName || 'Naumi-Desktop').slice(0, 96);
    this.configPath = path.join(this.home, CONFIG_FILE);
    this.skillsRoot = path.join(this.home, SKILLS_DIR);
    this.running = 0;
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
      const patMasked = `${cfg.pat.slice(0, 14)}****${cfg.pat.slice(-4)}`;
      return {
        connected: true,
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
    const cfg = originOverride && patOverride ? { origin: originOverride, pat: patOverride } : this.readConfig();
    if (!cfg) throw Error('MIDDLE_PLATFORM_NOT_CONNECTED');
    const url = cfg.origin + endpoint;
    const headers = {
      Accept: 'application/json',
      Authorization: `Bearer ${cfg.pat}`,
      'X-Naumi-Desktop-Version': '0.4.29',
      ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
    };
    const timeoutSig = AbortSignal.timeout(18000);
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
      if (!resp.ok || (json && typeof json.code === 'number' && json.code !== 200)) {
        const msg = `MIDDLE_PLATFORM_HTTP_${resp.status}`;
        const err = Error(resp.status === 401 ? 'MIDDLE_PLATFORM_PAT_UNAUTHORIZED' : resp.status === 403 ? 'MIDDLE_PLATFORM_FORBIDDEN' : msg);
        err.status = resp.status;
        throw err;
      }
      return json;
    } finally {
      this.running--;
    }
  }

  /** 校验并绑定 Naumi 中台地址与个人访问令牌 (PAT)，连接成功后自动同步工具与企业技能库 */
  async connect({ origin, patToken, deviceName, autoSync = true, signal } = {}) {
    if (!this._canEncrypt()) throw Error('MIDDLE_PLATFORM_VAULT_UNAVAILABLE');
    const cleanOrigin = normalizeOrigin(origin);
    const cleanPat = validatePat(patToken);
    const dev = String(deviceName || this.deviceName).trim().slice(0, 96) || this.deviceName;

    // 实时校验 PAT 有效性：拉取模型列表与权限工具清单
    const [modelsResp, toolsResp] = await Promise.all([
      this._request('/api/open/v1/models', { originOverride: cleanOrigin, patOverride: cleanPat, signal }),
      this._request('/api/open/tools/manifest', { originOverride: cleanOrigin, patOverride: cleanPat, signal }),
    ]);

    const modelCount = Array.isArray(modelsResp?.data) ? modelsResp.data.length : 0;
    const toolCount = Array.isArray(toolsResp?.data?.tools) ? toolsResp.data.tools.length : 0;

    atomicWrite(this.configPath, {
      version: 1,
      origin: cleanOrigin,
      deviceName: dev,
      pat: this._encodePat(cleanPat),
      connectedAt: new Date().toISOString(),
    });

    this._meta.modelCount = modelCount;
    this._meta.toolCount = toolCount;
    this._meta.lastSyncAt = new Date().toISOString();
    this._meta.lastError = null;

    if (autoSync) {
      await this.syncSkills({ signal }).catch(() => {});
      await this.sendDesktopHeartbeat('已启动 Naumi 桌面端并接入企业中台', { signal }).catch(() => {});
    }
    return this.state();
  }

  disconnect() {
    this.stopHeartbeatLoop();
    if (fs.existsSync(this.configPath)) {
      fs.unlinkSync(this.configPath);
    }
    this._meta = { modelCount: 0, toolCount: 0, skillCount: 0, lastHeartbeatAt: null, lastSyncAt: null, lastError: null };
    return this.state();
  }

  /** 获取中台开放的零密钥大模型列表（兼容 OpenAI /v1/models） */
  async listModels({ signal } = {}) {
    const res = await this._request('/api/open/v1/models', { signal });
    const list = Array.isArray(res?.data) ? res.data : [];
    this._meta.modelCount = list.length;
    return list;
  }

  /** 获取当前员工有权调用的中台原生 Agent 工具清单（受 @MallDataScope 权限控制） */
  async listTools({ signal } = {}) {
    const res = await this._request('/api/open/tools/manifest', { signal });
    const manifest = res?.data || {};
    this._meta.toolCount = Array.isArray(manifest.tools) ? manifest.tools.length : 0;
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

  /** 拉取 V18「人走 Skill 留」企业 AI 技能库并落盘为 dsh 可直接发现的 SKILL.md 目录 */
  async syncSkills({ signal } = {}) {
    const res = await this._request('/api/open/desktop/skills', { signal });
    const skills = Array.isArray(res?.data) ? res.data : [];
    fs.mkdirSync(this.skillsRoot, { recursive: true });

    const written = [];
    for (const sk of skills) {
      const slug = sanitizeSkillSlug(sk.skillCode || sk.skillName);
      const dir = path.join(this.skillsRoot, slug);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), renderSkillMarkdown(sk), 'utf8');
      written.push({ skillId: sk.skillId, skillCode: sk.skillCode, skillName: sk.skillName, slug, dir });
    }
    atomicWrite(path.join(this.skillsRoot, 'catalog.json'), {
      version: 1,
      syncedAt: new Date().toISOString(),
      count: written.length,
      skills,
    });
    this._meta.skillCount = written.length;
    this._meta.lastSyncAt = new Date().toISOString();
    return { count: written.length, skillsRoot: this.skillsRoot, items: written };
  }

  /** 将桌面端本地 RPA 采集数据回流中台（VOC评价 / 推广投流 / 竞品选品情报） */
  async ingestEdgeData({ kind, payload, signal } = {}) {
    const routes = {
      voc: '/api/open/desktop/ingest/voc',
      'ad-spend': '/api/open/desktop/ingest/ad-spend',
      'market-intel': '/api/open/desktop/ingest/market-intel',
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
    const res = await this._request('/api/open/desktop/sessions/archive', {
      method: 'POST',
      body: {
        ...payload,
        deviceName: payload.deviceName || this.deviceName,
      },
      signal,
    });
    return res?.data;
  }

  /** 上报桌面端在线心跳，让员工在 V17 全员在线态势中点亮蓝色「桌面端在线」徽章 */
  async sendDesktopHeartbeat(activity = 'Naumi 桌面端 (dsh) 协同作业中', { signal } = {}) {
    const res = await this._request('/api/open/desktop/heartbeat', {
      method: 'POST',
      body: {
        deviceName: this.deviceName,
        activity: String(activity || 'Naumi 桌面端运行中').slice(0, 150),
        clientVersion: '0.4.29',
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
      case 'tools':
        return this.listTools({ signal });
      case 'invoke':
        return this.invokeTool({ toolName: input.toolName, arguments: input.arguments, signal });
      case 'sync-skills':
        return this.syncSkills({ signal });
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
  MiddlePlatformSession,
  validatePat,
  sanitizeSkillSlug,
  renderSkillMarkdown,
};

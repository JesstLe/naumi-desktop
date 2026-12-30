import fs from 'node:fs';
import path from 'node:path';

export const MIDDLE_PLATFORM_ACTIONS = [
  'status',
  'list_models',
  'list_tools',
  'invoke_tool',
  'sync_skills',
  'find_colleagues',
  'list_local_skills',
  'preview_skill_share',
  'share_skill',
  'list_skill_shares',
  'accept_skill_share',
  'reject_skill_share',
  'ingest_voc',
  'ingest_ad_spend',
  'ingest_market_intel',
  'ingest_competitor_reviews',
  'archive_session',
  'heartbeat',
];

/**
 * dsh 插件侧中台桥接运行时：通过本机 127.0.0.1 回环受保护桥接服务向 Electron 主进程发起中台请求
 * 绝不在插件或 Agent 上下文中持有或打印员工原始 naumi-pat-... 令牌。
 */
export class MiddlePlatformRuntime {
  constructor({ home = process.env.DSH_HOME, fetcher = globalThis.fetch } = {}) {
    this.home = home ? path.resolve(home) : null;
    this.fetcher = fetcher;
  }

  descriptor() {
    if (!this.home) return null;
    const file = path.join(this.home, 'naumi-desktop-bridge.json');
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error();
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (
        d.version !== 1 ||
        !Number.isInteger(d.port) ||
        d.port < 1 ||
        d.port > 65535 ||
        !/^[a-f0-9]{64}$/.test(d.token)
      ) {
        throw Error();
      }
      return d;
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw Error('MIDDLE_PLATFORM_BRIDGE_INVALID');
    }
  }

  async bridgeCall(payload, signal) {
    const d = this.descriptor();
    if (!d) throw Error('MIDDLE_PLATFORM_DESKTOP_BRIDGE_REQUIRED');
    const longOp = payload.action === 'enterprise-text'
      ? 180000
      : (payload.action === 'skill-share-send' || payload.action === 'skill-share-accept' ? 600000 : 22000);
    const timeoutSig = AbortSignal.timeout(longOp);
    const mergedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    const resp = await this.fetcher(`http://127.0.0.1:${d.port}/middle-platform/request`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${d.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: mergedSig,
    });
    const body = await resp.json();
    if (!resp.ok || !body?.ok) {
      throw Error(body?.error || 'MIDDLE_PLATFORM_REQUEST_FAILED');
    }
    return body.data;
  }

  async perform(args, signal) {
    if (!args || typeof args !== 'object') throw Error('MIDDLE_PLATFORM_ARGS_INVALID');
    const action = String(args.action || '');
    switch (action) {
      case 'status':
        return this.bridgeCall({ action: 'state' }, signal);
      case 'list_models':
        return this.bridgeCall({ action: 'models' }, signal);
      case 'list_tools':
        return this.bridgeCall({ action: 'tools' }, signal);
      case 'invoke_tool': {
        let parsedArgs = {};
        if (typeof args.argumentsJson === 'string' && args.argumentsJson.trim()) {
          parsedArgs = JSON.parse(args.argumentsJson);
        } else if (args.arguments && typeof args.arguments === 'object') {
          parsedArgs = args.arguments;
        }
        return this.bridgeCall({ action: 'invoke', toolName: args.toolName, arguments: parsedArgs }, signal);
      }
      case 'sync_skills':
        return this.bridgeCall({ action: 'sync-skills' }, signal);
      case 'find_colleagues':
        return this.bridgeCall({ action: 'colleagues', query: args.query || '', limit: 20 }, signal);
      case 'list_local_skills':
        return this.bridgeCall({ action: 'local-skills' }, signal);
      case 'preview_skill_share':
        return this.bridgeCall({
          action: 'skill-share-preview',
          ...(args.skillSlug ? { skillSlug: args.skillSlug } : {}),
          ...(args.skillPath ? { skillPath: args.skillPath } : {}),
        }, signal);
      case 'share_skill': {
        const extra = args.payloadJson ? parseJsonObj(args.payloadJson) : {};
        const confirmSend = args.confirmSend === true || extra.confirmSend === true;
        if (!confirmSend) {
          throw Error('MIDDLE_PLATFORM_SKILL_SHARE_CONFIRM_REQUIRED');
        }
        return this.bridgeCall({
          action: 'skill-share-send',
          recipientUserId: args.recipientUserId ?? extra.recipientUserId ?? null,
          recipientFlowerName: args.recipientFlowerName ?? extra.recipientFlowerName ?? '',
          skillSlug: args.skillSlug ?? extra.skillSlug ?? '',
          skillPath: args.skillPath ?? extra.skillPath ?? '',
          note: args.note ?? extra.note ?? '',
          confirmSend: true,
          sendDingTalkNotice: extra.sendDingTalkNotice !== false,
        }, signal);
      }
      case 'list_skill_shares': {
        const box = String(args.query || 'inbox').trim().toLowerCase();
        if (box === 'outbox') {
          return this.bridgeCall({ action: 'skill-shares-outbox', limit: 20 }, signal);
        }
        return this.bridgeCall({ action: 'skill-shares-inbox', status: box === 'all' ? 'ALL' : 'PENDING', limit: 30 }, signal);
      }
      case 'accept_skill_share':
        return this.bridgeCall({ action: 'skill-share-accept', shareId: args.shareId }, signal);
      case 'reject_skill_share':
        return this.bridgeCall({ action: 'skill-share-reject', shareId: args.shareId }, signal);
      case 'ingest_voc':
        return this.bridgeCall({ action: 'ingest', kind: 'voc', payload: parseJsonObj(args.payloadJson) }, signal);
      case 'ingest_ad_spend':
        return this.bridgeCall({ action: 'ingest', kind: 'ad-spend', payload: parseJsonObj(args.payloadJson) }, signal);
      case 'ingest_market_intel':
        return this.bridgeCall({ action: 'ingest', kind: 'market-intel', payload: parseJsonObj(args.payloadJson) }, signal);
      case 'ingest_competitor_reviews':
        return this.bridgeCall({ action: 'ingest', kind: 'competitor-reviews', payload: parseJsonObj(args.payloadJson) }, signal);
      case 'archive_session': {
        const payload = parseJsonObj(args.payloadJson);
        if (payload.confirmArchive !== true) {
          throw Error('MIDDLE_PLATFORM_ARCHIVE_CONFIRM_REQUIRED');
        }
        return this.bridgeCall({ action: 'archive', payload }, signal);
      }
      case 'heartbeat':
        return this.bridgeCall({ action: 'heartbeat', activity: args.activity || 'Naumi 桌面端 Agent 执行中' }, signal);
      default:
        throw Error('MIDDLE_PLATFORM_ACTION_UNSUPPORTED');
    }
  }
}

function parseJsonObj(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) throw Error('MIDDLE_PLATFORM_PAYLOAD_INVALID');
  const v = JSON.parse(raw);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('MIDDLE_PLATFORM_PAYLOAD_INVALID');
  return v;
}

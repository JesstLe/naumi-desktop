'use strict';

/**
 * Naumi 中台深度链接协议解析器（naumi-agent://）
 * 支持从 Web 中台页面一键免登唤起本机 Naumi 桌面端并交接任务/选品/投流上下文：
 * 示例：naumi-agent://open?origin=http%3A%2F%2F127.0.0.1%3A8080&ticket=...&action=selection_crawl&context=...
 */
const ALLOWED_ACTIONS = new Set([
  'open',
  'open_workspace',
  'chat',
  'task',
  'selection_crawl',
  'ad_spend_sync',
  'voc_collect',
  'competitor_review_collect',
  'skill_run',
]);

function normalizeOrigin(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) {
    throw Error('MIDDLE_PLATFORM_ORIGIN_INVALID');
  }
  const u = new URL(value.trim());
  const isLocal = u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.username || u.password || (u.protocol !== 'https:' && !isLocal)) {
    throw Error('MIDDLE_PLATFORM_ORIGIN_INVALID');
  }
  return u.origin;
}

function parseDeepLink(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 8192) {
    throw Error('DEEPLINK_INVALID');
  }
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw Error('DEEPLINK_INVALID');
  }
  if (url.protocol !== 'naumi-agent:') {
    throw Error('DEEPLINK_PROTOCOL_INVALID');
  }
  const host = (url.hostname || url.pathname.replace(/^\/+/, '')).toLowerCase();
  if (!['open', 'task', 'run'].includes(host)) {
    throw Error('DEEPLINK_HOST_UNSUPPORTED');
  }

  const rawOrigin = url.searchParams.get('origin') || url.searchParams.get('hub') || '';
  const origin = rawOrigin ? normalizeOrigin(rawOrigin) : null;
  const ticket = (url.searchParams.get('ticket') || '').trim();
  const action = (url.searchParams.get('action') || 'open').trim().toLowerCase();
  if (!ALLOWED_ACTIONS.has(action)) {
    throw Error('DEEPLINK_ACTION_UNSUPPORTED');
  }
  const skillCode = (url.searchParams.get('skill') || '').trim().slice(0, 64);
  const taskId = (url.searchParams.get('taskId') || '').trim().slice(0, 64);
  const rawContext = (url.searchParams.get('context') || '').trim().slice(0, 4000);
  let context = null;
  if (rawContext) {
    try {
      context = JSON.parse(rawContext);
    } catch {
      context = { text: rawContext };
    }
  }
  return {
    protocol: 'naumi-agent:',
    origin,
    ticket: ticket ? ticket.slice(0, 256) : null,
    action,
    skillCode: skillCode || null,
    taskId: taskId || null,
    context,
    receivedAt: new Date().toISOString(),
  };
}

function extractDeepLinkFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) {
    if (typeof arg === 'string' && arg.trim().toLowerCase().startsWith('naumi-agent://')) {
      try {
        return parseDeepLink(arg);
      } catch {
        return null;
      }
    }
  }
  return null;
}

module.exports = {
  ALLOWED_ACTIONS,
  normalizeOrigin,
  parseDeepLink,
  extractDeepLinkFromArgv,
};

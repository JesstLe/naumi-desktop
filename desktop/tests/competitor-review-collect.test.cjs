'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { MiddlePlatformSession } = require('../app/middle-platform.cjs');
const { parseDeepLink } = require('../app/deep-link.cjs');
const { BrowserTools, startBridge } = require('../app/tools.cjs');
const { isSupportedReviewUrl, extractReviewsScript } = require('../app/review-extractor.cjs');

test('isSupportedReviewUrl strictly allows only taobao, tmall and jd http(s) pages', () => {
  assert.equal(isSupportedReviewUrl('https://detail.tmall.com/item.htm?id=123456'), true);
  assert.equal(isSupportedReviewUrl('https://item.taobao.com/item.htm?id=123456'), true);
  assert.equal(isSupportedReviewUrl('https://item.jd.com/1000123456.html'), true);
  assert.equal(isSupportedReviewUrl('https://evil.example/item.htm?id=123456'), false);
  assert.equal(isSupportedReviewUrl('https://taobao.com.evil.example/'), false);
  assert.equal(isSupportedReviewUrl('file:///C:/reviews.html'), false);
  assert.equal(isSupportedReviewUrl('javascript:alert(1)'), false);
});

test('extractReviewsScript runs read-only, strips followup/avatars, and preserves real buyer photos', () => {
  // Minimal DOM mock to verify real runtime execution of extractReviewsScript without Electron
  const makeNode = ({
    tag = 'div',
    className = '',
    innerText = '',
    textContent = innerText,
    rect = { width: 420, height: 180 },
    children = [],
    imgs = [],
    src = '',
    naturalWidth = 800,
    naturalHeight = 800,
    positionIndex = 0,
  } = {}) => {
    const node = {
      tagName: tag.toUpperCase(),
      className,
      id: '',
      innerText,
      textContent,
      src,
      currentSrc: src,
      naturalWidth,
      naturalHeight,
      dataset: {},
      parentElement: null,
      childNodes: [{ nodeType: 3, textContent }],
      childElementCount: children.length,
      _pos: positionIndex,
      getAttribute: () => '',
      getBoundingClientRect: () => rect,
      contains(other) {
        if (other === this) return true;
        return children.some((c) => c.contains(other)) || imgs.some((i) => i === other);
      },
      compareDocumentPosition(other) {
        return (other?._pos ?? 0) > this._pos ? 4 : 2;
      },
      querySelectorAll(sel) {
        if (sel === 'img') return imgs;
        if (sel === '*') return [...children, ...imgs];
        if (sel === 'div,p,span') return children;
        return [];
      },
    };
    for (const c of children) c.parentElement = node;
    for (const i of imgs) i.parentElement = node;
    return node;
  };

  const photoContainer = makeNode({ tag: 'div', className: 'review-photo-list', rect: { width: 300, height: 100 }, positionIndex: 3 });
  const realPhoto = makeNode({
    tag: 'img',
    src: 'https://img.alicdn.com/bao/uploaded/i1/O1CN01real_0-rate.jpg',
    rect: { width: 96, height: 96 },
    positionIndex: 4,
  });
  realPhoto.parentElement = photoContainer;

  const avatarImg = makeNode({
    tag: 'img',
    className: 'buyer-avatar',
    src: 'https://sns.m.taobao.com/avatar/user1.jpg',
    rect: { width: 40, height: 40 },
    positionIndex: 1,
  });

  const followupBlock = makeNode({
    tag: 'div',
    className: 'append-comment',
    innerText: '15天后追评：追评内容不应该进入主评',
    rect: { width: 380, height: 60 },
    positionIndex: 6,
  });
  const followupImg = makeNode({
    tag: 'img',
    src: 'https://img.alicdn.com/bao/uploaded/i1/O1CN01followup_0-rate.jpg',
    rect: { width: 96, height: 96 },
    positionIndex: 7,
  });
  followupImg.parentElement = followupBlock;

  const contentDiv = makeNode({
    tag: 'div',
    className: 'rate-content',
    innerText: '2026-12-18 已购：15ml瓶装 包装很严实，滴管设计很好控制用量，每天吃着很安心。 15天后追评：又来回购',
    rect: { width: 380, height: 50 },
    positionIndex: 2,
  });

  const reviewCard = makeNode({
    tag: 'div',
    className: 'comment-item',
    innerText: '2026-12-18 5分\n2026-12-18 已购：15ml瓶装 包装很严实，滴管设计很好控制用量，每天吃着很安心。\n15天后追评：又来回购',
    children: [contentDiv, photoContainer, followupBlock],
    imgs: [avatarImg, realPhoto, followupImg],
    rect: { width: 420, height: 220 },
    positionIndex: 0,
  });

  const documentMock = {
    title: '某品牌维生素D3滴剂 - 天猫Tmall.com',
    body: { innerText: '用户评价 · 256+ 包装很严实' },
    scripts: [],
    querySelectorAll(sel) {
      if (sel.includes('article,li,section,div')) return [reviewCard];
      return [];
    },
  };

  const rawResult = vm.runInNewContext(extractReviewsScript, {
    location: { hostname: 'detail.tmall.com', href: 'https://detail.tmall.com/item.htm?id=998877' },
    document: documentMock,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', position: 'static' }),
    URL,
  });
  const result = JSON.parse(JSON.stringify(rawResult));

  assert.equal(result.platform, 'taobao');
  assert.equal(result.loginRequired, false);
  assert.equal(result.blocked, false);
  assert.equal(result.reportedTotal, 256);
  assert.equal(result.extractedCount, 1);
  assert.equal(result.withImageCount, 1);
  assert.equal(result.reviews[0].text, '包装很严实，滴管设计很好控制用量，每天吃着很安心。');
  assert.equal(result.reviews[0].date, '2026-12-18');
  assert.equal(result.reviews[0].rating, '5');
  assert.deepEqual(result.reviews[0].images, ['https://img.alicdn.com/bao/uploaded/i1/O1CN01real_0-rate.jpg']);

  // Unsupported host must be blocked even inside script
  const blocked = vm.runInNewContext(extractReviewsScript, {
    location: { hostname: 'evil.example', href: 'https://evil.example/page' },
    document: documentMock,
    URL,
  });
  assert.equal(blocked.error, 'BROWSER_REVIEW_HOST_UNSUPPORTED');
});

test('BrowserTools.extract_reviews rejects non-marketplace URLs before executing script', async () => {
  let executed = 0;
  const fakeGuest = {
    getTitle: () => 'Arbitrary Page',
    getURL: () => 'https://example.com/private',
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    isLoading: () => false,
    executeJavaScript: async () => {
      executed++;
      return {};
    },
  };
  const tools = new BrowserTools({
    hostURL: 'http://127.0.0.1:3080',
    selected: () => ({ label: 'p1', tabId: 't1', guest: fakeGuest }),
    entries: () => [],
  }, null);

  await assert.rejects(() => tools.perform('s1', { action: 'extract_reviews' }), /BROWSER_REVIEW_HOST_UNSUPPORTED/);
  assert.equal(executed, 0);
});

test('external extension operations.js exposes read-only extract_reviews and rejects unsupported host', async () => {
  const { pageExpression } = await import('../app/browser-extension/operations.js');
  const expr = pageExpression({ action: 'extract_reviews' });
  assert.match(expr, /BROWSER_REVIEW_HOST_UNSUPPORTED/);
  assert.throws(() => vm.runInNewContext(expr, {
    location: { hostname: 'example.com', href: 'https://example.com' },
    document: { title: '', body: { innerText: '' }, querySelectorAll: () => [] },
    URL,
  }), /BROWSER_REVIEW_HOST_UNSUPPORTED/);
});

test('middle-platform bridge routes ingest_competitor_reviews end-to-end and deep-link accepts competitor_review_collect', async () => {
  const link = parseDeepLink(
    'naumi-agent://open?origin=http%3A%2F%2F127.0.0.1%3A8080&action=competitor_review_collect&context=%7B%22platformItemId%22%3A%2210098234101%22%7D'
  );
  assert.equal(link.action, 'competitor_review_collect');
  assert.deepEqual(link.context, { platformItemId: '10098234101' });

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-comprev-bridge-'));
  const fakeSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'),
    decryptString: (b) => b.toString('utf8').slice(4),
  };
  let capturedReq = null;
  const fakeFetcher = async (url, init = {}) => {
    if (url.endsWith('/api/open/v1/models')) return Response.json({ object: 'list', data: [{ id: 'gpt-5.2' }] });
    if (url.endsWith('/api/open/tools/manifest')) return Response.json({ code: 200, data: { tools: [] } });
    if (url.endsWith('/api/open/desktop/skills')) return Response.json({ code: 200, data: [] });
    if (url.endsWith('/api/open/desktop/heartbeat')) return Response.json({ code: 200, data: {} });
    if (url.endsWith('/api/open/desktop/ingest/competitor-reviews')) {
      capturedReq = { url, auth: init.headers?.Authorization, body: JSON.parse(init.body) };
      return Response.json({
        code: 200,
        data: { replayed: false, platformItemId: '10098234101', insertedCount: 2, importedCount: 2, skippedCount: 1, withImageCount: 2 },
      });
    }
    return new Response('not found', { status: 404 });
  };

  try {
    const mp = new MiddlePlatformSession({ home, safeStorage: fakeSafeStorage, fetcher: fakeFetcher });
    await mp.connect({ origin: 'http://127.0.0.1:8080', patToken: 'naumi-pat-test1234567890abcdef' });
    const bridge = await startBridge({ home, guests: { entries: () => [], selected: () => null }, window: null, middlePlatform: mp });
    try {
      const { MiddlePlatformRuntime } = await import('../../plugins/naumi-enterprise/middle-platform-runtime.js');
      const runtime = new MiddlePlatformRuntime({ home });
      const res = await runtime.perform({
        action: 'ingest_competitor_reviews',
        payloadJson: JSON.stringify({
          idempotencyKey: 'comprev-10098234101-1',
          platformItemId: '10098234101',
          sourcePlatform: 'taobao',
          sourceUrl: 'https://detail.tmall.com/item.htm?id=998877',
          reviews: [
            { text: '实拍好评1', images: ['https://img.alicdn.com/rate/1.jpg'] },
            { text: '实拍好评2', images: ['https://img.alicdn.com/rate/2.jpg'] },
          ],
        }),
      });
      assert.equal(res.insertedCount, 2);
      assert.equal(res.skippedCount, 1);
      assert.equal(capturedReq.auth, 'Bearer naumi-pat-test1234567890abcdef');
      assert.equal(capturedReq.body.platformItemId, '10098234101');
      assert.equal(capturedReq.body.reviews.length, 2);
    } finally {
      await bridge.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('bundled naumi-competitor-review-collector skill exists with browser and middle-platform guardrails', () => {
  const skillPath = path.resolve(__dirname, '../../plugins/naumi-enterprise/middle-platform-skills/naumi-competitor-review-collector/SKILL.md');
  assert.equal(fs.existsSync(skillPath), true);
  const body = fs.readFileSync(skillPath, 'utf8');
  assert.match(body, /naumi-competitor-review-collector/);
  assert.match(body, /extract_reviews/);
  assert.match(body, /ingest_competitor_reviews/);
  assert.match(body, /naumi_list_smart_review_items/);
  assert.match(body, /严禁自动发评/);
});

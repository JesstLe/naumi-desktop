'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MiddlePlatformSession, validatePat, renderSkillMarkdown } = require('../app/middle-platform.cjs');
const { parseDeepLink, extractDeepLinkFromArgv } = require('../app/deep-link.cjs');
const { startBridge } = require('../app/tools.cjs');

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-mp-test-'));
}

test('validatePat rejects malformed tokens and accepts naumi-pat-* tokens', () => {
  assert.throws(() => validatePat('sk-not-a-pat'), /MIDDLE_PLATFORM_PAT_INVALID/);
  assert.throws(() => validatePat('naumi-pat-short'), /MIDDLE_PLATFORM_PAT_INVALID/);
  assert.throws(() => validatePat('naumi-pat-has space 123456'), /MIDDLE_PLATFORM_PAT_INVALID/);
  assert.equal(validatePat('  naumi-pat-abcdef1234567890  '), 'naumi-pat-abcdef1234567890');
});

test('parseDeepLink validates naumi-agent:// protocol, origin and actions', () => {
  const parsed = parseDeepLink(
    'naumi-agent://open?origin=http%3A%2F%2F127.0.0.1%3A8080&ticket=tk-123&action=selection_crawl&skill=SKL-COMPETITOR-PAIN&context=%7B%22spuId%22%3A101%7D'
  );
  assert.equal(parsed.origin, 'http://127.0.0.1:8080');
  assert.equal(parsed.ticket, 'tk-123');
  assert.equal(parsed.action, 'selection_crawl');
  assert.equal(parsed.skillCode, 'SKL-COMPETITOR-PAIN');
  assert.deepEqual(parsed.context, { spuId: 101 });

  assert.throws(() => parseDeepLink('https://evil.example/open'), /DEEPLINK_PROTOCOL_INVALID/);
  assert.throws(() => parseDeepLink('naumi-agent://open?action=rm_rf'), /DEEPLINK_ACTION_UNSUPPORTED/);
  assert.throws(() => parseDeepLink('naumi-agent://open?origin=http://evil.example'), /MIDDLE_PLATFORM_ORIGIN_INVALID/);

  const fromArgv = extractDeepLinkFromArgv(['Naumi.exe', 'naumi-agent://open?action=ad_spend_sync']);
  assert.equal(fromArgv.action, 'ad_spend_sync');
});

test('MiddlePlatformSession encrypts PAT, masks state, syncs SKILL.md, enforces archive confirmation, and routes via loopback bridge', async () => {
  const home = makeTempHome();
  const calls = [];
  const fakeSafeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (str) => Buffer.from('ENC:' + str, 'utf8'),
    decryptString: (buf) => {
      const text = buf.toString('utf8');
      assert.ok(text.startsWith('ENC:'));
      return text.slice(4);
    },
  };
  const fakeFetcher = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', auth: init.headers?.Authorization, body: init.body });
    if (url.endsWith('/api/open/v1/models')) {
      return new Response(JSON.stringify({ object: 'list', data: [{ id: 'gpt-5.2' }, { id: 'deepseek-r1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/api/open/tools/manifest')) {
      return new Response(JSON.stringify({ code: 200, data: { tools: [{ name: 'naumi_query_dashboard' }] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/api/open/desktop/skills')) {
      return new Response(
        JSON.stringify({
          code: 200,
          data: [
            {
              skillId: 1,
              skillCode: 'SKL-HEALTH-COMPLIANCE',
              skillName: '大健康违禁词合规体检',
              category: 'COMPLIANCE',
              description: '审查广告法违禁词',
              systemPrompt: '你是大健康合规官',
              userPromptTemplate: '商品：{{product}}',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/api/open/desktop/heartbeat')) {
      return new Response(JSON.stringify({ code: 200, data: { presenceSource: 'DESKTOP_ONLINE' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/api/open/desktop/ingest/voc')) {
      return new Response(JSON.stringify({ code: 200, data: { insertedCount: 2 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/api/open/desktop/sessions/sync')) {
      assert.equal(JSON.parse(init.body).externalSessionId, 's1');
      return new Response(JSON.stringify({ code: 200, data: { synced: true, externalSessionId: 's1', messageCount: 0 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ code: 404, msg: 'not found' }), { status: 404 });
  };

  try {
    const mp = new MiddlePlatformSession({ home, safeStorage: fakeSafeStorage, fetcher: fakeFetcher, deviceName: 'Test-Mac' });
    const pat = 'naumi-pat-test1234567890abcdef';
    const connected = await mp.connect({ origin: 'http://127.0.0.1:8080', patToken: pat });
    assert.equal(connected.connected, true);
    assert.equal(connected.modelCount, 2);
    assert.equal(connected.toolCount, 1);
    assert.equal(connected.skillCount, 1);
    assert.ok(!JSON.stringify(connected).includes(pat), 'raw PAT must never leak in state()');

    // Disk file must store encrypted value, never plaintext PAT
    const rawOnDisk = fs.readFileSync(path.join(home, 'naumi-middle-platform.json'), 'utf8');
    assert.ok(!rawOnDisk.includes(pat), 'PAT must be encrypted at rest when safeStorage is available');

    // Synced SKILL.md materialized for dsh
    const skillFile = path.join(home, 'middle-platform-skills', 'skl-health-compliance', 'SKILL.md');
    assert.ok(fs.existsSync(skillFile));
    const md = fs.readFileSync(skillFile, 'utf8');
    assert.ok(md.includes('大健康违禁词合规体检'));
    assert.ok(renderSkillMarkdown({ skillCode: 'A', skillName: 'B' }).includes('name: a'));

    // Archive requires explicit confirmArchive=true
    await assert.rejects(() => mp.archiveSession({ title: 'private chat' }), /MIDDLE_PLATFORM_ARCHIVE_CONFIRM_REQUIRED/);
    const archived = await mp.archiveSession({ confirmArchive: true, title: 'verified deliverable', externalSessionId: 's1' });
    assert.equal(archived.synced, true);
    assert.equal(archived.externalSessionId, 's1');

    // Loopback bridge exposes /middle-platform/request safely with token auth
    const bridge = await startBridge({ home, guests: { entries: () => [], selected: () => null }, window: null, middlePlatform: mp });
    try {
      const desc = JSON.parse(fs.readFileSync(path.join(home, 'naumi-desktop-bridge.json'), 'utf8'));
      assert.equal(desc.middlePlatform.protocolVersion, 1);
      assert.equal(desc.middlePlatform.connected, true);

      const resp = await fetch(`http://127.0.0.1:${desc.port}/middle-platform/request`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${desc.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ingest', kind: 'voc', payload: { items: [{ content: 'ok' }] } }),
      });
      const json = await resp.json();
      assert.equal(resp.status, 200);
      assert.equal(json.ok, true);
      assert.equal(json.data.insertedCount, 2);
    } finally {
      await bridge.close();
    }

    mp.disconnect();
    assert.equal(mp.state().connected, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

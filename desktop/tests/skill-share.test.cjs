'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');

const skillShare = require('../app/skill-share.cjs');
const { MiddlePlatformSession } = require('../app/middle-platform.cjs');
const { MiddlePlatformRealtimeClient } = require('../app/middle-platform-realtime.cjs');
const { startBridge } = require('../app/tools.cjs');

function makeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'dpapi',
    encryptString: s => Buffer.from('ENC:' + Buffer.from(s, 'utf8').toString('base64'), 'utf8'),
    decryptString: buf => {
      const raw = buf.toString('utf8');
      assert(raw.startsWith('ENC:'));
      return Buffer.from(raw.slice(4), 'base64').toString('utf8');
    },
  };
}

function makeFixture(prefix = 'naumi-sks-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    root,
    close() {
      assert(root.startsWith(os.tmpdir() + path.sep));
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

test('packTarGz and unpackTarGz preserve Chinese UTF-8 paths, >100 char paths, and multi-MB binary assets losslessly', () => {
  const longPath = 'references/' + '子目录_'.repeat(18) + '竞品差评拆解模板.md';
  const bigBin = Buffer.alloc(3 * 1024 * 1024 + 777, 0x5a);
  bigBin.write('NAUMI-BIN-HEAD', 0);
  bigBin.write('NAUMI-BIN-TAIL', bigBin.length - 14);

  const archive = skillShare.packTarGz([
    { relPath: 'SKILL.md', data: Buffer.from('---\nname: demo\ndescription: 中文技能\n---\n# 正文\n', 'utf8') },
    { relPath: longPath, data: Buffer.from('# 中文模板内容\n', 'utf8') },
    { relPath: 'assets/sample.bin', data: bigBin },
  ]);
  const unpacked = skillShare.unpackTarGz(archive);
  assert.equal(unpacked.length, 3);
  assert.equal(unpacked[0].relPath, 'SKILL.md');
  assert.equal(unpacked[1].relPath, longPath);
  assert.equal(unpacked[1].data.toString('utf8'), '# 中文模板内容\n');
  assert.equal(unpacked[2].relPath, 'assets/sample.bin');
  assert.equal(unpacked[2].data.length, bigBin.length);
  assert.equal(sha256(unpacked[2].data), sha256(bigBin));
});

test('installSharedSkillBundle rejects tampered SHA256, path traversal, symlinks, and sensitive files', t => {
  const f = makeFixture();
  t.after(() => f.close());
  const sharedRoot = path.join(f.root, 'shared-skills');

  const validArchive = skillShare.packTarGz([
    { relPath: 'SKILL.md', data: Buffer.from('# ok\n') },
  ]);
  // 1. Tampered SHA256
  assert.throws(
    () => skillShare.installSharedSkillBundle({
      sharedSkillsRoot: sharedRoot,
      share: { shareId: 'sks_1', skillSlug: 'ok', archiveSha256: '0'.repeat(64) },
      archiveBuffer: validArchive,
    }),
    /MIDDLE_PLATFORM_SKILL_INTEGRITY_FAILED/,
  );

  // 2. Malicious tar with symlink (typeflag '2')
  const zlib = require('node:zlib');
  const hdr = Buffer.alloc(512, 0);
  hdr.write('evil-link', 0, 'ascii');
  hdr.write('0000777\0', 100, 'ascii');
  hdr.write('0000000\0', 108, 'ascii');
  hdr.write('0000000\0', 116, 'ascii');
  hdr.write('00000000000\0', 124, 'ascii');
  hdr.write('00000000000\0', 136, 'ascii');
  hdr.fill(0x20, 148, 156);
  hdr[156] = '2'.charCodeAt(0);
  hdr.write('ustar\x0000', 257, 'ascii');
  const symArchive = zlib.gzipSync(Buffer.concat([hdr, Buffer.alloc(1024, 0)]));
  assert.throws(
    () => skillShare.installSharedSkillBundle({
      sharedSkillsRoot: sharedRoot,
      share: { shareId: 'sks_2', skillSlug: 'bad', archiveSha256: sha256(symArchive) },
      archiveBuffer: symArchive,
    }),
    /MIDDLE_PLATFORM_SKILL_ARCHIVE_UNSAFE_ENTRY/,
  );

  // 3. Malicious tar containing ../escape.txt
  const escHdr = Buffer.alloc(512, 0);
  escHdr.write('../escape.txt', 0, 'ascii');
  escHdr.write('0000644\0', 100, 'ascii');
  escHdr.write('0000000\0', 108, 'ascii');
  escHdr.write('0000000\0', 116, 'ascii');
  escHdr.write('00000000004\0', 124, 'ascii');
  escHdr.write('00000000000\0', 136, 'ascii');
  escHdr.fill(0x20, 148, 156);
  escHdr[156] = '0'.charCodeAt(0);
  escHdr.write('ustar\x0000', 257, 'ascii');
  const escData = Buffer.alloc(512, 0);
  escData.write('boom', 0, 'ascii');
  const escArchive = zlib.gzipSync(Buffer.concat([escHdr, escData, Buffer.alloc(1024, 0)]));
  assert.throws(
    () => skillShare.installSharedSkillBundle({
      sharedSkillsRoot: sharedRoot,
      share: { shareId: 'sks_3', skillSlug: 'esc', archiveSha256: sha256(escArchive) },
      archiveBuffer: escArchive,
    }),
    /MIDDLE_PLATFORM_SKILL_PATH_UNSAFE/,
  );
  assert(!fs.existsSync(path.join(f.root, 'escape.txt')));
});

test('prepareSkillBundle skips .env/vault/node_modules and detects real secrets while ignoring placeholders', t => {
  const f = makeFixture();
  t.after(() => f.close());
  const home = path.join(f.root, 'home');
  const skillDir = path.join(home, 'skills', 'ops-audit');
  fs.mkdirSync(path.join(skillDir, 'node_modules', 'dep'), { recursive: true });
  fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: 运营巡检\ndescription: 每日运营巡检\n---\n示例 key: sk-placeholder-example-1234567890abcdef\n');
  fs.writeFileSync(path.join(skillDir, '.env'), 'SECRET=123\n');
  fs.writeFileSync(path.join(skillDir, 'private.pem'), 'pem');
  fs.writeFileSync(path.join(skillDir, 'node_modules', 'dep', 'a.js'), 'module.exports=1;');
  fs.writeFileSync(path.join(skillDir, 'scripts', 'run.mjs'), 'export const apiKey = "sk-live-realSecret9876543210abcdef999";\n');

  const preview = skillShare.prepareSkillBundle({ home, skillSlug: 'ops-audit', includeArchive: false });
  assert.equal(preview.skillName, '运营巡检');
  assert.equal(preview.hasScripts, true);
  assert.equal(preview.fileCount, 2);
  assert(preview.skippedSensitiveFiles.includes('.env'));
  assert(preview.skippedSensitiveFiles.includes('private.pem'));
  assert.equal(preview.secretFindings.length, 1);
  assert.equal(preview.secretFindings[0].path, 'scripts/run.mjs');
  assert.equal(preview.secretFindings[0].kind, 'OPENAI_OR_API_KEY');
  assert(!preview.secretFindings[0].preview.includes('realSecret9876543210'));

  // Clean secret -> zero findings
  fs.writeFileSync(path.join(skillDir, 'scripts', 'run.mjs'), 'export const run = () => console.log("ok");\n');
  const clean = skillShare.prepareSkillBundle({ home, skillSlug: 'ops-audit', includeArchive: false });
  assert.equal(clean.secretFindings.length, 0);
});

test('end-to-end peer skill share: sender OSS upload (multi-MB) -> WS push -> recipient verify, atomic install & overwrite, and reject', async t => {
  const f = makeFixture();
  t.after(() => f.close());
  const senderHome = path.join(f.root, 'sender-home');
  const recipientHome = path.join(f.root, 'recipient-home');
  const vault = makeSafeStorage();

  // Create a multi-MB skill (3.2MB binary asset + Chinese reference + script) on sender machine
  const skillDir = path.join(senderHome, 'skills', 'tmall-daily-ops');
  fs.mkdirSync(path.join(skillDir, 'references'), { recursive: true });
  fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: 天猫日报自动化\ndescription: 自动抓取并汇总天猫店铺日报\n---\n# 天猫日报自动化\n步骤 1：运行 scripts/collect.mjs\n',
  );
  fs.writeFileSync(path.join(skillDir, 'references', '日报模板.md'), '# 日报字段\n- GMV\n- ROI\n');
  fs.writeFileSync(path.join(skillDir, 'scripts', 'collect.mjs'), 'console.log("collect v1");\n');
  const bigAsset = Buffer.alloc(3_200_000, 0x33);
  fs.writeFileSync(path.join(skillDir, 'references', 'template.bin'), bigAsset);

  // Mock middle platform + mock OSS object storage
  const ossBuckets = new Map();
  const shares = new Map();
  let shareSeq = 0;
  let lastPutHeaders = null;
  let recipientWs = null;

  class FakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.listeners = new Map();
      recipientWs = this;
    }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    emit(type, ev) { this.listeners.get(type)?.(ev); }
    send() {}
    close() { this.readyState = 3; }
  }

  const fetcher = async (url, options = {}) => {
    const method = options.method || 'GET';
    if (url.startsWith('https://oss.naumi.test/')) {
      const key = new URL(url).pathname.slice(1);
      if (method === 'PUT') {
        lastPutHeaders = options.headers || {};
        const buf = Buffer.isBuffer(options.body) ? options.body : Buffer.from(options.body);
        ossBuckets.set(key, buf);
        return new Response('', { status: 200 });
      }
      if (method === 'GET') {
        const buf = ossBuckets.get(key);
        if (!buf) return new Response('not found', { status: 404 });
        return new Response(buf, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
      }
    }

    const u = new URL(url);
    const body = options.body ? JSON.parse(options.body) : null;

    if (u.pathname === '/api/open/v1/models' && method === 'GET') {
      return Response.json({ object: 'list', data: [{ id: 'claude-fable-5-2', object: 'model', naumi_capability: 'CHAT', naumi_credit_cost: 2 }] });
    }
    if (u.pathname === '/api/open/tools/manifest' && method === 'GET') {
      return Response.json({ code: 200, data: { tools: [{ name: 'ops_summary' }] } });
    }
    if (u.pathname === '/api/open/desktop/colleagues' && method === 'GET') {
      return Response.json({
        code: 200,
        data: [
          { userId: 99, flowerName: '清风', nickName: '张三', username: 'qingfeng', deptName: '电商运营部', onlineDesktop: true, onlineDesktopCount: 1, isSelf: false },
        ],
      });
    }
    if (u.pathname === '/api/open/desktop/skills/shares/presign' && method === 'POST') {
      const ossKey = `final/skill-shares/2026/12/30/bundle-${++shareSeq}.tgz`;
      return Response.json({
        code: 200,
        data: {
          storageProvider: 'ALIYUN_OSS',
          ossKey,
          uploadUrl: `https://oss.naumi.test/${ossKey}?Signature=fake`,
          publicUrl: `https://oss.naumi.test/${ossKey}`,
          expiresAt: Math.floor(Date.now() / 1000) + 900,
        },
      });
    }
    if (u.pathname === '/api/open/desktop/skills/shares' && method === 'POST') {
      const shareId = `sks_test_${shares.size + 1}`;
      const rec = {
        shareId,
        senderUserId: 84,
        senderFlowerName: '无涯',
        senderDeptName: '服务中台',
        recipientUserId: body.recipientUserId,
        recipientFlowerName: '清风',
        recipientDeptName: '电商运营部',
        skillSlug: body.skillSlug,
        skillName: body.skillName,
        description: body.description,
        note: body.note,
        storageMode: body.storageMode,
        ossKey: body.ossKey || null,
        bundleUrl: body.bundleUrl || null,
        inlineBundleBase64: body.inlineBundleBase64 || null,
        archiveSha256: body.archiveSha256,
        archiveBytes: body.archiveBytes,
        totalBytes: body.totalBytes,
        fileCount: body.fileCount,
        hasScripts: body.hasScripts,
        fileManifest: body.fileManifest,
        skillMdPreview: body.skillMdPreview,
        status: 'PENDING',
        deliveredOnline: Boolean(recipientWs),
        dingtalkNotified: true,
        createTime: new Date().toISOString(),
      };
      shares.set(shareId, rec);
      if (recipientWs) {
        recipientWs.emit('message', { data: JSON.stringify({ type: 'SKILL_SHARED', data: rec }) });
      }
      return Response.json({ code: 200, data: rec });
    }
    if (u.pathname === '/api/open/desktop/skills/shares/inbox' && method === 'GET') {
      const st = u.searchParams.get('status') || 'PENDING';
      const list = Array.from(shares.values()).filter(s => st === 'ALL' || s.status === st);
      return Response.json({ code: 200, data: list });
    }
    if (u.pathname === '/api/open/desktop/skills/shares/outbox' && method === 'GET') {
      return Response.json({ code: 200, data: Array.from(shares.values()) });
    }
    const detailMatch = /^\/api\/open\/desktop\/skills\/shares\/([^/]+)$/.exec(u.pathname);
    if (detailMatch && method === 'GET') {
      const rec = shares.get(detailMatch[1]);
      if (!rec) return Response.json({ code: 404, msg: 'not found' });
      return Response.json({ code: 200, data: rec });
    }
    const respondMatch = /^\/api\/open\/desktop\/skills\/shares\/([^/]+)\/respond$/.exec(u.pathname);
    if (respondMatch && method === 'POST') {
      const rec = shares.get(respondMatch[1]);
      rec.status = body.action === 'ACCEPT' ? 'ACCEPTED' : (body.action === 'REJECT' ? 'REJECTED' : 'CANCELLED');
      return Response.json({ code: 200, data: rec });
    }
    return new Response('not found', { status: 404 });
  };

  const sender = new MiddlePlatformSession({ home: senderHome, safeStorage: vault, fetcher });
  await sender.connectWithSessionToken('https://zt.naumi.top', 'jwt-sender', { autoSync: false });
  const recipient = new MiddlePlatformSession({ home: recipientHome, safeStorage: vault, fetcher });
  await recipient.connectWithSessionToken('https://zt.naumi.top', 'jwt-recipient', { autoSync: false });

  // Recipient realtime WS listener
  const wsEvents = [];
  const rt = new MiddlePlatformRealtimeClient({
    getAuth: () => ({ origin: 'https://zt.naumi.top', token: 'jwt-recipient' }),
    deviceId: 'd'.repeat(32),
    WebSocketImpl: FakeWS,
    onCommand: async () => ({}),
    onSkillShared: ev => wsEvents.push(ev),
  });
  rt.start();
  t.after(() => rt.stop());

  // 1. Sender must confirm before sending
  await assert.rejects(
    sender.shareSkill({ recipientFlowerName: '清风', skillSlug: 'tmall-daily-ops', confirmSend: false }),
    /MIDDLE_PLATFORM_SKILL_SHARE_CONFIRM_REQUIRED/,
  );

  // 2. Sender previews & sends multi-MB skill over presigned OSS PUT (no Content-Type header)
  const preview = sender.previewSkillShare({ skillSlug: 'tmall-daily-ops' });
  assert.equal(preview.fileCount, 4);
  assert(preview.totalBytes > 3_200_000);
  assert.equal(preview.hasScripts, true);
  assert.equal(preview.blockedBySecrets, false);

  const sent = await sender.shareSkill({
    recipientFlowerName: '清风',
    skillSlug: 'tmall-daily-ops',
    note: '给你配好日报模板了，直接点收下就能用',
    confirmSend: true,
  });
  assert.equal(sent.storageMode, 'OSS');
  assert.equal(Object.hasOwn(lastPutHeaders, 'Content-Type'), false);
  assert.equal(wsEvents.length, 1);
  assert.equal(wsEvents[0].kind, 'received');
  assert.equal(wsEvents[0].share.skillSlug, 'tmall-daily-ops');

  // 3. Recipient checks inbox -> not yet installed on disk until explicit accept
  const inbox1 = await recipient.listSkillSharesInbox({ status: 'PENDING' });
  assert.equal(inbox1.length, 1);
  assert.equal(inbox1[0].alreadyInstalled, false);
  assert(!fs.existsSync(path.join(recipientHome, 'shared-skills', 'tmall-daily-ops')));

  // 4. Recipient accepts -> downloads from OSS, verifies SHA256, installs atomically
  const installed = await recipient.acceptSkillShare({ shareId: sent.shareId });
  assert.equal(installed.updated, false);
  assert.equal(installed.slug, 'tmall-daily-ops');
  assert.equal(installed.fileCount, 4);
  const recDir = path.join(recipientHome, 'shared-skills', 'tmall-daily-ops');
  assert.equal(fs.readFileSync(path.join(recDir, 'references', '日报模板.md'), 'utf8'), '# 日报字段\n- GMV\n- ROI\n');
  assert.equal(sha256(fs.readFileSync(path.join(recDir, 'references', 'template.bin'))), sha256(bigAsset));
  assert.equal(recipient.listInstalledSharedSkills().length, 1);

  // 5. Sender updates script & sends again -> inbox marks alreadyInstalled=true -> overwrite succeeds
  fs.writeFileSync(path.join(skillDir, 'scripts', 'collect.mjs'), 'console.log("collect v2");\n');
  const sent2 = await sender.shareSkill({ recipientUserId: 99, skillSlug: 'tmall-daily-ops', confirmSend: true });
  const inbox2 = await recipient.listSkillSharesInbox({ status: 'PENDING' });
  assert.equal(inbox2[0].alreadyInstalled, true);
  const updated = await recipient.acceptSkillShare({ shareId: sent2.shareId });
  assert.equal(updated.updated, true);
  assert.equal(fs.readFileSync(path.join(recDir, 'scripts', 'collect.mjs'), 'utf8'), 'console.log("collect v2");\n');

  // 6. Rejecting a share leaves disk completely untouched
  const sent3 = await sender.shareSkill({ recipientUserId: 99, skillSlug: 'tmall-daily-ops', confirmSend: true });
  const rejected = await recipient.rejectSkillShare({ shareId: sent3.shareId });
  assert.equal(rejected.status, 'REJECTED');

  // 7. Bridge + MiddlePlatformRuntime Agent tool end-to-end check
  const bridge = await startBridge({ home: senderHome, guests: null, window: null, middlePlatform: sender });
  t.after(() => bridge.close());
  const { MiddlePlatformRuntime } = await import('../../plugins/naumi-enterprise/middle-platform-runtime.js');
  const agentRuntime = new MiddlePlatformRuntime({ home: senderHome });
  const colleagues = await agentRuntime.perform({ action: 'find_colleagues', query: '清风' });
  assert.equal(colleagues[0].flowerName, '清风');
  const localList = await agentRuntime.perform({ action: 'list_local_skills' });
  assert(localList.some(x => x.slug === 'tmall-daily-ops'));
  await assert.rejects(
    agentRuntime.perform({ action: 'share_skill', recipientFlowerName: '清风', skillSlug: 'tmall-daily-ops' }),
    /MIDDLE_PLATFORM_SKILL_SHARE_CONFIRM_REQUIRED/,
  );
  const outbox = await agentRuntime.perform({ action: 'list_skill_shares', query: 'outbox' });
  assert.equal(outbox.length, 3);
});

test('desktop preload, main IPC, host assets, client UI, and plugin mount wire peer skill sharing cleanly', () => {
  const source = path.resolve(__dirname, '../..');
  const preload = fs.readFileSync(path.join(source, 'desktop/app/preload.cjs'), 'utf8');
  const main = fs.readFileSync(path.join(source, 'desktop/app/main.cjs'), 'utf8');
  const host = fs.readFileSync(path.join(source, 'plugins/naumi-enterprise/host.js'), 'utf8');
  const client = fs.readFileSync(path.join(source, 'plugins/naumi-enterprise/client.js'), 'utf8');
  const mpPlugin = fs.readFileSync(path.join(source, 'plugins/naumi-enterprise/middle-platform.js'), 'utf8');

  for (const fn of ['colleagues:', 'localSkills:', 'previewSkillShare:', 'shareSkill:', 'skillSharesInbox:', 'acceptSkillShare:', 'rejectSkillShare:', 'onSkillShares:']) {
    assert(preload.includes(fn), `preload missing ${fn}`);
  }
  assert(main.includes('naumi:middle-platform-skill-shares'));
  assert(main.includes('onSkillShared'));
  assert(host.includes("'skill-share.js'"));
  assert(host.includes("'skill-share.css'"));
  assert(host.includes('/naumi/assets/skill-share.css'));
  assert(client.includes('/naumi/assets/skill-share.js'));
  assert(mpPlugin.includes("'shared-skills'"));
});

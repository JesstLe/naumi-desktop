'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  MIDDLE_PLATFORM_IDENTITY_ORIGIN,
  namespace,
  bindAccount,
  publicUser,
} = require('../app/identity.cjs');
const { IdentityRuntime } = require('../app/identity-runtime.cjs');
const { identity: profileIdentity } = require('../app/profile.cjs');
const {
  LEGACY_CANVAS_ORIGIN,
  PROFILE_LINK_FILE,
  MIGRATION_RECEIPT_FILE,
  discoverLegacyProfiles,
  migrateLegacyProfile,
} = require('../app/legacy-profile-migration.cjs');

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

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-legacy-migrate-'));
  return {
    root,
    close() {
      assert(root.startsWith(os.tmpdir() + path.sep));
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function makeMPFetcher(users = {
  无涯: { userId: 84, username: 'dd_0406', flowerName: '无涯', nickName: '吕俊桦', deptName: '服务中台' },
  清风: { userId: 99, username: 'dd_0499', flowerName: '清风', nickName: '张三', deptName: '运营部' },
}) {
  const activeTokens = new Map();
  return async (url, options = {}) => {
    const method = options.method || 'GET';
    const auth = options.headers?.Authorization || '';
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.endsWith('/api/auth/login') && method === 'POST') {
      const u = users[body?.username];
      if (!u || body?.password !== 'pass123') return Response.json({ code: 401, msg: 'bad' });
      const tok = 'jwt-' + u.userId + '-tok';
      activeTokens.set(tok, u);
      return Response.json({ code: 200, data: { token: tok, user: u } });
    }
    if (url.endsWith('/api/auth/me') && method === 'GET') {
      const tok = auth.replace(/^Bearer\s+/, '');
      const u = activeTokens.get(tok);
      if (!u) return Response.json({ code: 401, msg: 'unauth' }, { status: 401 });
      return Response.json({ code: 200, data: { user: u } });
    }
    if (url.endsWith('/api/auth/logout') && method === 'POST') {
      const tok = auth.replace(/^Bearer\s+/, '');
      activeTokens.delete(tok);
      return Response.json({ code: 200, data: null });
    }
    return Response.json({ code: 404 }, { status: 404 });
  };
}

function seedLegacy47Profile(userData, email, { sessions = ['session-old-1', 'session-old-2'], withBots = true } = {}) {
  const bound = bindAccount(userData, LEGACY_CANVAS_ORIGIN, { email, name: email });
  const home = path.join(bound.root, 'harness');
  fs.mkdirSync(home, { recursive: true });
  const inst = profileIdentity(home);
  const wsPath = path.join(home, 'workspace');
  fs.mkdirSync(wsPath, { recursive: true });
  const encodedWs = '--legacy-ws--';
  for (const sid of sessions) {
    const sdir = path.join(home, 'sessions', encodedWs, sid);
    fs.mkdirSync(sdir, { recursive: true });
    fs.writeFileSync(path.join(sdir, 'events.jsonl'), JSON.stringify({ id: sid, text: 'hello from 47' }) + '\n');
  }
  if (sessions.length > 0) {
    fs.mkdirSync(path.join(home, 'storages'), { recursive: true });
    fs.writeFileSync(path.join(home, 'storages', 'workspace.json'), JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, defaultWorkspaceId: 'ws-old-default', workspaceIds: ['ws-old-default'], archivedSessionIds: [] },
      tables: {
        workspaces: {
          'ws-old-default': { path: wsPath, title: 'workspace', sessionIds: [...sessions] },
        },
      },
    }, null, 2));
  }
  if (withBots) {
    fs.mkdirSync(path.join(home, 'naumi'), { recursive: true });
    fs.writeFileSync(path.join(home, 'naumi', 'bots.json'), JSON.stringify([{ id: 'bot-1', name: '运营助手' }]));
  }
  fs.mkdirSync(path.join(bound.root, 'browser-plugins'), { recursive: true });
  fs.writeFileSync(path.join(bound.root, 'browser-plugins', 'plugin.txt'), 'diantoushi');
  return { ...bound, home, inst, wsPath };
}

test('discoverLegacyProfiles finds non-empty 47 profiles, skips empty ones and symlinks', () => {
  const f = makeFixture();
  try {
    const rich = seedLegacy47Profile(f.root, 'alice@company.com', { sessions: ['s1', 's2', 's3'], withBots: true });
    seedLegacy47Profile(f.root, 'empty@company.com', { sessions: [], withBots: false });
    const other = makeFixture();
    try {
      fs.symlinkSync(other.root, path.join(f.root, 'identity-profiles', 'a'.repeat(64)), 'junction');
      const list = discoverLegacyProfiles(f.root);
      assert.equal(list.length, 1);
      assert.equal(list[0].profileId, rich.profileId);
      assert.equal(list[0].email, 'alice@company.com');
      assert.equal(list[0].sessionCount, 3);
      assert.equal(list[0].hasBots, true);
    } finally {
      fs.unlinkSync(path.join(f.root, 'identity-profiles', 'a'.repeat(64)));
      other.close();
    }
  } finally {
    f.close();
  }
});

test('first-time middle-platform login migrates legacy 47 profile in-place with homeHash and data intact', async () => {
  const f = makeFixture();
  try {
    const legacy = seedLegacy47Profile(f.root, 'wuya@company.com');
    const runtime = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: makeSafeStorage(),
      fetcher: makeMPFetcher(),
    });
    assert.equal(runtime.status().legacyProfiles.length, 1);
    assert.equal(runtime.status().legacyMigrationPrompt, false);

    const active = await runtime.login({ account: '无涯', password: 'pass123', legacyProfileId: legacy.profileId });
    assert.equal(active.root, legacy.root);
    assert.equal(active.profileId, legacy.profileId);
    assert.equal(active.migratedFrom, 'wuya@company.com');

    // Verify original homeHash / desktop-instance.json validates cleanly without relocation error
    assert.deepEqual(profileIdentity(path.join(active.root, 'harness')), legacy.inst);
    assert.equal(fs.readFileSync(path.join(active.root, 'browser-plugins', 'plugin.txt'), 'utf8'), 'diantoushi');

    // Cold restore resolves straight to migrated root with no further prompt
    const cold = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: makeSafeStorage(),
      fetcher: makeMPFetcher(),
    });
    // Use same server token store via fresh runtime sharing fetcher
    const fetcher = makeMPFetcher();
    const r2 = new IdentityRuntime({ userData: f.root, managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN, authMode: 'middle-platform', safeStorage: makeSafeStorage(), fetcher });
    await r2.logout();
    const relogged = await r2.login({ account: '无涯', password: 'pass123' });
    assert.equal(relogged.root, legacy.root);
    assert.equal(relogged.profileId, legacy.profileId);
    assert.equal(r2.status().legacyMigrationPrompt, false);
    assert.equal(r2.status().legacyProfiles.length, 0);
    assert.equal(r2.status().migratedFrom, 'wuya@company.com');
    assert.equal(await cold.restore(), null);
  } finally {
    f.close();
  }
});

test('already-upgraded user sees startup prompt and merges new sessions losslessly into legacy 47 profile', async () => {
  const f = makeFixture();
  const fetcher = makeMPFetcher();
  try {
    const legacy = seedLegacy47Profile(f.root, 'wuya@company.com', { sessions: ['session-old-1'] });
    const runtime = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: makeSafeStorage(),
      fetcher,
    });
    // Simulate user who upgraded to 0.4.30-0.4.32 and logged in WITHOUT migration
    const initial = await runtime.login({ account: '无涯', password: 'pass123' });
    assert.notEqual(initial.root, legacy.root);

    // Simulate user chatting 1 new session today in the temporary new profile
    const newHome = path.join(initial.root, 'harness');
    const newWsPath = path.join(newHome, 'workspace');
    fs.mkdirSync(newWsPath, { recursive: true });
    fs.mkdirSync(path.join(newHome, 'sessions', '--new-ws--', 'session-today-1'), { recursive: true });
    fs.writeFileSync(path.join(newHome, 'sessions', '--new-ws--', 'session-today-1', 'events.jsonl'), '{"today":true}\n');
    // Also simulate a colliding session name in legacy to verify strict no-clobber
    fs.mkdirSync(path.join(newHome, 'sessions', '--legacy-ws--', 'session-old-1'), { recursive: true });
    fs.writeFileSync(path.join(newHome, 'sessions', '--legacy-ws--', 'session-old-1', 'events.jsonl'), '{"must-not-overwrite":true}\n');
    fs.mkdirSync(path.join(newHome, 'attachments'), { recursive: true });
    fs.writeFileSync(path.join(newHome, 'attachments', 'today.png'), 'png-bytes');
    fs.mkdirSync(path.join(newHome, 'storages'), { recursive: true });
    fs.writeFileSync(path.join(newHome, 'storages', 'workspace.json'), JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, defaultWorkspaceId: 'ws-today', workspaceIds: ['ws-today'], archivedSessionIds: [] },
      tables: {
        workspaces: {
          'ws-today': { path: newWsPath, title: '今日新工作区', sessionIds: ['session-today-1'] },
        },
      },
    }, null, 2));

    // Cold restore on v0.4.33 detects unclaimed legacy profile and triggers prompt
    const restarted = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: makeSafeStorage(),
      fetcher,
    });
    await restarted.restore();
    assert.equal(restarted.status().legacyMigrationPrompt, true);
    assert.equal(restarted.status().legacyProfiles.length, 1);

    // User clicks one-click restore
    const { active, result } = restarted.migrateStandaloneLegacy(legacy.profileId);
    assert.equal(active.root, legacy.root);
    assert.equal(result.mergeResult.copiedSessions, 1);
    assert.equal(result.mergeResult.copiedAttachments, 1);
    assert.equal(result.mergeResult.mergedWorkspaces, 1);

    // Old session untouched (no-clobber!)
    assert(fs.readFileSync(path.join(legacy.home, 'sessions', '--legacy-ws--', 'session-old-1', 'events.jsonl'), 'utf8').includes('hello from 47'));
    // Today's new session & attachment merged cleanly
    assert(fs.readFileSync(path.join(legacy.home, 'sessions', '--new-ws--', 'session-today-1', 'events.jsonl'), 'utf8').includes('"today":true'));
    assert.equal(fs.readFileSync(path.join(legacy.home, 'attachments', 'today.png'), 'utf8'), 'png-bytes');
    // workspace.json preserves legacy defaultWorkspaceId, adds today's workspace, and keeps backup
    const mergedWs = JSON.parse(fs.readFileSync(path.join(legacy.home, 'storages', 'workspace.json'), 'utf8'));
    assert.equal(mergedWs.global.defaultWorkspaceId, 'ws-old-default');
    assert(mergedWs.global.workspaceIds.includes('ws-old-default'));
    assert(mergedWs.global.workspaceIds.includes('ws-today'));
    assert(fs.existsSync(path.join(legacy.home, 'storages', 'workspace.pre-migration.json')));
    assert.equal(restarted.status().legacyMigrationPrompt, false);
  } finally {
    f.close();
  }
});

test('crash recovery at every fault point is idempotent and prevents cross-account takeover', () => {
  for (const faultPoint of ['after-merge', 'after-receipt', 'after-owner']) {
    const f = makeFixture();
    try {
      const legacy = seedLegacy47Profile(f.root, 'emp@company.com');
      const userA = publicUser({ userId: 84, username: 'u84', flowerName: '无涯', authMode: 'middle-platform' });
      const userB = publicUser({ userId: 99, username: 'u99', flowerName: '清风', authMode: 'middle-platform' });
      const ztIdA = namespace(MIDDLE_PLATFORM_IDENTITY_ORIGIN, userA);
      const ztIdB = namespace(MIDDLE_PLATFORM_IDENTITY_ORIGIN, userB);

      assert.throws(() => migrateLegacyProfile({
        userData: f.root,
        origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
        publicSubject: userA.subject,
        ztProfileId: ztIdA,
        legacyProfileId: legacy.profileId,
        fault: stage => { if (stage === faultPoint) throw Error('INJECTED_CRASH_' + stage); },
      }), new RegExp('INJECTED_CRASH_' + faultPoint));

      // At after-owner, userB must NEVER be allowed to steal userA's partially migrated profile
      if (faultPoint === 'after-owner') {
        assert.throws(() => migrateLegacyProfile({
          userData: f.root,
          origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
          publicSubject: userB.subject,
          ztProfileId: ztIdB,
          legacyProfileId: legacy.profileId,
        }), /LEGACY_PROFILE_ALREADY_CLAIMED/);
      }

      // UserA retrying completes cleanly
      const done = migrateLegacyProfile({
        userData: f.root,
        origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
        publicSubject: userA.subject,
        ztProfileId: ztIdA,
        legacyProfileId: legacy.profileId,
      });
      assert.equal(done.root, legacy.root);
      assert(fs.existsSync(path.join(legacy.root, MIGRATION_RECEIPT_FILE)));
      assert(fs.existsSync(path.join(f.root, 'identity-profiles', ztIdA, PROFILE_LINK_FILE)));

      // Second retry is idempotent
      const again = migrateLegacyProfile({
        userData: f.root,
        origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
        publicSubject: userA.subject,
        ztProfileId: ztIdA,
        legacyProfileId: legacy.profileId,
      });
      assert.equal(again.alreadyMigrated, true);

      // UserB is still blocked after completion
      assert.throws(() => migrateLegacyProfile({
        userData: f.root,
        origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
        publicSubject: userB.subject,
        ztProfileId: ztIdB,
        legacyProfileId: legacy.profileId,
      }), /LEGACY_PROFILE_ALREADY_CLAIMED/);
    } finally {
      f.close();
    }
  }
});

test('running backend blocks migration, tampered link fails closed, and dismiss keeps manual option', async () => {
  const f = makeFixture();
  const fetcher = makeMPFetcher();
  try {
    const legacy = seedLegacy47Profile(f.root, 'emp@company.com');
    const runtime = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: makeSafeStorage(),
      fetcher,
    });
    const active = await runtime.login({ account: '无涯', password: 'pass123' });

    // Live backend PID in legacy home must block migration
    fs.writeFileSync(path.join(legacy.home, 'desktop-backend.json'), JSON.stringify({ pid: process.pid }));
    assert.throws(() => runtime.migrateStandaloneLegacy(legacy.profileId), /LEGACY_PROFILE_BACKEND_RUNNING/);
    fs.unlinkSync(path.join(legacy.home, 'desktop-backend.json'));

    // Dismiss hides startup auto-prompt but keeps legacyProfiles discoverable for manual recovery
    runtime.dismissStandaloneLegacy();
    assert.equal(runtime.status().legacyMigrationPrompt, false);
    assert.equal(runtime.status().legacyProfiles.length, 1);

    // Tampered profile link fails closed
    fs.writeFileSync(path.join(active.canonicalRoot, PROFILE_LINK_FILE), JSON.stringify({ version: 1, targetProfileId: 'f'.repeat(64), issuer: MIDDLE_PLATFORM_IDENTITY_ORIGIN, subject: active.user.subject }));
    assert.throws(() => bindAccount(f.root, MIDDLE_PLATFORM_IDENTITY_ORIGIN, active.user), /IDENTITY_PROFILE_LINK_INVALID/);
    fs.unlinkSync(path.join(active.canonicalRoot, PROFILE_LINK_FILE));

    // Manual migration succeeds afterwards
    const migrated = runtime.migrateStandaloneLegacy(legacy.profileId);
    assert.equal(migrated.active.root, legacy.root);
  } finally {
    f.close();
  }
});

test('AccountModelsSession auto-recovers stale legacy 47 account-models-managed.json after migration and preserves strict fail-closed otherwise', async () => {
  const { AccountModelsSession } = require('../app/account-models.cjs');
  const f = makeFixture();
  const fetcher = makeMPFetcher();
  try {
    const legacy = seedLegacy47Profile(f.root, 'emp@company.com');
    const stale47Marker = {
      version: 1,
      subject: 'emp@company.com',
      origin: LEGACY_CANVAS_ORIGIN,
      deviceId: 'a'.repeat(64),
      revision: 9,
    };
    fs.writeFileSync(path.join(legacy.root, 'account-models-managed.json'), JSON.stringify(stale47Marker));

    const runtime = new IdentityRuntime({
      userData: f.root,
      managedOrigin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode: 'middle-platform',
      safeStorage: makeSafeStorage(),
      fetcher,
    });
    const active = await runtime.login({ account: '无涯', password: 'pass123', legacyProfileId: legacy.profileId });
    // Fresh migration archives stale 47 marker and removes it so bootstrap starts cleanly
    assert.equal(fs.existsSync(path.join(legacy.root, 'account-models-managed.legacy-47.json')), true);
    assert.equal(fs.existsSync(path.join(legacy.root, 'account-models-managed.json')), false);

    // Also simulate a user already migrated under v0.4.33 where stale 47 marker was left behind in active.root
    fs.writeFileSync(path.join(legacy.root, 'account-models-managed.json'), JSON.stringify(stale47Marker));
    const modelFetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      return Response.json({
        code: 200,
        data: {
          protocol: 2,
          mode: 'middle-platform-newapi',
          subject: 'zt-user:84',
          deviceId: body.deviceId,
          revision: 1,
          expiresAt: Date.now() + 300000,
          token: 'sk-fixture0123456789abcdef0123456789abcdef',
          routes: [{
            id: 'm1',
            provider: 'naumi-account-m1',
            api: 'openai-completions',
            baseURL: 'https://api.example.com/v1',
            wireModel: 'claude-fable',
            model: { id: 'm1', name: 'claude fable', contextWindow: 200000, maxTokens: 16384 },
          }],
        },
      });
    };
    const models = new AccountModelsSession({ identity: () => runtime, fetcher: modelFetcher });
    const granted = await models.bootstrap({ force: true });
    assert.equal(granted.subject, 'zt-user:84');
    assert.notEqual(granted.deviceId, 'a'.repeat(64));
    const updatedMarker = JSON.parse(fs.readFileSync(path.join(active.root, 'account-models-managed.json'), 'utf8'));
    assert.equal(updatedMarker.origin, MIDDLE_PLATFORM_IDENTITY_ORIGIN);
    assert.equal(updatedMarker.subject, 'zt-user:84');
    assert.equal(updatedMarker.revision, 1);

    // Non-legacy corrupted/foreign marker must still fail closed with ACCOUNT_MODEL_STATE_INVALID
    fs.writeFileSync(path.join(active.root, 'account-models-managed.json'), JSON.stringify({
      version: 1,
      subject: 'zt-user:999',
      origin: MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      deviceId: 'b'.repeat(64),
      revision: 1,
    }));
    await assert.rejects(models.bootstrap({ force: true }), /ACCOUNT_MODEL_STATE_INVALID/);
  } finally {
    f.close();
  }
});

test('retry repairs a partially copied session directory before linking the account',async()=>{
  const f=makeFixture();
  try {
    const legacy=seedLegacy47Profile(f.root,'fixture@example.test');
    const runtime=new IdentityRuntime({userData:f.root,managedOrigin:MIDDLE_PLATFORM_IDENTITY_ORIGIN,
      authMode:'middle-platform',safeStorage:makeSafeStorage(),fetcher:makeMPFetcher()});
    const initial=await runtime.login({account:'无涯',password:'pass123'});
    const rel=path.join('sessions','--new-ws--','new-session');
    const src=path.join(initial.root,'harness',rel),dst=path.join(legacy.home,rel);
    for(const dir of [src,dst]){
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,'header.json'),'{}');
    }
    fs.writeFileSync(path.join(src,'events.jsonl'),'{"event":1}\n');
    runtime.migrateStandaloneLegacy(legacy.profileId);
    assert.equal(fs.readFileSync(path.join(dst,'events.jsonl'),'utf8'),'{"event":1}\n');
    assert(fs.existsSync(path.join(legacy.root,MIGRATION_RECEIPT_FILE)));
  }finally{f.close();}
});

test('an incomplete existing event stream blocks migration without replacing either copy',()=>{
 const f=makeFixture();
 try {
  const homes=['source','target'].map(name=>path.join(f.root,name));
  const files=homes.map(home=>path.join(home,'sessions','ws','sid','events.jsonl'));
  for(const file of files)fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(files[0],'one\\ntwo\\n');fs.writeFileSync(files[1],'one\\n');
  assert.throws(()=>require('../app/legacy-profile-migration.cjs').mergeNewSessions(...homes),/FILE_CONFLICT/);
  assert.deepEqual(files.map(file=>fs.readFileSync(file,'utf8')),['one\\ntwo\\n','one\\n']);
 }finally{f.close();}
});

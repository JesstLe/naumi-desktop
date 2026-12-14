'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { MiddlePlatformSession } = require('../app/middle-platform.cjs');
const { parseDeepLink } = require('../app/deep-link.cjs');

const binding = { origin: 'https://fixture.example', patToken: 'naumi-pat-synthetic-test', deviceName: 'workstation', autoSync: false };
const ok = data => Response.json({ code: 200, data });
const model = { id: 'fixture', naumi_capability: 'CHAT', naumi_credit_cost: 2 };
const skill = { skillId: 1, skillCode: 'OPS', skillName: 'Operations', systemPrompt: 'v1' };

test('402 is a rejected credit request rather than a transient limit or unknown outcome', async () => {
  const { classifyModelFailure } = await import('../../plugins/naumi-enterprise/model-failure.js');
  const failure = classifyModelFailure({ status: 402, code: 'QUOTA_EXCEEDED' });
  assert.equal(failure.code, 'MODEL_INSUFFICIENT_CREDITS');
  assert.equal(failure.outcome, 'REJECTED');
  assert.match(failure.message, /未自动重发/);
});

test('a partial skill write rolls back, permits retry, and leaves unrelated files alone', async t => {
  const { session, routes, file } = fixture(t);
  await session.connect(binding);
  await session.syncSkills();
  const blocker = path.join(session.skillsRoot, 'other');
  fs.writeFileSync(blocker, 'local');
  routes['/desktop/skills'] = () => ok([{ ...skill, systemPrompt: 'updated' }, { ...skill, skillCode: 'other' }]);
  await assert.rejects(session.syncSkills());
  assert.match(fs.readFileSync(file, 'utf8'), /v1/);
  assert.equal(fs.readFileSync(blocker, 'utf8'), 'local');
  fs.unlinkSync(blocker);
  await session.syncSkills();
  assert.match(fs.readFileSync(file, 'utf8'), /updated/);
});
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-contract-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const routes = {
    '/v1/models': () => Response.json({ object: 'list', data: [model] }),
    '/tools/manifest': () => ok({ tools: [] }),
    '/desktop/skills': () => ok([skill]),
  };
  const session = new MiddlePlatformSession({
    home,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: s => Buffer.from(s).reverse(),
      decryptString: b => Buffer.from(b).reverse().toString(),
    },
    fetcher: async (url, init) => routes[new URL(url).pathname.slice('/api/open'.length)](init),
  });
  return { session, routes, file: path.join(session.skillsRoot, 'ops', 'SKILL.md') };
}

test('invalid discovery never replaces a working account; model refresh preserves published costs only', async t => {
  const { session, routes } = fixture(t);
  await session.connect(binding);
  routes['/v1/models'] = () => ok({});
  await assert.rejects(session.connect({ ...binding, deviceName: 'bad' }), /RESPONSE_INVALID/);
  assert.equal(session.state().deviceName, binding.deviceName);
  routes['/v1/models'] = () => Response.json({ object: 'list', data: [{ ...model, apiKey: 'private' }] });
  assert.deepEqual(await session.perform({ action: 'models' }), [model]);
  routes['/tools/manifest'] = () => ok({ tools: null });
  await assert.rejects(session.connect(binding), /RESPONSE_INVALID/);
});

test('transport and Ajax errors preserve status without leaking server text or retrying writes', async t => {
  const { session, routes } = fixture(t);
  await session.connect(binding);
  for (const [status, code, message] of [[200, 403, 'FORBIDDEN'], [200, 402, 'INSUFFICIENT_CREDITS'], [503, 0, 'HTTP_503'], [401, 0, 'PAT_UNAUTHORIZED']]) {
    let calls = 0;
    routes['/tools/invoke'] = () => {
      calls++;
      return code ? Response.json({ code, msg: 'secret' }) : new Response('secret', { status });
    };
    await assert.rejects(session.invokeTool({ toolName: 'fixture' }), e =>
      e.message === 'MIDDLE_PLATFORM_' + message && e.status === (code || status));
    assert.equal(calls, 1);
    assert.equal(session.state().connected, status !== 401);
  }
});

test('confirmed archive and heartbeat use bound device; unknown receipt is never replayed', async t => {
  const { session, routes } = fixture(t);
  await session.connect(binding);
  let calls = 0;
  routes['/desktop/sessions/sync'] = ({ body }) => {
    calls++;
    const payload = JSON.parse(body);
    assert.equal(payload.deviceName, binding.deviceName);
    assert.equal(payload.summary, 'approved');
    assert.ok(!('other' in payload));
    return ok({ synced: true, externalSessionId: 'wrong' });
  };
  routes['/desktop/heartbeat'] = ({ body }) => {
    assert.equal(JSON.parse(body).deviceName, binding.deviceName);
    return ok({});
  };
  await session.perform({ action: 'heartbeat' });
  const payload = { externalSessionId: 's1', summary: 'approved', other: 'private' };
  await assert.rejects(session.archiveSession(payload), /CONFIRM_REQUIRED/);
  await assert.rejects(session.archiveSession({ ...payload, confirmArchive: true }), /ARCHIVE_UNCONFIRMED/);
  assert.equal(calls, 1);
});

test('refresh updates managed skills, rejects collisions and removes revoked skills only', async t => {
  const { session, routes, file } = fixture(t);
  await session.connect(binding);
  await session.syncSkills();
  const local = path.join(path.dirname(file), 'personal.txt');
  fs.writeFileSync(local, 'mine');
  routes['/desktop/skills'] = () => ok([skill, { ...skill, skillCode: 'ops' }]);
  await assert.rejects(session.syncSkills(), /SKILL_CONFLICT/);
  assert.match(fs.readFileSync(file, 'utf8'), /v1/);
  routes['/desktop/skills'] = () => ok([{ ...skill, systemPrompt: 'v2' }]);
  await session.syncSkills();
  assert.match(fs.readFileSync(file, 'utf8'), /v2/);
  routes['/desktop/skills'] = () => ok([]);
  await session.syncSkills();
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(local, 'utf8'), 'mine');
});

test('old skill responses cannot repopulate a new binding or a disconnected profile', async t => {
  const { session, routes, file } = fixture(t);
  await session.connect(binding);
  for (const change of [() => session.connect({ ...binding, patToken: binding.patToken + '2' }), () => session.disconnect()]) {
    routes['/desktop/skills'] = () => ok([skill]);
    await session.syncSkills();
    const pending = Promise.withResolvers();
    routes['/desktop/skills'] = () => pending.promise;
    const old = session.syncSkills();
    await change();
    pending.resolve(ok([skill]));
    await assert.rejects(old, /BINDING_CHANGED/);
    assert.equal(fs.existsSync(file), false);
    assert.equal(session.state().skillCount, 0);
  }
});

test('OPEN_WORKSPACE requires confirmation, keeps JWT private, and reads only current employee fields', async t => {
  const { session, routes } = fixture(t);
  const ticket = 'SSO_' + 'a'.repeat(32);
  const link = parseDeepLink(`naumi-agent://run?ticket=${ticket}&action=OPEN_WORKSPACE`);
  assert.equal(link.action, 'open_workspace');
  const user = { userId: 7, nickName: 'fixture', deptName: 'ops', roleKeys: ['ops'], creditBalance: 0, monthlyQuota: 12 };
  const token = 'test-only-jwt';
  routes['/sso/exchange'] = ({ headers, body }) => {
    assert.equal(headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(body), { ticket });
    return ok({ user: { ...user, permissions: ['hidden'] }, token });
  };
  routes['/desktop/skills'] = () => ok([]);
  routes['/desktop/heartbeat'] = () => ok({});
  const preview = await session.previewLogin(binding.origin, link.ticket);
  assert.equal(session.state().connected, false);
  assert.equal(JSON.stringify(preview).includes(token), false);
  assert.deepEqual(preview.user, user);
  await assert.rejects(session.confirmLogin('wrong'), /TICKET_INVALID/);
  const state = await session.confirmLogin(preview.id);
  assert.equal(state.authType, 'sso');
  assert.equal(state.patMasked, null);
  assert.equal(fs.readFileSync(session.configPath, 'utf8').includes(token), false);
  await assert.rejects(session.confirmLogin(preview.id), /TICKET_INVALID/);
  await assert.rejects(session.previewLogin(binding.origin, ticket), /ALREADY_BOUND/);
  await assert.rejects(session.perform({ action: 'profile' }), /ACTION_UNSUPPORTED/);
  const restored = new MiddlePlatformSession({ home: session.home, safeStorage: session.safeStorage, fetcher: async (url, init) => {
    assert.equal(url, binding.origin + '/api/auth/me');
    assert.equal(init.headers.Authorization, `Bearer ${token}`);
    return ok({ user: { ...user, dingUserId: 'excluded' } });
  } });
  assert.deepEqual(await restored.profile(), user);
  assert.equal(restored.state().patMasked, null);
});

test('disconnect wins over pending verification; invalid credentials never invalidate a different binding', async t => {
  const { session, routes } = fixture(t);
  await session.connect(binding);
  routes['/v1/models'] = () => Response.json({ code: 401 });
  await assert.rejects(session.connect({ ...binding, patToken: binding.patToken + 'x' }), /UNAUTHORIZED/);
  assert.equal(session.state().connected, true);
  const pending = Promise.withResolvers();
  routes['/v1/models'] = () => pending.promise;
  const connecting = session.connect(binding);
  session.disconnect();
  pending.resolve(Response.json({ data: [model] }));
  await assert.rejects(connecting, /BINDING_CHANGED/);
  assert.equal(session.state().connected, false);
});

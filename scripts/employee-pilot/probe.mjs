import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { MiddlePlatformSession } from './middle-platform.cjs';

const origin = 'http://127.0.0.1:8080';
const root = 810;
const child = 811;
const employee = { userid: '810001', name: 'Pilot', leader: true };
const departments = new Map([[root, [employee]], [child, []]]);
const requests = [];
let overlap;
const mock = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const { pathname } = new URL(req.url, origin);
  const body = JSON.parse(raw || '{}');
  const id = body.dept_id;
  let reply;
  if (pathname === '/v1.0/oauth2/accessToken') {
    reply = { accessToken: randomUUID(), expireIn: 7200 };
  } else if (pathname === '/topapi/v2/department/listsub') {
    requests.push(['tree', id]);
    if (overlap) {
      const concurrent = overlap;
      overlap = null;
      // Hold the first sync inside its department lookup instead of racing two POSTs.
      await concurrent();
    }
    reply = { errcode: 0, result: id === root ? [{ dept_id: child, name: 'Child' }] : [] };
  } else if (pathname === '/topapi/v2/user/list') {
    requests.push(['users', id]);
    reply = { errcode: 0, result: { list: departments.get(id), has_more: false } };
  } else if (pathname === '/v1.0/hrm/rosters/lists/query') {
    reply = { result: body.userIdList.map(userId => ({
      userId, fieldDataList: [{ fieldName: '花名', fieldCode: 'alias', fieldValueList: [{ value: 'PilotAlias' }] }],
    })) };
  } else {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
});

async function call(path, token, body, method = body ? 'POST' : 'GET', expected = 200) {
  const response = await fetch(origin + '/api/' + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify(body),
  });
  const json = await response.json();
  assert.equal(response.ok ? json.code : response.status, expected, path);
  return json.data;
}

function desktop() {
  // Keep fixture tokens in memory, not in the desktop config or logs.
  const vault = new Map();
  return new MiddlePlatformSession({
    home: mkdtempSync('/tmp/pilot-'), deviceName: 'isolated-pilot',
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString(value) {
        const key = randomUUID();
        vault.set(key, value);
        return Buffer.from(key);
      },
      decryptString: key => vault.get(key.toString()),
    },
  });
}

async function run() {
  const password = readFileSync(0, 'utf8');
  assert.match(password, /^[a-f0-9]{48}$/);
  const { token: admin } = await call('auth/login', null, { username: 'admin', password });
  const status = () => call('system/dingtalk/sync-status', admin);
  assert.equal((await status()).autoSyncEnabled, false);
  const syncBody = { rootDingDeptId: root, rootDeptName: 'Root', enableOffboardingSync: false };
  await call('system/dingtalk/sync-org', admin, syncBody, 'POST', 400);
  const login = { username: 'fixture_pilot', password: randomUUID() };
  const preset = {
    ...login, dingUserId: employee.userid, nickName: 'Preset', deptId: 100,
    roleId: 4, monthlyQuota: 17, aiBriefDingPush: false,
  };
  await call('system/users', admin, preset);
  await call('system/users', admin, preset, 'POST', 400);
  const { user, token } = await call('auth/login', null, login);
  assert.equal(user.dingUserId, employee.userid);
  const account = { username: 'fixture_zero', password: randomUUID() };
  await call('system/users', admin, { ...account, roleId: 4, nickName: 'Zero', monthlyQuota: 0 });
  const zero = (await call('auth/login', null, account)).user;
  assert.equal(zero.monthlyQuota, 500);
  assert.equal(zero.creditBalance, 500);
  console.log('Zero quota request: balance=%d monthly=%d', zero.creditBalance, zero.monthlyQuota);
  const pat = (await call('open/tokens', token, { tokenName: 'Pilot', expireDays: 1 })).plainToken;
  const client = desktop();
  const connect = () => client.connect({ origin, patToken: pat, autoSync: false });
  const state = await connect();
  assert.ok(state.connected && state.modelCount && state.toolCount);
  const checkProfile = async (nickName, deptName) => {
    const profile = await client.profile();
    assert.equal(profile.userId, user.userId);
    assert.equal(profile.nickName, nickName);
    if (deptName) assert.equal(profile.deptName, deptName);
    assert.deepEqual(profile.roleKeys, ['operator']);
    assert.equal(profile.creditBalance, 17);
    assert.equal(profile.monthlyQuota, 17);
  };
  await checkProfile('Preset');
  console.log('PAT: operator 17/17, models=%d tools=%d, duplicate create rejected', state.modelCount, state.toolCount);

  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const endpointUrl = 'http://127.0.0.1:' + mock.address().port;
  await call('system/integrations/DINGTALK', admin, {
    runMode: 'PROD', appId: randomUUID(), appSecret: randomUUID(), endpointUrl,
    extra: { oapiBaseUrl: endpointUrl, hrmFlowerFieldCode: 'alias' },
  }, 'PUT');
  async function sync(count, created) {
    requests.length = 0;
    const result = await call('system/dingtalk/sync-org', admin, syncBody);
    assert.deepEqual(requests, [['tree', root], ['tree', child], ['users', root], ['users', child]]);
    assert.equal(result.rootDingDeptId, root);
    assert.equal(result.syncedUsers, count);
    assert.equal(result.newlyCreatedUsers, created);
    assert.equal(result.disabledOffboardedUsers, 0);
    assert.equal(result.syncedFlowerNames, count);
  }
  let collision;
  overlap = async () => {
    try {
      await call('system/dingtalk/sync-org', admin, syncBody, 'POST', 409);
      collision = 'rejected';
    } catch {
      collision = 'unexpected';
    }
  };
  await sync(1, 0);
  assert.equal(collision, 'rejected');
  console.log('Same-instance overlap: 409');
  await checkProfile('Pilot', 'Root');
  departments.set(root, []);
  departments.set(child, [employee]);
  await sync(1, 0);
  await sync(1, 0);
  await checkProfile('Pilot', 'Child');
  async function verifyLogin() {
    const fresh = await call('auth/login', null, login);
    assert.equal(fresh.user.userId, user.userId);
    await call('auth/logout', fresh.token, {});
    await call('auth/me', fresh.token, undefined, 'GET', 401);
  }
  await verifyLogin();
  console.log('Scoped sync, move and retry: preserved login, role, ID and credits');

  const sso = desktop();
  const { ticket } = await call('open/sso/ticket', token, { action: 'OPEN_WORKSPACE' });
  const preview = await sso.previewLogin(origin, ticket);
  assert.equal(preview.user.userId, user.userId);
  await sso.confirmLogin(preview.id);
  assert.equal((await sso.profile()).userId, user.userId);
  const [issued] = await call('open/tokens', token);
  await call('auth/logout', token, {});
  await call('auth/me', token, undefined, 'GET', 401);
  await checkProfile('Pilot', 'Child');
  assert.equal((await sso.profile()).userId, user.userId);
  console.log('Web logout: web JWT denied, PAT and separate desktop SSO still active');
  const disable = () => call('system/users/' + user.userId + '/status', admin, { status: '1' }, 'PUT');
  await disable();
  await call('auth/login', null, login, 'POST', 403);
  await assert.rejects(client.profile(), { status: 401 });
  assert.equal(client.state().connected, false);
  await assert.rejects(connect(), { status: 401 });
  console.log('Disabled: new login denied, PAT denied and unbound');
  assert.equal((await sso.profile()).userId, user.userId);
  console.log('BLOCKER: existing SSO session still reads employee profile');
  await call('auth/logout', sso.readConfig().pat, {});
  await assert.rejects(sso.profile(), { status: 401 });
  assert.equal(sso.state().connected, false);
  console.log('Separate SSO logout: JWT denied and unbound');
  await sync(1, 0);
  await verifyLogin();
  await connect();
  await checkProfile('Pilot', 'Child');
  console.log('BLOCKER: sync reactivated disabled user and previously issued PAT');
  await disable();
  await call('open/tokens/' + issued.tokenId, admin, undefined, 'DELETE');
  await assert.rejects(client.profile(), { status: 401 });
  await sync(1, 0);
  await assert.rejects(connect(), { status: 401 });
  console.log('Explicitly revoked PAT stays denied after sync');
  departments.set(child, Array.from({ length: 10 }, (_, i) => ({
    userid: String(820000 + i), name: 'Extra' + i, leader: i === 0,
  })));
  await sync(10, 10);
  await sync(10, 0);
  await verifyLogin();
  await disable();
  await call('auth/login', null, login, 'POST', 403);
  assert.equal((await status()).autoSyncEnabled, false);
  console.log('BLOCKER: 10 unlisted employees auto-created; offboarding=false kept absent pilot active');
}

try {
  await run();
} catch (error) {
  const frame = error.stack?.split('\n').filter(line => line.includes('file:///probe.mjs:'));
  console.log('Failed:', error.name, error.status ?? '', frame?.join(' '));
  if (Number.isInteger(error.actual)) console.log('Numeric result:', error.actual, 'expected:', error.expected);
  process.exitCode = 1;
} finally {
  mock.close();
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { createRequire } from 'node:module';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools';
import { BusinessRuntime, projectBusinessWorkspace } from '../plugins/naumi-enterprise/business-runtime.js';
import { createBusinessTools } from '../plugins/naumi-enterprise/business.js';

const require = createRequire(import.meta.url);
const c = require('../plugins/naumi-enterprise/business-contract.cjs');
const { BusinessSession } = require('../desktop/app/business-session.cjs');

const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const makeIds = () => Object.fromEntries(
  ['actor', 'tenant', 'project', 'request', 'product', 'task', 'task2', 'deliverable', 'submission', 'comment', 'asset', 'asset2', 'template', 'designer1', 'designer2', 'reviewer', 'collab', 'notif', 'other']
    .map(k => [k, randomUUID()]),
);

const mockSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: s => Buffer.from(s).map(x => x ^ 0x59),
  decryptString: b => Buffer.from(b).map(x => x ^ 0x59).toString(),
};

function makeWorkspace(ids, { roles = ['designer'], centralManaged = false, centralTitle = '', operationsRequestsReadOnly } = {}) {
  return {
    actor: {
      id: ids.actor,
      tenantId: ids.tenant,
      name: 'Fixture Actor',
      roles,
      teamId: 'packaging',
      centralManaged,
      centralTitle,
      managedTeamIds: ['packaging'],
      cookie: 'SECRET_COOKIE_MUST_STRIP',
      token: 'SECRET_TOKEN_MUST_STRIP',
      email: 'secret@example.test',
      phone: '13800138000',
    },
    ...(operationsRequestsReadOnly !== undefined ? { operationsRequestsReadOnly } : {}),
    revision: 'rev-1',
    today: '2026-12-26',
    projects: [{ id: ids.project, name: 'P1', status: 'active', ownerId: ids.actor, teamIds: ['packaging'], revision: 1 }],
    products: [{ id: ids.product, name: 'Prod1', sku: 'SKU-1', brand: 'Naumi', status: 'active', lifecycleState: 'preparing', revision: 1 }],
    requests: [{
      id: ids.request, projectId: ids.project, productId: ids.product, title: 'Req1', brief: 'Brief',
      deadline: '2026-12-30', status: 'in_progress', reviewStatus: 'approved', ownerId: ids.actor,
      preferredDesignerId: ids.designer1, targetTeamId: 'packaging', revision: 1,
    }],
    tasks: [{
      id: ids.task, requestId: ids.request, title: 'Task1', assigneeId: ids.actor, status: 'in_progress',
      dueDate: '2026-12-30', estimatedHours: 4, grade: 1, skill: '包装设计', targetTeamId: 'packaging',
      productionProgress: 50, archiveAssetId: ids.asset, archiveAssetIds: [ids.asset], revision: 1,
    }],
    deliverables: [{ id: ids.deliverable, taskId: ids.task, name: 'Main Visual', status: 'in_progress', weight: 1 }],
    submissions: [{ id: ids.submission, taskId: ids.task, deliverableId: ids.deliverable, version: 1, assetId: ids.asset, createdBy: ids.actor, createdAt: '2026-12-26T00:00:00Z' }],
    assets: [{ id: ids.asset, taskId: ids.task, name: 'preview.png', mimeType: 'image/png', size: 123, url: `/api/assets/${ids.asset}`, purpose: 'reference', createdBy: ids.actor }],
    members: [{
      id: ids.actor, name: 'Fixture Actor', roles, teamId: 'packaging', active: true, grade: 2,
      skills: ['包装设计'], dailyCapacity: 8, email: 'private@example.test', phone: '13900000000',
      password_hash: 'HASHED_PW', realName: 'Secret Real Name', dingUserId: 'ding-secret',
    }],
    teams: [{ id: 'packaging', name: '包装组', kind: 'design', status: 'active', memberCount: 3, employeeCount: 3, revision: 1 }],
    comments: [{ id: ids.comment, taskId: ids.task, submissionId: ids.submission, authorId: ids.actor, body: 'Looks good', kind: 'comment', resolved: false }],
    decisions: [],
    collaborations: [{
      id: ids.collab, parentTaskId: ids.task, parentTitle: 'Task1', createdBy: ids.actor, brief: 'Need 3D render',
      requestType: 'rendering', deliveryPlan: [], required: false, state: 'open', childStatus: 'unassigned',
      deadline: '2026-12-29', estimatedHours: 2, targetTeamId: 'rendering', revision: 1,
    }],
    requestReviews: [{ id: randomUUID(), requestId: ids.request, reviewerId: ids.reviewer, outcome: 'approved', reason: 'ok', requestRevision: 1 }],
    requestChanges: [{ id: randomUUID(), requestId: ids.request, actorId: ids.actor, reason: 'scope update' }],
    notifications: [{ id: ids.notif, title: '新任务', body: '已分配', href: `/details/${ids.task}`, read: false, createdAt: '2026-12-26T00:00:00Z' }],
    assetTemplates: [{
      id: ids.template, taskId: ids.task, requestId: ids.request, title: '模板A', specialty: 'packaging',
      designerId: ids.actor, designerName: 'Fixture Actor', coverAssetId: ids.asset, archiveAssetIds: [ids.asset],
      downloadCount: 3, revision: 1,
    }],
    satisfactions: [{ id: randomUUID(), taskId: ids.task, requestId: ids.request, designerId: ids.actor, raterId: ids.other, rating: 5, comment: 'great' }],
    schedules: [{ id: randomUUID(), taskId: ids.task, memberId: ids.actor, title: 'Task1', startDate: '2026-12-26', endDate: '2026-12-27', hours: 4, kind: 'task', revision: 1 }],
    designDirectory: [{
      id: ids.designer1, name: 'Designer One', teamId: 'packaging', roles: ['designer'],
      grade: 2, skills: ['包装设计'], dailyCapacity: 8, active: true, availableForDispatch: true,
      email: 'dir-private@example.test', phone: '13700000000', realName: 'Real Secret', dingUserId: 'ding-1',
    }],
  };
}

async function startServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

test('v2 contract exports upload constants, all 19 collections, all v2 commands, and preserves redline exclusions', () => {
  assert.equal(c.MAX_FILE, 20 * 1024 * 1024);
  assert.equal(c.MAX_DIRECT_UPLOAD, 128 * 1024 * 1024);
  assert.equal(c.MAX_MULTIPART_UPLOAD, 1024 * 1024 * 1024);
  assert.equal(c.MAX_BODY, 29 * 1024 * 1024);

  for (const col of [
    'projects', 'products', 'requests', 'tasks', 'deliverables', 'submissions', 'assets',
    'members', 'teams', 'comments', 'decisions',
    'collaborations', 'requestReviews', 'requestChanges', 'notifications', 'templates',
    'satisfactions', 'schedules', 'designDirectory',
  ]) {
    assert(c.collections.includes(col), `missing collection ${col}`);
  }

  const expectedCommands = [
    'product.save', 'product.transition', 'product.archive',
    'project.save', 'project.transition',
    'request.save', 'request.publish', 'request.withdraw', 'request.change', 'request.cancel', 'request.delete', 'request.designEdit',
    'task.recommend', 'task.assign', 'task.assignBatch', 'task.selfClaim', 'task.claim', 'task.decline',
    'task.start', 'task.progress', 'task.finish', 'task.archive', 'task.pause', 'task.resume',
    'task.plan', 'task.designEdit', 'task.adjustDeadline', 'task.split', 'task.cancel', 'task.rejectRequest', 'task.remindAcceptance',
    'collaboration.create', 'collaboration.decide', 'collaboration.waive',
    'deliverable.submit', 'review.comment', 'review.resolve',
    'template.create', 'template.archive',
    'notification.read', 'notification.readAll',
  ];
  for (const name of expectedCommands) {
    assert(Object.hasOwn(c.commands, name), `missing command ${name}`);
  }

  // Redline exclusions must remain strictly UNSUPPORTED.
  for (const forbidden of [
    'review.decide', 'member.update', 'member.account', 'employee.create', 'employee.save',
    'team.save', 'team.archive', 'assessment.finalize', 'task.accept', 'review.accept',
    'review.acceptTask', 'review.return', 'sql',
  ]) {
    assert.throws(() => c.command(forbidden, {}), /BUSINESS_COMMAND_UNSUPPORTED/, forbidden);
  }
});

test('v2 command validation handles multi-assignee task.assign, task.archive arrays, revisionless commands, and strict bounds', () => {
  const ids = makeIds();
  // product.transition & product.archive (boolean false must be accepted!)
  assert.equal(c.command('product.transition', { id: ids.product, revision: 1, state: 'on_sale', reason: 'launch' }).name, 'product.transition');
  assert.equal(c.command('product.archive', { id: ids.product, revision: 1, archived: false }).name, 'product.archive');
  assert.throws(() => c.command('product.archive', { id: ids.product, revision: 1, archived: 'yes' }), /INPUT_INVALID/);

  // request.save with preferredDesignerId (UUID or null)
  assert.equal(c.command('request.save', { title: 't', brief: 'b', deadline: '2026-12-30', deliverables: ['主图'], preferredDesignerId: ids.designer1 }).name, 'request.save');
  assert.equal(c.command('request.save', { title: 't', brief: 'b', deadline: '2026-12-30', deliverables: ['主图'], preferredDesignerId: null }).name, 'request.save');
  assert.throws(() => c.command('request.save', { title: 't', brief: 'b', deadline: '2026-12-30', deliverables: ['主图'], preferredDesignerId: 'bad-id' }), /OBJECT_ID_INVALID/);

  // request.withdraw / change / cancel / delete / designEdit
  assert.equal(c.command('request.withdraw', { id: ids.request, revision: 1 }).name, 'request.withdraw');
  assert.equal(c.command('request.change', { id: ids.request, revision: 1, reason: 'add detail', addDeliverables: ['详情页'] }).name, 'request.change');
  assert.equal(c.command('request.cancel', { id: ids.request, revision: 1, reason: 'cancelled' }).name, 'request.cancel');
  assert.equal(c.command('request.delete', { id: ids.request, revision: 1 }).name, 'request.delete');
  assert.equal(c.command('request.designEdit', { id: ids.request, revision: 1, taskRevision: 2, title: 'T', brief: 'B', deadline: '2026-12-30', estimatedHours: 4, reason: 'plan' }).name, 'request.designEdit');

  // task.assign single, multi-assignee (1..5), legacy hours, and error boundaries
  assert.equal(c.command('task.assign', { id: ids.task, revision: 1, assigneeId: ids.designer1, startDate: '2026-12-26', endDate: '2026-12-28', estimatedHours: 4 }).name, 'task.assign');
  assert.equal(c.command('task.assign', { id: ids.task, revision: 1, assigneeId: ids.designer1, startDate: '2026-12-26', endDate: '2026-12-28', hours: 4 }).name, 'task.assign');
  assert.equal(c.command('task.assign', { id: ids.task, revision: 1, assigneeIds: [ids.designer1, ids.designer2], startDate: '2026-12-26', endDate: '2026-12-28', estimatedHours: 4 }).name, 'task.assign');
  assert.throws(() => c.command('task.assign', { id: ids.task, revision: 1, startDate: '2026-12-26', endDate: '2026-12-28', estimatedHours: 4 }), /FIELD_REQUIRED/);
  assert.throws(() => c.command('task.assign', { id: ids.task, revision: 1, assigneeIds: [], startDate: '2026-12-26', endDate: '2026-12-28', estimatedHours: 4 }), /INPUT_INVALID/);
  assert.throws(() => c.command('task.assign', { id: ids.task, revision: 1, assigneeIds: Array.from({ length: 6 }, () => randomUUID()), startDate: '2026-12-26', endDate: '2026-12-28', estimatedHours: 4 }), /INPUT_INVALID/);

  // task.assignBatch
  assert.equal(c.command('task.assignBatch', {
    assignments: [
      { id: ids.task, revision: 1, assigneeId: ids.designer1, startDate: '2026-12-26', endDate: '2026-12-27', estimatedHours: 3 },
      { id: ids.task2, revision: 1, assigneeId: ids.designer1, startDate: '2026-12-27', endDate: '2026-12-28', estimatedHours: 3 },
    ],
  }).name, 'task.assignBatch');
  assert.throws(() => c.command('task.assignBatch', {
    assignments: [
      { id: ids.task, revision: 1, assigneeId: ids.designer1, startDate: '2026-12-26', endDate: '2026-12-27', estimatedHours: 3 },
      { id: ids.task, revision: 1, assigneeId: ids.designer1, startDate: '2026-12-26', endDate: '2026-12-27', estimatedHours: 3 },
    ],
  }), /INPUT_INVALID/);

  // task.claim with startNow, task.progress (0 valid, 100 invalid), task.finish, task.archive (assetIds & assetId)
  assert.equal(c.command('task.claim', { id: ids.task, revision: 1, startNow: true }).name, 'task.claim');
  assert.equal(c.command('task.selfClaim', { id: ids.task, revision: 1 }).name, 'task.selfClaim');
  assert.equal(c.command('task.decline', { id: ids.task, revision: 1, reason: 'busy' }).name, 'task.decline');
  assert.equal(c.command('task.progress', { id: ids.task, revision: 1, progress: 0 }).name, 'task.progress');
  assert.equal(c.command('task.progress', { id: ids.task, revision: 1, progress: 99 }).name, 'task.progress');
  assert.throws(() => c.command('task.progress', { id: ids.task, revision: 1, progress: 100 }), /INPUT_INVALID/);
  assert.equal(c.command('task.finish', { id: ids.task, revision: 1 }).name, 'task.finish');
  assert.equal(c.command('task.archive', { id: ids.task, revision: 1, assetId: ids.asset }).name, 'task.archive');
  assert.equal(c.command('task.archive', { id: ids.task, revision: 1, assetIds: [ids.asset, ids.asset2] }).name, 'task.archive');
  assert.equal(c.command('task.archive', { id: ids.task, revision: 1, assetIds: [] }).name, 'task.archive');
  assert.throws(() => c.command('task.archive', { id: ids.task, revision: 1 }), /FIELD_REQUIRED/);

  // Revisionless commands work without revision
  assert.equal(c.command('task.recommend', { id: ids.task }).name, 'task.recommend');
  assert.equal(c.command('task.remindAcceptance', { id: ids.task, note: 'please review' }).name, 'task.remindAcceptance');
  assert.equal(c.command('review.comment', { submissionId: ids.submission, body: 'nice', kind: 'comment' }).name, 'review.comment');
  assert.equal(c.command('review.resolve', { id: ids.comment, resolved: false }).name, 'review.resolve');
  assert.equal(c.command('notification.read', { id: ids.notif }).name, 'notification.read');
  assert.equal(c.command('notification.readAll', {}).name, 'notification.readAll');

  // Planning, collaboration, templates
  assert.equal(c.command('task.plan', { id: ids.task, revision: 1, title: 'T', brief: 'B', deadline: '2026-12-30', estimatedHours: 4, reason: 'replan' }).name, 'task.plan');
  assert.equal(c.command('task.designEdit', { id: ids.task, revision: 1, title: 'T', brief: '', deadline: '2026-12-30', renameDeliverables: [{ id: ids.deliverable, name: 'V2' }] }).name, 'task.designEdit');
  assert.equal(c.command('task.adjustDeadline', { id: ids.task, revision: 1, deadline: '2026-12-31' }).name, 'task.adjustDeadline');
  assert.equal(c.command('task.split', {
    id: ids.task, revision: 1, reason: 'split',
    parts: [
      { title: 'A', brief: 'a', estimatedHours: 2, deadline: '2026-12-29', deliverableIds: [ids.deliverable] },
      { title: 'B', brief: 'b', estimatedHours: 2, deadline: '2026-12-29', deliverableIds: [ids.other] },
    ],
  }).name, 'task.split');
  assert.equal(c.command('task.cancel', { id: ids.task, revision: 1, reason: 'stop' }).name, 'task.cancel');
  assert.equal(c.command('task.rejectRequest', { id: ids.task, revision: 1, reason: 'missing brief' }).name, 'task.rejectRequest');
  assert.equal(c.command('collaboration.create', { parentTaskId: ids.task, revision: 1, brief: 'render', deadline: '2026-12-29', targetTeamId: 'rendering', requestType: 'rendering', deliveryPlan: [{ kind: 'render', quantity: 1 }], estimatedHours: 2 }).name, 'collaboration.create');
  assert.equal(c.command('collaboration.decide', { id: ids.collab, revision: 1, outcome: 'accepted', reason: 'good', submissions: [ids.submission] }).name, 'collaboration.decide');
  assert.equal(c.command('collaboration.waive', { id: ids.collab, revision: 1, reason: 'not needed', releaseDependency: true }).name, 'collaboration.waive');
  assert.throws(() => c.command('collaboration.waive', { id: ids.collab, revision: 1, reason: 'not needed', releaseDependency: false }), /INPUT_INVALID/);
  assert.equal(c.command('template.create', { taskId: ids.task, title: 'Tpl', previewAssetIds: [ids.asset] }).name, 'template.create');
  assert.equal(c.command('template.archive', { id: ids.template, revision: 1 }).name, 'template.archive');
});

test('v2 RBAC aligns design_admin production, director exclusion, local/central governance, and operationsScope.readOnly', () => {
  const designAdmin = { roles: ['design_admin'], centralManaged: false };
  const directorOnly = { roles: ['director'], centralManaged: false };
  const directorAndAdmin = { roles: ['director', 'design_admin'], centralManaged: false };
  const centralDesignDirector = { roles: ['design_admin'], centralManaged: true, centralTitle: 'design_director' };
  const directorAndDesigner = { roles: ['director', 'designer'], centralManaged: false };
  const readOnlyOps = { roles: ['operations_lead'], centralManaged: false, operationsScope: { readOnly: true } };
  const localOwner = { roles: ['owner'], centralManaged: false };

  const productionCmds = ['task.selfClaim', 'task.claim', 'task.decline', 'task.start', 'task.progress', 'task.finish', 'task.archive', 'deliverable.submit'];
  const supervisionCmds = ['task.assign', 'task.assignBatch', 'task.plan', 'task.split', 'task.cancel', 'task.rejectRequest', 'task.pause', 'task.resume', 'task.recommend', 'task.designEdit', 'task.adjustDeadline', 'request.designEdit', 'collaboration.create', 'collaboration.decide', 'collaboration.waive'];

  for (const cmd of productionCmds) {
    assert.equal(c.mayCommand(designAdmin, cmd), true, `design_admin should allow ${cmd}`);
    assert.equal(c.mayCommand(directorOnly, cmd), false, `director should block ${cmd}`);
    assert.equal(c.mayCommand(directorAndAdmin, cmd), false, `director+design_admin without designer should block ${cmd}`);
    assert.equal(c.mayCommand(centralDesignDirector, cmd), false, `central design_director without designer should block ${cmd}`);
    assert.equal(c.mayCommand(directorAndDesigner, cmd), true, `director+designer should allow ${cmd}`);
  }
  for (const cmd of supervisionCmds) {
    assert.equal(c.mayCommand(designAdmin, cmd), true, `design_admin should allow ${cmd}`);
    assert.equal(c.mayCommand(directorOnly, cmd), true, `director should allow ${cmd}`);
  }

  // operationsScope.readOnly blocks request/task/deliverable/collaboration/review writes
  for (const cmd of ['request.save', 'request.publish', 'request.change', 'task.claim', 'deliverable.submit', 'collaboration.create', 'review.comment']) {
    assert.equal(c.mayCommand(readOnlyOps, cmd), false, `readOnly ops must block ${cmd}`);
  }
  assert.equal(c.mayCommand(readOnlyOps, 'product.save'), true);
  assert.equal(c.mayCommand(readOnlyOps, 'notification.read'), true);

  // Governance in standalone vs central
  assert.equal(c.mayCommand(localOwner, 'project.save'), true);
  assert.equal(c.mayCommand({ roles: ['owner'], centralManaged: true, centralTitle: 'owner' }, 'project.save'), false);
  assert.equal(c.mayCommand({ roles: ['admin'], centralManaged: true, centralTitle: 'system_admin' }, 'project.transition'), true);
});

test('BusinessSession ETag 304 caching reuses snapshot, invalidates on command, cookie change, and invalidateCache()', async t => {
  const ids = makeIds();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-biz-etag-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  let cookieVal = 'A'.repeat(32);
  let wsVersion = 1;
  let etag = '"ws-rev-1"';
  const hits = [];

  const { origin } = await startServer(t, async (req, res) => {
    if (req.url === '/api/workspace' && req.method === 'GET') {
      hits.push({ inm: req.headers['if-none-match'] || null, cookie: req.headers.cookie });
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, no-cache' });
        res.end();
        return;
      }
      const ws = makeWorkspace(ids, { roles: ['design_admin'] });
      ws.revision = `rev-${wsVersion}`;
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag });
      res.end(JSON.stringify(ws));
      return;
    }
    if (req.url === '/api/commands' && req.method === 'POST') {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      wsVersion++;
      etag = `"ws-rev-${wsVersion}"`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { id: ids.task, revision: wsVersion } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const session = { cookies: { get: async () => [{ name: 'design_ops_session', value: cookieVal }] } };
  const biz = new BusinessSession({ origin, session, root, safeStorage: mockSafeStorage, protectPath: () => {}, contract: c });

  // First call: 200 without If-None-Match
  const first = await biz.perform({ action: 'workspace', sessionId: 's1' });
  assert.equal(first.workspace.revision, 'rev-1');
  assert.equal(hits[0].inm, null);

  // Second call: sends If-None-Match and reuses cached workspace on 304
  const second = await biz.perform({ action: 'workspace', sessionId: 's1' });
  assert.equal(second.workspace.revision, 'rev-1');
  assert.equal(hits[1].inm, '"ws-rev-1"');

  // Explicit invalidateCache() forces fresh fetch without If-None-Match
  biz.invalidateCache();
  await biz.perform({ action: 'workspace', sessionId: 's1' });
  assert.equal(hits[2].inm, null);

  // Command execution invalidates cache so next workspace fetch sees rev-2 without stale If-None-Match
  const cmdRes = await biz.perform({
    action: 'command',
    sessionId: 's1',
    command: 'task.finish',
    input: { id: ids.task, revision: 1 },
    operationId: randomUUID(),
  });
  assert.equal(cmdRes.status, 'acknowledged');
  const afterCmd = await biz.perform({ action: 'workspace', sessionId: 's1' });
  assert.equal(afterCmd.workspace.revision, 'rev-2');
  assert.equal(hits.at(-1).inm, null);

  // Cookie switch invalidates cache automatically
  cookieVal = 'B'.repeat(32);
  await biz.perform({ action: 'workspace', sessionId: 's1' });
  assert.equal(hits.at(-1).inm, null);
});

test('BusinessSession ensureAuthenticated auto-refreshes once on missing cookie and 401 without ever looping', async t => {
  const ids = makeIds();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-biz-auth-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  let validCookie = 'VALID_' + 'X'.repeat(26);
  let activeCookie = null;
  let wsCalls = 0;

  const { origin } = await startServer(t, (req, res) => {
    if (req.url === '/api/workspace') {
      wsCalls++;
      if (req.headers.cookie !== `design_ops_session=${validCookie}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'UNAUTHENTICATED' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"ok-1"' });
      res.end(JSON.stringify(makeWorkspace(ids)));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const session = {
    cookies: { get: async () => (activeCookie ? [{ name: 'design_ops_session', value: activeCookie }] : []) },
  };

  // Case 1: Missing cookie -> ensureAuthenticated({ reason: 'missing' }) runs ONCE and succeeds
  const reasons1 = [];
  const biz1 = new BusinessSession({
    origin, session, root, safeStorage: mockSafeStorage, protectPath: () => {}, contract: c,
    ensureAuthenticated: async ({ reason }) => {
      reasons1.push(reason);
      activeCookie = validCookie;
      return true;
    },
  });
  const res1 = await biz1.perform({ action: 'workspace', sessionId: 's1' });
  assert.equal(res1.workspace.actor.id, ids.actor);
  assert.deepEqual(reasons1, ['missing']);

  // Case 2: Expired cookie -> 401 -> invalidates ETag cache -> ensureAuthenticated({ reason: 'expired' }) ONCE -> retries ONCE -> succeeds
  activeCookie = 'EXPIRED_' + 'Y'.repeat(24);
  const reasons2 = [];
  const biz2 = new BusinessSession({
    origin, session, root, safeStorage: mockSafeStorage, protectPath: () => {}, contract: c,
    ensureAuthenticated: async ({ reason }) => {
      reasons2.push(reason);
      activeCookie = validCookie;
      return true;
    },
  });
  const res2 = await biz2.perform({ action: 'workspace', sessionId: 's1' });
  assert.equal(res2.workspace.actor.id, ids.actor);
  assert.deepEqual(reasons2, ['expired']);

  // Case 3: Persistent 401 even after ensureAuthenticated returns true -> MUST NOT loop!
  activeCookie = 'STILL_BAD_' + 'Z'.repeat(22);
  wsCalls = 0;
  const reasons3 = [];
  const biz3 = new BusinessSession({
    origin, session, root, safeStorage: mockSafeStorage, protectPath: () => {}, contract: c,
    ensureAuthenticated: async ({ reason }) => {
      reasons3.push(reason);
      activeCookie = 'STILL_BAD_2_' + 'Z'.repeat(20);
      return true;
    },
  });
  await assert.rejects(biz3.perform({ action: 'workspace', sessionId: 's1' }), /BUSINESS_LOGIN_REQUIRED/);
  assert.deepEqual(reasons3, ['expired']);
  assert.equal(wsCalls, 2);

  // Case 4: Missing cookie -> ensureAuthenticated returns true with bad cookie -> 401 -> does NOT re-call ensureAuthenticated
  activeCookie = null;
  wsCalls = 0;
  const reasons4 = [];
  const biz4 = new BusinessSession({
    origin, session, root, safeStorage: mockSafeStorage, protectPath: () => {}, contract: c,
    ensureAuthenticated: async ({ reason }) => {
      reasons4.push(reason);
      activeCookie = 'BAD_AFTER_MISSING_' + 'Q'.repeat(16);
      return true;
    },
  });
  await assert.rejects(biz4.perform({ action: 'workspace', sessionId: 's1' }), /BUSINESS_LOGIN_REQUIRED/);
  assert.deepEqual(reasons4, ['missing']);
  assert.equal(wsCalls, 1);
});

test('design_admin can upload task assets while non-producing director is blocked; streaming 128 MiB path & 1 GiB multipart protocol work over HTTP', async t => {
  const ids = makeIds();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-biz-up-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const cookieVal = 'U'.repeat(32);
  let activeRoles = ['design_admin'];
  const directUploads = [];
  const multipartCalls = [];
  const receivedParts = new Map();
  let ticket = 'signed-ticket-' + randomUUID();

  const { origin } = await startServer(t, async (req, res) => {
    if (req.url === '/api/workspace' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"u-1"' });
      res.end(JSON.stringify(makeWorkspace(ids, { roles: activeRoles })));
      return;
    }
    if (req.url === '/api/assets' && req.method === 'POST') {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const raw = Buffer.concat(chunks);
      directUploads.push({
        contentType: req.headers['content-type'],
        contentLength: Number(req.headers['content-length']),
        actualLength: raw.length,
        raw,
      });
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: ids.asset, taskId: ids.task, name: 'design-source.zip', size: raw.length }));
      return;
    }
    if (req.url === '/api/assets/multipart' && req.method === 'POST') {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      multipartCalls.push({ method: 'POST', action: body.action, ticket: req.headers['x-upload-ticket'] || null, body });
      if (body.action === 'start') {
        assert.equal(body.file.productId, ids.product);
        assert.equal(body.file.hashes.length, 3);
        // Simulate part 1 already uploaded on server to verify resume skip!
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ticket,
          parts: [{ number: 1, size: 8 * 1024 * 1024, sha: body.file.hashes[0] }],
        }));
        return;
      }
      if (body.action === 'finish') {
        assert.equal(req.headers['x-upload-ticket'], ticket);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          asset: { id: ids.asset2, productId: ids.product, name: 'catalog-21m.bin', size: 21 * 1024 * 1024, url: `/api/assets/${ids.asset2}`, purpose: 'reference' },
        }));
        return;
      }
    }
    if (req.url === '/api/assets/multipart' && req.method === 'PUT') {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const buf = Buffer.concat(chunks);
      const partNo = Number(req.headers['x-part-number']);
      const partSha = req.headers['x-part-sha256'];
      assert.equal(req.headers['x-upload-ticket'], ticket);
      assert.equal(sha256(buf), partSha);
      multipartCalls.push({ method: 'PUT', partNo, size: buf.length, sha: partSha });
      receivedParts.set(partNo, buf);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ number: partNo, size: buf.length, sha: partSha }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const session = { cookies: { get: async () => [{ name: 'design_ops_session', value: cookieVal }] } };
  const biz = new BusinessSession({ origin, session, root, safeStorage: mockSafeStorage, protectPath: () => {}, contract: c });

  // Verify descriptor advertises v2 features while keeping protocolVersion: 1
  const desc = biz.descriptor();
  assert.equal(desc.protocolVersion, 1);
  assert.deepEqual(desc.features, ['v2-commands', 'etag', 'stream-upload', 'multipart-upload', 'download']);

  // 1. Streaming direct upload for design_admin (2 MiB file via localPath)
  const smallFile = path.join(root, 'design-source.zip');
  const smallBuf = randomBytes(2 * 1024 * 1024);
  fs.writeFileSync(smallFile, smallBuf);
  const op1 = randomUUID();
  const up1 = await biz.perform({
    action: 'asset.upload',
    sessionId: 's1',
    operationId: op1,
    file: { name: 'design-source.zip', localPath: smallFile, size: smallBuf.length, sha256: sha256(smallBuf), taskId: ids.task, purpose: 'reference' },
  });
  assert.equal(up1.status, 'acknowledged');
  assert.equal(up1.result.id, ids.asset);
  assert.equal(directUploads.length, 1);
  assert.equal(directUploads[0].contentLength, directUploads[0].actualLength);
  assert(directUploads[0].raw.includes(smallBuf.subarray(0, 64)));
  const storedReceipt = biz.store.read('operation:' + op1);
  assert.equal(storedReceipt.payload.content, undefined);
  assert.equal(storedReceipt.payload.localPath, undefined);

  // 2. Non-producing director MUST be rejected for task upload even if assigned
  activeRoles = ['director'];
  biz.invalidateCache();
  await assert.rejects(biz.perform({
    action: 'asset.upload',
    sessionId: 's1',
    operationId: randomUUID(),
    file: { name: 'design-source.zip', localPath: smallFile, size: smallBuf.length, sha256: sha256(smallBuf), taskId: ids.task },
  }), /BUSINESS_ASSIGNEE_REQUIRED/);
  assert.equal(directUploads.length, 1);

  // 3. Multipart 8 MiB chunked upload for productId file > 20 MiB (real 21 MiB file = 3 parts, part 1 resumed/skipped)
  activeRoles = ['operations_lead'];
  biz.invalidateCache();
  const largeFile = path.join(root, 'catalog-21m.bin');
  const part1 = Buffer.alloc(8 * 1024 * 1024, 0x11);
  const part2 = Buffer.alloc(8 * 1024 * 1024, 0x22);
  const part3 = Buffer.alloc(5 * 1024 * 1024, 0x33);
  const largeBuf = Buffer.concat([part1, part2, part3]);
  fs.writeFileSync(largeFile, largeBuf);
  const up2 = await biz.perform({
    action: 'asset.upload',
    sessionId: 's1',
    operationId: randomUUID(),
    file: { name: 'catalog-21m.bin', localPath: largeFile, size: largeBuf.length, sha256: sha256(largeBuf), productId: ids.product, purpose: 'reference' },
  });
  assert.equal(up2.status, 'acknowledged');
  assert.equal(up2.result.id, ids.asset2);
  assert.deepEqual(multipartCalls.map(x => x.method === 'PUT' ? `PUT:${x.partNo}` : `POST:${x.action}`), ['POST:start', 'PUT:2', 'PUT:3', 'POST:finish']);
  assert.equal(receivedParts.get(2).length, 8 * 1024 * 1024);
  assert.equal(receivedParts.get(3).length, 5 * 1024 * 1024);

  // 4. Reject bad hash on localPath before touching network
  await assert.rejects(biz.perform({
    action: 'asset.upload',
    sessionId: 's1',
    operationId: randomUUID(),
    file: { name: 'design-source.zip', localPath: smallFile, sha256: '0'.repeat(64), productId: ids.product },
  }), /BUSINESS_FILE_HASH_INVALID/);
});

test('BusinessSession asset.download & BusinessRuntime.download stream safely, map fixed endpoints, preserve 404 isolation, and block traversal/symlinks', async t => {
  const ids = makeIds();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-biz-dl-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const workDir = path.join(root, 'agent-work');
  fs.mkdirSync(workDir, { recursive: true });
  const cookieVal = 'D'.repeat(32);
  const assetBytes = Buffer.from('PNG_BINARY_CONTENT_123456');
  const archiveBytes = Buffer.from('PK\x03\x04ZIP_ARCHIVE_CONTENT');
  const templateBytes = Buffer.from('PK\x03\x04TEMPLATE_ARCHIVE_CONTENT');
  const seenRequests = [];

  const { origin } = await startServer(t, (req, res) => {
    seenRequests.push({ url: req.url, cookie: req.headers.cookie });
    if (req.url === '/api/workspace') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(makeWorkspace(ids)));
      return;
    }
    if (req.url === `/api/assets/${ids.asset}`) {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('商品主图.png')}`,
      });
      res.end(assetBytes);
      return;
    }
    if (req.url === `/api/assets/${ids.other}`) {
      // Sensitive qualification asset -> 404 isolation
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: '文件不存在' }));
      return;
    }
    if (req.url === `/api/tasks/${ids.task}/archive?assetId=${ids.asset2}`) {
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="final-source.zip"',
      });
      res.end(archiveBytes);
      return;
    }
    if (req.url === `/api/templates/${ids.template}/download`) {
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="template-pack.zip"',
      });
      res.end(templateBytes);
      return;
    }
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'FORBIDDEN' }));
  });

  const session = { cookies: { get: async () => [{ name: 'design_ops_session', value: cookieVal }] } };
  const biz = new BusinessSession({ origin, session, root: path.join(root, 'vault'), safeStorage: mockSafeStorage, protectPath: () => {}, contract: c });
  const runtime = new BusinessRuntime({
    workingDirectory: async () => workDir,
    transport: {
      descriptor: () => ({ enterprise: { business: biz.descriptor() } }),
      perform: (input, opts) => biz.perform(input, opts),
    },
  });

  // 1. Download asset into nested subdir inside workspace
  const dlAsset = await runtime.download('s1', { kind: 'asset', id: ids.asset, path: 'downloads/ref.png' }, {});
  assert.equal(dlAsset.ok, true);
  assert.equal(dlAsset.bytes, assetBytes.length);
  assert.equal(dlAsset.sha256, sha256(assetBytes));
  assert.equal(dlAsset.contentType, 'image/png');
  assert.equal(dlAsset.filename, '商品主图.png');
  assert(!JSON.stringify(dlAsset).includes(cookieVal));
  assert.deepEqual(fs.readFileSync(dlAsset.path), assetBytes);
  // Ensure no temp files left behind
  assert.deepEqual(fs.readdirSync(path.join(workDir, 'downloads')), ['ref.png']);

  // 2. Download task-archive with assetId query param
  const dlArchive = await runtime.download('s1', { kind: 'task-archive', id: ids.task, assetId: ids.asset2, path: 'final.zip' }, {});
  assert.equal(dlArchive.ok, true);
  assert.equal(dlArchive.sha256, sha256(archiveBytes));
  assert.equal(dlArchive.filename, 'final-source.zip');

  // 3. Download template
  const dlTpl = await runtime.download('s1', { kind: 'template', id: ids.template, path: 'tpl.zip' }, {});
  assert.equal(dlTpl.ok, true);
  assert.equal(dlTpl.sha256, sha256(templateBytes));
  assert.equal(dlTpl.filename, 'template-pack.zip');

  // 4. Sensitive qualification 404 isolation
  await assert.rejects(
    runtime.download('s1', { kind: 'asset', id: ids.other, path: 'secret.pdf' }, {}),
    /BUSINESS_OBJECT_NOT_FOUND/,
  );
  assert(!fs.existsSync(path.join(workDir, 'secret.pdf')));

  // 5. Reject traversal and outside-workspace destination paths before any HTTP call
  const beforeCount = seenRequests.length;
  await assert.rejects(runtime.download('s1', { kind: 'asset', id: ids.asset, path: '../escape.png' }, {}), /BUSINESS_FILE_OUTSIDE_WORKSPACE/);
  await assert.rejects(runtime.download('s1', { kind: 'asset', id: ids.asset, path: path.join(root, 'outside.png') }, {}), /BUSINESS_FILE_OUTSIDE_WORKSPACE/);
  await assert.rejects(runtime.download('s1', { kind: 'asset', id: ids.asset, assetId: ids.asset2, path: 'bad.png' }, {}), /BUSINESS_DOWNLOAD_INVALID/);
  assert.equal(seenRequests.length, beforeCount);

  // 6. Reject symlinked destination or parent directory (using junction on Windows to avoid admin privilege requirement)
  const outsideDir = path.join(root, 'outside-dir');
  fs.mkdirSync(outsideDir);
  const linkDir = path.join(workDir, 'linked-out');
  fs.symlinkSync(outsideDir, linkDir, 'junction');
  await assert.rejects(runtime.download('s1', { kind: 'asset', id: ids.asset, path: 'linked-out/pwn.png' }, {}), /BUSINESS_FILE_OUTSIDE_WORKSPACE/);
  assert.equal(seenRequests.length, beforeCount);
});

test('BusinessRuntime.upload uses localPath when bridge advertises stream-upload and falls back to base64 for legacy bridges', async t => {
  const ids = makeIds();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-biz-rtup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'sample.png');
  const data = Buffer.from('sample-upload-bytes');
  fs.writeFileSync(file, data);

  const seenPayloads = [];
  const ws = makeWorkspace(ids);

  // Stream-capable bridge
  const streamRuntime = new BusinessRuntime({
    workingDirectory: async () => root,
    transport: {
      descriptor: () => ({ enterprise: { business: { protocolVersion: 1, features: ['stream-upload', 'multipart-upload'] } } }),
      perform: async input => {
        if (input.action === 'workspace') return { workspace: ws, operationStoreReady: true };
        seenPayloads.push(input.file);
        return { status: 'acknowledged', result: { id: ids.asset } };
      },
    },
  });
  await streamRuntime.upload('s1', { path: 'sample.png', taskId: ids.task, operationId: randomUUID() }, {});
  assert.equal(seenPayloads[0].localPath, fs.realpathSync(file));
  assert.equal(seenPayloads[0].content, undefined);
  assert.equal(seenPayloads[0].size, data.length);
  assert.equal(seenPayloads[0].sha256, sha256(data));

  // Legacy bridge without features
  const legacyRuntime = new BusinessRuntime({
    workingDirectory: async () => root,
    transport: {
      perform: async input => {
        if (input.action === 'workspace') return { workspace: ws, operationStoreReady: true };
        seenPayloads.push(input.file);
        return { status: 'acknowledged', result: { id: ids.asset } };
      },
    },
  });
  await legacyRuntime.upload('s1', { path: 'sample.png', taskId: ids.task, operationId: randomUUID() }, {});
  assert.equal(seenPayloads[1].localPath, undefined);
  assert.equal(seenPayloads[1].content, data.toString('base64'));
});

test('projectBusinessWorkspace v2 projects all 19 collections, maps assetTemplates, propagates readOnly, and strips all private fields', async () => {
  const ids = makeIds();
  const raw = makeWorkspace(ids, { roles: ['operations_lead'], operationsRequestsReadOnly: true });
  const projected = projectBusinessWorkspace(raw);

  // All 19 collections projected
  for (const col of c.collections) {
    assert(Array.isArray(projected[col]), `expected array for ${col}`);
  }
  assert.equal(projected.templates.length, 1);
  assert.equal(projected.templates[0].id, ids.template);
  assert.equal(projected.collaborations.length, 1);
  assert.equal(projected.requestReviews.length, 1);
  assert.equal(projected.requestChanges.length, 1);
  assert.equal(projected.notifications.length, 1);
  assert.equal(projected.satisfactions.length, 1);
  assert.equal(projected.schedules.length, 1);
  assert.equal(projected.designDirectory.length, 1);
  assert.equal(projected.designDirectory[0].availableForDispatch, true);

  // operationsRequestsReadOnly propagated to actor.operationsScope.readOnly
  assert.equal(projected.actor.operationsScope?.readOnly, true);
  assert.equal(c.mayCommand(projected.actor, 'request.save'), false);

  // Private fields strictly stripped everywhere
  const serialized = JSON.stringify(projected);
  for (const secret of ['SECRET_COOKIE', 'SECRET_TOKEN', 'HASHED_PW', '13800138000', '13900000000', '13700000000', 'private@example.test', 'secret@example.test', 'Secret Real Name', 'ding-secret', 'ding-1']) {
    assert(!serialized.includes(secret), `leaked private value: ${secret}`);
  }

  // Relation filtering in BusinessRuntime.read works on new collections
  const rt = new BusinessRuntime({ transport: { perform: async () => ({ workspace: raw, operationStoreReady: true }) } });
  const collabs = await rt.read('s1', { collection: 'collaborations', taskId: ids.task });
  assert.equal(collabs.total, 1);
  const tpls = await rt.read('s1', { collection: 'templates', requestId: ids.request });
  assert.equal(tpls.total, 1);
  const dir = await rt.read('s1', { collection: 'designDirectory', query: 'Designer One' });
  assert.equal(dir.total, 1);

  // All 7 tools pass native JSON schema validation
  const tools = createBusinessTools(rt, () => ({ id: 'root' }));
  assert.equal(tools.length, 7);
  assert(tools.some(t => t.name === 'naumi_business_download'));
  for (const tool of tools) assertSupportedJsonSchema(tool.parameters);
});

test('contextAllows covers v2 commands and BusinessSession enforces workspace operationsRequestsReadOnly and symlink upload block', async t => {
  const ids = makeIds();
  const ws = makeWorkspace(ids, { roles: ['design_admin'] });
  const ctx = { refs: { projectId: ids.project, requestId: ids.request, taskId: ids.task } };

  // Allowed within selected task context
  assert.doesNotThrow(() => c.contextAllows(ws, ctx, 'collaboration.create', { parentTaskId: ids.task }));
  assert.doesNotThrow(() => c.contextAllows(ws, ctx, 'collaboration.decide', { id: ids.collab }));
  assert.doesNotThrow(() => c.contextAllows(ws, ctx, 'review.comment', { submissionId: ids.submission }));
  assert.doesNotThrow(() => c.contextAllows(ws, ctx, 'review.resolve', { id: ids.comment }));
  assert.doesNotThrow(() => c.contextAllows(ws, ctx, 'template.create', { taskId: ids.task }));
  assert.doesNotThrow(() => c.contextAllows(ws, ctx, 'template.archive', { id: ids.template }));
  assert.doesNotThrow(() => c.contextAllows(ws, ctx, 'notification.read', { id: ids.notif }));
  assert.doesNotThrow(() => c.contextAllows(ws, ctx, 'notification.readAll', {}));

  // Cross-task target rejected
  ws.tasks.push({ id: ids.task2, requestId: ids.request, title: 'Other Task', revision: 1 });
  assert.throws(() => c.contextAllows(ws, ctx, 'collaboration.create', { parentTaskId: ids.task2 }), /TARGET_MISMATCH/);
  assert.throws(() => c.contextAllows(ws, ctx, 'template.create', { taskId: ids.task2 }), /TARGET_MISMATCH/);

  // BusinessSession enforces top-level operationsRequestsReadOnly on request.save, and rejects symlinked localPath upload
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-biz-ro-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const roWs = makeWorkspace(ids, { roles: ['operations_lead'], operationsRequestsReadOnly: true });
  let postCount = 0;
  const biz = new BusinessSession({
    origin: 'https://enterprise.example.test',
    session: { cookies: { get: async () => [{ name: 'design_ops_session', value: 'R'.repeat(32) }] } },
    root: path.join(root, 'vault'),
    safeStorage: mockSafeStorage,
    protectPath: () => {},
    contract: c,
    request: async req => {
      if (req.method === 'GET') return { status: 200, headers: {}, data: structuredClone(roWs) };
      postCount++;
      return { status: 200, headers: {}, data: { ok: true, result: {} } };
    },
  });
  await assert.rejects(biz.perform({
    action: 'command',
    sessionId: 's1',
    command: 'request.publish',
    input: { id: ids.request, revision: 1 },
    operationId: randomUUID(),
  }), /BUSINESS_ROLE_REQUIRED/);
  assert.equal(postCount, 0);

  // Symlinked directory in localPath is rejected before reading/uploading
  const realDir = path.join(root, 'real');
  fs.mkdirSync(realDir);
  const realFile = path.join(realDir, 'doc.pdf');
  const bytes = Buffer.from('%PDF-1.4 fixture');
  fs.writeFileSync(realFile, bytes);
  const symDir = path.join(root, 'sym');
  fs.symlinkSync(realDir, symDir, 'junction');
  await assert.rejects(biz.perform({
    action: 'asset.upload',
    sessionId: 's1',
    operationId: randomUUID(),
    file: { name: 'doc.pdf', localPath: path.join(symDir, 'doc.pdf'), size: bytes.length, sha256: sha256(bytes), productId: ids.product },
  }), /BUSINESS_FILE_INVALID/);
  assert.equal(postCount, 0);
});

test('full bridge integration: BusinessRuntime -> BusinessTransport -> startBridge -> EnterpriseSession -> BusinessSession streaming upload & download', async t => {
  const { EnterpriseSession } = require('../desktop/app/enterprise.cjs');
  const { startBridge } = require('../desktop/app/tools.cjs');
  const { BusinessTransport } = await import('../plugins/naumi-enterprise/business-runtime.js');

  const ids = makeIds();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-biz-bridge-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const workDir = path.join(root, 'work');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  const cookieVal = 'E'.repeat(32);
  const uploadData = randomBytes(128 * 1024);
  const downloadData = Buffer.from('BRIDGE_DOWNLOAD_OK_PAYLOAD');
  let uploadedLen = 0;

  const { origin } = await startServer(t, async (req, res) => {
    if (req.url === '/api/workspace') {
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"bridge-1"' });
      res.end(JSON.stringify(makeWorkspace(ids, { roles: ['design_admin'] })));
      return;
    }
    if (req.url === '/api/assets' && req.method === 'POST') {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      uploadedLen = Buffer.concat(chunks).length;
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: ids.asset, taskId: ids.task, name: 'bridge-upload.png' }));
      return;
    }
    if (req.url === `/api/assets/${ids.asset}` && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="bridge.bin"' });
      res.end(downloadData);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const session = { cookies: { get: async () => [{ name: 'design_ops_session', value: cookieVal }] } };
  const biz = new BusinessSession({ origin, session, root: path.join(root, 'vault'), safeStorage: mockSafeStorage, protectPath: () => {}, contract: c });
  const enterprise = new EnterpriseSession({ origin, session, business: biz });
  const bridge = await startBridge({ home, guests: {}, window: {}, enterprise });
  t.after(() => bridge.close());

  const transport = new BusinessTransport({ origin, home, standalone: true });
  const runtime = new BusinessRuntime({ transport, workingDirectory: async () => workDir });

  // Upload through real loopback bridge uses localPath streaming
  const upPath = path.join(workDir, 'bridge-upload.png');
  fs.writeFileSync(upPath, uploadData);
  const up = await runtime.upload('sess-bridge', { path: 'bridge-upload.png', taskId: ids.task, operationId: randomUUID() }, {});
  assert.equal(up.status, 'acknowledged');
  assert.equal(up.result.id, ids.asset);
  assert(uploadedLen > uploadData.length);

  // Download through real loopback bridge writes file cleanly inside workspace
  const dl = await runtime.download('sess-bridge', { kind: 'asset', id: ids.asset, path: 'fetched/bridge.bin' }, {});
  assert.equal(dl.ok, true);
  assert.equal(dl.sha256, sha256(downloadData));
  assert.deepEqual(fs.readFileSync(path.join(workDir, 'fetched/bridge.bin')), downloadData);
});

test('downloadAsset cleans up temp files on Windows and avoids unhandled rejections on mid-stream error and signal abort', async t => {
  const { PassThrough } = await import('node:stream');
  const ids = makeIds();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-biz-dl-err-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const targetDir = path.join(root, 'dest');
  fs.mkdirSync(targetDir, { recursive: true });

  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  const cookieVal = 'F'.repeat(32);
  let mode = 'error';
  let activeController = null;

  const biz = new BusinessSession({
    origin: 'https://enterprise.example.test',
    session: { cookies: { get: async () => [{ name: 'design_ops_session', value: cookieVal }] } },
    root: path.join(root, 'vault'),
    safeStorage: mockSafeStorage,
    protectPath: () => {},
    contract: c,
    request: async req => {
      if (req.url.endsWith('/api/workspace')) {
        return { status: 200, headers: {}, data: makeWorkspace(ids) };
      }
      throw Error('unexpected request');
    },
    downloadRequest: async () => {
      const stream = new PassThrough();
      setImmediate(() => {
        stream.write(Buffer.from('partial-chunk-bytes-written-to-disk'));
        setTimeout(() => {
          if (mode === 'error') {
            stream.destroy(new Error('mid-stream reset'));
          } else {
            activeController.abort();
          }
        }, 20);
      });
      return { status: 200, headers: { 'content-type': 'application/octet-stream' }, stream };
    },
  });

  // Case 1: mid-stream source error
  mode = 'error';
  await assert.rejects(
    biz.perform({
      action: 'asset.download',
      sessionId: 's1',
      download: { kind: 'asset', id: ids.asset, targetPath: path.join(targetDir, 'err.bin') },
    }),
    /BUSINESS_DOWNLOAD_FAILED/,
  );
  assert.deepEqual(fs.readdirSync(targetDir), []);

  // Case 2: mid-stream signal abort
  mode = 'abort';
  activeController = new AbortController();
  await assert.rejects(
    biz.perform(
      {
        action: 'asset.download',
        sessionId: 's1',
        download: { kind: 'asset', id: ids.asset, targetPath: path.join(targetDir, 'aborted.bin') },
      },
      { signal: activeController.signal },
    ),
    /BUSINESS_RESULT_UNKNOWN/,
  );
  assert.deepEqual(fs.readdirSync(targetDir), []);

  // Yield microtask/event-loop turn to ensure no stray unhandled rejection fired
  await new Promise(r => setImmediate(r));
  assert.deepEqual(unhandled, []);
});

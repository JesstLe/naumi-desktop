import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {BotGroupStore} from '../plugins/naumi-enterprise/bot-group-store.js';
import {BotGroupService} from '../plugins/naumi-enterprise/bot-group-service.js';
import {createBotGroupTools} from '../plugins/naumi-enterprise/bot-groups.js';
import {scopeChanging} from '../plugins/naumi-enterprise/employee-runtime-policy.js';
import {botGroupHttpFixture} from './helpers/bot-group-http.mjs';
import {createGroupCatalog,groupError,pendingBotGroup,roomDraft} from '../plugins/naumi-enterprise/assets/bot-chat-model.js';
import {transientDragNotice} from '../plugins/naumi-enterprise/assets/bot-sidebar-model.js';
import {groupMentionBots} from '../plugins/naumi-enterprise/assets/bot-mentions.js';

function fixture(t, {withPrimary=false}={}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-group-manage-'));
  const file = path.join(dir, 'bot-groups.sqlite');
  const bots = ['主管', '研发', '设计', '运营'].map((name, i) => ({id: `bot-${i}`, name, status: 'active', cwd: dir}));
  const tasks = [], archivedSessions = [], runningSessions = new Set(), liveAgents = new Map();
  let store, service;
  const directory = {
    list: () => ({bots}),
    primary: () => withPrimary ? bots[0] : null,
    forSession: sid => bots.find(b => b.id === store.member(sid)?.botId),
  };
  const runtime = {
    isRunning: sid => runningSessions.has(sid),
    snapshot: async () => null,
    ensure: async () => {},
    profile: async bot => ({model: {model: bot.id}}),
    inspect: async () => null,
    deliver: async () => ({seen: true, pending: true}),
  };
  const open = () => {
    store = new BotGroupStore(file);
    service = new BotGroupService({
      directory,
      store,
      getTasks: () => ({runtime, store: {read: () => ({tasks}), tail: Promise.resolve()}}),
      getAgents: () => liveAgents,
      getWorkspaceRegistry: () => ({archiveSession: async sid => { archivedSessions.push(sid); }}),
    });
  };
  open();
  t.after(async () => { if (!service.closed) await service.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  return {
    get store() { return store; },
    get service() { return service; },
    bots, tasks, archivedSessions, runningSessions, liveAgents,
    reopen: async () => { await service.close(); open(); },
    create: (data = {}) => service.create({id: randomUUID(), name: '产品评审群', botIds: ['bot-0', 'bot-1', 'bot-2'], defaultBotId: 'bot-0', ...data}),
  };
}

test('removeMember preserves historical messages/replies, archives removed session, supports idempotent retry and clean re-addition', async t => {
  const f = fixture(t, {withPrimary: true});
  const room = f.create();
  const removedTarget = room.members.find(m => m.botId === 'bot-2');
  // Seed a completed reply from bot-2 so FK replies(session_id) -> members(session_id) is exercised!
  const {seq} = f.store.post({id: randomUUID(), roomId: room.id, text: '@设计 给方案', botIds: ['bot-2']}, () => [removedTarget]);
  const [pending] = f.store.pending().filter(r => r.postSeq === seq);
  assert.equal(f.store.transition(pending.id, 'queued', 'completed', {text: '设计稿已完成'}), true);

  const opId = randomUUID();
  const updated = await f.service.removeMember({operationId: opId, roomId: room.id, botId: 'bot-2'});
  assert.deepEqual(updated.members.map(m => m.botId), ['bot-0', 'bot-1']);
  assert.deepEqual(f.archivedSessions, [removedTarget.sessionId]);
  assert.equal(f.service.context(removedTarget.sessionId), '');

  // Historical reply stays intact with speaker attribution even after reopen!
  await f.reopen();
  const readAfter = f.service.read(room.id);
  assert.deepEqual(readAfter.room.members.map(m => m.botId), ['bot-0', 'bot-1']);
  assert.equal(readAfter.posts[0].replies.length, 1);
  assert.equal(readAfter.posts[0].replies[0].botId, 'bot-2');
  assert.equal(readAfter.posts[0].replies[0].text, '设计稿已完成');

  // Removed member can no longer be routed in post()
  assert.throws(() => f.service.post({id: randomUUID(), roomId: room.id, text: '@设计 再改一下', botIds: ['bot-2']}), /BOT_GROUP_MEMBER_UNAVAILABLE/);

  // Idempotent retry does not re-archive or error; mismatched payload rejects with 409 conflict
  assert.deepEqual(await f.service.removeMember({operationId: opId, roomId: room.id, botId: 'bot-2'}), readAfter.room);
  assert.equal(f.archivedSessions.length, 1);
  await assert.rejects(() => f.service.removeMember({operationId: opId, roomId: room.id, botId: 'bot-1'}), /BOT_GROUP_CONFLICT/);

  // Re-adding previously removed member succeeds without PK conflict and preserves reply linkage
  const readded = f.service.addMembers({operationId: randomUUID(), roomId: room.id, botIds: ['bot-2']});
  assert.deepEqual(readded.members.map(m => m.botId), ['bot-0', 'bot-1', 'bot-2']);
  assert.equal(readded.members.find(m => m.botId === 'bot-2').sessionId, removedTarget.sessionId);
  // Late retry of earlier remove operation returns current room without undoing the re-add!
  assert.deepEqual((await f.service.removeMember({operationId: opId, roomId: room.id, botId: 'bot-2'})).members.map(m => m.botId), ['bot-0', 'bot-1', 'bot-2']);
});

test('removeMember enforces primary protection, minimum 2 members, busy guards, defaultBotId fallback, and rollback on SQL failure', async t => {
  const f = fixture(t, {withPrimary: true});
  const room = f.create();

  // Primary Bot cannot be removed
  await assert.rejects(() => f.service.removeMember({operationId: randomUUID(), roomId: room.id, botId: 'bot-0'}), /BOT_GROUP_PRIMARY_MEMBER_REQUIRED/);

  // Active reply in this room blocks removal
  const target = room.members.find(m => m.botId === 'bot-2');
  const {seq} = f.store.post({id: randomUUID(), roomId: room.id, text: '@设计 正在做', botIds: ['bot-2']}, () => [target]);
  await assert.rejects(() => f.service.removeMember({operationId: randomUUID(), roomId: room.id, botId: 'bot-2'}), /BOT_GROUP_MEMBER_BUSY/);
  const [reply] = f.store.pending().filter(r => r.postSeq === seq);
  f.store.transition(reply.id, 'queued', 'completed', {text: '好了'});

  // Active task originated from this room targeting bot-2 blocks removal, unrelated task does not
  f.tasks.push({id: 'unrelated', sourceSessionId: 'other-session', targetBotId: 'bot-2', status: 'running', task: '私聊任务', attempt: 1});
  f.tasks.push({id: 'room-task', sourceSessionId: room.members[0].sessionId, targetBotId: 'bot-2', status: 'running', task: '群内任务', attempt: 1});
  await assert.rejects(() => f.service.removeMember({operationId: randomUUID(), roomId: room.id, botId: 'bot-2'}), /BOT_GROUP_MEMBER_BUSY/);
  f.tasks[1].status = 'completed';

  // Live running session blocks removal
  f.runningSessions.add(target.sessionId);
  await assert.rejects(() => f.service.removeMember({operationId: randomUUID(), roomId: room.id, botId: 'bot-2'}), /BOT_GROUP_MEMBER_BUSY/);
  f.runningSessions.delete(target.sessionId);

  // SQL failure rolls back atomically
  f.store.db.exec("CREATE TRIGGER fail_remove BEFORE INSERT ON room_member_removal_operations BEGIN SELECT RAISE(ABORT,'remove-audit-fail'); END;");
  await assert.rejects(() => f.service.removeMember({operationId: randomUUID(), roomId: room.id, botId: 'bot-2'}), /remove-audit-fail/);
  assert.equal(f.store.room(room.id).members.length, 3);
  f.store.db.exec('DROP TRIGGER fail_remove;');

  // Now removal succeeds (unrelated private task did not block it!)
  const twoLeft = await f.service.removeMember({operationId: randomUUID(), roomId: room.id, botId: 'bot-2'});
  assert.equal(twoLeft.members.length, 2);

  // Cannot remove below 2 members
  await assert.rejects(() => f.service.removeMember({operationId: randomUUID(), roomId: room.id, botId: 'bot-1'}), /BOT_GROUP_MIN_MEMBERS/);

  // Non-member & missing room return exact errors
  await assert.rejects(() => f.service.removeMember({operationId: randomUUID(), roomId: room.id, botId: 'bot-3'}), /BOT_GROUP_MEMBER_NOT_FOUND/);
  await assert.rejects(() => f.service.removeMember({operationId: randomUUID(), roomId: randomUUID(), botId: 'bot-1'}), /BOT_GROUP_NOT_FOUND/);
});

test('removeMember clears defaultBotId cleanly when no primary Bot is set', async t => {
  const f = fixture(t, {withPrimary: false});
  const room = f.create({defaultBotId: 'bot-1'});
  const updated = await f.service.removeMember({operationId: randomUUID(), roomId: room.id, botId: 'bot-1'});
  assert.equal(updated.defaultBotId, null);
  assert.deepEqual(updated.members.map(m => m.botId), ['bot-0', 'bot-2']);
});

test('dissolve atomically removes room + child rows, preserves sibling rooms, archives all member sessions, guards busy, supports CAS and idempotent retry', async t => {
  const f = fixture(t, {withPrimary: true});
  const room = f.create({name: '待解散群'});
  const keep = f.create({name: '保留群', botIds: ['bot-0', 'bot-1']});
  const allSessions = room.members.map(m => m.sessionId);

  // Populate posts, post_context, replies, rename op, add-members op, and a removed member to test full FK cleanup
  const {seq} = f.store.post({id: randomUUID(), roomId: room.id, text: '测试消息', botIds: ['bot-1'], taskId: 'task-1', attachments: [{type: 'text', text: 'a'}]}, () => [room.members[1]]);
  const [reply] = f.store.pending().filter(r => r.postSeq === seq);
  f.store.rename({operationId: randomUUID(), roomId: room.id, expectedName: '待解散群', name: '改名后待解散'});

  // Busy reply blocks dissolve
  await assert.rejects(() => f.service.dissolve({operationId: randomUUID(), roomId: room.id, expectedName: '改名后待解散'}), /BOT_GROUP_BUSY/);
  f.store.transition(reply.id, 'queued', 'completed', {text: '已回复'});

  // Remove one member first (so room_removed_members & room_member_removal_operations have rows)
  await f.service.removeMember({operationId: randomUUID(), roomId: room.id, botId: 'bot-2'});

  // Active task or live running session blocks dissolve
  f.tasks.push({id: 'active-room-task', sourceSessionId: room.members[0].sessionId, targetBotId: 'bot-1', status: 'waiting', task: '待确认任务', attempt: 1});
  await assert.rejects(() => f.service.dissolve({operationId: randomUUID(), roomId: room.id, expectedName: '改名后待解散'}), /BOT_GROUP_BUSY/);
  f.tasks[0].status = 'completed';

  f.liveAgents.set(room.members[0].sessionId, {status: 'running'});
  await assert.rejects(() => f.service.dissolve({operationId: randomUUID(), roomId: room.id, expectedName: '改名后待解散'}), /BOT_GROUP_BUSY/);
  f.liveAgents.delete(room.members[0].sessionId);

  // Stale expectedName rejects with conflict
  await assert.rejects(() => f.service.dissolve({operationId: randomUUID(), roomId: room.id, expectedName: '待解散群'}), /BOT_GROUP_CONFLICT/);

  // SQL failure rolls back entire dissolve atomically
  f.store.db.exec("CREATE TRIGGER fail_dissolve BEFORE INSERT ON room_dissolve_operations BEGIN SELECT RAISE(ABORT,'dissolve-audit-fail'); END;");
  await assert.rejects(() => f.service.dissolve({operationId: randomUUID(), roomId: room.id, expectedName: '改名后待解散'}), /dissolve-audit-fail/);
  assert.equal(f.store.room(room.id).name, '改名后待解散');
  assert.equal(f.store.posts(room.id).length, 1);
  f.store.db.exec('DROP TRIGGER fail_dissolve;');

  // Successful dissolve
  const opId = randomUUID();
  const res = await f.service.dissolve({operationId: opId, roomId: room.id, expectedName: '改名后待解散'});
  assert.deepEqual(res, {dissolved: true, roomId: room.id, name: '改名后待解散'});
  assert.equal(f.store.room(room.id), undefined);
  assert.deepEqual(f.store.rooms().map(r => r.id), [keep.id]);
  for (const sid of allSessions) assert(f.archivedSessions.includes(sid), 'every group session must be archived');

  // Reopen confirms durability + idempotent retry + conflict check + 404 for fresh dissolve
  await f.reopen();
  assert.equal(f.store.room(room.id), undefined);
  assert.deepEqual(await f.service.dissolve({operationId: opId, roomId: room.id, expectedName: '改名后待解散'}), res);
  await assert.rejects(() => f.service.dissolve({operationId: opId, roomId: keep.id, expectedName: '改名后待解散'}), /BOT_GROUP_CONFLICT/);
  await assert.rejects(() => f.service.dissolve({operationId: randomUUID(), roomId: room.id}), /BOT_GROUP_NOT_FOUND/);
  assert.equal(f.store.room(keep.id).name, '保留群');
});

test('HTTP remove-member & dissolve enforce owner, same-origin, strict schema, status codes, and lead tools obey permissions & policy', async t => {
  const f = await botGroupHttpFixture({management: true});
  t.after(() => f.close());
  f.bots.push({id: 'bot-3', name: '设计', cwd: f.bots[0].cwd, status: 'active'});
  const headers = {'x-naumi-bot-groups': '1', origin: 'http://localhost'};
  const call = (body, options = {}) => f.call('/naumi/bot-groups', {headers, body, ...options});

  const room = (await call({action: 'create', id: randomUUID(), name: '设计讨论', botIds: ['bot-0', 'bot-1', 'bot-3'], defaultBotId: 'bot-0'})).json;

  // Auth & origin & schema guards
  assert.equal((await call({action: 'remove-member', operationId: randomUUID(), roomId: room.id, botId: 'bot-3'}, {principal: 'member'})).status, 403);
  assert.equal((await call({action: 'dissolve', operationId: randomUUID(), roomId: room.id}, {headers: {...headers, origin: 'https://evil.invalid'}})).status, 403);
  assert.equal((await call({action: 'remove-member', operationId: 'bad', roomId: room.id, botId: 'bot-3'})).status, 400);
  assert.equal((await call({action: 'dissolve', operationId: randomUUID(), roomId: room.id, extra: true})).status, 400);

  // HTTP remove-member -> 200, then below-min -> 400, missing member -> 404
  const removeOp = randomUUID();
  const removed = await call({action: 'remove-member', operationId: removeOp, roomId: room.id, botId: 'bot-3'});
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.json.members.map(m => m.botId), ['bot-0', 'bot-1']);
  assert.equal((await call({action: 'remove-member', operationId: randomUUID(), roomId: room.id, botId: 'bot-1'})).status, 400);
  assert.equal((await call({action: 'remove-member', operationId: randomUUID(), roomId: room.id, botId: 'bot-3'})).status, 404);

  // Busy reply -> HTTP 409 on dissolve
  await call({action: 'post', id: randomUUID(), roomId: room.id, text: '@编辑 看下', botIds: ['bot-0']});
  assert.equal((await call({action: 'dissolve', operationId: randomUUID(), roomId: room.id, expectedName: '设计讨论'})).status, 409);

  // Finish reply, then test Lead tools (bot_group_remove_member & bot_group_dissolve)
  const room2 = (await call({action: 'create', id: randomUUID(), name: '工具验收群', botIds: ['bot-0', 'bot-1', 'bot-3'], defaultBotId: 'bot-0'})).json;
  await f.runtime.ensure('lead-session', {});
  const agent = f.agents.get('lead-session');
  assert(agent.tools.has('bot_group_remove_member'));
  assert(agent.tools.has('bot_group_dissolve'));
  assert.equal(scopeChanging('bot_group_remove_member'), true);
  assert.equal(scopeChanging('bot_group_dissolve'), true);

  const teammate = {id: 'teammate-session', role: 'teammate'};
  await assert.rejects(() => agent.tools.get('bot_group_remove_member').execute({roomId: room2.id, botId: 'bot-3', operationId: randomUUID()}, {agent: teammate}), /LEAD_REQUIRED/);
  await assert.rejects(() => agent.tools.get('bot_group_dissolve').execute({roomId: room2.id, expectedName: '工具验收群', operationId: randomUUID()}, {agent: teammate}), /LEAD_REQUIRED/);
  await assert.rejects(() => agent.tools.get('bot_group_dissolve').execute({roomId: room2.id, operationId: randomUUID()}, {agent}), /missing required property "expectedName"/);
  await assert.rejects(() => agent.tools.get('bot_group_dissolve').execute({roomId: 'not-a-uuid', expectedName: '工具验收群', operationId: randomUUID()}, {agent}), /INVALID_REQUEST/);
  await assert.rejects(() => agent.tools.get('bot_group_dissolve').execute({roomId: room2.id, expectedName: '工具验收群', operationId: randomUUID()}, {agent, signal: AbortSignal.abort()}));

  const toolRemoved = await agent.tools.get('bot_group_remove_member').execute({roomId: room2.id, botId: 'bot-3', operationId: randomUUID()}, {agent});
  assert.deepEqual(toolRemoved.members.map(m => m.botId), ['bot-0', 'bot-1']);
  const toolDissolved = await agent.tools.get('bot_group_dissolve').execute({roomId: room2.id, expectedName: '工具验收群', operationId: randomUUID()}, {agent});
  assert.deepEqual(toolDissolved, {dissolved: true, roomId: room2.id, name: '工具验收群'});
  assert.equal((await f.call(`/naumi/bot-groups?roomId=${room2.id}`)).status, 404);
});

test('frontend group catalog, draft cleanup, error labels, transient notices, and mention filtering handle removal and dissolve cleanly', async () => {
  const storeMap = new Map([['naumi.groupSelection.v1', 'r1']]);
  const storage = {
    getItem: k => storeMap.get(k) ?? null,
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: k => storeMap.delete(k),
  };
  const pending = [];
  const catalog = createGroupCatalog({target: new EventTarget(), storage, fetcher: () => new Promise(r => pending.push(r))});
  const stop = catalog.subscribe(() => {});
  try {
    const r1 = {id: 'r1', name: '项目群', defaultBotId: 'b0', members: [{botId: 'b0', sessionId: 's0'}, {botId: 'b1', sessionId: 's1'}, {botId: 'b2', sessionId: 's2'}]};
    const r2 = {id: 'r2', name: '运营群', defaultBotId: 'b0', members: [{botId: 'b0', sessionId: 's3'}, {botId: 'b1', sessionId: 's4'}]};
    pending[0]({ok: true, json: async () => ({rooms: [r1, r2]})});
    await new Promise(r => setImmediate(r));
    assert.equal(catalog.getSnapshot().rooms.length, 2);

    // Update room after member removal
    const r1Updated = {...r1, members: r1.members.slice(0, 2)};
    catalog.updated(r1Updated);
    assert.equal(catalog.getSnapshot().rooms[0].members.length, 2);
    const bots = [{id: 'b0', name: '主管', status: 'active'}, {id: 'b1', name: '研发', status: 'active'}, {id: 'b2', name: '设计', status: 'active'}];
    assert.deepEqual(groupMentionBots(r1Updated, bots).map(b => b.id), ['b0', 'b1']);

    // Dissolve active room r1 clears draft, pending op, and selection without touching r2
    roomDraft('r1', {text: '未发送', targets: ['b1']});
    roomDraft('r2', {text: '保留草稿', targets: ['b0']});
    pendingBotGroup({action: 'add-members', operationId: 'op-1', roomId: 'r1', botIds: ['b2']}, storage);
    catalog.dissolved('r1');
    assert.deepEqual(catalog.getSnapshot().rooms.map(r => r.id), ['r2']);
    assert.equal(catalog.getSnapshot().selected, null);
    assert.equal(storeMap.has('naumi.groupSelection.v1'), false);
    assert.deepEqual(roomDraft('r1'), {text: '', targets: []});
    assert.equal(roomDraft('r2').text, '保留草稿');
    assert.equal(pendingBotGroup(undefined, storage), null);

    // Stale poll before dissolve is ignored
    pending[1]({ok: true, json: async () => ({rooms: [r1, r2]})});
    await new Promise(r => setImmediate(r));
    assert.deepEqual(catalog.getSnapshot().rooms.map(r => r.id), ['r2']);
  } finally { stop(); }

  // Error labels & transient notice auto-expiry
  assert.match(groupError(Error('BOT_GROUP_BUSY')), /停止后再解散/);
  assert.match(groupError(Error('BOT_GROUP_MEMBER_BUSY')), /停止后再移出/);
  assert.match(groupError(Error('BOT_GROUP_MIN_MEMBERS')), /至少需要保留 2 位成员/);
  assert.match(groupError(Error('BOT_GROUP_PRIMARY_MEMBER_REQUIRED')), /主 Bot 不能移出/);

  let now = 0, next = 0, value = '';
  const timers = new Map();
  const advance = ms => { now += ms; for (const [id, item] of [...timers]) if (item.at <= now) { timers.delete(id); item.fn(); } };
  const notice = transientDragNotice(v => { value = v; }, {schedule: (fn, ms) => { timers.set(++next, {fn, at: now + ms}); return next; }, cancel: id => timers.delete(id)});
  notice.set('已解散群聊「项目群」');
  advance(2999); assert.equal(value, '已解散群聊「项目群」');
  advance(1); assert.equal(value, '');
  notice.set('已将「设计」移出群聊');
  advance(3000); assert.equal(value, '');
  notice.dispose();
});

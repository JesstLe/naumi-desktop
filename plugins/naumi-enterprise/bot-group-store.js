import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

const timestamp = () => new Date().toISOString();
const fail = code => { throw new Error(code); };

export class BotGroupStore {
  constructor(file) {
    mkdirSync(dirname(file), {recursive:true});
    this.db = new DatabaseSync(file);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (version > 1) fail('BOT_GROUP_STORAGE_VERSION');
      if (version === 0) this.write(() => this.db.exec(`
        CREATE TABLE IF NOT EXISTS rooms (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, default_bot_id TEXT, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS members (
          room_id TEXT NOT NULL REFERENCES rooms(id), bot_id TEXT NOT NULL,
          session_id TEXT NOT NULL UNIQUE, position INTEGER NOT NULL, PRIMARY KEY (room_id, bot_id)
        );
        CREATE TABLE IF NOT EXISTS posts (
          seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, room_id TEXT NOT NULL REFERENCES rooms(id),
          text TEXT NOT NULL, explicit_bot_ids TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS posts_room ON posts (room_id, seq);
        CREATE TABLE IF NOT EXISTS replies (
          id TEXT PRIMARY KEY, post_seq INTEGER NOT NULL REFERENCES posts(seq),
          session_id TEXT NOT NULL REFERENCES members(session_id), state TEXT NOT NULL,
          text TEXT, reason TEXT, updated_at TEXT NOT NULL, UNIQUE (post_seq, session_id)
        );
        CREATE INDEX IF NOT EXISTS replies_pending ON replies (state, post_seq);
        CREATE INDEX IF NOT EXISTS replies_session ON replies (session_id, post_seq);
        PRAGMA user_version=1;
      `));
      // Additive side table: the v1 reader tolerates it on source rollback.
      this.db.exec(`CREATE TABLE IF NOT EXISTS post_context (
        post_seq INTEGER PRIMARY KEY REFERENCES posts(seq), task_id TEXT,
        attachments TEXT NOT NULL DEFAULT '[]', request_attachments TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE IF NOT EXISTS room_name_operations (
        operation_id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),
        expected_name TEXT NOT NULL, name TEXT NOT NULL, actor TEXT NOT NULL,
        result_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room_member_operations (
        operation_id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),
        bot_ids TEXT NOT NULL, result_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room_creation_operations (
        room_id TEXT PRIMARY KEY REFERENCES rooms(id), payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room_removed_members (
        room_id TEXT NOT NULL REFERENCES rooms(id), bot_id TEXT NOT NULL,
        removed_at TEXT NOT NULL, PRIMARY KEY (room_id, bot_id)
      );
      CREATE TABLE IF NOT EXISTS room_member_removal_operations (
        operation_id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),
        bot_id TEXT NOT NULL, result_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room_dissolve_operations (
        operation_id TEXT PRIMARY KEY, room_id TEXT NOT NULL, name TEXT NOT NULL,
        expected_name TEXT, result_json TEXT NOT NULL, created_at TEXT NOT NULL
      )`);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  write(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  members(roomId) {
    return this.db.prepare(`SELECT m.bot_id AS botId, m.session_id AS sessionId FROM members m
      WHERE m.room_id=? AND NOT EXISTS (
        SELECT 1 FROM room_removed_members rm WHERE rm.room_id=m.room_id AND rm.bot_id=m.bot_id
      ) ORDER BY m.position`).all(roomId);
  }
  allMembers(roomId) {
    return this.db.prepare(`SELECT bot_id AS botId, session_id AS sessionId FROM members
      WHERE room_id=? ORDER BY position`).all(roomId);
  }
  adoptPrimary(botId){
    this.write(()=>{
      for(const row of this.db.prepare('SELECT id FROM rooms').all()){
        if(!this.members(row.id).some(m=>m.botId===botId)){
          const prior=this.db.prepare('SELECT 1 FROM members WHERE room_id=? AND bot_id=?').get(row.id,botId);
          const nextPos=this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS pos FROM members WHERE room_id=?').get(row.id).pos;
          if(prior){
            this.db.prepare('DELETE FROM room_removed_members WHERE room_id=? AND bot_id=?').run(row.id,botId);
            this.db.prepare('UPDATE members SET position=? WHERE room_id=? AND bot_id=?').run(nextPos,row.id,botId);
          }else{
            this.db.prepare('INSERT INTO members VALUES (?, ?, ?, ?)').run(row.id,botId,'session-'+randomUUID(),nextPos);
          }
        }
        this.db.prepare('UPDATE rooms SET default_bot_id=? WHERE id=?').run(botId,row.id);
      }
    });
  }

  member(sessionId) {
    return this.db.prepare(`SELECT room_id AS roomId, bot_id AS botId, session_id AS sessionId
      FROM members WHERE session_id=?`).get(sessionId);
  }

  room(id) {
    const row = this.db.prepare('SELECT id, name, default_bot_id AS defaultBotId FROM rooms WHERE id=?').get(id);
    return row && {...row, members:this.members(id)};
  }

  rooms() {
    return this.db.prepare('SELECT id FROM rooms ORDER BY created_at DESC, id').all().map(({id}) => this.room(id));
  }

  create({id, name, botIds, defaultBotId}, validate) {
    return this.write(() => {
      const existing = this.room(id);
      const payload=JSON.stringify({name,botIds,defaultBotId});
      if (existing) {
        const prior=this.db.prepare('SELECT payload FROM room_creation_operations WHERE room_id=?').get(id);
        if(prior){if(prior.payload!==payload)fail('BOT_GROUP_CONFLICT');return existing;}
        if (existing.name !== name || existing.defaultBotId !== defaultBotId ||
          JSON.stringify(existing.members.map(member => member.botId)) !== JSON.stringify(botIds)) fail('BOT_GROUP_CONFLICT');
        return existing;
      }
      validate();
      this.db.prepare('INSERT INTO rooms VALUES (?, ?, ?, ?)').run(id, name, defaultBotId, timestamp());
      const add = this.db.prepare('INSERT INTO members VALUES (?, ?, ?, ?)');
      botIds.forEach((botId, position) => add.run(id, botId, 'session-' + randomUUID(), position));
      this.db.prepare('INSERT INTO room_creation_operations VALUES (?,?)').run(id,payload);
      return this.room(id);
    });
  }

  rename({operationId,roomId,name,expectedName},actor='owner') {
    if(typeof name!=='string'||!name.trim()||name.trim().length>80||/[\u0000-\u001f\u007f]/.test(name.trim())||typeof expectedName!=='string'||!expectedName||expectedName.length>80)fail('BOT_GROUP_INVALID_NAME');
    name=name.trim();
    return this.write(()=>{
      const prior=this.db.prepare('SELECT room_id,expected_name,name FROM room_name_operations WHERE operation_id=?').get(operationId);
      if(prior){
        if(prior.room_id!==roomId||prior.expected_name!==expectedName||prior.name!==name)fail('BOT_GROUP_CONFLICT');
        return this.room(roomId); // Never replay the write after a later successful rename.
      }
      const room=this.room(roomId);if(!room)fail('BOT_GROUP_NOT_FOUND');
      if(room.name!==expectedName)fail('BOT_GROUP_CONFLICT');
      this.db.prepare('UPDATE rooms SET name=? WHERE id=?').run(name,roomId);
      const result=this.room(roomId);
      this.db.prepare('INSERT INTO room_name_operations VALUES(?,?,?,?,?,?,?)').run(operationId,roomId,expectedName,name,JSON.stringify(actor),JSON.stringify(result),timestamp());
      return result;
    });
  }

  addMembers({operationId,roomId,botIds},validate){
    const ids=[...new Set(botIds)];
    return this.write(()=>{
      const prior=this.db.prepare('SELECT room_id,bot_ids,result_json FROM room_member_operations WHERE operation_id=?').get(operationId);
      if(prior){if(prior.room_id!==roomId||prior.bot_ids!==JSON.stringify(ids))fail('BOT_GROUP_CONFLICT');return this.room(roomId);}
      const room=this.room(roomId);if(!room)fail('BOT_GROUP_NOT_FOUND');validate(room,ids);
      const existing=new Set(room.members.map(m=>m.botId)),missing=ids.filter(id=>!existing.has(id));
      const add=this.db.prepare('INSERT INTO members VALUES (?, ?, ?, ?)');
      const hasRow=this.db.prepare('SELECT 1 FROM members WHERE room_id=? AND bot_id=?');
      const unremove=this.db.prepare('DELETE FROM room_removed_members WHERE room_id=? AND bot_id=?');
      const reposition=this.db.prepare('UPDATE members SET position=? WHERE room_id=? AND bot_id=?');
      let position=this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS pos FROM members WHERE room_id=?').get(roomId).pos;
      for(const botId of missing){
        if(hasRow.get(roomId,botId)){
          unremove.run(roomId,botId);
          reposition.run(position++,roomId,botId);
        }else{
          add.run(roomId,botId,'session-'+randomUUID(),position++);
        }
      }
      const result=this.room(roomId);this.db.prepare('INSERT INTO room_member_operations VALUES (?,?,?,?,?)').run(operationId,roomId,JSON.stringify(ids),JSON.stringify(result),timestamp());return result;
    });
  }

  removeMember({operationId,roomId,botId},validate){
    return this.write(()=>{
      const prior=this.db.prepare('SELECT room_id,bot_id FROM room_member_removal_operations WHERE operation_id=?').get(operationId);
      if(prior){
        if(prior.room_id!==roomId||prior.bot_id!==botId)fail('BOT_GROUP_CONFLICT');
        const current=this.room(roomId);
        if(!current)fail('BOT_GROUP_NOT_FOUND');
        return {room:current,removed:null,replayed:true};
      }
      const room=this.room(roomId);if(!room)fail('BOT_GROUP_NOT_FOUND');
      const target=room.members.find(m=>m.botId===botId);if(!target)fail('BOT_GROUP_MEMBER_NOT_FOUND');
      validate?.(room,target);
      if(this.db.prepare("SELECT 1 FROM replies WHERE session_id=? AND state IN ('queued','starting','sent') LIMIT 1").get(target.sessionId)){
        fail('BOT_GROUP_MEMBER_BUSY');
      }
      this.db.prepare('INSERT INTO room_removed_members VALUES (?,?,?)').run(roomId,botId,timestamp());
      if(room.defaultBotId===botId)this.db.prepare('UPDATE rooms SET default_bot_id=NULL WHERE id=?').run(roomId);
      const result=this.room(roomId);
      this.db.prepare('INSERT INTO room_member_removal_operations VALUES (?,?,?,?,?)').run(operationId,roomId,botId,JSON.stringify(result),timestamp());
      return {room:result,removed:target,replayed:false};
    });
  }

  dissolve({operationId,roomId,expectedName=null},validate){
    return this.write(()=>{
      const prior=this.db.prepare('SELECT room_id,name,expected_name,result_json FROM room_dissolve_operations WHERE operation_id=?').get(operationId);
      if(prior){
        if(prior.room_id!==roomId||(prior.expected_name??null)!==(expectedName??null))fail('BOT_GROUP_CONFLICT');
        return {...JSON.parse(prior.result_json),sessionIds:[],replayed:true};
      }
      const room=this.room(roomId);if(!room)fail('BOT_GROUP_NOT_FOUND');
      if(expectedName!==null&&room.name!==expectedName)fail('BOT_GROUP_CONFLICT');
      const all=this.allMembers(roomId);
      validate?.(room,all);
      if(this.db.prepare("SELECT 1 FROM replies r JOIN posts p ON p.seq=r.post_seq WHERE p.room_id=? AND r.state IN ('queued','starting','sent') LIMIT 1").get(roomId)){
        fail('BOT_GROUP_BUSY');
      }
      this.db.prepare('DELETE FROM replies WHERE post_seq IN (SELECT seq FROM posts WHERE room_id=?)').run(roomId);
      this.db.prepare('DELETE FROM post_context WHERE post_seq IN (SELECT seq FROM posts WHERE room_id=?)').run(roomId);
      this.db.prepare('DELETE FROM posts WHERE room_id=?').run(roomId);
      this.db.prepare('DELETE FROM room_name_operations WHERE room_id=?').run(roomId);
      this.db.prepare('DELETE FROM room_member_operations WHERE room_id=?').run(roomId);
      this.db.prepare('DELETE FROM room_creation_operations WHERE room_id=?').run(roomId);
      this.db.prepare('DELETE FROM room_removed_members WHERE room_id=?').run(roomId);
      this.db.prepare('DELETE FROM room_member_removal_operations WHERE room_id=?').run(roomId);
      this.db.prepare('DELETE FROM members WHERE room_id=?').run(roomId);
      this.db.prepare('DELETE FROM rooms WHERE id=?').run(roomId);
      const result={dissolved:true,roomId,name:room.name};
      this.db.prepare('INSERT INTO room_dissolve_operations VALUES (?,?,?,?,?,?)').run(operationId,roomId,room.name,expectedName,JSON.stringify(result),timestamp());
      return {...result,sessionIds:all.map(m=>m.sessionId),replayed:false};
    });
  }

  post({id, roomId, text, botIds, taskId=null, attachments=[], requestAttachments=[]}, route) {
    return this.write(() => {
      const explicit = JSON.stringify(botIds);
      const existing = this.db.prepare(`SELECT id, seq, room_id AS roomId, text, explicit_bot_ids AS explicit
        FROM posts WHERE id=?`).get(id);
      if (existing) {
        const context=this.postContext(existing.seq);
        if (existing.roomId !== roomId || existing.text !== text || existing.explicit !== explicit) fail('BOT_GROUP_CONFLICT');
        if(context.taskId!==taskId||JSON.stringify(context.requestAttachments)!==JSON.stringify(requestAttachments))fail('BOT_GROUP_CONFLICT');
        return {id, seq:existing.seq};
      }
      const targets = route();
      const result = this.db.prepare('INSERT INTO posts (id, room_id, text, explicit_bot_ids, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, roomId, text, explicit, timestamp());
      const seq = Number(result.lastInsertRowid);
      if(taskId||attachments.length)this.db.prepare('INSERT INTO post_context VALUES (?, ?, ?, ?)')
        .run(seq,taskId,JSON.stringify(attachments),JSON.stringify(requestAttachments));
      const add = this.db.prepare('INSERT INTO replies VALUES (?, ?, ?, ?, NULL, NULL, ?)');
      for (const target of targets) add.run(randomUUID(), seq, target.sessionId, 'queued', timestamp());
      return {id, seq};
    });
  }

  posts(roomId, {before = Number.MAX_SAFE_INTEGER, limit = 50} = {}) {
    const posts = this.db.prepare(`SELECT id, seq, text, created_at AS createdAt FROM posts
      WHERE room_id=? AND seq<? ORDER BY seq DESC LIMIT ?`).all(roomId, before, limit).reverse();
    return this.withReplies(posts);
  }

  withReplies(posts) {
    const loadReplies = this.db.prepare(`SELECT r.id, m.bot_id AS botId, r.session_id AS sessionId,
      r.state, r.text, r.reason, r.updated_at AS updatedAt FROM replies r JOIN members m USING (session_id)
      WHERE post_seq=? ORDER BY m.position`);
    return posts.map(post => {const context=this.postContext(post.seq);return {...post,
      ...(context.taskId?{taskId:context.taskId}:{}),...(context.attachments.length?{attachments:context.attachments}:{}),replies:loadReplies.all(post.seq)};});
  }

  postContext(seq) {
    const row=this.db.prepare('SELECT task_id, attachments, request_attachments FROM post_context WHERE post_seq=?').get(seq);
    return {taskId:row?.task_id??null,attachments:JSON.parse(row?.attachments??'[]'),requestAttachments:JSON.parse(row?.request_attachments??'[]')};
  }
  hasPost(id){return !!this.db.prepare('SELECT 1 FROM posts WHERE id=?').get(id);}
  postById(roomId,id){const row=this.db.prepare('SELECT id,seq,text,created_at AS createdAt FROM posts WHERE room_id=? AND id=?').get(roomId,id);return row?this.withReplies([row])[0]:null;}

  reply(roomId,id) {
    return this.db.prepare(`SELECT r.id,r.state,r.session_id AS sessionId,p.seq AS postSeq,m.bot_id AS botId
      FROM replies r JOIN posts p ON p.seq=r.post_seq JOIN members m USING(session_id)
      WHERE p.room_id=? AND r.id=?`).get(roomId,id);
  }

  history(roomId, {before = Number.MAX_SAFE_INTEGER, recentFrom, terms, references}) {
    if (!terms.length && !references.length) return [];
    const matches = this.db.prepare(`WITH needles AS (SELECT value AS term FROM json_each(?)),
      refs AS (SELECT value AS seq FROM json_each(?)),
      ranked AS (
        SELECT p.id, p.seq, p.text, p.created_at AS createdAt,
          p.seq IN (SELECT seq FROM refs) AS requested,
          CASE WHEN p.seq < ? THEN (SELECT count(*) FROM needles n WHERE
            instr(lower(p.text), n.term) > 0 OR EXISTS (
              SELECT 1 FROM replies r WHERE r.post_seq=p.seq AND r.state='completed' AND instr(lower(r.text),n.term) > 0
            )) ELSE 0 END AS score
        FROM posts p WHERE p.room_id=? AND p.seq<?
      )
      SELECT id, seq, text, createdAt FROM ranked WHERE requested OR score>0 ORDER BY requested DESC, score DESC, seq DESC LIMIT 4`)
      .all(JSON.stringify(terms), JSON.stringify(references), recentFrom, roomId, before);
    return this.withReplies(matches.sort((a,b) => a.seq-b.seq));
  }

  postText(roomId, seq) {
    return this.db.prepare('SELECT text FROM posts WHERE room_id=? AND seq=?').get(roomId, seq)?.text ?? '';
  }

  activeSeq(sessionId) {
    return this.db.prepare(`SELECT post_seq AS seq FROM replies WHERE session_id=?
      AND state IN ('starting', 'sent') ORDER BY post_seq LIMIT 1`).get(sessionId)?.seq;
  }

  pending() {
    return this.db.prepare(`SELECT r.id, r.post_seq AS postSeq, r.session_id AS sessionId,
      r.state, m.bot_id AS botId, p.text FROM replies r JOIN members m USING (session_id)
      JOIN posts p ON p.seq=r.post_seq WHERE r.state IN ('queued', 'starting', 'sent')
      ORDER BY r.post_seq, m.position`).all();
  }

  transition(id, from, to, {text=null, reason=null}={}) {
    return this.db.prepare('UPDATE replies SET state=?, text=?, reason=?, updated_at=? WHERE id=? AND state=?')
      .run(to, text, reason, timestamp(), id, from).changes === 1;
  }

  close() { this.db.close(); }
}

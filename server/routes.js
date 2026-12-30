import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import express from 'express';
import { cookieOptions, deviceName, login, requestCode, sessionFrom, verifyCode } from './auth.js';
import { config } from './config.js';
import { all, get, run, tx } from './db.js';
import { hub } from './hub.js';
import { subscribe, vapidPublicKey } from './push.js';
import { fail, hashPin, checkPin, limit, need, parsePhone, str, token } from './util.js';
import * as core from './core.js';
import { leaveChatCalls } from './calls.js';

export const api = express.Router();
api.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  // Cabeçalho próprio: um site de fora não consegue enviá-lo sem CORS (proteção contra CSRF).
  if (req.method !== 'GET' && !req.get('x-mss')) return res.status(403).json({ error: 'Requisição recusada' });
  next();
});
const json = express.json({ limit: '1mb' });
api.use((req, res, next) => (req.path === '/files' ? next() : json(req, res, next)));

/* ---------- acesso ---------- */
api.post('/auth/code', async (req, res) => res.json(await requestCode(parsePhone(req.body?.phone), req.ip)));
api.post('/auth/login', (req, res) => {
  const { phone, code, pin } = req.body ?? {};
  const r = login({ phone: parsePhone(phone), code, pin, device: deviceName(req.get('user-agent')) });
  if (r.needPin) return res.json(r);
  res.cookie('mss', r.token, cookieOptions(req)).json({ ok: true });
});

api.use((req, res, next) => {
  req.session = sessionFrom(req.headers.cookie);
  if (!req.session) return res.status(401).json({ error: 'Entre com seu número' });
  req.uid = req.session.user_id;
  next();
});

const refreshMe = (uid) => hub.send(uid, 'me', { me: core.meView(uid) });

api.post('/auth/logout', (req, res) => {
  run('DELETE FROM sessions WHERE id=?', req.session.id);
  hub.closeSession(req.session.id);
  res.clearCookie('mss', { path: '/' }).json({ ok: true });
});
api.get('/sessions', (req, res) =>
  res.json(all('SELECT id, device, created_at AS createdAt, used_at AS usedAt FROM sessions WHERE user_id=? ORDER BY used_at DESC', req.uid).map((s) => ({ ...s, current: s.id === req.session.id }))));
api.delete('/sessions/:id', (req, res) => {
  const { changes } = run('DELETE FROM sessions WHERE id=? AND user_id=?', Number(req.params.id), req.uid);
  if (changes) hub.closeSession(Number(req.params.id));
  res.json({ ok: true });
});

api.get('/bootstrap', (req, res) => {
  core.markDelivered(req.uid);
  const chats = core.listChats(req.uid);
  const statuses = core.listStatuses(req.uid);
  const contacts = all('SELECT c.phone, c.name, u.id AS userId FROM contacts c LEFT JOIN users u ON u.phone=c.phone AND u.deleted=0 WHERE c.owner=? ORDER BY c.name COLLATE NOCASE', req.uid);
  const blocked = all('SELECT blocked AS id FROM blocks WHERE user_id=?', req.uid).map((r) => r.id);
  const ids = [...chats.flatMap(core.chatPeople), ...contacts.map((c) => c.userId).filter(Boolean), ...statuses.flatMap((s) => [s.userId, ...(s.views ?? []).map((v) => v.userId)]), ...blocked, req.uid];
  res.json({ me: core.meView(req.uid), chats, statuses, contacts, users: core.usersView(ids, req.uid), iceServers: config.iceServers, vapidKey: vapidPublicKey, maxUpload: config.maxUpload });
});
api.post('/delivered', (req, res) => {
  core.markDelivered(req.uid);
  res.json({ ok: true });
});

/* ---------- perfil ---------- */
function avatarFile(uid, id) {
  if (!id) return null;
  const f = get('SELECT * FROM files WHERE id=? AND owner=?', String(id), uid);
  need(f && /^image\/(png|jpeg|webp|gif)$/.test(f.mime), 400, 'Foto inválida');
  run('UPDATE files SET avatar=1 WHERE id=?', f.id);
  return f.id;
}
api.patch('/me', (req, res) => {
  const b = req.body ?? {};
  if ('name' in b) run('UPDATE users SET name=? WHERE id=?', str(b.name, 50, { required: true, name: 'Nome' }), req.uid);
  if ('about' in b) run('UPDATE users SET about=? WHERE id=?', str(b.about, 140), req.uid);
  if ('avatar' in b) run('UPDATE users SET avatar=? WHERE id=?', avatarFile(req.uid, b.avatar), req.uid);
  if (b.privacy) {
    const p = core.privacyOf(core.getUser(req.uid));
    for (const k of ['lastSeen', 'photo', 'about', 'groups']) if (['all', 'contacts', 'none'].includes(b.privacy[k])) p[k] = b.privacy[k];
    if (typeof b.privacy.readReceipts === 'boolean') p.readReceipts = b.privacy.readReceipts;
    run('UPDATE users SET privacy=? WHERE id=?', JSON.stringify(p), req.uid);
  }
  refreshMe(req.uid);
  core.announceUser(req.uid);
  res.json(core.meView(req.uid));
});
api.put('/me/pin', (req, res) => {
  const { pin, current } = req.body ?? {};
  const u = core.getUser(req.uid);
  if (u.pin_hash) {
    limit(`pin:${u.id}`, 5, 3600_000, 'Muitos PINs errados. Tente em uma hora.');
    need(checkPin(current ?? '', u.pin_hash), 400, 'PIN atual incorreto');
  }
  if (pin) need(/^\d{6}$/.test(pin), 400, 'O PIN precisa ter 6 números');
  run('UPDATE users SET pin_hash=? WHERE id=?', pin ? hashPin(pin) : null, req.uid);
  refreshMe(req.uid);
  res.json({ ok: true });
});
api.post('/me/phone', (req, res) => {
  const phone = parsePhone(req.body?.phone);
  verifyCode(phone, req.body?.code);
  need(!core.userByPhone(phone), 409, 'Já existe uma conta com esse número');
  tx(() => {
    const old = core.getUser(req.uid).phone;
    run('DELETE FROM otps WHERE phone=?', phone);
    run('UPDATE users SET phone=? WHERE id=?', phone, req.uid);
    // Quem tinha o número antigo salvo passa a ter o novo.
    run('UPDATE OR IGNORE contacts SET phone=? WHERE phone=?', phone, old);
    run('DELETE FROM contacts WHERE phone=?', old);
  });
  refreshMe(req.uid);
  core.announceUser(req.uid);
  res.json(core.meView(req.uid));
});
api.delete('/me', (req, res) => {
  const u = core.getUser(req.uid);
  need(parsePhone(req.body?.phone) === u.phone, 400, 'O número não confere com o da sua conta');
  for (const { id } of all("SELECT c.id FROM chats c JOIN members m ON m.chat_id=c.id WHERE c.type='group' AND m.user_id=? AND m.left=0", req.uid)) {
    leaveChatCalls(id, req.uid);
    core.removeFromGroup(core.getChat(id), req.uid, req.uid);
  }
  const people = core.audience(req.uid);
  const sessions = all('SELECT id FROM sessions WHERE user_id=?', req.uid);
  tx(() => {
    run("UPDATE users SET phone=NULL, name='', about='', avatar=NULL, last_seen=NULL, pin_hash=NULL, privacy='{}', deleted=1 WHERE id=?", req.uid);
    for (const t of ['sessions', 'statuses', 'stickers', 'inbox', 'blocks', 'push_subs']) run(`DELETE FROM ${t} WHERE user_id=?`, req.uid);
    run('DELETE FROM contacts WHERE owner=?', req.uid);
  });
  for (const s of sessions) hub.closeSession(s.id);
  for (const p of people) if (p !== req.uid) hub.send(p, 'users', { users: [core.userView(req.uid, p)] });
  res.clearCookie('mss', { path: '/' }).json({ ok: true });
});

/* ---------- contatos ---------- */
api.post('/contacts', (req, res) => {
  const list = Array.isArray(req.body?.contacts) ? req.body.contacts.slice(0, 1000) : [req.body];
  limit(`contacts:${req.uid}`, 60, 3600_000);
  const saved = [];
  let skipped = 0;
  tx(() => {
    for (const c of list) {
      let phone;
      try {
        phone = parsePhone(c?.phone);
      } catch (e) {
        if (list.length === 1) throw e;
        skipped++;
        continue;
      }
      const name = str(c.name, 100, { required: list.length === 1, name: 'Nome' }) || phone;
      run('INSERT INTO contacts VALUES(?,?,?) ON CONFLICT DO UPDATE SET name=excluded.name', req.uid, phone, name);
      saved.push({ phone, name, userId: core.userByPhone(phone)?.id ?? null });
    }
  });
  const ids = saved.map((c) => c.userId).filter(Boolean);
  for (const id of ids) if (id !== req.uid) hub.send(id, 'users', { users: [core.userView(req.uid, id)] });
  hub.send(req.uid, 'contacts', { contacts: saved, users: core.usersView(ids, req.uid), statuses: core.listStatuses(req.uid) });
  res.json({ saved, skipped });
});
api.delete('/contacts/:phone', (req, res) => {
  run('DELETE FROM contacts WHERE owner=? AND phone=?', req.uid, req.params.phone);
  const u = core.userByPhone(req.params.phone);
  hub.send(req.uid, 'contacts', { removed: req.params.phone, contacts: [], users: u ? [core.userView(u.id, req.uid)] : [], statuses: core.listStatuses(req.uid) });
  res.json({ ok: true });
});
api.get('/lookup', (req, res) => {
  limit(`lookup:${req.uid}`, 100, 3600_000);
  const phone = parsePhone(req.query.phone);
  const u = core.userByPhone(phone);
  res.json({ phone, user: u ? core.userView(u.id, req.uid) : null });
});
api.put('/blocks/:id', (req, res) => {
  const id = Number(req.params.id);
  need(core.getUser(id) && id !== req.uid, 404, 'Pessoa não encontrada');
  if (req.body?.on) run('INSERT OR IGNORE INTO blocks VALUES(?,?)', req.uid, id);
  else run('DELETE FROM blocks WHERE user_id=? AND blocked=?', req.uid, id);
  hub.send(req.uid, 'users', { users: [core.userView(id, req.uid)] });
  hub.send(id, 'users', { users: [core.userView(req.uid, id)] });
  res.json({ ok: true });
});

/* ---------- arquivos ---------- */
const filePath = (id) => path.join(config.dataDir, 'files', id);
api.post('/files', async (req, res) => {
  limit(`files:${req.uid}`, 300, 3600_000);
  const tooBig = `Arquivo grande demais (limite de ${Math.round(config.maxUpload / 1048576)} MB)`;
  if (Number(req.get('content-length')) > config.maxUpload) fail(413, tooBig);
  const mime = (req.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : 'application/octet-stream';
  const id = token(18);
  let size = 0;
  const counter = new Transform({
    transform(chunk, _, cb) {
      size += chunk.length;
      cb(size > config.maxUpload ? Object.assign(new Error(tooBig), { tooBig }) : null, chunk);
    },
  });
  try {
    await pipeline(req, counter, fs.createWriteStream(filePath(id)));
  } catch (e) {
    fs.rmSync(filePath(id), { force: true });
    fail(e.tooBig ? 413 : 400, e.tooBig || 'O envio foi interrompido');
  }
  if (!size) {
    fs.rmSync(filePath(id), { force: true });
    fail(400, 'Arquivo vazio');
  }
  const name = String(req.query.name || 'arquivo').replace(/[\u0000-\u001f/\\]/g, '_').slice(0, 200);
  run('INSERT INTO files(id,owner,mime,size,name,created_at) VALUES(?,?,?,?,?,?)', id, req.uid, type, size, name, Date.now());
  res.json({ id, mime: type, size, name });
});
// Só estes tipos abrem dentro do app; o resto sempre é baixado (evita HTML/SVG malicioso rodar no nosso domínio).
const INLINE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/[\w.+-]+|audio\/[\w.+-]+)$/;
api.get('/files/:id', (req, res) => {
  const f = /^[\w-]+$/.test(req.params.id) && get('SELECT * FROM files WHERE id=?', req.params.id);
  need(f && core.canReadFile(req.uid, f), 404, 'Arquivo não encontrado');
  const inline = INLINE.test(f.mime) && !('download' in req.query);
  res.set({
    'Content-Type': inline || f.mime === 'application/pdf' ? f.mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, max-age=86400',
  });
  res.sendFile(f.id, { root: path.join(config.dataDir, 'files'), dotfiles: 'allow', cacheControl: false }, (e) => {
    if (e && !res.headersSent) res.status(404).json({ error: 'Arquivo não encontrado' });
  });
});

/* ---------- conversas ---------- */
const chatOut = (id, uid) => {
  const chat = core.chatView(id, uid);
  return { chat, users: core.usersView(core.chatPeople(chat), uid) };
};
api.post('/chats/direct', (req, res) => {
  const { userId, phone } = req.body ?? {};
  const other = userId ? core.getUser(Number(userId)) : core.userByPhone(parsePhone(phone));
  need(other && !other.deleted, 404, 'Esse número ainda não está no MyMSS');
  res.json(chatOut(core.directChat(req.uid, other.id).id, req.uid));
});
api.post('/chats/group', (req, res) => {
  limit(`groups:${req.uid}`, 30, 3600_000);
  const b = req.body ?? {};
  const name = str(b.name, 100, { required: true, name: 'Nome do grupo' });
  const members = Array.isArray(b.members) ? b.members.map(Number) : [];
  let id, refused;
  tx(() => {
    id = Number(run("INSERT INTO chats(type,name,avatar,created_by,created_at,invite) VALUES('group',?,?,?,?,?)", name, avatarFile(req.uid, b.avatar), req.uid, Date.now(), core.newInvite()).lastInsertRowid);
    run("INSERT INTO members(chat_id,user_id,role,joined_at) VALUES(?,?,'admin',?)", id, req.uid, Date.now());
    ({ refused } = core.addToGroup(core.getChat(id), req.uid, members));
  });
  core.announceChat(id);
  core.systemMessage(core.getChat(id), req.uid, 'created', { name });
  res.json({ ...chatOut(id, req.uid), refused });
});
api.get('/chats/:id', (req, res) => {
  core.access(req.params.id, req.uid);
  res.json(chatOut(Number(req.params.id), req.uid));
});
api.patch('/chats/:id', (req, res) => {
  const b = req.body ?? {};
  const { chat, m } = core.access(req.params.id, req.uid, { active: true });
  const admin = m.role === 'admin';
  const group = () => need(chat.type === 'group', 400, 'Só vale para grupos');
  const canEdit = () => { group(); need(admin || !chat.admins_edit, 403, 'Só admins podem editar os dados do grupo'); };
  const set = (col, v) => run(`UPDATE chats SET ${col}=? WHERE id=?`, v, chat.id);
  if ('name' in b) {
    canEdit();
    const name = str(b.name, 100, { required: true, name: 'Nome do grupo' });
    set('name', name);
    core.systemMessage(chat, req.uid, 'renamed', { name });
  }
  if ('description' in b) { canEdit(); set('description', str(b.description, 1000)); core.systemMessage(chat, req.uid, 'description'); }
  if ('avatar' in b) { canEdit(); set('avatar', avatarFile(req.uid, b.avatar)); core.systemMessage(chat, req.uid, 'photo'); }
  if ('disappear' in b) {
    need([0, 86400, 604800, 7776000].includes(b.disappear), 400, 'Duração inválida');
    need(chat.type === 'direct' || admin || !chat.admins_edit, 403, 'Só admins podem mudar isso');
    set('disappear', b.disappear);
    core.systemMessage(chat, req.uid, 'disappear', { secs: b.disappear });
  }
  for (const [k, col] of [['adminsSend', 'admins_send'], ['adminsEdit', 'admins_edit']]) {
    if (k in b) { group(); need(admin, 403, 'Só admins podem mudar isso'); set(col, +!!b[k]); core.systemMessage(chat, req.uid, k, { on: !!b[k] }); }
  }
  if (b.resetInvite) { group(); need(admin, 403, 'Só admins podem mudar isso'); set('invite', core.newInvite()); }
  core.announceChat(chat.id);
  res.json({ ok: true });
});
/** Preferências que valem só para quem pediu. */
api.patch('/chats/:id/mine', (req, res) => {
  const b = req.body ?? {};
  const { chat } = core.access(req.params.id, req.uid);
  const set = (col, v) => run(`UPDATE members SET ${col}=? WHERE chat_id=? AND user_id=?`, v, chat.id, req.uid);
  if ('pinned' in b) {
    if (b.pinned) need(get('SELECT count(*) n FROM members WHERE user_id=? AND pinned>0 AND gone=0', req.uid).n < 5, 400, 'Dá para fixar até 5 conversas');
    set('pinned', b.pinned ? Date.now() : 0);
  }
  if ('archived' in b) set('archived', +!!b.archived);
  if ('mutedUntil' in b) set('muted_until', Math.max(0, Math.min(Number(b.mutedUntil) || 0, 8.64e15)));
  if ('markedUnread' in b) set('marked_unread', +!!b.markedUnread);
  core.announceChat(chat.id, [req.uid]);
  res.json({ ok: true });
});
api.post('/chats/:id/clear', (req, res) => {
  const { chat, m } = core.access(req.params.id, req.uid);
  const remove = !!req.body?.remove;
  if (remove && chat.type === 'group') need(m.left, 400, 'Saia do grupo antes de apagar a conversa');
  tx(() => {
    run('UPDATE inbox SET hidden=1, starred=0, read_at=coalesce(read_at,?) WHERE user_id=? AND chat_id=?', Date.now(), req.uid, chat.id);
    if (remove) run('UPDATE members SET pinned=0, archived=0, marked_unread=0, gone=? WHERE chat_id=? AND user_id=?', +(chat.type === 'group'), chat.id, req.uid);
  });
  hub.send(req.uid, 'chat:cleared', { chatId: chat.id, removed: remove });
  res.json({ ok: true });
});
api.post('/chats/:id/read', (req, res) => {
  core.markRead(req.params.id, req.uid, req.body?.upTo);
  res.json({ ok: true });
});

/* membros */
const groupAccess = (req, opts) => {
  const r = core.access(req.params.id, req.uid, opts);
  need(r.chat.type === 'group', 400, 'Só vale para grupos');
  return r;
};
api.post('/chats/:id/members', (req, res) => {
  const { chat } = groupAccess(req, { admin: true });
  const { added, refused } = core.addToGroup(chat, req.uid, (req.body?.ids ?? []).map(Number));
  if (added.length) {
    core.announceChat(chat.id);
    core.systemMessage(chat, req.uid, 'added', { targets: added });
  }
  res.json({ added, refused });
});
api.patch('/chats/:id/members/:uid', (req, res) => {
  const { chat } = groupAccess(req, { admin: true });
  const id = Number(req.params.uid);
  const role = req.body?.role === 'admin' ? 'admin' : 'member';
  const m = core.memberOf(chat.id, id);
  need(m && !m.left, 404, 'Essa pessoa não está no grupo');
  if (m.role !== role) {
    if (role === 'member') need(get("SELECT count(*) n FROM members WHERE chat_id=? AND left=0 AND role='admin'", chat.id).n > 1, 400, 'O grupo precisa de pelo menos um admin');
    run('UPDATE members SET role=? WHERE chat_id=? AND user_id=?', role, chat.id, id);
    core.systemMessage(chat, req.uid, role === 'admin' ? 'promoted' : 'demoted', { targets: [id] });
    core.announceChat(chat.id);
  }
  res.json({ ok: true });
});
api.delete('/chats/:id/members/:uid', (req, res) => {
  const id = Number(req.params.uid);
  const { chat } = groupAccess(req, id === req.uid ? { active: true } : { admin: true });
  core.removeFromGroup(chat, req.uid, id);
  leaveChatCalls(chat.id, id);
  res.json({ ok: true });
});
const byInvite = (code) => get("SELECT * FROM chats WHERE invite=? AND type='group'", String(code)) ?? fail(404, 'Convite inválido ou cancelado');
api.get('/invite/:code', (req, res) => {
  limit(`invite:${req.uid}`, 60, 3600_000);
  const c = byInvite(req.params.code);
  const m = core.memberOf(c.id, req.uid);
  res.json({ id: c.id, name: c.name, description: c.description, avatar: c.avatar, count: core.activeMembers(c.id).length, joined: !!m && !m.left });
});
api.post('/invite/:code', (req, res) => {
  const c = byInvite(req.params.code);
  if (core.addToGroup(c, req.uid, [req.uid]).added.length) {
    core.announceChat(c.id);
    core.systemMessage(c, req.uid, 'joined');
  }
  res.json(chatOut(c.id, req.uid));
});

/* ---------- mensagens ---------- */
const people = (msgs) => msgs.flatMap((m) => [m.senderId, ...(m.reply?.senderId ? [m.reply.senderId] : []), ...(m.meta.targets ?? []), ...(m.meta.mentions ?? []), ...m.reactions.map((r) => r.userId), ...(m.votes ?? []).map((v) => v.userId)]);
const msgsOut = (rows, uid) => {
  const messages = rows.map((m) => core.messageView(m, uid));
  return { messages, users: core.usersView(people(messages), uid) };
};
const FROM = 'FROM messages m JOIN inbox i ON i.msg_id=m.id AND i.chat_id=m.chat_id WHERE i.user_id=? AND i.hidden=0';
const intq = (v) => Math.trunc(Number(v)) || 0;

api.get('/chats/:id/messages', (req, res) => {
  const { chat } = core.access(req.params.id, req.uid);
  const n = 50;
  const { before, after, around } = req.query;
  const base = `SELECT m.* ${FROM} AND i.chat_id=?`;
  const older = (id, k) => all(`${base} AND i.msg_id<? ORDER BY i.msg_id DESC LIMIT ?`, req.uid, chat.id, id, k).reverse();
  const newer = (id, k) => all(`${base} AND i.msg_id>? ORDER BY i.msg_id LIMIT ?`, req.uid, chat.id, id, k);
  let rows;
  if (around) rows = [...older(intq(around) + 1, n / 2), ...newer(intq(around), n / 2)];
  else if (after) rows = newer(intq(after), n);
  else rows = older(before ? intq(before) : Number.MAX_SAFE_INTEGER, n);
  const first = rows[0]?.id;
  const last = rows.at(-1)?.id;
  res.json({ ...msgsOut(rows, req.uid), more: !!first && older(first, 1).length > 0, newer: !!last && newer(last, 1).length > 0 });
});
api.post('/chats/:id/messages', (req, res) => {
  limit(`send:${req.uid}`, 120, 60_000, 'Você está enviando rápido demais. Aguarde um pouco.');
  const b = req.body ?? {};
  let statusReply;
  if (b.statusId) {
    const s = get('SELECT * FROM statuses WHERE id=? AND expires_at>?', intq(b.statusId), Date.now());
    need(s && core.canSeeStatus(req.uid, s) && core.chatView(intq(req.params.id), req.uid)?.peerId === s.user_id, 404, 'Este status não está mais disponível');
    statusReply = { userId: s.user_id, type: s.type, text: s.text.slice(0, 200) };
  }
  res.json(core.sendMessage(req.params.id, req.uid, b, { statusReply }));
});
api.post('/forward', (req, res) => {
  const { ids, chatIds } = req.body ?? {};
  need(Array.isArray(ids) && Array.isArray(chatIds) && ids.length && chatIds.length, 400, 'Escolha mensagens e conversas');
  need(ids.length <= 30 && chatIds.length <= 20, 400, 'Encaminhe até 30 mensagens para até 20 conversas por vez');
  limit(`fwd:${req.uid}`, 20, 60_000);
  const rows = [...ids].map(Number).sort((a, b) => a - b).map((id) => core.seeMessage(id, req.uid));
  for (const m of rows) need(!m.deleted && !m.view_once && !['system', 'call'].includes(m.type), 400, 'Uma das mensagens não pode ser encaminhada');
  const errors = new Set();
  let sent = 0;
  for (const c of new Set(chatIds.map(Number))) {
    for (const m of rows) {
      const { mentions, status, ...meta } = JSON.parse(m.meta);
      const text = m.text.replace(/@\[(\d+)\]/g, (_, id) => '@' + (core.getUser(Number(id))?.name || 'alguém'));
      try {
        core.sendMessage(c, req.uid, { type: m.type, text, meta, media: m.media }, { forwarded: true });
        sent++;
      } catch (e) {
        if (!e.status) throw e;
        errors.add(e.message);
      }
    }
  }
  if (!sent) fail(400, [...errors][0] || 'Nada foi encaminhado');
  res.json({ sent, errors: [...errors] });
});

const msg = (req) => {
  const m = core.seeMessage(req.params.id, req.uid);
  need(!m.deleted, 400, 'Esta mensagem foi apagada');
  return m;
};
const EDIT_WINDOW = 15 * 60_000;
const DELETE_WINDOW = 60 * 3600_000;
api.patch('/messages/:id', (req, res) => {
  const m = msg(req);
  need(m.sender_id === req.uid && ['text', 'image', 'video', 'document'].includes(m.type) && !m.view_once, 403, 'Não dá para editar esta mensagem');
  need(Date.now() - m.created_at < EDIT_WINDOW, 400, 'Só dá para editar até 15 minutos depois do envio');
  core.access(m.chat_id, req.uid, { active: true });
  const text = str(req.body?.text, 10_000, { required: m.type === 'text', name: 'Mensagem' });
  if (text !== m.text) {
    const active = new Set(core.activeMembers(m.chat_id));
    const mentions = [...new Set([...text.matchAll(/@\[(\d+)\]/g)].map((x) => Number(x[1])))].filter((id) => active.has(id));
    run('UPDATE messages SET text=?, meta=?, edited_at=? WHERE id=?', text, JSON.stringify({ ...JSON.parse(m.meta), mentions }), Date.now(), m.id);
    core.announceMessage(m.id);
  }
  res.json({ ok: true });
});
api.post('/messages/delete', (req, res) => {
  const { ids, forAll } = req.body ?? {};
  need(Array.isArray(ids) && ids.length && ids.length <= 200, 400, 'Escolha as mensagens');
  const rows = ids.map((id) => core.seeMessage(id, req.uid));
  if (forAll) {
    for (const m of rows) {
      const { chat, m: member } = core.access(m.chat_id, req.uid, { active: true });
      const own = m.sender_id === req.uid && Date.now() - m.created_at < DELETE_WINDOW;
      need(!['system', 'call'].includes(m.type) && (own || (chat.type === 'group' && member.role === 'admin')), 403, 'Não dá mais para apagar para todos');
    }
    for (const m of rows) if (!m.deleted) core.deleteForAll(m);
  } else {
    const chats = new Map();
    for (const m of rows) {
      run('UPDATE inbox SET hidden=1, starred=0, read_at=coalesce(read_at,?) WHERE user_id=? AND chat_id=? AND msg_id=?', Date.now(), req.uid, m.chat_id, m.id);
      chats.set(m.chat_id, [...(chats.get(m.chat_id) ?? []), m.id]);
    }
    for (const [chatId, gone] of chats) hub.send(req.uid, 'message:gone', { chatId, ids: gone, chat: core.chatView(chatId, req.uid) });
  }
  res.json({ ok: true });
});
api.put('/messages/:id/reaction', (req, res) => {
  const m = msg(req);
  need(!['system', 'call'].includes(m.type), 400, 'Não dá para reagir a isso');
  core.access(m.chat_id, req.uid, { active: true });
  const emoji = str(req.body?.emoji, 16);
  need(!emoji || /^[\p{Emoji}\p{Emoji_Component}\p{Extended_Pictographic}]+$/u.test(emoji), 400, 'Emoji inválido');
  if (emoji) run('INSERT OR REPLACE INTO reactions VALUES(?,?,?)', m.id, req.uid, emoji);
  else run('DELETE FROM reactions WHERE msg_id=? AND user_id=?', m.id, req.uid);
  core.announceMessage(m.id);
  res.json({ ok: true });
});
api.put('/messages/:id/star', (req, res) => {
  const m = msg(req);
  run('UPDATE inbox SET starred=? WHERE user_id=? AND chat_id=? AND msg_id=?', +!!req.body?.on, req.uid, m.chat_id, m.id);
  core.announceMessage(m.id, [req.uid]);
  res.json({ ok: true });
});
api.put('/messages/:id/pin', (req, res) => {
  const m = msg(req);
  const { chat, m: member } = core.access(m.chat_id, req.uid, { active: true });
  need(!m.view_once && !['system', 'call'].includes(m.type), 400, 'Não dá para fixar isso');
  need(chat.type === 'direct' || member.role === 'admin' || !chat.admins_edit, 403, 'Só admins podem fixar mensagens');
  const secs = [86400, 604800, 2592000].includes(req.body?.secs) ? req.body.secs : 0;
  run('UPDATE messages SET pinned=? WHERE id=?', secs ? Date.now() + secs * 1000 : 0, m.id);
  core.announceMessage(m.id);
  if (secs) core.systemMessage(chat, req.uid, 'pinned');
  core.announceChat(chat.id);
  res.json({ ok: true });
});
api.put('/messages/:id/vote', (req, res) => {
  const m = msg(req);
  need(m.type === 'poll', 400, 'Isso não é uma enquete');
  core.access(m.chat_id, req.uid, { active: true });
  const meta = JSON.parse(m.meta);
  const opts = [...new Set(Array.isArray(req.body?.options) ? req.body.options : [])];
  need(opts.every((o) => Number.isInteger(o) && o >= 0 && o < meta.options.length) && (meta.multi || opts.length <= 1), 400, 'Voto inválido');
  tx(() => {
    run('DELETE FROM votes WHERE msg_id=? AND user_id=?', m.id, req.uid);
    for (const o of opts) run('INSERT INTO votes VALUES(?,?,?)', m.id, req.uid, o);
  });
  core.announceMessage(m.id);
  res.json({ ok: true });
});
/** Abre a mídia de visualização única: funciona uma vez só. */
api.post('/messages/:id/open', (req, res) => {
  const m = msg(req);
  need(m.view_once && m.sender_id !== req.uid, 400, 'Não dá para abrir');
  need(m.media, 410, 'Esta mídia expirou');
  const { changes } = run('UPDATE inbox SET viewed_at=? WHERE user_id=? AND chat_id=? AND msg_id=? AND viewed_at IS NULL', Date.now(), req.uid, m.chat_id, m.id);
  need(changes, 410, 'Esta mídia já foi aberta');
  core.announceMessage(m.id, [req.uid, m.sender_id]);
  res.json(get('SELECT id, mime, size, name FROM files WHERE id=?', m.media));
});
api.get('/messages/:id/info', (req, res) => {
  const m = msg(req);
  need(m.sender_id === req.uid, 403, 'Só quem enviou vê estes dados');
  const rows = all('SELECT user_id AS userId, delivered_at AS deliveredAt, CASE WHEN read_public THEN read_at END AS readAt FROM inbox WHERE msg_id=? AND user_id<>?', m.id, req.uid);
  res.json({ rows, users: core.usersView(rows.map((r) => r.userId), req.uid) });
});
const like = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
api.get('/search', (req, res) => {
  const q = str(req.query.q, 100);
  const chatId = intq(req.query.chat);
  if (q.length < 2) return res.json({ messages: [], users: [] });
  res.json(msgsOut(all(`SELECT m.* ${FROM} AND m.deleted=0 AND m.type NOT IN('system','call') AND m.text LIKE ? ESCAPE '\\' ${chatId ? 'AND i.chat_id=' + chatId : ''} ORDER BY m.id DESC LIMIT 60`, req.uid, like(q)), req.uid));
});
api.get('/starred', (req, res) => res.json(msgsOut(all(`SELECT m.* ${FROM} AND i.starred=1 AND m.deleted=0 ORDER BY m.id DESC LIMIT 200`, req.uid), req.uid)));
api.get('/calls', (req, res) => res.json(msgsOut(all(`SELECT m.* ${FROM} AND m.type='call' ORDER BY m.id DESC LIMIT 100`, req.uid), req.uid)));
api.get('/chats/:id/gallery', (req, res) => {
  const { chat } = core.access(req.params.id, req.uid);
  const what = { media: "m.type IN('image','video')", docs: "m.type='document'", links: "m.text LIKE '%http%://%'" }[req.query.kind] ?? "m.type IN('image','video')";
  res.json(msgsOut(all(`SELECT m.* ${FROM} AND i.chat_id=? AND m.deleted=0 AND m.view_once=0 AND ${what} ORDER BY m.id DESC LIMIT 200`, req.uid, chat.id), req.uid));
});

/* ---------- figurinhas ---------- */
api.get('/stickers', (req, res) => res.json(all('SELECT f.id, f.mime FROM stickers s JOIN files f ON f.id=s.file WHERE s.user_id=? ORDER BY s.at DESC', req.uid)));
api.put('/stickers/:id', (req, res) => {
  const f = get('SELECT * FROM files WHERE id=?', req.params.id);
  need(f && core.canReadFile(req.uid, f) && /^image\//.test(f.mime), 404, 'Figurinha não encontrada');
  if (req.body?.on) run('INSERT OR IGNORE INTO stickers VALUES(?,?,?)', req.uid, f.id, Date.now());
  else run('DELETE FROM stickers WHERE user_id=? AND file=?', req.uid, f.id);
  res.json({ ok: true });
});

/* ---------- status ---------- */
api.post('/statuses', (req, res) => {
  limit(`status:${req.uid}`, 60, 3600_000);
  const b = req.body ?? {};
  const type = ['text', 'image', 'video'].includes(b.type) ? b.type : fail(400, 'Tipo inválido');
  const text = str(b.text, 700, { required: type === 'text', name: 'Texto' });
  let media = null;
  if (type !== 'text') {
    const f = get('SELECT * FROM files WHERE id=? AND owner=?', String(b.media ?? ''), req.uid);
    need(f?.mime.startsWith(type + '/'), 400, 'Arquivo inválido');
    media = f.id;
  }
  const now = Date.now();
  const id = Number(run('INSERT INTO statuses(user_id,type,text,bg,media,created_at,expires_at) VALUES(?,?,?,?,?,?,?)', req.uid, type, text, /^#[0-9a-f]{6}$/i.test(b.bg) ? b.bg : null, media, now, now + core.STATUS_TTL).lastInsertRowid);
  const s = get('SELECT * FROM statuses WHERE id=?', id);
  for (const u of core.statusAudience(s)) hub.send(u, 'status', { status: core.statusView(s, u), users: [core.userView(req.uid, u)] });
  res.json(core.statusView(s, req.uid));
});
api.post('/statuses/:id/view', (req, res) => {
  const s = get('SELECT * FROM statuses WHERE id=? AND expires_at>?', intq(req.params.id), Date.now());
  need(s && core.canSeeStatus(req.uid, s), 404, 'Status não encontrado');
  if (s.user_id !== req.uid && core.privacyOf(core.getUser(req.uid)).readReceipts) {
    if (run('INSERT OR IGNORE INTO status_views VALUES(?,?,?)', s.id, req.uid, Date.now()).changes) {
      hub.send(s.user_id, 'status', { status: core.statusView(s, s.user_id), users: [core.userView(req.uid, s.user_id)] });
    }
  }
  res.json({ ok: true });
});
api.delete('/statuses/:id', (req, res) => {
  const s = get('SELECT * FROM statuses WHERE id=? AND user_id=?', intq(req.params.id), req.uid);
  need(s, 404, 'Status não encontrado');
  const to = core.statusAudience(s);
  run('DELETE FROM statuses WHERE id=?', s.id);
  for (const u of to) hub.send(u, 'status:gone', { id: s.id });
  res.json({ ok: true });
});

/* ---------- push ---------- */
api.post('/push', (req, res) => {
  subscribe(req.session, req.body);
  res.json({ ok: true });
});

api.use((req, res) => res.status(404).json({ error: 'Não encontrado' }));

/** Apaga do disco arquivos que nada mais usa (com folga para envios em andamento). */
export function sweepFiles(minAge = 3600_000) {
  // Mídia de visualização única some do servidor depois que todos abriram, ou após 14 dias.
  run(`UPDATE messages SET media=NULL WHERE view_once=1 AND media IS NOT NULL AND (created_at<? OR NOT EXISTS(
       SELECT 1 FROM inbox i WHERE i.msg_id=messages.id AND i.user_id<>messages.sender_id AND (i.viewed_at IS NULL OR i.viewed_at>?)))`,
    Date.now() - 14 * 86400_000, Date.now() - 10 * 60_000);
  const old = all(
    `SELECT id FROM files f WHERE created_at<? AND NOT EXISTS(SELECT 1 FROM messages WHERE media=f.id) AND NOT EXISTS(SELECT 1 FROM statuses WHERE media=f.id)
     AND NOT EXISTS(SELECT 1 FROM stickers WHERE file=f.id) AND NOT EXISTS(SELECT 1 FROM users WHERE avatar=f.id) AND NOT EXISTS(SELECT 1 FROM chats WHERE avatar=f.id)`, Date.now() - minAge);
  for (const f of old) {
    run('DELETE FROM files WHERE id=?', f.id);
    fs.rmSync(filePath(f.id), { force: true });
  }
}

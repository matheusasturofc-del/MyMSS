// Cópia local das conversas e a forma como a tela as enxerga.
import fs from 'node:fs';
import path from 'node:path';
import { isJidGroup, isLidUser, isPnUser, jidDecode, jidNormalizedUser } from 'baileys';
import * as cloud from './cloud.js';
import { config } from './config.js';
import { all, get, run, setting, tx } from './db.js';
import { hub } from './hub.js';
import { fail } from './util.js';

/* ---------- pessoas ---------- */
export const presence = new Map(); // id -> {online, lastSeen}
export const myId = () => Number(setting('me')) || null;
export const getPerson = (id) => get('SELECT * FROM people WHERE id=?', id);
const phoneOf = (pn) => (pn ? '+' + pn.split('@')[0] : null);

/** Junta duas fichas quando descobrimos que o número e o código interno são da mesma pessoa. */
function merge(keep, drop) {
  for (const t of ['members', 'reactions', 'votes', 'receipts']) {
    run(`UPDATE OR IGNORE ${t} SET user_id=? WHERE user_id=?`, keep.id, drop.id);
    run(`DELETE FROM ${t} WHERE user_id=?`, drop.id);
  }
  run('UPDATE statuses SET user_id=? WHERE user_id=?', keep.id, drop.id);
  run('UPDATE messages SET sender_id=? WHERE sender_id=?', keep.id, drop.id);
  run('UPDATE messages SET text=replace(text,?,?) WHERE text LIKE ?', `@[${drop.id}]`, `@[${keep.id}]`, `%@[${drop.id}]%`);
  const a = get('SELECT * FROM chats WHERE peer=?', keep.id);
  const b = get('SELECT * FROM chats WHERE peer=?', drop.id);
  if (a && b) {
    run('UPDATE OR IGNORE messages SET chat_id=? WHERE chat_id=?', a.id, b.id);
    run('UPDATE chats SET unread=unread+?, pinned=max(pinned,?), muted_until=max(muted_until,?) WHERE id=?', b.unread, b.pinned, b.muted_until, a.id);
    run('DELETE FROM chats WHERE id=?', b.id);
    hub.send('chat:gone', { chatId: b.id });
  } else if (b) run('UPDATE chats SET peer=? WHERE id=?', keep.id, b.id);
  if (myId() === drop.id) run("UPDATE settings SET v=? WHERE k='me'", String(keep.id));
  run('DELETE FROM people WHERE id=?', drop.id);
  run('UPDATE people SET contact_name=coalesce(contact_name,?), name=CASE name WHEN \'\' THEN ? ELSE name END, avatar=coalesce(avatar,?), blocked=max(blocked,?) WHERE id=?',
    drop.contact_name, drop.name, drop.avatar, drop.blocked, keep.id);
}

/** Acha (ou cria) a pessoa a partir de qualquer combinação de identificadores. */
export function person(...jids) {
  let pn = null, lid = null;
  for (const j of jids) {
    if (!j) continue;
    const n = jidNormalizedUser(j);
    if (isPnUser(n)) pn ??= n;
    else if (isLidUser(n)) lid ??= n;
  }
  if (!pn && !lid) return null;
  const a = pn && get('SELECT * FROM people WHERE pn=?', pn);
  const b = lid && get('SELECT * FROM people WHERE lid=?', lid);
  if (a && b && a.id !== b.id) {
    tx(() => { merge(a, b); run('UPDATE people SET lid=? WHERE id=?', lid, a.id); });
    return a.id;
  }
  const p = a || b;
  if (!p) return Number(run('INSERT INTO people(pn,lid) VALUES(?,?)', pn, lid).lastInsertRowid);
  if ((pn && p.pn !== pn) || (lid && p.lid !== lid)) run('UPDATE people SET pn=coalesce(?,pn), lid=coalesce(?,lid) WHERE id=?', pn, lid, p.id);
  return p.id;
}
export const jidOf = (id) => { const p = getPerson(id); return p?.pn ?? p?.lid ?? fail(404, 'Pessoa não encontrada'); };

export function userView(id) {
  const p = getPerson(id);
  if (!p) return null;
  const s = presence.get(id) ?? {};
  return { id, phone: phoneOf(p.pn), name: p.name, contactName: p.contact_name, about: p.about, avatar: p.avatar, blocked: !!p.blocked, online: !!s.online, lastSeen: s.lastSeen ?? null };
}
export const usersView = (ids) => [...new Set(ids)].map(userView).filter(Boolean);
export const announceUser = (id) => hub.send('users', { users: usersView([id]) });
export const listContacts = () =>
  all("SELECT id AS userId, pn, contact_name AS name FROM people WHERE contact_name IS NOT NULL AND pn IS NOT NULL ORDER BY contact_name COLLATE NOCASE").map(({ pn, ...c }) => ({ ...c, phone: phoneOf(pn) }));
export function announceContacts(ids = []) {
  hub.send('contacts', { contacts: listContacts(), users: usersView(ids) });
}

/* ---------- conversas ---------- */
export const getChat = (id) => get('SELECT * FROM chats WHERE id=?', id);
export const needChat = (id) => getChat(Number(id) || 0) ?? fail(404, 'Conversa não encontrada');
export function chatByJid(jid, alt, create = true) {
  const j = jidNormalizedUser(jid);
  if (isJidGroup(j)) {
    const c = get('SELECT * FROM chats WHERE jid=?', j);
    if (c || !create) return c;
    run("INSERT INTO chats(type,jid,name) VALUES('group',?,'Grupo')", j);
    return get('SELECT * FROM chats WHERE jid=?', j);
  }
  if (!isPnUser(j) && !isLidUser(j)) return null;
  const peer = person(j, alt);
  const c = get('SELECT * FROM chats WHERE peer=?', peer);
  if (c || !create) return c;
  run("INSERT INTO chats(type,jid,peer) VALUES('direct',?,?)", j, peer);
  return get('SELECT * FROM chats WHERE peer=?', peer);
}
export const sendJid = (c) => (c.type === 'group' ? c.jid : jidOf(c.peer));

const LIVE = '(expires_at IS NULL OR expires_at>?)';
export function chatView(c) {
  if (typeof c === 'number') c = getChat(c);
  if (!c) return null;
  const now = Date.now();
  const me = myId();
  const members = c.type === 'group'
    ? all("SELECT user_id AS id, role FROM members WHERE chat_id=? ORDER BY role='admin' DESC", c.id)
    : [...new Set([me, c.peer])].map((id) => ({ id, role: 'member' }));
  const mine = members.find((m) => m.id === me);
  const last = get(`SELECT * FROM messages WHERE chat_id=? AND ${LIVE} ORDER BY id DESC LIMIT 1`, c.id, now);
  return {
    id: c.id, type: c.type, name: c.name, description: c.description, avatar: c.avatar, createdAt: c.created_at, createdBy: c.created_by, peerId: c.peer,
    members, role: mine?.role ?? 'member', left: !!c.gone,
    pinned: c.pinned, archived: !!c.archived, mutedUntil: c.muted_until, markedUnread: !!c.marked_unread, unread: c.unread,
    disappear: c.disappear, adminsSend: !!c.admins_send, adminsEdit: !!c.admins_edit,
    last: last ? messageView(last) : null,
    pins: all(`SELECT * FROM messages WHERE chat_id=? AND pinned>? AND deleted=0 AND ${LIVE} ORDER BY id DESC LIMIT 3`, c.id, now, now).map(messageView),
  };
}
export const listChats = () => all('SELECT * FROM chats').map(chatView).filter((c) => c.last || c.type === 'group');
export const chatPeople = (c) => [...c.members.map((m) => m.id), ...(c.peerId ? [c.peerId] : []), ...(c.last ? msgPeople([c.last]) : [])];
export const chatOut = (id) => { const chat = chatView(id); return { chat, users: usersView(chatPeople(chat)) }; };
export const announceChat = (id) => getChat(id) && hub.send('chat', chatOut(id));

/* ---------- mensagens ---------- */
export const msgPeople = (msgs) => msgs.flatMap((m) => [m.senderId, m.reply?.senderId, ...(m.meta.targets ?? []), ...(m.meta.mentions ?? []), ...m.reactions.map((r) => r.userId), ...(m.votes ?? []).map((v) => v.userId)]).filter(Boolean);

export function tick(m) {
  if (m.status === 0) return 'failed';
  if (m.status === 1) return 'pending';
  const c = getChat(m.chat_id);
  if (c.peer === myId()) return 'read';
  if (c.type === 'direct') return m.status >= 4 ? 'read' : m.status === 3 ? 'delivered' : 'sent';
  const n = get('SELECT count(*) n FROM members WHERE chat_id=? AND user_id<>?', c.id, myId()).n;
  const r = get('SELECT count(*) d, count(read_at) r FROM receipts WHERE wid=?', m.wid);
  return n && r.r >= n ? 'read' : n && r.d >= n ? 'delivered' : 'sent';
}
const mediaView = (m, prefix = 'm') => (m.media ? { id: prefix + m.id, ...JSON.parse(m.media) } : null);

export function messageView(m) {
  const base = { id: m.id, clientId: m.client_id, chatId: m.chat_id, senderId: m.sender_id, createdAt: m.created_at, type: m.type, text: '', meta: {}, reactions: [], deleted: !!m.deleted, ...(m.from_me ? { tick: tick(m) } : {}) };
  if (m.deleted) return base;
  let reply = null;
  if (m.reply) {
    const r = JSON.parse(m.reply);
    const o = get('SELECT * FROM messages WHERE chat_id=? AND wid=?', m.chat_id, r.wid);
    reply = o ? (o.deleted ? { deleted: true } : { id: o.id, senderId: o.sender_id, type: o.type, text: o.text, meta: JSON.parse(o.meta), media: o.view_once ? null : mediaView(o), viewOnce: !!o.view_once }) : { senderId: r.senderId, type: r.type, text: r.text, meta: r.meta ?? {}, media: null, viewOnce: r.viewOnce };
  }
  return {
    ...base, text: m.text, meta: JSON.parse(m.meta), forwarded: !!m.forwarded, editedAt: m.edited || null, expiresAt: m.expires_at, pinned: m.pinned > Date.now(), starred: !!m.starred,
    reply, viewOnce: !!m.view_once, viewed: false, media: m.view_once ? null : mediaView(m),
    reactions: all('SELECT user_id AS userId, emoji FROM reactions WHERE msg_id=?', m.id),
    ...(m.type === 'poll' ? { votes: all('SELECT user_id AS userId, opt FROM votes WHERE msg_id=?', m.id) } : {}),
  };
}
export const msgsOut = (rows) => { const messages = rows.map(messageView); return { messages, users: usersView(msgPeople(messages)) }; };
export const needMessage = (id) => get('SELECT * FROM messages WHERE id=?', Number(id) || 0) ?? fail(404, 'Mensagem não encontrada');
export const findMessage = (key) => (key?.id ? get('SELECT * FROM messages WHERE wid=? AND from_me=?', key.id, +!!key.fromMe) ?? get('SELECT * FROM messages WHERE wid=?', key.id) : null);
export const keyOf = (m) => ({ remoteJid: m.remote_jid, id: m.wid, fromMe: !!m.from_me, ...(m.participant ? { participant: m.participant } : {}) });
export function announceMessage(id) {
  const m = get('SELECT * FROM messages WHERE id=?', id);
  if (m) { const message = messageView(m); hub.send('message:update', { message, users: usersView(msgPeople([message])) }); }
}
export function freeId(table, ms) {
  let id = Math.floor(ms / 1000) * 1000;
  // Vaga livre dentro do mesmo segundo, na ordem de chegada.
  const last = get(`SELECT max(id) m FROM ${table} WHERE id>=? AND id<?`, id, id + 1000).m;
  if (last != null) id = last + 1;
  return id;
}

/* ---------- arquivos em disco ---------- */
export const mediaPath = (id) => path.join(config.filesRoot, 'media', id);
export const filePath = (id) => path.join(config.filesRoot, 'files', id);
export const dropMedia = (id) => cloud.drop(id);

export function markDeleted(m) {
  tx(() => {
    run("UPDATE messages SET deleted=1, text='', meta='{}', media=NULL, reply=NULL, raw=NULL, pinned=0, starred=0 WHERE id=?", m.id);
    run('DELETE FROM reactions WHERE msg_id=?', m.id);
    run('DELETE FROM votes WHERE msg_id=?', m.id);
  });
  dropMedia('m' + m.id);
  announceMessage(m.id);
}
export function removeMessages(rows) {
  const by = new Map();
  tx(() => {
    for (const m of rows) {
      run('DELETE FROM messages WHERE id=?', m.id);
      run('DELETE FROM receipts WHERE wid=?', m.wid);
      by.set(m.chat_id, [...(by.get(m.chat_id) ?? []), m.id]);
    }
  });
  for (const m of rows) dropMedia('m' + m.id);
  for (const [chatId, ids] of by) hub.send('message:gone', { chatId, ids, chat: chatView(chatId) });
}
export function clearChat(c, removed) {
  const rows = all('SELECT id, wid FROM messages WHERE chat_id=?', c.id);
  tx(() => {
    for (const m of rows) { run('DELETE FROM messages WHERE id=?', m.id); run('DELETE FROM receipts WHERE wid=?', m.wid); }
    run('UPDATE chats SET unread=0, marked_unread=0 WHERE id=?', c.id);
    if (removed) run('DELETE FROM chats WHERE id=?', c.id);
  });
  for (const m of rows) dropMedia('m' + m.id);
  hub.send('chat:cleared', { chatId: c.id, removed });
  if (!removed) announceChat(c.id);
}

/* ---------- status ---------- */
export const statusView = (s) => ({
  id: s.id, userId: s.user_id, type: s.type, text: s.text, bg: s.bg, media: mediaView(s, 's'), createdAt: s.created_at, expiresAt: s.expires_at, seen: s.user_id === myId() || !!s.seen,
  ...(s.user_id === myId() ? { views: all('SELECT user_id AS userId, read_at AS at FROM receipts WHERE wid=? AND read_at IS NOT NULL ORDER BY read_at DESC', s.wid) } : {}),
});
export const listStatuses = () => all('SELECT * FROM statuses WHERE expires_at>? ORDER BY id', Date.now()).map(statusView);
export const announceStatus = (id) => {
  const s = get('SELECT * FROM statuses WHERE id=?', id);
  if (s) { const status = statusView(s); hub.send('status', { status, users: usersView([s.user_id, ...(status.views ?? []).map((v) => v.userId)]) }); }
};
export function dropStatus(s) {
  run('DELETE FROM statuses WHERE id=?', s.id);
  run('DELETE FROM receipts WHERE wid=?', s.wid);
  dropMedia('s' + s.id);
  hub.send('status:gone', { id: s.id });
}

/* ---------- limpeza ---------- */
export function sweep() {
  const now = Date.now();
  const old = all('SELECT id, wid, chat_id FROM messages WHERE expires_at<=? AND starred=0', now);
  if (old.length) removeMessages(old);
  for (const s of all('SELECT * FROM statuses WHERE expires_at<=?', now)) dropStatus(s);
  for (const f of all('SELECT id FROM files WHERE sticker=0 AND created_at<?', now - (config.cloud ? 36e5 : 864e5))) {
    run('DELETE FROM files WHERE id=?', f.id);
    fs.rmSync(filePath(f.id), { force: true });
  }
}
/** Apaga deste aparelho tudo o que veio da conta. */
export function wipe() {
  tx(() => { for (const t of ['messages', 'chats', 'members', 'people', 'reactions', 'votes', 'receipts', 'statuses', 'files', 'sounds', 'wa_stickers', 'settings']) run(`DELETE FROM ${t}`); });
  presence.clear();
  cloud.clear();
  for (const d of ['files', 'media']) for (const f of fs.readdirSync(path.join(config.filesRoot, d))) fs.rmSync(path.join(config.filesRoot, d, f), { force: true });
}
export const digits = (jid) => jidDecode(jid)?.user;

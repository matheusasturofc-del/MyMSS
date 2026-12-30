import { all, get, run, tx } from './db.js';
import { hub } from './hub.js';
import { push } from './push.js';
import { fail, need, str, token } from './util.js';

const DAY = 86400_000;
const PRIVACY = { lastSeen: 'all', photo: 'all', about: 'all', groups: 'all', readReceipts: true };
export const privacyOf = (u) => ({ ...PRIVACY, ...JSON.parse(u.privacy) });

/* ---------- pessoas ---------- */
export const getUser = (id) => get('SELECT * FROM users WHERE id=?', id);
export const userByPhone = (phone) => get('SELECT * FROM users WHERE phone=? AND deleted=0', phone);
export const hasBlocked = (a, b) => !!get('SELECT 1 FROM blocks WHERE user_id=? AND blocked=?', a, b);
export const hasContact = (owner, phone) => !!phone && !!get('SELECT 1 FROM contacts WHERE owner=? AND phone=?', owner, phone);

function allows(owner, viewer, rule) {
  if (owner.id === viewer.id) return true;
  if (hasBlocked(owner.id, viewer.id)) return false;
  return rule === 'all' || (rule === 'contacts' && hasContact(owner.id, viewer.phone));
}

/** Perfil de `id` do jeito que `viewerId` pode ver, respeitando a privacidade. */
export function userView(id, viewerId) {
  const u = getUser(id);
  if (!u) return null;
  if (u.deleted) return { id, phone: null, name: 'Conta excluída', contactName: null, about: '', avatar: null, deleted: true };
  const viewer = id === viewerId ? u : getUser(viewerId);
  const p = privacyOf(u);
  const vp = privacyOf(viewer);
  // Quem esconde o próprio "visto por último" também não vê o dos outros.
  const seen = allows(u, viewer, p.lastSeen) && allows(viewer, u, vp.lastSeen);
  return {
    id, phone: u.phone, name: u.name,
    contactName: get('SELECT name FROM contacts WHERE owner=? AND phone=?', viewerId, u.phone)?.name ?? null,
    about: allows(u, viewer, p.about) ? u.about : '',
    avatar: allows(u, viewer, p.photo) ? u.avatar : null,
    online: seen && hub.online(id), lastSeen: seen ? u.last_seen : null,
    blocked: hasBlocked(viewerId, id),
  };
}
export const usersView = (ids, viewerId) => [...new Set(ids)].map((i) => userView(i, viewerId)).filter(Boolean);
export const nameFor = (id, viewerId) => {
  const u = userView(id, viewerId);
  return u.contactName || u.name || u.phone;
};

export function meView(id) {
  const u = getUser(id);
  return { id, phone: u.phone, name: u.name, about: u.about, avatar: u.avatar, privacy: privacyOf(u), hasPin: !!u.pin_hash, createdAt: u.created_at };
}

/** Quem conversa com a pessoa ou a tem nos contatos. */
export const audience = (id) =>
  all(
    `SELECT DISTINCT b.user_id AS id FROM members a JOIN members b ON b.chat_id=a.chat_id WHERE a.user_id=? AND a.left=0 AND b.left=0
     UNION SELECT c.owner FROM contacts c JOIN users u ON u.phone=c.phone WHERE u.id=?`, id, id,
  ).map((r) => r.id);
export function announceUser(id) {
  for (const v of audience(id)) if (v !== id && hub.of(v).length) hub.send(v, 'users', { users: [userView(id, v)] });
}

/* ---------- conversas ---------- */
export const getChat = (id) => get('SELECT * FROM chats WHERE id=?', id);
export const memberOf = (chatId, userId) => get('SELECT * FROM members WHERE chat_id=? AND user_id=?', chatId, userId);
export const activeMembers = (chatId) => all('SELECT user_id FROM members WHERE chat_id=? AND left=0', chatId).map((r) => r.user_id);
export function access(chatId, userId, { active = false, admin = false } = {}) {
  const chat = getChat(Number(chatId) || 0);
  const m = chat && memberOf(chat.id, userId);
  if (!m || m.gone) fail(404, 'Conversa não encontrada');
  if ((active || admin) && m.left) fail(403, 'Você não participa mais deste grupo');
  if (admin) need(m.role === 'admin', 403, 'Só admins do grupo podem fazer isso');
  return { chat, m };
}

const VISIBLE = `FROM inbox i JOIN messages m ON m.id=i.msg_id WHERE i.user_id=? AND i.chat_id=? AND i.hidden=0`;

export function chatView(chatId, userId) {
  const c = getChat(chatId);
  const me = memberOf(chatId, userId);
  if (!me || me.gone) return null;
  const members = all(`SELECT user_id AS id, role FROM members WHERE chat_id=? AND left=0 ORDER BY role='admin' DESC, joined_at`, chatId);
  const last = get(`SELECT m.* ${VISIBLE} ORDER BY i.msg_id DESC LIMIT 1`, userId, chatId);
  const pins = all(`SELECT m.* ${VISIBLE} AND m.pinned>? AND m.deleted=0 ORDER BY i.msg_id DESC LIMIT 3`, userId, chatId, Date.now());
  const peers = c.type === 'direct' ? c.direct_key.split(':').map(Number) : [];
  return {
    id: c.id, type: c.type, name: c.name, description: c.description, avatar: c.avatar, createdAt: c.created_at, createdBy: c.created_by,
    peerId: c.type === 'direct' ? (peers.find((p) => p !== userId) ?? userId) : null,
    members, role: me.role, left: !!me.left, pinned: me.pinned, archived: !!me.archived, mutedUntil: me.muted_until, markedUnread: !!me.marked_unread,
    disappear: c.disappear, adminsSend: !!c.admins_send, adminsEdit: !!c.admins_edit, invite: me.role === 'admin' && !me.left ? c.invite : null,
    unread: get('SELECT count(*) n FROM inbox WHERE user_id=? AND chat_id=? AND read_at IS NULL AND hidden=0', userId, chatId).n,
    last: last ? messageView(last, userId) : null,
    pins: pins.map((m) => messageView(m, userId)),
  };
}
export const listChats = (userId) =>
  all('SELECT m.chat_id AS id, c.type FROM members m JOIN chats c ON c.id=m.chat_id WHERE m.user_id=? AND m.gone=0', userId)
    .map((r) => chatView(r.id, userId))
    .filter((c) => c && (c.type === 'group' || c.last));

export function announceChat(chatId, ids = activeMembers(chatId)) {
  for (const id of ids) {
    if (!hub.of(id).length) continue;
    const chat = chatView(chatId, id);
    if (chat) hub.send(id, 'chat', { chat, users: usersView(chatPeople(chat), id) });
    else hub.send(id, 'chat:gone', { chatId });
  }
}
export const chatPeople = (c) => [...c.members.map((m) => m.id), ...(c.peerId ? [c.peerId] : []), ...(c.last ? [c.last.senderId, ...(c.last.meta.targets ?? [])] : [])];

export function directChat(a, b) {
  const key = [a, b].sort((x, y) => x - y).join(':');
  let c = get('SELECT * FROM chats WHERE direct_key=?', key);
  if (!c) {
    const now = Date.now();
    tx(() => {
      const id = Number(run("INSERT INTO chats(type,direct_key,created_by,created_at) VALUES('direct',?,?,?)", key, a, now).lastInsertRowid);
      for (const u of new Set([a, b])) run('INSERT INTO members(chat_id,user_id,joined_at) VALUES(?,?,?)', id, u, now);
      c = getChat(id);
    });
  }
  return c;
}

/* ---------- mensagens ---------- */
const TICK = `SELECT CASE WHEN count(*)=0 THEN 'sent' WHEN min(read_at IS NOT NULL AND read_public)=1 THEN 'read'
  WHEN min(delivered_at IS NOT NULL)=1 THEN 'delivered' ELSE 'sent' END s FROM inbox WHERE msg_id=? AND user_id<>?`;
export function tick(m) {
  const c = getChat(m.chat_id);
  if (c.type === 'direct' && new Set(c.direct_key.split(':')).size === 1) return 'read';
  return get(TICK, m.id, m.sender_id).s;
}

const fileInfo = (id) => (id ? get('SELECT id, mime, size, name FROM files WHERE id=?', id) : null);

export function messageView(m, viewerId) {
  const mine = m.sender_id === viewerId;
  const box = get('SELECT * FROM inbox WHERE user_id=? AND chat_id=? AND msg_id=?', viewerId, m.chat_id, m.id);
  const base = {
    id: m.id, clientId: mine ? m.client_id : null, chatId: m.chat_id, senderId: m.sender_id, createdAt: m.created_at,
    type: m.type, text: '', meta: {}, reactions: [], deleted: !!m.deleted, ...(mine ? { tick: tick(m) } : {}),
  };
  if (m.deleted) return base;
  let reply = null;
  if (m.reply_to) {
    const r = get('SELECT m.* FROM messages m JOIN inbox i ON i.msg_id=m.id WHERE m.id=? AND i.user_id=? AND i.chat_id=?', m.reply_to, viewerId, m.chat_id);
    reply = r && !r.deleted ? { id: r.id, senderId: r.sender_id, type: r.type, text: r.text, meta: JSON.parse(r.meta), media: r.view_once ? null : fileInfo(r.media), viewOnce: !!r.view_once } : { deleted: true };
  }
  return {
    ...base, text: m.text, meta: JSON.parse(m.meta), forwarded: !!m.forwarded, editedAt: m.edited_at, expiresAt: m.expires_at,
    pinned: m.pinned > Date.now(), starred: !!box?.starred, reply, viewOnce: !!m.view_once,
    viewed: !!m.view_once && (mine ? !!get('SELECT 1 FROM inbox WHERE msg_id=? AND viewed_at IS NOT NULL', m.id) : !!box?.viewed_at),
    media: m.view_once ? null : fileInfo(m.media),
    reactions: all('SELECT user_id AS userId, emoji FROM reactions WHERE msg_id=?', m.id),
    ...(m.type === 'poll' ? { votes: all('SELECT user_id AS userId, opt FROM votes WHERE msg_id=?', m.id) } : {}),
  };
}

/** Mensagem que o usuário pode ver, ou 404. */
export function seeMessage(id, userId) {
  const m = get('SELECT m.* FROM messages m JOIN inbox i ON i.msg_id=m.id AND i.chat_id=m.chat_id WHERE m.id=? AND i.user_id=? AND i.hidden=0', Number(id) || 0, userId);
  return m ?? fail(404, 'Mensagem não encontrada');
}
const holders = (msgId) => all('SELECT user_id AS id FROM inbox WHERE msg_id=? AND hidden=0', msgId).map((r) => r.id);
export function announceMessage(id, only) {
  const m = get('SELECT * FROM messages WHERE id=?', id);
  if (!m) return;
  for (const u of only ?? holders(id)) if (hub.of(u).length) hub.send(u, 'message:update', { message: messageView(m, u) });
}

const PREVIEW = { image: '📷 Foto', video: '🎥 Vídeo', audio: '🎤 Áudio', document: '📄 Documento', sticker: '💟 Figurinha', location: '📍 Localização', contact: '👤 Contato', poll: '📊 Enquete' };
export function preview(m, viewerId) {
  if (m.view_once) return '① Mídia de visualização única';
  const text = m.text.replace(/@\[(\d+)\]/g, (_, id) => (getUser(Number(id)) ? '@' + nameFor(Number(id), viewerId) : '@?'));
  return [PREVIEW[m.type], text].filter(Boolean).join(' ');
}

const num = (v, max) => (Number.isFinite(v) ? Math.min(Math.max(v, 0), max) : undefined);
/** Aceita só os campos conhecidos de cada tipo. */
function cleanMeta(type, meta = {}, chat) {
  if (!meta || typeof meta !== 'object') meta = {};
  const out = {};
  if (['image', 'video', 'sticker'].includes(type)) Object.assign(out, { w: num(meta.w, 20000), h: num(meta.h, 20000), duration: num(meta.duration, 1e6) });
  if (type === 'audio') {
    Object.assign(out, { voice: !!meta.voice, duration: num(meta.duration, 1e6) });
    if (Array.isArray(meta.wave)) out.wave = meta.wave.slice(0, 64).map((n) => Math.round(num(Number(n), 100) ?? 0));
  }
  if (type === 'location') {
    need(Math.abs(meta.lat) <= 90 && Math.abs(meta.lng) <= 180, 400, 'Localização inválida');
    Object.assign(out, { lat: Number(meta.lat), lng: Number(meta.lng) });
  }
  if (type === 'contact') Object.assign(out, { name: str(meta.name, 100, { required: true, name: 'Nome' }), phone: str(meta.phone, 30, { required: true, name: 'Telefone' }) });
  if (type === 'poll') {
    need(Array.isArray(meta.options), 400, 'Enquete inválida');
    out.options = [...new Set(meta.options.map((o) => str(o, 100)).filter(Boolean))];
    need(out.options.length >= 2 && out.options.length <= 12, 400, 'A enquete precisa de 2 a 12 opções diferentes');
    out.multi = !!meta.multi;
  }
  if (chat.type === 'group' && Array.isArray(meta.mentions)) {
    const active = new Set(activeMembers(chat.id));
    out.mentions = [...new Set(meta.mentions)].filter((id) => active.has(id));
  }
  return out;
}

const MEDIA = { image: /^image\//, video: /^video\//, audio: /^audio\//, sticker: /^image\//, document: /./ };

export function canReadFile(userId, f) {
  if (f.owner === userId || f.avatar) return true;
  if (get(
    `SELECT 1 FROM messages m JOIN inbox i ON i.msg_id=m.id AND i.user_id=? WHERE m.media=? AND m.deleted=0 AND i.hidden=0
     AND (m.view_once=0 OR i.viewed_at>?)`, userId, f.id, Date.now() - 5 * 60_000)) return true;
  if (get('SELECT 1 FROM stickers WHERE user_id=? AND file=?', userId, f.id)) return true;
  return all('SELECT * FROM statuses WHERE media=? AND expires_at>?', f.id, Date.now()).some((s) => canSeeStatus(userId, s));
}

/** Valida e envia uma mensagem de usuário. Reenvio com o mesmo clientId não duplica. */
export function sendMessage(chatId, senderId, body, { forwarded = false, statusReply } = {}) {
  const { chat, m: member } = access(chatId, senderId, { active: true });
  const clientId = body.clientId ? str(body.clientId, 64) : null;
  const dup = clientId && get('SELECT * FROM messages WHERE sender_id=? AND client_id=?', senderId, clientId);
  if (dup) return messageView(dup, senderId);
  if (chat.admins_send) need(member.role === 'admin', 403, 'Só admins podem enviar mensagens neste grupo');
  if (chat.type === 'direct') {
    const peer = chat.direct_key.split(':').map(Number).find((p) => p !== senderId);
    need(!peer || !getUser(peer).deleted, 400, 'Esta conta foi excluída');
    need(!peer || !hasBlocked(senderId, peer), 403, 'Desbloqueie esta pessoa para enviar mensagens');
  }
  const type = body.type ?? 'text';
  need(['text', 'location', 'contact', 'poll'].includes(type) || Object.hasOwn(MEDIA, type), 400, 'Tipo de mensagem inválido');
  const text = str(body.text, 10_000, { required: type === 'text' || type === 'poll', name: 'Mensagem' });
  const meta = cleanMeta(type, body.meta, chat);
  if (statusReply) meta.status = statusReply;
  let media = null;
  if (MEDIA[type]) {
    const f = get('SELECT * FROM files WHERE id=?', String(body.media ?? ''));
    need(f && canReadFile(senderId, f), 400, 'Arquivo não encontrado');
    need(MEDIA[type].test(f.mime), 400, 'O arquivo não combina com o tipo da mensagem');
    media = f.id;
  }
  let replyTo = null;
  if (body.replyTo) {
    const r = seeMessage(body.replyTo, senderId);
    if (r.chat_id === chat.id) replyTo = r.id;
  }
  return insertMessage(chat, senderId, { type, text, meta, media, replyTo, forwarded, clientId, viewOnce: !!body.viewOnce && ['image', 'video', 'audio'].includes(type) });
}

export function insertMessage(chat, senderId, { type, text = '', meta = {}, media = null, replyTo = null, forwarded = false, viewOnce = false, clientId = null, silent = false }) {
  const now = Date.now();
  const quiet = silent || type === 'system' || type === 'call';
  const members = all('SELECT * FROM members WHERE chat_id=? AND left=0', chat.id);
  let id;
  const to = [];
  tx(() => {
    id = Number(run(
      `INSERT INTO messages(client_id,chat_id,sender_id,type,text,meta,media,reply_to,forwarded,view_once,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      clientId, chat.id, senderId, type, text, JSON.stringify(meta), media, replyTo, +forwarded, +viewOnce, now,
      chat.disappear && !quiet ? now + chat.disappear * 1000 : null).lastInsertRowid);
    for (const m of members) {
      const mine = m.user_id === senderId;
      if (!mine && chat.type === 'direct' && hasBlocked(m.user_id, senderId)) continue;
      run('INSERT INTO inbox(user_id,chat_id,msg_id,delivered_at,read_at) VALUES(?,?,?,?,?)', m.user_id, chat.id, id, mine ? now : null, mine || quiet ? now : null);
      to.push(m);
    }
    run('UPDATE members SET marked_unread=0 WHERE chat_id=? AND user_id=?', chat.id, senderId);
  });
  const row = get('SELECT * FROM messages WHERE id=?', id);
  for (const m of to) {
    const u = m.user_id;
    if (hub.of(u).length) hub.send(u, 'message', { message: messageView(row, u), users: usersView([senderId, ...(meta.targets ?? []), ...(meta.mentions ?? [])], u) });
    // Menção fura o silenciamento do grupo, como as pessoas esperam.
    if (u !== senderId && !quiet && !hub.online(u) && (m.muted_until < now || meta.mentions?.includes(u))) {
      const from = nameFor(senderId, u);
      push(u, { type: 'message', chatId: chat.id, title: chat.type === 'group' ? chat.name : from, body: (chat.type === 'group' ? from + ': ' : '') + preview(row, u).slice(0, 300) });
    }
  }
  return messageView(row, senderId);
}
export const systemMessage = (chat, actor, event, extra = {}) => insertMessage(chat, actor, { type: 'system', meta: { event, ...extra } });

/** Avisa quem enviou sobre a nova situação (entregue/lida) das mensagens. */
function announceTicks(ids) {
  const by = new Map();
  for (const id of ids) {
    const m = get('SELECT * FROM messages WHERE id=?', id);
    if (!m || !hub.of(m.sender_id).length) continue;
    const key = `${m.sender_id}:${m.chat_id}`;
    if (!by.has(key)) by.set(key, { to: m.sender_id, chatId: m.chat_id, ticks: {} });
    by.get(key).ticks[id] = tick(m);
  }
  for (const { to, ...d } of by.values()) hub.send(to, 'ticks', d);
}
export function markDelivered(userId) {
  const rows = all('UPDATE inbox SET delivered_at=? WHERE user_id=? AND delivered_at IS NULL RETURNING msg_id', Date.now(), userId);
  announceTicks(rows.map((r) => r.msg_id));
}
export function markRead(chatId, userId, upTo, conn) {
  const { chat } = access(chatId, userId);
  const now = Date.now();
  let pub = 1;
  if (chat.type === 'direct') {
    const peer = chat.direct_key.split(':').map(Number).find((p) => p !== userId) ?? userId;
    pub = +(privacyOf(getUser(userId)).readReceipts && privacyOf(getUser(peer)).readReceipts);
  }
  const rows = all(
    `UPDATE inbox SET read_at=?, delivered_at=coalesce(delivered_at,?), read_public=? WHERE user_id=? AND chat_id=? AND msg_id<=? AND read_at IS NULL RETURNING msg_id`,
    now, now, pub, userId, chat.id, Number(upTo) || Number.MAX_SAFE_INTEGER);
  run('UPDATE members SET marked_unread=0 WHERE chat_id=? AND user_id=?', chat.id, userId);
  announceTicks(rows.map((r) => r.msg_id));
  hub.send(userId, 'read', { chatId: chat.id, unread: get('SELECT count(*) n FROM inbox WHERE user_id=? AND chat_id=? AND read_at IS NULL AND hidden=0', userId, chat.id).n }, conn);
}

export function deleteForAll(m) {
  const to = holders(m.id);
  tx(() => {
    run("UPDATE messages SET deleted=1, text='', meta='{}', media=NULL, pinned=0 WHERE id=?", m.id);
    run('DELETE FROM reactions WHERE msg_id=?', m.id);
    run('DELETE FROM votes WHERE msg_id=?', m.id);
    run('UPDATE inbox SET starred=0 WHERE msg_id=?', m.id);
  });
  announceMessage(m.id, to);
}

/* ---------- grupos ---------- */
export function addToGroup(chat, actorId, ids) {
  const actor = getUser(actorId);
  const added = [];
  const refused = [];
  tx(() => {
    let n = activeMembers(chat.id).length;
    for (const id of new Set(ids)) {
      const u = getUser(id);
      const m = memberOf(chat.id, id);
      if (!u || u.deleted || (m && !m.left)) continue;
      if (id !== actorId && !allows(u, actor, privacyOf(u).groups)) { refused.push(id); continue; }
      need(++n <= 1024, 400, 'O grupo chegou ao limite de 1024 pessoas');
      run(`INSERT INTO members(chat_id,user_id,joined_at) VALUES(?,?,?)
           ON CONFLICT(chat_id,user_id) DO UPDATE SET left=0, gone=0, role='member', joined_at=excluded.joined_at`, chat.id, id, Date.now());
      added.push(id);
    }
  });
  return { added, refused };
}
export function removeFromGroup(chat, actorId, id) {
  const m = memberOf(chat.id, id);
  need(m && !m.left, 404, 'Essa pessoa não está no grupo');
  systemMessage(chat, actorId, id === actorId ? 'left' : 'removed', id === actorId ? {} : { targets: [id] });
  run("UPDATE members SET left=1, role='member' WHERE chat_id=? AND user_id=?", chat.id, id);
  const rest = all('SELECT user_id, role FROM members WHERE chat_id=? AND left=0 ORDER BY joined_at', chat.id);
  if (rest.length && !rest.some((r) => r.role === 'admin')) run("UPDATE members SET role='admin' WHERE chat_id=? AND user_id=?", chat.id, rest[0].user_id);
  announceChat(chat.id, [...rest.map((r) => r.user_id), id]);
}
export const newInvite = () => token(16);

/* ---------- status ---------- */
export function canSeeStatus(viewerId, s) {
  if (s.user_id === viewerId) return true;
  const owner = getUser(s.user_id);
  const viewer = getUser(viewerId);
  return hasContact(owner.id, viewer.phone) && hasContact(viewerId, owner.phone) && !hasBlocked(owner.id, viewerId) && !hasBlocked(viewerId, owner.id);
}
export function statusView(s, viewerId) {
  const mine = s.user_id === viewerId;
  return {
    id: s.id, userId: s.user_id, type: s.type, text: s.text, bg: s.bg, media: fileInfo(s.media), createdAt: s.created_at, expiresAt: s.expires_at,
    seen: mine || !!get('SELECT 1 FROM status_views WHERE status_id=? AND user_id=?', s.id, viewerId),
    ...(mine ? { views: all('SELECT user_id AS userId, at FROM status_views WHERE status_id=? ORDER BY at DESC', s.id) } : {}),
  };
}
export const listStatuses = (viewerId) =>
  all('SELECT * FROM statuses WHERE expires_at>? ORDER BY id', Date.now()).filter((s) => canSeeStatus(viewerId, s)).map((s) => statusView(s, viewerId));
export const statusAudience = (s) => [s.user_id, ...all('SELECT u.id FROM contacts c JOIN users u ON u.phone=c.phone WHERE c.owner=?', s.user_id).map((r) => r.id).filter((id) => id !== s.user_id && canSeeStatus(id, s))];
export const STATUS_TTL = DAY;

/* ---------- limpeza ---------- */
export function sweep() {
  const now = Date.now();
  const gone = all('SELECT id, chat_id FROM messages WHERE expires_at IS NOT NULL AND expires_at<=?', now);
  const notify = new Map();
  tx(() => {
    for (const m of gone) {
      for (const u of holders(m.id)) {
        const k = `${u}:${m.chat_id}`;
        if (!notify.has(k)) notify.set(k, { u, chatId: m.chat_id, ids: [] });
        notify.get(k).ids.push(m.id);
      }
      run('DELETE FROM messages WHERE id=?', m.id);
    }
  });
  for (const { u, ...d } of notify.values()) hub.send(u, 'message:gone', { ...d, chat: chatView(d.chatId, u) });
  for (const s of all('SELECT * FROM statuses WHERE expires_at<=?', now)) {
    const to = statusAudience(s);
    run('DELETE FROM statuses WHERE id=?', s.id);
    for (const u of to) hub.send(u, 'status:gone', { id: s.id });
  }
  run('DELETE FROM otps WHERE expires_at<?', now);
}

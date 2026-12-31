// Ligação com o WhatsApp: QR code, reconexão e tudo o que chega do celular.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { WAMessageStubType, downloadContentFromMessage, downloadMediaMessage, isJidGroup, isJidStatusBroadcast, jidNormalizedUser, makeWASocket, normalizeMessageContent, proto, toNumber, useSqliteAuthState } from 'baileys';
import QRCode from 'qrcode';
import * as cloud from './cloud.js';
import { config } from './config.js';
import { all, get, run, setSetting, setting, tx } from './db.js';
import { hub } from './hub.js';
import { pushCall, pushMessage } from './push.js';
import * as st from './store.js';
import { isViewOnce, mentions, parseContent, parseStub, pollOf, unwrap, wrap } from './parse.js';
import * as stickers from './stickers.js';
import { ApiError, fail, need, token } from './util.js';

const debug = process.env.DEBUG_WA === '1';
const quiet = () => {};
// `trace` é o único lugar em que a biblioteca mostra as figurinhas salvas: ela não tem um evento para isso.
// Sem registro por padrão: os avisos da biblioteca podem conter trechos de conversas e números.
const logger = { level: debug ? 'info' : 'silent', child: () => logger, trace: (x, text) => { if (text === 'processing sync action' && x?.syncAction) try { stickers.onSyncAction(x.syncAction); } catch (e) { console.error('[figurinhas]', e.message); } }, debug: quiet, info: debug ? console.log : quiet, warn: debug ? console.warn : quiet, error: debug ? console.error : quiet };

let makeSocket = makeWASocket;
let sock = null, auth = null;
export const link = { status: 'connecting', qr: null, code: null, notice: null, paired: false };
export const profile = { privacy: {} };
const groupCache = new Map();
const authFile = path.join(config.dataDir, 'login.db');
// Ao pedir o código por número, a biblioteca já preenche `me` antes de o celular confirmar.
const paired = () => { const c = auth?.state.creds; return !!c?.me?.id && !(c.pairingCode && !c.account && !c.signalIdentities?.length); };
export const setLink = (x) => {
  Object.assign(link, x, { paired: paired() }, x.status !== 'qr' && { code: null });
  hub.send('link', { status: link.status, paired: link.paired });
};
export const online = () => !!sock && link.status === 'open';
stickers.use(() => (online() ? sock : null));
export const wa = () => (online() ? sock : fail(503, 'Sem conexão com o WhatsApp. Tentando reconectar…'));

/** Traduz os erros da biblioteca. 503 = vale tentar de novo. */
export function waError(e) {
  if (e instanceof ApiError) return e;
  const code = e?.output?.statusCode;
  if ([408, 428, 503].includes(code)) return new ApiError(503, 'A conexão com o WhatsApp caiu. Tentando de novo…');
  console.error('[whatsapp]', debug ? e : (e?.message ?? 'erro'));
  if ([401, 403].includes(code)) return new ApiError(400, 'O WhatsApp não permitiu esta ação');
  if (code === 429) return new ApiError(400, 'O WhatsApp pediu para ir mais devagar. Aguarde alguns minutos.');
  return new ApiError(400, 'O WhatsApp recusou esta ação');
}

/* ---------- conexão ---------- */
export async function start(factory) {
  if (factory) makeSocket = factory;
  auth = await useSqliteAuthState({ dbPath: authFile, driver: 'node:sqlite' });
  for (const f of ['', '-wal', '-shm']) if (fs.existsSync(authFile + f)) fs.chmodSync(authFile + f, 0o600);
  const s = (sock = makeSocket({
    auth: auth.state, logger, autoConnect: false, countryCode: 'BR',
    markOnlineOnConnect: false, // senão o celular para de avisar das mensagens novas
    getMessage: async (key) => { const m = st.findMessage(key); return m?.raw ? decode(m.raw).message ?? undefined : undefined; },
    patchMessageBeforeSending: wrap,
    cachedGroupMetadata: async (jid) => groupCache.get(jid),
  }));
  s.ev.process((events) => {
    if (s !== sock) return;
    try { handle(events); } catch (e) { console.error('[evento]', e); }
  });
  setLink({ status: 'connecting', qr: null });
  s.connect().catch(() => {}); // o resultado chega por connection.update
}
async function unlink() {
  const old = sock;
  sock = null;
  await old?.destroy?.().catch(() => {});
  auth?.close();
  auth = null;
  groupCache.clear();
  for (const f of ['', '-wal', '-shm']) fs.rmSync(authFile + f, { force: true });
}
/** Gera outro QR code (o anterior venceu) ou tenta reconectar. */
export async function retry() {
  if (['expired', 'offline', 'blocked'].includes(link.status)) {
    setLink({ status: 'connecting', notice: null });
    sock?.connect().catch(() => {});
  }
}
/** Conecta por número: devolve o código que se digita no WhatsApp do próprio celular. */
export async function pairCode(phone) {
  need(!link.paired, 409, 'Já está conectado');
  await retry();
  for (let i = 0; i < 75 && link.status === 'connecting'; i++) await new Promise((r) => setTimeout(r, 200));
  need(link.status === 'qr', 503, 'Sem conexão com o WhatsApp. Confira a internet e tente de novo.');
  try {
    const code = await sock.requestPairingCode(phone.slice(1));
    if (link.status === 'qr') setLink({ code, notice: null, status: 'qr' });
    return code;
  } catch (e) { throw waError(e); }
}
/** Desconecta este aparelho e apaga dele as conversas. */
export async function logout() {
  await sock?.logout('Desconectado pelo MyMSS').catch(() => {});
  await unlink();
  st.wipe();
  profile.privacy = {};
  link.notice = null;
  await start();
}
export async function stop() {
  const s = sock;
  sock = null;
  await s?.destroy?.().catch(() => {});
  auth?.close();
  auth = null;
}

async function onConnection(u) {
  if (u.qr) {
    const qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 560, errorCorrectionLevel: 'L' });
    return setLink({ status: 'qr', qr });
  }
  if (u.isNewLogin) return setLink({ status: 'pairing', qr: null, notice: null });
  if (u.connection === 'connecting' && link.status !== 'pairing') return setLink({ status: 'connecting', qr: null });
  if (u.connection === 'open') {
    setLink({ status: 'open', qr: null, notice: null });
    return afterOpen();
  }
  if (u.connection !== 'close') return;
  const code = u.lastDisconnect?.error?.output?.statusCode;
  if (code === 515) return; // reinício normal logo depois de ler o QR code
  if (code === 401 || code === 419) {
    await unlink();
    link.notice = 'O MyMSS foi desconectado do seu WhatsApp. Conecte de novo para continuar.';
    return start();
  }
  if (code === 403) return setLink({ status: 'blocked', qr: null, notice: 'O WhatsApp recusou a conexão desta conta. Abra o WhatsApp no celular para ver se há algum aviso.' });
  if (code === 440) return setLink({ status: 'blocked', qr: null, notice: 'Esta conexão foi aberta em outro lugar. Feche a outra cópia do MyMSS e tente de novo.' });
  if (code === 405 || code === 411) return setLink({ status: 'blocked', qr: null, notice: 'O WhatsApp não aceitou esta versão do MyMSS. Atualize: no Android, instale a versão nova; no computador, "npm install baileys@latest".' });
  setLink({ status: paired() ? 'offline' : 'expired', qr: null });
}
/** Garante que os dados locais são da conta conectada agora. */
function ensureMe() {
  const me = auth?.state.creds.me;
  if (!me?.id || !paired()) return;
  const pn = jidNormalizedUser(me.id);
  if (setting('pn') === pn && st.myId()) return;
  if (setting('pn')) st.wipe(); // outra conta
  setSetting('pn', pn);
  setSetting('me', String(st.person(me.id, me.lid)));
}
async function afterOpen() {
  ensureMe();
  const s = sock;
  updatePresence();
  const steps = [
    async () => {
      const groups = Object.values(await s.groupFetchAllParticipating());
      tx(() => {
        const mine = new Set(groups.map((g) => applyGroup(g)));
        for (const c of all("SELECT id FROM chats WHERE type='group' AND gone=0")) if (!mine.has(c.id)) run('UPDATE chats SET gone=1 WHERE id=?', c.id);
      });
    },
    async () => setBlocked(await s.fetchBlocklist()),
    async () => { profile.privacy = await s.fetchPrivacySettings(true); },
    async () => refreshAbout(st.myId()),
  ];
  for (const f of steps) await f().catch((e) => debug && console.warn(e));
  if (s !== sock) return;
  announceMe();
  wantAvatar('person', st.myId());
  wantAll();
  resync();
  stickers.again().catch(() => {});
  archive();
  // Dá tempo de a primeira sincronização terminar; se ela não trouxe figurinhas, pede a lista uma vez.
  if (!stickers.known()) setTimeout(() => { if (s === sock && !stickers.known()) syncStickers().catch(() => {}); }, 90_000).unref();
}
export const syncStickers = () => { wa(); return stickers.resync(auth); };

/* ---------- eu ---------- */
export function meView() {
  const id = st.myId();
  const p = st.getPerson(id);
  const v = profile.privacy;
  const w = (x) => (x === 'contact_blacklist' ? 'contacts' : x);
  return {
    id, phone: st.userView(id).phone, name: auth?.state.creds.me?.name || p.name, about: p.about, avatar: p.avatar,
    privacy: { lastSeen: w(v.last), photo: w(v.profile), about: w(v.status), groups: w(v.groupadd), readReceipts: v.readreceipts !== 'none' },
  };
}
export const announceMe = () => st.myId() && hub.send('me', { me: meView() });
export const setMyName = (name) => { const { creds } = auth.state; creds.me = { ...creds.me, name }; };
export function updatePresence() {
  if (online()) sock.sendPresenceUpdate(hub.active() ? 'available' : 'unavailable').catch(() => {});
}
let syncTimer;
/** Muita coisa mudou de uma vez: pede para a tela recarregar tudo. */
function resync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => hub.send('sync'), 700);
}

/* ---------- fotos de perfil: uma por vez, com calma ---------- */
const queue = new Map();
let working = false;
export function wantAvatar(kind, id, force = false) {
  const row = kind === 'group' ? st.getChat(id) : st.getPerson(id);
  if (!row || (!force && Date.now() - row.checked_at < 3 * 864e5)) return;
  queue.set(kind + id, { kind, id });
  if (!working) drain();
}
/** Fotos de todas as conversas e, depois, dos contatos. */
function wantAll() {
  for (const c of all('SELECT id, type, peer FROM chats ORDER BY (SELECT max(id) FROM messages WHERE chat_id=chats.id) DESC LIMIT 300')) c.type === 'group' ? wantAvatar('group', c.id) : wantAvatar('person', c.peer);
  for (const p of all('SELECT id FROM people WHERE contact_name IS NOT NULL AND checked_at=0 LIMIT 500')) wantAvatar('person', p.id);
}
/** Foto grande, buscada só na hora de ver. */
export async function bigPhoto(jid) {
  const url = await wa().profilePictureUrl(jid, 'image', 15_000).catch(() => null);
  const r = url && (await fetch(url, { signal: AbortSignal.timeout(20_000) }));
  return r?.ok ? Buffer.from(await r.arrayBuffer()) : null;
}
async function drain() {
  working = true;
  while (queue.size && online()) {
    const [k, { kind, id }] = queue.entries().next().value;
    queue.delete(k);
    await fetchAvatar(kind, id).catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
  }
  working = false;
}
async function fetchAvatar(kind, id) {
  const table = kind === 'group' ? 'chats' : 'people';
  let url = null;
  try {
    url = await sock.profilePictureUrl(kind === 'group' ? st.getChat(id).jid : st.jidOf(id), 'preview', 15_000);
  } catch (e) {
    if (![401, 403, 404].includes(e?.output?.statusCode)) return; // sem conexão: tenta outro dia
  }
  let name = null;
  if (url) {
    const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return;
    name = 'avatar-' + token(9);
    fs.writeFileSync(st.mediaPath(name), Buffer.from(await r.arrayBuffer()));
    cloud.put(name);
  }
  setAvatar(table, id, name);
}
export function setAvatar(table, id, name) {
  const old = get(`SELECT avatar FROM ${table} WHERE id=?`, id)?.avatar;
  run(`UPDATE ${table} SET avatar=?, checked_at=? WHERE id=?`, name, Date.now(), id);
  if (old) st.dropMedia(old);
  if (old === name) return;
  if (table === 'chats') st.announceChat(id);
  else { st.announceUser(id); if (id === st.myId()) announceMe(); }
}
export async function refreshAbout(id) {
  const [r] = (await wa().fetchStatus(st.jidOf(id))) ?? [];
  const about = r?.status?.status;
  if (typeof about !== 'string') return;
  if (run('UPDATE people SET about=? WHERE id=? AND about<>?', about, id, about).changes) { st.announceUser(id); if (id === st.myId()) announceMe(); }
}

/* ---------- grupos ---------- */
export function applyGroup(g) {
  groupCache.set(g.id, g);
  const c = st.chatByJid(g.id);
  tx(() => {
    run('UPDATE chats SET name=?, description=?, created_at=?, created_by=?, admins_send=?, admins_edit=?, disappear=?, lid_mode=? WHERE id=?',
      g.subject || 'Grupo', g.desc || '', (g.creation || 0) * 1000, st.person(g.owner, g.ownerPn), +!!g.announce, +!!g.restrict, g.ephemeralDuration || 0, +(g.addressingMode === 'lid'), c.id);
    run('DELETE FROM members WHERE chat_id=?', c.id);
    for (const p of g.participants ?? []) {
      const id = st.person(p.id, p.phoneNumber, p.lid);
      if (id) run('INSERT OR REPLACE INTO members VALUES(?,?,?)', c.id, id, p.admin ? 'admin' : 'member');
    }
    run('UPDATE chats SET gone=? WHERE id=?', +!get('SELECT 1 FROM members WHERE chat_id=? AND user_id=?', c.id, st.myId()), c.id);
  });
  return c.id;
}
export async function refreshGroup(jid) {
  const id = applyGroup(await wa().groupMetadata(jid));
  st.announceChat(id);
  return id;
}

/* ---------- mensagens que chegam ---------- */
export const decode = (raw) => proto.WebMessageInfo.decode(raw);
const encode = (msg) => proto.WebMessageInfo.encode(proto.WebMessageInfo.fromObject({ ...msg, reactions: undefined, pollUpdates: undefined, userReceipt: undefined })).finish();
const whoOf = (key) => (key.fromMe ? st.myId() : key.participant ? st.person(key.participant, key.participantAlt) : st.person(key.remoteJid, key.remoteJidAlt));
const learnName = (id, name) => id && name && id !== st.myId() && run('UPDATE people SET name=? WHERE id=? AND name<>?', name, id, name).changes && st.announceUser(id);

function replyOf(ctx) {
  if (!ctx?.stanzaId || !ctx.quotedMessage) return {};
  const q = parseContent(ctx.quotedMessage);
  if (!q) return {};
  const senderId = st.person(ctx.participant) ?? st.myId();
  const text = mentions(q.text, q.ctx).text;
  if (ctx.remoteJid && isJidStatusBroadcast(ctx.remoteJid)) return { status: { userId: senderId, type: q.type, text: text.slice(0, 200) } };
  return { reply: JSON.stringify({ wid: ctx.stanzaId, senderId, type: q.type, text: text.slice(0, 500), meta: { name: q.meta.name, voice: q.meta.voice }, viewOnce: isViewOnce({ message: ctx.quotedMessage }) }) };
}

/** Guarda uma mensagem. Devolve {id, fresh} ou null quando não há o que mostrar. */
export function ingest(msg, { history = false, clientId = null } = {}) {
  msg = { ...msg, message: unwrap(msg.message) };
  const { key } = msg;
  if (!key?.id || !key.remoteJid) return null;
  if (isJidStatusBroadcast(key.remoteJid)) return ingestStatus(msg);
  const chat = st.chatByJid(key.remoteJid, key.remoteJidAlt);
  if (!chat) return null; // canais e listas de transmissão
  const old = get('SELECT * FROM messages WHERE chat_id=? AND wid=?', chat.id, key.id);
  if (old && !JSON.parse(old.meta).waiting) {
    if (key.fromMe && msg.status > old.status) setStatus(old, msg.status);
    return { id: old.id, fresh: false };
  }
  const senderId = whoOf(key) ?? chat.peer ?? 0;
  if (!key.fromMe) learnName(senderId, msg.pushName);

  const pin = normalizeMessageContent(msg.message)?.pinInChatMessage;
  let body;
  if (pin) {
    if (history || !applyPin(pin, msg)) return null;
    body = { type: 'system', meta: { event: 'pinned' } };
  } else if (msg.messageStubType === WAMessageStubType.REVOKE) body = { type: 'text', deleted: 1 };
  else body = parseContent(msg.message);
  const once = isViewOnce(msg);
  if (once) body = { ...(body ?? { type: 'image' }), ctx: body?.ctx, media: key.fromMe ? body?.media : null };
  body ??= parseStub(msg, senderId);
  if (!body) return null;

  const createdAt = (toNumber(msg.messageTimestamp) || Math.floor(Date.now() / 1000)) * 1000;
  const { ctx } = body;
  const secs = msg.ephemeralDuration || ctx?.expiration || 0;
  const expiresAt = secs ? createdAt + secs * 1000 : null;
  if (expiresAt && expiresAt < Date.now()) return null;
  const { text, ids } = mentions(body.text ?? '', ctx);
  const { reply = null, status } = replyOf(ctx);
  const meta = { ...body.meta, ...(ids.length ? { mentions: ids } : {}), ...(status ? { status } : {}) };
  const counts = !key.fromMe && !['system', 'call'].includes(body.type);
  let id;
  tx(() => {
    if (old) run('DELETE FROM messages WHERE id=?', old.id);
    id = old?.id ?? st.freeId('messages', createdAt);
    run(`INSERT INTO messages(id,wid,chat_id,remote_jid,participant,sender_id,from_me,client_id,type,text,meta,media,reply,forwarded,view_once,status,starred,deleted,expires_at,created_at,raw)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, key.id, chat.id, key.remoteJid, key.participant ?? null, senderId, +!!key.fromMe, clientId, body.type, text, JSON.stringify(meta), body.media ? JSON.stringify(body.media) : null, reply,
      +!!ctx?.isForwarded, +once, msg.status ?? (key.fromMe ? 1 : 2), +!!msg.starred, body.deleted ?? 0, expiresAt, createdAt, msg.message && !body.deleted ? encode(msg) : null);
    for (const r of msg.reactions ?? []) { const w = r.key && whoOf(r.key); if (w && r.text) run('INSERT OR REPLACE INTO reactions VALUES(?,?,?)', id, w, r.text); }
    for (const v of msg.pollUpdates ?? []) applyVote({ id, type: body.type, raw: null }, v, msg.message);
    for (const r of msg.userReceipt ?? []) applyReceipt(key.id, r);
    // Se eu respondi (pelo celular, por exemplo), já li o que veio antes.
    if (!history && !old) {
      if (key.fromMe) run('UPDATE chats SET unread=0, marked_unread=0 WHERE id=?', chat.id);
      else if (counts) run('UPDATE chats SET unread=unread+1 WHERE id=?', chat.id);
    }
  });
  return { id, fresh: !old, chatId: chat.id };
}
function ingestStatus(msg) {
  const { key } = msg;
  const body = parseContent(msg.message);
  if (!body || !['text', 'image', 'video'].includes(body.type) || isViewOnce(msg)) return null;
  const at = toNumber(msg.messageTimestamp) * 1000;
  const userId = whoOf(key);
  if (!userId || at + 864e5 < Date.now() || get('SELECT 1 FROM statuses WHERE wid=?', key.id)) return null;
  if (!key.fromMe) learnName(userId, msg.pushName);
  const argb = normalizeMessageContent(msg.message)?.extendedTextMessage?.backgroundArgb;
  const id = st.freeId('statuses', at);
  run('INSERT INTO statuses(id,wid,user_id,participant,type,text,bg,media,raw,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    id, key.id, userId, key.participant ?? null, body.type, body.text, argb != null ? '#' + ((argb >>> 0) & 0xffffff).toString(16).padStart(6, '0') : null, body.media ? JSON.stringify(body.media) : null, encode(msg), at, at + 864e5);
  st.announceStatus(id);
  return { id, status: true };
}
function applyPin(pin, msg) {
  const m = st.findMessage(pin.key);
  if (!m || m.deleted) return false;
  const on = pin.type === 1;
  const secs = msg.message?.messageContextInfo?.messageAddOnDurationInSecs || 604800;
  setPin(m, on ? Date.now() + secs * 1000 : 0);
  return on;
}
export function setPin(m, until) {
  run('UPDATE messages SET pinned=? WHERE id=?', until, m.id);
  st.announceMessage(m.id);
  st.announceChat(m.chat_id);
}
function setStatus(m, status) {
  // O ✓ só avança, a não ser quando o envio falha.
  if (status > m.status || (status === 0 && m.status === 1)) run('UPDATE messages SET status=? WHERE id=?', status, m.id);
  const now = get('SELECT * FROM messages WHERE id=?', m.id);
  hub.send('ticks', { chatId: m.chat_id, ticks: { [m.id]: st.tick(now) } });
}
/** Li em outro aparelho até esta mensagem. */
function readElsewhere(m) {
  const n = get("SELECT count(*) n FROM messages WHERE chat_id=? AND id>? AND from_me=0 AND type NOT IN('system','call')", m.chat_id, m.id).n;
  const c = st.getChat(m.chat_id);
  if (n >= c.unread && !c.marked_unread) return;
  run('UPDATE chats SET unread=min(unread,?), marked_unread=0 WHERE id=?', n, c.id);
  hub.send('read', { chatId: c.id, unread: Math.min(n, c.unread) });
}
function applyReceipt(wid, r) {
  const who = r.userJid && st.person(r.userJid);
  if (!who || who === st.myId()) return;
  const ms = (v) => { const n = v == null ? 0 : toNumber(v); return n ? n * 1000 : null; };
  const read = ms(r.readTimestamp) ?? ms(r.playedTimestamp);
  const got = ms(r.receiptTimestamp) ?? read;
  if (!got) return;
  run('INSERT INTO receipts VALUES(?,?,?,?) ON CONFLICT DO UPDATE SET delivered_at=coalesce(delivered_at,excluded.delivered_at), read_at=coalesce(read_at,excluded.read_at)', wid, who, got, read);
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('base64');
function applyVote(m, u, message) {
  const poll = pollOf(normalizeMessageContent(message ?? (m.raw && decode(m.raw).message)));
  const who = u.pollUpdateMessageKey && whoOf(u.pollUpdateMessageKey);
  if (!poll || !who || !u.vote) return;
  const chosen = new Set((u.vote.selectedOptions ?? []).map((o) => Buffer.from(o).toString('base64')));
  tx(() => {
    run('DELETE FROM votes WHERE msg_id=? AND user_id=?', m.id, who);
    poll.options.forEach((o, i) => chosen.has(sha(o.optionName)) && run('INSERT INTO votes VALUES(?,?,?)', m.id, who, i));
  });
}
export function applyEdit(m, body) {
  const { text, ids } = mentions(body.text ?? '', body.ctx);
  run('UPDATE messages SET text=?, meta=?, edited=? WHERE id=?', text, JSON.stringify({ ...JSON.parse(m.meta), mentions: ids }), Date.now(), m.id);
  st.announceMessage(m.id);
}
function updateMessage({ key, update }) {
  if (isJidStatusBroadcast(key.remoteJid ?? '')) {
    const s = get('SELECT * FROM statuses WHERE wid=?', key.id);
    if (s && update.message === null) st.dropStatus(s);
    return;
  }
  const m = st.findMessage(key);
  if (!m) return;
  if (update.messageStubType === WAMessageStubType.REVOKE || update.message === null) return void (m.deleted || st.markDeleted(m));
  const edited = update.message?.editedMessage?.message;
  if (edited) { const b = parseContent(edited); if (b && !m.deleted) applyEdit(m, b); }
  else if (update.message && JSON.parse(m.meta).waiting) {
    ingest({ key: { ...key, remoteJid: m.remote_jid, participant: m.participant }, messageTimestamp: m.created_at / 1000, ...update });
    st.announceMessage(m.id);
    return;
  }
  if (typeof update.starred === 'boolean') { run('UPDATE messages SET starred=? WHERE id=?', +update.starred, m.id); st.announceMessage(m.id); }
  if (update.pollUpdates?.length) { for (const u of update.pollUpdates) applyVote(m, u); st.announceMessage(m.id); }
  if (update.status != null) m.from_me ? setStatus(m, update.status) : update.status >= 4 && readElsewhere(m);
}

/* ---------- conversas e contatos ---------- */
const time = (v) => { const n = v == null ? 0 : toNumber(v); return n < 0 ? 8.64e15 : n > 0 && n < 1e12 ? n * 1000 : n; };
function applyChat(x, history) {
  const c = st.chatByJid(x.id, x.pnJid ?? x.lidJid, history);
  if (!c) return null;
  const set = (col, v) => run(`UPDATE chats SET ${col}=? WHERE id=?`, v, c.id);
  if (c.type === 'group' && x.name) set('name', x.name);
  if (x.archived != null) set('archived', +!!x.archived);
  if ('pinned' in x && (x.pinned != null || !history)) set('pinned', time(x.pinned));
  if ('muteEndTime' in x && (x.muteEndTime != null || !history)) set('muted_until', time(x.muteEndTime));
  if (x.ephemeralExpiration != null) set('disappear', x.ephemeralExpiration || 0);
  // Contagem positiva ao vivo é ignorada: quem conta as não lidas é o ingest.
  if (history && x.unreadCount > 0) set('unread', x.unreadCount);
  if (!history && x.unreadCount === 0) { set('unread', 0); set('marked_unread', 0); }
  if (x.unreadCount === -1 || x.markedAsUnread) set('marked_unread', 1);
  return c.id;
}
function applyContact(x) {
  if (!x.id || x.id.endsWith('@g.us')) { if (x.id && x.name) { const c = st.chatByJid(x.id); run('UPDATE chats SET name=? WHERE id=?', x.name, c.id); } return null; }
  const id = st.person(x.id, x.phoneNumber, x.lid);
  if (!id) return null;
  if ('name' in x && x.name === undefined && 'notify' in x && x.notify === undefined) run('UPDATE people SET contact_name=NULL WHERE id=?', id);
  if (x.name && x.name !== x.username) run('UPDATE people SET contact_name=? WHERE id=?', x.name, id);
  const push = x.notify || x.verifiedName || x.username;
  if (push && id !== st.myId()) run('UPDATE people SET name=? WHERE id=?', push, id);
  return id;
}
function setBlocked(list, type) {
  const ids = (list ?? []).filter(Boolean).map((j) => st.person(j)).filter(Boolean);
  const before = all('SELECT id FROM people WHERE blocked=1').map((p) => p.id);
  tx(() => {
    if (!type) run('UPDATE people SET blocked=0');
    for (const id of ids) run('UPDATE people SET blocked=? WHERE id=?', +(type !== 'remove'), id);
  });
  hub.send('users', { users: st.usersView([...before, ...ids]) });
}
function announceIngested(list, notify) {
  if (list.length > 25) return resync();
  for (const { id } of list) {
    const row = get('SELECT * FROM messages WHERE id=?', id);
    if (!row) continue;
    const message = st.messageView(row);
    hub.send('message', { message, users: st.usersView(st.msgPeople([message])), unread: st.getChat(row.chat_id).unread, notify });
    if (notify) pushMessage(message);
  }
}

/* ---------- eventos da Baileys, na ordem em que fazem sentido ---------- */
function handle(ev) {
  if (ev['creds.update']) { auth?.saveCreds(); if (link.paired) announceMe(); }
  if (ev['connection.update']) onConnection(ev['connection.update']).catch((e) => console.error('[conexão]', e));
  ensureMe();
  if (!st.myId()) return;

  for (const m of [ev['lid-mapping.update']].flat().filter(Boolean)) st.person(m.pn, m.lid);
  const hist = ev['messaging-history.set'];
  if (hist) {
    tx(() => {
      for (const m of hist.lidPnMappings ?? []) st.person(m.pn, m.lid);
      for (const c of hist.contacts ?? []) applyContact(c);
      for (const c of hist.chats ?? []) applyChat(c, true);
    });
    // O histórico vem do mais novo para o mais antigo; em blocos, para não travar a tela.
    const msgs = [...(hist.messages ?? [])].reverse();
    for (let i = 0; i < msgs.length; i += 500) tx(() => { for (const m of msgs.slice(i, i + 500)) try { ingest(m, { history: true }); } catch (e) { console.error('[histórico]', e.message); } });
    hub.send('history', { progress: hist.progress ?? null });
    resync();
    // Na primeira conexão as conversas chegam só agora: as fotos delas são pedidas aqui.
    if (online()) { wantAll(); archive(); }
  }
  const people = [...(ev['contacts.upsert'] ?? []), ...(ev['contacts.update'] ?? [])];
  if (people.length) {
    const ids = [];
    tx(() => { for (const x of people) {
      const id = applyContact(x);
      if (id) ids.push(id);
      if (x.imgUrl === 'changed' || x.imgUrl === 'removed') { const c = isJidGroup(x.id) && st.chatByJid(x.id); c ? wantAvatar('group', c.id, true) : id && wantAvatar('person', id, true); }
    } });
    if (ids.length > 25) resync(); else if (ids.length) st.announceContacts(ids);
  }
  for (const g of ev['groups.upsert'] ?? []) st.announceChat(applyGroup(g));
  for (const g of ev['groups.update'] ?? []) {
    groupCache.delete(g.id);
    const c = st.chatByJid(g.id);
    for (const [k, col, f] of [['subject', 'name'], ['desc', 'description', (v) => v ?? ''], ['announce', 'admins_send', Number], ['restrict', 'admins_edit', Number], ['ephemeralDuration', 'disappear', (v) => v || 0]]) if (g[k] !== undefined) run(`UPDATE chats SET ${col}=? WHERE id=?`, f ? f(g[k]) : g[k], c.id);
    st.announceChat(c.id);
  }
  for (const u of [ev['group-participants.update']].flat().filter(Boolean)) {
    groupCache.delete(u.id);
    const c = st.chatByJid(u.id);
    for (const p of u.participants ?? []) {
      const id = typeof p === 'string' ? st.person(p) : st.person(p.id, p.phoneNumber, p.lid);
      if (!id) continue;
      if (u.action === 'remove') run('DELETE FROM members WHERE chat_id=? AND user_id=?', c.id, id);
      else if (u.action === 'add') run("INSERT OR IGNORE INTO members VALUES(?,?,'member')", c.id, id);
      else if (['promote', 'demote'].includes(u.action)) run('INSERT OR REPLACE INTO members VALUES(?,?,?)', c.id, id, u.action === 'promote' ? 'admin' : 'member');
      if (id === st.myId() && ['add', 'remove'].includes(u.action)) { run('UPDATE chats SET gone=? WHERE id=?', +(u.action === 'remove'), c.id); if (u.action === 'add' && online()) refreshGroup(u.id).catch(() => {}); }
    }
    st.announceChat(c.id);
  }
  for (const c of [...(ev['chats.upsert'] ?? []), ...(ev['chats.update'] ?? [])]) { const id = applyChat(c, false); if (id) st.announceChat(id); }

  const up = ev['messages.upsert'];
  if (up) {
    const list = [];
    for (const m of up.messages) { stickers.onPeerResponse(m.message); const r = ingest(m, { clientId: sending.get(m.key?.id) ?? null }); if (r && !r.status && (r.fresh || r.chatId)) list.push(r); }
    announceIngested(list, up.type === 'notify');
    archive();
  }
  for (const u of ev['messages.update'] ?? []) updateMessage(u);
  for (const { key, reaction } of ev['messages.reaction'] ?? []) {
    const m = st.findMessage(key);
    const who = reaction.key && whoOf(reaction.key);
    if (m && who) setReaction(m, who, reaction.text);
  }
  const ticks = new Map();
  for (const { key, receipt } of ev['message-receipt.update'] ?? []) {
    applyReceipt(key.id, receipt);
    const s = isJidStatusBroadcast(key.remoteJid ?? '') && get('SELECT id FROM statuses WHERE wid=?', key.id);
    if (s) { st.announceStatus(s.id); continue; }
    const m = st.findMessage(key);
    // Se alguém recebeu, foi enviada, mesmo que a confirmação do envio ainda não tenha chegado.
    if (m?.from_me && m.status === 1) run('UPDATE messages SET status=2 WHERE id=?', (m.status = 2, m.id));
    if (m?.from_me) ticks.set(m.chat_id, { ...ticks.get(m.chat_id), [m.id]: st.tick(m) });
    else if (m && receipt.readTimestamp && st.person(receipt.userJid) === st.myId()) readElsewhere(m);
  }
  for (const [chatId, t] of ticks) hub.send('ticks', { chatId, ticks: t });
  const del = ev['messages.delete'];
  if (del?.keys) st.removeMessages(del.keys.map(st.findMessage).filter(Boolean));
  else if (del?.all) { const c = st.chatByJid(del.jid, null, false); if (c) st.clearChat(c, false); }
  for (const jid of ev['chats.delete'] ?? []) { const c = st.chatByJid(jid, null, false); if (c) st.clearChat(c, true); }

  if (ev['blocklist.set']) setBlocked(ev['blocklist.set'].blocklist);
  if (ev['blocklist.update']) setBlocked(ev['blocklist.update'].blocklist, ev['blocklist.update'].type);
  if (ev['presence.update']) onPresence(ev['presence.update']);
  for (const c of ev.call ?? []) onCall(c);
}
export function setReaction(m, who, text) {
  if (text) run('INSERT OR REPLACE INTO reactions VALUES(?,?,?)', m.id, who, text);
  else run('DELETE FROM reactions WHERE msg_id=? AND user_id=?', m.id, who);
  st.announceMessage(m.id);
}
function onPresence({ id: jid, presences }) {
  const c = st.chatByJid(jid, null, false);
  for (const [who, p] of Object.entries(presences ?? {})) {
    const id = st.person(who);
    if (!id || id === st.myId()) continue;
    const state = p.lastKnownPresence;
    const kind = { composing: 'text', recording: 'voice' }[state] ?? null;
    if (c) hub.send('typing', { chatId: c.id, userId: id, kind });
    if (c?.type === 'group') continue;
    st.presence.set(id, { online: state !== 'unavailable', lastSeen: p.lastSeen ? p.lastSeen * 1000 : st.presence.get(id)?.lastSeen });
    st.announceUser(id);
  }
}
const calls = new Map();
function onCall(c) {
  if (c.status === 'offer' && !c.offline) {
    const userId = st.person(c.callerPn, c.from);
    calls.set(c.id, { callId: c.id, from: c.from });
    hub.send('call', { callId: c.id, video: !!c.isVideo, group: !!c.isGroup, userId, users: st.usersView([userId]) });
    pushCall(userId, c.isVideo);
  } else if (['timeout', 'reject', 'accept', 'terminate'].includes(c.status) && calls.delete(c.id)) hub.send('call:end', { callId: c.id });
}
export async function rejectCall(id) {
  const c = calls.get(id) ?? fail(404, 'Esta chamada já terminou');
  await wa().rejectCall(c.callId, c.from);
  calls.delete(id);
  hub.send('call:end', { callId: id });
}

/* ---------- enviar ---------- */
const sending = new Map(); // id no WhatsApp -> clientId
/** O mesmo clientId sempre gera o mesmo id: reenviar depois de uma queda não duplica a mensagem. */
export async function deliver(c, content, options = {}, clientId = token()) {
  const messageId = '3EB0' + crypto.createHash('sha256').update(clientId).digest('hex').slice(0, 18).toUpperCase();
  sending.set(messageId, clientId);
  try {
    const msg = await wa().sendMessage(st.sendJid(c), content, { messageId, ...(c.disappear ? { ephemeralExpiration: c.disappear } : {}), ...options });
    const r = ingest(msg, { clientId });
    if (!r) fail(400, 'O WhatsApp não aceitou esta mensagem');
    if (r.fresh) announceIngested([r], false);
    return get('SELECT * FROM messages WHERE id=?', r.id);
  } catch (e) {
    throw waError(e);
  } finally {
    sending.delete(messageId);
  }
}

/* ---------- guardar as mídias no Drive antes que o WhatsApp as apague ---------- */
// 'novas' (padrão): o que chega a partir de agora; 'todas': também as antigas; 'nao': só o que for aberto.
export const archiveMode = () => setting('guardar') ?? 'novas';
const lost = new Set();
let archiving = false, more = false;
export async function archive() {
  if (!config.cloud || archiveMode() === 'nao' || !online()) return;
  if (archiving) { more = true; return; }
  more = false;
  if (!setting('guardar_desde')) setSetting('guardar_desde', String(Date.now() - 864e5));
  archiving = true;
  try {
    for (let before = Number.MAX_SAFE_INTEGER; online() && archiveMode() !== 'nao';) {
      const since = archiveMode() === 'todas' ? 0 : Number(setting('guardar_desde'));
      const rows = all("SELECT id, media FROM messages WHERE media IS NOT NULL AND view_once=0 AND deleted=0 AND id<? AND id>=? ORDER BY id DESC LIMIT 200", before, since);
      if (!rows.length) break;
      before = rows.at(-1).id;
      for (const m of rows) {
        const name = 'm' + m.id;
        if (!online() || cloud.has(name) || lost.has(name) || JSON.parse(m.media).size > config.maxUpload) continue;
        while (cloud.backlog() > 3 && online()) await new Promise((r) => setTimeout(r, 2000));
        const seen = fs.existsSync(st.mediaPath(name));
        await ensureMedia(name, true).then(() => seen || cloud.fade(name), () => lost.add(name));
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  } finally { archiving = false; }
  if (more && online()) return archive();
}

/* ---------- mídia: baixada quando a tela pede ---------- */
const loading = new Map();
export function ensureMedia(id, quiet = false) {
  const file = st.mediaPath(id);
  if (fs.existsSync(file)) return cloud.ensure(id).then(() => file);
  if (!loading.has(id)) loading.set(id, cloud.ensure(id).then((has) => (has ? file : download(id, file, quiet))).finally(() => loading.delete(id)));
  return loading.get(id);
}
export const rawOf = (id) => get(`SELECT raw FROM ${id[0] === 's' ? 'statuses' : 'messages'} WHERE id=?`, Number(id.slice(1)))?.raw;
async function download(id, file, quiet) {
  const raw = rawOf(id) ?? fail(404, 'Arquivo não encontrado');
  const tmp = `${file}.${token(6)}.tmp`;
  try {
    const stream = await downloadMediaMessage(decode(raw), 'stream', {}, { logger, reuploadRequest: (m) => (quiet ? fail(404, 'Venceu') : wa().updateMediaMessage(m)) });
    await pipeline(stream, fs.createWriteStream(tmp));
    fs.renameSync(tmp, file);
    cloud.put(id);
    return file;
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    if (debug) console.warn(e);
    fail(404, 'Este arquivo não está mais disponível no WhatsApp. Veja no celular.');
  }
}
/** Som que acompanha uma figurinha recebida ou enviada. */
export async function stickerSound(id) {
  const x = normalizeMessageContent(decode(rawOf(id) ?? fail(404, 'Sem som')).message)?.stickerMessage?.audioMessage ?? fail(404, 'Sem som');
  const out = [];
  try { for await (const b of await downloadContentFromMessage(x, 'audio')) out.push(b); } catch { fail(404, 'O som não está mais disponível no WhatsApp'); }
  return { data: Buffer.concat(out), mime: x.mimetype || 'audio/ogg' };
}

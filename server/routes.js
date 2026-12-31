import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { normalizeMessageContent } from 'baileys';
import express from 'express';
import sharp from 'sharp';
import * as cloud from './cloud.js';
import { config } from './config.js';
import { all, get, run, setSetting, setting } from './db.js';
import { hub } from './hub.js';
import { webmToOgg } from './ogg.js';
import { publicKey, subscribe } from './push.js';
import * as stickers from './stickers.js';
import * as st from './store.js';
import { fail, need, parsePhone, str, token } from './util.js';
import * as W from './wa.js';

export const api = express.Router();
api.use((req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
  // Cabeçalho próprio + origem: outro site aberto no navegador não consegue usar o seu WhatsApp.
  const site = req.get('sec-fetch-site');
  if ((site && !['same-origin', 'none'].includes(site)) || (req.method !== 'GET' && !req.get('x-mss'))) return res.status(403).json({ error: 'Requisição recusada' });
  next();
});
const json = express.json({ limit: '1mb' });
api.use((req, res, next) => (req.path === '/files' ? next() : json(req, res, next)));
/** Chama o WhatsApp e traduz o erro, se houver. */
const wa = async (fn) => {
  try { return await fn(W.wa()); } catch (e) { throw W.waError(e); }
};
const intq = (v) => Math.trunc(Number(v)) || 0;
const ok = { ok: true };

/* ---------- conexão ---------- */
api.get('/link', (req, res) => res.json({ ...W.link, me: st.myId(), clientId: W.link.status === 'drive' ? cloud.clientId() : undefined }));
api.post('/drive', (req, res) => { need(W.link.status === 'drive', 409, 'O Drive já está vinculado'); res.json({ url: cloud.authUrl(req.body ?? {}, req.socket.localPort) }); });
api.post('/link/retry', async (req, res) => { await W.retry(); res.json(ok); });
api.post('/link/code', async (req, res) => res.json({ code: await W.pairCode(parsePhone(req.body?.phone)) }));
api.use((req, res, next) => (W.link.paired && st.myId() ? next() : res.status(401).json({ error: 'Conecte seu WhatsApp' })));
api.post('/link/logout', async (req, res) => { await W.logout(); res.json(ok); });

api.get('/push', (req, res) => res.json({ key: publicKey }));
api.post('/push', (req, res) => { subscribe(req.body); res.json(ok); });

api.get('/bootstrap', (req, res) => {
  const chats = st.listChats();
  const statuses = st.listStatuses();
  const contacts = st.listContacts();
  const blocked = all('SELECT id FROM people WHERE blocked=1').map((p) => p.id);
  const ids = [...chats.flatMap(st.chatPeople), ...contacts.map((c) => c.userId), ...statuses.flatMap((s) => [s.userId, ...(s.views ?? []).map((v) => v.userId)]), ...blocked, st.myId()];
  res.json({ me: W.meView(), link: W.link.status, cloud: config.cloud, archive: W.archiveMode(), look: lookNow(), drive: cloud.problem(), chats, statuses, contacts, users: st.usersView(ids), maxUpload: config.maxUpload });
});

/* ---------- perfil ---------- */
const upload = (id) => (/^[\w-]+$/.test(id ?? '') && get('SELECT * FROM files WHERE id=?', id)) || fail(400, 'Envie o arquivo de novo');
// No Android, o sharp devolve memória compartilhada, que a rede não aceita enviar: a cópia resolve.
const own = (b) => Buffer.from(b);
const avatarImage = async (id) => sharp(st.filePath(upload(id).id)).rotate().resize(640, 640, { fit: 'cover' }).jpeg({ quality: 85 }).toBuffer().then(own).catch(() => fail(400, 'Foto inválida'));
async function changePhoto(jid, id, table, row) {
  if (!id) {
    await wa((s) => s.removeProfilePicture(jid));
    return W.setAvatar(table, row, null);
  }
  const img = await avatarImage(id);
  await wa((s) => s.updateProfilePicture(jid, img));
  const name = 'avatar-' + token(9);
  fs.writeFileSync(st.mediaPath(name), img);
  cloud.put(name);
  W.setAvatar(table, row, name);
}
const WHO = { all: 'all', contacts: 'contacts', none: 'none' };
const PRIVACY = {
  lastSeen: ['last', 'updateLastSeenPrivacy'], photo: ['profile', 'updateProfilePicturePrivacy'], about: ['status', 'updateStatusPrivacy'], groups: ['groupadd', 'updateGroupsAddPrivacy'],
};
api.patch('/me', async (req, res) => {
  const b = req.body ?? {};
  const me = st.myId();
  if ('name' in b) { const name = str(b.name, 25, { required: true, name: 'Nome' }); await wa((s) => s.updateProfileName(name)); W.setMyName(name); }
  if ('about' in b) { const about = str(b.about, 139); await wa((s) => s.updateProfileStatus(about)); run('UPDATE people SET about=? WHERE id=?', about, me); }
  if ('avatar' in b) await changePhoto(st.jidOf(me), b.avatar, 'people', me);
  for (const [k, v] of Object.entries(b.privacy ?? {})) {
    if (k === 'readReceipts') { const x = v ? 'all' : 'none'; await wa((s) => s.updateReadReceiptsPrivacy(x)); W.profile.privacy.readreceipts = x; }
    else if (Object.hasOwn(PRIVACY, k) && Object.hasOwn(WHO, v) && !(k === 'groups' && v === 'none')) { const [field, fn] = PRIVACY[k]; await wa((s) => s[fn](v)); W.profile.privacy[field] = v; }
  }
  W.announceMe();
  res.json(W.meView());
});

/* ---------- contatos ---------- */
async function lookup(phone) {
  const [r] = (await wa((s) => s.onWhatsApp(phone))) ?? [];
  // O WhatsApp devolve o número como ele conhece (no Brasil, às vezes sem o nono dígito).
  return r?.exists ? st.person(r.jid, r.jid.endsWith('@lid') ? phone.slice(1) + '@s.whatsapp.net' : null) : null;
}
api.get('/lookup', async (req, res) => {
  const phone = parsePhone(req.query.phone);
  const id = get('SELECT id FROM people WHERE pn=? AND contact_name IS NOT NULL', phone.slice(1) + '@s.whatsapp.net')?.id ?? (await lookup(phone));
  res.json({ phone, user: id ? st.userView(id) : null });
});
api.post('/contacts', async (req, res) => {
  const name = str(req.body?.name, 100, { required: true, name: 'Nome' });
  const phone = parsePhone(req.body?.phone);
  const id = get('SELECT id FROM people WHERE pn=?', phone.slice(1) + '@s.whatsapp.net')?.id ?? (await lookup(phone));
  need(id, 404, 'Este número não tem WhatsApp');
  await wa((s) => s.addOrEditContact(st.jidOf(id), { fullName: name, firstName: name.split(/\s+/)[0], saveOnPrimaryAddressbook: true }));
  run('UPDATE people SET contact_name=? WHERE id=?', name, id);
  st.announceContacts([id]);
  res.json({ userId: id });
});
api.delete('/contacts/:id', async (req, res) => {
  const id = intq(req.params.id);
  await wa((s) => s.removeContact(st.jidOf(id)));
  run('UPDATE people SET contact_name=NULL WHERE id=?', id);
  st.announceContacts([id]);
  res.json(ok);
});
api.put('/blocks/:id', async (req, res) => {
  const id = intq(req.params.id);
  need(id !== st.myId(), 400, 'Não dá para bloquear você');
  await wa((s) => s.updateBlockStatus(st.jidOf(id), req.body?.on ? 'block' : 'unblock'));
  run('UPDATE people SET blocked=? WHERE id=?', +!!req.body?.on, id);
  st.announceUser(id);
  res.json(ok);
});

/* ---------- arquivos ---------- */
const TYPE = /^[\w.+-]+\/[\w.+-]+$/;
api.post('/files', async (req, res) => {
  const tooBig = `Arquivo grande demais (limite de ${Math.round(config.maxUpload / 1048576)} MB)`;
  if (Number(req.get('content-length')) > config.maxUpload) fail(413, tooBig);
  const mime = (req.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const type = TYPE.test(mime) ? mime : 'application/octet-stream';
  const id = token(18);
  let size = 0;
  const counter = new Transform({
    transform(chunk, _, cb) {
      size += chunk.length;
      cb(size > config.maxUpload ? Object.assign(new Error(tooBig), { tooBig }) : null, chunk);
    },
  });
  try {
    await pipeline(req, counter, fs.createWriteStream(st.filePath(id)));
  } catch (e) {
    fs.rmSync(st.filePath(id), { force: true });
    fail(e.tooBig ? 413 : 400, e.tooBig || 'O envio foi interrompido');
  }
  if (!size) {
    fs.rmSync(st.filePath(id), { force: true });
    fail(400, 'Arquivo vazio');
  }
  const name = String(req.query.name || 'arquivo').replace(/[\u0000-\u001f/\\]/g, '_').slice(0, 200);
  run('INSERT INTO files(id,mime,size,name,created_at) VALUES(?,?,?,?,?)', id, type, size, name, Date.now());
  res.json({ id, mime: type, size, name });
});
const CACHE = config.cloud ? 'no-store' : 'private, max-age=86400'; // com o Drive, nem o navegador guarda cópia
const REMOTE = /^[ms]\d{10,16}$/;
/** m123 = mídia de mensagem, s123 = de status, avatar-x = foto de perfil, o resto = enviado por mim. */
async function locate(id) {
  if (/^(avatar|fig|fundo)-[\w-]+$/.test(id)) await cloud.ensure(id);
  if (/^(avatar|fundo)-[\w-]+$/.test(id)) return { file: st.mediaPath(id), mime: 'image/jpeg', name: 'foto.jpg' };
  if (REMOTE.test(id)) {
    const media = get(`SELECT media FROM ${id[0] === 's' ? 'statuses' : 'messages'} WHERE id=?${id[0] === 's' ? '' : ' AND view_once=0'}`, Number(id.slice(1)))?.media;
    need(media, 404, 'Arquivo não encontrado');
    return { ...JSON.parse(media), file: await W.ensureMedia(id) };
  }
  const f = /^[\w-]+$/.test(id) && get('SELECT * FROM files WHERE id=?', id);
  need(f, 404, 'Arquivo não encontrado');
  return { file: st.filePath(f.id), mime: f.mime, name: f.name };
}
// Só estes tipos abrem dentro do app; o resto é sempre baixado (um HTML recebido nunca roda aqui).
const INLINE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/[\w.+-]+|audio\/[\w.+-]+)$/;
api.get('/files/:id', async (req, res) => {
  const { id } = req.params;
  if ('thumb' in req.query) {
    const raw = REMOTE.test(id) && W.rawOf(id);
    const c = raw && normalizeMessageContent(W.decode(raw).message);
    const t = (c?.videoMessage ?? c?.ptvMessage ?? c?.imageMessage)?.jpegThumbnail;
    need(t?.length, 404, 'Sem miniatura');
    return res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': CACHE }).send(Buffer.from(t));
  }
  if ('sound' in req.query) {
    const saved = id.startsWith('fig-') && get('SELECT mime FROM sounds WHERE id=?', id);
    need(saved || (REMOTE.test(id) && id[0] === 'm'), 404, 'Sem som');
    const s = saved ? { mime: saved.mime, data: (await cloud.ensure(stickers.soundOf(id))) && (await fs.promises.readFile(st.filePath(stickers.soundOf(id)))) } : await W.stickerSound(id);
    need(s.data && INLINE.test(s.mime.split(';')[0]), 404, 'Sem som');
    return res.set({ 'Content-Type': s.mime.split(';')[0], 'Cache-Control': CACHE }).send(s.data);
  }
  const f = await locate(id);
  if ('lottie' in req.query) {
    const json = f.mime === stickers.LOTTIE && stickers.animation(await fs.promises.readFile(f.file));
    need(json, 404, 'Animação não encontrada');
    return res.set('Cache-Control', CACHE).json(json);
  }
  const inline = INLINE.test(f.mime) && !('download' in req.query);
  res.set({
    'Content-Type': inline ? f.mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': CACHE,
  });
  res.sendFile(path.basename(f.file), { root: path.dirname(f.file), dotfiles: 'allow', cacheControl: false }, (e) => {
    if (e && !res.headersSent) res.status(404).json({ error: 'Arquivo não encontrado' });
  });
});

/* ---------- conversas ---------- */
/** Ao abrir: pede presença, foto e recado atualizados. */
function touch(c) {
  if (!W.online()) return;
  W.wa().presenceSubscribe(st.sendJid(c)).catch(() => {});
  if (c.type === 'group') {
    W.wantAvatar('group', c.id);
    for (const m of all('SELECT user_id AS id FROM members WHERE chat_id=? LIMIT 40', c.id)) W.wantAvatar('person', m.id);
  } else {
    W.wantAvatar('person', c.peer);
    W.refreshAbout(c.peer).catch(() => {});
  }
}
api.post('/chats/direct', async (req, res) => {
  const { userId, phone } = req.body ?? {};
  const id = userId ? st.getPerson(intq(userId))?.id : await lookup(parsePhone(phone));
  need(id, 404, 'Este número não tem WhatsApp');
  res.json(st.chatOut(st.chatByJid(st.jidOf(id)).id));
});
const statusOf = (r) => String(r.status);
api.post('/chats/group', async (req, res) => {
  const b = req.body ?? {};
  const name = str(b.name, 100, { required: true, name: 'Nome do grupo' });
  const ids = (Array.isArray(b.members) ? b.members : []).map(intq);
  need(ids.length, 400, 'Escolha pelo menos uma pessoa');
  const g = await wa((s) => s.groupCreate(name, ids.map(st.jidOf)));
  const id = W.applyGroup(g);
  if (b.avatar) await changePhoto(g.id, b.avatar, 'chats', id).catch(() => {});
  const out = st.chatOut(id);
  hub.send('chat', out);
  res.json({ ...out, refused: ids.filter((x) => !out.chat.members.some((m) => m.id === x)) });
});
api.get('/chats/:id', (req, res) => {
  const c = st.needChat(req.params.id);
  touch(c);
  res.json(st.chatOut(c.id));
});
const group = (req) => { const c = st.needChat(req.params.id); need(c.type === 'group', 400, 'Só vale para grupos'); return c; };
api.patch('/chats/:id', async (req, res) => {
  const b = req.body ?? {};
  const c = st.needChat(req.params.id);
  const set = (col, v) => run(`UPDATE chats SET ${col}=? WHERE id=?`, v, c.id);
  if ('disappear' in b) {
    need([0, 86400, 604800, 7776000].includes(b.disappear), 400, 'Duração inválida');
    await wa((s) => (c.type === 'group' ? s.groupToggleEphemeral(c.jid, b.disappear) : s.sendMessage(st.sendJid(c), { disappearingMessagesInChat: b.disappear })));
    set('disappear', b.disappear);
  }
  if ('name' in b) { group(req); const name = str(b.name, 100, { required: true, name: 'Nome do grupo' }); await wa((s) => s.groupUpdateSubject(c.jid, name)); set('name', name); }
  if ('description' in b) { group(req); const d = str(b.description, 2000); await wa((s) => s.groupUpdateDescription(c.jid, d || undefined)); set('description', d); }
  if ('avatar' in b) { group(req); await changePhoto(c.jid, b.avatar, 'chats', c.id); }
  if ('adminsSend' in b) { group(req); await wa((s) => s.groupSettingUpdate(c.jid, b.adminsSend ? 'announcement' : 'not_announcement')); set('admins_send', +!!b.adminsSend); }
  if ('adminsEdit' in b) { group(req); await wa((s) => s.groupSettingUpdate(c.jid, b.adminsEdit ? 'locked' : 'unlocked')); set('admins_edit', +!!b.adminsEdit); }
  st.announceChat(c.id);
  res.json(ok);
});
/** Última mensagem no formato que o WhatsApp pede para sincronizar arquivar, limpar etc. */
const lastOf = (c) => {
  const m = get("SELECT * FROM messages WHERE chat_id=? AND type NOT IN('system','call') ORDER BY id DESC LIMIT 1", c.id);
  return m ? [{ key: st.keyOf(m), messageTimestamp: Math.floor(m.created_at / 1000) }] : [];
};
api.patch('/chats/:id/mine', async (req, res) => {
  const b = req.body ?? {};
  const c = st.needChat(req.params.id);
  const set = (col, v) => run(`UPDATE chats SET ${col}=? WHERE id=?`, v, c.id);
  if ('pinned' in b) {
    if (b.pinned) need(get('SELECT count(*) n FROM chats WHERE pinned>0').n < 3, 400, 'O WhatsApp deixa fixar até 3 conversas');
    await wa((s) => s.chatModify({ pin: !!b.pinned }, c.jid));
    set('pinned', b.pinned ? Date.now() : 0);
  }
  if ('archived' in b) { await wa((s) => s.chatModify({ archive: !!b.archived, lastMessages: lastOf(c) }, c.jid)); set('archived', +!!b.archived); }
  if ('mutedUntil' in b) { const t = Math.max(0, Math.min(intq(b.mutedUntil), 8.64e15)); await wa((s) => s.chatModify({ mute: t || null }, c.jid)); set('muted_until', t); }
  if ('markedUnread' in b) { await wa((s) => s.chatModify({ markRead: !b.markedUnread, lastMessages: lastOf(c) }, c.jid)); set('marked_unread', +!!b.markedUnread); }
  st.announceChat(c.id);
  res.json(ok);
});
api.post('/chats/:id/clear', async (req, res) => {
  const c = st.needChat(req.params.id);
  const remove = !!req.body?.remove;
  need(!remove || c.type === 'direct' || c.gone, 400, 'Saia do grupo antes de apagar a conversa');
  const lastMessages = lastOf(c);
  if (lastMessages.length) await wa((s) => s.chatModify(remove ? { delete: true, lastMessages } : { clear: true, lastMessages }, c.jid));
  st.clearChat(c, remove);
  res.json(ok);
});
api.post('/chats/:id/read', async (req, res) => {
  const c = st.needChat(req.params.id);
  const rows = c.unread ? all("SELECT * FROM messages WHERE chat_id=? AND from_me=0 AND deleted=0 AND type NOT IN('system','call') ORDER BY id DESC LIMIT ?", c.id, Math.min(c.unread, 500)) : [];
  if (rows.length) await wa((s) => s.readMessages(rows.map(st.keyOf)));
  if (c.marked_unread) await wa((s) => s.chatModify({ markRead: true, lastMessages: lastOf(c) }, c.jid));
  run('UPDATE chats SET unread=0, marked_unread=0 WHERE id=?', c.id);
  hub.send('read', { chatId: c.id, unread: 0 });
  res.json(ok);
});
/** Pede ao celular mensagens mais antigas do que as que estão aqui. Elas chegam depois, pelo evento "history". */
api.post('/chats/:id/older', async (req, res) => {
  const c = st.needChat(req.params.id);
  const m = get("SELECT * FROM messages WHERE chat_id=? AND type NOT IN('system','call') ORDER BY id LIMIT 1", c.id);
  need(m, 400, 'Não há mensagens nesta conversa para buscar a partir delas');
  await wa((s) => s.fetchMessageHistory(50, st.keyOf(m), m.created_at));
  res.json(ok);
});

/* membros */
const memberJid = (c, id) => { const p = st.getPerson(id) ?? fail(404, 'Pessoa não encontrada'); return (c.lid_mode && p.lid) || p.pn || p.lid; };
async function members(c, ids, action) {
  const r = await wa((s) => s.groupParticipantsUpdate(c.jid, ids.map((id) => (action === 'add' ? st.jidOf(id) : memberJid(c, id))), action));
  await W.refreshGroup(c.jid).catch(() => {});
  return r ?? [];
}
api.post('/chats/:id/members', async (req, res) => {
  const c = group(req);
  const ids = (req.body?.ids ?? []).map(intq);
  need(ids.length, 400, 'Escolha pelo menos uma pessoa');
  const r = await members(c, ids, 'add');
  const refused = r.filter((x) => !['200', '409'].includes(statusOf(x))).map((x) => st.person(x.jid, x.phoneNumber)).filter(Boolean);
  res.json({ added: ids.filter((id) => !refused.includes(id)), refused });
});
api.patch('/chats/:id/members/:uid', async (req, res) => {
  const [r] = await members(group(req), [intq(req.params.uid)], req.body?.role === 'admin' ? 'promote' : 'demote');
  need(!r || statusOf(r) === '200', 400, 'O WhatsApp não permitiu esta mudança');
  res.json(ok);
});
api.delete('/chats/:id/members/:uid', async (req, res) => {
  const c = group(req);
  const id = intq(req.params.uid);
  if (id === st.myId()) {
    await wa((s) => s.groupLeave(c.jid));
    run('DELETE FROM members WHERE chat_id=? AND user_id=?', c.id, id);
    run('UPDATE chats SET gone=1 WHERE id=?', c.id);
    st.announceChat(c.id);
  } else {
    const [r] = await members(c, [id], 'remove');
    need(!r || statusOf(r) === '200', 400, 'O WhatsApp não permitiu remover esta pessoa');
  }
  res.json(ok);
});
const inviteLink = (code) => ({ link: `https://chat.whatsapp.com/${code ?? fail(400, 'Não consegui o link do grupo')}` });
api.get('/chats/:id/invite', async (req, res) => { const c = group(req); res.json(inviteLink(await wa((s) => s.groupInviteCode(c.jid)))); });
api.post('/chats/:id/invite', async (req, res) => { const c = group(req); res.json(inviteLink(await wa((s) => s.groupRevokeInvite(c.jid)))); });
const code = (req) => (/^[\w-]{10,40}$/.test(req.params.code) ? req.params.code : fail(400, 'Convite inválido'));
api.get('/invite/:code', async (req, res) => {
  const g = await wa((s) => s.groupGetInviteInfo(code(req)));
  const c = get('SELECT * FROM chats WHERE jid=? AND gone=0', g.id);
  res.json({ id: c?.id ?? 0, name: g.subject, description: g.desc ?? '', avatar: null, count: g.size ?? g.participants?.length ?? 0, joined: !!c });
});
api.post('/invite/:code', async (req, res) => {
  const jid = await wa((s) => s.groupAcceptInvite(code(req)));
  need(jid, 400, 'Pedido enviado. Um admin precisa aprovar sua entrada.');
  res.json(st.chatOut(await wa(() => W.refreshGroup(jid))));
});

/* ---------- mensagens ---------- */
const LIVE = '(expires_at IS NULL OR expires_at>?)';
api.get('/chats/:id/messages', (req, res) => {
  const c = st.needChat(req.params.id);
  const n = 50;
  const { before, after, around } = req.query;
  const older = (id, k) => all(`SELECT * FROM messages WHERE chat_id=? AND ${LIVE} AND id<? ORDER BY id DESC LIMIT ?`, c.id, Date.now(), id, k).reverse();
  const newer = (id, k) => all(`SELECT * FROM messages WHERE chat_id=? AND ${LIVE} AND id>? ORDER BY id LIMIT ?`, c.id, Date.now(), id, k);
  let rows;
  if (around) rows = [...older(intq(around) + 1, n / 2), ...newer(intq(around), n / 2)];
  else if (after) rows = newer(intq(after), n);
  else { rows = older(before ? intq(before) : Number.MAX_SAFE_INTEGER, n); if (!before) touch(c); }
  const first = rows[0]?.id;
  const last = rows.at(-1)?.id;
  res.json({ ...st.msgsOut(rows), more: !!first && older(first, 1).length > 0, newer: !!last && newer(last, 1).length > 0 });
});

/** Troca "@[12]" pelo formato do WhatsApp: "@5511..." + lista de identificadores. */
function encodeMentions(c, text) {
  const list = [];
  const out = text.replace(/@\[(\d+)\]/g, (_, id) => {
    const p = st.getPerson(Number(id));
    if (!p) return '@alguém';
    if (c.type !== 'group') return '@' + (p.contact_name || p.name || st.digits(p.pn ?? p.lid));
    const jid = memberJid(c, p.id);
    list.push(jid);
    return '@' + st.digits(jid);
  });
  return { text: out, mentions: list };
}
const num = (v, max) => (Number.isFinite(v) && v >= 0 ? Math.min(v, max) : undefined);
const vtext = (s) => s.replace(/([\\,;])/g, '\\$1').replace(/\n/g, ' ');

/** Monta o conteúdo para a Baileys. Devolve também o arquivo local, para não baixar de volta o que acabei de enviar. */
async function compose(c, b) {
  const meta = b.meta ?? {};
  const { text, mentions } = encodeMentions(c, str(b.text, 10_000, { required: b.type === 'text', name: 'Mensagem' }));
  const cap = { caption: text || undefined, mentions };
  if (b.type === 'text') return { content: { text, mentions } };
  if (b.type === 'location') {
    need(Math.abs(meta.lat) <= 90 && Math.abs(meta.lng) <= 180, 400, 'Localização inválida');
    return { content: { location: { degreesLatitude: meta.lat, degreesLongitude: meta.lng } } };
  }
  if (b.type === 'contact') {
    const name = str(meta.name, 100, { required: true, name: 'Nome' });
    const phone = parsePhone(meta.phone);
    const vcard = `BEGIN:VCARD\nVERSION:3.0\nN:;${vtext(name)};;;\nFN:${vtext(name)}\nTEL;type=CELL;waid=${phone.slice(1)}:${phone}\nEND:VCARD`;
    return { content: { contacts: { displayName: name, contacts: [{ displayName: name, vcard }] } } };
  }
  if (b.type === 'poll') {
    const name = str(b.text, 255, { required: true, name: 'Pergunta' });
    const values = [...new Set((Array.isArray(meta.options) ? meta.options : []).map((o) => str(o, 100)).filter(Boolean))];
    need(values.length >= 2 && values.length <= 12, 400, 'A enquete precisa de 2 a 12 opções');
    return { content: { poll: { name, values, selectableCount: meta.multi ? 0 : 1 } } };
  }
  const f = upload(b.media);
  if (f.sticker) await cloud.ensure(f.id);
  const file = st.filePath(f.id);
  const viewOnce = b.viewOnce === true || undefined;
  if (b.type === 'image') {
    let img = await fs.promises.readFile(file);
    if (!['image/jpeg', 'image/png'].includes(f.mime)) img = await sharp(img).rotate().flatten({ background: '#fff' }).jpeg({ quality: 88 }).toBuffer().then(own).catch(() => fail(400, 'Imagem inválida'));
    const { width, height } = await sharp(img).metadata().catch(() => fail(400, 'Imagem inválida'));
    return { content: { image: img, ...cap, viewOnce, width, height, mimetype: f.mime === 'image/png' ? f.mime : 'image/jpeg' }, data: img };
  }
  if (b.type === 'video') {
    const thumb = typeof meta.thumb === 'string' && meta.thumb.length < 60_000 ? await sharp(Buffer.from(meta.thumb, 'base64')).resize(200, 200, { fit: 'inside' }).jpeg({ quality: 60 }).toBuffer().then(own).catch(() => null) : null;
    return { content: { video: { url: file }, ...cap, viewOnce, mimetype: 'video/mp4', seconds: Math.round(num(meta.duration, 86400) ?? 0) || undefined, width: num(meta.w, 9999), height: num(meta.h, 9999), jpegThumbnail: thumb ?? undefined }, file };
  }
  if (b.type === 'audio') {
    const seconds = Math.max(1, Math.round(num(meta.duration, 86400) ?? 1));
    if (!meta.voice) return { content: { audio: { url: file }, mimetype: f.mime === 'audio/x-m4a' ? 'audio/mp4' : f.mime, seconds }, file };
    let data = await fs.promises.readFile(file);
    let mimetype = f.mime;
    if (/webm/.test(f.mime)) { try { data = webmToOgg(data); } catch (e) { fail(400, e.message); } mimetype = 'audio/ogg; codecs=opus'; } else if (/ogg/.test(f.mime)) mimetype = 'audio/ogg; codecs=opus';
    const w = Array.isArray(meta.wave) ? meta.wave.map((x) => num(x, 100) ?? 0) : [];
    const waveform = Uint8Array.from({ length: 64 }, (_, i) => w[Math.floor((i * w.length) / 64)] ?? 0);
    return { content: { audio: data, ptt: true, mimetype, seconds, waveform, viewOnce }, data };
  }
  if (b.type === 'sticker') {
    const data = f.sticker ? await fs.promises.readFile(file) : await toSticker(file);
    const s = f.sticker && get('SELECT mime FROM sounds WHERE id=?', f.id);
    const sound = s && (await cloud.ensure(stickers.soundOf(f.id))) ? await fs.promises.readFile(st.filePath(stickers.soundOf(f.id))) : undefined;
    return { content: { sticker: data, width: 512, height: 512, ...(sound && { sound }), ...(f.mime === stickers.LOTTIE && { mimetype: f.mime, isLottie: true, isAnimated: true }) }, data };
  }
  if (b.type === 'document') return { content: { document: { url: file }, mimetype: f.mime, fileName: f.name, ...cap }, file };
  return fail(400, 'Tipo de mensagem inválido');
}
const toSticker = (file) => sharp(file, { animated: true }).resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 80 }).toBuffer().then(own).catch(() => fail(400, 'Imagem inválida'));
async function keepLocal(id, { data, file }) {
  if (data) await fs.promises.writeFile(st.mediaPath(id), data);
  else if (file) await fs.promises.copyFile(file, st.mediaPath(id));
  if (data || file) cloud.put(id);
}
const inflight = new Map();
api.post('/chats/:id/messages', async (req, res) => {
  const b = req.body ?? {};
  const c = st.needChat(req.params.id);
  const clientId = /^[\w-]{8,64}$/.test(b.clientId ?? '') ? b.clientId : fail(400, 'Envio inválido');
  const done = get('SELECT * FROM messages WHERE client_id=?', clientId);
  if (done) return res.json(st.messageView(done));
  const send = async () => {
    W.wa();
    let quoted;
    if (b.statusId) {
      const s = get('SELECT * FROM statuses WHERE id=? AND expires_at>?', intq(b.statusId), Date.now());
      need(s && s.user_id === c.peer, 404, 'Este status não está mais disponível');
      quoted = W.decode(s.raw);
    } else if (b.replyTo) {
      const m = st.needMessage(b.replyTo);
      need(m.chat_id === c.id && m.raw, 400, 'Não dá mais para responder a esta mensagem');
      quoted = W.decode(m.raw);
    }
    const x = await compose(c, b.statusId ? { type: 'text', text: b.text } : b);
    const m = await W.deliver(c, x.content, quoted ? { quoted } : {}, clientId);
    await keepLocal('m' + m.id, x).catch(() => {});
    return m;
  };
  if (!inflight.has(clientId)) inflight.set(clientId, send().finally(() => inflight.delete(clientId)));
  res.json(st.messageView(await inflight.get(clientId)));
});
api.post('/forward', async (req, res) => {
  const { ids, chatIds } = req.body ?? {};
  need(Array.isArray(ids) && Array.isArray(chatIds) && ids.length && chatIds.length, 400, 'Escolha mensagens e conversas');
  need(ids.length <= 30 && chatIds.length <= 5, 400, 'Encaminhe até 30 mensagens para até 5 conversas por vez');
  const rows = ids.map(st.needMessage).sort((a, b) => a.id - b.id);
  for (const m of rows) need(m.raw && !m.deleted && !m.view_once && !['system', 'call'].includes(m.type), 400, 'Uma das mensagens não pode ser encaminhada');
  const errors = new Set();
  let sent = 0;
  for (const id of new Set(chatIds.map(intq))) {
    const c = st.needChat(id);
    for (const m of rows) {
      try {
        const n = await W.deliver(c, { forward: W.decode(m.raw) });
        const src = st.mediaPath('m' + m.id);
        if (m.media && fs.existsSync(src)) await keepLocal('m' + n.id, { file: src }).catch(() => {});
        sent++;
      } catch (e) { errors.add(e.message); }
    }
  }
  if (!sent) fail(400, [...errors][0] || 'Nada foi encaminhado');
  res.json({ sent, errors: [...errors] });
});

const msg = (req) => {
  const m = st.needMessage(req.params.id);
  need(!m.deleted, 400, 'Esta mensagem foi apagada');
  return m;
};
const chatFor = (m) => st.getChat(m.chat_id);
const send = (m, content) => wa((s) => s.sendMessage(st.sendJid(chatFor(m)), content));
api.patch('/messages/:id', async (req, res) => {
  const m = msg(req);
  need(m.from_me && m.type === 'text', 403, 'Só dá para editar textos que você enviou');
  need(Date.now() - m.created_at < 15 * 60_000, 400, 'Só dá para editar até 15 minutos depois do envio');
  const plain = str(req.body?.text, 10_000, { required: true, name: 'Mensagem' });
  if (plain !== m.text) {
    const { text, mentions } = encodeMentions(chatFor(m), plain);
    await send(m, { text, mentions, edit: st.keyOf(m) });
    W.applyEdit(m, { text, ctx: { mentionedJid: mentions } });
  }
  res.json(ok);
});
api.post('/messages/delete', async (req, res) => {
  const { ids, forAll } = req.body ?? {};
  need(Array.isArray(ids) && ids.length && ids.length <= 200, 400, 'Escolha as mensagens');
  const rows = ids.map(st.needMessage);
  if (forAll) {
    for (const m of rows) {
      const admin = st.chatView(m.chat_id).role === 'admin';
      need(!['system', 'call'].includes(m.type) && ((m.from_me && Date.now() - m.created_at < 60 * 3600_000) || admin), 403, 'Não dá mais para apagar para todos');
    }
    for (const m of rows) if (!m.deleted) { await send(m, { delete: st.keyOf(m) }); st.markDeleted(m); }
  } else {
    for (const m of rows) {
      if (!['system', 'call'].includes(m.type)) await wa((s) => s.chatModify({ deleteForMe: { key: st.keyOf(m), timestamp: Math.floor(m.created_at / 1000), deleteMedia: false } }, chatFor(m).jid));
      st.removeMessages([m]);
    }
  }
  res.json(ok);
});
api.put('/messages/:id/reaction', async (req, res) => {
  const m = msg(req);
  need(!['system', 'call'].includes(m.type), 400, 'Não dá para reagir a isso');
  const emoji = str(req.body?.emoji, 32);
  need(!emoji || /^[\p{Emoji}\p{Emoji_Component}\p{Extended_Pictographic}]+$/u.test(emoji), 400, 'Emoji inválido');
  await send(m, { react: { text: emoji, key: st.keyOf(m) } });
  W.setReaction(m, st.myId(), emoji);
  res.json(ok);
});
api.put('/messages/:id/star', async (req, res) => {
  const m = msg(req);
  const on = !!req.body?.on;
  await wa((s) => s.star(chatFor(m).jid, [{ id: m.wid, fromMe: !!m.from_me }], on));
  run('UPDATE messages SET starred=? WHERE id=?', +on, m.id);
  st.announceMessage(m.id);
  res.json(ok);
});
api.put('/messages/:id/pin', async (req, res) => {
  const m = msg(req);
  need(!m.view_once && !['system', 'call'].includes(m.type), 400, 'Não dá para fixar isso');
  const secs = [86400, 604800, 2592000].includes(req.body?.secs) ? req.body.secs : 0;
  await send(m, { pin: st.keyOf(m), type: secs ? 1 : 2, ...(secs ? { time: secs } : {}) });
  W.setPin(m, secs ? Date.now() + secs * 1000 : 0);
  res.json(ok);
});
api.put('/messages/:id/vote', async (req, res) => {
  const m = msg(req);
  need(m.type === 'poll', 400, 'Isso não é uma enquete');
  const meta = JSON.parse(m.meta);
  const opts = [...new Set(Array.isArray(req.body?.options) ? req.body.options : [])];
  need(opts.every((o) => Number.isInteger(o) && o >= 0 && o < meta.options.length) && (meta.multi || opts.length <= 1), 400, 'Voto inválido');
  await send(m, { pollVote: { key: st.keyOf(m), selectedOptions: opts.map((o) => meta.options[o]) } });
  run('DELETE FROM votes WHERE msg_id=? AND user_id=?', m.id, st.myId());
  for (const o of opts) run('INSERT INTO votes VALUES(?,?,?)', m.id, st.myId(), o);
  st.announceMessage(m.id);
  res.json(ok);
});
api.get('/messages/:id/info', (req, res) => {
  const m = msg(req);
  need(m.from_me, 403, 'Só quem enviou vê estes dados');
  const c = chatFor(m);
  const got = new Map(all('SELECT * FROM receipts WHERE wid=?', m.wid).map((r) => [r.user_id, r]));
  const ids = c.type === 'direct' ? [c.peer] : all('SELECT user_id AS id FROM members WHERE chat_id=? AND user_id<>?', c.id, st.myId()).map((r) => r.id);
  const rows = ids.map((id) => ({ userId: id, deliveredAt: got.get(id)?.delivered_at ?? (c.type === 'direct' && m.status >= 3 ? m.created_at : null), readAt: got.get(id)?.read_at ?? (c.type === 'direct' && m.status >= 4 ? m.created_at : null) }));
  res.json({ rows, users: st.usersView(ids) });
});
const like = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
api.get('/search', (req, res) => {
  const q = str(req.query.q, 100);
  if (q.length < 2) return res.json({ messages: [], users: [] });
  const chat = intq(req.query.chat);
  res.json(st.msgsOut(all(`SELECT * FROM messages WHERE deleted=0 AND type NOT IN('system','call') AND text LIKE ? ESCAPE '\\' AND (?=0 OR chat_id=?) AND ${LIVE} ORDER BY id DESC LIMIT 60`, like(q), chat, chat, Date.now())));
});
api.get('/starred', (req, res) => res.json(st.msgsOut(all('SELECT * FROM messages WHERE starred=1 AND deleted=0 ORDER BY id DESC LIMIT 200'))));
api.get('/calls', (req, res) => res.json(st.msgsOut(all("SELECT * FROM messages WHERE type='call' ORDER BY id DESC LIMIT 100"))));
api.post('/calls/:id/reject', async (req, res) => { await wa(() => W.rejectCall(req.params.id)); res.json(ok); });
api.get('/chats/:id/gallery', (req, res) => {
  const c = st.needChat(req.params.id);
  const what = { docs: "type='document'", links: "text LIKE '%http%://%'" }[req.query.kind] ?? "type IN('image','video')";
  res.json(st.msgsOut(all(`SELECT * FROM messages WHERE chat_id=? AND deleted=0 AND view_once=0 AND ${what} ORDER BY id DESC LIMIT 200`, c.id)));
});

/* ---------- figurinhas ---------- */
api.get('/stickers', (req, res) => res.json(stickers.list()));
api.post('/stickers/sync', async (req, res) => { await wa(() => W.syncStickers()); res.json(ok); });
api.put('/stickers/:id', async (req, res) => {
  const { id } = req.params;
  const f = await locate(id);
  need(/^image\//.test(f.mime) || f.mime === stickers.LOTTIE, 400, 'Figurinha inválida');
  const ready = REMOTE.test(id) || id.startsWith('fig-');
  const data = ready ? await fs.promises.readFile(f.file) : await toSticker(f.file);
  if (req.body?.on) {
    const sound = REMOTE.test(id) && id[0] === 'm' ? await W.stickerSound(id).catch(() => null) : null;
    stickers.keep(data, { mime: ready ? f.mime : 'image/webp', sound });
  } else stickers.forget(stickers.idFor(data));
  res.json(ok);
});
/** Foto grande de uma pessoa ou grupo. */
api.get('/photo/:kind/:id', async (req, res) => {
  const jid = req.params.kind === 'chat' ? st.needChat(req.params.id).jid : st.jidOf(intq(req.params.id));
  const data = (await W.bigPhoto(jid)) ?? fail(404, 'Sem foto');
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': CACHE }).send(data);
});
/* ---------- aparência ---------- */
const papers = (x) => new Set([x?.photo, ...Object.values(x?.chats ?? {}).map((c) => c?.photo)].filter((id) => /^fundo-[\w-]+$/.test(id ?? '')));
const lookNow = () => JSON.parse(setting('aparencia') ?? 'null');
api.put('/look', (req, res) => {
  const x = req.body;
  need(x && typeof x === 'object' && !Array.isArray(x) && JSON.stringify(x).length < 200_000, 400, 'Aparência inválida');
  const used = papers(x);
  for (const id of papers(lookNow())) if (!used.has(id)) st.dropMedia(id);
  setSetting('aparencia', JSON.stringify(x));
  hub.send('look', { look: x });
  res.json(ok);
});
api.post('/look/photo', async (req, res) => {
  const data = await sharp(st.filePath(upload(req.body?.file).id)).rotate().resize(1800, 1800, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 84 }).toBuffer().then(own).catch(() => fail(400, 'Foto inválida'));
  const id = 'fundo-' + token(9);
  await fs.promises.writeFile(st.mediaPath(id), data);
  cloud.put(id);
  res.json({ id });
});
api.put('/archive', (req, res) => {
  need(['novas', 'todas', 'nao'].includes(req.body?.mode), 400, 'Opção inválida');
  setSetting('guardar', req.body.mode);
  W.archive();
  res.json(ok);
});

/* ---------- status ---------- */
api.post('/statuses', async (req, res) => {
  const b = req.body ?? {};
  const type = ['text', 'image', 'video'].includes(b.type) ? b.type : fail(400, 'Tipo inválido');
  const text = str(b.text, 700, { required: type === 'text', name: 'Texto' });
  const statusJidList = [st.jidOf(st.myId()), ...all('SELECT pn FROM people WHERE contact_name IS NOT NULL AND pn IS NOT NULL AND blocked=0').map((p) => p.pn)];
  const x = type === 'text' ? { content: { text } } : await compose({ type: 'direct' }, { ...b, type, text, viewOnce: false });
  const bg = /^#[0-9a-f]{6}$/i.test(b.bg) ? b.bg : '#1b2040';
  const sent = await wa((s) => s.sendMessage('status@broadcast', x.content, { statusJidList, broadcast: true, ...(type === 'text' ? { backgroundColor: bg, font: 0 } : {}) }));
  W.ingest(sent);
  const s = get('SELECT * FROM statuses WHERE wid=?', sent.key.id) ?? fail(400, 'O WhatsApp não aceitou este status');
  await keepLocal('s' + s.id, x).catch(() => {});
  res.json(st.statusView(s));
});
const statusKey = (s) => ({ remoteJid: 'status@broadcast', id: s.wid, fromMe: s.user_id === st.myId(), ...(s.participant ? { participant: s.participant } : {}) });
const needStatus = (req) => get('SELECT * FROM statuses WHERE id=?', intq(req.params.id)) ?? fail(404, 'Status não encontrado');
api.post('/statuses/:id/view', async (req, res) => {
  const s = needStatus(req);
  if (s.user_id !== st.myId() && !s.seen) {
    run('UPDATE statuses SET seen=1 WHERE id=?', s.id);
    await wa((x) => x.readMessages([statusKey(s)]));
  }
  res.json(ok);
});
api.delete('/statuses/:id', async (req, res) => {
  const s = needStatus(req);
  need(s.user_id === st.myId(), 403, 'Só dá para apagar os seus');
  const statusJidList = all('SELECT pn FROM people WHERE contact_name IS NOT NULL AND pn IS NOT NULL').map((p) => p.pn);
  await wa((x) => x.sendMessage('status@broadcast', { delete: statusKey(s) }, { statusJidList }));
  st.dropStatus(s);
  res.json(ok);
});

api.use((req, res) => res.status(404).json({ error: 'Não encontrado' }));

// Mantém o estado local igual ao servidor e cuida da fila de envio.
import { api, send, upload } from './api.js';
import { chatTitle, emit, isMuted, nameOf, on, putUsers, snippet, state, user } from './store.js';
import { sounds, toast, uid } from './util.js';

export async function load() {
  const b = await api.get('/bootstrap');
  Object.assign(state, { me: b.me, contacts: b.contacts, statuses: b.statuses, iceServers: b.iceServers, vapidKey: b.vapidKey, maxUpload: b.maxUpload });
  putUsers(b.users);
  const open = state.chats.get(state.chatId);
  state.chats = new Map(b.chats.map((c) => [c.id, c]));
  if (open && !state.chats.has(open.id)) state.chats.set(open.id, open);
  emit('chats');
  emit('statuses');
}
export async function fetchChat(id) {
  const r = await api.get(`/chats/${id}`);
  putChat(r);
  return r.chat;
}
export function putChat({ chat, users }) {
  putUsers(users);
  state.chats.set(chat.id, chat);
  emit('chats');
  emit('chat', chat);
  return chat;
}
export async function openDirect(body) {
  return putChat(await api.post('/chats/direct', body));
}

const viewing = (id) => state.chatId === id && document.visibilityState === 'visible';
export function markRead(chat) {
  if (!chat || (!chat.unread && !chat.markedUnread) || !viewing(chat.id)) return;
  chat.unread = 0;
  chat.markedUnread = false;
  emit('chats');
  api.post(`/chats/${chat.id}/read`).catch(() => {});
}
document.addEventListener('visibilitychange', () => markRead(state.chats.get(state.chatId)));

async function incoming(m, notify) {
  dropPending(m.clientId);
  let chat = state.chats.get(m.chatId);
  if (!chat) chat = await fetchChat(m.chatId).catch(() => null);
  else {
    const isNew = !chat.last || m.id > chat.last.id;
    if (isNew) chat.last = m;
    if (isNew && notify && m.senderId !== state.me.id && !['system', 'call'].includes(m.type)) chat.unread++;
  }
  if (!chat) return;
  emit('message', m);
  if (notify && m.senderId !== state.me.id && !['system', 'call'].includes(m.type)) {
    send('delivered');
    const t = state.typing.get(m.chatId);
    if (t?.has(m.senderId)) { clearTimeout(t.get(m.senderId).timer); t.delete(m.senderId); emit('typing', m.chatId); }
    if (!isMuted(chat) || m.meta.mentions?.includes(state.me.id)) {
      if (!viewing(m.chatId)) sounds.message();
      if (document.visibilityState === 'hidden' && !state.push && window.Notification?.permission === 'granted') {
        const n = new Notification(chatTitle(chat), { body: (chat.type === 'group' ? nameOf(m.senderId) + ': ' : '') + snippet(m).filter((x) => typeof x === 'string').join(' '), icon: '/icon-192.png', tag: `chat-${chat.id}` });
        n.onclick = () => { window.focus(); document.dispatchEvent(new CustomEvent('open-chat', { detail: chat.id })); n.close(); };
      }
    }
  }
  markRead(chat);
  emit('chats');
}
on('ws:message', ({ message, users }) => { putUsers(users); incoming(message, true); });
on('ws:message:update', ({ message: m }) => {
  const c = state.chats.get(m.chatId);
  if (c?.last?.id === m.id) { c.last = m; emit('chats'); }
  emit('message', { ...m, update: true });
});
on('ws:message:gone', ({ chatId, ids, chat }) => {
  if (chat) { state.chats.set(chatId, chat); if (chat.type === 'direct' && !chat.last && chatId !== state.chatId) state.chats.delete(chatId); }
  emit('gone', { chatId, ids });
  emit('chats');
});
on('ws:ticks', ({ chatId, ticks }) => {
  const c = state.chats.get(chatId);
  if (c?.last && ticks[c.last.id]) { c.last.tick = ticks[c.last.id]; emit('chats'); }
  emit('ticks', { chatId, ticks });
});
on('ws:read', ({ chatId, unread }) => { const c = state.chats.get(chatId); if (c) { c.unread = unread; c.markedUnread = false; emit('chats'); } });
on('ws:chat', (d) => putChat(d));
on('ws:chat:gone', ({ chatId }) => { state.chats.delete(chatId); emit('chats'); emit('closed', chatId); });
on('ws:chat:cleared', ({ chatId, removed }) => {
  const c = state.chats.get(chatId);
  if (c) Object.assign(c, { last: null, unread: 0, pins: [] });
  emit('gone', { chatId, all: true });
  if (removed) { state.chats.delete(chatId); emit('closed', chatId); }
  emit('chats');
});
on('ws:users', ({ users }) => { putUsers(users); emit('users', users); emit('chats'); });
on('ws:me', ({ me }) => { state.me = me; emit('me'); });
on('ws:contacts', ({ contacts, removed, users, statuses }) => {
  putUsers(users);
  const map = new Map(state.contacts.map((c) => [c.phone, c]));
  if (removed) map.delete(removed);
  for (const c of contacts) map.set(c.phone, c);
  state.contacts = [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt'));
  state.statuses = statuses;
  emit('users', users);
  emit('contacts');
  emit('statuses');
  emit('chats');
});
on('ws:status', ({ status, users }) => {
  putUsers(users);
  const i = state.statuses.findIndex((s) => s.id === status.id);
  if (i >= 0) state.statuses[i] = status; else state.statuses.push(status);
  emit('statuses');
});
on('ws:status:gone', ({ id }) => { state.statuses = state.statuses.filter((s) => s.id !== id); emit('statuses'); });
on('ws:typing', ({ chatId, userId, kind }) => {
  const m = state.typing.get(chatId) ?? new Map();
  state.typing.set(chatId, m);
  clearTimeout(m.get(userId)?.timer);
  if (kind) m.set(userId, { kind, timer: setTimeout(() => { m.delete(userId); emit('typing', chatId); }, 6000) });
  else m.delete(userId);
  emit('typing', chatId);
});
export function typingText(chat) {
  const m = state.typing.get(chat.id);
  if (!m?.size) return '';
  const [[id, { kind }]] = m;
  const verb = kind === 'voice' ? 'gravando áudio…' : 'digitando…';
  if (chat.type === 'direct') return verb;
  return m.size > 1 ? `${m.size} pessoas digitando…` : `${user(id).contactName || user(id).name || nameOf(id)} está ${verb}`;
}

let first = true;
on('connected', async () => {
  state.connected = true;
  if (!first) await load().catch(() => {});
  first = false;
  emit('online');
  flush();
});
on('disconnected', () => { state.connected = false; emit('online'); });

/* ---------- fila de envio ---------- */
let again;
function flush() {
  clearTimeout(again);
  for (const p of state.outbox) if (!p.failed && !p.busy) transmit(p);
}
addEventListener('online', flush);
const KEY = () => `outbox:${state.me.id}`;
const persist = () => { localStorage[KEY()] = JSON.stringify(state.outbox.filter((p) => !p.blob).map((p) => ({ ...p, busy: false }))); };
export function restoreOutbox() {
  try { state.outbox = JSON.parse(localStorage[KEY()] || '[]'); } catch { state.outbox = []; }
}
export function dropPending(clientId) {
  const i = clientId ? state.outbox.findIndex((p) => p.clientId === clientId) : -1;
  if (i < 0) return;
  state.outbox.splice(i, 1);
  persist();
}
const chains = new Map();
export function submit(chatId, body, { blob, name, reply, saveSticker } = {}) {
  const p = {
    clientId: uid(), chatId, senderId: state.me.id, type: body.type, text: body.text ?? '', meta: body.meta ?? {}, createdAt: Date.now(), reactions: [],
    pending: true, viewOnce: body.viewOnce, reply, body, blob, localName: name, saveSticker, localUrl: blob ? URL.createObjectURL(blob) : undefined,
    media: !blob && body.media ? { id: body.media, name: '' } : undefined, progress: blob ? 0 : undefined,
  };
  state.outbox.push(p);
  persist();
  emit('message', p);
  sounds.sent();
  transmit(p);
}
export function retry(p) { p.failed = null; emit('message', p); transmit(p); }
export function discard(p) { dropPending(p.clientId); emit('gone', { chatId: p.chatId, client: p.clientId }); }

function transmit(p) {
  if (p.busy) return;
  p.busy = true;
  const job = async () => {
    try {
      if (p.blob && !p.body.media) {
        const f = await upload(p.blob, p.localName, (k) => { p.progress = k; emit('progress', p); });
        p.body.media = f.id;
        if (p.saveSticker) api.put(`/stickers/${f.id}`, { on: true }).catch(() => {});
      }
      const m = await api.post(`/chats/${p.chatId}/messages`, { ...p.body, clientId: p.clientId });
      // Se o WebSocket já trouxe a mensagem, esta cópia pode estar com o ✓ desatualizado.
      if (state.outbox.includes(p)) await incoming(m, false);
    } catch (e) {
      // Sem internet fica na fila; recusa do servidor pede decisão da pessoa.
      if (!e.offline) { p.failed = e.message; toast(e.message, 'bad'); }
      else { clearTimeout(again); again = setTimeout(flush, 4000); }
      persist();
      emit('message', p);
    } finally {
      p.busy = false;
    }
  };
  if (p.blob) return job();
  const chain = (chains.get(p.chatId) ?? Promise.resolve()).then(job);
  chains.set(p.chatId, chain);
}

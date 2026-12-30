import { all, run } from './db.js';
import { hub } from './hub.js';
import { push } from './push.js';
import { ApiError, limit, need, token } from './util.js';
import { access, activeMembers, announceMessage, getUser, hasBlocked, insertMessage, nameFor } from './core.js';

const MAX = 8;
const RING = 45_000;
const GRACE = 15_000;
const calls = new Map();
const byUser = new Map(); // userId -> callId em que a pessoa está

const pub = (c) => ({ id: c.id, chatId: c.chatId, kind: c.kind, callerId: c.callerId, peers: [...c.peers.keys()] });
const setMeta = (c, state, extra = {}) => {
  c.state = state;
  run('UPDATE messages SET meta=? WHERE id=?', JSON.stringify({ kind: c.kind, state, callId: c.id, joined: [...c.joined], ...extra }), c.msgId);
  announceMessage(c.msgId);
};

function finish(c, reason = 'missed') {
  if (!calls.delete(c.id)) return;
  clearTimeout(c.timer);
  for (const [id, p] of c.peers) {
    clearTimeout(p.drop);
    byUser.delete(id);
  }
  setMeta(c, c.answeredAt ? 'ended' : reason, c.answeredAt ? { duration: Math.round((Date.now() - c.answeredAt) / 1000) } : {});
  for (const u of c.people) hub.send(u, 'call:end', { callId: c.id, reason });
  if (!c.answeredAt && reason === 'missed') {
    for (const u of c.people) if (u !== c.callerId && !hub.online(u)) push(u, { type: 'missed', chatId: c.chatId, title: nameFor(c.callerId, u), body: '📞 Chamada perdida' });
  }
}
function leave(c, userId) {
  const p = c.peers.get(userId);
  if (!p) return;
  clearTimeout(p.drop);
  c.peers.delete(userId);
  byUser.delete(userId);
  for (const [id] of c.peers) hub.send(id, 'call:left', { callId: c.id, userId });
  // Sozinho depois de atendida, ou quem ligou desistiu: acabou.
  if (c.peers.size === 0 || (c.answeredAt && c.peers.size === 1)) finish(c);
}
function join(c, conn) {
  const id = conn.userId;
  need(!byUser.has(id) || byUser.get(id) === c.id, 409, 'Você já está em uma chamada');
  need(!c.peers.has(id), 409, 'Você já está nesta chamada em outro aparelho');
  need(c.peers.size < MAX, 409, `A chamada está cheia (limite de ${MAX} pessoas)`);
  c.peers.set(id, { conn });
  c.joined.add(id);
  byUser.set(id, c.id);
}
const find = (id) => calls.get(id) ?? (() => { throw new ApiError(404, 'Esta chamada já terminou'); })();

const handlers = {
  'call:start'(conn, { chatId, kind }) {
    const me = conn.userId;
    limit(`call:${me}`, 20, 60_000);
    const { chat } = access(chatId, me, { active: true });
    const current = [...calls.values()].find((c) => c.chatId === chat.id);
    if (current) return handlers['call:join'](conn, { callId: current.id });
    const others = activeMembers(chat.id).filter((u) => u !== me);
    need(others.length, 400, 'Não há ninguém para ligar nesta conversa');
    if (chat.type === 'direct') {
      need(!getUser(others[0]).deleted, 400, 'Esta conta foi excluída');
      need(!hasBlocked(me, others[0]), 403, 'Desbloqueie esta pessoa para ligar');
    }
    need(!byUser.has(me), 409, 'Você já está em uma chamada');
    const c = {
      id: token(12), chatId: chat.id, kind: kind === 'video' ? 'video' : 'audio', callerId: me, peers: new Map(), joined: new Set(), declined: new Set(),
      people: [me, ...others.filter((u) => chat.type === 'group' || !hasBlocked(u, me))], state: 'ringing', answeredAt: null,
    };
    calls.set(c.id, c);
    join(c, conn);
    c.msgId = insertMessage(chat, me, { type: 'call', meta: { kind: c.kind, state: 'ringing', callId: c.id, joined: [me] } }).id;
    c.timer = setTimeout(() => {
      if (!c.answeredAt) finish(c);
      else for (const u of c.people) if (!c.peers.has(u)) hub.send(u, 'call:stop-ring', { callId: c.id });
    }, RING);
    for (const u of c.people.slice(1)) {
      hub.send(u, 'call:ring', { call: pub(c) });
      if (!hub.online(u)) {
        const from = nameFor(me, u);
        push(u, { type: 'call', chatId: chat.id, title: chat.type === 'group' ? chat.name : from, body: `${c.kind === 'video' ? '🎥 Chamada de vídeo' : '📞 Chamada de voz'}${chat.type === 'group' ? ' de ' + from : ''}` }, true);
      }
    }
    return { call: pub(c), peers: [] };
  },
  'call:join'(conn, { callId }) {
    const c = find(callId);
    access(c.chatId, conn.userId, { active: true });
    const peers = [...c.peers.keys()];
    join(c, conn);
    if (!c.people.includes(conn.userId)) c.people.push(conn.userId);
    if (!c.answeredAt) c.answeredAt = Date.now();
    setMeta(c, 'ongoing');
    for (const u of peers) hub.send(u, 'call:joined', { callId: c.id, userId: conn.userId });
    hub.send(conn.userId, 'call:stop-ring', { callId: c.id }, conn);
    return { call: pub(c), peers, answeredAt: c.answeredAt };
  },
  'call:decline'(conn, { callId }) {
    const c = calls.get(callId);
    if (!c || !c.people.includes(conn.userId) || c.peers.has(conn.userId)) return;
    c.declined.add(conn.userId);
    hub.send(conn.userId, 'call:stop-ring', { callId: c.id });
    if (!c.answeredAt && c.people.every((u) => u === c.callerId || c.declined.has(u))) finish(c, 'declined');
  },
  'call:leave'(conn, { callId }) {
    const c = calls.get(callId);
    if (c && c.peers.get(conn.userId)?.conn === conn) leave(c, conn.userId);
  },
  'call:rejoin'(conn, { callId }) {
    const c = find(callId);
    const p = c.peers.get(conn.userId);
    need(p && p.conn.sessionId === conn.sessionId, 404, 'Esta chamada já terminou');
    clearTimeout(p.drop);
    p.conn = conn;
    return { peers: [...c.peers.keys()].filter((u) => u !== conn.userId) };
  },
  'call:signal'(conn, { callId, to, data }) {
    const c = calls.get(callId);
    const target = c?.peers.get(to)?.conn;
    if (c?.peers.get(conn.userId)?.conn !== conn || target?.ws.readyState !== 1) return;
    target.ws.send(JSON.stringify({ t: 'call:signal', callId, from: conn.userId, data }));
  },
};
export const callHandlers = handlers;

/** Ao reconectar, volta a tocar o que ainda estiver chamando. */
export function ringPending(conn) {
  for (const c of calls.values()) {
    if (!c.answeredAt && c.people.includes(conn.userId) && !c.peers.has(conn.userId) && !c.declined.has(conn.userId)) {
      conn.ws.send(JSON.stringify({ t: 'call:ring', call: pub(c) }));
    }
  }
}
export function callDisconnected(conn) {
  const c = calls.get(byUser.get(conn.userId));
  const p = c?.peers.get(conn.userId);
  if (p?.conn === conn) p.drop = setTimeout(() => leave(c, conn.userId), GRACE);
}
export function leaveChatCalls(chatId, userId) {
  for (const c of calls.values()) {
    if (c.chatId !== chatId) continue;
    c.people = c.people.filter((u) => u !== userId);
    if (c.peers.has(userId)) hub.send(userId, 'call:end', { callId: c.id, reason: 'removed' });
    leave(c, userId);
  }
}
/** Chamadas que estavam abertas quando o servidor caiu. */
export function closeStaleCalls() {
  for (const m of all("SELECT id, chat_id, meta FROM messages WHERE type='call'")) {
    const meta = JSON.parse(m.meta);
    if (meta.state === 'ongoing' || meta.state === 'ringing') {
      run('UPDATE messages SET meta=? WHERE id=?', JSON.stringify({ ...meta, state: meta.state === 'ongoing' ? 'ended' : 'missed' }), m.id);
    }
  }
}

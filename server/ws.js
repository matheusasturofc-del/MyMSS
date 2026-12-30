import { WebSocketServer } from 'ws';
import { sessionFrom } from './auth.js';
import { config } from './config.js';
import { get, run } from './db.js';
import { hub } from './hub.js';
import { ApiError } from './util.js';
import { activeMembers, announceUser, access, hasBlocked, markDelivered } from './core.js';
import { callDisconnected, callHandlers, ringPending } from './calls.js';

function originOk(req) {
  const o = req.headers.origin;
  if (!o || !URL.canParse(o)) return false;
  return new URL(o).host === req.headers.host || (config.publicUrl && new URL(config.publicUrl).origin === o);
}

const handlers = {
  ...callHandlers,
  active(conn, { on }) {
    const before = hub.online(conn.userId);
    conn.active = !!on;
    const after = hub.online(conn.userId);
    if (before !== after) {
      if (!after) run('UPDATE users SET last_seen=? WHERE id=?', Date.now(), conn.userId);
      announceUser(conn.userId);
    }
  },
  delivered: (conn) => markDelivered(conn.userId),
  typing(conn, { chatId, kind }) {
    const { chat } = access(chatId, conn.userId, { active: true });
    for (const u of activeMembers(chat.id)) {
      if (u !== conn.userId && !(chat.type === 'direct' && hasBlocked(u, conn.userId))) {
        hub.send(u, 'typing', { chatId: chat.id, userId: conn.userId, kind: ['text', 'voice'].includes(kind) ? kind : null });
      }
    }
  },
};

export function attachWs(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const session = req.url === '/ws' && originOk(req) ? sessionFrom(req.headers.cookie) : null;
    if (!session) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    wss.handleUpgrade(req, socket, head, (ws) => {
      const conn = { ws, userId: session.user_id, sessionId: session.id, active: false, alive: true, budget: 200 };
      hub.add(conn);
      markDelivered(conn.userId);
      ringPending(conn);
      ws.on('pong', () => (conn.alive = true));
      ws.on('error', () => {});
      ws.on('message', (raw) => {
        if (--conn.budget < 0) return ws.close(1008, 'mensagens demais');
        let m;
        try {
          m = JSON.parse(raw);
          if (!m || !Object.hasOwn(handlers, m.t)) return;
          const data = handlers[m.t](conn, m) ?? {};
          if (m.rid) ws.send(JSON.stringify({ t: 'reply', rid: m.rid, data }));
        } catch (e) {
          if (!(e instanceof ApiError)) console.error('[ws]', e);
          if (m?.rid) ws.send(JSON.stringify({ t: 'reply', rid: m.rid, error: e instanceof ApiError ? e.message : 'Erro interno' }));
        }
      });
      ws.on('close', () => {
        const before = hub.online(conn.userId);
        hub.remove(conn);
        callDisconnected(conn);
        if (before && !hub.online(conn.userId) && get('SELECT 1 FROM users WHERE id=? AND deleted=0', conn.userId)) {
          run('UPDATE users SET last_seen=? WHERE id=?', Date.now(), conn.userId);
          announceUser(conn.userId);
        }
      });
    });
  });
  const beat = setInterval(() => {
    for (const ws of wss.clients) if (ws.readyState === 1) ws.ping();
  }, 25_000);
  const refill = setInterval(() => hub.each((c) => {
    c.budget = Math.min(c.budget + 200, 600);
  }), 5_000);
  const dead = setInterval(() => hub.each((c) => {
    if (!c.alive) c.ws.terminate();
    c.alive = false;
  }), 60_000);
  server.on('close', () => [beat, refill, dead].forEach(clearInterval));
  return wss;
}
